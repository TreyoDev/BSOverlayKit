// deno test --allow-read --allow-env server/   What the overlay is sent for a BSCompStats match, map by map: the result
// of a map that just closed (not the next map), and a match completed early (no results for maps nobody played).
// The site is a stub: its event stream is fed by hand, nothing goes over the network.
import { assertEquals } from "jsr:@std/assert@1";
import { BscsSource, type Match, playedMap } from "./bscompstats.ts";
import { nextUp, type OverlayData } from "../model.ts";

const player = (id: string) => ({ id, name: id, avatar: null });
const run = (playerId: string, accuracy: number, points: number) => ({ playerId, playerName: playerId, score: Math.round(accuracy * 1e6), accuracy, failed: false, points });
const go = (runs: ReturnType<typeof run>[]) => ({ accEquivalent: runs.reduce((t, r) => t + r.accuracy, 0) / runs.length, points: null, counted: true, complete: true, runs });
const poolMap = (n: number, tiebreaker = false) => ({ poolMapId: `p${n}`, name: tiebreaker ? "Tiebreaker Song" : `Song ${n}`, difficultyLabel: "Expert+", mapper: "m", coverImage: null, isTiebreaker: tiebreaker, duration: 120, perfectAcc: 0.97 });
const planned = (n: number, lineA: string[], lineB: string[], played?: { a: [number, number][]; b: [number, number][]; winner: string }) => ({
  order: n, poolMapId: `p${n}`, matchMapId: `mm${n}`, isTiebreaker: false, pickedByTeamId: n % 2 ? "ta" : "tb", map: poolMap(n),
  lineups: { ta: lineA, tb: lineB },
  scores: played ? { ta: played.a.map(([acc, pts], i) => run(lineA[i], acc, pts)), tb: played.b.map(([acc, pts], i) => run(lineB[i], acc, pts)) } : { ta: [], tb: [] },
  goes: played ? { ta: [go(played.a.map(([acc, pts], i) => run(lineA[i], acc, pts)))], tb: [go(played.b.map(([acc, pts], i) => run(lineB[i], acc, pts)))] } : {},
  scoresClosed: false, result: { winnerId: played?.winner ?? null, decided: !!played },
});
/** A best of 3 (bans and three picks first, no tiebreaker map of its own... and one with), 2 v 2, on match points. */
function base(): Match {
  return {
    id: "m1", name: "Grand Final", state: "PLAYING", scoring: { mode: "MATCH_POINTS", curve: { padding: 0.03, slope: 80, perfectPoints: 100 } },
    tournament: { name: "Cup", slug: "cup" },
    format: { playersPerMap: 2, tiebreaker: "DESIGNATED", pickBanSequence: [
      { actor: "COIN_WINNER", action: "BAN" }, { actor: "COIN_LOSER", action: "BAN" },
      { actor: "COIN_WINNER", action: "PICK" }, { actor: "COIN_LOSER", action: "PICK" }] },
    teamA: { id: "ta", name: "Maroon", color: "#800", players: ["A1", "A2", "A3"].map(player) },
    teamB: { id: "tb", name: "White", color: "#fff", players: ["B1", "B2", "B3"].map(player) },
    coinFlipWinnerId: "ta", winnerId: null,
    pool: { maps: [1, 2, 3, 4, 5].map((n) => poolMap(n, n === 5)) },
    actions: [{ seq: 0, type: "BAN", teamId: "ta", poolMapId: "p3" }, { seq: 1, type: "BAN", teamId: "tb", poolMapId: "p4" },
      { seq: 2, type: "PICK", teamId: "ta", poolMapId: "p1" }, { seq: 3, type: "PICK", teamId: "tb", poolMapId: "p2" }],
    pending: null,
    plannedMaps: [planned(1, ["A1", "A2"], ["B1", "B2"]), planned(2, ["A2", "A3"], ["B2", "B3"])],
    scoreboard: { a: 0, b: 0 },
  } as unknown as Match;
}
const MAP1 = { a: [[0.95, 60], [0.93, 50]] as [number, number][], b: [[0.90, 35], [0.92, 42]] as [number, number][], winner: "ta" };
/** Map 1 played and closed (A won), map 2 up next. */
function afterMap1(): Match {
  const m = base();
  m.plannedMaps[0] = { ...planned(1, ["A1", "A2"], ["B1", "B2"], MAP1), scoresClosed: true } as Match["plannedMaps"][0];
  m.scoreboard = { a: 1, b: 0 };
  return m;
}

/** A source following match m1 of a stub site; `send` puts a match on its event stream. */
async function source() {
  let feed: ReadableStreamDefaultController<Uint8Array> | null = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/events")) {
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (c) => { feed = c; } }), { headers: { "content-type": "text/event-stream" } }));
    }
    if (url.endsWith("/me")) return Promise.resolve(Response.json({ key: { id: "k" } }));
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;
  const sent: OverlayData[] = [];
  const events: string[] = [];
  const src = new BscsSource({ url: "http://site.invalid", match: "m1" }, "key");
  await src.start((d) => sent.push(d), (e) => events.push(e.name));
  for (let i = 0; i < 50 && !feed; i++) await new Promise((r) => setTimeout(r, 2));
  const send = async (m: Match) => {
    feed!.enqueue(new TextEncoder().encode(`event: match\ndata: ${JSON.stringify({ match: m })}\n\n`));
    const n = sent.length;
    for (let i = 0; i < 100 && sent.length === n; i++) await new Promise((r) => setTimeout(r, 2));
    return sent.at(-1)!;
  };
  const stop = async () => { await src.stop(); globalThis.fetch = realFetch; };
  return { send, events, stop };
}
const names = (players: { name: string }[]) => players.map((p) => p.name);

Deno.test({
  name: "the result of a map that just closed is that map's: name, number, lineups, scores, lead; Getting Ready has the next",
  sanitizeOps: false, sanitizeResources: false,
  async fn() {
    const s = await source();
    try {
      const playing = base();
      playing.plannedMaps[0] = { ...planned(1, ["A1", "A2"], ["B1", "B2"], MAP1) } as Match["plannedMaps"][0];   // scores in, not closed
      await s.send(playing);
      const d = await s.send(afterMap1());
      assertEquals(s.events.includes("mapEnd"), true);
      assertEquals(d.match.phase, "finished");
      assertEquals(d.map?.name, "Song 1");
      assertEquals(d.match.mapNumber, 1);
      assertEquals(names(d.a.players), ["A1", "A2"]);
      assertEquals(names(d.b.players), ["B1", "B2"]);
      assertEquals(d.a.players.map((p) => p.acc), [0.95, 0.93]);
      assertEquals([d.a.matchPoints, d.b.matchPoints], [55, 38.5]);     // each side's points as the site gives them: its players' mean
      assertEquals(d.last?.map.name, "Song 1");
      assertEquals(d.match.maps.map((x) => x.state), ["played", "current", "upcoming"]);
      // Getting Ready: the map to play next and its lineups, while map 1's result is still up
      const next = nextUp(d)!;
      assertEquals(next.map.name, "Song 2");
      assertEquals(names(next.a.players), ["A2", "A3"]);
      assertEquals(names(next.b.players), ["B2", "B3"]);
      // map 2 started during the result: it is map 2 at once
      const started = afterMap1();
      started.plannedMaps[1] = { ...started.plannedMaps[1], start: { requestedAt: "now", status: { phase: "loading" } } };
      const d2 = await s.send(started);
      assertEquals([d2.match.phase, d2.map?.name, d2.match.mapNumber], ["waiting", "Song 2", 2]);
      assertEquals(names(d2.a.players), ["A2", "A3"]);
    } finally { await s.stop(); }
  },
});

Deno.test({
  name: "a match completed after one map of three: one result, the rest not needed, and the last map is the one played",
  sanitizeOps: false, sanitizeResources: false,
  async fn() {
    const s = await source();
    try {
      await s.send(afterMap1());
      // completed early: the site closes every map, the ones nobody played too, and the tiebreaker comes with them
      const done = afterMap1();
      done.state = "COMPLETE";
      done.winnerId = "ta";
      done.plannedMaps = [done.plannedMaps[0], { ...planned(2, [], []), scoresClosed: true },
        { ...planned(3, [], []), poolMapId: "p5", isTiebreaker: true, map: poolMap(5, true), scoresClosed: true }] as Match["plannedMaps"];
      s.events.length = 0;
      const d = await s.send(done);
      assertEquals(s.events.filter((e) => e === "mapEnd").length, 0, "the maps closed unplayed are no map ends");
      assertEquals(d.match.phase, "done");
      assertEquals(d.results.map((r) => r.map.name), ["Song 1"]);
      assertEquals(d.last?.map.name, "Song 1");
      assertEquals(d.match.maps.map((x) => x.state), ["played", "unneeded", "unneeded"]);
      assertEquals(d.match.maps.map((x) => x.winner), ["a", null, null]);
      assertEquals(d.match.mapNumber, 1);
      assertEquals(names(d.a.players), ["A1", "A2"]);                  // the map really played last, not an empty one
      assertEquals(d.pool.find((p) => p.name === "Song 2")?.state, "picked");
      assertEquals(d.pool.find((p) => p.name === "Tiebreaker Song")?.state, "tiebreaker");
    } finally { await s.stop(); }
  },
});

Deno.test({
  name: "the map that decides the match stays up with its result; a map skipped (closed without scores) is not needed",
  sanitizeOps: false, sanitizeResources: false,
  async fn() {
    const s = await source();
    try {
      // map 2 closed with no scores (skipped), map 3 up: it is MAP 3, as on the pips
      const skipped = afterMap1();
      skipped.plannedMaps = [skipped.plannedMaps[0], { ...planned(2, [], []), scoresClosed: true }, planned(3, ["A1", "A3"], ["B1", "B3"])] as Match["plannedMaps"];
      skipped.plannedMaps[2].map = { ...poolMap(3) } as Match["plannedMaps"][0]["map"];
      let d = await s.send(skipped);
      assertEquals(d.match.maps.map((x) => x.state), ["played", "unneeded", "current"]);
      assertEquals([d.map?.name, d.match.mapNumber], ["Song 3", 3]);
      // map 3 played and closed, and it decides the match (2-0): its name, number, lineups and points stay up
      const decided = structuredClone(skipped);
      decided.plannedMaps[2] = { ...planned(3, ["A1", "A3"], ["B1", "B3"], MAP1), scoresClosed: true } as Match["plannedMaps"][0];
      decided.plannedMaps[2].map = { ...poolMap(3) } as Match["plannedMaps"][0]["map"];
      decided.scoreboard = { a: 2, b: 0 };
      d = await s.send(decided);
      assertEquals(d.match.phase, "done");
      assertEquals([d.map?.name, d.match.mapNumber, d.match.winner], ["Song 3", 3, "a"]);
      assertEquals(names(d.a.players), ["A1", "A3"]);
      assertEquals(d.a.matchPoints, 55);
      assertEquals(nextUp(d), null);                                   // nothing left to get ready for
    } finally { await s.stop(); }
  },
});

Deno.test("a map is played when its scores are closed and someone has a run on it", () => {
  const m = afterMap1();
  assertEquals(playedMap(m.plannedMaps[0]), true);
  assertEquals(playedMap({ ...m.plannedMaps[1], scoresClosed: true }), false);
  assertEquals(playedMap({ ...m.plannedMaps[0], scoresClosed: false }), false);
});

Deno.test({
  name: "each player's best run counting (BEST_EACH), from different goes: the sides show the runs that count, not the last go",
  sanitizeOps: false, sanitizeResources: false,
  async fn() {
    const { send, stop } = await source();
    try {
      const m = base();
      // A replays the map: A1 does better the second time, A2 worse. No go is the counted one; `scores` holds what counts.
      const first = [run("A1", 0.90, 40), run("A2", 0.95, 60)], second = [run("A1", 0.96, 70), run("A2", 0.85, 20)];
      const b = [run("B1", 0.93, 50), run("B2", 0.93, 50)];
      m.plannedMaps[0] = { ...planned(1, ["A1", "A2"], ["B1", "B2"]),
        scores: { ta: [second[0], first[1]], tb: b },
        goes: { ta: [{ ...go(first), counted: false }, { ...go(second), counted: false }], tb: [go(b)] },
        result: { winnerId: "ta", decided: true, teams: { ta: { accEquivalent: 0.956 }, tb: { accEquivalent: 0.93 } } },
      } as unknown as Match["plannedMaps"][0];
      const d = await send(m);
      assertEquals(d.a.players.map((p) => [p.name, p.acc, p.matchPoints]), [["A1", 0.96, 70], ["A2", 0.95, 60]]);
      assertEquals(d.a.matchPoints, 65);
      assertEquals(d.b.matchPoints, 50);
      assertEquals(d.a.acc, 0.956, "the site's own figure for the counted runs");
      assertEquals([d.a.leading, d.b.leading], [true, false]);
      // an older site, without result.teams: worked out from the counted runs on the curve (between the two accuracies)
      delete (m.plannedMaps[0].result as { teams?: unknown }).teams;
      m.scoreboard = { a: 0, b: 0 };
      const e = await send({ ...m, name: "again" } as Match);
      assertEquals(e.a.acc! > 0.95 && e.a.acc! < 0.96, true, `acc ${e.a.acc}`);
    } finally { await stop(); }
  },
});

Deno.test({
  name: "Getting Ready's map number is the next map's, also while the result before it is up",
  sanitizeOps: false, sanitizeResources: false,
  async fn() {
    const { send, stop } = await source();
    try {
      await send(base());
      const d = await send(afterMap1());
      assertEquals([d.match.phase, d.match.mapNumber, nextUp(d)?.number, nextUp(d)?.map.name], ["finished", 1, 2, "Song 2"]);
      assertEquals(nextUp({ ...d, next: undefined, map: d.map, match: { ...d.match, mapNumber: 2 } } as OverlayData)?.number, 2, "a source without `next`");
    } finally { await stop(); }
  },
});

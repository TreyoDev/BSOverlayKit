// deno test -A server/sources/rehearsal.test.ts   Test mode's scripted match, played through the real BSCompStats
// source: what the overlay is sent at each step, and the awkward cases the panel has buttons for.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { RehearsalSource, type Seed } from "./rehearsal.ts";
import { nextUp, type OverlayData, scoreBar } from "../model.ts";

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
async function open(videos: (wanted: (string | null)[]) => string[] = () => [], seed: Seed | null = null) {
  const src = new RehearsalSource([], videos, seed);
  const sent: OverlayData[] = [], events: string[] = [], live: unknown[] = [];
  await src.start((d) => sent.push(d), (e) => events.push(e.name), (l) => live.push(l));
  for (let i = 0; i < 100 && (sent.at(-1)?.a.name ?? "TBD") === "TBD"; i++) await tick(5);
  const step = async (action = "next", args: Record<string, unknown> = {}) => { src.control(action, args); await tick(); return sent.at(-1)!; };
  /** Steps until `until` holds for what was sent (at most 40). */
  const run = async (until: (d: OverlayData) => boolean) => { let d = sent.at(-1)!; for (let i = 0; i < 40 && !until(d); i++) d = await step(); assert(until(d), `never got there: ${src.status()}`); return d; };
  /** Steps until the scripted match says it is at `what` ("playing", "finished", "closed", …). */
  const to = (what: RegExp) => run(() => what.test(src.site.step));
  const playing = () => (live.at(-1) as { phase?: string } | null)?.phase === "playing";
  return { src, sent, events, live, step, run, to, playing };
}
const opts = { sanitizeOps: false, sanitizeResources: false };

Deno.test({ name: "a scripted match runs from the first ban to the last result, through the real match source", ...opts, async fn() {
  const t = await open();
  try {
    t.src.control("speed", { value: 3 });
    let d = t.sent.at(-1)!;
    assertEquals([d.a.name, d.b.name, d.match.scoring, d.match.playersPerMap], ["Maroon", "White", "points", 2]);
    assert(d.picks.next, "picks and bans come first");
    d = await t.run((x) => !x.picks.next);
    assertEquals(d.pool.filter((p) => p.state === "banned").length, 2);
    // map 1: lineups, loading, ready, the song with live numbers, scores, closed
    d = await t.to(/^playing/);
    assertEquals([d.a.players.length, d.b.players.length, d.match.mapNumber], [2, 2, 1]);
    for (let i = 0; i < 40 && !t.playing(); i++) await tick(50);
    assert(t.playing(), "live numbers while the song plays");
    const numbers = t.live.at(-1) as { players: { a: { acc: number | null }[] } };
    assert(numbers.players.a.length === 2 && numbers.players.a[0].acc !== null, "each player's own numbers");
    d = await t.to(/finished/);
    assert(d.a.players.every((p) => p.finished), "everyone's score is in");
    assert(d.a.matchPoints! > 0 && d.b.matchPoints! > 0, "each side's points are in");
    assertEquals(Math.round(d.a.matchPoints! * 1000), Math.round(d.a.players.reduce((s, p) => s + p.matchPoints!, 0) / d.a.players.length * 1000), "the side's points are its players' mean");
    assertEquals(Math.sign(scoreBar(d).lead), Math.sign(d.a.matchPoints! - d.b.matchPoints!), "the bar is on the side with more points");
    const song1 = d.map!.name;
    // scores in, the map not closed yet (a referee still checking them): it is shown as played all the same, its
    // result up and its point counted, and the map after it is the one up next (it was "up next" itself)
    assertEquals([d.match.phase, d.map?.name, d.results.length, nextUp(d)?.number], ["finished", song1, 1, 2]);
    assertEquals(d.a.points + d.b.points, 1);
    assertEquals(d.pool.filter((x) => x.state === "current").map((x) => x.name), [nextUp(d)!.map.name]);
    assertEquals(d.match.maps[0].state, "played");
    // the song summary: each player of the map, in lineup order, and the lead
    assertEquals(d.last!.a.players!.map((p) => p.name), d.a.players.map((p) => p.name));
    assertEquals(d.last!.b.players!.map((p) => p.acc), d.b.players.map((p) => p.acc));
    assertEquals(d.last!.diff, d.last!.a.acc - d.last!.b.acc);
    const open = [d.a.points, d.b.points];
    d = await t.step();     // closes the map: its result is held on Match while Getting Ready has map 2
    assertEquals([d.match.phase, d.map?.name, d.match.mapNumber], ["finished", song1, 1]);
    assertEquals(nextUp(d)?.number, 2);
    assert(nextUp(d)!.map.name !== song1, "Getting Ready is on the next map");
    assertEquals(d.results.length, 1);
    assertEquals([d.a.points, d.b.points], open, "closing it changes nothing on screen");
    // to the end: a winner, and only played maps are results
    d = await t.run((x) => x.match.phase === "done");
    assert(d.match.winner, "someone won");
    assertEquals(d.results.length, d.a.points + d.b.points);
    // the next step is the next match, with the other two teams
    d = await t.run((x) => x.a.name === "Juniper");
    assertEquals([d.b.name, d.results.length], ["Cobalt", 0]);
  } finally { await t.src.stop(); }
} });

Deno.test({ name: "completed after one map: no unused pick becomes a result; reopened: the next map is up again", ...opts, async fn() {
  const t = await open();
  try {
    t.src.control("speed", { value: 3 });
    await t.to(/^playing/);
    await t.to(/finished/);               // the song ends
    let d = await t.step();               // map 1 closed
    assertEquals(d.results.length, 1);
    const [a, b] = [d.a.points, d.b.points];
    d = await t.step("complete");
    assertEquals([d.match.phase, d.results.length, d.a.points, d.b.points], ["done", 1, a, b]);
    assertEquals(d.last?.map.name, d.results[0].map.name, "the last result is the map that was played");
    assert(d.match.maps.filter((m) => m.state === "played").length === 1, `maps ${JSON.stringify(d.match.maps)}`);
    d = await t.step("reopen");
    assert(d.match.phase !== "done", `phase ${d.match.phase}`);
    assertEquals([d.results.length, nextUp(d)?.number], [1, 2]);
    assertEquals(d.match.maps.map((m) => m.state).filter((x) => x === "played").length, 1);
  } finally { await t.src.stop(); }
} });

Deno.test({ name: "a replayed map counts each player's best run, from either go", ...opts, async fn() {
  const t = await open();
  try {
    t.src.control("speed", { value: 3 });
    await t.to(/^playing/);
    let d = await t.to(/finished/);       // scores in, map open
    const first = d.a.players.map((p) => p.acc!);
    await t.step("replay");
    d = await t.to(/finished/);           // the second go ends
    const second = d.a.players.map((p) => p.acc!);
    assert(second[0] > first[0], "the first player did better the second time: that run counts");
    assertEquals(second[1], first[1], "the second did worse: their first run still counts");
    assertEquals(Math.round(d.a.matchPoints! * 1000), Math.round(d.a.players.reduce((s, p) => s + p.matchPoints!, 0) / 2 * 1000));
  } finally { await t.src.stop(); }
} });

Deno.test({ name: "2 v 1, and replays in the fake players' boxes while their song runs", ...opts, async fn() {
  const t = await open((wanted) => wanted.map((_, i) => `http://viewer.invalid/?scoreId=${i + 1}`));
  try {
    t.src.control("speed", { value: 3 });
    t.src.control("solo", { on: true });
    // the replays are handed out while the map loads (no start time yet), so they are in when the song starts
    const loading = await t.to(/^loading/);
    assertEquals([Object.keys(loading.feeds ?? {}).sort(), loading.feedsStartAt ?? null], [["a1", "a2", "b1"], null]);
    const d = await t.to(/^playing/);
    assertEquals([d.a.players.length, d.b.players.length], [2, 1]);
    assertEquals(d.feeds, loading.feeds);
    assert(d.feedsStartAt! > Date.now() - 10_000);
    const after = await t.to(/finished/); // the song ends: the boxes keep their replay
    assertEquals(after.feeds, loading.feeds);
    // a clean song closes its own map a moment later (as the site's worker does): the map just played is not "up next"
    for (let i = 0; i < 60 && !/^map 1 closed/.test(t.src.site.step); i++) await tick(100);
    assertEquals(t.src.site.step.slice(0, 12), "map 1 closed");
    for (let i = 0; i < 20 && t.sent.at(-1)!.results.length < 1; i++) await tick(50);
    const closed = t.sent.at(-1)!;
    assertEquals([closed.results.length, closed.match.phase, nextUp(closed)?.number], [1, "finished", 2]);
    assertEquals(closed.feeds, loading.feeds, "still in the boxes while the scene changes");
    // Replay the map: the map that closed itself is reopened and played again
    await t.step("replay");
    assert(/^playing/.test(t.src.site.step), t.src.site.step);
    assertEquals(Math.sign(scoreBar(after).lead), Math.sign(after.a.matchPoints! - after.b.matchPoints!), "2 v 1: the bar follows the site's means, not a total");
  } finally { await t.src.stop(); }
} });

/** A tournament as the site's /rehearsal endpoint describes it: two real teams, a pool of five, a 1 v 1 on accuracy. */
function seed(over: Partial<Seed> = {}): Seed {
  const map = (i: number, tb = false) => ({ poolMapId: `pm${i}`, name: `Real Song ${i}`, mapper: "m", artist: "a", coverImage: null, difficultyLabel: "Expert+",
    isTiebreaker: tb, duration: 100, perfectAcc: 0.98, category: "Tech", bpm: 200, hash: `H${i}` });
  const team = (id: string, name: string, players: [string, string, string[]][]) => ({ id, name, color: "#123456", logo: null,
    players: players.map(([pid, pname, replays]) => ({ id: pid, name: pname, avatar: "", beatLeaderId: `bl-${pid}`, taPlatformId: null, replays })) });
  return {
    tournament: { name: "Winter Cup", slug: "winter" }, bracket: { id: "b1", name: "Playoffs" },
    pool: { id: "p1", name: "Pool A", maps: [map(1), map(2), map(3), map(4), map(5, true)] },
    format: { playersPerMap: 2, tiebreaker: "DESIGNATED", pickBanSequence: [{ actor: "COIN_WINNER", action: "BAN" }, { actor: "COIN_LOSER", action: "PICK" }, { actor: "COIN_WINNER", action: "PICK" }] },
    scoring: { mode: "MATCH_POINTS", curve: { padding: 0.03, slope: 80, perfectPoints: 100 } },
    teams: [team("tA", "Owls", [["a1", "Ana", ["900"]], ["a2", "Ben", []], ["a3", "Cy", []]]), team("tB", "Foxes", [["b1", "Dee", []], ["b2", "Eli", ["901"]]]), team("tC", "Elk", [["c1", "Flo", []], ["c2", "Gil", []]])],
    pairings: [{ name: "W1-2", a: "tB", b: "tA" }],
    // every map: Ana's own BeatLeader run, Dee's ScoreSaber run (an accuracy, no replay), Flo's (not playing: a spare)
    runs: Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`pm${i}`, {
      a1: { accuracy: 0.9612, replay: `77${i}`, source: "beatleader" }, b1: { accuracy: 0.9344, replay: null, source: "scoresaber" }, c1: { accuracy: 0.9, replay: `55${i}`, source: "beatleader" } }])),
    bracketRaw: { name: "Playoffs", format: "SINGLE_ELIM", slots: [{ key: "W1-2", section: "W", round: 1, position: 2, state: "READY", teamA: { id: "tB", name: "Foxes" }, teamB: { id: "tA", name: "Owls" }, winnerId: null, match: null }] },
    ...over,
  };
}

Deno.test({ name: "with a real bracket: the slot's teams, the pool's maps, the players' own accuracies and replays", ...opts, async fn() {
  const asked: (string | null)[][] = [];
  const t = await open((wanted) => { asked.push(wanted); return wanted.map((r) => `http://viewer.invalid/?r=${r ?? "any"}`); }, seed());
  try {
    t.src.control("speed", { value: 3 });
    const first = t.sent.at(-1)!;
    assertEquals([first.a.name, first.b.name], ["Foxes", "Owls"]);           // the bracket slot, in its order
    assertEquals(first.tournament.name, "Winter Cup · rehearsal");
    assertEquals(first.bracket?.name, "Playoffs");                             // the real bracket is on the Bracket scene
    assert(/Playoffs, pool "Pool A" · 3 teams · 10 of the players' own replays/.test(t.src.site.about()), t.src.site.about());
    const d = await t.to(/^playing/);
    assert(/^Real Song [1-4]$/.test(d.map!.name), d.map!.name);
    // whoever has a run on the map is fielded first: Dee for the Foxes, Ana for the Owls
    assertEquals([d.a.players[0].name, d.b.players[0].name], ["Dee", "Ana"]);
    const n = d.map!.name.at(-1);
    // boxes a1 a2 b1 b2 = Dee, Eli, Ana, and the Owls' second: Ana's own replay of this map; Dee (ScoreSaber, no
    // replay) gets someone else's replay of the same map; Eli his showcase replay; the last one nothing of its own
    assertEquals(asked.at(-1), [`55${n}`, "901", `77${n}`, null]);
    assertEquals(d.feeds?.b1, `http://viewer.invalid/?r=77${n}`);
    const after = await t.to(/finished/);
    assertEquals(after.b.players[0].acc, 0.9612);                              // Ana's real accuracy on the map
    assertEquals(after.a.players[0].acc, 0.9344);                              // Dee's, from ScoreSaber
    assert(after.a.matchPoints! > 0, "scored on the tournament's match points");
    // three steps of pick/ban on a pool of four + tiebreaker: two picks and the tiebreaker to play, first to 2
    assertEquals([after.match.bestOf, after.match.need], [3, 2]);
  } finally { await t.src.stop(); }
} });

Deno.test({ name: "with a real pool scored on accuracy, 1 v 1, and no tiebreaker map: it still plays through", ...opts, async fn() {
  const base = seed();
  const t = await open(() => [], seed({ bracket: null, bracketRaw: undefined, pairings: [{ name: "Match 1", a: "tA", b: "tB" }, { name: "Match 2", a: "tC", b: "tA" }],
    pool: { ...base.pool, maps: base.pool.maps.slice(0, 3) }, format: { ...base.format, playersPerMap: 1, tiebreaker: "DESIGNATED" }, scoring: { mode: "ACCURACY", curve: base.scoring.curve } }));
  try {
    t.src.control("speed", { value: 3 });
    const d = await t.to(/finished/);
    assertEquals([d.a.players.length, d.b.players.length], [1, 1]);
    assertEquals(d.a.matchPoints, null);                                        // on accuracy there are no points
    assertEquals(d.a.players[0].acc, 0.9612);
    await t.to(/match complete/);
    assertEquals(t.sent.at(-1)!.match.phase, "done");
    await t.step();                                                             // the next pairing
    for (let i = 0; i < 40 && t.sent.at(-1)!.a.name !== "Elk"; i++) await tick(5);
    assertEquals([t.sent.at(-1)!.a.name, t.sent.at(-1)!.b.name], ["Elk", "Owls"]);
  } finally { await t.src.stop(); }
} });

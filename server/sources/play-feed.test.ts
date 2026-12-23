// deno test -A server/sources/play-feed.test.ts   Players using the One Fifteen mod: the feed against a stand-in site
// (play-feed.fake.ts) that speaks the protocol with its example files: dropped lines, gaps, one song time for all.
import { assert, assertAlmostEquals, assertEquals } from "jsr:@std/assert@1";
import { type PlayBatch, readPlayBatch } from "../play.ts";
import type { LiveState, OverlayData } from "../model.ts";
import { BscsSource, type Match } from "./bscompstats.ts";
import { PlayFeed } from "./play-feed.ts";
import { batch, example, FakeModFeed, run } from "./play-feed.fake.ts";
// @ts-ignore: a plain browser module (web/engine), no types
import { runZero } from "../../web/engine/play.js";

const opts = { sanitizeOps: false, sanitizeResources: false };
const wait = async (until: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; !until();) { assert(Date.now() < end, `never: ${until}`); await new Promise((r) => setTimeout(r, 10)); }
};
/** A feed connected to a stand-in site. */
async function open(t: (site: FakeModFeed, feed: PlayFeed) => Promise<void>, matchId = "m1") {
  const site = new FakeModFeed(matchId), feed = new PlayFeed(site.url, "bscs_test", matchId, () => {});
  try { feed.start(); await wait(() => site.sockets.size); await t(site, feed); } finally { feed.stop(); await site.stop(); }
}
/** What an overlay page was sent. */
function page() {
  const got: (string | Uint8Array)[] = [];
  const socket = { readyState: WebSocket.OPEN, bufferedAmount: 0, send: (x: string | Uint8Array) => got.push(x) };
  return { got, socket, ws: socket as unknown as WebSocket, count: () => got.filter((x) => typeof x !== "string").length };
}

Deno.test({ name: "the protocol's own example files are understood", ...opts, async fn() {
  await open(async (site, feed) => {
    assertEquals(site.auth[0], "Bearer bscs_test");
    assertEquals(site.watched[0], { type: "watch", matchId: "m1", have: [] } as never);
    const json = (name: string) => JSON.parse(new TextDecoder().decode(example(name)));
    feed.message(json("feed.watching.json"));
    assertEquals(feed.run?.players.map((p) => p.id), ["p1", "p3"]);
    feed.message(json("feed.numbers.json"));
    assertEquals(feed.numbers("p1", 61.25), { time: 61.25, score: 402113, maxSoFar: 431250, combo: 118, misses: 2, finished: false });
    assertEquals(feed.numbers("p1", 61).score, 0, "not before its time");
    feed.batch(example("viewer.batch.bin"));
    feed.message(json("feed.error.json"));
    feed.message(json("feed.watching.nothing.json"));
    assertEquals(feed.run, null);
  });
} });

Deno.test({ name: "a dropped line: asked for from where it broke off, nothing missing and nothing twice, and the pages notice nothing", ...opts, async fn() {
  await open(async (site, feed) => {
    const t0 = Date.now() - 5000, p = page();
    site.set(run({ startAt: t0 }));
    for (let i = 0; i < 4; i++) for (const id of ["A1", "B1"]) site.push(id, batch(t0, i));
    await wait(() => feed.numbers("B1", 100).time === 1);
    feed.addPage(p.ws, {});
    assertEquals(p.count(), 8);
    site.down = true;
    site.drop();
    for (let i = 4; i < 8; i++) for (const id of ["A1", "B1"]) site.push(id, batch(t0, i));
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(p.count(), 8);
    site.down = false;
    await wait(() => p.count() === 16);
    assertEquals(site.watched.at(-1)!.have, [{ runId: "run1", playerId: "A1", next: 4 }, { runId: "run1", playerId: "B1", next: 4 }]);
    // each player's batches in order, exactly as their game sent them
    const mine = p.got.filter((x): x is Uint8Array => typeof x !== "string" && new TextDecoder().decode(x.subarray(2, 4)) === "B1").map((x) => readPlayBatch(x.subarray(4)) as PlayBatch);
    assertEquals(mine.map((b) => b.seq), [0, 1, 2, 3, 4, 5, 6, 7]);
  });
} });

Deno.test({ name: "a page that comes back gets what it lacks; a slow page is not flooded; a new run starts afresh", ...opts, async fn() {
  await open(async (site, feed) => {
    const t0 = Date.now() - 5000, p = page(), slow = page();
    site.set(run({ startAt: t0 }));
    for (let i = 0; i < 6; i++) site.push("A1", batch(t0, i));
    await wait(() => feed.numbers("A1", 100).time === 1.5);
    feed.addPage(p.ws, { runId: "run1", have: { A1: 4, someone: 3 } });
    assertEquals(JSON.parse(p.got[0] as string), { type: "run", runId: "run1", from: { A1: 4 } });
    assertEquals(p.count(), 2);
    slow.socket.bufferedAmount = 1e6;
    feed.addPage(slow.ws, { runId: "an old run", have: { A1: 4 } });
    assertEquals(slow.count(), 0);
    slow.socket.bufferedAmount = 0;
    await wait(() => slow.count() === 6);
    site.set(run({ id: "run2", phase: "loading" }));
    await wait(() => p.got.at(-1) === JSON.stringify({ type: "run", runId: "run2", from: {} }));
    assertEquals(feed.numbers("A1", 100).score, 0);
  });
} });

Deno.test("song time 0 is one moment for everyone: the buffer after the last player began", () => {
  const feed = (players: Parameters<typeof run>[1], startAt = 100_000) => {
    const f = new PlayFeed("ws://nowhere", "", "m1", () => {});
    f.message({ type: "watching", matchId: "m1", run: run({ startAt }, players) });
    return f;
  };
  const wrapped = (id: string, b: Uint8Array) => new Uint8Array([2, id.length, ...new TextEncoder().encode(id), ...b]);
  const f = feed([{ id: "A1" }, { id: "B1" }]);
  assertEquals(f.zeroAt(5000, 100_500), null, "nobody has begun");
  f.batch(wrapped("A1", batch(100_040, 0)));
  assertEquals(f.zeroAt(5000, 101_000), null, "B1's first batch may come yet");
  f.batch(wrapped("B1", batch(100_300, 0)));
  assertEquals(f.zeroAt(5000, 101_000), 105_300);
  assertEquals([f.ahead("A1", 5000), f.ahead("B1", 5000)], [260, 0]);
  assertEquals(f.zeroAt(9000, 101_000), 105_300, "settled: it never moves during the song");
  // the same song time for both, whenever their data came
  assertEquals(f.numbers("A1", 0.25).score, f.numbers("B1", 0.25).score);
  // someone whose line is down at the start: not waited for longer than the buffer
  const g = feed([{ id: "A1" }, { id: "B1", online: false }]);
  g.batch(wrapped("A1", batch(100_000, 0)));
  assertEquals(g.zeroAt(5000, 103_900), null);
  assertEquals(g.zeroAt(5000, 104_100), 105_000);
  // someone who is there and still loading: waited for, up to 20 s, and the others are seen from the start all the same
  const h = feed([{ id: "A1" }, { id: "B1", state: "loading" }]);
  h.batch(wrapped("A1", batch(100_000, 0)));
  assertEquals(h.zeroAt(5000, 119_000), null);
  assertEquals(h.zeroAt(5000, 120_100), 122_000);
  // one who left before it began is not waited for; a buffer too short for the cuts is not used
  const i = feed([{ id: "A1" }, { id: "B1", state: "left" }]);
  i.batch(wrapped("A1", batch(100_000, 0)));
  assertEquals(i.zeroAt(1000, 100_500), 104_000);
  // someone waited for who goes away: song time 0 is still ahead for the others
  const gone: Parameters<typeof run>[1] = [{ id: "B1", state: "ready", online: false }, { id: "B1", state: "left" }];
  for (const b of gone) {
    const j = feed([{ id: "A1" }, { id: "B1", state: "ready" }]);
    j.batch(wrapped("A1", batch(100_000, 0)));
    assertEquals(j.zeroAt(5000, 108_000), null);
    j.message({ type: "watching", matchId: "m1", run: run({ startAt: 100_000 }, [{ id: "A1" }, b]) });
    assertEquals(j.zeroAt(5000, 109_000), 110_000);
  }
  // this server came in the middle of the song: nothing was waited for, the picture is where the song is
  const k = feed([{ id: "A1" }, { id: "B1", state: "lost" }]);
  k.batch(wrapped("A1", batch(100_000, 0)));
  assertEquals(k.zeroAt(5000, 140_000), 105_000);
});

Deno.test("a player who runs late: their numbers are as far behind them as their picture (chroviewer, playTime)", () => {
  const f = new PlayFeed("ws://nowhere", "", "m1", () => {});
  f.message({ type: "watching", matchId: "m1", run: run({ startAt: 100_000 }, [{ id: "A1" }, { id: "B1" }]) });
  const say = (id: string, b: Uint8Array) => f.batch(new Uint8Array([2, 2, ...new TextEncoder().encode(id), ...b]));
  say("A1", batch(100_000, 0));
  say("B1", batch(108_000, 0));
  assertEquals([f.songTime("A1", 105_000, 115_000), f.songTime("B1", 105_000, 115_000)], [10, 3.5]);
  assertEquals(f.late(105_000), 6500);
  assertEquals(f.songTime("C1", 105_000, 115_000), 10, "nothing known of them: the match's time");
  // A1's game stands still, for longer than the buffer covers
  say("A1", batch(107_000, 1));
  assertEquals(f.songTime("A1", 105_000, 115_000), 4.5);
});

Deno.test("where the page puts a run's song time 0 (web/engine/play.js)", () => {
  const play = { runId: "run1", zeroAt: 7, delay: 5000 }, now = { mixed: true, synced: "", reported: "", playing: ["0:t1"], common: 100_000 };
  assertEquals(runZero(play, { ...now, mixed: false }), 7);
  assertEquals(runZero(play, now), null, "nobody is lined up yet");
  assertEquals(runZero(play, { ...now, synced: "0:t1|1:run1" }), 105_000);
  assertEquals(runZero(play, { ...now, synced: "0:t1", reported: "0:t1" }), 105_000, "the others were lined up without it: it joins them");
  assertEquals(runZero(play, { ...now, reported: "0:t0" }), null, "that was the song before");
});

Deno.test("numbers belong to a song time; a player is over where their song is, not when the message came", () => {
  const f = new PlayFeed("ws://nowhere", "", "m1", () => {});
  f.message({ type: "watching", matchId: "m1", run: run({ startAt: 1000 }, [{ id: "A1" }, { id: "B1" }]) });
  for (let i = 0; i < 8; i++) f.batch(new Uint8Array([2, 2, 65, 49, ...batch(1000, i, i === 7 ? { last: true, end: { end: "clear" } } : {})]));
  assertEquals([f.numbers("A1", 1).score, f.numbers("A1", 1.6).score, f.numbers("A1", 50).score], [100, 150, 200]);
  assertEquals([f.numbers("A1", 1.9).finished, f.numbers("A1", 2).finished], [false, true]);
  // an older mod sends the quick numbers only
  f.message({ type: "numbers", runId: "run1", players: [{ playerId: "B1", songTime: 1, score: 7, maxSoFar: 8, combo: 1, misses: 0 }] });
  assertEquals([f.numbers("B1", 0.9).score, f.numbers("B1", 1.5).score, f.numbers("B1", 9).finished], [0, 7, false]);
  f.message({ type: "watching", matchId: "m1", run: run({ startAt: 1000 }, [{ id: "A1", state: "finished" }, { id: "B1", state: "lost" }]) });
  assertEquals([f.numbers("B1", 0.9).finished, f.numbers("B1", 9).finished], [false, true]);
});

/** The match source on a stub site, with the stand-in feed. */
async function match(t: (x: { site: FakeModFeed; src: BscsSource; sent: OverlayData[]; live: (LiveState | null)[]; events: string[]; change: (m: Record<string, unknown>) => void }) => Promise<void>, m: Record<string, unknown>) {
  const site = new FakeModFeed("m1");
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const change = (m: Record<string, unknown>) => stream.enqueue(encoder.encode(`event: match\ndata: ${JSON.stringify({ match: m })}\n\n`));
  const src = new BscsSource({ url: "http://site.invalid", match: "m1", feed: site.url, fetch: ((input: string) => {
    if (String(input).endsWith("/events")) {
      return Promise.resolve(new Response(new ReadableStream({ start: (c) => { stream = c; change(m); } }), { headers: { "content-type": "text/event-stream" } }));
    }
    return Promise.resolve(String(input).endsWith("/me") ? Response.json({ key: { id: "k" } }) : new Response("{}", { status: 404 }));
  }) as typeof fetch }, "key");
  const sent: OverlayData[] = [], live: (LiveState | null)[] = [], events: string[] = [];
  try {
    await src.start((d) => sent.push(d), (e) => events.push(e.name), (l) => live.push(l));
    await wait(() => site.sockets.size && sent.at(-1)?.map);
    await t({ site, src, sent, live, events, change });
  } finally { await src.stop(); await site.stop(); }
}
const theMatch = (extra: Record<string, unknown> = {}, start: unknown = null) => ({
  id: "m1", name: "Final", state: "PLAYING", scoring: { mode: "ACCURACY", curve: null }, tournament: { name: "Cup", slug: "cup" },
  format: { playersPerMap: 2, tiebreaker: "NONE", pickBanSequence: [] }, coinFlipWinnerId: "ta", winnerId: null,
  teamA: { id: "ta", name: "Maroon", color: "#800", players: ["A1", "A2"].map((id) => ({ id, name: id, avatar: null, taPlatformId: `7${id}` })) },
  teamB: { id: "tb", name: "White", color: "#fff", players: ["B1", "B2"].map((id) => ({ id, name: id, avatar: null, taPlatformId: `7${id}` })) },
  pool: { maps: [] }, actions: [], pending: null, scoreboard: { a: 0, b: 0 },
  plannedMaps: [{ order: 1, poolMapId: "p1", matchMapId: "mm1", map: { poolMapId: "p1", name: "Song", duration: 100, difficultyLabel: "Expert+" }, lineups: { ta: ["A1", "A2"], tb: ["B1", "B2"] }, scores: { ta: [], tb: [] }, goes: {}, scoresClosed: false, result: null, start }],
  ...extra,
}) as unknown as Match;
const four = (...on: string[]) => ["A1", "A2", "B1", "B2"].map((id) => ({ id, state: on.includes(id) ? "playing" : "waiting", online: on.includes(id) }));

Deno.test({ name: "a match on the mod: everyone's box and numbers from our feed, nothing to set", ...opts, async fn() {
  await match(async ({ site, src, sent, live, events }) => {
    assertEquals([sent.at(-1)!.playLive, sent.at(-1)!.taLive ?? null, live.at(-1) ?? null], [null, null, null]);
    site.set(run({ phase: "loading" }, four().map((p) => ({ ...p, state: "loading", online: true }))));
    await wait(() => live.at(-1)?.phase === "loading");
    assertEquals(sent.at(-1)!.playLive, { a1: "A1", a2: "A2", b1: "B1", b2: "B2" });
    const startAt = Date.now();
    site.set(run({ startAt }, four("A1", "A2", "B1", "B2")));
    await wait(() => live.at(-1)?.phase === "playing");
    const now = live.at(-1)!;
    assertEquals([now.duration, now.players!.a!.map((p) => p.playId), now.players!.b!.map((p) => p.playId)], [100, ["A1", "A2"], ["B1", "B2"]]);
    assertAlmostEquals(now.startedAt!, startAt, 100);
    assertEquals(src.playing()!.players, ["A1", "A2", "B1", "B2"]);
    site.state("B2", { state: "finished" });
    await wait(() => src.playing()?.players.length === 3);
    site.set({ ...site.run!, phase: "done" });
    await wait(() => live.at(-1) === null);
    assertEquals(events.filter((e) => e === "songEnd").length, 1);
    assertEquals(src.playing(), null);
  }, theMatch() as unknown as Record<string, unknown>);
} });

Deno.test({ name: "players of both kinds: each from their own; a run of another map counts for nothing", ...opts, async fn() {
  await match(async ({ site, sent, live }) => {
    const ta = sent.at(-1)!.taLive!;
    assertEquals([Object.keys(ta.players), sent.at(-1)!.playLive], [["a1", "a2", "b1", "b2"], null]);
    site.set(run({ mapId: "p9", startAt: Date.now() }, four("A1", "B1")));
    await new Promise((r) => setTimeout(r, 100));
    assertEquals([sent.at(-1)!.taLive, sent.at(-1)!.playLive], [ta, null]);
    site.set(run({ id: "run2", startAt: Date.now() }, four("A1", "B1")));
    await wait(() => sent.at(-1)!.playLive);
    assertEquals(sent.at(-1)!.playLive, { a1: "A1", b1: "B1" });
    assertEquals(Object.keys(sent.at(-1)!.taLive!.players), ["a2", "b2"]);
    await wait(() => live.at(-1)?.phase === "playing");
    assertEquals([live.at(-1)!.players!.a!.map((p) => p.playId), live.at(-1)!.players!.b!.map((p) => p.playId)], [["A1", undefined], ["B1", undefined]]);
  }, theMatch({ taMode: true, ta: { host: "h", port: 1 } }, { requestedAt: "r1", status: { phase: "playing", startedAt: new Date().toISOString(), players: ["A2", "B2"].map((playerId) => ({ playerId, state: "playing" })) } }) as unknown as Record<string, unknown>);
} });

const score = (playerId: string, accuracy: number) => ({ playerId, playerName: playerId, score: accuracy * 1e6, accuracy, failed: false });
/** Map `n` of the match, with a winner once its scores are in. */
const map = (n: number, winner?: string, closed = false, start: unknown = null) => ({
  order: n, poolMapId: `p${n}`, matchMapId: `mm${n}`, map: { poolMapId: `p${n}`, name: `Song ${n}`, duration: 100, difficultyLabel: "Expert+" },
  lineups: { ta: ["A1", "A2"], tb: ["B1", "B2"] }, goes: {}, scoresClosed: closed, start,
  scores: winner ? { ta: [score("A1", 0.9), score("A2", 0.9)], tb: [score("B1", 0.8), score("B2", 0.8)] } : { ta: [], tb: [] },
  result: { winnerId: winner ?? null, decided: !!winner },
});
const settle = () => new Promise((r) => setTimeout(r, 100));
const everyone = () => four("A1", "A2", "B1", "B2");

Deno.test({ name: "a map finished on the mod is played before anyone closes its scores, and stays so while the next one is on", ...opts, async fn() {
  await match(async ({ site, src, sent, live }) => {
    site.set(run({ startAt: Date.now() - 1000 }, everyone()));
    await wait(() => live.at(-1)?.phase === "playing");
    assertEquals([sent.at(-1)!.last, sent.at(-1)!.map?.name], [null, "Song 1"], "still going, whatever scores are in");
    site.set({ ...site.run!, phase: "done" });
    await wait(() => sent.at(-1)!.last);
    let d = sent.at(-1)!;
    assertEquals([d.last!.map.name, d.last!.winner, d.match.phase, d.map?.name, d.next?.map.name, d.a.points], ["Song 1", "a", "finished", "Song 1", "Song 2", 1]);
    assertEquals(d.playLive, null, "the old run's players are not in the next map's boxes");
    // the next map is played with the first one's scores still open
    site.set(run({ id: "run2", mapId: "p2", phase: "loading" }, everyone()));
    await wait(() => live.at(-1)?.phase === "loading");
    site.set(run({ id: "run2", mapId: "p2", startAt: Date.now() }, everyone()));
    await wait(() => live.at(-1)?.phase === "playing");
    d = sent.at(-1)!;
    assertEquals([d.last!.map.name, d.map?.name, d.match.mapNumber, d.match.phase, d.playLive?.a1, d.a.points], ["Song 1", "Song 2", 2, "waiting", "A1", 1]);
    assertEquals([live.at(-1)!.players!.a![0].runId, src.playing()?.run], ["run2", "run2"]);
  }, theMatch({
    format: { playersPerMap: 2, tiebreaker: "NONE", pickBanSequence: [1, 2].map(() => ({ actor: "COIN_WINNER", action: "PICK" })) },
    plannedMaps: [map(1, "ta"), map(2)], scoreboard: { a: 1, b: 0 },
  }) as unknown as Record<string, unknown>);
} });

const three = (plannedMaps: unknown[], scoreboard: { a: number; b: number }) => theMatch({
  format: { playersPerMap: 2, tiebreaker: "NONE", pickBanSequence: [1, 2, 3].map(() => ({ actor: "COIN_WINNER", action: "PICK" })) }, plannedMaps, scoreboard,
}) as unknown as Record<string, unknown>;
Deno.test({ name: "maps played in another order on the mod: the one that is on is shown, then its result, counted once", ...opts, async fn() {
  await match(async ({ site, sent, live, change }) => {
    assertEquals(sent.at(-1)!.map?.name, "Song 1");
    site.set(run({ mapId: "p3", startAt: Date.now() }, everyone()));
    await wait(() => live.at(-1)?.phase === "playing");
    assertEquals([sent.at(-1)!.map?.name, sent.at(-1)!.match.mapNumber, sent.at(-1)!.playLive?.a1], ["Song 3", 3, "A1"]);
    site.set({ ...site.run!, phase: "done" });
    await wait(() => sent.at(-1)!.last);
    const d = sent.at(-1)!;
    assertEquals([d.last!.map.name, d.last!.index, d.match.phase, d.next?.map.name, d.a.points, d.b.points], ["Song 3", 3, "finished", "Song 1", 0, 1]);
    // an earlier one after it: that one's result is up then, not the later map's
    site.set(run({ id: "run2", mapId: "p2", startAt: Date.now() }, everyone()));
    await wait(() => sent.at(-1)!.map?.name === "Song 2");
    assertEquals(sent.at(-1)!.b.points, 1);
    site.set({ ...site.run!, phase: "done" });
    change(three([map(1), map(2, "ta"), map(3, "tb")], { a: 1, b: 1 }));
    await wait(() => sent.at(-1)!.last?.map.name === "Song 2");
    assertEquals([sent.at(-1)!.last!.index, sent.at(-1)!.last!.winner, sent.at(-1)!.results.map((r) => r.index)], [2, "a", [2, 3]]);
  }, three([map(1), map(2), map(3, "tb")], { a: 0, b: 1 }));
} });

Deno.test({ name: "a map played again through TA after the mod: the old run is out of it for good, also once TA is finished", ...opts, async fn() {
  const start = (phase: string) => ({ requestedAt: new Date().toISOString(), status: { phase, players: [] } });
  for (const phase of ["playing", "finished", "error"]) {
    await match(async ({ site, sent }) => {
      site.set(run({ phase: "done", startAt: Date.now() - 200_000 }, everyone()));
      await settle();
      assertEquals([sent.at(-1)!.playLive, Object.keys(sent.at(-1)!.taLive!.players)], [null, ["a1", "a2", "b1", "b2"]], phase);
      // a run begun after TA's start is the newer one
      site.set(run({ id: "run2", startAt: Date.now() + 1000 }, everyone()));
      await wait(() => sent.at(-1)!.playLive);
      site.set({ ...site.run!, phase: "done" });
      await settle();
      assertEquals(sent.at(-1)!.playLive?.a1, "A1", phase);
    }, theMatch({ taMode: true, ta: { host: "h", port: 1 }, plannedMaps: [map(1, undefined, false, start(phase))] }) as unknown as Record<string, unknown>);
  }
} });

Deno.test({ name: "players of both kinds: the map is not over while those on TA still play", ...opts, async fn() {
  await match(async ({ site, sent }) => {
    site.set(run({ phase: "done", startAt: Date.now() }, four("A1", "B1")));
    await settle();
    assertEquals([sent.at(-1)!.last, sent.at(-1)!.playLive], [null, { a1: "A1", b1: "B1" }]);
  }, theMatch({ taMode: true, ta: { host: "h", port: 1 }, plannedMaps: [map(1, "ta", false, { requestedAt: new Date(Date.now() - 20_000).toISOString(), status: { phase: "playing", players: [] } })] }) as unknown as Record<string, unknown>);
} });

Deno.test({ name: "a decided match: a map played on the mod anyway is shown", ...opts, async fn() {
  await match(async ({ site, src, sent, live }) => {
    assertEquals(sent.at(-1)!.match.phase, "done");
    site.set(run({ mapId: "p3", startAt: Date.now() }, everyone()));
    await wait(() => live.at(-1)?.phase === "playing");
    assertEquals([sent.at(-1)!.map?.name, sent.at(-1)!.playLive?.a1, src.playing()?.players.length], ["Song 3", "A1", 4]);
  }, theMatch({
    format: { playersPerMap: 2, tiebreaker: "NONE", pickBanSequence: [1, 2, 3].map(() => ({ actor: "COIN_WINNER", action: "PICK" })) },
    plannedMaps: [map(1, "ta", true), map(2, "ta", true), map(3)],
  }) as unknown as Record<string, unknown>);
} });

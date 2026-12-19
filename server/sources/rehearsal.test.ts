// deno test -A server/sources/rehearsal.test.ts   Test mode's scripted match, played through the real BSCompStats
// source: what the overlay is sent at each step, and the awkward cases the panel has buttons for.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { RehearsalSource } from "./rehearsal.ts";
import { nextUp, type OverlayData, scoreBar } from "../model.ts";

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
async function open(videos: (n: number) => string[] = () => []) {
  const src = new RehearsalSource([], videos);
  const sent: OverlayData[] = [], events: string[] = [], live: unknown[] = [];
  await src.start((d) => sent.push(d), (e) => events.push(e.name), (l) => live.push(l));
  for (let i = 0; i < 100 && sent.at(-1)?.a.name !== "Maroon"; i++) await tick(5);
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
    d = await t.step();     // closes the map: its result is held on Match while Getting Ready has map 2
    assertEquals([d.match.phase, d.map?.name, d.match.mapNumber], ["finished", song1, 1]);
    assertEquals(nextUp(d)?.number, 2);
    assert(nextUp(d)!.map.name !== song1, "Getting Ready is on the next map");
    assertEquals(d.results.length, 1);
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
  const t = await open((n) => Array.from({ length: n }, (_, i) => `http://viewer.invalid/?scoreId=${i + 1}`));
  try {
    t.src.control("speed", { value: 3 });
    t.src.control("solo", { on: true });
    const d = await t.to(/^playing/);
    assertEquals([d.a.players.length, d.b.players.length], [2, 1]);
    assertEquals(Object.keys(d.feeds ?? {}).sort(), ["a1", "a2", "b1"]);
    assert(d.feedsStartAt! > Date.now() - 10_000);
    const after = await t.to(/finished/); // the song ends: the boxes are given back
    assertEquals(Object.keys(after.feeds ?? {}), []);
    assertEquals(Math.sign(scoreBar(after).lead), Math.sign(after.a.matchPoints! - after.b.matchPoints!), "2 v 1: the bar follows the site's means, not a total");
  } finally { await t.src.stop(); }
} });

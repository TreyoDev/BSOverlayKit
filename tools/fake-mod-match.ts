// A 2 v 2 match of players using the One Fifteen mod, without the game or the site: a stand-in site and live feed that
// plays BeatLeader replay files (.bsor, all of the same map) as if they were being played now. For looking at the
// overlay and for checking that all players stay in step when lines drop.
//   deno run -A --unstable-sloppy-imports tools/fake-mod-match.ts a1.bsor a2.bsor b1.bsor b2.bsor
//     --port 8790          the site; the feed is on the port after it
//     --seconds 60         of the song (default: all of it)
//     --gap b1@10+3        that player's line is down from second 10 of the song for 3 s; can be given again
//     --feed-gap 20+2      the feed itself is down
//     --times 2            the map is played again (a new run) 15 s after it is over
//     --clock 1500         the site's clock is that far ahead (ms)
//   then the overlay with KIT_SOURCE=bscompstats BSCS_URL=http://127.0.0.1:8790 BSCS_MOD_URL=ws://127.0.0.1:8791/mod/watch
//   BSCS_KEY=test BSCS_TOURNAMENT=fake, and match "m1" followed in the panel. It starts 12 s after the overlay is there.
// The replay reader is chroviewer's (the folder beside this one).
import { parseBeatLeaderReplay } from "../../chroviewer/src/core/replay/parse-beatleader.ts";
import type { PlayBatch, PlayNote } from "../server/play.ts";
import { writePlayBatch } from "../server/play.ts";
import { FakeModFeed } from "../server/sources/play-feed.fake.ts";

const args = [...Deno.args], files: string[] = [], opt: Record<string, string[]> = {};
while (args.length) { const a = args.shift()!; a.startsWith("--") ? (opt[a.slice(2)] ??= []).push(args.shift() ?? "") : files.push(a); }
const port = Number(opt.port?.[0] ?? 8790);
const feed = new FakeModFeed("m1", port + 1);
feed.clock = Number(opt.clock?.[0] ?? 0);
const now = () => Date.now() + feed.clock;
const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`);

const HOLES = ["a1", "a2", "b1", "b2"];
const players = files.slice(0, 4).map((file, i) => {
  const r = parseBeatLeaderReplay(Deno.readFileSync(file));
  return { id: `p${i + 1}`, hole: HOLES[i], r, late: [0, 35, 70, 20][i], sent: 0, seq: 0, queue: [] as Uint8Array[],
    gaps: (opt.gap ?? []).filter((g) => g.startsWith(`${HOLES[i]}@`)).map((g) => g.slice(3).split("+").map(Number)) };
});
const [, difficulty = "Expert"] = /-(Easy|Normal|Hard|ExpertPlus|Expert)-/.exec(files[0]) ?? [];
const hash = players[0].r.metadata.levelId.slice(-40).toLowerCase();
const seconds = Number(opt.seconds?.[0] ?? 0) || players[0].r.poses.at(-1)!.time;

const team = (id: string, name: string, color: string, of: number[]) => ({ id, name, color, players: of.map((i) => ({ id: `p${i}`, name: `Player ${i}`, avatar: null })) });
const map = { poolMapId: "p1", name: "The Song", hash, difficultyLabel: difficulty, mapper: "someone", coverImage: null, duration: seconds, perfectAcc: 0.97 };
const planned = { order: 1, poolMapId: "p1", matchMapId: "mm1", isTiebreaker: false, pickedByTeamId: "ta", map, lineups: { ta: ["p1", "p2"], tb: ["p3", "p4"] }, scores: { ta: [], tb: [] }, goes: {}, scoresClosed: false, result: null, start: null };
const match = {
  id: "m1", name: "Fake match", state: "PLAYING", scoring: { mode: "ACCURACY", curve: null }, tournament: { name: "Fake", slug: "fake" },
  format: { playersPerMap: 2, tiebreaker: "NONE", pickBanSequence: [] }, coinFlipWinnerId: "ta", winnerId: null,
  teamA: team("ta", "Maroon", "#7a1f3d", [1, 2]), teamB: team("tb", "White", "#f2ead8", [3, 4]),
  pool: { maps: [map] }, actions: [{ seq: 0, type: "PICK", teamId: "ta", poolMapId: "p1" }], pending: null, plannedMaps: [planned], scoreboard: { a: 0, b: 0 },
};
Deno.serve({ port, onListen() {} }, (req) => {
  const p = new URL(req.url).pathname.replace(/^\/api\/v1/, "");
  if (p === "/me") return Response.json({ key: { id: "k" } });
  if (p === "/tournaments") return Response.json({ tournaments: [{ slug: "fake", name: "Fake" }] });
  if (p === "/tournaments/fake") return Response.json({ tournament: { name: "Fake", slug: "fake" }, teams: [match.teamA, match.teamB], brackets: [], matches: [{ id: "m1", name: "Fake match", state: "PLAYING", teamA: { name: "Maroon" }, teamB: { name: "White" } }] });
  if (p === "/matches/m1/events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: match\ndata: ${JSON.stringify({ match })}\n\n`)) }), { headers: { "content-type": "text/event-stream" } });
  return Response.json({ error: "no" }, { status: 404 });
});

type Player = typeof players[number];
const v = (p: { x: number; y: number; z: number }) => [p.x, p.y, p.z] as [number, number, number];
const place = (t: Player["r"]["poses"][number]["head"]) => ({ position: v(t.position), rotation: [t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w] as [number, number, number, number] });
/** What was before `to` and not before `from`. */
const between = <T extends { time: number }>(list: T[], from: number, to: number) => list.filter((x) => x.time >= from && x.time < to);
const CUT_LATE = 0.4;      // a cut's score is final this long after it
function cut(p: Player, startAt: number): Uint8Array {
  const { r } = p, from = p.sent, last = from + 0.25 >= seconds, to = last ? seconds : from + 0.25, m = r.metadata;
  const notes: PlayNote[] = between(r.notes, from ? from - CUT_LATE : -9, last ? to : to - CUT_LATE).map((n) => ({
    time: n.time, noteTime: n.noteId.time, end: (["miss", "good", "bad", "miss", "bomb"] as const)[n.eventType], colorType: n.noteId.colorType > 1 ? -1 : n.noteId.colorType,
    lineIndex: n.noteId.lineIndex, lineLayer: n.noteId.lineLayer, cutDirection: n.noteId.cutDirection, scoringType: n.noteId.scoringType ?? 1, gameplayType: 0,
    cut: n.eventType !== 1 && n.eventType !== 2 ? null : { saberType: n.saberType, speedOk: true, directionOk: n.directionOk, saberTypeOk: true, tooSoon: false, saberSpeed: n.saberSpeed, saberDirection: v(n.saberDirection),
      timeDeviation: n.timeDeviation ?? 0, directionDeviation: n.cutDirectionDeviation, point: v(n.cutPoint), normal: v(n.cutNormal), distanceToCenter: n.cutDistanceToCenter, angle: n.cutAngle, before: n.beforeCutRating, after: n.afterCutRating },
  }));
  const score = r.scores.findLast((x) => x.time < to), combo = r.combos.findLast((x) => x.time < to)?.combo ?? 0;
  const multiplier = r.multipliers.findLast((x) => x.time < to), energy = r.energies.findLast((x) => x.time < to)?.energy ?? 0.5;
  const batch: PlayBatch = {
    runId: feed.run!.id, seq: p.seq, last, at: startAt + to * 1000, from, to, fps: 90,
    begin: p.seq ? null : { mod: { version: "0.0.0", platform: "pc", gameVersion: "1.40.8" }, hash, difficulty, mode: "Standard", modifiers: [], startedAt: startAt, leftHanded: m.leftHanded, height: m.initialHeight, jumpDistance: m.jumpDistance ?? 18, environment: "DefaultEnvironment", colors: null },
    poses: between(r.poses, from, to).map((x) => ({ time: x.time, head: place(x.head), left: place(x.leftHand), right: place(x.rightHand) })),
    notes, walls: [], heights: [], pauses: [],
    numbers: [{ time: to, score: score?.score ?? 0, maxSoFar: score?.immediateMaxPossibleScore ?? 0, combo, misses: r.notes.filter((n) => n.time < to && (n.eventType === 2 || n.eventType === 3)).length, energy, multiplier: multiplier?.multiplier ?? 1, progress: multiplier?.nextMultiplierProgress ?? 0, failed: false }],
    end: last ? { end: "clear" } : null,
  };
  p.sent = to;
  p.seq++;
  return writePlayBatch(batch);
}

log(`site http://127.0.0.1:${port}, feed ${feed.url}: ${players.length} players, ${difficulty} of ${hash}, ${seconds.toFixed(0)} s`);
while (!feed.sockets.size) await new Promise((r) => setTimeout(r, 200));
const all = (state: string) => players.map((p) => ({ id: p.id, name: p.id, teamId: p.hole[0] === "a" ? "ta" : "tb", state, online: true }));
for (let attempt = 1; attempt <= Number(opt.times?.[0] ?? 1); attempt++) {
  for (const p of players) Object.assign(p, { sent: 0, seq: 0, queue: [] });
  const base = { id: `run_fake_${Date.now()}`, mapId: "p1", hash, difficulty, mode: "Standard", attempt };
  log("loading");
  feed.set({ ...base, phase: "loading", startAt: null, players: all("loading") });
  await new Promise((r) => setTimeout(r, 10_000));
  const startAt = now() + 2000;
  feed.set({ ...base, phase: "entering", startAt, players: all("ready") });
  await new Promise((r) => setTimeout(r, 2000));
  log(`the song begins at ${startAt - feed.clock} (this PC's clock)`);
  feed.set({ ...base, phase: "playing", startAt, players: all("playing") });
  const feedGaps = (opt["feed-gap"] ?? []).map((g) => g.split("+").map(Number));
  await new Promise<void>((over) => {
    const timer = setInterval(() => {
      const song = (now() - startAt) / 1000, down = (gaps: number[][]) => gaps.some(([at, long]) => song >= at && song < at + long);
      if (down(feedGaps) !== feed.down) { feed.down = !feed.down; log(`the feed is ${feed.down ? "down" : "back"}`); if (feed.down) feed.drop(); }
      for (const p of players) {
        while (p.sent < seconds && song - p.late / 1000 >= Math.min(seconds, p.sent + 0.25)) p.queue.push(cut(p, startAt + p.late));
        const online = !down(p.gaps);
        if (online !== feed.run!.players.find((x) => x.id === p.id)!.online) { log(`${p.hole}: line ${online ? "back" : "down"}`); feed.state(p.id, { online }); }
        if (!online) continue;
        for (const b of p.queue.splice(0, 32)) feed.push(p.id, b);
        if (p.sent >= seconds && !p.queue.length && feed.run!.players.find((x) => x.id === p.id)!.state === "playing") feed.state(p.id, { state: "finished" });
      }
      if (feed.run!.players.every((p) => p.state === "finished")) { clearInterval(timer); log("done"); feed.set({ ...feed.run!, phase: "done" }); over(); }
    }, 50);
  });
  await new Promise((r) => setTimeout(r, 15_000));
}

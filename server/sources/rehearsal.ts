// Test mode's scripted match: fake players, and the data TournamentAssistant and the site would send for them.
//
// It is the real BSCompStats source (bscompstats.ts) reading from a stand-in site that lives in this process: the same
// match JSON, the same events stream, the same live numbers four times a second while a "song" plays. So everything
// the overlay does with a real match is done here too (the result held on Match, Getting Ready's next map, the score
// bar in match points, the playlist's lineup glimpses, the automation's scene changes), with nothing to set up: no
// site, no TA server, no players. Switched on in the panel (Test mode); nothing is sent anywhere.
//
// The panel's buttons: next step, auto-play, start over, song length; and the awkward cases worth looking at before a
// show: finishing the match early, reopening it, a replayed map where each player's best run counts, a side that
// fields one player.
import { accuracyForRaw, curvePoints, type DataSource, type EventMsg, type LiveState, type MapData, type OverlayData, rawCurve } from "../model.ts";
import { BscsSource, type LiveEvent, type Match } from "./bscompstats.ts";

type PlannedMap = Match["plannedMaps"][number];
type Team = Match["teamA"];
type Run = PlannedMap["scores"][string][number];

const CURVE = { padding: 0.03, slope: 80, perfectPoints: 100 };
const SLUG = "rehearsal";
const TEAMS: [string, string, string[]][] = [
  ["Maroon", "#7a1f3d", ["Ada", "Bram", "Cleo", "Dov"]],
  ["White", "#f2ead8", ["Edda", "Finn", "Gus", "Hana"]],
  ["Juniper", "#3f7d5a", ["Iris", "Jules", "Kit", "Lev"]],
  ["Cobalt", "#2d4f9e", ["Mina", "Noor", "Otis", "Pim"]],
];
const SEQUENCE: Match["format"]["pickBanSequence"] = [
  { actor: "COIN_WINNER", action: "BAN" }, { actor: "COIN_LOSER", action: "BAN" },
  { actor: "COIN_WINNER", action: "PICK" }, { actor: "COIN_LOSER", action: "PICK" },
];
/** A placeholder player picture: the initial on a disc of the team's colour. */
const avatar = (name: string, color: string) => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${color}"/>` +
  `<text x="48" y="64" font-family="sans-serif" font-size="52" font-weight="700" text-anchor="middle" fill="#fff" stroke="#000" stroke-width="1.5">${name[0]}</text></svg>`)}`;

interface Playing { startedAt: number; until: number; target: Map<string, number>; timer: ReturnType<typeof setInterval> }

/** The stand-in site: the API the overlay reads (as `fetch`), and a match that is played step by step. */
export class RehearsalSite {
  readonly url = "http://rehearsal.invalid";
  #pool: Match["pool"]["maps"] = [];
  #teams: Team[] = [];
  #matches: Match[] = [];
  #streams = new Set<{ id: string; send: (event: string, data: unknown) => void }>();
  #playing: Playing | null = null;
  #autoTimer?: ReturnType<typeof setTimeout>;
  #n = 0;
  auto = false;
  /** How long a song lasts here, in seconds. */
  songSeconds = 20;
  /** One side fields a single player on the maps from now on. */
  solo = false;
  step = "";
  onChange: () => void = () => {};

  constructor(maps: MapData[], private rand: () => number = Math.random) {
    const seven = maps.slice(0, 7);
    while (seven.length < 7) seven.push({ hash: "", name: `Test Song ${seven.length + 1}`, artist: "Nobody", mapper: "Nobody", difficulty: "Expert+", category: "", cover: "", bpm: 180, nps: 0, duration: 120, length: "2:00" } as MapData);
    this.#pool = seven.map((m, i) => ({
      poolMapId: `rp${i + 1}`, name: m.name, mapper: m.mapper ?? "", artist: m.artist ?? "", coverImage: m.cover || null, difficultyLabel: m.difficulty || "Expert+",
      isTiebreaker: i === 6, duration: m.duration || 120, perfectAcc: 0.97, category: m.category ?? "", bpm: m.bpm ?? 0, hash: m.hash ?? "",
    }));
    this.#teams = TEAMS.map(([name, color, players], t) => ({
      id: `rt${t + 1}`, name, color, logo: null,
      players: players.map((p, i) => ({ id: `rt${t + 1}p${i + 1}`, name: p, avatar: avatar(p, color), beatLeaderId: null, taPlatformId: `7656119900000${t}${i}`, replays: [] })),
    }));
    this.reset();
  }

  // ------------------------------------------------------------------ the match, step by step
  get match(): Match { return this.#matches.at(-1)!; }
  reset() {
    this.#stopSong();
    clearTimeout(this.#autoTimer);
    this.auto = false;
    this.solo = false;
    this.#matches = [];
    this.#n = 0;
    this.#newMatch();
    this.#changed("a new match: picks and bans next");
  }
  #newMatch() {
    const i = this.#n++;
    const [a, b] = i % 2 === 0 ? [this.#teams[0], this.#teams[1]] : [this.#teams[2], this.#teams[3]];
    this.#matches.push({
      id: `rm${i + 1}`, name: ["Semifinal 1", "Semifinal 2"][i % 2] + (i > 1 ? ` (${Math.floor(i / 2) + 1})` : ""), state: "PICKBAN",
      scoring: { mode: "MATCH_POINTS", curve: CURVE }, taMode: true, ta: null,
      tournament: { name: "Rehearsal (test mode)", slug: SLUG },
      format: { playersPerMap: 2, tiebreaker: "DESIGNATED", pickBanSequence: SEQUENCE },
      teamA: a, teamB: b, coinFlipWinnerId: a.id, winnerId: null,
      pool: { maps: this.#pool }, actions: [], pending: null, plannedMaps: [], scoreboard: { a: 0, b: 0 },
    });
    this.#pend();
  }
  #pend() {
    const m = this.match;
    const s = m.format.pickBanSequence[m.actions.length];
    m.pending = s && m.state !== "COMPLETE"
      ? { seq: m.actions.length, type: s.action, teamId: s.actor === "COIN_WINNER" ? m.teamA.id : m.teamB.id, waitingForPoolMapId: null } : null;
  }
  #need(m: Match) { return Math.floor((m.format.pickBanSequence.filter((s) => s.action === "PICK").length + 1) / 2) + 1; }
  #open(m: Match): PlannedMap | null { return m.plannedMaps.find((p) => !p.scoresClosed) ?? null; }

  /** One step on: a ban or pick, then for each map lineups, loading, ready, the song, its scores, closing it. */
  next() {
    const m = this.match;
    if (this.#playing) return this.#finishSong();
    if (m.state === "COMPLETE") { this.#newMatch(); return this.#changed("the next match: picks and bans"); }
    if (m.pending) {
      const free = this.#pool.filter((p) => !p.isTiebreaker && !m.actions.some((a) => a.poolMapId === p.poolMapId));
      const map = free[Math.floor(this.rand() * free.length)];
      m.actions.push({ seq: m.pending.seq, type: m.pending.type, teamId: m.pending.teamId, poolMapId: map.poolMapId });
      const who = m.pending.teamId === m.teamA.id ? m.teamA.name : m.teamB.name;
      const verb = m.pending.type === "BAN" ? "bans" : "picks";
      this.#pend();
      if (!m.pending) { m.state = "PLAYING"; this.#plan(m); }
      return this.#changed(`${who} ${verb} ${map.name}`);
    }
    const pm = this.#open(m);
    if (!pm) return this.complete();
    const phase = pm.start?.status?.phase ?? null;
    if (!pm.lineups[m.teamA.id]?.length) { this.#lineups(m, pm); return this.#changed(`lineups for map ${pm.order}`); }
    if (!pm.start) { pm.start = { requestedAt: new Date().toISOString(), playRequestedAt: null, status: this.#status(m, pm, "loading", "loading") }; return this.#changed(`loading ${pm.map.name}`); }
    if (phase === "loading") { pm.start.status = this.#status(m, pm, "ready", "ready"); return this.#changed("everyone has the map"); }
    if (phase === "ready") return this.#startSong(m, pm);
    // finished: the scores are on the map; close it
    pm.scoresClosed = true;
    const w = pm.result.winnerId;
    if (w === m.teamA.id) m.scoreboard.a++; else if (w === m.teamB.id) m.scoreboard.b++;
    const need = this.#need(m);
    if (m.scoreboard.a >= need || m.scoreboard.b >= need || !this.#open(m)) return this.complete();
    this.#changed(`map ${pm.order} closed: ${m.scoreboard.a}-${m.scoreboard.b}`);
  }
  /** The picked maps in playing order, then the tiebreaker (as the site plans them once the picks are in). */
  #plan(m: Match) {
    const picks = m.actions.filter((a) => a.type === "PICK");
    const tb = this.#pool.find((p) => p.isTiebreaker)!;
    const blank = (order: number, map: Match["pool"]["maps"][number], by: string | null): PlannedMap => ({
      order, poolMapId: map.poolMapId, matchMapId: `${m.id}-m${order}`, isTiebreaker: map.isTiebreaker, pickedByTeamId: by, map,
      lineups: {}, scores: { [m.teamA.id]: [], [m.teamB.id]: [] }, goes: {}, scoresClosed: false, result: { winnerId: null, decided: false }, start: null,
    });
    m.plannedMaps = [...picks.map((a, i) => blank(i + 1, this.#pool.find((p) => p.poolMapId === a.poolMapId)!, a.teamId)), blank(picks.length + 1, tb, null)];
  }
  #lineups(m: Match, pm: PlannedMap) {
    const two = (t: Team, n: number) => [0, 1].map((i) => t.players[(pm.order - 1 + i) % t.players.length].id).slice(0, n);
    pm.lineups = { [m.teamA.id]: two(m.teamA, 2), [m.teamB.id]: two(m.teamB, this.solo ? 1 : 2) };
  }
  #ids(m: Match, pm: PlannedMap) { return [...(pm.lineups[m.teamA.id] ?? []), ...(pm.lineups[m.teamB.id] ?? [])]; }
  #status(m: Match, pm: PlannedMap, phase: string, state: string, startedAt?: number) {
    return { phase, ...(startedAt ? { startedAt: new Date(startedAt).toISOString() } : {}), players: this.#ids(m, pm).map((playerId) => ({ playerId, state })) };
  }

  #startSong(m: Match, pm: PlannedMap, targets?: Map<string, number>) {
    const startedAt = Date.now();
    const target = targets ?? new Map(this.#ids(m, pm).map((id) => [id, 0.9 + this.rand() * 0.075]));
    pm.start = { ...pm.start, playRequestedAt: new Date().toISOString(), status: this.#status(m, pm, "playing", "playing", startedAt) };
    const tick = () => {
      const p = this.#playing;
      if (!p) return;
      if (Date.now() >= p.until) return this.#finishSong();
      this.#live(m, pm, p, "playing");
    };
    this.#playing = { startedAt, until: startedAt + this.songSeconds * 1000, target, timer: setInterval(tick, 250) };
    this.#changed(`playing ${pm.map.name} (${this.songSeconds} s)`);
    this.#live(m, pm, this.#playing, "playing");
  }
  /** The numbers TA would send: accuracy wandering towards each player's result, a few misses on the way. */
  #live(m: Match, pm: PlannedMap, p: Playing, phase: "playing" | "over") {
    const done = phase === "over" ? 1 : Math.min(1, (Date.now() - p.startedAt) / (p.until - p.startedAt));
    const max = 1_000_000;
    const event: LiveEvent = {
      matchId: m.id, matchMapId: pm.matchMapId, phase, startedAt: p.startedAt, at: Date.now(),
      players: this.#ids(m, pm).map((playerId, i) => {
        const end = p.target.get(playerId) ?? 0.9;
        const accuracy = phase === "over" ? end : Math.min(1, end + (1 - done) * 0.02 * Math.sin(i * 1.7 + done * 9));
        const team = m.teamA.players.some((x) => x.id === playerId) ? m.teamA : m.teamB;
        const slot = (pm.lineups[team.id] ?? []).indexOf(playerId);
        return { playerId, teamId: team.id, slot, platformId: team.players.find((x) => x.id === playerId)?.taPlatformId ?? playerId,
          score: Math.round(max * done * accuracy), accuracy, combo: Math.round(done * 400) % 173, misses: Math.floor(done * (1 - end) * 60),
          songPosition: done * pm.map.duration, finished: phase === "over" };
      }),
    };
    for (const s of this.#streams) if (s.id === m.id) s.send("live", event);
  }
  #stopSong() { if (this.#playing) clearInterval(this.#playing.timer); this.#playing = null; }
  /** The song is over: every player's score goes on the map (this go of it), and the map is left open to be checked. */
  #finishSong() {
    const m = this.match, pm = this.#open(m), p = this.#playing;
    if (!pm || !p) return;
    this.#live(m, pm, p, "over");
    this.#stopSong();
    const runsOf = (t: Team): Run[] => (pm.lineups[t.id] ?? []).map((playerId) => {
      const accuracy = p.target.get(playerId) ?? 0.9;
      return { playerId, playerName: t.players.find((x) => x.id === playerId)?.name ?? "?", score: Math.round(accuracy * 1_000_000), accuracy, failed: false,
        points: curvePoints(accuracy, pm.map.perfectAcc ?? null, CURVE) };
    });
    for (const t of [m.teamA, m.teamB]) {
      const runs = runsOf(t);
      (pm.goes[t.id] ??= []).push({ ...this.#figures(runs), counted: false, complete: true, runs });
    }
    this.#score(m, pm);
    pm.start = { ...pm.start, status: { ...this.#status(m, pm, "finished", "finished", p.startedAt),
      players: this.#ids(m, pm).map((playerId) => ({ playerId, state: "finished", score: Math.round((p.target.get(playerId) ?? 0) * 1_000_000), accuracy: p.target.get(playerId) ?? 0 })) } };
    this.#changed(`${pm.map.name} finished: scores in, map still open`);
  }
  #figures(runs: Run[]) {
    const accs = runs.map((r) => r.accuracy ?? 0);
    const mean = accs.length ? accs.reduce((t, a) => t + rawCurve(a, CURVE), 0) / accs.length : 0;
    return { accEquivalent: accs.length ? accuracyForRaw(mean, CURVE) : null, points: runs.length ? runs.reduce((t, r) => t + (r.points ?? 0), 0) / runs.length : null, key: mean };
  }
  /**
   * What counts, as the site works it out. One go each: that go. After a replay each player's best run counts
   * (BEST_EACH), which can take runs from different goes: then no go is "the counted one".
   */
  #score(m: Match, pm: PlannedMap) {
    const teams: Record<string, { accEquivalent: number | null; key: number }> = {};
    for (const t of [m.teamA, m.teamB]) {
      const goes = pm.goes[t.id] ?? [];
      const best = (pm.lineups[t.id] ?? []).map((id) => goes.flatMap((g) => g.runs).filter((r) => r.playerId === id).sort((x, y) => (y.accuracy ?? 0) - (x.accuracy ?? 0))[0]).filter(Boolean);
      pm.scores[t.id] = best;
      for (const g of goes) g.counted = best.length > 0 && best.every((r) => g.runs.includes(r));
      teams[t.id] = this.#figures(best);
    }
    const ka = teams[m.teamA.id].key, kb = teams[m.teamB.id].key;
    const both = pm.scores[m.teamA.id].length > 0 && pm.scores[m.teamB.id].length > 0;
    pm.result = { decided: both, winnerId: !both || ka === kb ? null : ka > kb ? m.teamA.id : m.teamB.id,
      teams: Object.fromEntries(Object.entries(teams).map(([id, f]) => [id, { accEquivalent: f.accEquivalent }])) };
  }

  // ------------------------------------------------------------------ the awkward cases
  /** Finish the match now, as an organiser's "Complete" does: every map's scores are closed, the unplayed ones too. */
  complete() {
    const m = this.match;
    if (m.state === "COMPLETE") return;
    this.#stopSong();
    for (const pm of m.plannedMaps) { if (!pm.scoresClosed) { pm.scoresClosed = true; (pm as { byCompletion?: boolean }).byCompletion = true; } pm.start = pm.start?.status?.phase === "finished" ? pm.start : null; }
    m.state = "COMPLETE";
    m.pending = null;
    m.winnerId = m.scoreboard.a === m.scoreboard.b ? null : m.scoreboard.a > m.scoreboard.b ? m.teamA.id : m.teamB.id;
    this.#changed(`match complete ${m.scoreboard.a}-${m.scoreboard.b}`);
  }
  /** Reopen a completed match: the maps that completing it closed without a run are open again. */
  reopen() {
    const m = this.match;
    if (m.state !== "COMPLETE") return;
    for (const pm of m.plannedMaps) if ((pm as { byCompletion?: boolean }).byCompletion) { pm.scoresClosed = false; delete (pm as { byCompletion?: boolean }).byCompletion; }
    m.winnerId = null;
    m.state = m.actions.length < m.format.pickBanSequence.length ? "PICKBAN" : "PLAYING";
    this.#pend();
    this.#changed("match reopened");
  }
  /** Play the open map again after its scores are in: the first player of each side does better, the second worse. */
  replay() {
    const m = this.match, pm = this.#open(m);
    if (!pm || pm.start?.status?.phase !== "finished") return this.#changed("a map is replayed once its scores are in and before it is closed");
    const targets = new Map<string, number>();
    for (const t of [m.teamA, m.teamB]) (pm.lineups[t.id] ?? []).forEach((id, i) => {
      const was = pm.scores[t.id].find((r) => r.playerId === id)?.accuracy ?? 0.9;
      targets.set(id, Math.max(0.5, Math.min(0.995, was + (i === 0 ? 0.02 : -0.05))));
    });
    pm.start = { requestedAt: new Date().toISOString(), playRequestedAt: null, status: this.#status(m, pm, "ready", "ready") };
    this.#startSong(m, pm, targets);
  }

  control(action: string, args: Record<string, unknown>) {
    if (action === "next") this.next();
    else if (action === "reset") this.reset();
    else if (action === "complete") this.complete();
    else if (action === "reopen") this.reopen();
    else if (action === "replay") this.replay();
    else if (action === "solo") { this.solo = args.on === undefined ? !this.solo : !!args.on; this.#changed(this.solo ? "the second side fields one player from the next map on" : "two players a side again"); }
    else if (action === "speed") { this.songSeconds = Math.max(3, Math.min(600, Number(args.value) || 20)); this.onChange(); }
    else if (action === "auto") { this.auto = args.on === undefined ? !this.auto : !!args.on; this.#schedule(); this.onChange(); }
  }
  /** Auto-play: each step after a pause long enough to see it (a result stays up as long as on a real match). */
  #schedule() {
    clearTimeout(this.#autoTimer);
    if (!this.auto || this.#playing) return;
    const m = this.match, phase = this.#open(m)?.start?.status?.phase;
    const pause = m.state === "COMPLETE" ? 20_000 : phase === "finished" ? 6_000 : m.plannedMaps.some((p) => p.scoresClosed) && !this.#open(m)?.start ? 9_000 : 3_000;
    this.#autoTimer = setTimeout(() => { if (this.auto) this.next(); }, pause);
  }
  #changed(step: string) {
    this.step = step;
    const m = this.match;
    for (const s of this.#streams) if (s.id === m.id) s.send("match", { match: m });
    this.#schedule();
    this.onChange();
  }
  stop() { this.#stopSong(); clearTimeout(this.#autoTimer); this.auto = false; for (const s of this.#streams) s.send("", null); this.#streams.clear(); }

  // ------------------------------------------------------------------ the API the overlay reads
  fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const json = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));
    if (path === "/me") return json({ key: { id: "rehearsal" } });
    if (path === "/tournaments") return json({ tournaments: [{ slug: SLUG, name: "Rehearsal (test mode)" }] });
    if (path === `/tournaments/${SLUG}`) {
      return json({ tournament: { name: "Rehearsal (test mode)", slug: SLUG }, teams: this.#teams, brackets: [],
        matches: this.#matches.map((m) => ({ id: m.id, name: `${m.name}: ${m.teamA.name} vs ${m.teamB.name}`, state: m.state, teamA: { name: m.teamA.name }, teamB: { name: m.teamB.name } })) });
    }
    const ev = /^\/matches\/([^/]+)\/events$/.exec(path);
    const match = ev && this.#matches.find((m) => m.id === decodeURIComponent(ev[1]));
    if (ev && !match) return json({ error: "No such match." }, 404);
    if (match) {
      const enc = new TextEncoder();
      let entry: { id: string; send: (event: string, data: unknown) => void } | null = null;
      const close = () => { if (entry) this.#streams.delete(entry); };
      const body = new ReadableStream<Uint8Array>({
        start: (c) => {
          entry = { id: match.id, send: (event, data) => { try { event ? c.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) : c.close(); } catch { close(); } } };
          this.#streams.add(entry);
          entry.send("match", { match });
          init?.signal?.addEventListener("abort", () => { close(); try { c.close(); } catch { /* already closed */ } });
        },
        cancel: close,
      });
      return Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    }
    return json({ error: "Not part of the rehearsal." }, 404);
  };

  /** Who is in the song right now, by video hole (a1, a2, b1, b2), and when it started; null between songs. */
  inSong(): { startedAt: number; holes: string[] } | null {
    const m = this.match, pm = this.#open(m);
    if (!this.#playing || !pm) return null;
    const holes = [...(pm.lineups[m.teamA.id] ?? []).map((_, i) => `a${i + 1}`), ...(pm.lineups[m.teamB.id] ?? []).map((_, i) => `b${i + 1}`)];
    return { startedAt: this.#playing.startedAt, holes };
  }
}

/**
 * Test mode's source. `videos`: replay-viewer addresses to put in the players' boxes while a song plays (recorded
 * replays standing in for the players' live ones), given the number of boxes; none leaves the boxes empty.
 */
export class RehearsalSource implements DataSource {
  readonly name = "rehearsal";
  readonly site: RehearsalSite;
  #inner: BscsSource;
  #videos: (n: number) => string[];
  #feeds: { key: number; feeds: Record<string, string> } | null = null;
  #emit: (d: OverlayData) => void = () => {};
  #last: OverlayData | null = null;
  #following = "";

  constructor(maps: MapData[], videos: (n: number) => string[] = () => []) {
    this.site = new RehearsalSite(maps);
    this.#videos = videos;
    this.#following = this.site.match.id;
    this.#inner = new BscsSource({ url: this.site.url, tournament: SLUG, match: this.#following, fetch: this.site.fetch }, "rehearsal");
    this.site.onChange = () => {
      // the next match is followed the moment it exists (the real source looks for a newer one every few seconds)
      if (this.site.match.id !== this.#following) { this.#following = this.site.match.id; this.#last = null; this.#inner.control("follow", { matchId: this.#following }); }
      else if (this.#last) this.#send(this.#last);
    };
  }
  #send(d: OverlayData) {
    this.#last = d;
    const song = this.site.inSong();
    if (!song) { this.#feeds = null; return this.#emit(d); }
    if (this.#feeds?.key !== song.startedAt) {
      const urls = this.#videos(song.holes.length);
      this.#feeds = { key: song.startedAt, feeds: Object.fromEntries(song.holes.map((h, i) => [h, urls[i]]).filter(([, u]) => u)) };
    }
    this.#emit({ ...d, feeds: { ...(d.feeds ?? {}), ...this.#feeds.feeds }, feedsStartAt: song.startedAt });
  }
  async start(emit: (d: OverlayData) => void, event: (e: EventMsg) => void, live?: (l: LiveState | null) => void) {
    this.#emit = emit;
    await this.#inner.start((d) => this.#send(d), event, live);
  }
  async stop() { this.site.stop(); await this.#inner.stop(); }
  playing() { return null; }      // nobody real is in a song: nothing is deafened, nobody's voice is held back
  roster() { return []; }
  control(action: string, args: Record<string, unknown>) { this.site.control(action, args); }
  status() {
    const s = this.site;
    return `TEST MODE · scripted match · ${s.step}${s.auto ? " · auto" : ""} · songs ${s.songSeconds} s${s.solo ? " · 2 v 1" : ""}`;
  }
  panel() { return { ...this.#inner.panel(), tournaments: [], rehearsal: { step: this.site.step, auto: this.site.auto, songSeconds: this.site.songSeconds, solo: this.site.solo, state: this.site.match.state } }; }
}

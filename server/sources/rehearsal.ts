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

/**
 * Real data to play the scripted match with, from the site (GET /api/v1/tournaments/:slug/rehearsal): a pool's maps,
 * the tournament's teams and players, its match format and scoring, who meets whom (a bracket's slots), and each
 * player's best known run on each map. Nothing is made on the site: the match exists only here.
 */
/** Which replay goes in which video box for the map being played, and when its song started (null: not yet). */
export interface Boxes { key: string; startedAt: number | null; holes: string[]; replays: (string | null)[] }
const CLOSE_AFTER_MS = 2_000, KEEP_BOXES_MS = 6_000;
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export interface Seed {
  tournament: { name: string; slug: string };
  bracket: { id: string; name: string } | null;
  pool: { id: string; name: string; maps: Match["pool"]["maps"] };
  format: Match["format"];
  scoring: { mode: string; curve: { padding: number; slope: number; perfectPoints: number } };
  teams: Team[];
  pairings: { name: string; a: string; b: string }[];
  runs: Record<string, Record<string, { accuracy: number; replay: string | null; source: string }>>;
  /** The bracket as the site sends it (GET /brackets/:id), shown as it stands on the Bracket scene. */
  bracketRaw?: unknown;
}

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
  /** How long a song lasts, in seconds; 0 = the whole map (the default with real data: the replays are the point). */
  songSeconds = 20;
  #closeTimer?: ReturnType<typeof setTimeout>;
  /** The boxes of the map just closed, kept a few seconds: the replays stay on until the scene has changed. */
  #kept: { until: number; boxes: Boxes } | null = null;
  /** One side fields a single player on the maps from now on. */
  solo = false;
  step = "";
  onChange: () => void = () => {};
  readonly seed: Seed | null;
  #curve = CURVE;
  #points = true;
  #format: Match["format"] = { playersPerMap: 2, tiebreaker: "DESIGNATED", pickBanSequence: SEQUENCE };
  #title = "Rehearsal (test mode)";

  constructor(maps: MapData[], private rand: () => number = Math.random, seed: Seed | null = null) {
    this.seed = seed && seed.teams.length >= 2 && seed.pool.maps.length >= 2 ? seed : null;
    if (this.seed) {
      const s = this.seed;
      this.#pool = s.pool.maps;
      this.#teams = s.teams;
      this.#curve = s.scoring.curve ?? CURVE;
      this.#points = s.scoring.mode === "MATCH_POINTS";
      this.#title = `${s.tournament.name} · rehearsal`;
      // as many picks and bans as the pool has maps for (one is kept for the tiebreaker, where there is one)
      // (the tiebreaker is a map set aside for it, or whichever map nobody picked or banned: LAST_REMAINING)
      const last = s.format.tiebreaker === "LAST_REMAINING";
      const tb = s.format.tiebreaker && s.format.tiebreaker !== "NONE" && (last || s.pool.maps.some((m) => m.isTiebreaker));
      const room = s.pool.maps.filter((m) => !m.isTiebreaker).length - (last ? 1 : 0);
      this.#format = { ...s.format, playersPerMap: Math.max(1, s.format.playersPerMap || 1), tiebreaker: tb ? s.format.tiebreaker : "NONE",
        pickBanSequence: (s.format.pickBanSequence?.length ? s.format.pickBanSequence : SEQUENCE).slice(0, room) };
      this.songSeconds = 0;
      this.reset();
      return;
    }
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
    const pairs = this.seed?.pairings ?? [];
    const pair = pairs.length ? pairs[i % pairs.length] : null;
    const team = (id: string) => this.#teams.find((t) => t.id === id);
    const [a, b] = pair && team(pair.a) && team(pair.b) ? [team(pair.a)!, team(pair.b)!]
      : i % 2 === 0 || this.#teams.length < 4 ? [this.#teams[0], this.#teams[1]] : [this.#teams[2], this.#teams[3]];
    const round = pairs.length ? Math.floor(i / pairs.length) : Math.floor(i / 2);
    this.#matches.push({
      id: `rm${i + 1}`, name: (pair ? pair.name : ["Semifinal 1", "Semifinal 2"][i % 2]) + (round > 0 ? ` (${round + 1})` : ""), state: "PICKBAN",
      scoring: { mode: this.#points ? "MATCH_POINTS" : "ACCURACY", curve: this.#curve }, taMode: true, ta: null,
      tournament: { name: this.#title, slug: SLUG },
      format: this.#format,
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
  #need(m: Match) { return Math.floor(m.plannedMaps.length / 2) + 1; }
  #open(m: Match): PlannedMap | null { return m.plannedMaps.find((p) => !p.scoresClosed) ?? null; }

  /** One step on: a ban or pick, then for each map lineups, loading, ready, the song, its scores, closing it. */
  next() {
    const m = this.match;
    if (this.#playing) return this.#finishSong();
    if (m.state === "COMPLETE") { this.#newMatch(); return this.#changed("the next match: picks and bans"); }
    if (m.pending) {
      const free = this.#pool.filter((p) => !p.isTiebreaker && !m.actions.some((a) => a.poolMapId === p.poolMapId));
      const map = free[Math.floor(this.rand() * free.length)];
      if (!map) { m.pending = null; m.state = "PLAYING"; this.#plan(m); return this.#changed("the pool has no map left to choose: on to the maps"); }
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
    this.#close(m, pm);
  }
  /** The picked maps in playing order, then the tiebreaker (as the site plans them once the picks are in). */
  #plan(m: Match) {
    const picks = m.actions.filter((a) => a.type === "PICK");
    const tb = m.format.tiebreaker === "NONE" ? undefined
      : m.format.tiebreaker === "LAST_REMAINING" ? this.#pool.find((p) => !m.actions.some((a) => a.poolMapId === p.poolMapId))
      : this.#pool.find((p) => p.isTiebreaker);
    const blank = (order: number, map: Match["pool"]["maps"][number], by: string | null): PlannedMap => ({
      order, poolMapId: map.poolMapId, matchMapId: `${m.id}-m${order}`, isTiebreaker: map === tb, pickedByTeamId: by, map,
      lineups: {}, scores: { [m.teamA.id]: [], [m.teamB.id]: [] }, goes: {}, scoresClosed: false, result: { winnerId: null, decided: false }, start: null,
    });
    m.plannedMaps = [...picks.map((a, i) => blank(i + 1, this.#pool.find((p) => p.poolMapId === a.poolMapId)!, a.teamId)), ...(tb ? [blank(picks.length + 1, tb, null)] : [])];
  }
  #lineups(m: Match, pm: PlannedMap) {
    const per = m.format.playersPerMap;
    // a different pairing each map, everyone getting a turn; with real runs known, whoever has one on this map first
    const field = (t: Team, n: number) => {
      const turn = t.players.map((_, i) => t.players[(pm.order - 1 + i) % t.players.length]);
      const known = this.seed?.runs[pm.poolMapId] ?? {};
      return [...turn.filter((p) => known[p.id]), ...turn.filter((p) => !known[p.id])].slice(0, Math.min(n, t.players.length)).map((p) => p.id);
    };
    pm.lineups = { [m.teamA.id]: field(m.teamA, per), [m.teamB.id]: field(m.teamB, this.solo ? Math.max(1, per - 1) : per) };
  }
  #ids(m: Match, pm: PlannedMap) { return [...(pm.lineups[m.teamA.id] ?? []), ...(pm.lineups[m.teamB.id] ?? [])]; }
  #status(m: Match, pm: PlannedMap, phase: string, state: string, startedAt?: number) {
    return { phase, ...(startedAt ? { startedAt: new Date(startedAt).toISOString() } : {}), players: this.#ids(m, pm).map((playerId) => ({ playerId, state })) };
  }

  #startSong(m: Match, pm: PlannedMap, targets?: Map<string, number>) {
    const startedAt = Date.now();
    // each player's own accuracy on this map where the site knows a run of theirs, else a made-up one
    const known = this.seed?.runs[pm.poolMapId] ?? {};
    const target = targets ?? new Map(this.#ids(m, pm).map((id) => [id, known[id]?.accuracy > 0 && known[id].accuracy <= 1 ? known[id].accuracy : 0.9 + this.rand() * 0.075]));
    pm.start = { ...pm.start, playRequestedAt: new Date().toISOString(), status: this.#status(m, pm, "playing", "playing", startedAt) };
    const tick = () => {
      const p = this.#playing;
      if (!p) return;
      if (Date.now() >= p.until) return this.#finishSong();
      this.#live(m, pm, p, "playing");
    };
    const seconds = this.songSeconds || Math.max(10, pm.map.duration || 120);
    this.#playing = { startedAt, until: startedAt + seconds * 1000, target, timer: setInterval(tick, 250) };
    this.#changed(`playing ${pm.map.name} (${this.songSeconds ? `${seconds} s` : `the whole map, ${fmt(seconds)}`})`);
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
        points: this.#points ? curvePoints(accuracy, pm.map.perfectAcc ?? null, this.#curve) : null };
    });
    for (const t of [m.teamA, m.teamB]) {
      const runs = runsOf(t);
      (pm.goes[t.id] ??= []).push({ ...this.#figures(runs), counted: false, complete: true, runs });
    }
    this.#score(m, pm);
    pm.start = { ...pm.start, status: { ...this.#status(m, pm, "finished", "finished", p.startedAt),
      players: this.#ids(m, pm).map((playerId) => ({ playerId, state: "finished", score: Math.round((p.target.get(playerId) ?? 0) * 1_000_000), accuracy: p.target.get(playerId) ?? 0 })) } };
    this.#lastStart = p.startedAt;
    this.#changed(`${pm.map.name} finished: scores in, map still open`);
    // a clean run closes its own map, as the site's worker does (a moment later here, so "Replay the map" and
    // "Complete now" can still catch it open): without it Picks & Bans said the map just played was up next
    clearTimeout(this.#closeTimer);
    this.#closeTimer = setTimeout(() => { if (this.match === m && this.#open(m) === pm && pm.start?.status?.phase === "finished" && !this.#playing) this.#close(m, pm); }, CLOSE_AFTER_MS);
  }
  #lastStart = 0;
  /** Maps won, as the site counts them: every map that is decided, its scores closed or not. */
  #count(m: Match) {
    const won = (id: string) => m.plannedMaps.filter((p) => p.result?.decided && p.result.winnerId === id).length;
    m.scoreboard = { a: won(m.teamA.id), b: won(m.teamB.id) };
  }
  #close(m: Match, pm: PlannedMap) {
    clearTimeout(this.#closeTimer);
    const boxes = this.boxes();
    if (boxes) { this.#kept = { until: Date.now() + KEEP_BOXES_MS, boxes }; setTimeout(() => this.onChange(), KEEP_BOXES_MS + 100); }
    pm.scoresClosed = true;
    this.#count(m);
    const need = this.#need(m);
    if (m.scoreboard.a >= need || m.scoreboard.b >= need || !this.#open(m)) return this.complete();
    this.#changed(`map ${pm.order} closed: ${m.scoreboard.a}-${m.scoreboard.b}`);
  }
  #figures(runs: Run[]) {
    const accs = runs.map((r) => r.accuracy ?? 0);
    if (!this.#points) {      // on accuracy: the plain mean decides
      const plain = accs.length ? accs.reduce((t, a) => t + a, 0) / accs.length : 0;
      return { accEquivalent: accs.length ? plain : null, points: null, key: plain };
    }
    const mean = accs.length ? accs.reduce((t, a) => t + rawCurve(a, this.#curve), 0) / accs.length : 0;
    return { accEquivalent: accs.length ? accuracyForRaw(mean, this.#curve) : null, points: runs.length ? runs.reduce((t, r) => t + (r.points ?? 0), 0) / runs.length : null, key: mean };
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
    const m = this.match;
    let pm = this.#open(m);
    if (pm?.start?.status?.phase !== "finished" && m.state !== "COMPLETE" && !this.#playing && !pm?.start) {
      // the map closed itself after its song: reopened first, as an organiser does on the site
      const last = [...m.plannedMaps].reverse().find((x) => x.scoresClosed && x.start?.status?.phase === "finished");
      if (last) {
        last.scoresClosed = false;
        pm = last;
      }
    }
    clearTimeout(this.#closeTimer);
    this.#kept = null;
    if (!pm || pm.start?.status?.phase !== "finished") return this.#changed("a map is replayed once its scores are in");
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
    else if (action === "speed") { const v = Number(args.value); this.songSeconds = v === 0 ? 0 : Math.max(3, Math.min(600, v || 20)); this.onChange(); }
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
    if (m.state !== "COMPLETE") this.#count(m);
    for (const s of this.#streams) if (s.id === m.id) s.send("match", { match: m });
    this.#schedule();
    this.onChange();
  }
  stop() { this.#stopSong(); clearTimeout(this.#autoTimer); clearTimeout(this.#closeTimer); this.auto = false; for (const s of this.#streams) s.send("", null); this.#streams.clear(); }

  // ------------------------------------------------------------------ the API the overlay reads
  fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const json = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));
    if (path === "/me") return json({ key: { id: "rehearsal" } });
    if (path === "/tournaments") return json({ tournaments: [{ slug: SLUG, name: this.#title }] });
    if (this.seed?.bracket && this.seed.bracketRaw && path === `/brackets/${this.seed.bracket.id}`) return json({ bracket: this.seed.bracketRaw });
    if (path === `/tournaments/${SLUG}`) {
      return json({ tournament: { name: this.#title, slug: SLUG }, teams: this.#teams, brackets: this.seed?.bracket && this.seed.bracketRaw ? [this.seed.bracket] : [],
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

  /**
   * Who is in the song right now, by video hole (a1, a2, b1, b2), when it started, and the replay to put in each
   * box (null: none known, the caller picks any). With real data: the player's own replay of this map; else another
   * tournament player's replay of it (the right map, the wrong hands); else one of the player's own showcase replays.
   */
  inSong(): Boxes | null { return this.#playing ? this.boxes() : null; }
  /**
   * The same from the moment the map is loading (startedAt null until the song starts: the viewers fetch the replays
   * meanwhile, so the boxes are not empty for the first seconds of the song), through the song, and for a few seconds
   * after the map closed (the boxes keep their replay until the scene has changed, as on a real match).
   */
  boxes(): Boxes | null {
    const m = this.match, pm = this.#open(m);
    if (!pm?.start) return this.#kept && Date.now() < this.#kept.until ? this.#kept.boxes : null;
    const a = pm.lineups[m.teamA.id] ?? [], b = pm.lineups[m.teamB.id] ?? [];
    const known = this.seed?.runs[pm.poolMapId] ?? {};
    const spare = Object.entries(known).filter(([id, r]) => r.replay && ![...a, ...b].includes(id)).map(([, r]) => r.replay!);
    const showcase = (id: string) => [m.teamA, m.teamB].flatMap((t) => t.players).find((p) => p.id === id)?.replays?.[0] ?? null;
    const used = new Set<string>();
    const replays = [...a, ...b].map((id) => {
      const pick = known[id]?.replay ?? spare.find((r) => !used.has(r)) ?? showcase(id);
      if (pick) used.add(pick);
      return pick ?? null;
    });
    const startedAt = this.#playing?.startedAt ?? (pm.start.status?.phase === "finished" ? this.#lastStart : null);
    return { key: `${m.id}/${pm.matchMapId}/${[...a, ...b].join()}`, startedAt, holes: [...a.map((_, i) => `a${i + 1}`), ...b.map((_, i) => `b${i + 1}`)], replays };
  }
  /** For the panel: what the match is played with, and how much of it is real. */
  about(): string {
    const s = this.seed;
    if (!s) return "made-up teams and scores";
    const players = s.teams.flatMap((t) => t.players.map((p) => p.id));
    const own = Object.values(s.runs).reduce((n, of) => n + Object.entries(of).filter(([id, r]) => players.includes(id) && r.replay).length, 0);
    return `${s.bracket ? `${s.bracket.name}, ` : ""}pool "${s.pool.name}" · ${s.teams.length} teams · ${own} of the players' own replays of these maps`;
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
  #videos: (wanted: (string | null)[]) => string[];
  #feeds: { key: string; feeds: Record<string, string> } | null = null;
  #emit: (d: OverlayData) => void = () => {};
  #last: OverlayData | null = null;
  #following = "";

  constructor(maps: MapData[], videos: (wanted: (string | null)[]) => string[] = () => [], seed: Seed | null = null) {
    this.site = new RehearsalSite(maps, Math.random, seed);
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
    const song = this.site.boxes();
    if (!song) { this.#feeds = null; return this.#emit(d); }
    if (this.#feeds?.key !== song.key) {
      const urls = this.#videos(song.replays);
      this.#feeds = { key: song.key, feeds: Object.fromEntries(song.holes.map((h, i) => [h, urls[i]]).filter(([, u]) => u)) };
    }
    this.#emit({ ...d, feeds: { ...(d.feeds ?? {}), ...this.#feeds.feeds }, ...(song.startedAt ? { feedsStartAt: song.startedAt } : {}) });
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
    return `TEST MODE · scripted match${s.seed ? ` (${s.seed.tournament.name})` : ""} · ${s.step}${s.auto ? " · auto" : ""} · songs ${s.songSeconds ? `${s.songSeconds} s` : "whole"}${s.solo ? " · 2 v 1" : ""}`;
  }
  panel() { return { ...this.#inner.panel(), tournaments: [], rehearsal: { about: this.site.about(), real: !!this.site.seed, step: this.site.step, auto: this.site.auto, songSeconds: this.site.songSeconds, solo: this.site.solo, state: this.site.match.state } }; }
}

// The replay playlist for Starting Soon / Intermission / BRB (any scene with a feed:main hole).
//
// The server owns the clock, so every overlay page (OBS, the panel preview, a second PC) shows the same moment of
// the same replay: `current.startAt` is when song time 0 happens (epoch ms), or `pausedAt` (song seconds) while no
// replay scene is on stream. Between songs there is a gap for the "up next" card: the next replay loads under it,
// and the song starts once an overlay says its viewer is ready (or after a timeout).
import type { Playlist, PlaylistItem, ReplayInfo } from "./model.ts";

const MIN_CARD_MS = 3200;      // the "up next" card stays at least this long
const START_AFTER_READY_MS = 900;
const READY_TIMEOUT_MS = 15_000;
const FADE_S = 1.2;            // overlays fade the music out over this long before pausing (overlay.js FADE_MS)

/**
 * Who a replay is of, for taking turns: the tournament player it was set for, else the player BeatLeader names, else
 * the replay itself (a link nobody could be told for, and a team's replay that names no player, are each their own).
 */
export function whose(x: PlaylistItem): string {
  const name = (x.player ?? x.info?.player ?? "").trim().toLowerCase();
  return name ? `player:${name}` : `replay:${x.ref}`;
}

const rand = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");

export function emptyPlaylist(): Playlist {
  return { items: [], mode: "shuffle", current: null, followTeams: true, queue: [], off: [] };
}

/** Song seconds right now (negative while the "up next" card is still up). */
export function position(p: Playlist, now = Date.now()): number | null {
  const c = p.current;
  if (!c) return null;
  if (c.pausedAt !== null) return c.pausedAt;
  if (c.startAt === null) return null;
  return (now - c.startAt) / 1000;
}

type TeamReplays = { name: string; replays: string[]; out?: boolean; players?: { name: string; replays: string[] }[] };

/** How many replays the queue shows ahead of the one playing. */
export const AHEAD = 5;

/**
 * Whose turn it is: every player in the pool gets one replay on before anyone gets a second, a second before anyone
 * gets a third, and so on. A player's turns are their replays here that have had theirs this round (`played`); of the
 * players with an unplayed replay, those with the fewest turns may go. The player on last (`last`) goes again only
 * when nobody else can. Returns every replay that may be drawn next. The caller starts the round over (empties
 * `played`) once everything in the pool has had its turn.
 */
export function eligible(pool: PlaylistItem[], played: Set<string>, last: PlaylistItem | null): PlaylistItem[] {
  if (pool.length <= 1) return pool;
  const fresh = pool.filter((x) => !played.has(x.id) && x.id !== last?.id);
  const turns = new Map<string, number>();
  for (const x of pool) if (played.has(x.id)) turns.set(whose(x), (turns.get(whose(x)) ?? 0) + 1);
  const least = Math.min(...fresh.map((x) => turns.get(whose(x)) ?? 0));
  const next = fresh.filter((x) => (turns.get(whose(x)) ?? 0) === least);
  const others = last ? next.filter((x) => whose(x) !== whose(last)) : next;
  return others.length ? others : next;
}
/** One of them at random: the player first, then one of their replays, so having eight is not eight times the chance. */
function draw(from: PlaylistItem[]): PlaylistItem | null {
  if (!from.length) return null;
  const owners = [...new Set(from.map(whose))], owner = owners[Math.floor(Math.random() * owners.length)];
  const theirs = from.filter((x) => whose(x) === owner);
  return theirs[Math.floor(Math.random() * theirs.length)];
}

/**
 * The tournament's teams plus the match's two sides. A side that is not one of the teams (a custom match: its own
 * name, players lent by the teams) brings replays the players' own teams already list: only those no team has are
 * added for it, else each would be in the list once per side it is on. `follow`: whose replays Getting Ready plays
 * for each side, its own name and the teams its replays come from.
 */
export function withSides(teams: TeamReplays[], sides: ({ name: string; replays?: string[] } | null | undefined)[]) {
  const all = new Map(teams.map((t) => [t.name.toLowerCase(), t]));
  const owner = new Map<string, string>();
  for (const t of teams) for (const ref of [...t.replays, ...(t.players ?? []).flatMap((p) => p.replays)]) owner.set(ref, t.name);
  const follow: string[] = [];
  for (const s of sides) {
    if (!s?.name) continue;
    follow.push(s.name);
    if (all.has(s.name.toLowerCase())) continue;
    const refs = s.replays ?? [];
    for (const ref of refs) if (owner.has(ref)) follow.push(owner.get(ref)!);
    const own = refs.filter((ref) => !owner.has(ref));
    if (own.length) all.set(s.name.toLowerCase(), { name: s.name, replays: own });
  }
  return { teams: [...all.values()], follow: [...new Set(follow)] };
}

export class PlaylistControl {
  private infoLoading = new Set<string>();
  private changed: (structural: boolean) => void;
  constructor(public p: Playlist, changed: (structural: boolean) => void) {
    // whatever changed, the queue is made good again before anyone is told
    this.changed = (structural) => { this.fill(); changed(structural); };
    // older show.json: a plain list of links
    this.p.items = (this.p.items ?? []).filter((x) => x?.id && x?.ref);
    this.p.mode = this.p.mode === "repeat" ? "repeat" : "shuffle";     // (older files: "order")
    this.p.queue ??= [];
    this.p.off ??= [];
    this.p.current ??= null;
    this.p.followTeams ??= true;
    this.p.played ??= [];
    this.p.scope = this.scope();
    if (this.p.current && !this.p.items.some((x) => x.id === this.p.current!.id)) this.p.current = null;
    this.fill();
    for (const it of this.p.items) if (!it.info) this.resolve(it);
  }

  get current(): PlaylistItem | null {
    return this.p.items.find((x) => x.id === this.p.current?.id) ?? null;
  }

  // ---------------------------------------------------------------- whose replays
  // The list holds the panel's own replays (items without a team: a caster's, a guest's, anything pasted in) and
  // the replays the tournament's players chose to show (items with `team` and `player`, kept in step with the data
  // source by setTeams). What plays:
  //   - Getting Ready is on and a match is up: a replay of someone about to play (else of their two teams)
  //   - any other time: the break mix, shuffled: the panel's own replays and those of every team still in the bracket
  private focus: { teams: string[]; players: string[] } | null = null;   // who is about to play (lower-case), on Getting Ready
  private out = new Set<string>();                                       // teams knocked out (lower-case)
  private pool(focus = this.focus): { kind: NonNullable<Playlist["scope"]>["kind"]; items: PlaylistItem[] } {
    const off = new Set(this.p.off ?? []);
    const items = this.p.items.filter((x) => !off.has(x.ref));       // switched off in the panel: never drawn
    const follow = this.p.followTeams !== false;
    const lc = (s?: string) => (s ?? "").toLowerCase();
    if (follow && focus) {
      const theirs = items.filter((x) => x.team && focus.teams.includes(lc(x.team)));
      const lineup = theirs.filter((x) => x.player && focus.players.includes(lc(x.player)));
      if (lineup.length) return { kind: "lineup", items: lineup };
      if (theirs.length) return { kind: "teams", items: theirs };
    }
    const special = items.filter((x) => !x.team);
    const stillIn = follow ? items.filter((x) => x.team && !this.out.has(lc(x.team))) : [];
    if (stillIn.length) return { kind: "mix", items: [...special, ...stillIn] };
    if (special.length) return { kind: "special", items: special };
    const all = follow ? items.filter((x) => x.team) : [];
    return all.length ? { kind: "all", items: all } : { kind: "none", items: [] };
  }
  private scope(): NonNullable<Playlist["scope"]> {
    const pool = this.pool();
    const names = pool.kind === "lineup" ? [...new Set(pool.items.map((x) => x.player!))] : pool.kind === "teams" ? [...new Set(pool.items.map((x) => x.team!))] : [];
    return { kind: pool.kind, names, out: [...new Set(this.p.items.filter((x) => x.team && this.out.has(x.team.toLowerCase())).map((x) => x.team!))] };
  }
  /** The break mix, whatever is on: Getting Ready's lineup is left out of it. */
  private mix() { return this.pool(null).items; }

  // ---------------------------------------------------------------- the queue
  // What plays after the replay that is on, in order, always AHEAD long: the server draws it in advance (whose turn it
  // is: see `eligible`), so the panel can show it, the stream can announce the next song, and a page can load it early.
  // An entry the operator put or moved there (`by: "panel"`) stays whatever the draw thinks, and so does the order
  // they left the rest in (`by: "order"`) while those may still play; the others are drawn
  // again as soon as they stop being fair (a team knocked out, a replay added, one cut short that is owed its turn).
  private fill() {
    const q = this.p.queue ?? [], pool = this.mix(), byId = new Map(this.p.items.map((x) => [x.id, x]));
    const played = new Set(this.p.played ?? []);
    let last = this.p.current && !this.p.current.passing ? this.current : null;
    const turn = (it: PlaylistItem) => { played.add(it.id); last = it; };
    /** everything has had its turn: they all get another */
    const round = () => { if (pool.every((x) => played.has(x.id))) for (const x of pool) played.delete(x.id); };
    if (last) turn(last);
    const next: NonNullable<Playlist["queue"]> = [];
    for (const e of q) {
      const it = byId.get(e.id);
      if (!it) continue;
      round();
      if (e.by === "order" ? !pool.includes(it) : !e.by && !eligible(pool, played, last).includes(it)) continue;
      next.push(e);
      turn(it);
    }
    while (next.length < AHEAD && pool.length) {
      round();
      const it = draw(eligible(pool, played, last));
      if (!it) break;
      next.push({ id: it.id });
      turn(it);
    }
    this.p.queue = next.slice(0, Math.max(AHEAD, next.filter((e) => e.by).length));
  }
  /** Put a replay in the queue: at the front ("play next") unless a place is given. */
  queueAdd(id: string, at = 0) {
    if (!this.p.items.some((x) => x.id === id)) return;
    // the others stay in the order the operator saw when they changed it
    const q = (this.p.queue ?? []).filter((e) => e.id !== id).map((e) => ({ ...e, by: e.by ?? "order" as const }));
    q.splice(Math.max(0, Math.min(q.length, Number(at) || 0)), 0, { id, by: "panel" });
    this.p.queue = q;
    this.changed(true);
  }
  /** Not this time: out of the queue, and its turn this round is given up (else the draw could bring it straight back). */
  queueSkip(id: string) {
    this.p.queue = (this.p.queue ?? []).filter((e) => e.id !== id);
    if (!this.p.played!.includes(id) && this.p.items.some((x) => x.id === id)) this.p.played = [...this.p.played!, id];
    this.changed(true);
  }
  /** Draw the whole queue again. */
  queueRedraw() { this.p.queue = []; this.changed(true); }
  /** Switch replays on or off (by id): one that is off stays in the list but is never drawn. */
  use(ids: string[], on: boolean) {
    const refs = this.p.items.filter((x) => ids.includes(x.id)).map((x) => x.ref);
    const off = new Set(this.p.off ?? []);
    for (const r of refs) on ? off.delete(r) : off.add(r);
    this.p.off = [...off];
    if (!on) this.p.queue = (this.p.queue ?? []).filter((e) => !ids.includes(e.id));
    this.p.scope = this.scope();
    this.changed(true);
  }

  /** A replay for Getting Ready is a glimpse, not a turn. */
  private passing(kind = this.pool().kind) { return kind === "lineup" || kind === "teams"; }

  /**
   * The data source's word on the teams: every team's replays (whose each is, and whether the team is out of the
   * bracket), and `focus`: who is about to play while Getting Ready is on (null any other time).
   * Replays that are new join the list, ones that are gone leave it. The replay that is playing is left to finish,
   * except across the line between a break and Getting Ready: there what should play now starts at once.
   */
  setTeams(teams: TeamReplays[],
    focus: { teams: string[]; players: string[] } | null, onAir: boolean) {
    const want = new Map<string, { team: string; player?: string; ref: string }>();
    for (const t of teams) {
      const owned = new Set<string>();
      for (const pl of t.players ?? []) for (const ref of pl.replays) { owned.add(ref); want.set(`${t.name}\n${pl.name}\n${ref}`, { team: t.name, player: pl.name, ref }); }
      for (const ref of t.replays) if (!owned.has(ref)) want.set(`${t.name}\n\n${ref}`, { team: t.name, ref });
    }
    const key = (x: PlaylistItem) => `${x.team}\n${x.player ?? ""}\n${x.ref}`;
    const before = this.p.items.length;
    let structural = false, joined = false;
    this.p.items = this.p.items.filter((x) => !x.team || want.has(key(x)));
    if (this.p.items.length !== before) structural = true;
    const have = new Set(this.p.items.filter((x) => x.team).map(key));
    for (const [k, w] of want) {
      if (have.has(k)) continue;
      const it: PlaylistItem = { id: rand(), ref: w.ref, info: null, team: w.team, ...(w.player ? { player: w.player } : {}) };
      this.p.items.push(it);
      this.resolve(it);
      structural = joined = true;
    }
    // newcomers get the same chance at the front of the queue as everyone: what the server drew is drawn again
    if (joined) this.p.queue = this.p.queue!.filter((e) => e.by);
    this.out = new Set(teams.filter((t) => t.out).map((t) => t.name.toLowerCase()));
    this.focus = focus && (focus.teams.length || focus.players.length)
      ? { teams: focus.teams.map((n) => n.toLowerCase()), players: focus.players.map((n) => n.toLowerCase()) } : null;
    const ids = new Set(this.p.items.map((x) => x.id));
    this.p.played = (this.p.played ?? []).filter((id) => ids.has(id));
    const scope = this.scope();
    const moved = JSON.stringify(scope) !== JSON.stringify(this.p.scope);
    this.p.scope = scope;
    const pool = this.pool();
    const cur = this.current;
    if (this.p.current && !cur) this.p.current = null;                 // the playing one was removed
    else if (cur && pool.items.length) {
      // Getting Ready has come on: someone about to play, now. Or it has gone: a fresh replay from the mix, not the
      // rest of the glimpse. Otherwise a replay that no longer belongs gives way only while nothing is on stream.
      const glimpse = this.passing(pool.kind);
      if (glimpse !== !!this.p.current!.passing) this.advance();
      else if (!pool.items.includes(cur) && !onAir) this.advance();
    }
    if (structural || moved) this.changed(structural);
  }
  setFollowTeams(on: boolean) {
    this.p.followTeams = on;
    this.p.scope = this.scope();
    this.changed(true);
  }
  /** Everything gets its turn again from now. */
  resetPlayed() { this.p.played = []; this.changed(true); }

  /** What plays after the current one (null while Getting Ready glimpses: those are picked as they come). */
  upNext(): PlaylistItem | null {
    if (this.passing()) return null;
    if (this.p.mode === "repeat" && this.current) return this.current;
    return this.p.items.find((x) => x.id === this.p.queue?.[0]?.id) ?? null;
  }

  // ---------------------------------------------------------------- editing
  add(refs: string[]) {
    for (const ref of refs.map((s) => String(s).trim()).filter(Boolean)) {
      const it: PlaylistItem = { id: rand(), ref, info: null };
      this.p.items.push(it);
      this.resolve(it);
    }
    this.p.scope = this.scope();
    this.changed(true);
  }
  /** Replace the whole list (the HTTP API's old `replays` action). Keeps items whose link stays. */
  set(refs: string[]) {
    const keep = new Map(this.p.items.filter((x) => !x.team).map((x) => [x.ref, x]));
    const teams = this.p.items.filter((x) => x.team);
    this.p.items = [...refs.map((s) => String(s).trim()).filter(Boolean).map((ref) => keep.get(ref) ?? { id: rand(), ref, info: null }), ...teams];
    for (const it of this.p.items) if (!it.info) this.resolve(it);
    if (this.p.current && !this.current) this.p.current = null;
    this.changed(true);
  }
  remove(id: string) {
    const wasCurrent = this.p.current?.id === id;
    const i = this.p.items.findIndex((x) => x.id === id);
    if (i < 0 || this.p.items[i].team) return;       // a team's replay is taken off where it was put on: the site
    this.p.items.splice(i, 1);
    this.p.played = (this.p.played ?? []).filter((x) => x !== id);      // its mark goes with it
    this.p.scope = this.scope();
    if (wasCurrent) { this.p.current = null; this.advance(); }
    this.changed(true);
  }
  setMode(mode: string) {
    this.p.mode = mode === "repeat" ? "repeat" : "shuffle";
    this.changed(true);
  }

  // ---------------------------------------------------------------- playing
  play(id: string) { this.switchTo(this.p.items.find((x) => x.id === id) ?? null); }
  next() { this.advance(); }
  /** The one that was on before this one; this one goes back to the front of the queue. */
  prev() {
    let id: string | undefined;
    while ((id = this.before.pop()) && !this.p.items.some((x) => x.id === id));
    if (!id) return this.restart();
    const cur = this.p.current;
    if (cur && !cur.passing) this.p.queue = [{ id: cur.id, by: "panel" }, ...(this.p.queue ?? []).filter((e) => e.id !== cur.id)];
    this.goingBack = true;
    this.play(id);
    this.goingBack = false;
  }
  private before: string[] = [];
  private goingBack = false;
  restart() { if (this.current) this.switchTo(this.current); }
  /** Empty the panel's own list. The teams' replays stay: they come from the data source. */
  clear() {
    this.p.items = this.p.items.filter((x) => x.team);
    if (this.p.current && !this.current) this.p.current = null;
    this.p.scope = this.scope();
    this.changed(true);
  }

  /** On to the next: a glimpse of the lineup on Getting Ready, else the front of the queue. */
  private advance() {
    if (this.passing()) return this.switchTo(this.glimpse(this.pool().items));
    // the one playing first: whether it has had its turn decides what is fair next (a glimpse has had none)
    this.credit();
    this.fill();
    const e = this.p.queue!.shift();
    this.switchTo(this.p.items.find((x) => x.id === e?.id) ?? null);
  }
  /**
   * Getting Ready's next glimpse: the lineup players take turns (the fewest glimpses first, at random among them, not
   * the one on now while anyone else can go), each going through their own replays before repeating one. Its marks
   * are its own: a glimpse is no turn in the break, and running out of glimpses must not wipe who had theirs there.
   */
  private glimpse(items: PlaylistItem[]): PlaylistItem {
    const byOwner = new Map<string, PlaylistItem[]>();
    for (const x of items) byOwner.set(whose(x), [...(byOwner.get(whose(x)) ?? []), x]);
    const now = this.current ? whose(this.current) : null;
    let owners = [...byOwner.keys()];
    if (owners.length > 1 && now !== null) owners = owners.filter((o) => o !== now);
    const least = Math.min(...owners.map((o) => this.glimpseTurns.get(o) ?? 0));
    owners = owners.filter((o) => (this.glimpseTurns.get(o) ?? 0) === least);
    const owner = owners[Math.floor(Math.random() * owners.length)];
    const theirs = byOwner.get(owner)!;
    let fresh = theirs.filter((x) => !this.glimpsed.has(x.id) && x.id !== this.p.current?.id);
    if (!fresh.length) {
      for (const x of theirs) this.glimpsed.delete(x.id);
      fresh = theirs.filter((x) => x.id !== this.p.current?.id);
      if (!fresh.length) fresh = theirs;
    }
    const it = fresh[Math.floor(Math.random() * fresh.length)];
    this.glimpsed.add(it.id);
    this.glimpseTurns.set(owner, least + 1);
    return it;
  }
  private glimpseTurns = new Map<string, number>();   // Getting Ready: glimpses per player
  private glimpsed = new Set<string>();   // Getting Ready's glimpses this round (kept apart from the break's `played`)
  private waitingSince = 0;     // when the current one started waiting with a replay scene on stream

  /**
   * The replay that is playing has had its turn if it is being played in a break (not as a glimpse on Getting Ready)
   * and has got at least half way: one cut short by the match starting, or skipped early, keeps its chance to be
   * seen whole.
   */
  private credit() {
    const c = this.p.current, pos = position(this.p);
    if (c && !c.passing && c.duration > 0 && pos !== null && pos >= c.duration * 0.5 && !this.p.played?.includes(c.id)) {
      this.p.played = [...(this.p.played ?? []), c.id];
    }
  }

  private switchTo(it: PlaylistItem | null) {
    this.credit();
    const passing = this.passing(), pool = this.mix();
    // every replay in the mix has had its turn: the round starts over (marks of replays outside it are kept)
    if (!passing && pool.length && pool.every((x) => this.p.played!.includes(x.id))) this.p.played = this.p.played!.filter((id) => !pool.some((x) => x.id === id));
    if (!this.goingBack && this.p.current && this.p.current.id !== it?.id) this.before = [...this.before.slice(-29), this.p.current.id];
    this.p.queue = (this.p.queue ?? []).filter((e) => passing || e.id !== it?.id);
    this.p.current = it
      ? { id: it.id, startAt: null, pausedAt: null, duration: it.info?.duration ?? 0, switchedAt: Date.now(), ready: false, ...(passing ? { passing: true } : {}) }
      : null;
    this.changed(true);
  }

  /** An overlay page reports on its viewer for the current item. */
  /**
   * What an overlay page says about the replay it is playing. `trusted`: the page gave the overlay key (OBS).
   * Any page may say its replay has loaded. A length is taken from any page only while none is known (a ScoreSaber
   * or file replay has none until a viewer has opened it: without one the replay would never end); a known length
   * is corrected, and a replay's end believed, only from a trusted page.
   */
  viewer(id: string, r: { ready?: boolean; duration?: number; ended?: boolean }, trusted = true) {
    const c = this.p.current;
    if (!c || c.id !== id) return;
    if (r.ready && !c.ready) { c.ready = true; this.changed(false); }
    const d = Number(r.duration);
    if ((trusted || !(c.duration > 0)) && d > 5 && d < 3600 && Math.abs(d - c.duration) > 0.05) { c.duration = d; this.changed(false); }
    const pos = position(this.p);
    if (trusted && r.ended && pos !== null && c.pausedAt === null && pos > Math.max(5, c.duration * 0.8)) this.finished();
  }

  private finished() {
    if (this.p.mode === "repeat" && !this.passing()) this.restart(); else this.advance();
  }

  /** Every ~250 ms. `onAir`: a scene with the replay hole is on stream. */
  tick(onAir: boolean, now = Date.now()) {
    const p = this.p;
    if (!p.current && onAir) {
      if (this.pool().items.length) this.advance();
    }
    const c = p.current;
    if (!c) return;
    if (c.startAt === null && c.pausedAt === null) {
      // waiting for the next replay to load under the "up next" card (the timeout only counts while it is on stream)
      if (!onAir) { this.waitingSince = 0; return; }
      this.waitingSince ||= now;
      if (c.ready || now - this.waitingSince > READY_TIMEOUT_MS) {
        c.startAt = Math.max(now + START_AFTER_READY_MS, c.switchedAt + MIN_CARD_MS);
        this.changed(false);
      }
      return;
    }
    if (!onAir && c.pausedAt === null) {
      const pos = position(p, now)!;
      c.pausedAt = pos >= 0 ? pos + FADE_S : pos;     // the music keeps going while it fades out
      this.changed(false);
    } else if (onAir && c.pausedAt !== null) {
      c.startAt = now - c.pausedAt * 1000;
      c.pausedAt = null;
      this.changed(false);
    }
    const pos = position(p, now);
    if (c.pausedAt === null && pos !== null && c.duration > 0 && pos >= c.duration + 0.4) this.finished();
  }

  // ---------------------------------------------------------------- who played what
  private async resolve(it: PlaylistItem) {
    if (this.infoLoading.has(it.id)) return;
    this.infoLoading.add(it.id);
    try {
      it.info = await replayInfo(it.ref);
      it.error = it.info ? undefined : "unknown replay link";
      if (this.p.current?.id === it.id && it.info?.duration && !this.p.current.duration) this.p.current.duration = it.info.duration;
    } catch (e) {
      it.error = (e as Error).message;
    } finally {
      this.infoLoading.delete(it.id);
      this.changed(true);
    }
  }
}

// ------------------------------------------------------------------ replay info (song, player) for a link
export function blScoreId(ref: string): string | null {
  const e = ref.trim();
  const m = /^(?:bl:)?(\d+)$/i.exec(e) ?? /beatleader\.(?:com|xyz|net)\/(?:score|replay)?\/?(?:\?scoreId=)?(\d+)/i.exec(e) ??
    /[?&]scoreIdBL=(\d+)/i.exec(e) ?? /replay\.beatleader\.(?:com|xyz)\/\?.*scoreId=(\d+)/i.exec(e);
  return m ? m[1] : null;
}

async function replayInfo(ref: string): Promise<ReplayInfo | null> {
  const bl = blScoreId(ref);
  if (bl) {
    const r = await fetch(`https://api.beatleader.com/score/${bl}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`BeatLeader: score ${bl} not found (${r.status})`);
    const s = await r.json();
    return {
      source: "beatleader",
      song: s.song?.name ?? "", subName: s.song?.subName ?? "", artist: s.song?.author ?? "", mapper: s.song?.mapper ?? "",
      cover: s.song?.cover ?? "", difficulty: prettyDiff(s.difficulty?.difficultyName ?? ""), stars: num(s.difficulty?.stars),
      duration: num(s.difficulty?.duration) ?? 0, player: s.player?.name ?? "", playerAvatar: s.player?.avatar ?? "",
      country: s.player?.country ?? "", acc: num(s.accuracy), fc: !!s.fullCombo, misses: (s.missedNotes ?? 0) + (s.badCuts ?? 0),
    };
  }
  if (/^https?:\/\/.+\.bsor$/i.test(ref.trim())) return await bsorInfo(ref.trim());
  if (/^ss:\d+$/i.test(ref.trim()) || /scoresaber\.com/i.test(ref)) {
    // ScoreSaber has no public "score by id" lookup; the viewer still plays it
    return { source: "scoresaber", song: "", subName: "", artist: "", mapper: "", cover: "", difficulty: "", stars: null, duration: 0, player: "", playerAvatar: "", country: "", acc: null, fc: false, misses: null };
  }
  return null;
}
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const prettyDiff = (d: string) => ({ ExpertPlus: "Expert+", Expert: "Expert", Hard: "Hard", Normal: "Normal", Easy: "Easy" } as Record<string, string>)[d] ?? d;

/** The info block at the start of a BeatLeader .bsor file: player, song, mapper, difficulty. */
async function bsorInfo(url: string): Promise<ReplayInfo | null> {
  const r = await fetch(url, { headers: { range: "bytes=0-8191" }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`replay file: ${r.status}`);
  const buf = new DataView(await r.arrayBuffer());
  let o = 0;
  const i32 = () => { const v = buf.getInt32(o, true); o += 4; return v; };
  const str = () => { const n = i32(); if (n < 0 || n > 2000) throw new Error("not a .bsor file"); const s = new TextDecoder().decode(new Uint8Array(buf.buffer, o, n)); o += n; return s; };
  if (i32() !== 0x442d3d69) throw new Error("not a .bsor file");
  o += 2;   // version, section type (0 = info)
  const f = ["version", "gameVersion", "timestamp", "playerID", "playerName", "platform", "trackingSystem", "hmd", "controller", "hash", "songName", "mapper", "difficulty"];
  const v: Record<string, string> = {};
  for (const k of f) v[k] = str();
  return {
    source: "file", song: v.songName, subName: "", artist: "", mapper: v.mapper, cover: v.hash ? `https://eu.cdn.beatsaver.com/${v.hash.toLowerCase()}.jpg` : "",
    difficulty: prettyDiff(v.difficulty), stars: null, duration: 0, player: v.playerName, playerAvatar: "", country: "", acc: null, fc: false, misses: null,
  };
}

// BSCompStats source: follows one match on a BSCompStats site over its live events stream
// (GET /api/v1/matches/:id/events, see BSCompStats docs/api.md) and turns it into the overlay's data contract,
// so every scene works the same as with the simulator.
//
// overlay.yaml:
//   source: bscompstats
//   bscompstats: { url: "http://127.0.0.1:3100", tournament: msu-test, match: "" }
// The API key is never in overlay.yaml (that file gets shared): set BSCS_KEY in the environment, or "bscsKey" in
// data/secrets.json. A read-only key is enough; the overlay only reads.
//
// TA-mode matches (the site's worker runs them through TournamentAssistant, BSCompStats docs/api.md "TA mode"): each
// planned map's `start.status.phase` says how far TA is (waiting / loading / ready / playing / finished), and while a
// song plays the same events stream sends `event: live` with every player's score about 4 times a second. This source
// turns both into the overlay's live state (phase loading/playing, numbers per side and lineup slot), and names each
// lineup player's TA live-replay stream for the video holes (`taLive`). Matches that are not in TA mode have no live
// play: a map is "waiting" until its scores are in, then the scores show as the map's result.
//
// Players using the One Fifteen mod come from the site's own feed (play-feed.ts), in any match: whoever is in the run of
// the map in hand is taken from there (`playLive`), the others from TA where the match has it. Nothing to set.
import { TUG_FULL, accuracyForRaw, blankSide, rawCurve, sidePoints, type BracketData, type DataSource, type EventMsg, fmtTime, type LiveState, type MapSlot, type OverlayData, type PlayerData, type PlayingNow, type PoolItem, type RosterPlayer, type ResultItem, type Side, type TeamInfo, type ScheduleItem, type SideData } from "../model.ts";
import { type FeedRun, PlayFeed } from "./play-feed.ts";

/**
 * Who is in a TA song in this match at `now`: null unless the next map's start says "playing" (so not while it
 * loads, not once it is finished, failed or cancelled, and not once its request is gone). `seen` remembers when a
 * song with no start time from the site was first seen, so that it too has an end.
 */
export function playingIn(m: Match, live: LiveEvent | null, now: number, seen: Map<string, number>): PlayingNow | null {
  if (!m.taMode) return null;
  const pm = m.plannedMaps.find((p) => !p.scoresClosed);
  const status = pm?.start?.requestedAt ? pm.start.status : null;
  if (!pm || status?.phase !== "playing") return null;
  const l = live?.matchMapId === pm.matchMapId ? live : null;
  if (l?.phase === "over") return null;
  const key = `${pm.matchMapId}:${pm.start!.requestedAt}`;
  let startedAt = l?.startedAt || (status.startedAt ? new Date(status.startedAt).getTime() : 0);
  if (!startedAt) {
    if (!seen.has(key)) { seen.clear(); seen.set(key, now); }
    startedAt = seen.get(key)!;
  }
  // the site itself ends a song 20 s after its length at the latest; a little more, and it cannot still be going
  const until = startedAt + (Number(pm.map.duration) || 600) * 1000 + 35_000;
  if (now > until) return null;
  const done = (id: string) => {
    const s = status.players?.find((x) => x.playerId === id)?.state;
    return (s !== undefined && s !== "playing") || !!l?.players.find((x) => x.playerId === id)?.finished;
  };
  const players = [...(pm.lineups[m.teamA.id] ?? []), ...(pm.lineups[m.teamB.id] ?? [])].filter((id) => !done(id));
  return players.length ? { run: `${key}:${startedAt}`, until, players } : null;
}

/** `fetch`: what the site is read with (test mode reads a stand-in site in this process: sources/rehearsal.ts).
 *  `feed`: the One Fifteen mod's live feed, where it is not at /mod/watch on the site's own address. */
export interface BscsOptions { url?: string; tournament?: string; match?: string; fetch?: typeof fetch; feed?: string }
/** Someone who may sign in to this overlay with their account on the site. */
export interface SitePerson { id: string; name: string | null; image: string | null }

// The parts of the BSCompStats match JSON this source reads.
interface PoolMap {
  poolMapId: string; name: string; mapper: string | null; artist?: string | null; coverImage: string | null;
  difficultyLabel: string; isTiebreaker: boolean; duration: number; perfectAcc?: number | null; category?: string | null; bpm?: number; hash?: string;
}
interface Run { playerId: string; playerName: string; score: number; accuracy: number | null; failed: boolean; points?: number | null; misses?: number | null }
interface Go { accEquivalent: number | null; points?: number | null; counted: boolean; complete: boolean; runs: Run[] }
export interface PlannedMap {
  order: number; poolMapId: string; matchMapId: string; isTiebreaker: boolean; pickedByTeamId: string | null; map: PoolMap;
  lineups: Record<string, string[]>; scores: Record<string, Run[]>; goes: Record<string, Go[]>;
  scoresClosed: boolean;
  /** `teams`: each team's counted figures (the site's own; absent for a team with nothing recorded, and from older sites). */
  result: { winnerId: string | null; decided: boolean; teams?: Record<string, { accEquivalent?: number | null } | undefined> };
  // a map run through TA: who asked for the start, and how far TA is ("loading" / "playing" / "finished" / "error")
  start?: { requestedAt?: string | null; playRequestedAt?: string | null;
    status?: { phase?: string | null; startedAt?: string | number | null; players?: { playerId: string; state: string; score?: number; accuracy?: number }[] } | null } | null;
}
/**
 * A map that was really played: its scores are closed AND someone has a run on it. Completing a match closes every
 * map's scores, the ones never played too; those are not results (no "played" pip, no result, not the last map).
 */
export function playedMap(p: Pick<PlannedMap, "scoresClosed" | "scores" | "goes">): boolean {
  if (!p.scoresClosed) return false;
  return Object.values(p.scores ?? {}).some((runs) => runs?.length) || Object.values(p.goes ?? {}).some((goes) => goes?.some((g) => g.runs?.length));
}
interface Team { id: string; name: string; color: string; logo?: string | null;
  players: { id: string; name: string; avatar: string | null; beatLeaderId?: string | null; taPlatformId?: string | null; replays?: string[];
    /** the Discord account they sign in to the site with, when the key's owner runs the tournament */ discordId?: string | null;
    sabers?: { left: string; right: string } | null }[] }
/** `event: live` of the match events stream: every lineup player's numbers while a song plays. */
export interface LiveEvent {
  matchId: string; matchMapId: string; phase: "playing" | "over"; startedAt: number; at: number;
  players: { playerId: string; teamId: string; slot: number; platformId: string; score: number; accuracy: number | null; combo: number; misses: number; songPosition: number; finished: boolean }[];
}
export interface Match {
  id: string; name: string; state: "PICKBAN" | "PLAYING" | "COMPLETE";
  scoring?: { mode?: string; curve?: { padding: number; slope: number; perfectPoints: number } } | null;
  taMode?: boolean; ta?: { host: string; port: number; liveUrl?: string } | null;
  tournament: { name: string; slug: string };
  format: { playersPerMap: number; tiebreaker: string; winCondition?: string; pickBanSequence: { actor: "COIN_WINNER" | "COIN_LOSER"; action: "PICK" | "BAN" }[] };
  teamA: Team; teamB: Team; coinFlipWinnerId: string | null; winnerId: string | null;
  pool: { maps: PoolMap[] };
  actions: { seq: number; type: "PICK" | "BAN"; teamId: string; poolMapId: string }[];
  pending: { seq: number; type: "PICK" | "BAN"; teamId: string; waitingForPoolMapId: string | null } | null;
  plannedMaps: PlannedMap[];
  scoreboard: { a: number; b: number };
}
interface Slot {
  key: string; section: string; round: number; position: number; state: string;
  teamA: { id: string; name: string } | null; teamB: { id: string; name: string } | null; winnerId: string | null;
  match: { id: string; state: string; a: number; b: number } | null;
  passThrough?: boolean;
  /** When it is to be played (ISO), and its place in the site's playing order (older sites send neither). */
  scheduledAt?: string | null; playOrder?: number;
}

/** A bracket slot's round in words: "Winners Final", "Losers Round 1", "Semifinal", "Grand Final". */
function roundName(s: Slot, slots: Slot[], double: boolean): string {
  if (s.section === "GF") return double ? "Grand Final" : "Final";
  const rounds = [...new Set(slots.filter((x) => x.section === s.section).map((x) => x.round))].sort((x, y) => x - y);
  const fromEnd = rounds.length - 1 - rounds.indexOf(s.round), n = rounds.indexOf(s.round) + 1;
  const side = !double ? "" : s.section === "L" ? "Losers " : "Winners ";
  if (fromEnd === 0) return `${side}Final`;
  if (fromEnd === 1 && s.section !== "L") return `${side}Semifinal`;
  if (fromEnd === 2 && s.section !== "L" && slots.filter((x) => x.section === s.section && x.round === s.round).length === 4) return `${side}Quarterfinal`;
  return `${side}Round ${n}`;
}
const b0 = (brackets: any[] | undefined, id: string | undefined) => brackets?.find((b) => b.id === id)?.format as string | undefined;

/**
 * The day's matches, in order: those with a time today (or a few hours either side of it), and the bracket's. A match
 * with neither is somebody's test or scrim, and is left out: the overlay's key also sees unlisted ones.
 */
export function scheduleOf(matches: any[], slots: Slot[], format: string | undefined, now: number): (ScheduleItem & { id: string })[] {
  const double = /double/i.test(format ?? "") || slots.some((s) => s.section === "L");
  const slotOf = new Map(slots.filter((s) => s.match).map((s) => [s.match!.id, s]));
  const timeOf = (s: Slot | undefined, m: any) => Date.parse(s?.scheduledAt ?? m?.scheduledAt ?? "") || 0;
  const row = (id: string, s: Slot | undefined, m: any): ScheduleItem & { id: string; order: number } => {
    const a = m?.teamA ?? s?.teamA, b = m?.teamB ?? s?.teamB, won = m?.winnerId ?? s?.winnerId;
    // the site's slot can have its two teams the other way round from the match
    const flip = !!m && !!s?.teamA && s.teamA.id !== m.teamA?.id;
    const state = won || m?.state === "COMPLETE" ? "done" as const : m && (m.state === "PLAYING" || (s?.match && s.match.a + s.match.b > 0)) ? "live" as const : "upcoming" as const;
    return {
      id, label: s ? roundName(s, slots, double) : m?.name ?? "", a: a?.name ?? "TBD", b: b?.name ?? "TBD",
      time: timeOf(s, m), order: s?.playOrder ?? 0, state, current: false,
      aScore: state === "upcoming" || !s?.match ? null : flip ? s.match.b : s.match.a, bScore: state === "upcoming" || !s?.match ? null : flip ? s.match.a : s.match.b,
      winner: !won ? null : won === a?.id ? "a" as const : won === b?.id ? "b" as const : null,
    };
  };
  const today = (t: number) => t > now - 12 * 3600_000 && t < now + 18 * 3600_000;
  const inDay = (s: Slot | undefined, m: any) => { const t = timeOf(s, m); return t ? today(t) : !!s; };
  const rows = matches.filter((m) => inDay(slotOf.get(m.id), m)).map((m) => row(m.id, slotOf.get(m.id), m));
  // bracket matches the site has not made yet: with a time today, or once a team is known for them
  rows.push(...slots.filter((s) => !s.match && !s.winnerId && (timeOf(s, null) || s.teamA || s.teamB) && inDay(s, null)).map((s) => row(s.key, s, null)));
  const rank = { done: 0, live: 1, upcoming: 2 };
  // The site's playing order goes by the times and also places a match without one; a match outside the bracket has
  // only its time.
  const byTime = (x: ScheduleItem, y: ScheduleItem) => x.time === y.time ? 0 : (x.time || Infinity) - (y.time || Infinity);
  rows.sort((x, y) => rank[x.state] - rank[y.state] || (x.order && y.order ? x.order - y.order : byTime(x, y)));
  // seven fit on the scene: what is over makes room first
  while (rows.length > 7 && rows[0].state === "done") rows.shift();
  return rows.slice(0, 7).map(({ order: _, ...x }) => x);
}
/** A team's matches so far in the bracket. */
export function soFar(teamId: string, slots: Slot[], people?: Map<string, { name: string; avatar: string }[]>): Pick<SideData, "record" | "path"> {
  const path = slots.filter((s) => s.winnerId && s.teamA && s.teamB && (s.teamA.id === teamId || s.teamB.id === teamId))
    // in the order they were played: the winners bracket, then the losers bracket, then the grand final
    .sort((x, y) => "WLG".indexOf(x.section[0]) - "WLG".indexOf(y.section[0]) || x.round - y.round).map((s) => {
    const isA = s.teamA!.id === teamId;
    return { won: s.winnerId === teamId, opponent: (isA ? s.teamB! : s.teamA!).name, people: people?.get((isA ? s.teamB! : s.teamA!).id) ?? [], score: s.match ? (isA ? `${s.match.a}-${s.match.b}` : `${s.match.b}-${s.match.a}`) : "" };
  });
  return { path, record: path.length ? { won: path.filter((p) => p.won).length, lost: path.filter((p) => !p.won).length } : null };
}

const RESULT_HOLD_MS = 15_000;   // how long "finished" (the map result banner) stays up after scores close

export class BscsSource implements DataSource {
  readonly name = "bscompstats";
  #emit: (d: OverlayData) => void = () => {};
  #event: (e: EventMsg) => void = () => {};
  #url: string;
  #tournament: string;
  #matchId: string;
  #key: string;
  #fetch: typeof fetch;
  #match: Match | null = null;
  #prev: Match | null = null;
  #bracket: BracketData | null = null;
  #matches: { id: string; label: string; state: string }[] = [];
  #schedule: (ScheduleItem & { id: string })[] = [];
  #seeds = new Map<string, number>();     // team id -> seed in the followed bracket
  #squads = new Map<string, { name: string; avatar: string }[]>();     // team id -> everyone on it
  #slots: Slot[] = [];                    // that bracket's matches
  #status = "not connected";
  #abort: AbortController | null = null;
  #timer?: ReturnType<typeof setInterval>;
  #finishedUntil = 0;
  /** The match being followed came after another one in this run (not: the overlay just started on it). */
  #afterAnother = false;
  #auto = true;          // no match picked in the panel: follow the newest unfinished one
  #holdTimer?: ReturnType<typeof setTimeout>;
  #live: (l: LiveState | null) => void = () => {};
  #lastLive: LiveEvent | null = null;     // the newest numbers of the song being played
  /** Each player's last live numbers before they finished, in the song being played (matchMapId|playerId). The
   *  site sends a finished player's combo as 0 (it has their result, and a result has no combo), and TA's status has
   *  none either: their combo went to 0x a second after the song ended (rig C5/C6). It stays at what it last was. */
  #lastNumbers = new Map<string, LiveEvent["players"][number]>();
  #liveOn = false;                        // this source has a live state out (so it must also take it back)
  #platformIds = new Map<string, string>();
  #out = new Set<string>();               // ids of teams knocked out of the bracket
  #teams: TeamInfo[] = [];                // every team entered in the tournament   // playerId -> TA platform id, as seen in live events

  // signing in with a site account (see signIn below): this key's id and sign-in address, and who is let in
  #keyId = "";
  #signInUrl = "";
  #people = new Map<string, SitePerson>();
  #tournaments: { slug: string; name: string }[] = [];
  #feedUrl: string;                       // the One Fifteen mod's live feed ("" = none: test mode)
  #feed: PlayFeed | null = null;
  #accessTimer?: ReturnType<typeof setInterval>;

  /** `onFollow`: the match picked in the panel ("" = automatic) and the tournament, to be remembered over a restart. */
  constructor(opts: BscsOptions, key: string, private onFollow: (matchId: string, tournament: string) => void = () => {}) {
    this.#url = (opts.url ?? "http://127.0.0.1:3100").replace(/\/+$/, "");
    this.#tournament = opts.tournament ?? "";
    this.#matchId = opts.match ?? "";
    this.#auto = !this.#matchId;
    this.#key = key;
    this.#fetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.#feedUrl = opts.feed || (opts.fetch ? "" : `${this.#url.replace(/^http/, "ws")}/mod/watch`);
  }

  async start(emit: (d: OverlayData) => void, event: (e: EventMsg) => void, live?: (l: LiveState | null) => void) {
    this.#emit = emit;
    this.#event = event;
    if (live) this.#live = live;
    if (!this.#key) this.#status = "no API key: set BSCS_KEY or bscsKey in data/secrets.json";
    await Promise.all([this.#refreshLists(), this.#refreshAccess()]);
    this.#timer = setInterval(() => this.#refreshLists(), 5_000);
    this.#accessTimer = setInterval(() => this.#refreshAccess(), 30_000);
    if (this.#matchId) this.#follow(this.#matchId);
    this.#push();
  }
  async stop() { clearTimeout(this.#holdTimer); clearInterval(this.#timer); clearInterval(this.#accessTimer); this.#abort?.abort(); this.#feed?.stop(); this.#feed = null; }
  status() { return `BSCompStats · ${this.#status}${this.#feed?.run && !this.#feed.fresh ? " · live feed of the mod is down, reconnecting" : ""}`; }

  /** The panel: which matches exist, and which one is followed. */
  panel() { return { following: this.#matchId, auto: this.#auto, matches: this.#matches, tournament: this.#tournament, tournaments: this.#tournaments, brackets: this.#brackets, pools: this.#pools }; }
  #brackets: { id: string; name: string }[] = [];
  #pools: { id: string; name: string }[] = [];
  /**
   * What test mode plays a scripted match with, from the followed tournament: `from` is "bracket:<id>" or "pool:<id>"
   * (see the site's GET /tournaments/:slug/rehearsal). Read-only; throws with the site's words when it will not say.
   */
  async rehearsal(from: string): Promise<Record<string, unknown>> {
    if (!this.#key || !this.#tournament) throw new Error("no tournament is followed");
    const [kind, id] = from.split(":");
    const seed = await this.#api(`/tournaments/${encodeURIComponent(this.#tournament)}/rehearsal?${kind === "pool" ? "pool" : "bracket"}=${encodeURIComponent(id ?? "")}`);
    const bracketRaw = seed.bracket?.id ? (await this.#api(`/brackets/${seed.bracket.id}`).catch(() => null))?.bracket : undefined;
    return { ...seed, bracketRaw };
  }

  // ---------------------------------------------------------------- signing in with a site account
  // The site sends a visitor back to this overlay with a code; this overlay trades the code for who they are, with
  // its key. Only someone the key's owner approved gets a code at all, and the list is read again every 30 s, so
  // a person taken off it is out of the panel within the minute.
  /** What the login page needs to offer "Sign in with BSCompStats", or null when the key is not set up for it. */
  signIn(): { site: string; keyId: string; returnTo: string } | null {
    return this.#keyId && this.#signInUrl ? { site: this.#url, keyId: this.#keyId, returnTo: this.#signInUrl } : null;
  }
  /** The person a sign-in code names. Throws with the site's own words when the code is not accepted. */
  async exchange(code: string): Promise<SitePerson> {
    const r = await this.#fetch(`${this.#url}/api/v1/connect/token`, {
      method: "POST", headers: { authorization: `Bearer ${this.#key}`, "content-type": "application/json" }, body: JSON.stringify({ code }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body?.user?.id) throw new Error(body?.error ?? `the site answered ${r.status}`);
    this.#people.set(body.user.id, body.user);
    return body.user;
  }
  /** Whether this person may (still) use the panel; and their name as the site has it now. */
  person(id: string): SitePerson | null { return this.#people.get(id) ?? null; }

  async #refreshAccess() {
    if (!this.#key) return;
    try {
      const me = await this.#api("/me");
      this.#keyId = me.key?.id ?? "";
      this.#signInUrl = String(me.key?.signInUrl ?? "").replace(/\/+$/, "");
      // a site from before sign-in and tournament lists existed answers 404 to these: then there is neither
      const [people, list] = await Promise.all([
        this.#signInUrl ? this.#api("/connect/people") : { people: [] },
        this.#api("/tournaments").catch(() => ({ tournaments: [] })),
      ]);
      this.#people = new Map((people.people ?? []).map((u: SitePerson) => [u.id, u]));
      this.#tournaments = (list.tournaments ?? []).map((t: { slug: string; name: string }) => ({ slug: t.slug, name: t.name }));
    } catch {
      // The site did not answer: keep what was last known. Nobody is signed out, or let in, by an outage.
    }
  }

  control(action: string, args: Record<string, unknown>) {
    if (action === "follow") {
      const id = String(args.matchId ?? "").trim().split("/").pop() ?? "";   // a match id, or a link to its page
      this.#auto = !id;
      if (id) this.#follow(id);
      else this.#refreshLists();
      this.onFollow(id, this.#tournament);
    }
    if (action === "tournament") {
      const slug = String(args.slug ?? "").trim().split("/").pop() ?? "";   // a tournament's address name, or a link to it
      if (!slug || slug === this.#tournament) return;
      // another tournament: nothing of the old one stays on screen, and its newest unfinished match is followed
      this.#tournament = slug;
      this.#auto = true;
      this.#matches = [];
      this.#teams = [];
      this.#bracket = null;
      this.#out = new Set();
      this.#status = "not connected";
      this.#follow("");
      this.onFollow("", slug);
      this.#refreshLists();
    }
  }

  // ---------------------------------------------------------------- connection
  async #api(path: string) {
    // (a site that takes the connection and never answers must not hold up whoever is waiting: starting, test mode off)
    const r = await this.#fetch(`${this.#url}/api/v1${path}`, { headers: { authorization: `Bearer ${this.#key}` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`${path}: ${r.status} ${(await r.text()).slice(0, 120)}`);
    return r.json();
  }

  async #refreshLists() {
    if (!this.#key || !this.#tournament) return;
    const asked = this.#tournament;
    try {
      const t = await this.#api(`/tournaments/${encodeURIComponent(asked)}`);
      if (asked !== this.#tournament) return;                 // the panel switched tournament while this was on its way
      this.#teams = (t.teams ?? []).map((team: Team) => this.#teamInfo(team));
      this.#brackets = (t.brackets ?? []).map((b: any) => ({ id: b.id, name: b.name }));
      this.#pools = (t.pools ?? []).map((p: any) => ({ id: p.id, name: p.name }));
      this.#matches = (t.matches ?? []).map((m: any) => ({ id: m.id, label: `${m.name || `${m.teamA?.name} vs ${m.teamB?.name}`}`, state: m.state }));
      // nothing picked in the panel: follow the newest match that isn't finished
      // (and one that was deleted while it was followed is let go: its stream can stay open, showing it forever)
      if (this.#auto) {
        const newest = [...this.#matches].reverse().find((m) => m.state !== "COMPLETE");
        const next = newest?.id ?? (this.#matches.some((m) => m.id === this.#matchId) ? this.#matchId : "");
        if (next !== this.#matchId) this.#follow(next);
      }
      const followed = (t.matches ?? []).find((m: any) => m.id === this.#matchId);
      const bracketId = followed?.bracketNode?.bracketId ?? t.brackets?.[0]?.id;
      if (!bracketId) { this.#seeds.clear(); this.#slots = []; }
      if (bracketId) {
        const b = await this.#api(`/brackets/${bracketId}`);
        this.#squads = new Map((t.teams ?? []).map((x: Team) => [x.id, x.players.map((p) => ({ name: p.name, avatar: this.#abs(p.avatar) }))]));
        this.#seeds = new Map((b.bracket?.teams ?? []).map((x: any) => [x.id, x.seed]));
        this.#slots = ((b.bracket?.slots ?? []) as Slot[]).filter((s) => !s.passThrough);
        this.#bracket = this.#bracketData(b.bracket);
        // Who is out of it: a loss is one decided slot where the other side won; one loss ends a single-elimination
        // bracket for a team, two a double-elimination one. (Counted, not read off who has moved on: a winner
        // waiting for an opponent is in no undecided slot either.)
        const losses = new Map<string, number>();
        for (const s of (b.bracket?.slots ?? []) as Slot[]) {
          if (s.passThrough || !s.winnerId || !s.teamA || !s.teamB) continue;
          const loser = s.winnerId === s.teamA.id ? s.teamB.id : s.winnerId === s.teamB.id ? s.teamA.id : null;
          if (loser) losses.set(loser, (losses.get(loser) ?? 0) + 1);
        }
        const allowed = /double/i.test(String(b.bracket?.format ?? "")) ? 2 : 1;
        const out = new Set([...losses].filter(([, n]) => n >= allowed).map(([id]) => id));
        const changed = out.size !== this.#out.size || [...out].some((id) => !this.#out.has(id));
        this.#out = out;
        if (changed) this.#teams = (t.teams ?? []).map((team: Team) => this.#teamInfo(team));
      }
      this.#schedule = scheduleOf(t.matches ?? [], this.#slots, b0(t.brackets, bracketId), Date.now());
      // the tournament answered: say so even before there is a match to follow (the match stream sets its own)
      if (!this.#matchId || /^tournament:|not connected/.test(this.#status)) {
        this.#status = this.#matchId ? "connecting…" : `connected to "${t.tournament?.name ?? this.#tournament}", no unfinished match to follow yet`;
      }
      this.#push();
    } catch (e) {
      if (asked === this.#tournament) this.#status = `tournament: ${(e as Error).message}`;
    }
  }

  /** A picture's address on the site: uploads are stored as a path ("/api/img/…"). */
  #abs(path: string | null | undefined): string {
    return !path ? "" : /^https?:\/\//i.test(path) ? path : path.startsWith("/") ? this.#url + path : "";
  }
  #teamInfo(team: Team): TeamInfo {
    const logoKind = !team.logo ? "star" : team.logo === "msu" ? "msu" : "image";
    return {
      name: team.name, logoKind, logo: logoKind === "image" ? this.#abs(team.logo) : "",
      replays: [...new Set(team.players.flatMap((p) => p.replays ?? []))],
      players: team.players.filter((p) => p.replays?.length).map((p) => ({ name: p.name, replays: p.replays! })),
      out: this.#out.has(team.id),
    };
  }

  #follow(id: string) {
    this.#abort?.abort();
    if (id && this.#matchId && id !== this.#matchId) this.#afterAnother = true;
    this.#matchId = id;
    // another match: the result banner being held was the old match's
    clearTimeout(this.#holdTimer);
    this.#finishedUntil = 0;
    this.#match = this.#prev = null;
    this.#lastLive = null;
    this.#lastNumbers.clear();
    this.#sendLive();
    this.#feed?.stop();
    this.#feed = null;
    this.#push();
    if (!id || !this.#key) return;
    if (this.#feedUrl) {
      let phase = "";
      const feed: PlayFeed = this.#feed = new PlayFeed(this.#feedUrl, this.#key, id, () => {
        if (this.#feed !== feed) return;
        const now = feed.run ? `${feed.run.id} ${feed.run.phase}` : "";
        if (feed.run?.phase === "done" && phase === `${feed.run.id} playing`) this.#event({ name: "songEnd" });
        phase = now;
        this.#sendLive();
        this.#push();
      });
      feed.start();
    }
    const abort = this.#abort = new AbortController();
    (async () => {
      let wait = 1000;
      while (!abort.signal.aborted) {
        try {
          this.#status = "connecting…";
          const r = await this.#fetch(`${this.#url}/api/v1/matches/${encodeURIComponent(id)}/events`, {
            headers: { authorization: `Bearer ${this.#key}`, accept: "text/event-stream" }, signal: abort.signal,
          });
          if (r.status === 404) {
            // the match is gone (deleted, or a fresh test database): nothing of it stays on screen, and the newest
            // one is followed
            this.#status = "followed match no longer exists, following the newest";
            this.#auto = true;
            this.#matchId = "";
            this.#match = this.#prev = null;
            this.#feed?.stop();
            this.#feed = null;
            this.#push();
            this.onFollow("", this.#tournament);
            this.#refreshLists();
            return;
          }
          if (!r.ok || !r.body) throw new Error(`${r.status} ${(await r.text()).slice(0, 120)}`);
          this.#status = "live";
          wait = 1000;
          this.#downSince = 0; this.#heardAt = Date.now();
          const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
          let buf = "";
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            this.#heardAt = Date.now();
            buf += value;
            let i;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const block = buf.slice(0, i);
              buf = buf.slice(i + 2);
              const ev = /^event: *(.*)$/m.exec(block)?.[1]?.trim();
              const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
              if (ev === "match" && data) this.#onMatch(JSON.parse(data).match ?? JSON.parse(data));
              if (ev === "live" && data) this.#onLive(JSON.parse(data));
            }
          }
          throw new Error("stream ended");
        } catch (e) {
          if (abort.signal.aborted) return;
          this.#downSince ||= Date.now();
          this.#status = `reconnecting (${(e as Error).message})`;
          await new Promise((res) => setTimeout(res, wait));
          wait = Math.min(15_000, wait * 2);
        }
      }
    })();
  }

  /**
   * Whether the match is over, and who won. The site says so once an organiser completes it; before that, a match
   * won on maps is over as soon as one side has the maps it needs (3-1 in a best of five: the tiebreaker is still
   * on the plan, but nobody will play it). A map that has been started anyway, in TA or in the One Fifteen mod, is
   * played: not over.
   */
  #over(m: Match): { over: boolean; winner: Side | null } {
    const sideOf = (teamId: string | null): Side | null => (teamId === m.teamA.id ? "a" : teamId === m.teamB.id ? "b" : null);
    if (m.state === "COMPLETE") return { over: true, winner: sideOf(m.winnerId) };
    if (m.format.winCondition === "AGGREGATE_MARGIN") return { over: false, winner: null };
    if (m.plannedMaps.find((p) => !p.scoresClosed)?.start?.requestedAt || this.#run(m)) return { over: false, winner: null };
    const picks = m.format.pickBanSequence.filter((s) => s.action === "PICK").length;
    const slots = picks + (m.format.tiebreaker && m.format.tiebreaker !== "NONE" ? 1 : 0);
    const need = Math.floor(slots / 2) + 1;
    const won = (teamId: string) => m.plannedMaps.filter((p) => p.scoresClosed && p.result.winnerId === teamId).length;
    const winner: Side | null = won(m.teamA.id) >= need ? "a" : won(m.teamB.id) >= need ? "b" : null;
    return { over: !!winner, winner };
  }

  // ---------------------------------------------------------------- events from match changes
  #onMatch(m: Match) {
    const prev = this.#prev;
    this.#match = m;
    const idx = (poolMapId: string) => m.pool.maps.findIndex((p) => p.poolMapId === poolMapId);
    const sideOf = (teamId: string | null): Side | undefined => (teamId === m.teamA.id ? "a" : teamId === m.teamB.id ? "b" : undefined);
    // a map is up: the next one to play is known and nobody has a pick or ban to make first (the last pick of the
    // pick/ban phase, a pick made between maps, or the map before it closing with this one already picked)
    const upNext = (x: Match) => (!this.#over(x).over && !(x.pending && !x.pending.waitingForPoolMapId)
      ? x.plannedMaps.find((p) => !p.scoresClosed)?.matchMapId ?? null : null);
    if (!prev) {
      // A match seen for the first time. One that follows another (the next bracket match) starts the show's match
      // scenes wherever it has got to: picked, lined up and loaded within seconds, it was never seen with no picks,
      // and the last match's Final stayed up until the song began.
      const fresh = !m.actions.length && m.state === "PICKBAN";
      if (fresh || (this.#afterAnother && !this.#over(m).over)) {
        this.#event({ name: "matchStart" });
        if (!fresh && upNext(m)) this.#event({ name: "mapNext", why: "pick" });
      }
      // Found already decided (the overlay, or its source, started after the match ended): what a decided match
      // does to the scenes still happens, or Match / Getting Ready stayed up on a finished match for good.
      else if (this.#over(m).over) this.#event({ name: "matchEnd", side: this.#over(m).winner ?? undefined });
      this.#afterAnother = false;
    } else {
      // decided, and then not (opened again, or a replay called on the deciding map): its scenes again, not Final
      if (this.#over(prev).over && !this.#over(m).over) this.#event({ name: "matchStart" });
      for (const a of m.actions.slice(prev.actions.length)) {
        this.#event({ name: a.type === "PICK" ? "mapPick" : "mapBan", item: idx(a.poolMapId), side: sideOf(a.teamId) });
      }
      const picksLeft = (x: Match) => x.format.pickBanSequence.length - x.actions.length;
      if (picksLeft(prev) > 0 && picksLeft(m) <= 0) this.#event({ name: "picksDone" });
      for (const pm of m.plannedMaps) {
        const was = prev.plannedMaps.find((p) => p.matchMapId === pm.matchMapId);
        // TA says every player is done with the song (finished, failed or gone), before the referee closes the map
        const over = (p?: PlannedMap) => (p?.start?.status?.phase === "finished" ? p.start.requestedAt ?? "" : null);
        if (!pm.scoresClosed && over(pm) !== null && over(pm) !== over(was)) this.#event({ name: "songEnd" });
        if (playedMap(pm) && !(was && playedMap(was))) {
          this.#finishedUntil = Date.now() + RESULT_HOLD_MS;
          clearTimeout(this.#holdTimer);
          this.#holdTimer = setTimeout(() => this.#push(), RESULT_HOLD_MS + 50);
          this.#event({ name: "mapEnd", side: sideOf(pm.result.winnerId) });
        }
      }
      if (this.#over(m).over && !this.#over(prev).over) this.#event({ name: "matchEnd", side: this.#over(m).winner ?? undefined });
      // "pick": this update carries the pick (or ban) that settled it; "result": nothing was chosen just now, the map
      // before it ended and this one was already waiting
      if (upNext(m) && upNext(m) !== upNext(prev)) this.#event({ name: "mapNext", why: m.actions.length > prev.actions.length ? "pick" : "result" });
    }
    this.#prev = m;
    this.#sendLive();
    this.#push();
  }

  // ---------------------------------------------------------------- live play (TA mode)
  #onLive(l: LiveEvent) {
    if (!this.#match || l.matchId !== this.#match.id) return;
    for (const p of l.players ?? []) if (p.platformId) this.#platformIds.set(p.playerId, p.platformId);
    this.#lastLive = l;
    for (const k of this.#lastNumbers.keys()) if (!k.startsWith(`${l.matchMapId}|`)) this.#lastNumbers.delete(k);
    for (const p of l.players ?? []) if (!p.finished) this.#lastNumbers.set(`${l.matchMapId}|${p.playerId}`, p);
    this.#sendLive();
  }

  /** The One Fifteen mod's run of this map, unless the map was started again in TA after it. */
  #runOf(p: PlannedMap): FeedRun | null {
    const run = this.#feed?.run;
    if (!run || run.mapId !== p.poolMapId) return null;
    return run.phase === "done" && Date.parse(p.start?.requestedAt ?? "") > (run.startAt ?? 0) ? null : run;
  }
  /**
   * A map whose song is over and whose scores are in, but which the referee has not closed yet. The site never closes
   * a map played on the One Fifteen mod by itself. It is shown as played: its result is up, and the map after it is the
   * one up next. A restart of it (a replay) takes it out of this again.
   */
  #awaiting(m: Match, p: PlannedMap): boolean {
    if (p.scoresClosed || p.result?.decided !== true) return false;
    if (![m.teamA, m.teamB].every((t) => (p.scores?.[t.id]?.length ?? 0) > 0 || (p.goes?.[t.id] ?? []).some((g) => g.runs?.length))) return false;
    const run = this.#runOf(p), ta = p.start?.status?.phase ?? "";
    if (run && run.phase !== "done") return false;
    if (ta === "finished") return true;
    if (p.start?.requestedAt && ta !== "error") return false;      // (players of both kinds: those on TA are not done)
    // its run is over, or the mod is on another map by now (with TA in the match: on a map after it, TA's own order being the rule)
    if (!m.taMode && this.#feed?.run) return true;
    return !!run || (m.plannedMaps.find((x) => x.poolMapId === this.#feed?.run?.mapId)?.order ?? 0) > p.order;
  }
  /** The map with open scores that the One Fifteen mod's run is for: the one to play now, or one just played. */
  #runMap(m: Match): PlannedMap | null {
    const pm = m.plannedMaps.find((p) => !p.scoresClosed && !!this.#runOf(p));
    // the maps need not be played in their order: one that is on is on (with TA in the match, TA's own order is the rule)
    if (pm && !m.taMode && this.#feed!.run!.phase !== "done") return pm;
    return pm && m.plannedMaps.every((p) => p.scoresClosed || p.order >= pm.order || this.#awaiting(m, p)) ? pm : null;
  }
  #run(m: Match): FeedRun | null { return this.#runMap(m) ? this.#feed!.run : null; }
  /** Whether this player plays the map in hand with the One Fifteen mod. In a TA match someone in the run whose game has
   *  not shown up is taken to be on TA. */
  #onMod(m: Match, run: FeedRun | null, id: string): boolean {
    const p = run?.players.find((x) => x.id === id);
    return !!p && (!m.taMode || p.online || p.state !== "waiting" || this.#feed!.has(id));
  }
  /** What is live: from TA, from the One Fifteen mod, or each player from their own. */
  #liveState(): LiveState | null {
    const m = this.#match;
    if (!m || this.#over(m).over) return null;
    const run = this.#run(m), ta = this.#taState(m), mod = this.#modState(m, run);
    const pm = this.#runMap(m);
    if (!mod || !ta || !pm || pm !== m.plannedMaps.find((p) => !p.scoresClosed)) return mod ?? ta;
    const each = (team: string, side: "a" | "b") => (pm.lineups[team] ?? []).map((id, i) => (this.#onMod(m, run, id) ? mod : ta).players?.[side]?.[i] ?? {});
    return { ...(mod.phase === "playing" ? mod : ta), players: { a: each(m.teamA.id, "a"), b: each(m.teamB.id, "b") } };
  }
  /** The live state of a run. The numbers are not in it: main.ts looks them up for the moment on screen (`playId`). */
  #modState(m: Match, run: FeedRun | null): LiveState | null {
    const pm = this.#runMap(m);
    if (!pm || !run || !["loading", "entering", "playing"].includes(run.phase)) return null;
    const blank = (id: string) => ({ acc: null, score: 0, combo: 0, misses: 0, finished: false, ...(this.#onMod(m, run, id) ? { playId: id, runId: run.id } : {}) });
    const state = {
      matchId: m.id, duration: Number(pm.map.duration) || 0, time: 0,
      players: { a: (pm.lineups[m.teamA.id] ?? []).map(blank), b: (pm.lineups[m.teamB.id] ?? []).map(blank) },
    };
    if (run.phase === "playing") return { ...state, phase: "playing", startedAt: run.startAt ? run.startAt - this.#feed!.clock : undefined };
    const states = run.players.map((p) => p.state);
    const load = states.every((s) => ["loaded", "entering", "ready", "playing"].includes(s)) ? "ready" : run.players.some((p) => p.state === "waiting" && !p.online) ? "waiting" : "loading";
    return { ...state, phase: "loading", load };
  }
  /** The feed the pages get their pictures from and the numbers are looked up in. */
  feed(): PlayFeed | null { return this.#feed; }

  /** The overlay's live state, from the next map's TA status and the newest live numbers; null = nothing live. */
  #taState(m: Match): LiveState | null {
    if (!m.taMode) return null;
    const pm = m.plannedMaps.find((p) => !p.scoresClosed);
    const phase = pm?.start?.requestedAt ? pm.start.status?.phase : null;
    if (!pm || !phase) return null;
    const l = this.#lastLive?.matchMapId === pm.matchMapId ? this.#lastLive : null;
    const sides = (f: (playerId: string) => Partial<PlayerData>) => ({
      a: (pm.lineups[m.teamA.id] ?? []).map(f), b: (pm.lineups[m.teamB.id] ?? []).map(f),
    });
    const duration = Number(pm.map.duration) || 0;
    if (phase === "waiting" || phase === "loading" || phase === "ready") {
      return { matchId: m.id, phase: "loading", load: phase, time: 0, duration, players: sides(() => ({ acc: null, score: 0, combo: 0, misses: 0, finished: false })) };
    }
    if (phase !== "playing" || l?.phase === "over") return null;      // finished, error; or the song just ended
    const status = pm.start!.status!;
    const startedAt = l?.startedAt ?? (status.startedAt ? new Date(status.startedAt).getTime() : 0);
    return {
      matchId: m.id, phase: "playing", duration, startedAt: startedAt || undefined,
      time: l ? Math.max(0, ...l.players.map((p) => p.songPosition || 0)) : startedAt ? Math.max(0, (Date.now() - startedAt) / 1000) : 0,
      players: sides((id) => {
        const p = l?.players.find((x) => x.playerId === id);
        const was = this.#lastNumbers.get(`${pm.matchMapId}|${id}`);
        if (p) return { acc: p.accuracy, score: p.score, combo: p.finished && !p.combo ? was?.combo ?? 0 : p.combo, misses: p.misses, finished: !!p.finished };
        // before the first numbers (or a player the feed doesn't have): what the status knows
        const s = status.players?.find((x) => x.playerId === id);
        const done = s?.state === "finished" || s?.state === "failed" || s?.state === "quit";
        if (was) return { acc: done ? s?.accuracy ?? was.accuracy : was.accuracy, score: done && s?.score ? s.score : was.score, combo: was.combo, misses: was.misses, finished: !!done || !!was.finished };
        return { acc: done ? s?.accuracy ?? null : null, score: s?.score ?? 0, combo: 0, misses: 0, finished: !!done };
      }),
    };
  }
  // ---------------------------------------------------------------- who is in a song (for the bot that deafens)
  #heardAt = 0;                            // when the site's stream last sent anything (it sends every 20 s at least)
  #downSince = 0;                          // when the stream dropped (0: it is up)
  #seenPlaying = new Map<string, number>(); // a song whose start time the site did not give: when it was first seen
  /**
   * Who is in a TA song this instant, straight from the site (the stream delay does not apply). null whenever that
   * cannot be vouched for: no song, a finished or cancelled one, or a stream to the site that has gone quiet (then
   * its end could be missed, so nobody is said to be playing).
   */
  playing(): PlayingNow | null {
    const m = this.#match;
    if (!m || this.#over(m).over) return null;
    const ta = this.#playingTa(m), mod = this.#playingMod(m);
    if (!ta || !mod) return ta ?? mod;
    return { run: `${ta.run}|${mod.run}`, until: Math.max(ta.until, mod.until), players: [...new Set([...ta.players, ...mod.players])] };
  }
  #playingMod(m: Match): PlayingNow | null {
    const run = this.#run(m), feed = this.#feed;
    if (!run?.startAt || run.phase !== "playing" || !feed?.fresh) return null;
    const until = run.startAt - feed.clock + (Number(this.#runMap(m)?.map.duration) || 600) * 1000 + 35_000;
    const players = run.players.filter((p) => p.state === "playing").map((p) => p.id);
    return players.length && Date.now() < until ? { run: run.id, until, players } : null;
  }
  #playingTa(m: Match): PlayingNow | null {
    const now = Date.now();
    if ((this.#downSince && now - this.#downSince > 5_000) || now - this.#heardAt > 45_000) return null;
    return playingIn(m, this.#lastLive, now, this.#seenPlaying);
  }
  /** Everyone on the two teams of the match in hand, with the Discord account the site knows for each. */
  roster(): RosterPlayer[] {
    const m = this.#match;
    return m ? [m.teamA, m.teamB].flatMap((t) => t.players.map((p) => ({ id: p.id, name: p.name, team: t.name, discordId: p.discordId || null }))) : [];
  }

  #sendLive() {
    const l = this.#liveState();
    if (!l && !this.#liveOn) return;       // nothing of ours is out: leave a live state set by a tool alone
    this.#liveOn = !!l;
    this.#live(l);
  }

  // ---------------------------------------------------------------- the data contract
  #push() {
    const m = this.#match;
    if (!m) return this.#emit(this.#empty());
    const A = m.teamA, B = m.teamB;
    const sideOf = (teamId: string | null): Side | null => (teamId === A.id ? "a" : teamId === B.id ? "b" : null);
    const teamOf = (s: Side) => (s === "a" ? A : B);
    const nameOf = (s: Side | null) => (s ? teamOf(s).name : "");
    const perMap = Math.max(1, m.format.playersPerMap || 1);
    const picks = m.format.pickBanSequence.filter((s) => s.action === "PICK").length;
    const slots = picks + (m.format.tiebreaker && m.format.tiebreaker !== "NONE" ? 1 : 0);
    const need = Math.floor(slots / 2) + 1;
    const { over, winner } = this.#over(m);

    const awaiting = (p: PlannedMap) => this.#awaiting(m, p);
    const played = (p: PlannedMap) => playedMap(p) || awaiting(p);
    const pending = over ? [] : m.plannedMaps.filter(awaiting);
    // the One Fifteen mod's run and its map; then whether it is for the map in hand, and on
    const runMap = this.#runMap(m);
    const current = over ? null : runMap && !awaiting(runMap) ? runMap : m.plannedMaps.find((p) => !p.scoresClosed && !awaiting(p)) ?? null;
    const run = current && runMap === current ? this.#run(m) : null;
    const inGame = !!run && run.phase !== "done";
    // the last map really played (one closed unplayed when the match was completed early is not it)
    const justPlayed = m.plannedMaps.find((p) => awaiting(p) && !!this.#runOf(p));
    const lastClosed = justPlayed ?? [...m.plannedMaps].reverse().find(played) ?? null;
    const waiting = m.pending?.waitingForPoolMapId ?? null;
    const phase: OverlayData["match"]["phase"] =
      over ? "done"
      // the result stays up for a while, but not past the next map's start (then the live song is what is shown)
      : pending.length && !inGame ? "finished"
      : Date.now() < this.#finishedUntil && lastClosed && !current?.start?.requestedAt && !inGame ? "finished"
      : m.pending && !waiting ? "picks"
      : current ? "waiting"
      : "finished";

    const mapData = (p: PoolMap) => ({
      hash: p.hash ?? "", name: p.name, artist: p.artist ?? "", mapper: p.mapper ?? "", difficulty: p.difficultyLabel,
      category: p.category ?? (p.isTiebreaker ? "Tiebreaker" : ""), cover: p.coverImage ?? "", bpm: Math.round(p.bpm ?? 0),
      nps: 0, duration: p.duration, length: fmtTime(p.duration),
    });
    const curve = m.scoring?.mode === "MATCH_POINTS" ? m.scoring.curve ?? null : null;
    // A team's go on a map: the runs that count. Usually one whole go (the best, when a replay was called). Where
    // each player's best run counts (BEST_EACH) they can come from different goes: then no go is the counted one, and
    // the site's `scores` holds the runs that are. Before any run counts: the newest go, as it stands.
    const goOf = (pm: PlannedMap, s: Side): Pick<Go, "runs" | "accEquivalent" | "complete"> | null => {
      const id = teamOf(s).id;
      const goes = pm.goes?.[id] ?? [];
      const counted = goes.find((g) => g.counted);
      if (counted) return counted;
      const runs = pm.scores?.[id] ?? [];
      if (!runs.length) return goes.at(-1) ?? null;
      const accs = runs.map((r) => r.accuracy).filter((x): x is number => typeof x === "number");
      const mean = (f: (a: number) => number) => accs.reduce((t, a) => t + f(a), 0) / accs.length;
      // the site's own figure for the counted runs; worked out here only for a site that does not send it
      const own = !accs.length ? null : curve ? accuracyForRaw(mean((a) => rawCurve(a, curve)), curve) : mean((a) => a);
      return { runs, accEquivalent: pm.result?.teams?.[id]?.accEquivalent ?? own, complete: runs.length >= (pm.lineups?.[id]?.length || perMap) };
    };
    // What Match (and Picks & Bans, Final) show: the map whose result is up while it is ("finished": its name, number,
    // lineups, scores and lead), else the map to play next; with neither (the match over), the last one played.
    // Getting Ready shows the map to play next at all times: `next`.
    const focus = phase === "finished" ? lastClosed : current;
    const lineupMap = focus ?? lastClosed;
    const playersOn = (pm: PlannedMap | null, s: Side): PlayerData[] => {
      const team = teamOf(s);
      const ids = pm?.lineups[team.id] ?? [];
      const runs = pm ? goOf(pm, s)?.runs ?? [] : [];
      return ids.map((id) => {
        const p = team.players.find((x) => x.id === id);
        const run = runs.find((r) => r.playerId === id);
        return { name: p?.name ?? "?", avatar: this.#abs(p?.avatar), sabers: p?.sabers ?? null, score: run?.score ?? 0, acc: run?.accuracy ?? null,
          matchPoints: run?.points ?? null, combo: 0, misses: 0, finished: !!run };
      });
    };
    const playersOf = (s: Side) => playersOn(lineupMap, s);
    const side = (s: Side) => {
      const team = teamOf(s);
      const go = lineupMap ? goOf(lineupMap, s) : null;
      const other = lineupMap ? goOf(lineupMap, s === "a" ? "b" : "a") : null;
      return {
        ...blankSide(), ...this.#teamInfo(team), initials: team.name.slice(0, 1), points: m.scoreboard[s], // the site counts a map as soon as it is decided, closed or not
       
        avatar: perMap === 1 ? playersOf(s)[0]?.avatar ?? "" : "",
        players: playersOf(s), roster: team.players.map((p) => p.name),
        members: team.players.map((p) => ({ name: p.name, avatar: this.#abs(p.avatar) })), seed: this.#seeds.get(team.id) ?? null, ...soFar(team.id, this.#slots, this.#squads),
        // the side's points as the site gives them: the mean of its players' own (worked out from the runs that count)
        acc: go?.accEquivalent ?? null, matchPoints: sidePoints((go?.runs ?? []).map((r) => r.points)), score: (go?.runs ?? []).reduce((t, r) => t + (r.score || 0), 0),
        finished: !!go?.complete, leading: (go?.accEquivalent ?? 0) > (other?.accEquivalent ?? 0), winner: winner === s,
      };
    };

    const planned = new Map(m.plannedMaps.map((p) => [p.poolMapId, p]));
    const acts = new Map(m.actions.map((a) => [a.poolMapId, a]));
    const pool: PoolItem[] = m.pool.maps.map((p) => {
      const act = acts.get(p.poolMapId), pm = planned.get(p.poolMapId);
      const state: PoolItem["state"] = pm && pm === current ? "current" : pm && played(pm) ? "played"
        : act?.type === "BAN" ? "banned" : act?.type === "PICK" ? "picked" : p.isTiebreaker ? "tiebreaker" : "available";
      const by = sideOf(act?.teamId ?? pm?.pickedByTeamId ?? null);
      const w = pm && played(pm) ? sideOf(pm.result.winnerId) : null;
      return { ...mapData(p), state, by, byName: nameOf(by), order: pm?.order ?? null, winner: w, winnerName: nameOf(w) };
    });

    const results: ResultItem[] = m.plannedMaps.filter(played).map((p, n) => {
      const res = (s: Side) => {
        const g = goOf(p, s);
        const team = teamOf(s), runs = g?.runs ?? [], ids = p.lineups?.[team.id] ?? [];
        // in lineup order, as on Match
        const players = [...runs].sort((x, y) => ids.indexOf(x.playerId) - ids.indexOf(y.playerId)).map((r) => ({
          name: team.players.find((x) => x.id === r.playerId)?.name ?? r.playerName, avatar: this.#abs(team.players.find((x) => x.id === r.playerId)?.avatar),
          acc: r.accuracy, score: r.score || 0, misses: r.misses ?? null, matchPoints: r.points ?? null, failed: r.failed,
        }));
        return {
          acc: g?.accEquivalent ?? 0, score: players.reduce((t, r) => t + r.score, 0), matchPoints: sidePoints(runs.map((r) => r.points)), players,
          misses: players.length && players.every((r) => r.misses !== null) ? players.reduce((t, r) => t + r.misses!, 0) : null,
        };
      };
      const ra = res("a"), rb = res("b");
      const w = sideOf(p.result.winnerId);
      return { index: Math.min(slots, p.order) || n + 1, map: mapData(p.map), winner: w, winnerName: nameOf(w), pickedBy: sideOf(p.pickedByTeamId), a: ra, b: rb, diff: ra.acc - rb.acc };
    });

    const coin = m.coinFlipWinnerId;
    const actorSide = (actor: "COIN_WINNER" | "COIN_LOSER"): Side => {
      const winnerSide = sideOf(coin) ?? "a";
      return actor === "COIN_WINNER" ? winnerSide : winnerSide === "a" ? "b" : "a";
    };
    const steps = m.format.pickBanSequence.map((s, i) => {
      const by = actorSide(s.actor);
      return { type: s.action === "PICK" ? "pick" as const : "ban" as const, by, byName: nameOf(by), done: i < m.actions.length, current: !!m.pending && !waiting && i === m.pending.seq };
    });
    const nextSide = m.pending && !waiting ? sideOf(m.pending.teamId) : null;

    const mapSlots: MapSlot[] = Array.from({ length: slots }, (_, i) => {
      const p = m.plannedMaps.find((x) => x.order === i + 1);
      const tb = i === slots - 1 && slots > picks;
      const isPlayed = !!p && played(p);
      return {
        number: i + 1, label: tb ? "TB" : `MAP ${i + 1}`, tiebreaker: tb,
        // a map left unplayed (the match decided, or completed early, or closed without scores: skipped) is not
        // needed, whatever its scores say
        state: isPlayed ? "played" : p && p === current ? "current" : over || p?.scoresClosed ? "unneeded" : "upcoming",
        name: p?.map.name ?? "", winner: isPlayed ? sideOf(p!.result.winnerId) : null, winnerName: nameOf(isPlayed ? sideOf(p!.result.winnerId) : null),
      };
    });

    // the match over: the map that decided it stays up (its result is what is being announced)
    const shown = focus ?? (over ? lastClosed : null);
    const a = side("a"), b = side("b");
    const diff = (a.acc ?? 0) - (b.acc ?? 0);
    this.#emit({
      tournament: { name: m.tournament.name, short: "", round: m.name },
      match: {
        label: m.name, bestOf: slots, need, phase,
        // the map's own place in the match (MAP n on the pips), so a map skipped before it does not shift the count
        mapNumber: Math.min(slots, (focus ?? lastClosed)?.order ?? 1) || 1, load: "",
        winner, winnerName: nameOf(winner), maps: mapSlots, playersPerMap: perMap, solo: perMap === 1,
        scoring: m.scoring?.mode === "MATCH_POINTS" ? "points" : "accuracy",
        curve,
        perfectAcc: lineupMap?.map.perfectAcc ?? null,
      },
      a, b, diff,
      tug: 0.5 + Math.max(-1, Math.min(1, diff / TUG_FULL)) / 2,
      map: shown ? {
        ...mapData(shown.map), progress: shown.scoresClosed ? 1 : 0, time: fmtTime(0),
        pickedBy: sideOf(shown.pickedByTeamId), pickedByName: nameOf(sideOf(shown.pickedByTeamId)), tiebreaker: !!shown.isTiebreaker,
      } : null,
      // Getting Ready: the map to play next and who plays it, also while the map before it still has its result up
      next: current ? {
        map: { ...mapData(current.map), progress: 0, time: fmtTime(0), pickedBy: sideOf(current.pickedByTeamId),
          pickedByName: nameOf(sideOf(current.pickedByTeamId)), tiebreaker: !!current.isTiebreaker },
        number: Math.min(slots, current.order) || 1,
        a: { players: playersOn(current, "a") }, b: { players: playersOn(current, "b") },
      } : null,
      pool,
      picks: {
        next: nextSide && m.pending ? { type: m.pending.type === "PICK" ? "pick" : "ban", verb: m.pending.type === "PICK" ? "picking" : "banning", by: nextSide, byName: nameOf(nextSide) } : null,
        done: m.actions.length >= m.format.pickBanSequence.length,
        steps,
      },
      results,
      // the one played last, also when the maps were not played in their order
      last: results.find((r) => r.index === lastClosed?.order) ?? results.at(-1) ?? null,
      upNext: this.#schedule.filter((x) => x.state === "upcoming" && x.id !== m.id).slice(0, 3).map(({ label, a, b }) => ({ label, a, b })),
      schedule: this.#schedule.map(({ id, ...x }) => ({ ...x, current: id === m.id })),
      bracket: this.#bracket,
      teams: this.#teams,
      taLive: m.taMode && m.ta && current ? { relay: `${m.ta.host}:${m.ta.port}`, players: this.#taPlayers(m, current, perMap, run) } : null,
      playLive: current && run ? this.#modPlayers(m, current, perMap, run) : null,
    });
  }

  /** Video hole -> player id, for the players in the next map's lineups who play it with the One Fifteen mod. */
  #modPlayers(m: Match, pm: PlannedMap, perMap: number, run: FeedRun): Record<string, string> {
    return Object.fromEntries(([["a", m.teamA], ["b", m.teamB]] as const).flatMap(([side, team]) =>
      (pm.lineups[team.id] ?? []).map((id, i) => [perMap === 1 ? side : `${side}${i + 1}`, id]).filter(([, id]) => this.#onMod(m, run, id))));
  }

  /** Video hole -> TA platform id, for the players in the next map's lineups ("a"/"b" in a 1v1, else "a1", "a2", …). */
  #taPlayers(m: Match, pm: PlannedMap, perMap: number, run: FeedRun | null): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [side, team] of [["a", m.teamA], ["b", m.teamB]] as const) {
      (pm.lineups[team.id] ?? []).forEach((id, i) => {
        if (this.#onMod(m, run, id)) return;
        const p = team.players.find((x) => x.id === id);
        const platformId = this.#platformIds.get(id) ?? p?.taPlatformId ?? p?.beatLeaderId ?? "";
        if (platformId) out[perMap === 1 ? side : `${side}${i + 1}`] = String(platformId);
      });
    }
    return out;
  }

  #empty(): OverlayData {
    return {
      tournament: { name: "", short: "", round: "" },
      match: { label: "", bestOf: 0, need: 0, phase: "idle", mapNumber: 1, load: "", winner: null, winnerName: "", maps: [], playersPerMap: 1, solo: true },
      a: blankSide(), b: blankSide(), diff: 0, tug: 0.5, map: null, pool: [],
      picks: { next: null, done: false, steps: [] }, results: [], last: null, upNext: [], schedule: this.#schedule.map(({ id: _, ...x }) => x), bracket: this.#bracket, teams: this.#teams,
    };
  }

  /** BSCompStats bracket slots -> rounds of match boxes (winners, losers and grand final for double elimination). */
  #bracketData(b: { name: string; format?: string; slots: Slot[] } | null): BracketData | null {
    if (!b) return null;
    const box = (s: Slot) => ({
      a: s.teamA?.name ?? "TBD", b: s.teamB?.name ?? "TBD",
      aScore: s.match ? s.match.a : null, bScore: s.match ? s.match.b : null,
      winner: !s.winnerId ? null : s.winnerId === s.teamA?.id ? "a" as const : s.winnerId === s.teamB?.id ? "b" as const : null,
      state: s.winnerId || s.match?.state === "COMPLETE" ? "done" as const : s.match ? "live" as const : "upcoming" as const,
      current: !!s.match && s.match.id === this.#matchId,
    });
    const slots = b.slots.filter((s) => !s.passThrough);
    /** One section's rounds, named by how far from its end they are ("Winners Final", "Losers Round 1", …). */
    const rounds = (section: string, names: (fromEnd: number, i: number) => string) => {
      const inSection = slots.filter((s) => s.section === section);
      const nums = [...new Set(inSection.map((s) => s.round))].sort((x, y) => x - y);
      return nums.map((r, i) => ({
        name: names(nums.length - 1 - i, i),
        matches: inSection.filter((s) => s.round === r).sort((x, y) => x.position - y.position).map(box),
      }));
    };
    const final = slots.filter((s) => s.section === "GF").sort((x, y) => x.round - y.round || x.position - y.position).map(box);
    const double = b.format === "DOUBLE_ELIM" || slots.some((s) => s.section === "L");
    if (!double) {
      const main = rounds("W", (e, i) => (e === 0 ? "Final" : e === 1 ? "Semifinals" : e === 2 ? "Quarterfinals" : `Round ${i + 1}`));
      if (final.length) main.push({ name: "Final", matches: final });
      return { name: b.name, double, rounds: main, winners: main, losers: [], final };
    }
    const winners = rounds("W", (e, i) => (e === 0 ? "Winners Final" : e === 1 ? "Winners Semifinals" : e === 2 ? "Winners Quarterfinals" : `Winners Round ${i + 1}`));
    const losers = rounds("L", (e, i) => (e === 0 ? "Losers Final" : `Losers Round ${i + 1}`));
    return { name: b.name, double, rounds: [...winners, { name: "Grand Final", matches: final }], winners, losers, final };
  }
}

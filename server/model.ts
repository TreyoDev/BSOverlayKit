// The data contract. Every data source (the simulator now, BeatKhana next) produces an `OverlayData`,
// and every scene binds to it by path, e.g. {a.name}, {map.progress}, {pool.3.state}.
// Keep this file and docs/DESIGNING.md in sync: it is the designer's vocabulary.

import type { PlayFeed } from "./sources/play-feed.ts";

export type Side = "a" | "b";

/** One person in a team's lineup for the current (or next) map. */
export interface PlayerData {
  name: string;
  avatar: string;
  /** Their own saber colours ("#rrggbb"), where they chose any (BSCompStats, Teams page): their replay is drawn in them. */
  sabers?: { left: string; right: string } | null;
  // live while the map is played (from TA), or the final score once entered
  score: number;
  acc: number | null;
  /** Their own match points on the map (the curve applied to their accuracy). Null unless the match is scored on
   *  match points and the map has a perfect accuracy, and while they have no accuracy yet. */
  matchPoints?: number | null;
  combo: number;
  misses: number;
  finished: boolean;
}

export interface SideData {
  name: string;           // the team (in a 1v1, the player)
  players: PlayerData[];  // who plays the current/next map for this side (1 in a 1v1, 2 in duos, …)
  roster: string[];       // everyone on the team
  members?: { name: string; avatar: string }[];   // the same people with their pictures (Match Intro)
  /** Matches won and lost so far in the bracket (null: no bracket, or none played yet), and each of them. */
  record?: { won: number; lost: number } | null;
  path?: { won: boolean; opponent: string; score: string; /** who is on the other team */ people?: { name: string; avatar: string }[] }[];
  avatar: string;          // image URL ("" = none)
  /** The team's mark: "star" (the default), "msu" (the MSU Esports shield) or "image" (`logo` is its address). */
  logoKind: "star" | "msu" | "image";
  logo: string;            // image URL when logoKind is "image", else ""
  /** Replays this team's players chose to show on stream (viewer links): the playlist plays them while it is up next. */
  replays: string[];
  initials: string;
  country: string;         // ISO alpha-2
  seed: number | null;
  points: number;          // maps won in this match
  /** Match points on the current (or last) map: the lineup players' own match points ADDED together (never a curve
   *  of an average accuracy, never a sum of accuracies). Null unless the match is scored on match points and the map
   *  has a perfect accuracy, or before anyone on the side has a score. Live while a map is played. */
  matchPoints: number | null;
  // live, while a map is played (0 otherwise)
  score: number;
  acc: number | null;      // 0..1, null before the map starts (shows as —)
  combo: number;
  maxCombo: number;
  misses: number;          // misses + bad cuts
  health: number;          // 0..1
  finished: boolean;       // this player's score for the current map is in
  leading: boolean;        // ahead on the current map
  winner: boolean;         // won the match
}

export interface MapData {
  hash: string;
  name: string;
  artist: string;
  mapper: string;
  difficulty: string;      // "Expert+"
  category: string;        // "Tech" … (BeatKhana: the map's flair)
  cover: string;
  bpm: number;
  nps: number;
  length: string;          // "3:35"
  duration: number;        // seconds
}

export interface PoolItem extends MapData {
  state: "available" | "banned" | "picked" | "tiebreaker" | "current" | "played";
  by: Side | null;         // who picked/banned it
  byName: string;
  order: number | null;    // play order (1-based) for picked maps
  winner: Side | null;     // for played maps
  winnerName: string;
}

/** A map slot of the best-of, played or not. */
export interface MapSlot {
  number: number;          // 1-based
  state: "played" | "current" | "upcoming" | "unneeded";   // unneeded = the match was decided without it
  label: string;           // "MAP 2", or "TB" for the tiebreaker slot
  tiebreaker: boolean;
  name: string;            // the map, once known ("" before it is picked)
  winner: Side | null;
  winnerName: string;
}

export interface ResultItem {
  index: number;           // 1-based map number
  map: MapData;
  winner: Side | null;
  winnerName: string;
  pickedBy: Side | null;
  a: ResultSide;
  b: ResultSide;
  diff: number;            // a.acc - b.acc
}
export interface ResultSide {
  acc: number; score: number;
  misses: number | null;   // null: nobody counted them (a score typed in without them)
  matchPoints?: number | null;
  players?: { name: string; avatar: string; acc: number | null; score: number; misses: number | null; matchPoints?: number | null; failed?: boolean }[];
}
/** One match of the day (the Schedule scene). `time`: epoch ms, 0 = no time set. `clock` and `clocks` are that time
 *  in the show's time zone ("5:30 PM CT") and in the others ("6:30 PM ET · 3:30 PM PT"), see overlay.yaml timezones. */
export interface ScheduleItem {
  label: string; a: string; b: string; time: number;
  state: "done" | "live" | "upcoming"; current: boolean;
  aScore: number | null; bScore: number | null; winner: Side | null;
  clock?: string; clocks?: string;
}
const clockIn = (time: number, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "shortGeneric" }).formatToParts(time);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? "";
  return `${p("hour")}:${p("minute")} ${p("dayPeriod")} ${p("timeZoneName")}`;
};
/** The schedule with its times written out in each of `zones`, the show's own first. */
export function withClocks(rows: ScheduleItem[], zones: string[]): ScheduleItem[] {
  return rows.map((r) => ({ ...r, clock: r.time ? clockIn(r.time, zones[0]) : "", clocks: r.time ? zones.slice(1).map((z) => clockIn(r.time, z)).join(" · ") : "" }));
}

export interface OverlayData {
  tournament: { name: string; short: string; round: string };
  match: {
    label: string;
    bestOf: number;
    need: number;          // maps needed to win
    phase: "idle" | "picks" | "waiting" | "loading" | "playing" | "finished" | "done";
    mapNumber: number;     // 1-based number of the current/next map
    winner: Side | null;
    winnerName: string;
    maps: MapSlot[];       // one per map of the best-of: "MAP 1 / MAP 2 / MAP 3" tabs
    playersPerMap: number; // 1 = a 1v1, 2 = duos, …
    /** How maps are decided: "accuracy" (the lineup's mean accuracy) or "points" (BSCompStats' match points: each
     *  player's accuracy goes through the curve first, then the points are averaged). Under "points" a side's `acc`
     *  is the accuracy that earns its mean points, not the plain average. */
    scoring?: "accuracy" | "points";
    /** The match points curve, and what counts as perfect on the current map (0..1; null = none set). */
    curve?: { padding: number; slope: number; perfectPoints: number } | null;
    perfectAcc?: number | null;
    solo: boolean;         // playersPerMap is 1 (handy for show:/hide:)
    /** While phase is "loading", how far TA is: "waiting" (a player hasn't joined TA yet), "loading" (their games
     *  are fetching the map), "ready" (everyone has it; the organiser can start the song). "" otherwise. */
    load: "" | "waiting" | "loading" | "ready";
  };
  a: SideData;
  b: SideData;
  diff: number;            // a.acc - b.acc while playing
  tug: number;             // 0..1, 0.5 = even; a lead of TUG_FULL (10 % accuracy) fills it
  /** What the "who is winning" score bar (`tugbar:bar`) shows: see `scoreBar`. Filled in as the data is sent. */
  bar?: ScoreBar;
  // current or next map; pickedBy/pickedByName: the side that picked it (null/"" for the tiebreaker)
  map: (MapData & { progress: number; time: string; pickedBy: Side | null; pickedByName: string; tiebreaker: boolean }) | null;
  /** Getting Ready: the map to play next and its two lineups. Unlike `map` (and the sides), which stay on the map whose
   *  result is up while it is, this is always the next map, so Getting Ready can come on during that result.
   *  `number`: its place in the match (MAP n), which `match.mapNumber` is not while the result before it is up. */
  next?: { map: NonNullable<OverlayData["map"]>; number: number; a: { players: PlayerData[] }; b: { players: PlayerData[] } } | null;
  pool: PoolItem[];
  picks: {
    next: { type: "pick" | "ban"; verb: "picking" | "banning"; by: Side; byName: string } | null;
    done: boolean;
    steps: { type: "pick" | "ban"; by: Side; byName: string; done: boolean; current: boolean }[];
  };
  results: ResultItem[];
  last: ResultItem | null;  // the most recent map result
  upNext: { label: string; a: string; b: string }[];
  schedule?: ScheduleItem[];
  bracket: BracketData | null;
  /** Every team entered in the tournament, with its mark and its players' showcase replays. */
  teams?: TeamInfo[];
  feeds?: Record<string, string>;        // video holes the data fills itself: "a1" -> a replay viewer URL (TA live, or mock)
  feedsStartAt?: number;                 // epoch ms of song time 0 for those feeds, so every overlay shows the same moment
  /** A TA-mode match: each lineup player's live replay stream, per video hole ("a1" -> their TA platform id), and
   *  the TA server ("host:port"). The server turns these into replay-viewer links (feeds) that follow the player. */
  taLive?: { relay: string; players: Record<string, string> } | null;
  /** The lineup players who play this map with the One Fifteen mod, per video hole ("a1" -> their player id): their
   *  picture comes from the site's own feed (sources/play-feed.ts). A hole is in this or in `taLive`, never in both. */
  playLive?: Record<string, string> | null;
}

/**
 * Live gameplay pushed in by a TA bridge (or tools/mock-ta) with the "live" action. Merged over the source's data
 * while a map is being played: per-player numbers, the song clock, and what each video hole shows.
 */
export interface LiveState {
  matchId?: string;                       // only applies while the overlay follows this match
  phase: "loading" | "playing" | null;    // null = nothing live
  load?: "waiting" | "loading" | "ready";  // while loading: how far (see OverlayData.match.load)
  time?: number; duration?: number;       // song clock, seconds
  /** `playId`: their numbers are looked up in the One Fifteen feed for the moment on screen (main.ts, inPicture). */
  players?: { a?: LivePlayer[]; b?: LivePlayer[] };
  feeds?: Record<string, string>;
  startedAt?: number;                     // epoch ms when song time 0 happens (keeps every overlay's replay in sync)
}

export type LivePlayer = Partial<PlayerData> & { playId?: string; runId?: string };

/** Who played what, for a replay in the playlist (from BeatLeader, or a .bsor file's header). */
export interface ReplayInfo {
  source: "beatleader" | "scoresaber" | "file";
  song: string; subName: string; artist: string; mapper: string; cover: string;
  difficulty: string; stars: number | null; duration: number;
  player: string; playerAvatar: string; country: string;
  acc: number | null; fc: boolean; misses: number | null;
}
/**
 * `out`: knocked out of the bracket (its replays leave the break mix). `players`: whose each replay is, so that
 * Getting Ready can show someone who is about to play.
 */
export interface TeamInfo { name: string; logoKind: SideData["logoKind"]; logo: string; replays: string[]; out?: boolean; players?: { name: string; replays: string[] }[] }
/** `team`: the replay came from that team's players (the data source), not from the panel's own list. */
export interface PlaylistItem { id: string; ref: string; info: ReplayInfo | null; error?: string; team?: string; player?: string }
export interface Playlist {
  items: PlaylistItem[];
  /** Use the tournament players' own replays (off: only the panel's list is played). */
  followTeams?: boolean;
  /**
   * What is being played from right now (worked out by the server, for the panel):
   *   lineup  the players about to play (Getting Ready)      teams  their two teams (no replay of the lineup's own)
   *   mix     the break mix: the panel's list and every team still in the bracket
   *   special only the panel's list        all  every team's (nobody is left in, and the panel's list is empty)
   * `names`: whose (lineup: players, teams: teams). `out`: teams knocked out, whose replays are left out of the mix.
   */
  scope?: { kind: "lineup" | "teams" | "mix" | "special" | "all" | "none"; names: string[]; out: string[] };
  /** Replays that have had their turn in a break (ids). When every one in the mix has, they all get another. */
  played?: string[];
  mode: "shuffle" | "repeat";             // repeat: the one that is on, again and again
  /** What plays next, in order, drawn ahead by the server. `by: "panel"`: the operator put it there. */
  queue?: { id: string; by?: "panel" | "order" }[];
  /** Replays (their links) switched off in the panel: listed, never drawn. */
  off?: string[];
  current: {
    id: string;
    startAt: number | null;               // epoch ms of song time 0 (null: waiting for the viewer to load)
    pausedAt: number | null;              // song seconds while no replay scene is on stream
    duration: number;                     // seconds
    switchedAt: number;                   // when it became current (the "up next" card shows from here)
    /** started for Getting Ready (someone about to play): likely to be cut off, so it never counts as played */
    passing?: boolean;
    ready: boolean;                       // an overlay's viewer has it loaded
  } | null;
}

/**
 * A bracket, round by round (1 = first round). Single elimination: `rounds` is every round, the final last.
 * Double elimination (`double`): `winners` and `losers` are the two brackets' rounds and `final` the grand final
 * (a second match if the bracket has a reset); `rounds` is then the winners bracket plus the grand final.
 */
export interface BracketData {
  name: string;
  double: boolean;
  rounds: BracketRound[];
  winners: BracketRound[];
  losers: BracketRound[];
  final: BracketMatch[];
}
export interface BracketRound { name: string; matches: BracketMatch[] }
export interface BracketMatch {
  a: string; b: string;                   // team names ("TBD" until known)
  aScore: number | null; bScore: number | null;
  winner: Side | null;
  state: "upcoming" | "live" | "done";
  current: boolean;                       // the match this overlay is following
}

/** What's on stream: set from the panel, never by a data source. */
export interface ShowState {
  scene: string;
  auto: boolean;                          // run the automation rules in overlay.yaml
  header: string;                         // the top bar's event text ("MSU BEAT SABER · WINTER SESSION"); "" = the round
  /** The stream is ending: the Final scene adds THANKS FOR WATCHING. Off for every other match of the day. */
  signOff?: boolean;
  casters: Caster[];
  castersFrom: "panel" | "discord";       // discord = the caster bot keeps the list in sync with the voice channel
  /** The caster bot: the voice channel picked for it in the panel ("" = its own choice), and people in it who are not shown. */
  discord?: {
    channelId: string; hidden: string[];
    /** The players' voice channel, whether players are deafened in it while they play, and which Discord account
     *  is which player where the panel says so (player id -> Discord id; "" = nobody, even if the site knows one). */
    room?: string; deafen?: boolean; players?: Record<string, string>;
    /** How many times the panel has said "undeafen everyone now": a change lets everyone in the song go. */
    release?: number;
  };
  /** endsAt: when the countdown reaches 0:00 (epoch ms); 0 = no countdown shown */
  brb: { title: string; message: string; endsAt: number };
  /** How long timed scenes stay up (`for:` in overlay.yaml), where the panel says otherwise: scene -> seconds, 0 = skipped. */
  sceneSeconds?: Record<string, number>;
  /** Starting Soon's optional countdown (epoch ms; 0 or missing = none shown) */
  starting?: { endsAt: number };
  ticker: string[];
  feeds: Record<string, string>;          // feed:a / feed:main … -> a URL set in the panel (overrides the data's)
  playlist: Playlist;                     // Starting Soon / Intermission / BRB replays (server/playlist.ts)
  replays?: string[];                     // (older show.json files: the playlist as plain links)
  streamDelayMs: number;                  // how far behind live the player streams are
  /** The Casters scene's "up next" block, typed in the panel (the overlay can't know whose match is next). Two team
   *  names, or a line of text; all empty = the block is hidden. Scenes read it as `nextUp.…` */
  upNext: { a: string; b: string; text: string };
  /** Staging ("studio mode"): while on, the panel's scene buttons and text cards edit `staged` instead of what is on
   *  air, and "Go live" (the take action) applies it in one step. */
  staging?: boolean;
  /** The staged copy of everything the operator sets by hand (null/undefined = nothing staged: Next equals On air). */
  staged?: StagedShow | null;
  // every replay viewer: hold the up/down look near level (degrees); resolution (1 = full) and frame cap, which a
  // stream PC drawing replays on the CPU (OBS on Linux + NVIDIA) needs lower
  /** Sound: how loud the replays' music is. `music` for everything (1 = as recorded), times the on-air scene's own
   *  figure in `scenes` (a scene not listed is 1): Getting Ready is quieter, a breather before the song. */
  mix?: {
    music: number; /** the hitsounds' level, apart from the music's */ hits?: number; scenes: Record<string, number>;
    /** The casters' voices from the Discord voice channel (the caster bot relays them): on stream or not, the level
     *  of all of them (0 to 2: a quiet channel can be lifted), and each person's own by Discord id (0 to 2). */
    voicesOn?: boolean; voices?: number; people?: Record<string, number>;
  };
  viewer: { lockPitch: boolean;
    /** how far the replay camera may look up and down from level, in degrees (they need not be the same) */
    pitchUp: number; pitchDown: number;
    /** (older show.json files: one limit for both) */
    pitchLimit?: number;
    /** showing a limit: every viewer's camera sits at the "up" or "down" limit until `until` (epoch ms); never saved */
    pitchHold?: { dir: "up" | "down"; until: number } | null;
    /** the replay camera's field of view in degrees (30 to 120; ChroViewer's own default is 70) */
    fov?: number;
    /** how far the replay camera sits in front of the player's head, in metres along the track (negative = behind
     *  it; ChroViewer's own default is -0.55). World space: it does not turn with where the player looks */
    z?: number;
    renderScale: number; maxFps: number;
    /** the resolution replays are drawn for, whatever screen or window the overlay is on: an output height (720,
     *  1080, 1440, 2160) or 0 = the screen's own pixels (a 4K screen at 150 % then draws 1.5× the 1080p pixels) */
    output: number;
    /** ChroViewer's quality: the floor mirror's reflection, "high" (2048 px, smoothed) / "medium" (1024) / "low" (512,
     *  fewer things reflected) / "none" (off); and its screen distortion effects (heat-haze style walls/notes) */
    quality: "high" | "medium" | "low" | "none"; distortion: boolean };
}

/**
 * What can be staged: the scene and the values typed in the panel. Match data, the replay playlist (it runs on a
 * live clock) and the technical settings (video links, stream delay, replay quality) are never staged.
 */
export interface StagedShow {
  scene: string; header: string; upNext: ShowState["upNext"]; brb: ShowState["brb"]; casters: Caster[];
  castersFrom: ShowState["castersFrom"]; ticker: string[]; starting: NonNullable<ShowState["starting"]>;
  brbMinutes?: number;                    // "back in N min" was staged: the countdown starts when it goes live
  startingMinutes?: number;               // the same for Starting Soon's countdown
  airScene: string;                       // the on-air scene when staging began (to tell that air has moved since)
}

/** A caster on screen. From the Discord bot: everyone in the casting voice channel, speaking lit up live. */
export interface Caster {
  id: string;            // Discord user id ("" when typed in the panel)
  name: string;
  handle: string;
  avatar: string;        // image URL (their Discord picture)
  speaking: boolean;
}

/** Things that happen; scenes react to them with `on:` rules. */
export type OverlayEvent =
  | "matchStart" | "mapPick" | "mapBan" | "picksDone" | "mapNext" | "mapLoad" | "mapStart" | "songEnd" | "mapEnd" | "matchEnd"
  | "replay" | "timeout";

export interface EventMsg {
  name: OverlayEvent;
  item?: number;          // pool index for mapPick/mapBan
  side?: Side;
  /** mapNext: what made the map "up next": it was just picked, or the map before it ended with this one already chosen. */
  why?: "pick" | "result";
}

/** A song being played right now: which (`run` changes with every start), the latest moment it can still be going
 *  (epoch ms), and the ids of the players still in it. For the bot that deafens players while they play. */
export interface PlayingNow { run: string; until: number; players: string[] }
/** A player of the match in hand, and the Discord account the data source knows for them (if any). */
export interface RosterPlayer { id: string; name: string; team: string; discordId: string | null }

export interface DataSource {
  readonly name: string;
  /** Who is in a song this instant: never held back by the stream delay. null: nobody is. */
  playing?(): PlayingNow | null;
  /** Everyone who may play in the match in hand. */
  roster?(): RosterPlayer[];
  /** `live`: a source that knows the live gameplay itself (BSCompStats) reports it here; null = over. */
  start(emit: (data: OverlayData) => void, event: (e: EventMsg) => void, live?: (state: LiveState | null) => void): Promise<void>;
  stop(): Promise<void>;
  /** The One Fifteen mod's live feed of the match in hand, where the source has one. */
  feed?(): PlayFeed | null;
  /** Source-specific controls (the simulator's buttons). */
  control?(action: string, args: Record<string, unknown>): Promise<void> | void;
  status(): string;
}

/** The accuracy lead that puts the "who is winning" bar (`tug`) at its end: 10 percentage points. */
export const TUG_FULL = 0.10;

export const blankSide = (): SideData => ({
  name: "TBD", players: [], roster: [], avatar: "", logoKind: "star", logo: "", replays: [], initials: "?", country: "", seed: null, points: 0,
  matchPoints: null, score: 0, acc: null, combo: 0, maxCombo: 0, misses: 0, health: 0.5, finished: false, leading: false, winner: false,
});

/**
 * The score bar: which side is winning the map, and by how much, exactly as BSCompStats decides it.
 *
 * On a match scored on match points the site gives each side the MEAN of its players' points and the higher mean
 * takes the map. The bar shows that same figure turned back into a percentage (each side's `acc`: the accuracy that
 * earns its mean points), because a percentage is what viewers read: so the bar always points at the side the site
 * will give the map to, also when the sides have different numbers of scores (2 v 1, a player with no score yet).
 * A sum of the players' points did not: two players at 90 % "led" one at 95 %, who wins the map.
 * On accuracy it is the mean accuracy. Either way `lead` is `diff` (a − b, a fraction) and `full` 1; `points` stays
 * for designs made for an earlier bar and is always false.
 */
export interface ScoreBar { points: boolean; lead: number; full: number }
export function scoreBar(d: Pick<OverlayData, "diff">): ScoreBar {
  return { points: false, lead: d.diff, full: 1 };
}

/** A side's match points as BSCompStats gives them: the mean of its players' own points; null when none has any yet. */
export function sidePoints(each: readonly (number | null | undefined)[]): number | null {
  const own = each.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return own.length ? own.reduce((t, x) => t + x, 0) / own.length : null;
}

/**
 * One side's figures while a map is played, from its players' accuracies (null: none yet), as the match is scored.
 * On match points each player's accuracy goes through the curve on its own (`each`), and the side's `matchPoints`
 * are the mean of those, as on the site: never the curve of an average accuracy. `acc` is the accuracy
 * that earns the mean of the curve, which is what BSCompStats decides the map on (so `leading` follows the result).
 * On accuracy: the plain mean, and no points.
 */
export function sideFigures(accs: readonly (number | null | undefined)[], match: Pick<OverlayData["match"], "scoring" | "curve" | "perfectAcc">) {
  const have = accs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  const curve = match.scoring === "points" ? match.curve ?? null : null;
  if (!curve) return { acc: have.length ? have.reduce((t, x) => t + x, 0) / have.length : null, matchPoints: null, each: accs.map(() => null) };
  const each = accs.map((x) => (typeof x === "number" && Number.isFinite(x) ? curvePoints(x, match.perfectAcc, curve) : null));
  return {
    acc: have.length ? accuracyForRaw(have.reduce((t, x) => t + rawCurve(x, curve), 0) / have.length, curve) : null,
    matchPoints: sidePoints(each),
    each,
  };
}

/** BSCompStats' match points curve (packages/core/src/match/points.ts there; keep the two the same). */
export const rawCurve = (acc: number, c: { padding: number; slope: number }) => {
  const a = Math.min(1, Math.max(0, acc));
  return 1 / (1 + c.padding - a) + c.slope * a;
};
/** Match points for an accuracy on a map with this perfect accuracy: 0% is 0 points, the perfect accuracy is worth
 *  `perfectPoints` (BSCompStats' `matchPoints`). Null without a perfect accuracy above 0. */
export function curvePoints(acc: number, perfect: number | null | undefined, c: { padding: number; slope: number; perfectPoints: number }): number | null {
  if (!perfect || !(perfect > 0)) return null;
  const zero = rawCurve(0, c);
  return (c.perfectPoints * (rawCurve(acc, c) - zero)) / (rawCurve(perfect, c) - zero);
}
/** The curve run backwards: the accuracy whose curve value is `raw` (1 where not even 100% reaches it). */
export function accuracyForRaw(raw: number, c: { padding: number; slope: number }): number {
  if (!Number.isFinite(raw) || raw > rawCurve(1, c)) return 1;
  if (raw <= rawCurve(0, c)) return 0;
  let lo = 0, hi = 1;
  for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (rawCurve(mid, c) < raw) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

export const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * Getting Ready's map and lineups: the source's `next` when it gives one (BSCompStats does: the map to play next, while
 * `map` and the sides may still be on the map whose result is up), else the map in hand and the sides' players (a
 * source that shows no result, such as the simulator, has nothing else up).
 */
export function nextUp(d: OverlayData): OverlayData["next"] {
  if (d.next !== undefined) return d.next;
  return d.map ? { map: d.map, number: d.match.mapNumber, a: { players: d.a.players }, b: { players: d.b.players } } : null;
}

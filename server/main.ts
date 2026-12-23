// BSOverlayKit server.
//   deno run -A server/main.ts        (or ./run.sh)
// Env: PORT (8095), HOST (127.0.0.1), HOST_CODE (panel login; default is generated and printed once),
//      OVERLAY (the settings file, default overlay.yaml; e.g. OVERLAY=overlay.starter.yaml for the starter scenes),
//      KIT_DATA (runtime state folder, default data; must be allowed for writing, see run.sh)
import { parse as parseYaml } from "jsr:@std/yaml@1";
import { TUG_FULL, fmtTime, nextUp, scoreBar, sideFigures, withClocks, type DataSource, type EventMsg, type LivePlayer, type LiveState, type OverlayData, type ShowState, type StagedShow } from "./model.ts";
import { SimSource, type SimOptions } from "./sources/sim.ts";
import { BscsSource, type BscsOptions } from "./sources/bscompstats.ts";
import type { PlayFeed } from "./sources/play-feed.ts";
import { RehearsalSource, type Seed } from "./sources/rehearsal.ts";
import { emptyPlaylist, PlaylistControl, position, withSides } from "./playlist.ts";

const ROOT = new URL("../", import.meta.url);
const at = (p: string) => new URL(p, ROOT);
const PORT = Number(Deno.env.get("PORT") ?? 8095);
const HOST = Deno.env.get("HOST") ?? "127.0.0.1";
const CONFIG_FILE = Deno.env.get("OVERLAY") ?? "overlay.yaml";
// the replay viewer (our ChroViewer build). Its address as OBS sees it.
// With {n} in it (https://v{n}.viewer.example.org) every video box gets an address of its own (v1 … v5): on a hosted
// viewer that is what lets a browser give each replay its own process (with the Origin-Agent-Cluster header, see
// DEPLOY.md). Links the server itself builds use the first.
const VIEWER_PATTERN = (Deno.env.get("CHROVIEWER_URL") ?? "http://127.0.0.1:4000").replace(/\/+$/, "");
const VIEWER = VIEWER_PATTERN.replace("{n}", "1");
// TA live replays reach the viewers through the viewer's own relay (/ta-live/<host:port>/u/<player>). The TA server's
// address as the VIEWER reaches it, when that differs from the one the BSCompStats site uses (a container name in
// the local test stack): KIT_TA_RELAY_HOST=msu-ta-server:8676. Empty: the address in the match's `ta`.
const TA_RELAY = (Deno.env.get("KIT_TA_RELAY_HOST") ?? "").trim();
// KIT_DATA: a different runtime-state folder (login code, panel settings), e.g. for a second test instance
const DATA = (Deno.env.get("KIT_DATA") ?? "data").replace(/\/$/, "");
const dataAt = (p: string) => new URL(p, new URL(`${DATA}/`, ROOT));

// ------------------------------------------------------------------ config, secrets, show state
type Config = {
  title: string; colors: Record<string, string>; crossfade: number; source: string;
  /** `replays: players` (Getting Ready): the scene's replay box shows someone about to play, not the break mix. */
  scenes: Record<string, { svg: string; vars?: Record<string, string>; label?: string; replays?: string; /** the panel shows scenes with the same group together */ group?: string;
    /** A timed scene: put up by a rule it leaves for `then` after this many ms (the panel can change it; 0 = skipped). */ forMs?: number; then?: string }>;
  /** how far behind the players the live (TA) replays are shown, in ms: the buffer that rides out late data */
  liveDelay: number;
  /** Where the whiteboard sits on the 1920 × 1080 stream (overlay.yaml, whiteboard:). */
  whiteboard: { x: number; y: number; width: number; height: number };
  automation: { on: string; scene: string; after?: number | string; when?: string; fade?: number | string; why?: string; stay?: number | string; atSongStart?: boolean;
    /** `result`: wait until the song's result is in the data (at most giveUp, 4 s); without one go to `else` instead. */ needs?: string; else?: string; giveUp?: number | string }[];
  sim: SimOptions;
  bscompstats: BscsOptions;
  header: string;
  /** The time zones the Schedule scene's times are written in, the show's own first. */
  timezones: string[];
  /** A HitScoreVisualizer config in design/, used by every replay viewer. Empty: each replay's own. */
  hsv: string;
};
let config!: Config;
/** `timezones:` in overlay.yaml. A name that does not exist is an error in the panel, not a crash on every update. */
function zonesOf(raw: unknown): string[] {
  const zones = [raw ?? []].flat().map(String);
  for (const timeZone of zones) new Intl.DateTimeFormat("en-US", { timeZone });
  return zones.length ? zones : [Intl.DateTimeFormat().resolvedOptions().timeZone];
}
let configError = "";
async function loadConfig() {
  try {
    const raw: any = parseYaml(await Deno.readTextFile(at(CONFIG_FILE)));
    const scenes: Config["scenes"] = {};
    for (const s of raw.scenes ?? []) {
      if (typeof s === "string") scenes[s] = { svg: s };
      else for (const [k, v] of Object.entries(s)) scenes[k] = { svg: (v as any).svg ?? k, vars: (v as any).vars, label: (v as any).label, replays: (v as any).replays, group: (v as any).group,
        forMs: (v as any).for === undefined ? undefined : parseDuration(typeof (v as any).for === "number" ? `${(v as any).for}ms` : String((v as any).for)), then: (v as any).then };
    }
    config = { title: raw.title ?? "Overlay", colors: raw.colors ?? {}, crossfade: raw.crossfade ?? 400, source: raw.source ?? "sim", scenes, automation: raw.automation ?? [], whiteboard: boardBox(raw.whiteboard), sim: raw.sim ?? {}, bscompstats: raw.bscompstats ?? {}, header: raw.header ?? "", timezones: zonesOf(raw.timezones), hsv: String(raw.hsv ?? ""),
      liveDelay: Math.max(300, Math.min(15_000, raw.liveDelay === undefined ? 2500 : typeof raw.liveDelay === "number" ? raw.liveDelay : parseDuration(String(raw.liveDelay)))) };
    // the start script points a test stack somewhere else without editing this file
    const e = (k: string) => Deno.env.get(k) || undefined;
    config.source = e("KIT_SOURCE") ?? config.source;
    config.bscompstats = { ...config.bscompstats, url: e("BSCS_URL") ?? config.bscompstats.url, tournament: e("BSCS_TOURNAMENT") ?? config.bscompstats.tournament, feed: e("BSCS_MOD_URL") };
    configError = "";
  } catch (e) {
    configError = `${CONFIG_FILE}: ${(e as Error).message}`;
    console.error(configError);
    config ??= { title: "Overlay", colors: {}, crossfade: 400, source: "sim", scenes: {}, automation: [], whiteboard: boardBox(null), sim: {}, bscompstats: {}, header: "", timezones: zonesOf(null), hsv: "", liveDelay: 2500 };
  }
}
await loadConfig();

/** The whiteboard's place on stream: what overlay.yaml says, kept inside the picture; bottom left otherwise (under the casters). */
function boardBox(raw: any) {
  const n = (v: unknown, d: number, lo: number, hi: number) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const width = n(raw?.width, 1140, 200, 1920), height = n(raw?.height, 600, 150, 1080);
  return { x: n(raw?.x, 40, 0, 1920 - width), y: n(raw?.y, 420, 0, 1080 - height), width, height };
}
async function readJson<T>(p: string, fallback: T): Promise<T> {
  try { return { ...fallback, ...JSON.parse(await Deno.readTextFile(dataAt(p))) }; } catch { return fallback; }
}
const rand = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const secrets = await readJson("secrets.json", { hostCode: rand(10), overlayKey: rand(20), sessionKey: rand(40) });
secrets.sessionKey ??= rand(40);
if (Deno.env.get("HOST_CODE")) secrets.hostCode = Deno.env.get("HOST_CODE")!;
await Deno.writeTextFile(dataAt("secrets.json"), JSON.stringify(secrets, null, 1));

const show: ShowState = await readJson("show.json", {
  scene: Object.keys(config.scenes)[0] ?? "casters",
  auto: true,
  header: config.header,
  casters: [{ id: "", name: "Caster One", handle: "@casterone", avatar: "", speaking: false }, { id: "", name: "Caster Two", handle: "@castertwo", avatar: "", speaking: false }],
  castersFrom: "panel",
  brb: { title: "Be Right Back", message: "The next match starts soon", endsAt: Date.now() + 5 * 60_000 },
  ticker: ["Welcome to the stream!", "Be kind in chat ♥"],
  feeds: {},
  streamDelayMs: 0,
  upNext: { a: "", b: "", text: "" },
} as ShowState);
// older show.json files: casters had pronouns and cam links (both dropped)
const cleanCaster = (c: any) => ({ id: String(c?.id ?? ""), name: String(c?.name ?? ""), handle: String(c?.handle ?? ""), avatar: String(c?.avatar ?? ""), speaking: false });
show.casters = (show.casters ?? []).map(cleanCaster);
show.castersFrom ??= "panel";
show.starting = { endsAt: Number(show.starting?.endsAt) || 0 };   // Starting Soon has no countdown unless one is set
// the caster bot: which voice channel the panel picked for it, and who in that channel is not shown as a caster
show.discord = {
  channelId: String(show.discord?.channelId ?? ""), hidden: Array.isArray(show.discord?.hidden) ? show.discord!.hidden.map(String) : [],
  // the players' voice channel: who is deafened in it while they play (see "players' channel" below)
  room: String(show.discord?.room ?? ""), deafen: show.discord?.deafen ?? true, players: { ...(show.discord?.players ?? {}) }, release: Number(show.discord?.release) || 0,
};
show.header ??= config.header;
show.upNext = { a: String(show.upNext?.a ?? ""), b: String(show.upNext?.b ?? ""), text: String(show.upNext?.text ?? "") };
// players who stare at the ceiling make a first-person replay nauseating: the viewers hold the look near level
show.mix = {
  music: Math.min(1, Number(show.mix?.music ?? 1)), hits: Math.min(1, Number(show.mix?.hits ?? 1)), scenes: { ready: 0.5, casters: 0.35, ...(show.mix?.scenes ?? {}) },   // casters talk over theirs
  voicesOn: show.mix?.voicesOn ?? true, voices: Math.max(0, Math.min(2, Number(show.mix?.voices ?? 1))), people: { ...(show.mix?.people ?? {}) },
};
for (const k of Object.keys(show.mix.scenes)) show.mix.scenes[k] = Math.min(1, show.mix.scenes[k]);
show.viewer = Object.assign({ lockPitch: true, pitchUp: 12, pitchDown: 12, fov: 70, z: -0.55, renderScale: 1, maxFps: 60, output: 1080, quality: "medium", distortion: true }, show.viewer as Partial<ShowState["viewer"]> | undefined);
delete (show.viewer as Record<string, unknown>).preview;   // the picture relay it chose between is gone
// one limit for both directions (older show.json files) becomes the two; a hold never outlives a restart
if (show.viewer.pitchLimit !== undefined) { show.viewer.pitchUp = show.viewer.pitchDown = show.viewer.pitchLimit; delete show.viewer.pitchLimit; }
show.viewer.pitchHold = null;
show.staging = !!show.staging;
show.staged ??= null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const saveShow = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => Deno.writeTextFile(dataAt("show.json"), JSON.stringify(show, null, 1)), 300); };

// the replay playlist (Starting Soon / Intermission / BRB). Older show.json files had a plain list of links.
show.playlist ??= emptyPlaylist();
// after a restart the song starts over (under the "up next" card) instead of jumping somewhere
if (show.playlist.current) Object.assign(show.playlist.current, { startAt: null, pausedAt: null, ready: false, switchedAt: Date.now() });

// ------------------------------------------------------------------ design files (SVG + rules), live reload
async function designList() {
  const out: Record<string, { svg: string; vars: Record<string, string>; rules: unknown; error: string; label: string }> = {};
  for (const [id, s] of Object.entries(config.scenes)) {
    let rules: unknown = {}, error = "";
    try {
      const text = await Deno.readTextFile(at(`design/${s.svg}.rules.yaml`)).catch(() => "");
      rules = text ? parseYaml(text) ?? {} : {};
    } catch (e) { error = `${s.svg}.rules.yaml: ${(e as Error).message}`; }
    out[id] = { svg: `/design/${s.svg}.svg`, vars: s.vars ?? {}, rules, error, label: s.label ?? id };
  }
  return out;
}
let designVersion = Date.now();
/** Scenes with a feed:main hole: the playlist plays while one of them is on stream and pauses otherwise. */
let replayScenes = new Set<string>();
/** Scenes with any video hole: the only ones a replay is heard on, so the only ones the mixer has a level for. */
let soundScenes = new Set<string>();
async function findReplayScenes() {
  const out = new Set<string>(), sound = new Set<string>();
  for (const [id, s] of Object.entries(config.scenes)) {
    const svg = await Deno.readTextFile(at(`design/${s.svg}.svg`)).catch(() => "");
    if (/feed:main\b/.test(svg)) out.add(id);
    if (/feed:[a-z]/.test(svg)) sound.add(id);
  }
  replayScenes = out;
  soundScenes = sound;
}
await findReplayScenes();
(async () => {
  let t: ReturnType<typeof setTimeout> | undefined;
  // a file: address as a path the system understands ("/C:/kit/design" is "C:\\kit\\design" on Windows)
  const fsPath = (u: URL) => { const p = decodeURIComponent(u.pathname); return Deno.build.os === "windows" ? p.replace(/^\//, "").replaceAll("/", "\\") : p; };
  for await (const ev of Deno.watchFs([fsPath(at("design")), fsPath(at(CONFIG_FILE))])) {
    if (ev.paths.every((p) => /\.(swp|tmp|~)$|[\/\\]\.#/.test(p))) continue;
    clearTimeout(t);
    t = setTimeout(async () => {        // editors write files in several steps; wait for the last one
      await loadConfig();
      await findReplayScenes();
      designVersion = Date.now();
      broadcastAll({ type: "design", version: designVersion });
      broadcastAll(boardMsg());      // the whiteboard's place is in overlay.yaml too
      console.log("design changed:", ev.paths.map((p) => p.split(/[\/\\]/).pop()).join(", "));
    }, 250);
  }
})();

// ------------------------------------------------------------------ data source
let data: OverlayData | null = null;   // what overlays see (already delayed)
let dirty = true;                      // something changed: push to sockets on the next tick
let liveData: OverlayData | null = null;
const playlist = new PlaylistControl(show.playlist, (structural) => { dirty = true; if (structural) saveShow(); });
if (show.replays?.length && !show.playlist.items.length) playlist.set(show.replays);
delete show.replays;
// The match being followed, and the tournament when the panel chose another, are remembered across restarts. The
// tournament in the configuration (BSCS_TOURNAMENT) is where it starts; if that setting is changed later, the new
// setting wins over what the panel had chosen under the old one.
const configured = config.bscompstats.tournament ?? "";
const follow = await readJson<{ match: string; tournament?: string; configured?: string }>("bscompstats.json", { match: config.bscompstats.match ?? "" });
const keptTournament = follow.tournament && follow.configured === configured ? follow.tournament : configured;
type Source = DataSource & { panel?: () => unknown };
// The source the overlay is set up with: the site (or the simulator, in a design setup). `source` is the one in use:
// this one, or a test mode's while the panel has one on (see setTestMode).
const ownSource: Source = config.source === "bscompstats"
  ? new BscsSource({ ...config.bscompstats, tournament: keptTournament, match: keptTournament === (follow.tournament ?? configured) ? follow.match : "" },
      Deno.env.get("BSCS_KEY") ?? (secrets as any).bscsKey ?? "",
      (match, tournament) => Deno.writeTextFile(dataAt("bscompstats.json"), JSON.stringify({ match, tournament, configured })))
  : new SimSource(at("data/pool.json"), config.sim);
/** The site this overlay follows, when it follows one: also where people may sign in from. */
const site = ownSource instanceof BscsSource ? ownSource : null;
let source: Source = ownSource;
/** "" (the overlay's own source), "rehearsal" (a scripted match with fake players) or "sim" (the simulator). */
let testMode: "" | "rehearsal" | "sim" = "";
let testSince = 0;
/** Every team's replays as the own source last listed them: breaks keep playing these while a test mode is on. */
let ownTeams: NonNullable<OverlayData["teams"]> = [];
/** Counts the starts: what a source said before a switch (test mode on or off) is dropped when its delay is up, also
 *  when the same source has been started again meanwhile (a short test: on and off within the stream delay). */
let sourceRun = 0;
const startSource = (s: Source) => {
  const run = ++sourceRun, mine = () => run === sourceRun && s === source;
  const started = Date.now();
  let latest: OverlayData | null = null;
  return s.start(
    (d) => {
      if (!mine()) return;         // a source that was switched away from has nothing more to say
      liveData = d;
      latest = d;
      // (data held back by different amounts can come due out of order: an older one never replaces a newer one)
      const seq = ++dataSeq;
      const push = () => { if (mine() && seq > dataShown) { dataShown = seq; data = d; dirty = true; } };
      // A source's "no match yet" in its first moments is not shown unless nothing better follows: a match source
      // says it once before the match it follows has loaded, which put "TBD vs TBD" on air for a blink at every switch.
      if (d.match.phase === "idle" && Date.now() - started < 3000) return void setTimeout(() => { if (latest === d) push(); }, 800);
      // what a source says in its first seconds goes up at once: there is nothing of it on screen yet to stay in
      // step with, and the page would be blank (no teams, no map) for the whole stream delay
      // while players are shown held back (live replays in step), the site's word on the map (final scores, who won
      // it) waits as long as the furthest-held picture, or it went up seconds before that player was seen to finish
      const wait = Date.now() - started > 3000 ? siteDataHold() : syncHold();
      wait > 0 ? setTimeout(push, wait) : push();
    },
    (e) => { if (mine()) setTimeout(() => { if (mine()) onEvent(e); }, show.streamDelayMs + syncHold()); },
    // Live numbers (scores, accuracy, combo, misses) are held back as far as the live replays are: a viewer shows its
    // player `liveDelay` behind, so numbers put up as they arrive ran ahead of the picture (a miss counted on screen
    // seconds before the player was seen to miss). Less the fifth of a second the numbers take to get here.
    (l) => { if (mine()) { const at = Date.now(); setTimeout(() => { if (mine()) setLive(inPicture(inStep(l, at))); }, liveNumbersDelay() + heldBack(l)); } },
  );
};
/** The scene that was on when test mode came on: put back when it goes off. */
let sceneBeforeTest = "";
// (declared before the source starts: a source that has a song on as it starts calls setLive at once, and with
// these further down that was "Cannot access 'live' before initialization" and the server was gone)
let live: LiveState | null = null;
/** The song's last live state, kept once it ends while Match is still up (see withLive), and when it ended. */
let lastPlayed: { l: LiveState; at: number } | null = null;
let songEnded = false;                 // songEnd was sent for the song being played
// (also before the source starts: its first data and live numbers are timed with syncHold() / liveNumbersDelay() at
// once, and with these further down that was "Cannot access 'aligned' before initialization" on a restart, rig B5)
/** The longest a replay viewer can play behind its player (chroviewer TA_LIVE_MAX_DELAY_MS). */
const VIEWER_MAX_DELAY_MS = 15_000;
let taLiveSeenAt = 0;
/** The latest page report: when song time 0 is on screen (epoch ms here), and each hole's lead over the latest start. */
let aligned: { song: string; zeroAt: number; offsets: Record<string, number> } | null = null;
const liveHistory: { at: number; l: LiveState | null }[] = [];
let alignedSongSeconds = 600;
let lastLiveIn: { l: LiveState | null; at: number } | null = null;
let dataSeq = 0, dataShown = 0;
await startSource(source);

/**
 * Test mode, from the panel: the overlay shows a made-up match instead of the one it follows, with nothing to set up
 * and nothing changed anywhere else (the site, TA and the players are not involved). "rehearsal": a scripted match
 * with fake players, fed through the same code as a real one (sources/rehearsal.ts). "sim": the designers' simulator.
 * It is never kept over a restart: an overlay that starts, starts on its own source.
 */
let switching: Promise<void> = Promise.resolve();
let testFrom = "";      // what the scripted match is played with: "" (made-up), "bracket:<id>" or "pool:<id>" of the followed tournament
function setTestMode(kind: string, from = ""): Promise<void> {
  const to = kind === "rehearsal" || kind === "sim" ? kind : "";
  if (to !== "rehearsal" || !/^(bracket|pool):.+/.test(from)) from = "";
  return switching = switching.then(async () => {
    if ((to === testMode && from === testFrom) || (to === "sim" && ownSource instanceof SimSource)) return;
    // real teams, players and maps for the scripted match: asked of the site before anything is switched, so a
    // refusal leaves the overlay as it was
    let seed: Seed | null = null;
    if (from) {
      if (!site) throw new Error("this overlay follows no site to take a bracket or pool from");
      seed = await site.rehearsal(from) as unknown as Seed;
    }
    // (changing what an already running scripted match is played with: the real show's scene and teams are kept)
    const again = !!testMode;
    if (!again) { ownTeams = liveData?.teams ?? []; heldOrder = deafenOrder(); sceneBeforeTest = show.scene; }
    if (!to) heldOrder = null;
    const old = source;
    source = to === "rehearsal" ? new RehearsalSource(await simPool(), testVideos, seed)
      : to === "sim" ? new SimSource(at("data/pool.json"), config.sim) : ownSource;
    testMode = to;
    testFrom = from;
    testSince = to ? Date.now() : 0;
    await old.stop().catch(() => {});
    for (const t of pendingSwitches) clearTimeout(t);
    pendingSwitches = [];
    setLive(null);
    data = liveData = null;
    dirty = true;
    await startSource(source);
    // The scene follows: the scripted match opens on its picks; off, the scene the real show was on comes back (the
    // made-up match's scene says nothing about the real one: its Final would be left up over a match in play).
    if (to === "rehearsal" && show.auto) setScene("picks", undefined, "test mode on");
    if (!to && sceneBeforeTest) { setScene(sceneBeforeTest, undefined, "test mode off"); sceneBeforeTest = ""; }
    console.log(to ? `test mode on: ${to}` : "test mode off: back on the overlay's own source");
  }).catch((e) => { console.error("test mode:", e); testError = String(e?.message ?? e).slice(0, 200); dirty = true; });
}
let testError = "";
async function simPool() {
  try { return JSON.parse(await Deno.readTextFile(at("data/pool.json"))).map((m: any) => ({ ...m, length: fmtTime(m.duration ?? 0) })); } catch { return []; }
}
/**
 * Replays for the players' boxes while their song plays in test mode: the one asked for each box (a real player's
 * own replay of the map), else one from the playlist, a different one a box.
 */
function testVideos(wanted: (string | null)[]): string[] {
  const spare = [...new Set(show.playlist.items.map((x) => x.ref))].filter((r) => !wanted.includes(r)).sort(() => Math.random() - 0.5);
  return wanted.map((ref) => viewerUrl(ref ?? spare.shift() ?? "", { masterVolume: 0 }));
}

/**
 * How far behind their players the live replays play: `liveDelay`, plus the panel's stream delay. The stream delay
 * is a buffer against network trouble, so the pictures have to sit in it too: with scenes and numbers held back
 * and the replays not, the Match scene came up that long after the song started with the players already that
 * far into it (2026-12-20, 10 s). The viewers are open before the song starts, so they have it from its first note.
 */
function viewerDelay(): number {
  return Math.min(VIEWER_MAX_DELAY_MS, config.liveDelay + Math.max(0, show.streamDelayMs));
}
/** How long live numbers wait: as long as the pictures while the match's videos are live replays, else the stream delay. */
// `liveData` is the site's word as it arrives, not as shown: the map closing (all scores in) takes its TA players away
// while the song's last numbers are still waiting to go up. Dropping to the stream delay then put them up out of order
// and up to 5 s early (rig B5: a held-back player's final score 2 s before their picture, flickering), so the TA
// delay is kept for a minute after the last time the match had TA players.
function liveNumbersDelay(): number {
  if (taLiveOn()) taLiveSeenAt = Date.now();
  const viaTa = Date.now() - taLiveSeenAt < 60_000;
  return viaTa ? Math.max(0, viewerDelay() - 200) : Math.max(0, show.streamDelayMs);
}

let pitchHoldTimer: ReturnType<typeof setTimeout> | undefined;   // ends a "show the up/down limit" hold
let songEndAt = 0;                      // when songEnd last went out
let pendingSwitches: ReturnType<typeof setTimeout>[] = [];
let pageSeq = 0;                        // overlay pages are numbered in the log, in the order they connected   // automation rules waiting out their `after:`
/** The server's log (docker logs): what happened on stream and why, one line each, with the time. */
function say(text: string) { console.log(`${new Date().toISOString()} ${text}`); }
function onEvent(e: EventMsg) {
  const what = `${e.name}${e.why ? ` (${e.why})` : ""}${e.item !== undefined ? ` #${e.item}` : ""}${e.side ? ` side ${e.side}` : ""}`;
  // songEnd can come from two places for the same song (the live feed, and the source seeing TA's "finished"): once
  if (e.name === "songEnd") {
    if (Date.now() - songEndAt < 20_000) return say(`event ${what}: a second one for the same song, ignored`);
    songEndAt = Date.now();
  }
  say(`event ${what} · scene ${show.scene}${show.auto ? "" : " · auto-switch off"}`);
  broadcastOverlays({ type: "event", ...e });
  broadcastPanels({ type: "log", text: `${e.name}${e.item !== undefined ? ` #${e.item}` : ""}${e.side ? ` (${e.side})` : ""}` });
  // A song starting overtakes whatever was still waiting to happen: "back to Picks & Bans 10 s after the last map"
  // must not pull the stream off a map that began in the meantime.
  if (e.name === "mapStart") { if (pendingSwitches.length) say(`  mapStart: ${pendingSwitches.length} waiting scene switch(es) dropped`); for (const t of pendingSwitches) clearTimeout(t); pendingSwitches = []; }
  if (e.name === "mapStart") songMap = mapKey(liveData?.map);
  if (!show.auto) return;
  for (const rule of config.automation) {
    if (rule.on !== e.name) continue;
    if (rule.why && rule.why !== e.why) continue;            // why: pick / result (see mapNext)
    const dur = (v: number | string | undefined) => (typeof v === "number" ? v : parseDuration(v ?? "0"));
    const after = dur(rule.after), stay = dur(rule.stay), from = rule.when?.split(/\s*,\s*/) ?? null;
    const asked = Date.now();
    let giveUp = asked + after + 8000;
    say(`  rule: ${e.name} -> ${rule.scene} after ${after} ms${from ? `, from ${from.join("/")}` : ""}${stay ? `, staying ${stay} ms` : ""}`);
    // after: how long after the event. when: only from these scenes. stay: the scene being left must have been up
    // this long (so what it shows, a map's result, is not cut off). An event can come a moment before the scene it
    // is meant to leave is on (a map ends: Picks & Bans follows 3 s later, and the next map is known at once): the
    // rule then waits for that scene, a short while, instead of finding the wrong scene and doing nothing.
    const wait = (ms: number) => {
      const timer = setTimeout(() => {
        pendingSwitches = pendingSwitches.filter((t) => t !== timer);
        if (!show.auto) return;
        if (from && !from.includes(show.scene)) {
          // (a timed scene, the song summary, is on its way to the one this rule leaves: that wait does not count)
          if (timed) giveUp = Math.max(giveUp, Date.now() + 8000);
          if (stay > 0 && Date.now() < giveUp) wait(250);
          else say(`  rule ${e.name} -> ${rule.scene}: not done, the scene is ${show.scene}`);
          return;
        }
        const left = stay - sceneAge();
        if (left > 0) return wait(left);
        let to = rule.scene;
        if (rule.needs === "result" && !songResultIn()) {
          if (Date.now() - asked < after + (rule.giveUp === undefined ? 4000 : dur(rule.giveUp))) return wait(200);
          say(`  rule ${e.name}: no result for the song yet, ${rule.else ?? "nothing"} instead of ${rule.scene}`);
          if (!rule.else) return;
          to = rule.else;
        }
        putScene(to, rule.fade === undefined ? undefined : dur(rule.fade), `rule ${e.name}`);
      }, ms);
      pendingSwitches.push(timer);
    };
    if (rule.atSongStart && taLiveOn()) atSongStart(e.name, () => wait(after));
    else wait(after);
  }
}

// ------------------------------------------------------------------ timed scenes and the song summary
let songMap = "";                       // the map of the song being played, or the one just over
const mapKey = (m: { hash: string; name: string; difficulty: string } | null | undefined) => (m ? `${m.hash || m.name}|${m.difficulty}` : "");
/** The result on hand (what scenes are shown, not what has only just arrived) is the one of the song just over. */
function songResultIn(): boolean { return !!data?.last && !!songMap && mapKey(data.last.map) === songMap; }
let timed: { scene: string; timer: ReturnType<typeof setTimeout> } | null = null;
const secondsFor = (scene: string) => show.sceneSeconds?.[scene] ?? (config.scenes[scene]?.forMs ?? 0) / 1000;
/** A rule's switch. A timed scene (`for:` / `then:` in overlay.yaml) goes on by itself; one the operator picks stays. */
function putScene(scene: string, fadeMs: number | undefined, by: string) {
  const c = config.scenes[scene];
  if (!c?.then) return setScene(scene, fadeMs, by);
  const sec = secondsFor(scene);
  if (sec <= 0) return setScene(c.then, fadeMs, `${by}, ${scene} is off`);
  setScene(scene, fadeMs, by);
  if (timed) clearTimeout(timed.timer);
  const timer = setTimeout(() => {
    if (timed?.timer !== timer) return;
    timed = null;
    if (show.auto && show.scene === scene) setScene(c.then!, undefined, `${scene} had its ${sec} s`);
  }, sec * 1000);
  timed = { scene, timer };
}

// ------------------------------------------------------------------ live replays in step (TA)
// The overlay page lines every live viewer up on the latest player's song start (msu:liveSync) once all of them have
// been let go, and then says when song time 0 will be on screen (`liveAligned`). Players are not always started
// together in the room (2026-12-20: two pairs 10+ s apart); the pictures are, and so is the Match scene, which comes
// up right at song time 0. Each player's numbers are held back by how far ahead of the latest starter they are.
// Players using the One Fifteen mod need none of that among themselves: this server knows when each began and what song
// time every picture and number is for (sources/play-feed.ts), so it settles song time 0 for all of them and tells the
// pages. Only when a match has players of both kinds do the pages line them up with each other, as above.
/** True while the match's video boxes are live replays, of either kind. */
function taLiveOn(): boolean {
  return taHoles().length > 0 || modHoles().length > 0;
}
function taHoles(): string[] { return Object.keys(liveData?.taLive?.players ?? {}); }
function modHoles(): string[] { return Object.keys(liveData?.playLive ?? {}); }
/** Song time 0 of the One Fifteen run on screen, in this server's time. Null while it is not settled. */
function playZero(feed: PlayFeed): number | null {
  if (feed.run && aligned?.song.includes(feed.run.id)) return aligned.zeroAt;
  // players of both kinds, and the pages lined the others up without this run: it joins them at their song time
  if (feed.run?.startAt && taHoles().length && aligned && !aligned.song.startsWith("mod:") && Date.now() < aligned.zeroAt + alignedSongSeconds * 1000) return aligned.zeroAt;
  const zero = feed.zeroAt(viewerDelay());
  // (players of both kinds: the pages say it. With no page open nobody does, and the numbers go on without)
  return zero === null || (taHoles().length && Date.now() + feed.clock < zero + 25_000) ? null : zero - feed.clock;
}
/** Live numbers with those of players using the One Fifteen mod looked up for the song time that is on screen. */
function inPicture(l: LiveState | null): LiveState | null {
  const feed = source.feed?.();
  if (!feed || l?.phase !== "playing" || !l.players) return l;
  const zero = playZero(feed), time = zero === null ? -1 : (Date.now() - zero) / 1000 * feed.rate;
  let any = false;
  const at = (p: LivePlayer): LivePlayer => {
    if (!p.playId || p.runId !== feed.run?.id) return p;      // (a run after it is on its way: the last numbers stay)
    any = true;
    const own = zero === null ? -1 : feed.songTime(p.playId, zero + feed.clock), n = feed.numbers(p.playId, own);
    return { playId: p.playId, runId: p.runId, score: n.score, acc: n.maxSoFar ? n.score / n.maxSoFar : null, combo: n.combo, misses: n.misses, finished: own > 0 && n.finished };
  };
  const players = { a: l.players.a?.map(at), b: l.players.b?.map(at) };
  return any ? { ...l, players, time: Math.max(0, Math.min(time, Number(l.duration) || time)) } : l;
}
/** What the pages have to know to place those players' pictures (web/engine/play.js). */
function playMsg() {
  const feed = source.feed?.();
  if (!feed?.run || !modHoles().length) return null;
  return { runId: feed.run.id, zeroAt: taHoles().length ? null : feed.zeroAt(viewerDelay()), clock: feed.clock, delay: viewerDelay() };
}
let playSaid = "";
setInterval(() => {
  const feed = source.feed?.();
  if (!feed?.run) return;
  // (also once the run is over and its players are no longer in the boxes to come: their last seconds are on screen)
  const shown = live?.phase === "playing" ? inPicture(live) : live;
  if (shown !== live) setLive(shown);
  if (!modHoles().length) return;
  const zero = playZero(feed), run = feed.run.id;
  if (zero !== null && !taHoles().length && !aligned?.song.includes(run)) {
    say(`One Fifteen run ${run}: song time 0 on screen in ${Math.round(zero - Date.now())} ms`);
    setAligned(`mod:${run}`, zero, Object.fromEntries(Object.entries(liveData!.playLive!).map(([hole, id]) => [hole, feed.ahead(id, viewerDelay())])));
  }
  if (playSaid !== `${run} ${zero}`) { playSaid = `${run} ${zero}`; dirty = true; }
}, 200);
let zeroWaiters: { run: () => void; timer: ReturnType<typeof setTimeout> }[] = [];
/** How long a rule waits for the pages to line the replays up before it switches anyway. */
const ALIGN_GIVE_UP_MS = 45_000;
function alignedFresh(): boolean {
  return !!aligned && aligned.zeroAt > Date.now() - 5000;
}
function atSongStart(why: string, run: () => void) {
  const go = () => {
    const at = aligned!.zeroAt - Date.now();
    say(`  ${why}: the live replays are in step, song time 0 on screen in ${Math.max(0, at)} ms`);
    const t = setTimeout(() => { pendingSwitches = pendingSwitches.filter((x) => x !== t); run(); }, Math.max(0, at));
    pendingSwitches.push(t);
  };
  if (alignedFresh()) return go();
  say(`  ${why}: waiting for every live replay to be in step (at most ${ALIGN_GIVE_UP_MS / 1000} s)`);
  const w = { run: go, timer: 0 as unknown as ReturnType<typeof setTimeout> };
  w.timer = setTimeout(() => {
    zeroWaiters = zeroWaiters.filter((x) => x !== w);
    say(`  ${why}: the live replays never all came in step, switching anyway`);
    run();
  }, ALIGN_GIVE_UP_MS);
  pendingSwitches.push(w.timer);
  zeroWaiters.push(w);
}
function onAligned(m: { song?: unknown; inMs?: unknown; offsets?: unknown }, page: number) {
  const song = String(m.song ?? "").slice(0, 400), inMs = Number(m.inMs);
  if (!song || !Number.isFinite(inMs) || inMs < -60_000 || inMs > 120_000) return;
  // every page says it, each from its own viewers; the first one counts for the whole song. A later page (a panel
  // preview opened mid-song) lines its own up differently, and taking its offsets put the numbers 5 s off (rig C4)
  const streams = (k: string) => k.split("|").map((x) => x.slice(x.indexOf(":") + 1));
  if (aligned && streams(song).some((id) => streams(aligned!.song).includes(id))) return;
  const offsets: Record<string, number> = {};
  if (m.offsets && typeof m.offsets === "object") {
    for (const [hole, v] of Object.entries(m.offsets as Record<string, unknown>)) {
      const ms = Number(v);
      if (/^[ab]\d?$/.test(hole) && Number.isFinite(ms) && ms >= 0 && ms <= 60_000) offsets[hole] = Math.round(ms);
    }
  }
  say(`page ${page}: live replays in step, song time 0 on screen in ${Math.round(inMs)} ms; ahead of the latest start: ${Object.entries(offsets).map(([h, ms]) => `${h} ${(ms / 1000).toFixed(1)} s`).join(", ") || "-"}`);
  setAligned(song, Date.now() + inMs, offsets);
}
function setAligned(song: string, zeroAt: number, offsets: Record<string, number>) {
  aligned = { song, zeroAt, offsets };
  const ws = zeroWaiters; zeroWaiters = [];
  for (const w of ws) { pendingSwitches = pendingSwitches.filter((x) => x !== w.timer); clearTimeout(w.timer); w.run(); }
}
/**
 * Live numbers as the pictures show them: a player who started `offset` ms before the latest starter is shown that
 * much further behind, so their numbers are taken from what arrived that much earlier.
 */
// A held-back player's numbers move on between updates, and after the last one (the others finished, nothing more
// comes) they would otherwise stand still for as long as that player is held back.
setInterval(() => {
  if (!aligned || !lastLiveIn?.l || lastLiveIn.l.phase !== "playing" || !Object.values(aligned.offsets).some((ms) => ms > 0)) return;
  const t = Date.now() - liveNumbersDelay();
  if (t < lastLiveIn.at + 300 || t > lastLiveIn.at + Math.max(...Object.values(aligned.offsets)) + 1000) return;
  if (live?.phase !== "playing") return;
  setLive(inPicture(inStep(lastLiveIn.l, t, false)));
}, 250);
/**
 * The song is over (live goes back to nothing, or on to the next load): held back as far as the player shown furthest
 * behind, or the final scores went up while their pictures still had seconds to play (rig, 2026-12-21: 11 s).
 */
function heldBack(l: LiveState | null): number {
  if (l?.phase === "playing") { alignedSongSeconds = Number(l.duration) || alignedSongSeconds; return 0; }
  // stopped, or left by everyone, before the map's end: the song ends on screen that much sooner too
  if (l === null && aligned) alignedSongSeconds = Math.min(alignedSongSeconds, Math.max(0, (Date.now() + viewerDelay() + syncHold() - aligned.zeroAt) / 1000));
  // (a run is over once its last result is in, a moment after the song; its last picture must have been up by then)
  return syncHold() + (l === null && modHoles().length ? 700 : 0);
}
/** How far the furthest-held player is shown behind their real play, while this song's alignment holds (else 0). */
function syncHold(): number {
  if (!aligned) return 0;
  const now = Date.now();
  if (now < aligned.zeroAt - viewerDelay() - 5000 || now > aligned.zeroAt + (alignedSongSeconds + 90) * 1000) return 0;
  return Math.max(0, ...Object.values(aligned.offsets));
}
/**
 * How long the site's word waits before it goes up. Normally the stream delay (plus syncHold). While a song's live
 * replays are lined up, the pictures are `viewerDelay()` behind the latest starter and the others further, so the
 * site's word on the map (it closed, the match score in the header) went up 1.6-2.4 s before the last picture ended
 * (rig C5/C6: a player missing, the map closed on the others' scores). Then it waits until every picture has passed
 * what is happening now, or until the song has ended on screen, whichever is sooner (never less than before).
 */
function siteDataHold(): number {
  const base = Math.max(0, show.streamDelayMs) + syncHold();
  if (!aligned) return base;
  // (a player of the One Fifteen mod who runs late is still on screen after the others' song is over)
  const feed = source.feed?.(), late = feed?.run && aligned.song.includes(feed.run.id) ? feed.late(aligned.zeroAt + feed.clock) : 0;
  const now = Date.now(), end = aligned.zeroAt + alignedSongSeconds * 1000 + late;
  if (now < aligned.zeroAt - viewerDelay() || now > end + 90_000) return base;
  const asPictures = viewerDelay() + syncHold();
  return Math.max(base, Math.min(asPictures, end + 300 - now));
}
function inStep(l: LiveState | null, at: number, record = true): LiveState | null {
  if (record) { liveHistory.push({ at, l }); lastLiveIn = { l, at }; }
  while (liveHistory.length && liveHistory[0].at < at - 70_000) liveHistory.shift();
  if (!l?.players || l.phase !== "playing" || !aligned) return l;
  // the report is this song's: its latest player was let go (here, not on screen) before now, and not a song ago
  const latestStart = aligned.zeroAt - viewerDelay();
  if (at < latestStart - 5000 || at > latestStart + ((Number(l.duration) || 600) + 60) * 1000) return l;
  const players: NonNullable<LiveState["players"]> = { a: [...(l.players.a ?? [])], b: [...(l.players.b ?? [])] };
  for (const [hole, ms] of Object.entries(aligned.offsets)) {
    if (ms <= 0) continue;
    const side = hole[0] as "a" | "b", i = Math.max(0, Number(hole.slice(1) || 1) - 1);
    // what had arrived `ms` earlier, and only from this player's own song (they started `ms` before the latest)
    let then: LiveState | null = null;
    for (const h of liveHistory) { if (h.at > at - ms) break; if (h.at >= latestStart - ms - 2000) then = h.l; }
    const p = then?.phase === "playing" ? then.players?.[side]?.[i] : undefined;
    if (!players[side]![i]) continue;
    players[side]![i] = p ?? { ...players[side]![i], score: 0, acc: null, combo: 0, misses: 0, finished: false };
  }
  // the map's clock as the pictures show it (song time 0 was on screen at zeroAt): the feed's time is its furthest
  // player's, which ran as far ahead of the pictures as that player is held back (rig B6/C5: 8.5 s / 14.5 s)
  const time = Math.min(Number(l.duration) || 600, Math.max(0, (Date.now() - aligned.zeroAt) / 1000));
  return { ...l, players, time };
}
// how long the scene on air has been on air
let sceneNow = "", sceneSince = Date.now();
function sceneAge() {
  if (show.scene !== sceneNow) { sceneNow = show.scene; sceneSince = Date.now(); }
  return Date.now() - sceneSince;
}
setInterval(sceneAge, 100);
function parseDuration(s: string) {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m)?$/.exec(String(s).trim());
  return m ? Number(m[1]) * ({ ms: 1, s: 1000, m: 60_000 }[m[2] ?? "ms"] ?? 1) : 0;
}
// a rule's own crossfade (fade: 200ms) applies to its switch only
let fade: { ms: number; until: number } | null = null;
function setScene(scene: string, fadeMs?: number, by = "the panel") {
  if (!config.scenes[scene]) return;
  if (timed) { clearTimeout(timed.timer); timed = null; }       // someone (or a rule) moved on, or chose to keep it up
  if (scene !== show.scene) say(`scene ${show.scene} -> ${scene} (${by})`);
  fade = fadeMs !== undefined && scene !== show.scene ? { ms: fadeMs, until: Date.now() + 1500 } : null;
  // The whiteboard belongs to the scene it was put up on: another scene coming on air takes it down (the drawing is
  // kept). Left up, it would sit over Picks & Bans or a match when a rule switches there mid-explanation.
  if (scene !== show.scene) closeBoard();
  show.scene = scene;
  saveShow();
  dirty = true;
  queueMicrotask(() => { try { syncTeamReplays(); } catch { /* not started yet */ } });
}

// ------------------------------------------------------------------ staging (Preview / Program, like OBS's Studio Mode)
// On air is `show`, as always. `show.staged` is an optional copy of what the operator sets by hand (scene, up next,
// top bar text, BRB, casters, ticker). Actions sent with "staged": true edit that copy; "take" puts all of it on air
// in one step (normal crossfade), "discardStaged" drops it. Automation and everything without the flag act on air
// only: when a rule switches the on-air scene, the staged copy stays as it is (the panel says that air has moved).
const STAGE_KEYS = ["scene", "header", "upNext", "brb", "starting", "casters", "castersFrom", "ticker"] as const;
const STAGEABLE = new Set(["scene", "header", "upNext", "brb", "starting", "casters", "castersFrom", "ticker"]);
let target: ShowState | StagedShow = show;     // what the action being run edits: on air, or the staged copy
function ensureStaged(): StagedShow {
  show.staging = true;
  if (!show.staged) {
    const copy = structuredClone(Object.fromEntries(STAGE_KEYS.map((k) => [k, show[k]]))) as unknown as StagedShow;
    copy.casters = copy.casters.map((c) => ({ ...c, speaking: false }));
    show.staged = { ...copy, airScene: show.scene };
  }
  return show.staged;
}
/** Is anything staged that differs from what is on air? (A countdown that has only ticked on doesn't count.) */
function stagedDiffers(): boolean {
  const st = show.staged;
  if (!st) return false;
  if (st.brbMinutes !== undefined || st.startingMinutes !== undefined) return true;
  const plain = (c: { id: string; name: string; handle: string; avatar: string }[]) => JSON.stringify(c.map((x) => [x.id, x.name, x.handle, x.avatar]));
  return st.scene !== show.scene || st.header !== show.header || JSON.stringify(st.upNext) !== JSON.stringify(show.upNext)
    || JSON.stringify(st.brb) !== JSON.stringify(show.brb) || (st.starting?.endsAt ?? 0) !== (show.starting?.endsAt ?? 0) || st.castersFrom !== show.castersFrom
    || (st.castersFrom === "panel" && plain(st.casters) !== plain(show.casters)) || JSON.stringify(st.ticker) !== JSON.stringify(show.ticker);
}
function take() {
  const st = show.staged;
  if (!st) return;
  show.header = st.header; show.upNext = st.upNext; show.ticker = st.ticker;
  show.brb = { ...st.brb, endsAt: st.brbMinutes !== undefined ? Date.now() + st.brbMinutes * 60_000 : st.brb.endsAt };
  show.starting = { endsAt: st.startingMinutes !== undefined ? Date.now() + st.startingMinutes * 60_000 : st.starting?.endsAt ?? 0 };
  // a list the Discord bot keeps is live already: don't put a stale copy of it back
  if (!(st.castersFrom === "discord" && show.castersFrom === "discord")) show.casters = st.casters;
  show.castersFrom = st.castersFrom;
  applyDiscordCasters();       // staged "from Discord" going on air: whoever is in the channel now
  show.staged = null;
  setScene(st.scene);
}
/** The show as a staged preview sees it: on air, with the staged values over it. */
const stagedView = () => ({ ...show, ...(show.staged ?? {}) });

// ------------------------------------------------------------------ sockets
const overlays = new Set<WebSocket>();
const panels = new Set<WebSocket>();
const send = (ws: WebSocket, m: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
const broadcastOverlays = (m: unknown) => overlays.forEach((ws) => send(ws, m));
const broadcastPanels = (m: unknown) => panels.forEach((ws) => send(ws, m));
const broadcastAll = (m: unknown) => { broadcastOverlays(m); broadcastPanels(m); };

const stagedViews = new Set<WebSocket>();     // previews of the staged state (&staged)
/** Overlay pages that gave the key (optional): the ones whose reports about a replay's length and end are believed. */
const trusted = new WeakSet<WebSocket>();
// The casters' voices. The Discord bot sends each Opus packet it hears in the voice channel (/ws/bot); they go on,
// as they are, to the overlay pages that asked for them (&voices on the socket: OBS, and a panel preview whose
// operator switched voices on) and that someone vouches for (the key, or signed in). Nothing is kept or decoded here.
const voiceTo = new Set<WebSocket>();
function relayVoice(data: ArrayBuffer) {
  const b = new Uint8Array(data);
  if (b.length < 3 || b.length > 1400 || b[0] < 5 || b[0] > 25 || b.length <= 1 + b[0]) return;
  if (!show.mix!.voicesOn) return;
  const id = new TextDecoder().decode(b.subarray(1, 1 + b[0]));
  if (show.discord!.hidden.includes(id)) return;       // in the channel, not a caster: not heard either
  for (const ws of voiceTo) if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 256_000) ws.send(b);
}
const MAX_PLAY_PAGES = 60;                    // the same for the players' pictures (/ws/play): each takes 16 KB/s, and a song's worth at once
let playPages = 0;
const MAX_OVERLAYS = 200;                     // watching needs no key, so there is a ceiling
// ------------------------------------------------------------------ live gameplay (TA bridge / mock TA)
/** Live gameplay changed: from the `live` action (tools, the old TA bridge) or from the source (BSCompStats in TA mode). */
function setLive(a: any) {
  const before = live;
  const was = live?.phase ?? null;
  live = a?.phase ? { matchId: a.matchId, phase: a.phase, load: a.load, time: Number(a.time) || 0, duration: Number(a.duration) || 0, players: a.players, feeds: a.feeds, startedAt: Number(a.startedAt) || undefined } : null;
  const now = live?.phase ?? null;
  if (was === "playing" && now === null && before) lastPlayed = { l: before, at: Date.now() };
  if (now) lastPlayed = null;
  if (now !== was) say(`live ${was ?? "none"} -> ${now ?? "none"}${live ? ` · match ${live.matchId} · ${Math.round(live.time ?? 0)} of ${Math.round(live.duration ?? 0)} s` : before ? ` · was at ${Math.round(before.time ?? 0)} of ${Math.round(before.duration ?? 0)} s` : ""}`);
  if (now !== was && now === "loading") { onEvent({ name: "mapLoad" }); songEnded = false; }
  if (now !== was && now === "playing") { onEvent({ name: "mapStart" }); if (was !== "loading") songEnded = false; }
  // The song is over (the referee still has to close the map): every player has reported a finish, or the live
  // feed stopped at the end of the song. The second case matters: a player who quits, fails out or drops never
  // reports "finished", and waiting for all of them meant the overlay sat on Match until the map was closed.
  const everyone = (Object.values(live?.players ?? {}).flat() as ({ finished?: boolean } | null)[]).filter(Boolean);
  const allDone = now === "playing" && everyone.length > 0 && everyone.every((p) => p?.finished);
  const ranOut = was === "playing" && now === null && (before?.duration ?? 0) > 0 && (before?.time ?? 0) >= before!.duration! - 3;
  if (!songEnded && (allDone || ranOut)) {
    songEnded = true;
    say(`song over: ${allDone ? "every player has finished" : "the live feed stopped at the end of the song"}`);
    onEvent({ name: "songEnd" });
  }
  dirty = true;
}

const followedMatch = () => ((source as any).panel?.()?.following as string | undefined) ?? "";
/** A TA-mode match's video holes: a replay viewer following each lineup player's live replay. */
function withTaFeeds(d: OverlayData | null): OverlayData | null {
  // (the One Fifteen mod: a viewer the page hands the player's batches to, see web/engine/play.js)
  const play = liveData?.playLive ?? d?.playLive;
  if (d && play) d = { ...d, feeds: { ...Object.fromEntries(Object.entries(play).map(([hole, id]) => [hole, `${VIEWER}/?${new URLSearchParams({ play: id, taDelay: String(viewerDelay()), hideUI: "true" })}`])), ...(d.feeds ?? {}) } };
  if (!d?.taLive) return d;
  // Who is playing is taken as it stands now, not stream-delay ago: a viewer only has what its player did since it
  // connected, so it must be open before the song starts to have the delay's worth of it when the scene comes up.
  const ta = liveData?.taLive && Object.keys(liveData.taLive.players ?? {}).length ? liveData.taLive : d.taLive;
  const relay = TA_RELAY || ta.relay;
  const feeds = Object.fromEntries(Object.entries(ta.players).map(([hole, id]) =>
    [hole, `${VIEWER}/?${new URLSearchParams({ taLive: `/ta-live/${relay}/u/${id}`, taDelay: String(viewerDelay()), hideUI: "true" })}`]));
  if (play) for (const hole of Object.keys(play)) delete feeds[hole];
  return { ...d, feeds: { ...feeds, ...(d.feeds ?? {}) } };
}
/**
 * The song has ended but Match is still up (the pictures play out, then a rule goes to Picks): the chips keep the
 * song's last combo and misses and the clock its last time. The site's word on a closed map has the final score and
 * accuracy but no combo or misses, so with the live state gone every chip went to "0x · 0 MISS" and the clock to
 * 0:00 for the last seconds on Match (rig C6/C7: a player missing, the site's TA phase "finished" with the map open).
 */
function withLastPlayed(d: OverlayData): OverlayData {
  const k = lastPlayed;
  // (also for 3 s after Match went off air: the page fades it out over half a second, and its chips showed
  // "0x · 0 MISS" through the fade, rig C8)
  if (!k || (show.scene !== "match" && sceneAge() > 3000) || Date.now() - k.at > 60_000 || (k.l.matchId && k.l.matchId !== followedMatch())) return d;
  const out: OverlayData = structuredClone(d);
  for (const s of ["a", "b"] as const) {
    const lp = k.l.players?.[s] ?? [];
    const ps = out[s].players ?? [];
    ps.forEach((p, i) => {
      const was = lp[i];
      if (!was) return;
      p.combo = p.combo || was.combo || 0;
      p.misses = p.misses || was.misses || 0;
    });
    if (ps.length && lp.length) {
      out[s].misses = ps.reduce((t, p) => t + (p.misses || 0), 0);
      out[s].combo = Math.min(...ps.map((p) => p.combo || 0));
    }
  }
  if (out.map && k.l.duration) {
    out.map.progress = Math.min(1, (k.l.time ?? 0) / k.l.duration);
    out.map.time = fmtTime(k.l.time ?? 0);
  }
  return out;
}
/** The score bar's numbers (model.ts `scoreBar`) and Getting Ready's next map (model.ts `nextUp`), for whichever
 *  data is sent: live or the site's after a map. */
const withZones = (d: OverlayData | null): OverlayData | null => d?.schedule ? { ...d, schedule: withClocks(d.schedule, config.timezones) } : d;
function withBar(d: OverlayData | null): OverlayData | null {
  return d && { ...d, bar: scoreBar(d), next: nextUp(d) };
}
function withLive(d: OverlayData | null): OverlayData | null {
  d = withTaFeeds(d);
  if (d && !live?.phase) return withLastPlayed(d);
  if (!d || !live?.phase || (live.matchId && live.matchId !== followedMatch())) return d;
  const out: OverlayData = structuredClone(d);
  for (const s of ["a", "b"] as const) {
    const lp = live.players?.[s] ?? [];
    if (!lp.length) continue;
    out[s].players = lp.map((p, i) => ({ ...(out[s].players[i] ?? { name: "?", avatar: "", score: 0, acc: null, combo: 0, misses: 0, finished: false }), ...p }));
    const ps = out[s].players;
    // The side's figures, as the match is scored (model.ts `sideFigures`): on match points the players' own points
    // added together, and the accuracy BSCompStats decides the map on.
    // (a player who has not hit a note yet has no accuracy, not 0 %: counted as 0 it threw the bar to one end at
    // the start of every song)
    const fig = sideFigures(ps.map((p) => (p.acc === 0 && !p.score ? null : p.acc)), out.match);
    ps.forEach((p, i) => (p.matchPoints = fig.each[i]));
    out[s].acc = fig.acc;
    out[s].matchPoints = fig.matchPoints;
    out[s].score = ps.reduce((t, p) => t + (p.score || 0), 0);
    out[s].misses = ps.reduce((t, p) => t + (p.misses || 0), 0);
    out[s].combo = Math.min(...ps.map((p) => p.combo || 0));
    out[s].finished = ps.every((p) => p.finished);
  }
  // Until both sides have a figure nobody leads: one side's first note against nothing threw the bar to its end stop
  // for a moment at the start of every song.
  const both = out.a.acc !== null && out.b.acc !== null;
  out.a.leading = both && out.a.acc! > out.b.acc!;
  out.b.leading = both && out.b.acc! > out.a.acc!;
  out.diff = both ? out.a.acc! - out.b.acc! : 0;
  out.tug = 0.5 + Math.max(-1, Math.min(1, out.diff / TUG_FULL)) / 2;
  out.match.phase = live.phase;
  out.match.load = live.phase === "loading" ? live.load ?? "loading" : "";
  if (out.map && live.duration) {
    out.map.progress = Math.min(1, (live.time ?? 0) / live.duration);
    out.map.time = fmtTime(live.time ?? 0);
  }
  out.feeds = { ...(out.feeds ?? {}), ...(live.feeds ?? {}) };
  if (live.startedAt) out.feedsStartAt = live.startedAt;
  return out;
}

/** A replay link as typed in the panel -> our viewer's address. BeatLeader: a score link or id; ScoreSaber: "ss:<id>" or a watch link. */
function viewerUrl(entry: string, settings: Record<string, unknown> = {}, autoplay = true): string {
  const e = entry.trim();
  const q = new URLSearchParams({ hideUI: "true" });
  if (autoplay) q.set("autoplay", "true");
  let m: RegExpExecArray | null;
  if ((m = /^(?:bl:)?(\d+)$/i.exec(e)) || (m = /beatleader\.(?:com|xyz|net)\/(?:score|replay)?\/?(?:\?scoreId=)?(\d+)/i.exec(e)) || (m = /[?&]scoreIdBL=(\d+)/i.exec(e)) || (m = /replay\.beatleader\.(?:com|xyz)\/\?.*scoreId=(\d+)/i.exec(e))) q.set("scoreIdBL", m[1]);
  else if ((m = /^ss:(\d+)$/i.exec(e)) || (m = /scoresaber\.com\/.*?[?&]scoreId=(\d+)/i.exec(e)) || (m = /[?&]scoreId=(\d+)/i.exec(e))) q.set("scoreId", m[1]);
  else if (/^https?:\/\/.+\.bsor$/i.test(e)) q.set("replayUrl", e);
  else return "";
  if (Object.keys(settings).length) q.set("settings", JSON.stringify(settings));
  return `${VIEWER}/?${q}`;
}

/**
 * A playlist replay's info as scenes show it: a tournament player's replay is "played by" the name (and picture) the
 * tournament gives them, not the one BeatLeader has for the account (an organiser's nickname was on every scene but
 * the breaks' "played by").
 */
function shownInfo(it: ShowState["playlist"]["items"][number]) {
  if (!it.info || !it.player) return it.info;
  const lc = it.player.toLowerCase();
  const known = (liveData?.teams ?? ownTeams).flatMap((t) => t.players as { name: string; avatar?: string | null }[]).find((p) => p.name?.toLowerCase() === lc);
  return { ...it.info, player: it.player, playerAvatar: known?.avatar || it.info.playerAvatar };
}

/** The playlist as overlays need it: what plays in feed:main, on which clock, and the song info for the scenes. */
function replayMsg() {
  const it = playlist.current, c = show.playlist.current;
  if (!it || !c) return null;
  const next = playlist.upNext();
  const i = show.playlist.items.indexOf(it);
  return {
    id: it.id, url: viewerUrl(it.ref, { masterVolume: 0 }, false), startAt: c.startAt, pausedAt: c.pausedAt, duration: c.duration,
    switchedAt: c.switchedAt, info: shownInfo(it), next: next && next !== it ? shownInfo(next) : null, index: i + 1, count: show.playlist.items.length,
    mode: show.playlist.mode, team: it.team ?? "",
    // the replay after this one: a spare viewer loads it meanwhile, so it is in when its turn comes (a replay was
    // only asked for when it became current: the "up next" card sat over an empty box until it had loaded)
    nextUrl: next && next !== it ? viewerUrl(next.ref, { masterVolume: 0 }, false) : "",
  };
}
// the playlist's clock; the client shows/hides the "up next" card from the same numbers
// (no overlay open = nobody watching: the clock waits instead of playing songs to no one)
setInterval(() => playlist.tick(replayScenes.has(show.scene) && overlays.size > 0), 250);

/**
 * Whose replays the playlist plays. The data source lists every team's showcase replays, whose each one is, and which
 * teams are out of the bracket. In a break (Starting Soon, Intermission, Be Right Back) the playlist plays its mix:
 * the panel's own replays and those of every team still in. On a scene marked `replays: players` (Getting Ready),
 * while a match is under way, it plays someone about to play: the lineups of the map that is up, else their teams.
 * See server/playlist.ts.
 */
function syncTeamReplays() {
  const d = liveData;
  if (!d) return;
  // Test mode: its fake teams have no replays, and must not take the real teams' out of the mix (nor their marks).
  // Breaks keep playing the real ones, and Getting Ready takes a "lineup" from them, a different one each map.
  if (testMode) {
    const { teams } = withSides(ownTeams, []);
    const withReplays = teams.filter((t) => !t.out && t.players?.length);
    const pick = (i: number) => withReplays.length ? withReplays[(d.match.mapNumber + i) % withReplays.length] : null;
    const lineup = [pick(0), pick(1)].filter((t, i, all) => t && all.indexOf(t) === i) as typeof teams;
    const on = d.match.phase !== "idle" && d.match.phase !== "done" && config.scenes[show.scene]?.replays === "players" && lineup.length > 0;
    playlist.setTeams(teams, on ? { teams: lineup.map((t) => t.name), players: lineup.flatMap((t) => (t.players ?? []).slice(0, 2).map((p) => p.name)) } : null,
      replayScenes.has(show.scene) && overlays.size > 0);
    return;
  }
  const { teams, follow } = withSides(d.teams ?? [], [d.a, d.b]);
  const inMatch = d.match.phase !== "idle" && d.match.phase !== "done";
  // the lineups of the map to play next (`next`), not the sides': those stay on the map before it while its result is up
  const up = nextUp(d);
  const focus = inMatch && config.scenes[show.scene]?.replays === "players"
    ? { teams: follow, players: [...(up?.a.players ?? d.a.players), ...(up?.b.players ?? d.b.players)].map((p) => p.name) } : null;
  playlist.setTeams(teams, focus, replayScenes.has(show.scene) && overlays.size > 0);
}
setInterval(syncTeamReplays, 1000);

const stateMsg = (staged = false) => ({
  type: "state", data: withZones(withBar(withLive(data))), show: { ...(staged ? stagedView() : show), playlist: undefined, staged: undefined }, colors: config.colors,
  crossfade: fade && Date.now() < fade.until ? fade.ms : config.crossfade, designVersion,
  replay: replayMsg(), now: Date.now(),
  // the HitScoreVisualizer config for the replay viewers' flying hit scores: a file in design/ (overlay.yaml `hsv:`)
  hsv: config.hsv,
  viewerPattern: VIEWER_PATTERN.includes("{n}") ? VIEWER_PATTERN : "",
  play: playMsg(),
});
const panelMsg = async () => ({
  ...stateMsg(), staging: !!show.staging, staged: show.staged ? { ...stagedView(), playlist: undefined, staged: undefined } : null,
  stagedDiffers: stagedDiffers(), airMoved: !!show.staged && show.staged.airScene !== show.scene,
  playlist: { ...show.playlist, position: position(show.playlist), onAir: replayScenes.has(show.scene) }, live: liveData, scenes: Object.fromEntries(Object.entries(config.scenes).map(([k, v]) => [k, v.label ?? k])),
  sceneGroups: Object.fromEntries(Object.entries(config.scenes).map(([k, v]) => [k, v.group ?? ""])),
  timedScenes: Object.entries(config.scenes).filter(([, v]) => v.then).map(([k, v]) => ({ scene: k, label: v.label ?? k, then: config.scenes[v.then!]?.label ?? v.then, seconds: secondsFor(k) })), soundScenes: [...soundScenes],
  source: { name: source.name, status: source.status(), panel: source.panel?.() ?? null },
  test: { mode: testMode, since: testSince, sim: !(ownSource instanceof SimSource), from: testFrom, error: testError,
    brackets: site?.panel().brackets ?? [], pools: site?.panel().pools ?? [] }, overlayUrl: "/overlay", overlayKeyUrl: `/overlay?key=${secrets.overlayKey}`,
  errors: [configError, ...Object.values(await designList()).map((d) => d.error)].filter(Boolean),
  discord: { voice: { bot: botLines.size > 0, hearing: voiceTo.size },
    // the players' channel: the settings, what the bot says of it, and each player of the match with the Discord
    // account that will be deafened for them (`from`: panel = picked here, site = their sign-in on the site)
    room: { chosen: show.discord!.room, on: !!show.discord!.deafen, line: botLines.size > 0, fresh: Date.now() - discordRoom.at < 15_000, ...discordRoom,
      playing: lastPlaying(),
      players: (source.roster?.() ?? []).map((p) => ({ id: p.id, name: p.name, team: p.team, discordId: discordOf(p), site: p.discordId ?? "", from: p.id in show.discord!.players! ? "panel" : p.discordId ? "site" : "" })) },
    bot: discordBot.tag, seenAt: discordBot.seenAt, following: discordBot.following, channels: discordBot.channels, chosen: show.discord!.channelId,
    people: discordBot.people.map((c) => ({ id: c.id, name: c.name, handle: c.handle, avatar: c.avatar, hidden: show.discord!.hidden.includes(c.id) })) },
});
setInterval(async () => {
  if (!dirty) return;
  dirty = false;
  const air = stateMsg(), next = stagedViews.size ? stateMsg(true) : null;
  for (const ws of overlays) send(ws, stagedViews.has(ws) ? next : air);
  if (panels.size) { const m = await panelMsg(); broadcastPanels(m); }
}, 50);

// ------------------------------------------------------------------ actions (panel + HTTP API)

/**
 * Set a countdown from an action: `minutes` (from now; staged, it starts counting at "Go live"), `at` (the moment it
 * reaches 0:00, epoch ms: the panel turns a clock time into one) or `off: true` (no countdown shown).
 */
function countdown(a: Record<string, unknown>, timer: { endsAt: number }, stagedKey: "brbMinutes" | "startingMinutes") {
  const staged = target !== show ? (target as StagedShow) : null;
  if (a.off) { timer.endsAt = 0; if (staged) delete staged[stagedKey]; return; }
  if (a.at !== undefined) {
    const at = Number(a.at);
    if (!Number.isFinite(at) || at <= Date.now() || at > Date.now() + 24 * 3600_000) throw new Error("pick a time within the next 24 hours");
    timer.endsAt = at; if (staged) delete staged[stagedKey]; return;
  }
  if (a.minutes === undefined) return;
  const min = Number(a.minutes);
  if (!Number.isFinite(min) || min <= 0 || min > 600) throw new Error("minutes must be between 0 and 600");
  timer.endsAt = Date.now() + min * 60_000;
  if (staged) staged[stagedKey] = min;     // counts down from "Go live"
}
const actions: Record<string, (a: any) => unknown> = {
  scene: (a) => { if (target === show) setScene(a.scene); else if (config.scenes[a.scene]) target.scene = a.scene; },
  // staging: on/off (off drops what was staged), "take" = staged goes on air, "discardStaged" = Next is On air again
  staging: (a) => { show.staging = !!a.on; if (!show.staging) show.staged = null; },
  take: () => take(),
  discardStaged: () => { show.staged = null; },
  auto: (a) => { show.auto = !!a.on; },
  // from the panel: typing casters in takes over from the Discord bot until the bot is switched back on
  casters: (a) => { target.casters = (a.casters ?? []).map(cleanCaster); target.castersFrom = "panel"; },
  castersFrom: (a) => { target.castersFrom = a.from === "discord" ? "discord" : "panel"; if (target === show) applyDiscordCasters(); },
  // from the caster bot (discord-bot/): who is in the casting voice channel, and who is talking. Everyone in the channel is kept; who is shown is that list less whoever the
  // panel has hidden (a producer, an observer).
  discordCasters: (a) => { discordBot.people = (a.casters ?? []).map(cleanCaster).filter((c: any) => c.id); applyDiscordCasters(); },
  // the bot's sign of life, every few seconds: who it is, the voice channels it can see, the one it follows. The
  // answer tells it which channel the panel wants.
  discordBot: (a) => {
    discordBot.tag = String(a.bot ?? "").slice(0, 80);
    discordBot.following = String(a.following ?? "");
    discordBot.channels = (Array.isArray(a.channels) ? a.channels : []).slice(0, 200)
      .map((c: any) => ({ id: String(c.id), name: String(c.name ?? "").slice(0, 80), guild: String(c.guild ?? "").slice(0, 80), people: Number(c.people) || 0 }));
    discordBot.seenAt = Date.now();
    return { channelId: show.discord!.channelId };
  },
  // picking a channel is asking for its people: that switches "from Discord" on as well (in Next, while staging)
  // the players' voice channel (see "players' channel" below)
  discordRoom: (a) => { show.discord!.room = String(a.channelId ?? ""); sendOrders(); },
  discordDeafen: (a) => { show.discord!.deafen = !!a.on; sendOrders(); },
  discordPlayer: (a) => {
    const id = String(a.playerId ?? ""), to = a.discordId === null || a.discordId === undefined ? null : String(a.discordId);
    if (!id) return;
    if (to === null) delete show.discord!.players![id];        // back to what the site knows
    else if (to === "" || /^\d{5,25}$/.test(to)) show.discord!.players![id] = to;
    const ids = Object.keys(show.discord!.players!);
    if (ids.length > 500) delete show.discord!.players![ids[0]];
    sendOrders();
  },
  discordRelease: () => { show.discord!.release = (show.discord!.release ?? 0) + 1; sendOrders(); },
  discordDeafenTest: (a) => {
    if (!/^\d{5,25}$/.test(String(a.id ?? ""))) throw new Error("nobody to test");
    if (!botLines.size) throw new Error("the bot is not connected");
    for (const ws of botLines) send(ws, { type: "deafenTest", id: String(a.id), ms: 4000 });
  },
  discordChannel: (a) => { show.discord!.channelId = String(a.channelId ?? ""); if (show.discord!.channelId) { (show.staging ? ensureStaged() : show).castersFrom = "discord"; applyDiscordCasters(); } },
  discordHide: (a) => {
    const id = String(a.id ?? ""), hidden = new Set(show.discord!.hidden);
    if (!id) return;
    a.hidden ? hidden.add(id) : hidden.delete(id);
    show.discord!.hidden = [...hidden];
    applyDiscordCasters();
  },
  // live gameplay from a TA bridge or tools/mock-ta (see LiveState in model.ts)
  live: (a) => setLive(a),
  // the replay playlist: { action: "playlist", op: "add", refs: [...] } and play / next / prev / restart / remove / queue (id, at) /
  // skip / redraw / use (ids, on) / mode / clear (see server/playlist.ts)
  playlist: (a) => {
    const ops: Record<string, () => void> = {
      add: () => playlist.add(Array.isArray(a.refs) ? a.refs : String(a.refs ?? "").split("\n")),
      play: () => playlist.play(String(a.id)), next: () => playlist.next(), prev: () => playlist.prev(),
      restart: () => playlist.restart(), remove: () => playlist.remove(String(a.id)),
      queue: () => playlist.queueAdd(String(a.id), Number(a.at) || 0), skip: () => playlist.queueSkip(String(a.id)), redraw: () => playlist.queueRedraw(),
      use: () => playlist.use((Array.isArray(a.ids) ? a.ids : [a.id]).map(String), !!a.on),
      mode: () => playlist.setMode(String(a.mode)), clear: () => playlist.clear(),
      followTeams: () => playlist.setFollowTeams(!!a.on),
      resetPlayed: () => playlist.resetPlayed(),
    };
    if (!ops[a.op]) throw new Error(`unknown playlist op "${a.op}"`);
    ops[a.op]();
  },
  replays: (a) => playlist.set(a.replays ?? []),        // the whole list at once (older API)
  speaking: (a) => {
    const c = show.casters.find((x) => x.id && x.id === String(a.id));
    if (c) c.speaking = !!a.on;
  },
  header: (a) => { target.header = String(a.header ?? ""); },
  signOff: (a) => { show.signOff = !!a.on; },
  // the Casters scene's "up next" block: two team names, or one line of text; all empty = hidden
  upNext: (a) => { target.upNext = { a: String(a.a ?? "").trim(), b: String(a.b ?? "").trim(), text: String(a.text ?? "").trim() }; },
  viewer: (a) => {
    if (a.lockPitch !== undefined) show.viewer.lockPitch = !!a.lockPitch;
    const deg = (x: unknown) => Math.max(0, Math.min(90, Number(x) || 0));
    if (a.z !== undefined) show.viewer.z = Math.max(-3, Math.min(3, Math.round((Number(a.z) || 0) * 100) / 100));
    if (a.fov !== undefined) show.viewer.fov = Math.max(30, Math.min(120, Math.round(Number(a.fov)) || 70));
    if (a.pitchUp !== undefined) show.viewer.pitchUp = deg(a.pitchUp);
    if (a.pitchDown !== undefined) show.viewer.pitchDown = deg(a.pitchDown);
    if (a.pitchLimit !== undefined) show.viewer.pitchUp = show.viewer.pitchDown = deg(a.pitchLimit);   // older tools
    // show a limit: every replay camera sits at it for a few seconds (at most 30), then follows the players again
    if (a.pitchHold !== undefined) {
      const dir = a.pitchHold === "up" || a.pitchHold === "down" ? a.pitchHold : null;
      const ms = Math.max(1000, Math.min(30_000, Number(a.holdMs) || 5000));
      clearTimeout(pitchHoldTimer);
      show.viewer.pitchHold = dir ? { dir, until: Date.now() + ms } : null;
      if (dir) pitchHoldTimer = setTimeout(() => { show.viewer.pitchHold = null; dirty = true; }, ms);
    }
    if (a.renderScale !== undefined) show.viewer.renderScale = Math.max(0.25, Math.min(1, Number(a.renderScale) || 1));
    if (a.maxFps !== undefined) show.viewer.maxFps = Math.max(10, Math.min(120, Number(a.maxFps) || 60));
    if (a.quality !== undefined) show.viewer.quality = ["high", "medium", "low", "none"].includes(String(a.quality)) ? a.quality : "medium";
    if (a.distortion !== undefined) show.viewer.distortion = !!a.distortion;
    if (a.output !== undefined) show.viewer.output = [0, 720, 1080, 1440, 2160].includes(Number(a.output)) ? Number(a.output) : 1080;
  },
  // the mixer: the music's level for everything and per scene, and the hitsounds' (0 to 1: a replay viewer cannot
  // play louder than its recording)
  mix: (a) => {
    const level = (x: unknown) => Math.max(0, Math.min(1, Math.round((Number(x) || 0) * 100) / 100));
    const mix = show.mix!;
    if (a.music !== undefined) mix.music = level(a.music);
    if (a.hits !== undefined) mix.hits = level(a.hits);
    if (a.scene !== undefined && a.level !== undefined && String(a.scene) in config.scenes) mix.scenes[String(a.scene)] = level(a.level);
    // the casters' voices: up to 2 (twice as loud as Discord sent them), each person's own level by Discord id
    const loud = (x: unknown) => Math.max(0, Math.min(2, Math.round((Number(x) || 0) * 100) / 100));
    if (a.voicesOn !== undefined) mix.voicesOn = !!a.voicesOn;
    if (a.voices !== undefined) mix.voices = loud(a.voices);
    if (a.person !== undefined && a.level !== undefined && /^\d{5,25}$/.test(String(a.person))) {
      mix.people![String(a.person)] = loud(a.level);
      const ids = Object.keys(mix.people!);
      if (ids.length > 200) delete mix.people![ids[0]];
    }
  },
  brb: (a) => {
    Object.assign(target.brb, a.brb ?? {});
    countdown(a, target.brb, "brbMinutes");
  },
  starting: (a) => { countdown(a, (target.starting ??= { endsAt: 0 }), "startingMinutes"); },
  sceneSeconds: (a) => {
    const sec = Number(a.seconds);
    if (!config.scenes[a.scene]?.then) throw new Error("that scene has no timer");
    if (!Number.isFinite(sec) || sec < 0 || sec > 600) throw new Error("seconds must be between 0 and 600");
    show.sceneSeconds = { ...show.sceneSeconds, [a.scene]: sec };
  },
  ticker: (a) => { target.ticker = (a.ticker as string[]).map((s) => s.trim()).filter(Boolean); },
  feeds: (a) => { show.feeds = a.feeds; },
  streamDelay: (a) => { show.streamDelayMs = Math.max(0, Number(a.ms) || 0); },
  source: (a) => source.control?.(a.control, a),
  testMode: (a) => { testError = ""; return setTestMode(String(a.mode ?? ""), String(a.from ?? "")); },
};
// ------------------------------------------------------------------ whiteboard
// Drawn in the panel, shown on stream on top of whatever scene is on, so it stays through scene changes. It is
// not part of the show state: a stroke in progress sends a few points many times a second, and the whole show must
// not be sent again each time. It has its own messages (the whole board to a page that connects or after undo /
// clear; one stroke, or a few more points of one, while someone draws) and its own file.
interface Stroke { id: string; color: string; width: number; erase?: boolean; points: number[] }
const board = await readJson<{ open: boolean; strokes: Stroke[] }>("board.json", { open: false, strokes: [] });
board.strokes = Array.isArray(board.strokes) ? board.strokes : [];
const MAX_STROKES = 600, MAX_STROKE_NUMBERS = 8000;
let boardTimer: ReturnType<typeof setTimeout> | undefined;
const saveBoard = () => { clearTimeout(boardTimer); boardTimer = setTimeout(() => Deno.writeTextFile(dataAt("board.json"), JSON.stringify(board)).catch(() => {}), 700); };
function closeBoard() {
  try { if (!board.open) return; } catch { return; }      // a scene set while starting up: no board yet
  board.open = false;
  broadcastAll(boardMsg());
  saveBoard();
}
const boardMsg = () => ({ type: "board", open: board.open, strokes: board.strokes, box: config.whiteboard });
/** Points as the panel sent them, made safe: pairs of numbers from 0 to 1, a few decimals. */
const boardPoints = (raw: unknown, room: number) =>
  (Array.isArray(raw) ? raw : []).slice(0, Math.max(0, room - (room % 2))).map((v) => Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 10000) / 10000);
function boardAction(a: any) {
  if (a.op === "open") { board.open = !!a.on; broadcastAll(boardMsg()); }
  else if (a.op === "stroke") {
    const st = a.stroke ?? {};
    const id = String(st.id ?? "").slice(0, 40);
    if (!id || !/^#[0-9a-f]{6}$/i.test(String(st.color)) || board.strokes.some((x) => x.id === id)) return;
    const points = boardPoints(st.points, MAX_STROKE_NUMBERS);
    if (points.length < 2 || points.length % 2) return;
    const stroke: Stroke = { id, color: String(st.color).toLowerCase(), width: Math.min(80, Math.max(1, Number(st.width) || 6)), ...(st.erase ? { erase: true } : {}), points };
    board.strokes.push(stroke);
    if (board.strokes.length > MAX_STROKES) { board.strokes.splice(0, board.strokes.length - MAX_STROKES); broadcastAll(boardMsg()); }
    else broadcastAll({ type: "boardStroke", stroke });
  } else if (a.op === "append") {
    const stroke = board.strokes.findLast((x) => x.id === String(a.id));
    if (!stroke) return;
    const points = boardPoints(a.points, MAX_STROKE_NUMBERS - stroke.points.length);
    if (points.length < 2) return;
    stroke.points.push(...points);
    broadcastAll({ type: "boardAppend", id: stroke.id, points });
  } else if (a.op === "undo") { board.strokes.pop(); broadcastAll(boardMsg()); }
  else if (a.op === "clear") { board.strokes = []; broadcastAll(boardMsg()); }
  else throw new Error(`unknown board op "${a.op}"`);
  saveBoard();
}

// ------------------------------------------------------------------ players' channel: deaf while they play
// While a TournamentAssistant song is being played, the players in it are server-deafened in the players' voice
// channel by the Discord bot, and undeafened when it ends. This server only says who is playing: once a second, and
// at once when that changes, every connected bot is sent the list (an "order"). The list comes straight from the
// data source (no stream delay), and is empty whenever the source cannot vouch for a song. The bot does the rest,
// and treats silence from here as "nobody" (discord-bot/deafen.mjs), so nothing this server fails to do can leave
// someone deaf.
const botLines = new Set<WebSocket>();
/** Which Discord account plays as this player: the panel's word where it gave one, else the data source's. */
const discordOf = (p: { id: string; discordId: string | null }) => (p.id in show.discord!.players! ? show.discord!.players![p.id] : p.discordId ?? "");
/** Test mode knows nobody real: whoever was deaf when it came on stays so until it is off (a real song may be on). */
let heldOrder: ReturnType<typeof deafenOrder> | null = null;
function deafenOrder(): { type: "deafen"; run: string; ids: string[]; until: number; room: string; on: boolean; release: number } {
  const d = show.discord!, on = !!d.deafen && !!d.room;
  if (testMode && heldOrder) return { ...heldOrder, room: d.room ?? "", on, release: d.release ?? 0 };
  const now = on ? source.playing?.() ?? null : null;
  const roster = now ? source.roster?.() ?? [] : [];
  const ids = now ? [...new Set(now.players.map((id) => discordOf(roster.find((p) => p.id === id) ?? { id, discordId: null })).filter(Boolean))] : [];
  return { type: "deafen", run: now?.run ?? "", ids, until: now?.until ?? 0, room: d.room ?? "", on, release: show.discord!.release ?? 0 };
}
let lastOrder = "";
/** For the panel: the Discord ids being kept deaf right now, and the players in the song who have no account set. */
function lastPlaying() {
  const now = show.discord!.deafen && show.discord!.room ? source.playing?.() ?? null : null;
  if (!now) return null;
  const roster = source.roster?.() ?? [];
  return { players: now.players.map((id) => { const p = roster.find((x) => x.id === id); return { id, name: p?.name ?? id, discordId: p ? discordOf(p) : "" }; }) };
}
function sendOrders() {
  const o = deafenOrder();
  lastOrder = JSON.stringify([o.run, o.ids, o.room, o.on, o.release]);
  for (const ws of botLines) send(ws, o);
}
setInterval(() => {
  const o = deafenOrder(), key = JSON.stringify([o.run, o.ids, o.room, o.on, o.release]);
  if (key !== lastOrder) dirty = true;         // the panel shows who is being deafened
  lastOrder = key;
  for (const ws of botLines) send(ws, o);
}, 1000);
// sooner than the next second when a song starts or ends: checked four times a second, sent only on a change
setInterval(() => {
  if (!botLines.size) return;
  const o = deafenOrder();
  if (JSON.stringify([o.run, o.ids, o.room, o.on, o.release]) !== lastOrder) { sendOrders(); dirty = true; }
}, 250);
/** The players' channel as the bot last described it: who is in it, who is deaf, whether the bot may deafen. */
let discordRoom = { at: 0, channelId: "", members: [] as { id: string; name: string; handle: string; avatar: string; deaf: boolean }[], may: false, owed: [] as string[], error: "" };

// The caster bot as last heard from (nothing here is kept over a restart: the bot says it all again).
const discordBot = { tag: "", seenAt: 0, following: "", channels: [] as { id: string; name: string; guild: string; people: number }[], people: [] as ReturnType<typeof cleanCaster>[] };
/** The casters on stream are whoever the bot sees in the channel, less the hidden, while the panel says "from Discord". */
function applyDiscordCasters() {
  if (show.castersFrom !== "discord") return;
  const talking = new Set(show.casters.filter((c) => c.speaking).map((c) => c.id));
  const hidden = new Set(show.discord!.hidden);
  show.casters = discordBot.people.filter((c) => !hidden.has(c.id)).map((c) => ({ ...c, speaking: talking.has(c.id) }));
}

async function runAction(a: any) {
  if (a?.action === "board") return boardAction(a);      // not show state: nothing else to save or send
  const fn = actions[a?.action];
  if (!fn) throw new Error(`unknown action "${a?.action}"`);
  // "staged": true on a scene / text action edits the staged copy (and turns staging on); anything else is on air
  target = a.staged && STAGEABLE.has(a.action) ? ensureStaged() : show;
  let answer: unknown;
  try { answer = await fn(a); } finally { target = show; }
  // talking flickers on and off, and the bot says hello every few seconds: not worth a file write each time
  if (a.action !== "speaking" && a.action !== "live" && a.action !== "discordBot") saveShow();
  dirty = true;
  return answer;
}

// ------------------------------------------------------------------ http
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml",
  json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", ttf: "font/ttf",
  otf: "font/otf", woff2: "font/woff2", gif: "image/gif",
};
async function file(dir: string, rel: string) {
  if (rel.includes("..")) return new Response("bad path", { status: 400 });
  try {
    const body = await Deno.readFile(at(`${dir}/${rel}`));
    return new Response(body, { headers: { "content-type": TYPES[rel.split(".").pop()!.toLowerCase()] ?? "application/octet-stream", "cache-control": "no-cache" } });
  } catch { return new Response("not found", { status: 404 }); }
}
// ------------------------------------------------------------------ signing in to the panel
// Two ways in. The overlay page itself needs neither.
//  - The shared code (HOST_CODE). Its cookie is a keyed hash of the code, so nothing is kept in memory: a restart
//    signs nobody out, and changing the code signs everybody out. Scripts and the caster bot send the code itself.
//  - A BSCompStats account, when the overlay follows the site with a key that names this overlay as its sign-in
//    address. The site sends an approved person back with a code (sources/bscompstats.ts); their cookie names them
//    and is signed here. Whether they may still be here is asked of the site's list on every request, so someone
//    taken off it is out within the minute.
async function sha256(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const SESSION = await sha256(`${secrets.sessionKey}|${secrets.hostCode}`);
const same = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length && i < b.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const hmacKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(secrets.sessionKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
const sign = async (text: string) => [...new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const cookieOf = (req: Request, name: string) => new RegExp(`(?:^|;\\s*)${name}=([\\w.-]+)`).exec(req.headers.get("cookie") ?? "")?.[1] ?? "";
const SESSION_S = 2592000;   // 30 days
const secure = (req: Request) => (req.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "");
const cookie = (req: Request) => `kit_sid=${SESSION}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_S}${secure(req)}`;
const personCookie = async (req: Request, id: string) => {
  const body = `${id}.${Date.now() + SESSION_S * 1000}`;
  return `kit_user=${body}.${await sign(body)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_S}${secure(req)}`;
};
const dropCookie = (req: Request, name: string) => `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(req)}`;

type Who = { via: "code" } | { via: "site"; id: string; name: string };
/** Who is asking, or null: the shared code (cookie or header), or a person the site still lets in. */
async function who(req: Request): Promise<Who | null> {
  const sid = cookieOf(req, "kit_sid");
  if ((sid && same(sid, SESSION)) || same(req.headers.get("authorization") ?? "", `Bearer ${secrets.hostCode}`)) return { via: "code" };
  const [id, until, mac] = cookieOf(req, "kit_user").split(".");
  if (!site || !id || !until || !mac || !same(mac, await sign(`${id}.${until}`)) || !(Number(until) > Date.now())) return null;
  const person = site.person(id);
  return person ? { via: "site", id, name: person.name ?? "Someone" } : null;
}
// Wrong codes are counted per address: 8 in ten minutes and that address waits out the rest of the ten minutes.
// TRUST_PROXY says how many proxies stand in front (1: the usual one). Each proxy adds the address it saw to the
// END of X-Forwarded-For, so the visitor is that many from the end; whatever a visitor wrote in the header
// themselves sits further left and is never read. Without TRUST_PROXY the header is ignored.
const PROXIES = Math.max(0, Math.floor(Number(Deno.env.get("TRUST_PROXY") ?? 0)) || 0);
const TRUST_PROXY = PROXIES > 0;
const failures = new Map<string, { n: number; since: number }>();
const WINDOW_MS = 600_000, MAX_FAILURES = 8;
const addressOf = (req: Request, info: Deno.ServeHandlerInfo) => {
  const hops = TRUST_PROXY ? (req.headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim()).filter(Boolean) : [];
  return hops[hops.length - PROXIES] ?? hops[0] ?? (info.remoteAddr as Deno.NetAddr).hostname;
};
function blocked(addr: string) {
  const f = failures.get(addr);
  if (f && Date.now() - f.since > WINDOW_MS) failures.delete(addr);
  return (failures.get(addr)?.n ?? 0) >= MAX_FAILURES;
}
/** For what needs a sign-in: null when signed in, else the refusal. A wrong code in the header counts like a wrong code typed in. */
async function refuse(req: Request, info: Deno.ServeHandlerInfo): Promise<Response | null> {
  if (await who(req)) return null;
  const addr = addressOf(req, info);
  if (blocked(addr)) return Response.json({ ok: false, error: "Too many wrong codes. Try again in ten minutes." }, { status: 429 });
  if (req.headers.has("authorization")) failed(addr);
  return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
}
function failed(addr: string) {
  const f = failures.get(addr) ?? { n: 0, since: Date.now() };
  f.n++;
  failures.set(addr, f);
  if (failures.size > 5000) {
    for (const [k, v] of failures) if (Date.now() - v.since > WINDOW_MS) failures.delete(k);
    // still full (a flood of addresses): the oldest go, so this list has a ceiling whatever is thrown at it
    for (const k of failures.keys()) { if (failures.size <= 4000) break; failures.delete(k); }
  }
}
// A page on another site must not drive the panel with a signed-in visitor's cookie (a sibling address under the
// same domain is "same site" to the browser, so SameSite does not stop it). Browsers name the page a request comes
// from in Origin; scripts and the caster bot send none.
const PUBLIC_HOST = (() => { try { return new URL(Deno.env.get("PUBLIC_URL") ?? "").host; } catch { return ""; } })();
function foreign(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  let host = "";
  try { host = new URL(origin).host; } catch { return true; }
  const returnTo = site?.signIn()?.returnTo;
  const mine = [req.headers.get("host"), TRUST_PROXY ? req.headers.get("x-forwarded-host") : null, PUBLIC_HOST, returnTo ? new URL(returnTo).host : ""];
  return !mine.includes(host);
}
const elsewhere = () => Response.json({ ok: false, error: "This request came from another site." }, { status: 403 });
/** This overlay's own address as the visitor's browser has it ("https://overlay.example"). */
const originOf = (req: Request) => {
  const proto = (TRUST_PROXY && req.headers.get("x-forwarded-proto")) || new URL(req.url).protocol.replace(":", "");
  return `${proto}://${(TRUST_PROXY && req.headers.get("x-forwarded-host")) || req.headers.get("host") || new URL(req.url).host}`;
};
/** "Sign in with BSCompStats" is offered when the key names the address this visitor is on as its sign-in address. */
const siteSignIn = (req: Request) => { const s = site?.signIn(); return s && s.returnTo === originOf(req) ? s : null; };
const perAddress = new Map<string, number>();    // keyless overlay pages open, by address
const MAX_PER_ADDRESS = 40;

Deno.serve({ port: PORT, hostname: HOST }, async (req, info) => {
  const url = new URL(req.url), p = url.pathname;
  const upgrade = req.headers.get("upgrade") === "websocket";

  if (p === "/healthz") return new Response("ok");
  if (p === "/ws/overlay" && upgrade) {
    // Watching needs no key: OBS, or anyone with the address. It only ever receives. What a page SENDS is believed
    // by degree (see PlaylistControl.viewer): any page may say its replay has loaded, or give a length where none
    // is known; a known length is corrected and a replay's end believed only from a page that gave the key.
    // The ceilings are for pages nobody vouches for: OBS (the key) and a signed-in panel's previews always get in,
    // so a crowd of strangers cannot take the stream's own place.
    const keyed = same(url.searchParams.get("key") ?? "", secrets.overlayKey);
    const known = keyed || !!(await who(req));
    const addr = addressOf(req, info);
    if (!known && (overlays.size >= MAX_OVERLAYS || (perAddress.get(addr) ?? 0) >= MAX_PER_ADDRESS)) return new Response("too many viewers", { status: 503 });
    const { socket, response } = Deno.upgradeWebSocket(req);
    // what is staged is not on stream yet: only the panel's own preview (signed in) or a keyed page is shown it
    const isStaged = known && url.searchParams.has("staged");
    if (keyed) trusted.add(socket);
    const hears = known && !isStaged && url.searchParams.has("voices");
    let counted = false;
    const pageNo = ++pageSeq;
    let logWindow = 0, logCount = 0;
    socket.onopen = () => {
      overlays.add(socket);
      say(`page ${pageNo} opened (${keyed ? "keyed: OBS" : known ? (isStaged ? "panel preview, staged" : "signed in") : "public"}; ${overlays.size} open)`);
      if (!known) { counted = true; perAddress.set(addr, (perAddress.get(addr) ?? 0) + 1); }
      if (isStaged) stagedViews.add(socket);
      if (hears) voiceTo.add(socket);
      send(socket, stateMsg(isStaged));
      send(socket, boardMsg());
    };
    socket.onclose = () => {
      overlays.delete(socket); stagedViews.delete(socket); voiceTo.delete(socket);
      say(`page ${pageNo} closed (${overlays.size} open)`);
      if (counted) { counted = false; const n = (perAddress.get(addr) ?? 1) - 1; n > 0 ? perAddress.set(addr, n) : perAddress.delete(addr); }
    };
    socket.onmessage = (e) => {
      if (typeof e.data !== "string" || e.data.length > 2000) return;
      try {
        const m = JSON.parse(e.data);
        // what the page saw of its replay viewers (any page: OBS's is often opened without the key; at most 30
        // lines in 10 s from each)
        if (m?.type === "log" && typeof m.text === "string") {
          const t = Date.now();
          if (t - logWindow > 10_000) { logWindow = t; logCount = 0; }
          if (++logCount <= 30) say(`page ${pageNo}: ${m.text.replace(/[\r\n]+/g, " ").slice(0, 300)}`);
          else if (logCount === 31) say(`page ${pageNo}: (more lines dropped)`);
          return;
        }
        if (m?.type === "liveAligned") return onAligned(m, pageNo);
        if (m?.type !== "viewer" || typeof m.id !== "string") return;
        playlist.viewer(m.id, { ready: m.ready === true, duration: m.duration, ended: m.ended === true }, trusted.has(socket));
      } catch { /* ignore */ }
    };
    return response;
  }
  // the live pictures of players using the One Fifteen mod, for the page's replay viewers (web/engine/play.js)
  if (p === "/ws/play" && upgrade) {
    const known = same(url.searchParams.get("key") ?? "", secrets.overlayKey) || !!(await who(req));
    if (!known && playPages >= MAX_PLAY_PAGES) return new Response("too many viewers", { status: 503 });
    const { socket, response } = Deno.upgradeWebSocket(req);
    let leave: (() => void) | null = null, feed: PlayFeed | null = null, said: Record<string, unknown> | null = null;
    // (the feed is another one when another match is followed)
    const join = () => {
      const now = source.feed?.() ?? null;
      if (!said || now === feed) return;
      leave?.();
      leave = now?.addPage(socket, feed ? {} : said) ?? null;
      feed = now;
    };
    const look = setInterval(join, 500);
    socket.onopen = () => { playPages++; };
    socket.onmessage = (e) => {
      if (said || typeof e.data !== "string" || e.data.length > 5000) return;
      try { said = JSON.parse(e.data) ?? {}; join(); } catch { socket.close(); }
    };
    socket.onclose = () => { playPages--; clearInterval(look); leave?.(); };
    return response;
  }
  if (p === "/ws/bot" && upgrade) {
    // the Discord bot's line. Its first message is the panel login code; then this server sends it orders (who is
    // playing a song, see deafenOrder), and it sends how the players' channel stands (text) and the casters' voices
    // (binary, one message per Opus packet: [length of the id][the speaker's Discord id][the packet]).
    const addr = addressOf(req, info);
    if (blocked(addr)) return new Response("try again later", { status: 429 });
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.binaryType = "arraybuffer";
    let ok = false;
    const giveUp = setTimeout(() => { if (!ok) socket.close(); }, 5000);
    socket.onmessage = (e) => {
      if (ok && e.data instanceof ArrayBuffer) return relayVoice(e.data);
      if (typeof e.data !== "string" || e.data.length > 100_000) return;
      if (!ok) {
        if (same(e.data, secrets.hostCode)) { ok = true; botLines.add(socket); send(socket, { ok: true }); send(socket, deafenOrder()); }
        else { failed(addr); socket.close(); }
        return;
      }
      try {
        const m = JSON.parse(e.data);
        if (m?.type !== "room") return;
        discordRoom = {
          at: Date.now(), channelId: String(m.channelId ?? ""), may: !!m.may, error: String(m.error ?? "").slice(0, 300),
          owed: (Array.isArray(m.owed) ? m.owed : []).slice(0, 100).map(String),
          members: (Array.isArray(m.members) ? m.members : []).slice(0, 100).map((x: any) => ({ id: String(x.id), name: String(x.name ?? "").slice(0, 80), handle: String(x.handle ?? "").slice(0, 80), avatar: String(x.avatar ?? "").slice(0, 300), deaf: !!x.deaf })),
        };
        dirty = true;
      } catch { /* ignore */ }
    };
    socket.onclose = () => { clearTimeout(giveUp); botLines.delete(socket); dirty = true; };
    return response;
  }
  if (p === "/ws/panel" && upgrade) {
    if (foreign(req)) return elsewhere();
    const no = await refuse(req, info);
    if (no) return no;
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onopen = async () => { panels.add(socket); send(socket, await panelMsg()); send(socket, boardMsg()); };
    socket.onclose = () => panels.delete(socket);
    socket.onmessage = async (e) => {
      const a = JSON.parse(e.data);
      try { await runAction(a); send(socket, { type: "ack", reqId: a.reqId, ok: true }); }
      catch (err) { send(socket, { type: "ack", reqId: a.reqId, ok: false, error: (err as Error).message }); }
    };
    return response;
  }
  if (p === "/api/action" && req.method === "POST") {
    if (foreign(req)) return elsewhere();
    const no = await refuse(req, info);
    if (no) return no;
    try { const answer = await runAction(await req.json()); return Response.json({ ok: true, ...(answer && typeof answer === "object" ? answer : {}) }); }
    catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
  }
  if (p === "/api/state") {
    const no = await refuse(req, info);
    if (no) return no;
    return Response.json({ data: liveData, show: { ...show, staged: undefined }, staging: !!show.staging, staged: show.staged ?? null,
      stagedDiffers: stagedDiffers(), source: source.status(), sourcePanel: source.panel?.() ?? null, taRelay: TA_RELAY,
      // what the overlay page is drawing with right now (live numbers, score bar and next map included), and test mode
      view: withBar(withLive(liveData)), test: { mode: testMode, since: testSince, from: testFrom, error: testError } });
  }
  if (p === "/api/design") return Response.json({ version: designVersion, scenes: await designList(), fonts: await fontList() });
  // who is signed in here (the panel shows it), and what the login page can offer
  if (p === "/api/me") {
    const me = await who(req);
    return Response.json({ signedIn: !!me, name: me?.via === "site" ? me.name : "", via: me?.via ?? "", site: siteSignIn(req) ? new URL(site!.signIn()!.site).host : "" });
  }
  if (p === "/api/signout" && req.method === "POST") {
    if (foreign(req)) return elsewhere();
    const out = new Headers();
    out.append("set-cookie", dropCookie(req, "kit_sid")); out.append("set-cookie", dropCookie(req, "kit_user"));
    return new Response(JSON.stringify({ ok: true }), { headers: out });
  }
  // Sign in with a BSCompStats account: off to the site with something only this browser holds (`state`), and back
  // with a code. A code that comes back to a browser which did not start the sign-in is not used.
  if (p === "/auth/start") {
    const s = siteSignIn(req);
    if (!s) return new Response(null, { status: 303, headers: { location: "/?signin=unavailable" } });
    const state = rand(24);
    const to = `${s.site}/connect/authorize?${new URLSearchParams({ key: s.keyId, redirect_uri: `${s.returnTo}/auth/callback`, state })}`;
    return new Response(null, { status: 303, headers: { location: to, "set-cookie": `kit_state=${state}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${secure(req)}` } });
  }
  if (p === "/auth/callback") {
    const back = (why: string, extra: string[] = []) => {
      const h = new Headers({ location: why ? `/?signin=${why}` : "/" });
      h.append("set-cookie", `kit_state=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure(req)}`);
      for (const c of extra) h.append("set-cookie", c);
      return new Response(null, { status: 303, headers: h });
    };
    const state = cookieOf(req, "kit_state"), code = url.searchParams.get("code") ?? "";
    if (!site || !state || !same(state, url.searchParams.get("state") ?? "") || !code) return back("again");
    try {
      const person = await site.exchange(code);
      broadcastPanels({ type: "log", text: `${person.name ?? "Someone"} signed in with BSCompStats` });
      return back("", [await personCookie(req, person.id)]);
    } catch (e) {
      console.log(`sign-in with BSCompStats refused: ${(e as Error).message}`);
      return back("refused");
    }
  }
  if (p === "/api/login" && req.method === "POST") {
    if (foreign(req)) return elsewhere();
    const addr = addressOf(req, info);
    if (blocked(addr)) return Response.json({ ok: false, error: "Too many wrong codes. Try again in ten minutes." }, { status: 429 });
    const { code } = await req.json().catch(() => ({}));
    if (typeof code !== "string" || !same(code, secrets.hostCode)) { failed(addr); return Response.json({ ok: false }, { status: 401 }); }
    return Response.json({ ok: true }, { headers: { "set-cookie": cookie(req) } });
  }
  if (p.startsWith("/login/")) {
    const addr = addressOf(req, info);
    if (blocked(addr)) return new Response("Too many wrong codes. Try again in ten minutes.", { status: 429 });
    if (!same(decodeURIComponent(p.slice(7)), secrets.hostCode)) { failed(addr); return new Response(null, { status: 303, headers: { location: "/" } }); }
    return new Response(null, { status: 303, headers: { location: "/", "set-cookie": cookie(req) } });
  }

  if (p === "/" || p === "/panel") return file("web", (await who(req)) ? "panel.html" : "login.html");
  if (p === "/overlay") return file("web", "overlay.html");
  if (p.startsWith("/design/")) return file("design", decodeURIComponent(p.slice(8)));
  if (p.startsWith("/covers/")) return file("data/covers", decodeURIComponent(p.slice(8)));
  return file("web", decodeURIComponent(p.slice(1)));
});

async function fontList() {
  const out: string[] = [];
  for await (const f of Deno.readDir(at("design/fonts"))) if (/\.(ttf|otf|woff2?)$/i.test(f.name)) out.push(`/design/fonts/${f.name}`);
  return out;
}

// a code that came from the environment is the operator's own: it is not written to the log
const fromEnv = !!Deno.env.get("HOST_CODE");
console.log(`
  BSOverlayKit on http://${HOST}:${PORT}
  panel login code:  ${fromEnv ? "(the one set in HOST_CODE)" : `${secrets.hostCode}   (or open http://${HOST}:${PORT}/login/${secrets.hostCode})`}
  OBS Browser Source: http://${HOST}:${PORT}/overlay
`);

// Players using the One Fifteen mod: the site's own live feed of a match (BSCompStats packages/mod/protocol/PROTOCOL.md,
// "Viewers"). It brings which run is on, every player's numbers, and everything their game did, in batches this server
// keeps for the song and hands to the overlay pages as they are. The API key stays here.
//
// How the players stay in step: every number and picture says which SONG time it belongs to, all songs of a run begin at
// one moment, and `zeroAt` names the moment song time 0 is on screen: the buffer after the song began. Whatever is shown
// at a moment (each picture, each score) is looked up for the same song time. A dropped connection is filled in from
// where it broke off, and nobody sees it unless it took longer than the buffer.
import { type PlayBatch, readPlayBatch, readPlayHeader, unwrapForViewer } from "../play.ts";

export interface FeedPlayer { id: string; name: string; teamId: string; state: string; online: boolean }
export interface FeedRun { id: string; mapId: string; hash: string; difficulty: string; mode: string; attempt: number; phase: string; startAt: number | null; players: FeedPlayer[] }
export interface FeedNumbers { time: number; score: number; maxSoFar: number; combo: number; misses: number }

/** Shorter than this and the notes' cuts (sent up to a second late) would not be there in time. */
export const MIN_BUFFER_MS = 4000;
/** A player who runs late is shown this far behind their own play: the same as BEHIND_LATE_PLAYER_S in the viewer
 *  (chroviewer, src/modules/live/play-song.ts). Change the two together. */
export const BEHIND_LATE_PLAYER_MS = 3500;
/** Someone still loading when the others have begun is waited for this long. */
const LATE_START_MS = 20_000;
const QUIET_MS = 10_000;
/** Bytes on their way to a page before it is given more. */
const PAGE_WAITS = 256 * 1024;
const NOT_BEGUN = ["waiting", "downloading", "loading", "loaded", "entering", "ready"];
const RATES: Record<string, number> = { SS: 0.85, FS: 1.2, SF: 1.5 };

/** One player's song so far. */
interface Track {
  /** As they came, for the pages. Batch n is the nth. */
  messages: Uint8Array[];
  /** Site time (ms) of song time 0; null before the first batch. */
  startedAt: number | null;
  /** The same by the newest batch: later where the game stood still. */
  startedAtNow: number | null;
  rate: number;
  /** Song time there is data up to. */
  to: number;
  ended: boolean;
  numbers: FeedNumbers[];
  /** The same from the quick messages, about four a second: all there is of a player whose mod sends no picture. */
  quick: FeedNumbers[];
}

/** The last of `list` at or before `time`. */
function at(list: FeedNumbers[], time: number): FeedNumbers | null {
  let low = 0, high = list.length;
  while (low < high) { const mid = (low + high) >> 1; if (list[mid].time <= time) low = mid + 1; else high = mid; }
  return list[low - 1] ?? null;
}

export class PlayFeed {
  run: FeedRun | null = null;
  /** The site's clock less this server's, ms. */
  clock = 0;
  #tracks = new Map<string, Track>();
  #zero: number | null = null;
  /** Song time 0 would have been on screen by now, but for someone still on their way in. */
  #waited = false;
  #ws: WebSocket | null = null;
  #timer?: ReturnType<typeof setTimeout>;
  #stopped = false;
  #tries = 0;
  #openedAt = 0;
  #heardAt = 0;
  #pings: { trip: number; clock: number }[] = [];
  #pages = new Set<Page>();

  /** `onRun`: the run, or where someone is with it, changed. */
  constructor(private url: string, private key: string, private matchId: string, private onRun: () => void) {}

  start() { this.#connect(); }
  stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#ws?.close();
  }

  // ---------------------------------------------------------------- the line to the site
  #connect() {
    if (this.#stopped) return;
    let ws: WebSocket;
    // (Deno's WebSocket takes headers; the browser's types do not know it)
    try { ws = new WebSocket(this.url, { headers: { authorization: `Bearer ${this.key}` } } as unknown as string[]); }
    catch { return void this.#again(); }
    this.#ws = ws;
    ws.binaryType = "arraybuffer";
    const opened = Date.now();
    const beat = setInterval(() => {
      if (Date.now() - Math.max(opened, this.#heardAt) > QUIET_MS) return done();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", t: performance.now() }));
    }, 2000);
    let over = false;
    const done = () => {
      if (over) return;
      over = true;
      clearInterval(beat);
      try { ws.close(); } catch { /* already */ }
      if (this.#ws === ws) { this.#ws = null; this.#openedAt = 0; this.#again(); }
    };
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "ping", t: performance.now() }));
      ws.send(JSON.stringify({ type: "watch", matchId: this.matchId, have: this.have() }));
    };
    ws.onmessage = (e) => {
      if (over) return;
      this.#heardAt = Date.now();
      this.#openedAt ||= Date.now();
      this.#tries = 0;
      try { typeof e.data === "string" ? this.message(JSON.parse(e.data)) : this.batch(new Uint8Array(e.data)); }
      catch (err) { console.error(`live feed: ${(err as Error).message}`); }
    };
    // (4003: the key was taken back. As with a site that never answered, asked again less and less often)
    ws.onclose = (e) => { if (e.code === 4003) this.#heardAt = 0; done(); };
    ws.onerror = done;
  }
  /** 1, 2, 4, then 5 seconds; a site without this feed (it never answered) is asked less and less often. */
  #again() {
    const wait = Math.min(this.#heardAt ? 5000 : 60_000, 1000 * 2 ** this.#tries++);
    if (!this.#stopped) this.#timer = setTimeout(() => this.#connect(), wait * (0.8 + Math.random() * 0.4));
  }
  /** Something was heard from the site in the last few seconds. */
  get fresh() { return !!this.#openedAt && Date.now() - this.#heardAt < 5000; }

  /** What is here already, as `watch` tells it. */
  have() {
    const runId = this.run?.id;
    return runId ? [...this.#tracks].map(([playerId, t]) => ({ runId, playerId, next: t.messages.length })) : [];
  }

  // deno-lint-ignore no-explicit-any
  message(m: any) {
    if (m.type === "pong") {
      const trip = performance.now() - m.t;
      this.#pings = [...this.#pings, { trip, clock: m.time + trip / 2 - Date.now() }].slice(-10);
      this.clock = this.#pings.reduce((a, b) => (b.trip < a.trip ? b : a)).clock;
    } else if (m.type === "watching" && m.matchId === this.matchId) {
      const run = m.run as FeedRun | null;
      if (run?.id !== this.run?.id) {
        this.#tracks.clear();
        this.#zero = null;
        this.#waited = false;
        this.run = run;
        for (const p of this.#pages) p.begin();
      }
      this.run = run;
      this.onRun();
    } else if (m.type === "numbers" && m.runId === this.run?.id) {
      for (const p of m.players) {
        const { quick } = this.#track(p.playerId);
        if (p.songTime > (quick.at(-1)?.time ?? -Infinity)) quick.push({ time: p.songTime, score: p.score, maxSoFar: p.maxSoFar, combo: p.combo, misses: p.misses });
      }
    }
  }
  #track(playerId: string): Track {
    let t = this.#tracks.get(playerId);
    if (!t) this.#tracks.set(playerId, t = { messages: [], startedAt: null, startedAtNow: null, rate: 1, to: 0, ended: false, numbers: [], quick: [] });
    return t;
  }

  batch(message: Uint8Array) {
    const got = unwrapForViewer(message), head = got && readPlayHeader(got.batch);
    if (!got || !head || head.runId !== this.run?.id) return;
    const t = this.#track(got.playerId);
    if (head.seq !== t.messages.length) return;
    // (one that cannot be read in full counts as an empty one: what comes after it is still good)
    const batch: PlayBatch | null = readPlayBatch(got.batch);
    if (head.seq === 0) {
      t.rate = RATES[batch?.begin?.modifiers.find((x) => RATES[x]) ?? ""] ?? 1;
      t.startedAt = head.at - (head.to / t.rate) * 1000;
    }
    t.startedAtNow = head.at - (head.to / t.rate) * 1000;
    t.messages.push(message);
    t.to = head.to;
    t.ended = head.last;
    for (const { time, score, maxSoFar, combo, misses } of batch?.numbers ?? []) t.numbers.push({ time, score, maxSoFar, combo, misses });
    for (const p of this.#pages) p.pump();
  }

  // ---------------------------------------------------------------- what is on screen when
  /** Whether anything of this player's song has come in. */
  has(playerId: string) { return this.#tracks.has(playerId); }

  /**
   * Site time (ms) at which song time 0 of this run is on screen: `buffer` after the last player began. Null until it
   * is settled: once everyone has begun, or a second before it is due (someone's line may be down: theirs is filled
   * in later), but later for a player who is there and still loading. Settled once for a song: the picture never jumps.
   */
  zeroAt(buffer: number, now = Date.now()): number | null {
    const { run } = this;
    if (!run?.startAt || this.#zero !== null) return run ? this.#zero : null;
    const began = run.players.map((p) => this.#tracks.get(p.id)?.startedAt ?? null).filter((x): x is number => x !== null);
    const missing = run.players.filter((p) => (this.#tracks.get(p.id)?.startedAt ?? null) === null && !["left", "lost", "finished"].includes(p.state));
    buffer = Math.max(MIN_BUFFER_MS, buffer);
    let start = Math.max(run.startAt, ...began);
    if (missing.length) {
      const passed = now + this.clock - run.startAt;
      if (passed < buffer - 1000 || now - this.#openedAt < 1500) return null;
      if (missing.some((p) => p.online && NOT_BEGUN.includes(p.state))) {
        if (passed < LATE_START_MS) { this.#waited = true; return null; }
        start = Math.max(start, run.startAt + LATE_START_MS + 2000 - buffer);
      }
    }
    // the wait ended without them (they left, or their line went): the others are still seen from the start
    if (this.#waited) start = Math.max(start, now + this.clock + 1000 - buffer);
    return this.#zero = start + buffer;
  }

  /** The song time (seconds) of this player on screen, when the match's song time 0 is at `zeroAt` (site time). As the
   *  viewer has it (play-song.ts, playTime): one who runs late for good is shown a little behind their own play. */
  songTime(playerId: string, zeroAt: number, now = Date.now()): number {
    const own = this.#tracks.get(playerId)?.startedAtNow ?? null;
    return (now + this.clock - Math.max(zeroAt, own === null ? -Infinity : own + BEHIND_LATE_PLAYER_MS)) / 1000 * this.rate;
  }

  /** How long after the match's song time a player who runs late is on screen (ms), the latest of them. */
  late(zeroAt: number): number {
    return Math.max(0, ...[...this.#tracks.values()].map((t) => (t.startedAtNow === null ? 0 : t.startedAtNow + BEHIND_LATE_PLAYER_MS - zeroAt)));
  }

  /** How much further behind than the buffer this player is shown (ms), because someone began after them. */
  ahead(playerId: string, buffer: number): number {
    const began = this.#tracks.get(playerId)?.startedAt ?? null;
    return began === null || this.#zero === null ? 0 : Math.max(0, Math.round(this.#zero - buffer - began));
  }

  /** A player's numbers at a song time, and whether their song is over by then. */
  numbers(playerId: string, time: number): FeedNumbers & { finished: boolean } {
    const t = this.#tracks.get(playerId), state = this.run?.players.find((p) => p.id === playerId)?.state ?? "";
    const a = t ? at(t.numbers, time) : null, b = t ? at(t.quick, time) : null;
    const best = a && b ? (b.time > a.time ? b : a) : a ?? b ?? { time: 0, score: 0, maxSoFar: 0, combo: 0, misses: 0 };
    // a game that is gone sends no last batch: over where its data stops. So is an older mod's, which sends none at all
    const gone = ["finished", "left", "lost"].includes(state), to = Math.max(t?.to ?? 0, t?.quick.at(-1)?.time ?? 0);
    return { ...best, finished: t?.ended ? time >= t.to : gone && time >= to };
  }
  /** Song seconds a second: the same for a whole run. */
  get rate() { return [...this.#tracks.values()].find((t) => t.startedAt !== null)?.rate ?? 1; }

  // ---------------------------------------------------------------- the overlay pages
  /** An overlay page wants the players' batches. It says first what it has: `{ runId, have: { playerId: next } }`. */
  addPage(socket: WebSocket, said: { runId?: unknown; have?: unknown }) {
    const page = new Page(socket, () => this.run?.id ?? "", () => [...this.#tracks].map(([id, t]) => [id, t.messages]));
    this.#pages.add(page);
    page.begin(said);
    return () => this.#pages.delete(page);
  }
}

class Page {
  #next = new Map<string, number>();
  #waiting = false;
  constructor(private socket: WebSocket, private run: () => string, private tracks: () => [string, Uint8Array[]][]) {}
  /** `from` in what it is told: which batch of each player comes next (0 if it is not named). */
  begin(said: { runId?: unknown; have?: unknown } = {}) {
    this.#next.clear();
    if (said.runId === this.run() && said.have && typeof said.have === "object") {
      const held = new Map(this.tracks().map(([id, m]) => [id, m.length]));
      for (const [id, n] of Object.entries(said.have)) if (held.has(id) && Number.isInteger(n) && n >= 0) this.#next.set(id, Math.min(n, held.get(id)!));
    }
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "run", runId: this.run(), from: Object.fromEntries(this.#next) }));
    this.pump();
  }
  /** What the page lacks, no faster than it takes it: a slow page gets it later and holds up nobody. */
  pump() {
    if (this.#waiting) return;
    for (const [id, messages] of this.tracks()) {
      let n = this.#next.get(id) ?? 0;
      while (n < messages.length) {
        if (this.socket.readyState !== WebSocket.OPEN) return;
        if (this.socket.bufferedAmount > PAGE_WAITS) {
          this.#waiting = true;
          setTimeout(() => { this.#waiting = false; this.pump(); }, 100);
          return;
        }
        this.socket.send(messages[n] as Uint8Array<ArrayBuffer>);
        this.#next.set(id, ++n);
      }
    }
  }
}

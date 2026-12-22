// Copied from packages/mod/src/play.ts of BSCompStats (branch mod), which is where it is changed. The bytes are
// described in packages/mod/protocol/PROTOCOL.md there, and play-examples/ holds its example files.
import { z } from 'npm:zod@3.24.1';

/**
 * What a player did in a song, as it happens: the binary messages of
 * ../protocol/PROTOCOL.md ("The live picture"), read and written.
 *
 * Nothing here needs Node or the database, so a browser can use this file as
 * it is. Every number is little-endian.
 */

/** First byte of a binary message. */
export const PLAY_BATCH = 1;
export const PLAYER_BATCH = 2;
/** No batch is larger. */
export const MAX_BATCH_BYTES = 16 * 1024;
/** How many batches a game may send past the newest `next` it was told. */
export const BATCH_WINDOW = 32;

const HEAD = 28;
const TIME = 10_000; // units a second
const METRE = 4000; // units a metre
const TURN = 32_767;

export type Vec = [x: number, y: number, z: number];
export type Quat = [x: number, y: number, z: number, w: number];
export interface Place { position: Vec; rotation: Quat }

export interface Pose { time: number; head: Place; left: Place; right: Place }

export const NOTE_ENDS = ['good', 'bad', 'miss', 'bomb'] as const;
export interface PlayNote {
  /** When it was cut or missed. */
  time: number;
  /** The note's own time in the map, as the game has it. With the lane, layer and colour it says which note. */
  noteTime: number;
  end: (typeof NOTE_ENDS)[number];
  /** 0 left, 1 right, -1 a bomb. */
  colorType: number;
  lineIndex: number;
  lineLayer: number;
  cutDirection: number;
  scoringType: number;
  gameplayType: number;
  /** Null for a miss or a bomb. */
  cut: {
    saberType: number;
    speedOk: boolean;
    directionOk: boolean;
    saberTypeOk: boolean;
    tooSoon: boolean;
    saberSpeed: number;
    saberDirection: Vec;
    timeDeviation: number;
    directionDeviation: number;
    point: Vec;
    normal: Vec;
    distanceToCenter: number;
    angle: number;
    before: number;
    after: number;
  } | null;
}

export interface PlayNumbers {
  time: number;
  /** Before modifiers, as in `live` and `result`. */
  score: number;
  maxSoFar: number;
  combo: number;
  /** Misses and bad cuts, as in `live`. */
  misses: number;
  /** 0..1 */
  energy: number;
  /** 1, 2, 4 or 8. */
  multiplier: number;
  /** 0..1, towards the next multiplier. */
  progress: number;
  /** Energy ran out at some point. */
  failed: boolean;
}

export interface PlayWall {
  /** When the head went in. */
  time: number;
  wallTime: number;
  duration: number;
  lineIndex: number;
  lineLayer: number;
  width: number;
  height: number;
  /** At that moment. */
  energy: number;
}

export interface PlayHeight { time: number; height: number }
/** `at` is server time in milliseconds. */
export interface PlayPause { at: number; time: number; paused: boolean }

const color = z.string().regex(/^#[0-9a-f]{6}$/);
/** What the song was begun with. In batch 0, always. */
export const playBegin = z.object({
  mod: z.object({ version: z.string().max(32), platform: z.enum(['pc', 'quest']), gameVersion: z.string().max(32) }),
  hash: z.string().regex(/^[0-9a-f]{40}$/),
  difficulty: z.string().max(32),
  mode: z.string().max(64),
  modifiers: z.array(z.string().max(8)).max(20),
  /** Server time in milliseconds, as in `result`. */
  startedAt: z.number(),
  leftHanded: z.boolean(),
  /** The player's, in metres. */
  height: z.number(),
  jumpDistance: z.number(),
  environment: z.string().max(100),
  /** The player's own sabers; null where the map's or the environment's colours are used. */
  colors: z.object({ left: color, right: color }).nullable(),
});
export type PlayBegin = z.infer<typeof playBegin>;

/** The song is over. In the last batch, always. "full": it goes on, but the game kept no more of it. */
export const playEnd = z.object({ end: z.enum(['clear', 'fail', 'quit', 'stopped', 'full']) });
export type PlayEnd = z.infer<typeof playEnd>;

export interface PlayHeader {
  runId: string;
  seq: number;
  last: boolean;
  /** Server time in milliseconds when the batch was closed. */
  at: number;
  /** Song time it covers: `from` is the `to` of the batch before. */
  from: number;
  to: number;
  /** Frames a second the game drew. */
  fps: number;
}

export interface PlayBatch extends PlayHeader {
  begin: PlayBegin | null;
  poses: Pose[];
  notes: PlayNote[];
  numbers: PlayNumbers[];
  walls: PlayWall[];
  heights: PlayHeight[];
  pauses: PlayPause[];
  end: PlayEnd | null;
}

/** Section kinds. A reader skips one it does not know. */
const BEGIN = 1, POSES = 2, NOTES = 3, NUMBERS = 4, WALLS = 5, HEIGHTS = 6, PAUSES = 7, END = 8;
/** Bytes of one record. */
const SIZE: Record<number, number> = { [POSES]: 44, [NOTES]: 84, [NUMBERS]: 24, [WALLS]: 24, [HEIGHTS]: 8, [PAUSES]: 16 };

const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const ascii = (b: Uint8Array) => String.fromCharCode(...b);
const ID = /^[\x21-\x7e]{1,64}$/;

/** The header alone: all a server needs to keep and pass on a batch. Null when it is not one. */
export function readPlayHeader(bytes: Uint8Array): PlayHeader | null {
  if (bytes.length < HEAD || bytes.length > MAX_BATCH_BYTES || bytes[0] !== PLAY_BATCH) return null;
  const v = viewOf(bytes);
  const n = bytes[2]!;
  const runId = ascii(bytes.subarray(HEAD, HEAD + n));
  if (runId.length !== n || !ID.test(runId)) return null;
  const h = {
    runId, seq: v.getUint32(4, true), last: (bytes[1]! & 1) === 1, at: v.getFloat64(8, true),
    from: v.getInt32(16, true) / TIME, to: v.getInt32(20, true) / TIME, fps: v.getUint16(24, true),
  };
  return Number.isFinite(h.at) && h.to >= h.from ? h : null;
}

/** All of a batch. Null when any of it cannot be read. */
export function readPlayBatch(bytes: Uint8Array): PlayBatch | null {
  const header = readPlayHeader(bytes);
  if (!header) return null;
  const batch: PlayBatch = { ...header, begin: null, poses: [], notes: [], numbers: [], walls: [], heights: [], pauses: [], end: null };
  const v = viewOf(bytes);
  const i8 = (o: number) => v.getInt8(o), u8 = (o: number) => v.getUint8(o);
  const i16 = (o: number) => v.getInt16(o, true), u16 = (o: number) => v.getUint16(o, true), u32 = (o: number) => v.getUint32(o, true);
  const time = (o: number) => v.getInt32(o, true) / TIME;
  let whole = true;
  const f32 = (o: number) => {
    const n = v.getFloat32(o, true);
    if (!Number.isFinite(n)) whole = false;
    return n;
  };
  const vec = (o: number): Vec => [f32(o), f32(o + 4), f32(o + 8)];
  const place = (o: number): Place => ({
    position: [i16(o) / METRE, i16(o + 2) / METRE, i16(o + 4) / METRE],
    rotation: [i16(o + 6) / TURN, i16(o + 8) / TURN, i16(o + 10) / TURN, i16(o + 12) / TURN],
  });

  try {
    let at = HEAD + bytes[2]!;
    while (at < bytes.length) {
      if (at + 3 > bytes.length) return null;
      const kind = bytes[at]!;
      const start = at + 3;
      const end = start + u16(at + 1);
      if (end > bytes.length) return null;
      at = end;
      if (kind === BEGIN || kind === END) {
        const json: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(start, end)));
        if (kind === BEGIN) batch.begin = playBegin.parse(json);
        else batch.end = playEnd.parse(json);
        continue;
      }
      const size = SIZE[kind];
      if (!size) continue;
      if ((end - start) % size) return null;
      for (let o = start; o < end; o += size) {
        if (kind === POSES) batch.poses.push({ time: (v.getInt32(16, true) + u16(o)) / TIME, head: place(o + 2), left: place(o + 16), right: place(o + 30) });
        else if (kind === NOTES) {
          const what = NOTE_ENDS[u8(o + 8)];
          if (!what) return null;
          const ok = u8(o + 19);
          batch.notes.push({
            time: time(o), noteTime: f32(o + 4), end: what, colorType: i8(o + 9), lineIndex: i16(o + 10), lineLayer: i16(o + 12), cutDirection: i16(o + 14),
            scoringType: i8(o + 16), gameplayType: u8(o + 17),
            cut: what === 'miss' || what === 'bomb' ? null : {
              saberType: u8(o + 18), speedOk: (ok & 1) !== 0, directionOk: (ok & 2) !== 0, saberTypeOk: (ok & 4) !== 0, tooSoon: (ok & 8) !== 0,
              saberSpeed: f32(o + 20), saberDirection: vec(o + 24), timeDeviation: f32(o + 36), directionDeviation: f32(o + 40),
              point: vec(o + 44), normal: vec(o + 56), distanceToCenter: f32(o + 68), angle: f32(o + 72), before: f32(o + 76), after: f32(o + 80),
            },
          });
        } else if (kind === NUMBERS) {
          batch.numbers.push({
            time: time(o), score: u32(o + 4), maxSoFar: u32(o + 8), combo: u16(o + 12), misses: u16(o + 14), energy: u16(o + 16) / 65_535,
            multiplier: u8(o + 18), progress: u8(o + 19) / 255, failed: (u8(o + 20) & 1) === 1,
          });
        } else if (kind === WALLS) {
          batch.walls.push({
            time: time(o), wallTime: f32(o + 4), duration: f32(o + 8), lineIndex: i16(o + 12), lineLayer: i16(o + 14), width: i16(o + 16), height: i16(o + 18), energy: f32(o + 20),
          });
        } else if (kind === HEIGHTS) batch.heights.push({ time: time(o), height: f32(o + 4) });
        else {
          const when = v.getFloat64(o, true);
          if (!Number.isFinite(when)) return null;
          batch.pauses.push({ at: when, time: time(o + 8), paused: u8(o + 12) === 1 });
        }
      }
    }
  } catch {
    return null;
  }
  if (!whole || (header.seq === 0) !== (batch.begin !== null) || header.last !== (batch.end !== null)) return null;
  return batch;
}

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(n)));

/** The bytes of a batch. The real ones are written by the mods; this is for pretend games and tests. */
export function writePlayBatch(b: PlayBatch): Uint8Array {
  const bytes = new Uint8Array(MAX_BATCH_BYTES);
  const v = viewOf(bytes);
  const base = Math.round(b.from * TIME);
  const time = (o: number, t: number) => v.setInt32(o, Math.round(t * TIME), true);
  const i16 = (o: number, n: number) => v.setInt16(o, clamp(n, -32_768, 32_767), true);
  const u16 = (o: number, n: number) => v.setUint16(o, clamp(n, 0, 65_535), true);
  const f32 = (o: number, ...n: number[]) => n.forEach((x, i) => v.setFloat32(o + i * 4, x, true));
  const place = (o: number, p: Place) => {
    p.position.forEach((n, i) => i16(o + i * 2, n * METRE));
    p.rotation.forEach((n, i) => v.setInt16(o + 6 + i * 2, clamp(n * TURN, -TURN, TURN), true));
  };
  if (!ID.test(b.runId)) throw new Error('not a run id');
  bytes.set([PLAY_BATCH, b.last ? 1 : 0, b.runId.length, 0]);
  v.setUint32(4, b.seq, true);
  v.setFloat64(8, b.at, true);
  time(16, b.from);
  time(20, b.to);
  u16(24, b.fps);
  bytes.set(new TextEncoder().encode(b.runId), HEAD);
  let at = HEAD + b.runId.length;

  const section = (kind: number, length: number) => {
    if (at + 3 + length > MAX_BATCH_BYTES) throw new Error('more than one batch holds');
    bytes[at] = kind;
    v.setUint16(at + 1, length, true);
    at += 3 + length;
    return at - length;
  };
  const json = (kind: number, value: unknown) => {
    const text = new TextEncoder().encode(JSON.stringify(value));
    bytes.set(text, section(kind, text.length));
  };
  const records = <T>(kind: number, list: T[], write: (o: number, item: T) => void) => {
    if (!list.length) return;
    const start = section(kind, list.length * SIZE[kind]!);
    list.forEach((item, i) => write(start + i * SIZE[kind]!, item));
  };

  if (b.begin) json(BEGIN, b.begin);
  records(POSES, b.poses, (o, p) => {
    u16(o, p.time * TIME - base);
    place(o + 2, p.head);
    place(o + 16, p.left);
    place(o + 30, p.right);
  });
  records(NOTES, b.notes, (o, n) => {
    time(o, n.time);
    f32(o + 4, n.noteTime);
    v.setUint8(o + 8, NOTE_ENDS.indexOf(n.end));
    v.setInt8(o + 9, n.colorType);
    i16(o + 10, n.lineIndex);
    i16(o + 12, n.lineLayer);
    i16(o + 14, n.cutDirection);
    v.setInt8(o + 16, n.scoringType);
    v.setUint8(o + 17, n.gameplayType);
    const c = n.cut;
    if (!c) return;
    v.setUint8(o + 18, c.saberType);
    v.setUint8(o + 19, (c.speedOk ? 1 : 0) | (c.directionOk ? 2 : 0) | (c.saberTypeOk ? 4 : 0) | (c.tooSoon ? 8 : 0));
    f32(o + 20, c.saberSpeed, ...c.saberDirection, c.timeDeviation, c.directionDeviation, ...c.point, ...c.normal, c.distanceToCenter, c.angle, c.before, c.after);
  });
  records(NUMBERS, b.numbers, (o, n) => {
    time(o, n.time);
    v.setUint32(o + 4, n.score, true);
    v.setUint32(o + 8, n.maxSoFar, true);
    u16(o + 12, n.combo);
    u16(o + 14, n.misses);
    u16(o + 16, n.energy * 65_535);
    v.setUint8(o + 18, n.multiplier);
    v.setUint8(o + 19, clamp(n.progress * 255, 0, 255));
    v.setUint8(o + 20, n.failed ? 1 : 0);
  });
  records(WALLS, b.walls, (o, w) => {
    time(o, w.time);
    f32(o + 4, w.wallTime, w.duration);
    i16(o + 12, w.lineIndex);
    i16(o + 14, w.lineLayer);
    i16(o + 16, w.width);
    i16(o + 18, w.height);
    f32(o + 20, w.energy);
  });
  records(HEIGHTS, b.heights, (o, h) => {
    time(o, h.time);
    f32(o + 4, h.height);
  });
  records(PAUSES, b.pauses, (o, p) => {
    v.setFloat64(o, p.at, true);
    time(o + 8, p.time);
    v.setUint8(o + 12, p.paused ? 1 : 0);
  });
  if (b.end) json(END, b.end);
  return bytes.slice(0, at);
}

/** A batch as a viewer gets it: whose it is, then the batch exactly as the game sent it. */
export function wrapForViewer(playerId: string, batch: Uint8Array): Uint8Array {
  if (!ID.test(playerId)) throw new Error('not a player id');
  const out = new Uint8Array(2 + playerId.length + batch.length);
  out.set([PLAYER_BATCH, playerId.length]);
  out.set(new TextEncoder().encode(playerId), 2);
  out.set(batch, 2 + playerId.length);
  return out;
}

export function unwrapForViewer(bytes: Uint8Array): { playerId: string; batch: Uint8Array } | null {
  if (bytes.length < 2 || bytes[0] !== PLAYER_BATCH) return null;
  const n = bytes[1]!;
  const playerId = ascii(bytes.subarray(2, 2 + n));
  if (playerId.length !== n || !ID.test(playerId)) return null;
  return { playerId, batch: bytes.subarray(2 + n) };
}

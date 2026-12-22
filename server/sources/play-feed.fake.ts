// A stand-in for the site's live feed of the One Fifteen mod (/mod/watch), for the tests and tools/fake-mod-match.ts.
// What a player's game sent is put in by hand; it answers `watch` and `ping` as the protocol says and can go away.
import { type PlayBatch, readPlayBatch, wrapForViewer, writePlayBatch } from "../play.ts";
import type { FeedPlayer, FeedRun } from "./play-feed.ts";

export const example = (name: string) => Deno.readFileSync(new URL(`play-examples/${name}`, import.meta.url));
export const FIRST = readPlayBatch(example("play.first.bin"))!;

export class FakeModFeed {
  run: FeedRun | null = null;
  batches = new Map<string, Uint8Array[]>();
  /** The site's clock less this PC's, ms. */
  clock = 0;
  /** Down: nobody gets in. */
  down = false;
  auth: (string | null)[] = [];
  /** Every `watch` that came in. */
  watched: { matchId: string; have: { runId: string; playerId: string; next: number }[] }[] = [];
  sockets = new Set<WebSocket>();
  #server: Deno.HttpServer<Deno.NetAddr>;
  url: string;

  constructor(private matchId: string, port = 0) {
    this.#server = Deno.serve({ port, onListen() {} }, (req) => {
      if (this.down) return new Response("down", { status: 502 });
      this.auth.push(req.headers.get("authorization"));
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === "ping") socket.send(JSON.stringify({ type: "pong", t: m.t, time: Date.now() + this.clock }));
        if (m.type !== "watch" || m.matchId !== this.matchId) return;
        this.watched.push(m);
        this.#watching(socket);
        for (const [id, all] of this.batches) {
          const from = m.have.find((h: { runId: string; playerId: string }) => h.runId === this.run?.id && h.playerId === id)?.next ?? 0;
          for (const b of all.slice(from)) socket.send(wrapForViewer(id, b) as Uint8Array<ArrayBuffer>);
        }
        this.sockets.add(socket);
      };
      socket.onclose = () => this.sockets.delete(socket);
      return response;
    });
    this.url = `ws://127.0.0.1:${this.#server.addr.port}/mod/watch`;
  }
  #watching(s: WebSocket) { s.send(JSON.stringify({ type: "watching", matchId: this.matchId, run: this.run })); }
  #all(send: (s: WebSocket) => void) { for (const s of this.sockets) if (s.readyState === WebSocket.OPEN) send(s); }
  /** The run is this now (a new one has no batches). */
  set(run: FeedRun) {
    if (run.id !== this.run?.id) this.batches.clear();
    this.run = run;
    this.#all((s) => this.#watching(s));
  }
  state(id: string, change: Partial<FeedPlayer>) {
    this.set({ ...this.run!, players: this.run!.players.map((p) => (p.id === id ? { ...p, ...change } : p)) });
  }
  push(id: string, batch: Uint8Array) {
    this.batches.set(id, [...(this.batches.get(id) ?? []), batch]);
    this.#all((s) => s.send(wrapForViewer(id, batch) as Uint8Array<ArrayBuffer>));
  }
  numbers(players: Record<string, unknown>[]) { this.#all((s) => s.send(JSON.stringify({ type: "numbers", matchId: this.matchId, runId: this.run?.id, players }))); }
  /** The line breaks. */
  drop() { for (const s of this.sockets) s.close(); this.sockets.clear(); }
  async stop() { this.drop(); await this.#server.shutdown(); }
}

export const run = (change: Partial<FeedRun> = {}, players: Partial<FeedPlayer>[] = [{ id: "A1" }, { id: "B1" }]): FeedRun => ({
  id: "run1", mapId: "p1", hash: FIRST.begin!.hash, difficulty: "ExpertPlus", mode: "Standard", attempt: 1, phase: "playing", startAt: null, ...change,
  players: players.map((p) => ({ id: "", name: p.id ?? "", teamId: "ta", state: "playing", online: true, ...p })),
});
/** Batch `seq` of a song that began at `startedAt`: a quarter second, the score 100 a second of song. */
export function batch(startedAt: number, seq: number, change: Partial<PlayBatch> = {}): Uint8Array {
  const from = seq / 4, to = from + 0.25;
  return writePlayBatch({
    ...FIRST, runId: "run1", seq, at: startedAt + to * 1000, from, to, last: false, begin: seq ? null : FIRST.begin, end: null, poses: [], notes: [], walls: [], heights: [], pauses: [],
    numbers: [{ ...FIRST.numbers[0], time: to, score: to * 100, maxSoFar: to * 200, combo: seq, misses: 1 }], ...change,
  } as PlayBatch);
}

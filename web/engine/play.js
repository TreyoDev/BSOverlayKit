// Live pictures of players using the One Fifteen mod. This page takes every player's batches from the overlay's server
// (/ws/play, server/sources/play-feed.ts) and hands each replay viewer those of its player (msu:batches, chroviewer's
// broadcast-bridge.ts), with the moment song time 0 is on screen (msu:playAt): the same for all, so all are in step.
// The batches of the song are kept here, so a viewer that is swapped or reloaded has the whole song again at once.
export function makePlay({ key, tell }) {
  let ws = null, wanted = false, runId = "";
  let batches = {};                                    // player id -> its batches, in order
  let viewers = [];
  let zero = null;                                     // { runId, at (site time), clock (the site's less this PC's) }
  const offsets = [];                                  // the overlay server's clock less this PC's, as each message had it

  function connect() {
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/play${key ? `?key=${encodeURIComponent(key)}` : ""}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws.send(JSON.stringify({ runId, have: Object.fromEntries(Object.entries(batches).map(([id, b]) => [id, b.length])) }));
    ws.onclose = () => { ws = null; setTimeout(() => wanted && !ws && connect(), 1000 + Math.random() * 1000); };
    ws.onmessage = (e) => {
      if (typeof e.data === "string") {                // which run follows, and from which batch of each player
        const m = JSON.parse(e.data);
        if (m.runId !== runId) { batches = {}; for (const f of viewers) f.given = 0; }
        runId = m.runId;
        for (const id of Object.keys(batches)) batches[id].length = Math.min(batches[id].length, m.from?.[id] ?? 0);
        return;
      }
      const b = new Uint8Array(e.data), id = new TextDecoder().decode(b.subarray(2, 2 + b[1]));
      (batches[id] ??= []).push(b.slice(2 + b[1]));
      for (const f of viewers) if (f.want?.play === id) give(f);
    };
  }
  function give(f) {
    const all = batches[f.want.play] ?? [];
    if (!f.alive) return;
    if (all.length > f.given) { tell(f, { type: "msu:batches", batches: all.slice(f.given) }); f.given = all.length; }
    place(f);
  }
  function place(f) {
    if (!zero || f.live?.streamId !== zero.runId || f.live.zeroAt === zero.at) return;
    tell(f, { type: "msu:playAt", runId: zero.runId, zeroAt: zero.at, clock: zero.clock });
  }

  return {
    /** Every state message: `now`, the server's clock. A message that took long says too little, so the largest counts. */
    clock(now) { offsets.push(now - Date.now()); if (offsets.length > 50) offsets.shift(); },
    /** The site's clock less this PC's. */
    offset: (play) => play.clock + Math.max(...offsets),
    /** The viewers that show such players now. */
    update(list) {
      viewers = list;
      wanted = list.length > 0;
      if (wanted && !ws) connect();
      if (!wanted) ws?.close();
      for (const f of viewers) give(f);
    },
    /** A viewer (re)loads: it has nothing. */
    fresh(f) { f.given = 0; if (viewers.includes(f)) give(f); },
    /** Song time 0 of a run is on screen at `at` (site time). Its clock is settled with it: a later, slightly different
     *  reading of the clock would only make the pictures jump. */
    zero(run, at, clock) {
      if (zero?.runId !== run || zero.at !== at) zero = { runId: run, at, clock };
      for (const f of viewers) place(f);
    },
  };
}

/** Where song time 0 of a run is (site time), or null while that is not known. `play`: the server's word. `mixed`: some
 *  players are on TA; then all go by the start the page put the live viewers on (`common`), if the run was one of them
 *  (`synced`), or if the others were lined up without it (`reported`) and still play (`playing`): it joins them. */
export function runZero(play, { mixed, synced, reported, playing, common }) {
  if (!mixed) return play.zeroAt;
  const lined = reported.split("|");
  return synced.includes(play.runId) || playing.some((id) => lined.includes(id)) ? common + play.delay : null;
}

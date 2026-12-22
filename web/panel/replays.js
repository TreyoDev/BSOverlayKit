// The replays of the breaks: what is on, the queue (what plays next, drawn ahead by the server), and the library
// (every replay there is, and which of them may be drawn).
import { $, $$, P, ask, busy, esc, fmt, now, on, send, tell } from "./core.js";

const find = (id) => P.S.playlist.items.find((x) => x.id === id);
const name = (it) => esc(it.info?.song || it.ref);
const who = (it) => it.player || it.info?.player || "";
const about = (it) => it.error ? `<span class="err">${esc(it.error)}</span>` : !it.info ? "looking it up…" :
  [who(it) && esc(who(it)), esc(it.info.difficulty), it.info.stars ? `★ ${it.info.stars.toFixed(2)}` : "", it.info.acc ? `${(it.info.acc * 100).toFixed(2)}%` : "", it.info.duration ? fmt(it.info.duration) : ""].filter(Boolean).join(" · ");
const cover = (it) => `<img src="${esc(it.info?.cover ?? "")}" alt="" loading="lazy">`;

let search = "", drawn = "", dragging = null;
function render() {
  const pl = P.S?.playlist;
  if (!pl) return;
  const c = find(pl.current?.id), sc = pl.scope ?? { kind: "none", names: [], out: [] };
  $("#plNow").innerHTML = c ? `${cover(c)}<div class="t"><b>${name(c)}</b><small>${about(c)}</small><div class="pl-bar"><i id="plBar"></i></div><small id="plWhat"></small></div>`
    : `<p class="empty">${pl.items.length ? "Starts by itself when a break scene is on stream." : "No replays yet. Add one below."}</p>`;
  $("#plRepeat").classList.toggle("on", pl.mode === "repeat");
  $("#plMode").textContent = sc.kind === "lineup" ? `Getting Ready is on: showing ${sc.names.join(", ")}. The queue waits for the next break.`
    : sc.kind === "teams" ? `Getting Ready is on: showing ${sc.names.join(" and ")}. The queue waits for the next break.`
    : pl.mode === "repeat" ? "Repeat is on: this one plays again until you switch it off." : "";
  if (!busy($("#plFollow"))) $("#plFollow").checked = pl.followTeams !== false;
  if (!dragging) {
    $("#plQueue").innerHTML = (pl.queue ?? []).map((e, i) => { const it = find(e.id); return it ? `<li draggable="true" data-id="${it.id}" data-i="${i}">
      <span class="grip" title="Drag to move">⠿</span>${cover(it)}<div class="t"><b>${name(it)}</b><small>${about(it)}</small></div>${e.by === "panel" ? `<span class="chip pick" title="You put it here">Picked</span>` : ""}
      <button data-q="up" data-id="${it.id}" data-i="${i}" title="Earlier" aria-label="Move earlier" ${i ? "" : "disabled"}>↑</button><button data-q="skip" data-id="${it.id}" title="Not this round" aria-label="Skip">✕</button></li>` : ""; }).join("")
      || `<li class="empty">Nothing to draw from: every replay is switched off, or there are none.</li>`;
  }
  library(pl, sc);
  tick();
}

function library(pl, sc) {
  const off = new Set(pl.off ?? []), played = new Set(pl.played ?? []), out = new Set((sc.out ?? []).map((n) => n.toLowerCase())), follow = pl.followTeams !== false;
  const queued = new Map((pl.queue ?? []).map((e, i) => [e.id, i + 1]));
  const key = JSON.stringify([pl.items, pl.off, pl.played, pl.queue, sc.out, follow, pl.current?.id, search]);
  if (key === drawn) return;
  drawn = key;
  const groups = new Map([["", []]]);
  for (const it of pl.items) { const g = it.team ?? ""; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); }
  const hit = (it) => !search || `${it.info?.song ?? it.ref} ${who(it)} ${it.team ?? "guests"} ${it.info?.mapper ?? ""}`.toLowerCase().includes(search);
  const inMix = (it) => !off.has(it.ref) && (!it.team || (follow && !out.has(it.team.toLowerCase())));
  const mix = pl.items.filter(inMix);
  $("#plCount").textContent = mix.length ? `${mix.filter((x) => played.has(x.id)).length} of ${mix.length} have played this round` : "";
  $("#plReset").disabled = !played.size;
  $("#plClear").hidden = !groups.get("").length;
  $("#plLibrary").innerHTML = [...groups].map(([team, items]) => {
    const seen = items.filter(hit), gone = out.has(team.toLowerCase());
    if (!seen.length) return team || search ? "" : `<section><h4>Guests</h4><p class="empty">Nobody added yet.</p></section>`;
    const allOn = items.every((x) => !off.has(x.ref));
    return `<section class="${gone || (team && !follow) ? "left-out" : ""}"><h4><label class="switch"><input type="checkbox" data-use="${esc(items.map((x) => x.id).join(" "))}" ${allOn ? "checked" : ""}> ${esc(team || "Guests")}</label>${gone ? `<span class="chip">Knocked out</span>` : ""}</h4>`
      + seen.sort((a, b) => who(a).localeCompare(who(b))).map((it) => `<div class="lib ${off.has(it.ref) ? "off" : ""} ${it.id === pl.current?.id ? "on" : ""}">
        <input type="checkbox" data-use="${it.id}" ${off.has(it.ref) ? "" : "checked"} title="May be drawn for the breaks" aria-label="Use ${name(it)}">${cover(it)}
        <div class="t"><b>${name(it)}</b><small>${about(it)}</small></div>
        ${it.id === pl.current?.id ? `<span class="chip pick">On now</span>` : queued.has(it.id) ? `<span class="chip">#${queued.get(it.id)} in queue</span>` : played.has(it.id) ? `<span class="chip">Played</span>` : ""}
        <button data-q="next" data-id="${it.id}" title="Put it at the front of the queue">Play next</button><button data-pl="play" data-id="${it.id}" title="Cut to it now" aria-label="Play now">▶</button>
        ${it.team ? "" : `<button data-pl="remove" data-id="${it.id}" title="Remove from the list" aria-label="Remove">✕</button>`}</div>`).join("") + "</section>";
  }).join("") || `<p class="empty">Nothing matches "${esc(search)}".</p>`;
}

// the song clock, between server updates
function tick() {
  const c = P.S?.playlist?.current;
  if (!c || !$("#plWhat")) return;
  const pos = c.pausedAt ?? (c.startAt == null ? null : (now() - c.startAt) / 1000);
  $("#plWhat").textContent = pos === null || pos < 0 ? "Loading" : `${fmt(pos)} / ${c.duration ? fmt(c.duration) : "?"}${c.pausedAt !== null ? " · paused until a break scene is on" : ""}`;
  $("#plBar").style.width = `${c.duration && pos > 0 ? Math.min(100, (pos / c.duration) * 100) : 0}%`;
}
setInterval(tick, 500);
on("state", render);

document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  const { pl, q, id } = t.dataset;
  if (pl) send("playlist", { op: pl, id });
  if (q === "next") send("playlist", { op: "queue", id });
  if (q === "up") send("playlist", { op: "queue", id, at: Number(t.dataset.i) - 1 });
  if (q === "skip") send("playlist", { op: "skip", id });
  if (t.id === "plRepeat") send("playlist", { op: "mode", mode: P.S.playlist.mode === "repeat" ? "shuffle" : "repeat" });
  if (t.id === "plRedraw") send("playlist", { op: "redraw" });
  if (t.id === "plReset") send("playlist", { op: "resetPlayed" });
  if (t.id === "plClear") {
    const n = P.S.playlist.items.filter((x) => !x.team).length;
    ask(`Remove ${n === 1 ? "the guest replay" : `all ${n} guest replays`}? The teams' replays stay: they come from the site.`, "Remove").then((yes) => yes && send("playlist", { op: "clear" }));
  }
});
$("#plAddForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const refs = $("#plAdd").value.split(/\s+/).filter(Boolean);
  if (!refs.length) return tell("Paste one or more replay links first.");
  send("playlist", { op: "add", refs });
  $("#plAdd").value = "";
});
$("#plSearch").addEventListener("input", (e) => { search = e.target.value.trim().toLowerCase(); render(); });
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.use) send("playlist", { op: "use", ids: el.dataset.use.split(" "), on: el.checked });
  if (el.id === "plFollow") send("playlist", { op: "followTeams", on: el.checked });
});
// the queue is sorted by dragging: the list on the page follows the mouse, the server hears about the drop
const list = $("#plQueue");
list.addEventListener("dragstart", (e) => { dragging = e.target.closest("li[data-id]"); dragging?.classList.add("dragging"); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; });
list.addEventListener("dragover", (e) => {
  const over = e.target.closest("li[data-id]");
  if (!dragging) return;
  e.preventDefault();
  if (!over || over === dragging) return;
  const r = over.getBoundingClientRect();
  over[e.clientY > r.top + r.height / 2 ? "after" : "before"](dragging);
});
list.addEventListener("dragend", () => {
  if (!dragging) return;
  const id = dragging.dataset.id, was = Number(dragging.dataset.i), at = $$("li[data-id]", list).indexOf(dragging);
  dragging.classList.remove("dragging");
  dragging = null;
  if (at !== was) send("playlist", { op: "queue", id, at }); else render();
});

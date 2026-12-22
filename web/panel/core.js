// What every part of the panel uses: the connection, the state it last sent, and the page's own dialogs.
export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The server's last word (`P.S`), and how far its clock is from this browser's. */
export const P = { S: null, offset: 0 };
/** The side the cards edit: the staged show while staging, else what is on air. */
export const cur = () => (P.S.staging && P.S.staged ? P.S.staged : P.S.show);
export const now = () => Date.now() + P.offset;
/** Is this field being typed in or dragged? Then a redraw must leave it alone. */
export const busy = (el) => el === document.activeElement;
export const put = (el, value) => { el = typeof el === "string" ? $(el) : el; if (el && !busy(el) && el.value !== String(value ?? "")) el.value = value ?? ""; };
export const tick = (el, on) => { $(el).checked = !!on; };

let ws, reqId = 0;
const heard = [];
/** Run `f` for every message of this type from the server. */
export const on = (type, f) => heard.push([type, f]);
// With staging on, the scene buttons and texts edit the staged copy ("Next"); { air: true } forces on air.
const STAGEABLE = new Set(["scene", "header", "upNext", "brb", "starting", "casters", "castersFrom"]);
export const send = (action, { air, ...args } = {}) => ws?.readyState === 1 && ws.send(JSON.stringify({ ...args, action, reqId: ++reqId,
  ...(P.S?.staging && !air && STAGEABLE.has(action) ? { staged: true } : {}) }));

export function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/panel`);
  ws.onopen = () => document.body.classList.remove("offline");
  ws.onclose = () => {
    document.body.classList.add("offline");
    fetch("/").then((r) => r.text()).then((t) => t.includes("Sign in") && location.reload()).catch(() => {});
    setTimeout(connect, 1000);
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "state" && !m.scenes) return;
    if (m.type === "state") { P.S = m; P.offset = m.now - Date.now(); }
    for (const [type, f] of heard) if (type === m.type) f(m);
  };
}

// "Are you sure?" and errors are drawn by this page: a browser stops showing its own confirm/alert boxes once
// someone ticks "don't ask again", and then answers "no" by itself, which leaves the button behind it dead.
export function ask(question, yesLabel = "Yes", noLabel = "Cancel") {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "ask";
    d.innerHTML = `<p>${esc(question)}</p><div class="btns">${noLabel ? `<button value="">${esc(noLabel)}</button>` : ""}<button value="yes" class="${noLabel ? "danger" : ""}">${esc(yesLabel)}</button></div>`;
    for (const b of d.querySelectorAll("button")) b.onclick = () => d.close(b.value);
    d.onclick = (e) => e.target === d && d.close("");
    d.onclose = () => { d.remove(); resolve(d.returnValue === "yes"); };
    document.body.append(d);
    d.showModal();
    d.querySelector("button").focus();     // Enter must not carry out something that cannot be undone
  });
}
export const tell = (message) => ask(String(message || "That did not work."), "OK", "");

/** Send a slider's value while it is dragged, at most ten times a second. */
const slides = new Map();
export function slide(key, f) {
  const s = slides.get(key) ?? { at: 0 };
  slides.set(key, s);
  clearTimeout(s.later);
  s.later = setTimeout(() => { s.at = performance.now(); f(); }, Math.max(0, 100 - (performance.now() - s.at)));
}

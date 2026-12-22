// The panel: the desk (what is on stream, the scene buttons, staging), the Show and Setup tabs. The other tabs are in
// panel/: replays.js, people.js, sound.js, board.js. panel/core.js has the connection and the state they all read.
import { $, $$, P, ask, busy, clock, connect, cur, esc, now, on, put, send, slide, tell, tick } from "/panel/core.js";
import "/panel/replays.js";
import "/panel/people.js";
import "/panel/sound.js";
import "/panel/board.js";

const cap = (s) => String(s)[0].toUpperCase() + String(s).slice(1);
const label = (id) => cap(P.S.scenes[id] ?? id);

// ---------------------------------------------------------------- tabs (remembered in the address and in this browser)
function tab(name) {
  if (!$(`.tab[data-tab="${name}"]`)) name = "show";
  for (const el of $$("[data-tab]")) el.classList.toggle("on", el.dataset.tab === name);
  history.replaceState(null, "", `#${name}`);
  try { localStorage.setItem("kit.tab", name); } catch { /* private window */ }
}
let kept = "show";
try { kept = localStorage.getItem("kit.tab") ?? "show"; } catch { /* the default */ }
tab(location.hash.slice(1) || kept);

// ---------------------------------------------------------------- the previews
// what this browser's preview draws and plays: remembered here, nothing to do with the stream
let pv = { replays: true, sound: false, voices: false };
try { pv = { ...pv, ...JSON.parse(localStorage.getItem("kit.preview") ?? "{}") }; } catch { /* keep the defaults */ }
if (!pv.replays) pv.sound = false;
const pvUrl = () => `${P.S.overlayUrl}?debug&bg&mute${pv.sound ? "&listen" : pv.replays ? "&replays" : ""}${pv.voices ? "&voices" : ""}`;
function fit() {
  for (const box of $$(".preview")) {
    const scale = box.clientWidth / 1920, frame = $("iframe", box);
    if (!scale) continue;
    frame.style.transform = `scale(${scale})`;
    // the preview draws its replays at the size they are shown, not full 1080p
    if (frame.id === "pv") frame.contentWindow?.postMessage({ type: "msu:previewScale", scale }, location.origin);
  }
}
for (const id of ["pv", "pvNext"]) $(`#${id}`).addEventListener("load", fit);
new ResizeObserver(fit).observe($(".monitors"));
function previews(S) {
  if (!$("#pv").src) {
    tick("#pvReplays", pv.replays); tick("#pvSound", pv.sound); tick("#pvVoices", pv.voices);
    $("#pv").src = pvUrl();
    $("#open").href = `${S.overlayUrl}?bg&debug`;
    // with its key: the page OBS runs is the one whose word on a replay's end is taken
    $("#obsUrl").value = location.origin + S.overlayKeyUrl;
  }
  $("#nextMon").hidden = !S.staging;
  // the Next preview only exists while staging
  const want = S.staging ? `${S.overlayUrl}?debug&bg&staged=1` : "about:blank";
  if ($("#pvNext").dataset.src !== want) { $("#pvNext").dataset.src = want; $("#pvNext").src = want; fit(); }
}
// what is wrong with the designs, in red: the server's word and the preview's own (a scene the browser cannot read)
let previewError = "";
function errors() {
  const all = [...new Set([...(P.S?.errors ?? []), ...previewError.split("\n")])].filter(Boolean);
  $("#errors").textContent = all.join("\n");
}
setInterval(() => {
  let said = "";
  try { said = $("#pv").contentDocument?.querySelector("#debug")?.textContent ?? ""; } catch { /* loading */ }
  if (said !== previewError) { previewError = said; errors(); }
}, 1000);

// ---------------------------------------------------------------- the desk
let aim = "next";
function desk(S) {
  const sh = cur(), air = S.show;
  document.body.classList.toggle("staging", !!S.staging);
  document.body.classList.toggle("testing", !!S.test?.mode);
  $("#testBar").hidden = !S.test?.mode;
  $("#src").textContent = S.source.status;
  tick("#auto", air.auto); tick("#staging", S.staging);
  $("#airName").textContent = label(air.scene);
  $("#nextName").textContent = label(sh.scene);
  $("#nextState").textContent = !S.stagedDiffers ? "Same as on air" : S.airMoved ? "Changes waiting. The scene on air has changed since" : "Changes waiting";
  $("#nextMon").classList.toggle("dirty", !!S.stagedDiffers);
  $("#take").disabled = $("#discard").disabled = !S.stagedDiffers;
  $("#aim").hidden = !S.staging;
  if (!S.staging) aim = "next";
  for (const b of $$("[data-aim]")) b.classList.toggle("on", b.dataset.aim === aim);
  $("#scenes").classList.toggle("aim-air", aim === "air");
  const groups = new Map();
  for (const id of Object.keys(S.scenes)) { const g = S.sceneGroups?.[id] ?? ""; groups.set(g, [...(groups.get(g) ?? []), id]); }
  const html = [...groups].map(([g, ids]) => `<div class="group">${g ? `<h3>${esc(g)}</h3>` : ""}<div class="scenes">${ids.map((id) =>
    `<button data-scene="${esc(id)}" class="${air.scene === id ? "air" : ""} ${S.staging && sh.scene === id ? "next" : ""}">${esc(label(id))}</button>`).join("")}</div></div>`).join("");
  if ($("#scenes").dataset.html !== html) { $("#scenes").innerHTML = html; $("#scenes").dataset.html = html; }
}
on("state", (S) => { desk(S); previews(S); errors(); show(S); setup(S); });

// ---------------------------------------------------------------- the Show tab
for (const box of $$(".timer")) {
  const k = box.dataset.timer;
  box.innerHTML = `<div class="btns">${[3, 5, 10, 15].map((n) => `<button data-min="${n}">${n} min</button>`).join("")}<button data-off>No countdown</button></div>
    <div class="when"><label class="inline"><input type="number" min="0.5" max="600" step="0.5" data-t="min" aria-label="Minutes"> min</label><span class="muted">or at</span><input type="time" data-t="at" aria-label="Clock time"><button data-set>Set</button></div>`;
  box.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.min) return send(k, { minutes: Number(t.dataset.min) });
    if (t.dataset.off !== undefined) return send(k, { off: true });
    const min = $("[data-t=min]", box), at = $("[data-t=at]", box);
    if (Number(min.value) > 0) send(k, { minutes: Number(min.value) });
    else if (at.value) {
      // a clock time: today, or tomorrow if it has passed already
      const [h, m] = at.value.split(":").map(Number), end = new Date();
      end.setHours(h, m, 0, 0);
      if (end <= new Date()) end.setDate(end.getDate() + 1);
      send(k, { at: end.getTime() });
    } else return tell("Type the minutes, or pick a clock time.");
    min.value = at.value = "";
  });
}
const upText = (u = {}) => (u.a && u.b ? `${u.a} vs ${u.b}${u.text ? ` · ${u.text}` : ""}` : u.text || u.a || u.b || "Hidden");
let upShown = "";
function show(S) {
  const sh = cur(), bp = S.source.panel, test = S.test ?? {};
  $("#bscsCard").hidden = S.source.name !== "bscompstats" || !!test.mode;
  if (bp && !busy($("#bscsTournament"))) {
    const list = bp.tournaments?.some((t) => t.slug === bp.tournament) ? bp.tournaments : [{ slug: bp.tournament, name: bp.tournament || "none set" }, ...(bp.tournaments ?? [])];
    $("#bscsTournament").innerHTML = list.map((t) => `<option value="${esc(t.slug)}" ${t.slug === bp.tournament ? "selected" : ""}>${esc(t.name)}</option>`).join("");
    $("#bscsTournamentRow").hidden = list.length < 2;
  }
  if (bp && !busy($("#bscsMatch"))) $("#bscsMatch").innerHTML = `<option value="">Newest unfinished match (automatic)</option>`
    + (bp.matches ?? []).map((m) => `<option value="${esc(m.id)}" ${m.id === bp.following && !bp.auto ? "selected" : ""}>${esc(m.label)} (${esc(m.state.toLowerCase())})</option>`).join("");
  $("#simCard").hidden = S.source.name !== "sim";
  $("#simAuto").classList.toggle("on", /auto/.test(S.source.status));
  put("#speed", /(\d+)× speed/.exec(S.source.status)?.[1] ?? 4);
  $("#simStatus").textContent = S.live ? `${S.live.match.phase} · ${S.live.a.name} ${S.live.a.points}–${S.live.b.points} ${S.live.b.name}${S.live.map ? ` · ${S.live.map.name} ${S.live.map.time}` : ""}` : "";

  put("#header", sh.header); tick("#signOff", S.show.signOff);
  put("#brbTitle", sh.brb.title); put("#brbMsg", sh.brb.message);
  for (const el of $$("article[data-for]")) el.classList.toggle("current", el.dataset.for === sh.scene);
  // up next: only when it changed on the server, so that what is being typed stays until a button is pressed
  const up = sh.upNext ?? {};
  if (JSON.stringify(up) !== upShown) { upShown = JSON.stringify(up); $("#upA").value = up.a ?? ""; $("#upB").value = up.b ?? ""; $("#upText").value = up.text ?? ""; }
  $("#upState").textContent = upText(up);
  const br = S.live?.bracket;
  const names = [...new Set([S.live?.a?.name, S.live?.b?.name, ...[...(br?.rounds ?? []), ...(br?.losers ?? [])].flatMap((r) => r.matches.flatMap((m) => [m.a, m.b]))])].filter((n) => n && n !== "TBD");
  const opts = names.map((n) => `<option value="${esc(n)}">`).join("");
  if ($("#teamNames").innerHTML !== opts) $("#teamNames").innerHTML = opts;
  $("#upFill").disabled = !following();
  // how long timed scenes stay (acts on air, never staged)
  $("#timedCard").hidden = !S.timedScenes?.length;
  if (!$("#timedRows").contains(document.activeElement)) $("#timedRows").innerHTML = (S.timedScenes ?? []).map((t) => `<label>${esc(t.label)} <input type="number" min="0" max="600" data-timed="${esc(t.scene)}" value="${t.seconds}"></label>`).join("");
  countdowns();
}
/** The next match of the day that has both its teams. */
const following = () => (P.S.live?.schedule ?? []).find((x) => x.state === "upcoming" && !x.current && x.a !== "TBD" && x.b !== "TBD");
function countdowns() {
  const { S } = P;
  if (!S) return;
  const sh = cur();
  for (const [k, end, staged] of [["brb", sh.brb.endsAt, "brbMinutes"], ["starting", sh.starting?.endsAt, "startingMinutes"]]) {
    const pending = S.staging && S.staged?.[staged], left = Math.max(0, Math.round((end - now()) / 1000));
    const el = $(`[data-now="${k}"]`);
    el.textContent = pending ? `${pending} min from Go live` : left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left, until ${clock(end - P.offset)}` : end ? "At 0:00" : "No countdown";
    el.classList.toggle("good", !!pending || left > 0);
  }
}
setInterval(countdowns, 500);

// ---------------------------------------------------------------- the Setup tab
const zText = (v) => (Number(v) === 0 ? "at the head" : `${Math.abs(Number(v)).toFixed(2)} m ${Number(v) < 0 ? "back" : "forward"}`);
function setup(S) {
  const v = S.show.viewer ?? {}, test = S.test ?? { mode: "" };
  put("#fov", v.fov ?? 70); $("#fovValue").textContent = `${$("#fov").value}°`;
  put("#camZ", v.z ?? -0.55); $("#camZValue").textContent = zText($("#camZ").value);
  tick("#lockPitch", v.lockPitch); $("#pitchRow").hidden = !v.lockPitch;
  put("#pitchUp", v.pitchUp ?? 12); put("#pitchDown", v.pitchDown ?? 12);
  $("#holdState").textContent = v.pitchHold && v.pitchHold.until > now() ? `Showing the ${v.pitchHold.dir} limit` : "";
  put("#delay", S.show.streamDelayMs);
  put("#output", v.output ?? 1080); put("#renderScale", v.renderScale ?? 1); put("#maxFps", v.maxFps ?? 60); put("#quality", v.quality ?? "medium");
  tick("#distortion", v.distortion ?? true);
  $("#feedNote").hidden = !Object.values(S.show.feeds ?? {}).some(Boolean);
  // test mode
  for (const b of $$("#testModes button")) b.classList.toggle("on", b.dataset.test === test.mode);
  $("#testSim").hidden = !test.sim;
  $("#testState").textContent = test.mode ? `On since ${clock(test.since)}` : "Off";
  const froms = [["", "Made-up teams and scores"], ...(test.brackets ?? []).map((b) => [`bracket:${b.id}`, `Bracket: ${b.name}`]), ...(test.pools ?? []).map((p) => [`pool:${p.id}`, `Pool: ${p.name}`])];
  $("#testFromRow").hidden = froms.length < 2;
  if (!busy($("#testFrom"))) {
    const want = test.mode === "rehearsal" ? test.from ?? "" : $("#testFrom").value;
    $("#testFrom").innerHTML = froms.map(([id, n]) => `<option value="${esc(id)}" ${id === want ? "selected" : ""}>${esc(n)}</option>`).join("");
  }
  $("#testError").textContent = test.error ? `Could not start it: ${test.error}` : "";
  const rh = test.mode === "rehearsal" ? S.source.panel?.rehearsal : null;
  $("#testRun").hidden = !rh;
  if (rh) {
    $("#rhAuto").classList.toggle("on", rh.auto); $("#rhSolo").classList.toggle("on", rh.solo);
    $("#rhStatus").textContent = `${rh.about ? `${rh.about} · ` : ""}${rh.step}${S.live ? ` · ${S.live.a.name} ${S.live.a.points}–${S.live.b.points} ${S.live.b.name}` : ""}`;
    put("#rhSpeed", rh.songSeconds);
  }
}
const log = (text) => { $("#log").insertAdjacentHTML("afterbegin", `<div><time>${new Date().toLocaleTimeString()}</time> ${esc(text)}</div>`); while ($("#log").childElementCount > 200) $("#log").lastChild.remove(); };
on("log", (m) => log(m.text));
on("design", () => log("design reloaded"));
on("ack", (m) => { if (!m.ok) tell(m.error); });

// ---------------------------------------------------------------- what the buttons and fields do
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  const d = t.dataset;
  if (d.tab) tab(d.tab);
  if (d.aim) { aim = d.aim; desk(P.S); }
  if (d.scene) { send("scene", { scene: d.scene, air: aim === "air" }); if (aim === "air") { aim = "next"; desk(P.S); } }
  if (t.id === "take") send("take");
  if (t.id === "discard") send("discardStaged");
  if (d.sim) send("source", { control: d.sim });
  if (d.rh) send("source", { control: d.rh });
  if (d.test === "" ) send("testMode", { mode: "" });
  else if (d.test) ask("Turn test mode on?\n\nThe overlay, and the stream if OBS is showing it, will show a made-up match until you switch it off.", "Turn it on")
    .then((yes) => yes && send("testMode", { mode: d.test, ...(d.test === "rehearsal" ? { from: $("#testFrom").value } : {}) }));
  if (t.id === "upSet") send("upNext", { a: $("#upA").value, b: $("#upB").value, text: $("#upText").value });
  if (t.id === "upClear") send("upNext", {});
  if (t.id === "upFill") { const m = following(); if (m) send("upNext", { a: m.a, b: m.b, text: m.label }); }
  if (t.id === "copy") navigator.clipboard.writeText($("#obsUrl").value).then(() => { t.textContent = "Copied"; setTimeout(() => (t.textContent = "Copy"), 1500); }, () => { $("#obsUrl").type = "text"; $("#obsUrl").select(); });
  if (t.id === "camReset") send("viewer", { fov: 70, z: -0.55 });
  if (t.id === "feedClear") send("feeds", { feeds: {} });
  if (t.id === "signOut") fetch("/api/signout", { method: "POST" }).then(() => location.reload());
});
document.addEventListener("input", (e) => {
  if (e.target.id !== "fov" && e.target.id !== "camZ") return;
  $("#fovValue").textContent = `${$("#fov").value}°`; $("#camZValue").textContent = zText($("#camZ").value);
  slide("camera", () => send("viewer", { fov: Number($("#fov").value), z: Number($("#camZ").value) }));
});
document.addEventListener("change", (e) => {
  const el = e.target, n = Number(el.value);
  if (el.dataset.timed) return send("sceneSeconds", { scene: el.dataset.timed, seconds: n });
  const viewer = { pitchUp: () => ({ pitchUp: n, pitchHold: "up", holdMs: 4000 }), pitchDown: () => ({ pitchDown: n, pitchHold: "down", holdMs: 4000 }), lockPitch: () => ({ lockPitch: el.checked }),
    quality: () => ({ quality: el.value }), distortion: () => ({ distortion: el.checked }), output: () => ({ output: n }), renderScale: () => ({ renderScale: n }), maxFps: () => ({ maxFps: n }) }[el.id];
  if (viewer) return send("viewer", viewer());
  const act = {
    auto: () => send("auto", { on: el.checked }),
    signOff: () => send("signOff", { on: el.checked }),
    header: () => send("header", { header: el.value.trim() }),
    brbTitle: () => send("brb", { brb: { title: el.value, message: $("#brbMsg").value } }),
    brbMsg: () => send("brb", { brb: { title: $("#brbTitle").value, message: el.value } }),
    delay: () => send("streamDelay", { ms: n }),
    speed: () => send("source", { control: "speed", value: n }),
    rhSpeed: () => send("source", { control: "speed", value: n }),
    bscsMatch: () => send("source", { control: "follow", matchId: el.value }),
    testFrom: () => P.S.test?.mode === "rehearsal" && send("testMode", { mode: "rehearsal", from: el.value }),
    staging: () => {
      if (el.checked || !P.S.stagedDiffers) return send("staging", { on: el.checked });
      el.checked = true;                 // stays on until the answer is yes
      ask("Turn staging off? The changes waiting in Next are thrown away.", "Turn staging off").then((yes) => yes && send("staging", { on: false }));
    },
    bscsTournament: () => {
      const to = el.selectedOptions[0]?.textContent ?? el.value, slug = el.value;
      el.value = P.S.source.panel?.tournament ?? "";          // stays where it is until the answer is yes
      el.blur();
      ask(`Switch the overlay to ${to}?\n\nThe stream changes straight away, to the newest unfinished match of ${to}.`, "Switch").then((yes) => yes && send("source", { control: "tournament", slug }));
    },
  }[el.id];
  if (act) return act();
  if (["pvReplays", "pvSound", "pvVoices"].includes(el.id)) {
    if (el.id === "pvSound" && el.checked) $("#pvReplays").checked = true;      // sound comes from the replays
    if (el.id === "pvReplays" && !el.checked) $("#pvSound").checked = false;
    pv = { replays: $("#pvReplays").checked, sound: $("#pvSound").checked, voices: $("#pvVoices").checked };
    try { localStorage.setItem("kit.preview", JSON.stringify(pv)); } catch { /* private window: not remembered */ }
    $("#pv").src = pvUrl();
  }
});
// who this is, when they signed in with a site account (the shared code has no name)
fetch("/api/me").then((r) => r.json()).then((me) => {
  $("#who").innerHTML = `${me.name ? esc(me.name) : ""} <button id="signOut" class="small" title="Sign out on this browser. The stream carries on">Sign out</button>`;
}).catch(() => {});
connect();

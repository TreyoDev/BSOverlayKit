import { makeBoard } from "/engine/board.js";
// Caster / producer panel.
const $ = (s) => document.querySelector(s);
let S = null, ws, reqId = 0;
// With staging on, the scene buttons and text cards edit the staged copy ("Next"); { air: true } forces on air.
const STAGEABLE = new Set(["scene", "header", "upNext", "brb", "starting", "casters", "castersFrom", "ticker"]);
const send = (action, { air, ...args } = {}) => ws?.readyState === 1 && ws.send(JSON.stringify({ ...args, action, reqId: ++reqId,
  ...(S?.staging && !air && STAGEABLE.has(action) ? { staged: true } : {}) }));
/** The side the cards edit: the staged show while staging, else what is on air. */
const cur = () => (S.staging && S.staged ? S.staged : S.show);
const editing = () => /INPUT|TEXTAREA/.test(document.activeElement?.tagName) && document.activeElement.type !== "checkbox";

function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/panel`);
  ws.onopen = () => { $("#conn").textContent = "connected"; $("#conn").className = "pill ok"; };
  ws.onclose = () => {
    $("#conn").textContent = "offline"; $("#conn").className = "pill bad";
    fetch("/").then((r) => r.text()).then((t) => t.includes("Sign in") && location.reload());
    setTimeout(connect, 1000);
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "state" && m.scenes) { S = m; render(); }
    if (m.type === "log") $("#log").insertAdjacentHTML("afterbegin", `<div>${new Date().toLocaleTimeString()}  ${esc(m.text)}</div>`);
    if (m.type === "ack" && !m.ok) tell(m.error);
    if (m.type === "board") boardSet(m);
    if (m.type === "boardStroke" && !mine.has(m.stroke.id)) pad.add(m.stroke);
    if (m.type === "boardAppend" && !mine.has(m.id)) pad.append(m.id, m.points);
    if (m.type === "design") $("#log").insertAdjacentHTML("afterbegin", `<div>${new Date().toLocaleTimeString()}  design reloaded</div>`);
  };
}
connect();
// What is wrong with the designs, in red: the server's word (a rules file, overlay.yaml) and the preview's own (a
// scene file the browser cannot read as SVG shows its message inside the small preview, where it is easy to miss).
let previewError = "";
function showErrors() {
  const all = [...(S?.errors ?? []), ...(previewError ? previewError.split("\n") : [])].filter((e, i, a) => e && a.indexOf(e) === i);
  $("#errors").innerHTML = all.length ? `<div class="errors">${all.map(esc).join("\n")}</div>` : "";
}
setInterval(() => {
  let now = "";
  try { now = $("#pv").contentDocument?.querySelector("#debug")?.textContent ?? ""; } catch { /* the preview is loading */ }
  if (now !== previewError) { previewError = now; showErrors(); }
}, 1000);
// who this is, when they signed in with a site account (the shared code has no name)
fetch("/api/me").then((r) => r.json()).then((me) => {
  $("#who").innerHTML = `${me.name ? `Signed in as <b>${esc(me.name)}</b>` : "Signed in with the code"} <button id="signOut" title="Sign out of the panel on this browser. The stream carries on">Sign out</button>`;
}).catch(() => {});

// What this browser's preview draws: the replays in the video boxes (on unless switched off), and their sound (off
// unless switched on: a browser will not start sound on a page nobody has clicked in anyway).
let pvPrefs = { replays: true, sound: false, voices: false };      // voices: the casters', off so nobody in the call hears themselves
try { pvPrefs = { ...pvPrefs, ...JSON.parse(localStorage.getItem("kit.preview") ?? "{}") }; } catch { /* keep the defaults */ }
if (!pvPrefs.replays) pvPrefs.sound = false;
// checkered = transparent on stream
const previewUrl = () => `${S.overlayUrl}?debug&bg&mute${pvPrefs.sound ? "&listen" : pvPrefs.replays ? "&replays" : ""}${pvPrefs.voices ? "&voices" : ""}`;
let previewSet = false, upShown = "", airList = "";
function render() {
  const sh = cur(), air = S.show;
  const cap = (label) => label[0].toUpperCase() + label.slice(1);
  $("#scenes").innerHTML = Object.entries(S.scenes).map(([id, label]) => `<button data-scene="${id}" class="${sh.scene === id ? "on" : ""} ${air.scene === id ? "air" : ""}">${cap(label)}</button>`).join("");
  // staging: which mode, and whether anything is waiting to go live
  document.body.classList.toggle("staging", !!S.staging);
  $("#staging").checked = !!S.staging;
  $("#stageBar").style.display = $("#nextCard").style.display = $("#airNow").style.display = S.staging ? "" : "none";
  $("#stageBar").classList.toggle("dirty", !!S.stagedDiffers);
  $("#stageWhat").textContent = S.stagedDiffers
    ? `● Changes waiting: Next is ${cap(S.scenes[sh.scene] ?? sh.scene)}, on air is ${cap(S.scenes[air.scene] ?? air.scene)}${S.airMoved ? " (the on-air scene has changed since you started staging)" : ""}`
    : "Scene buttons and the text cards below edit Next, not what is on air. Nothing is waiting: Next is the same as on air.";
  for (const id of ["take", "take2", "discard", "discard2"]) $(`#${id}`).disabled = !S.stagedDiffers;
  $("#airName").textContent = cap(S.scenes[air.scene] ?? air.scene);
  $("#nextName").textContent = cap(S.scenes[sh.scene] ?? sh.scene);
  $("#nextState").textContent = S.stagedDiffers ? "changes waiting" : "same as on air";
  // the emergency list keeps what you picked until the on-air scene itself changes (a redraw must not reset it
  // between choosing a scene and pressing the button)
  const airOpts = Object.entries(S.scenes).map(([id, label]) => `<option value="${id}">${esc(cap(label))}</option>`).join("");
  if (airList !== airOpts + air.scene) { airList = airOpts + air.scene; $("#airScene").innerHTML = airOpts; $("#airScene").value = air.scene; }
  $("#auto").checked = air.auto;
  $("#src").textContent = S.source.status;
  $("#simCard").style.display = S.source.name === "sim" ? "" : "none";
  // test mode: which one is on, and the scripted match's controls
  const test = S.test ?? { mode: "", sim: false };
  document.body.classList.toggle("testing", !!test.mode);
  for (const b of document.querySelectorAll("#testModes button")) b.classList.toggle("on", b.dataset.test === test.mode);
  $("#testSim").style.display = test.sim ? "" : "none";
  $("#testState").textContent = test.mode ? `ON since ${new Date(test.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "off";
  // what the scripted match is played with: made-up teams, or a bracket / pool of the followed tournament
  const froms = [["", "made-up teams and scores"], ...(test.brackets ?? []).map((b) => [`bracket:${b.id}`, `bracket: ${b.name}`]), ...(test.pools ?? []).map((p) => [`pool:${p.id}`, `pool: ${p.name}`])];
  $("#testFromRow").style.display = froms.length > 1 ? "" : "none";
  if (document.activeElement?.id !== "testFrom") {
    const want = test.mode === "rehearsal" ? test.from ?? "" : $("#testFrom").value;
    $("#testFrom").innerHTML = froms.map(([v, name]) => `<option value="${esc(v)}" ${v === want ? "selected" : ""}>${esc(name)}</option>`).join("");
  }
  $("#testError").style.display = test.error ? "" : "none";
  $("#testError").textContent = test.error ? `Could not start it: ${test.error}` : "";
  const rh = test.mode === "rehearsal" ? S.source.panel?.rehearsal : null;
  $("#testRun").style.display = rh ? "" : "none";
  if (rh) {
    $("#rhAuto").classList.toggle("on", rh.auto);
    $("#rhSolo").classList.toggle("on", rh.solo);
    $("#rhStatus").textContent = `${rh.about ? `${rh.about} · ` : ""}${rh.step}${S.live ? ` · ${S.live.a.name} ${S.live.a.points}–${S.live.b.points} ${S.live.b.name}` : ""}`;
    if (document.activeElement?.id !== "rhSpeed") $("#rhSpeed").value = rh.songSeconds;
    $("#rhWhole").textContent = rh.songSeconds ? "" : "(0 = the whole map; Next step ends it)";
  }
  $("#bscsCard").style.display = S.source.name === "bscompstats" && !test.mode ? "" : "none";
  const bp = S.source.panel;
  // which tournament: offered when the key works in more than one (the one followed is always in the list)
  if (bp && document.activeElement?.id !== "bscsTournament") {
    const list = bp.tournaments?.some((t) => t.slug === bp.tournament) ? bp.tournaments : [{ slug: bp.tournament, name: bp.tournament || "none set" }, ...(bp.tournaments ?? [])];
    $("#bscsTournament").innerHTML = list.map((t) => `<option value="${esc(t.slug)}" ${t.slug === bp.tournament ? "selected" : ""}>${esc(t.name)}</option>`).join("");
    $("#bscsTournamentRow").style.display = list.length > 1 ? "" : "none";
  }
  if (bp && document.activeElement?.id !== "bscsMatch") {
    $("#bscsMatch").innerHTML = `<option value="">Newest unfinished match (automatic)</option>` + bp.matches.map((m) => `<option value="${esc(m.id)}" ${m.id === bp.following && !bp.auto ? "selected" : ""}>${esc(m.label)} (${esc(m.state.toLowerCase())})</option>`).join("");
  }
  $("#simAuto").classList.toggle("on", /auto/.test(S.source.status));
  $("#simStatus").textContent = S.live ? `${S.live.match.phase} · ${S.live.a.name} ${S.live.a.points}–${S.live.b.points} ${S.live.b.name}${S.live.map ? ` · ${S.live.map.name} ${S.live.map.time}` : ""}` : "";
  if (!previewSet) {
    previewSet = true;
    $("#pvReplays").checked = pvPrefs.replays; $("#pvSound").checked = pvPrefs.sound; $("#pvVoices").checked = pvPrefs.voices;
    $("#pv").src = previewUrl();
    $("#open").href = `${S.overlayUrl}?bg&debug`;
    // with its key: the page OBS runs is the one whose word on a replay's end is taken (a page without the key
    // shows the same picture; that address is fine to hand to anyone)
    $("#obsUrl").value = location.origin + S.overlayKeyUrl;
    const fit = () => {
      const scale = $(".preview").clientWidth / 1920;
      $("#pv").style.transform = `scale(${scale})`;
      // the preview draws its replays at the size they're shown, not full 1080p (the viewer adds the screen's density)
      $("#pv").contentWindow?.postMessage({ type: "msu:previewScale", scale }, location.origin);
    };
    $("#pv").addEventListener("load", fit);
    $("#pvNext").addEventListener("load", fit);
    new ResizeObserver(fit).observe($(".preview"));
    fit();
  }
  // the Next preview only exists while staging (it is a second overlay page, without replay viewers)
  const wantNext = S.staging ? `${S.overlayUrl}?debug&bg&staged=1` : "about:blank";
  if ($("#pvNext").dataset.src !== wantNext) { $("#pvNext").dataset.src = wantNext; $("#pvNext").src = wantNext; }
  const scaleNext = $("#nextCard .preview").clientWidth / 1920;
  if (scaleNext) $("#pvNext").style.transform = `scale(${scaleNext})`;
  renderPlaylist();
  // "up next": what is on stream now, and team names to pick from (the followed match and its bracket)
  const un = sh.upNext ?? {};
  const upText = (u = {}) => (u.a && u.b ? `${u.a} vs ${u.b}${u.text ? ` · ${u.text}` : ""}` : u.text || u.a || u.b || "hidden");
  $("#upState").textContent = S.staging ? `next: ${upText(un)} · on air: ${upText(air.upNext)}` : un.a || un.b || un.text ? `showing: ${upText(un)}` : "hidden";
  const br = S.live?.bracket;
  const names = new Set([S.live?.a?.name, S.live?.b?.name, ...[...(br?.rounds ?? []), ...(br?.losers ?? [])].flatMap((r) => r.matches.flatMap((m) => [m.a, m.b]))].filter((n) => n && n !== "TBD"));
  const opts = [...names].map((n) => `<option value="${esc(n)}">`).join("");
  if ($("#teamNames").innerHTML !== opts) $("#teamNames").innerHTML = opts;
  showErrors();
  if (editing()) return;
  $("#speed").value = /(\d+)× speed/.exec(S.source.status)?.[1] ?? 4;
  const fromDiscord = sh.castersFrom === "discord";
  const dc = S.discord ?? { channels: [], people: [] };
  $("#castersFrom").checked = fromDiscord;
  $("#discordBox").style.display = fromDiscord ? "" : "none";
  $("#casters").style.display = fromDiscord ? "none" : "";
  botState();
  if (document.activeElement?.id !== "discordChannel") {
    const following = dc.channels.find((c) => c.id === dc.following);
    $("#discordChannel").innerHTML = `<option value="">${following && !dc.chosen ? `The one in the bot's settings: ${esc(following.name)}` : "None picked: the bot joins no channel"}</option>`
      + dc.channels.map((c) => `<option value="${esc(c.id)}" ${c.id === dc.chosen ? "selected" : ""}>${esc(c.name)} · ${esc(c.guild)} (${c.people} in it)</option>`).join("")
      + (dc.chosen && !dc.channels.some((c) => c.id === dc.chosen) ? `<option value="${esc(dc.chosen)}" selected>A channel the bot cannot see now</option>` : "");
  }
  $("#discordPeople").innerHTML = dc.people.length
    ? dc.people.map((c) => `<div class="who ${c.hidden ? "off" : ""}">${c.avatar ? `<img src="${esc(c.avatar)}" alt="">` : `<span class="noimg"></span>`}<span class="n">${esc(c.name)} <small>${esc(c.handle)}</small></span>
        <label title="Off: they stay in the channel but are not shown as a caster (a producer, someone listening in)"><input type="checkbox" data-discord-show="${esc(c.id)}" ${c.hidden ? "" : "checked"}> On stream</label></div>`).join("")
    : `<div class="muted">${dc.seenAt ? "Nobody is in the channel." : ""}</div>`;
  renderRoom(dc);
  $("#castersHint").textContent = fromDiscord
    ? "Whoever joins the voice channel appears on the Casters scene in the order they joined, with their Discord name and picture; their ring lights up while they talk. Nobody needs setting up."
    : "Typed in here, for when the bot is not running. Tick the box above to go back to the voice channel.";
  // always four places (the scene holds up to four): an empty one is simply nobody
  if (!fromDiscord) $("#casters").innerHTML = [...sh.casters, {}, {}, {}, {}].slice(0, Math.max(4, sh.casters.length)).map((c, i) => `<div class="row">
      <div><label>Caster ${i + 1}</label><input data-c="${i}" data-k="name" value="${esc(c.name ?? "")}" placeholder="empty: nobody"></div>
      <div><label>Handle</label><input data-c="${i}" data-k="handle" value="${esc(c.handle ?? "")}"></div></div>
    <label>Picture (a link to an image)</label><input data-c="${i}" data-k="avatar" value="${esc(c.avatar ?? "")}" placeholder="https://…">`).join("<hr style='border-color:#2a2a40'>");
  $("#header").value = sh.header ?? "";
  $("#signOff").checked = !!S.show.signOff;
  const up = sh.upNext ?? {};
  // only when it changed on the server: what you are typing stays until you press a button
  if (JSON.stringify(up) !== upShown) { upShown = JSON.stringify(up); $("#upA").value = up.a ?? ""; $("#upB").value = up.b ?? ""; $("#upText").value = up.text ?? ""; }
  $("#brbTitle").value = sh.brb.title;
  $("#brbMsg").value = sh.brb.message;
  // timed scenes (acts on air, never staged): not redrawn while one is being typed in
  if (!document.activeElement?.dataset.timed) $("#timedRows").innerHTML = (S.timedScenes ?? []).map((t) => `<div><label>${esc(t.label)} (then ${esc(t.then)})</label><input type="number" min="0" max="600" data-timed="${esc(t.scene)}" value="${t.seconds}"></div>`).join("");
  $("#timedCard").style.display = S.timedScenes?.length ? "" : "none";
  // the countdowns: when each reaches 0:00 (the minutes and clock boxes are only what you type next)
  for (const [k, end] of [["brb", sh.brb.endsAt], ["starting", sh.starting?.endsAt]]) {
    const pending = S.staging && S.staged?.[k === "brb" ? "brbMinutes" : "startingMinutes"];
    $(`.timer-now[data-timer="${k}"]`).textContent = pending ? `Counts down ${pending} min from "Go live".`
      : end > Date.now() ? `Reaches 0:00 at ${new Date(end).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
      : end ? "Reached 0:00 (shows 0:00)." : "No countdown shown.";
  }
  $("#ticker").value = sh.ticker.join("\n");
  $("#feedA").value = sh.feeds.a ?? "";
  $("#feedB").value = sh.feeds.b ?? "";
  $("#delay").value = sh.streamDelayMs;
  $("#lockPitch").checked = !!sh.viewer?.lockPitch;
  // the mixer: one slider per scene, built once (rebuilding would drop a slider mid-drag)
  const mix = air.mix ?? { music: 1, scenes: {} };   // never staged: it acts on what is on air
  if (document.activeElement?.id !== "mixMusic") $("#mixMusic").value = Math.round(mix.music * 100);
  $("#mixMusicValue").textContent = $("#mixMusic").value;
  if (document.activeElement?.id !== "mixHits") $("#mixHits").value = Math.round((mix.hits ?? 1) * 100);
  $("#mixHitsValue").textContent = $("#mixHits").value;
  // the casters' voices: everyone the bot sees in the channel and who is on stream, a slider each (built when the
  // list changes, not every time: rebuilding would drop a slider mid-drag)
  $("#mixVoicesOn").checked = mix.voicesOn !== false;
  if (document.activeElement?.id !== "mixVoices") $("#mixVoices").value = Math.round((mix.voices ?? 1) * 100);
  $("#mixVoicesValue").textContent = $("#mixVoices").value;
  const heard = (S.discord?.people ?? []).filter((c) => !c.hidden);
  const heardKey = heard.map((c) => `${c.id}:${c.name}`).join("|");
  if ($("#mixPeople").dataset.for !== heardKey) {
    $("#mixPeople").dataset.for = heardKey;
    $("#mixPeople").innerHTML = heard.map((c) =>
      `<div class="row" style="align-items:center;gap:8px"><label style="flex:0 0 9.5em;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(c.name)} ${esc(c.handle)}">${esc(c.name)}</label><input data-person="${esc(c.id)}" type="range" min="0" max="200" step="1" style="flex:1"><b data-person-value="${esc(c.id)}" style="flex:0 0 3.2em;text-align:right"></b></div>`).join("");
  }
  for (const el of $("#mixPeople").querySelectorAll("[data-person]")) {
    if (document.activeElement !== el) el.value = Math.round((mix.people?.[el.dataset.person] ?? 1) * 100);
    el.nextElementSibling.textContent = `${el.value}%`;
  }
  const line = S.discord?.voice ?? {};
  $("#voicesHint").textContent = (!S.discord?.seenAt ? "The caster bot is not running, so there are no voices to mix. "
      : !line.bot ? "The bot is not connected to the overlay, so no voices arrive (it says why in its log). "
      : heard.length ? "" : "Nobody is in the voice channel. ")
    + "100 % is each voice as Discord sends it; up to 200 % lifts a quiet one. Someone not \"On stream\" in the Casters card is not heard either. To hear the voices here, tick Casters above the preview: that is this browser only.";
  // only the scenes a replay is heard on (those with a video box) have a level: the rest have no sound of their own
  const heardOn = Object.entries(S.scenes).filter(([id]) => !S.soundScenes || S.soundScenes.includes(id));
  const sceneIds = heardOn.map(([id]) => id).join();
  if ($("#mixScenes").dataset.for !== sceneIds) {
    $("#mixScenes").dataset.for = sceneIds;
    $("#mixScenes").innerHTML = heardOn.map(([id, label]) =>
      `<div class="row" style="align-items:center;gap:8px"><label style="flex:0 0 9.5em;margin:0" data-mix-label="${id}">${esc(cap(label))}</label><input data-mix="${id}" type="range" min="0" max="100" step="1" style="flex:1"><b data-mix-value="${id}" style="flex:0 0 3.2em;text-align:right"></b></div>`).join("");
  }
  for (const el of $("#mixScenes").querySelectorAll("[data-mix]")) {
    const id = el.dataset.mix;
    if (document.activeElement !== el) el.value = Math.round((mix.scenes?.[id] ?? 1) * 100);
    $(`[data-mix-value="${id}"]`).textContent = `${el.value}%`;
    $(`[data-mix-label="${id}"]`).style.color = air.scene === id ? "#ff8a8a" : "";
    $(`[data-mix-label="${id}"]`).textContent = `${air.scene === id ? "● " : ""}${cap(S.scenes[id])}`;
  }
  if (document.activeElement?.id !== "fov") $("#fov").value = sh.viewer?.fov ?? 70;
  $("#fovValue").textContent = $("#fov").value;
  if (document.activeElement?.id !== "camZ") $("#camZ").value = sh.viewer?.z ?? -0.55;
  $("#camZValue").textContent = zText($("#camZ").value);
  for (const id of ["pitchUp", "pitchDown"]) if (document.activeElement?.id !== id) $("#" + id).value = sh.viewer?.[id] ?? 12;
  const hold = sh.viewer?.pitchHold;
  $("#holdState").textContent = hold && hold.until > Date.now() + clockOffset ? `showing the ${hold.dir} limit…` : "";
  $("#holdUp").disabled = $("#holdDown").disabled = !sh.viewer?.lockPitch;
  $("#renderScale").value = String(sh.viewer?.renderScale ?? 1);
  $("#maxFps").value = String(sh.viewer?.maxFps ?? 60);
  $("#output").value = String(sh.viewer?.output ?? 1080);
  $("#quality").value = sh.viewer?.quality ?? "medium";
  $("#distortion").checked = sh.viewer?.distortion ?? true;
}
// "Are you sure?" and errors are drawn by this page: a browser stops showing its own confirm/alert boxes once
// someone ticks "don't ask again", and then answers "no" by itself, which leaves the button behind it dead.
function ask(question, yesLabel = "Yes", noLabel = "Cancel") {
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
const tell = (message) => ask(String(message || "That did not work."), "OK", "");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Test mode puts a made-up match on stream: asked once more.
const confirmTest = () => confirm(`Turn test mode on?\n\nThe overlay (and the stream, if OBS is showing it) will show a made-up match with fake players instead of the real one. "Off" puts the real one back.`);
// another bracket or pool while the scripted match is on: it starts over with that one
$("#testFrom").addEventListener("change", (e) => { if (document.body.classList.contains("testing") && S.test?.mode === "rehearsal") send("testMode", { mode: "rehearsal", from: e.target.value }); });
$("#rhSpeed").addEventListener("change", (e) => send("source", { control: "speed", value: Number(e.target.value) }));
$("#brbBtns").innerHTML = [1, 3, 5, 10, 15].map((n) => `<button data-brb="${n}">Back in ${n} min</button>`).join("");
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.scene) send("scene", { scene: t.dataset.scene });
  if (t.id === "roomRelease") send("discordRelease");
  if (t.dataset.roomTest) send("discordDeafenTest", { id: t.dataset.roomTest });
  if (t.id === "take" || t.id === "take2") send("take");
  if (t.id === "discard" || t.id === "discard2") send("discardStaged");
  if (t.id === "airCut") send("scene", { scene: $("#airScene").value, air: true });
  if (t.dataset.sim) send("source", { control: t.dataset.sim });
  if (t.dataset.rh) send("source", { control: t.dataset.rh });
  if (t.dataset.test !== undefined && t.closest("#testModes")) {
    if (t.dataset.test && !confirmTest()) return;
    send("testMode", { mode: t.dataset.test, ...(t.dataset.test === "rehearsal" ? { from: $("#testFrom").value } : {}) });
  }
  if (t.dataset.brb) send("brb", { minutes: Number(t.dataset.brb) });
  if (t.dataset.toff) send(t.dataset.toff, { off: true });
  if (t.dataset.tset) {
    const k = t.dataset.tset, box = (n) => $(`.timer-row[data-timer="${k}"] [data-t="${n}"]`);
    const min = Number(box("min").value), at = box("at").value;
    if (min > 0) send(k, { minutes: min });
    else if (at) {
      // a clock time: today, or tomorrow if it has passed already
      const [h, m] = at.split(":").map(Number), end = new Date();
      end.setHours(h, m, 0, 0);
      if (end <= new Date()) end.setDate(end.getDate() + 1);
      send(k, { at: end.getTime() });
    } else return tell("Type the minutes, or a clock time.");
    box("min").value = ""; box("at").value = "";
  }
  if (t.id === "upSet") send("upNext", { a: $("#upA").value, b: $("#upB").value, text: $("#upText").value });
  if (t.id === "upClear") send("upNext", {});
  if (t.id === "copy") navigator.clipboard.writeText($("#obsUrl").value);
  if (t.id === "fovReset") send("viewer", { fov: 70 });
  if (t.id === "camZReset") send("viewer", { z: -0.55 });
  if (t.id === "holdUp" || t.id === "holdDown") send("viewer", { pitchHold: t.id === "holdUp" ? "up" : "down", holdMs: 5000 });
  if (t.id === "plAddBtn") { send("playlist", { op: "add", refs: $("#plAdd").value.split("\n") }); $("#plAdd").value = ""; }
  if (t.id === "plClear") {
    // only the replays added here: the players' come from the site, and are taken off there (Teams page, "On stream")
    const own = S.playlist.items.filter((x) => !x.team), n = own.length;
    const who = [...new Set(own.map((x) => x.info?.player).filter(Boolean))].join(", ");
    if (!n) tell("Your own list is empty: every replay here is a tournament player's. Those are set on the site (Teams page, \"On stream\").");
    else ask(`Remove the ${n === 1 ? "replay" : `${n} replays`} you added${who ? ` (${who})` : ""}? The tournament players' replays stay: they come from the site.`,
      n === 1 ? "Remove it" : "Remove them").then((yes) => yes && send("playlist", { op: "clear" }));
  }
  if (t.id === "plReset") send("playlist", { op: "resetPlayed" });
  if (t.id === "signOut") fetch("/api/signout", { method: "POST" }).then(() => location.reload());
  const op = t.dataset.pl;
  if (op) {
    const items = S.playlist.items, i = items.findIndex((x) => x.id === t.dataset.id);
    if (op === "up" || op === "down") send("playlist", { op: "move", id: t.dataset.id, to: i + (op === "up" ? -1 : 1) });
    else send("playlist", { op, id: t.dataset.id });
  }
});
// the mixer's sliders act while they are dragged too
let mixSent = 0, mixLater;
function mixInput(el) {
  if (el.id === "mixMusic") $("#mixMusicValue").textContent = el.value;
  else if (el.id === "mixHits") $("#mixHitsValue").textContent = el.value;
  else if (el.id === "mixVoices") $("#mixVoicesValue").textContent = el.value;
  else if (el.dataset.person) el.nextElementSibling.textContent = `${el.value}%`;
  else if (el.dataset.mix) $(`[data-mix-value="${el.dataset.mix}"]`).textContent = `${el.value}%`;
  clearTimeout(mixLater);
  const wait = Math.max(0, 100 - (performance.now() - mixSent));
  mixLater = setTimeout(() => {
    mixSent = performance.now();
    send("mix", el.id === "mixMusic" ? { music: Number(el.value) / 100 } : el.id === "mixHits" ? { hits: Number(el.value) / 100 }
      : el.id === "mixVoices" ? { voices: Number(el.value) / 100 } : el.dataset.person ? { person: el.dataset.person, level: Number(el.value) / 100 }
      : { scene: el.dataset.mix, level: Number(el.value) / 100 });
  }, wait);
}
// the camera sliders act while they are dragged (at most ten times a second), not only when they are let go
function zText(v) { return Number(v) === 0 ? "at the head" : `${Math.abs(Number(v)).toFixed(2)} m ${Number(v) < 0 ? "back" : "forward"}`; }
let camSent = 0, camLater;
document.addEventListener("input", (e) => {
  if (e.target.id === "mixMusic" || e.target.id === "mixHits" || e.target.id === "mixVoices" || e.target.dataset?.mix || e.target.dataset?.person) return mixInput(e.target);
  if (e.target.id !== "fov" && e.target.id !== "camZ") return;
  $("#fovValue").textContent = $("#fov").value;
  $("#camZValue").textContent = zText($("#camZ").value);
  clearTimeout(camLater);
  const wait = Math.max(0, 100 - (performance.now() - camSent));
  camLater = setTimeout(() => { camSent = performance.now(); send("viewer", { fov: Number($("#fov").value), z: Number($("#camZ").value) }); }, wait);
});
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.id === "auto") send("auto", { on: el.checked });
  if (el.id === "staging") {
    if (!el.checked && S.stagedDiffers) {
      el.checked = true;                 // stays on until the answer is yes
      ask("Turn staging off? The changes waiting in Next are thrown away.", "Turn staging off").then((yes) => yes && send("staging", { on: false }));
      return;
    }
    send("staging", { on: el.checked });
  }
  if (el.dataset.timed) send("sceneSeconds", { scene: el.dataset.timed, seconds: Number(el.value) });
  if (el.id === "speed") send("source", { control: "speed", value: Number(el.value) });
  if (el.dataset.c !== undefined) {
    const rows = {};
    for (const i of document.querySelectorAll("#casters input[data-c]")) (rows[i.dataset.c] ??= {})[i.dataset.k] = i.value.trim();
    send("casters", { casters: Object.values(rows).filter((c) => c.name || c.handle || c.avatar) });
  }
  if (el.id === "brbTitle" || el.id === "brbMsg") send("brb", { brb: { title: $("#brbTitle").value, message: $("#brbMsg").value } });
  if (el.id === "bscsMatch") send("source", { control: "follow", matchId: el.value });
  if (el.id === "bscsTournament") {
    const to = el.selectedOptions[0]?.textContent ?? el.value, slug = el.value;
    el.value = S.source.panel?.tournament ?? "";          // stays where it is until the answer is yes
    el.blur();
    ask(`Switch the overlay to ${to}?\n\nIt stops showing the current tournament and follows the newest unfinished match of ${to}. The stream changes straight away.`, `Switch to ${to}`)
      .then((yes) => yes && send("source", { control: "tournament", slug }));
  }
  if (el.id === "mixVoicesOn") send("mix", { voicesOn: el.checked });
  if (el.id === "roomChannel") send("discordRoom", { channelId: el.value });
  if (el.id === "roomDeafen") send("discordDeafen", { on: el.checked });
  if (el.dataset.roomPlayer) { send("discordPlayer", { playerId: el.dataset.roomPlayer, discordId: el.value === "site" ? null : el.value }); el.blur(); }
  if (el.id === "castersFrom") send("castersFrom", { from: el.checked ? "discord" : "panel" });
  if (el.id === "discordChannel") send("discordChannel", { channelId: el.value });
  if (el.dataset.discordShow) send("discordHide", { id: el.dataset.discordShow, hidden: !el.checked });
  if (el.id === "header") send("header", { header: el.value.trim() });
  if (el.id === "plMode") send("playlist", { op: "mode", mode: el.value });
  if (el.id === "signOff") send("signOff", { on: el.checked });
  if (el.id === "plFollow") send("playlist", { op: "followTeams", on: el.checked });
  if (el.id === "plSort" && el.value) { send("playlist", { op: "sort", by: el.value }); el.value = ""; }
  if (el.id === "ticker") send("ticker", { ticker: el.value.split("\n") });
  if (el.id === "feedA" || el.id === "feedB") send("feeds", { feeds: { ...S.show.feeds, a: $("#feedA").value.trim(), b: $("#feedB").value.trim() } });
  if (el.id === "delay") send("streamDelay", { ms: Number(el.value) });
  if (el.id === "lockPitch") send("viewer", { lockPitch: el.checked });
  // the preview's own switches: this browser only, remembered here; the preview is loaded again with them
  if (el.id === "pvReplays" || el.id === "pvSound" || el.id === "pvVoices") {
    if (el.id === "pvSound" && el.checked) $("#pvReplays").checked = true;      // sound comes from the replays
    if (el.id === "pvReplays" && !el.checked) $("#pvSound").checked = false;
    pvPrefs = { replays: $("#pvReplays").checked, sound: $("#pvSound").checked, voices: $("#pvVoices").checked };
    try { localStorage.setItem("kit.preview", JSON.stringify(pvPrefs)); } catch { /* private window: not remembered */ }
    $("#pv").src = previewUrl();
  }
  if (el.id === "fov") send("viewer", { fov: Number(el.value) });
  if (el.id === "camZ") send("viewer", { z: Number(el.value) });
  // a changed limit is shown straight away: the cameras sit at it for a few seconds
  if (el.id === "pitchUp") send("viewer", { pitchUp: Number(el.value), pitchHold: "up", holdMs: 4000 });
  if (el.id === "pitchDown") send("viewer", { pitchDown: Number(el.value), pitchHold: "down", holdMs: 4000 });
  if (el.id === "quality") send("viewer", { quality: el.value });
  if (el.id === "distortion") send("viewer", { distortion: el.checked });
  if (el.id === "output") send("viewer", { output: Number(el.value) });
  if (el.id === "renderScale" || el.id === "maxFps") send("viewer", { renderScale: Number($("#renderScale").value), maxFps: Number($("#maxFps").value) });
});
document.addEventListener("focusout", () => setTimeout(() => S && !editing() && render(), 0));

// ---------------------------------------------------------------- replay playlist
let clockOffset = 0;
function renderPlaylist() {
  const pl = S.playlist;
  if (!pl) return;
  clockOffset = S.now - Date.now();
  if (document.activeElement?.id !== "plMode") $("#plMode").value = pl.mode;
  $("#plFollow").checked = pl.followTeams !== false;
  const sc = pl.scope ?? { kind: "none", names: [], out: [] };
  const out = new Set((sc.out ?? []).map((n) => n.toLowerCase())), played = new Set(pl.played ?? []);
  const follow = pl.followTeams !== false;
  // what is in the break mix right now: your own replays, and those of teams still in the bracket
  const inMix = (it) => !it.team || (follow && !out.has(it.team.toLowerCase()));
  const mix = pl.items.filter(inMix), seen = mix.filter((x) => played.has(x.id)).length;
  const turns = mix.length ? ` ${seen} of ${mix.length} in the mix have had their turn${seen === mix.length ? " (they all start over with the next one)" : ""}.` : "";
  $("#plScope").textContent = (sc.kind === "lineup" ? `Getting Ready: playing a replay of someone about to play (${(sc.names ?? []).join(", ")}). It does not count as played.`
    : sc.kind === "teams" ? `Getting Ready: nobody in the lineups has a replay, so one of their teams' (${(sc.names ?? []).join(" and ")}). It does not count as played.`
    : sc.kind === "mix" ? "Playing the break mix in random order: your own replays and those of every team still in the bracket."
    : sc.kind === "special" ? `Playing your own list${follow ? " (no team that is still in has a replay)" : ""}.`
    : sc.kind === "all" ? "Every team is out and your own list is empty: playing every team's replays in random order."
    : "Nothing to play yet.") + (sc.kind === "none" ? "" : turns);
  $("#plReset").disabled = !played.size;
  const cur = pl.items.find((x) => x.id === pl.current?.id);
  const name = (it) => (it.info?.song ? esc(it.info.song) : esc(it.ref));
  const tag = (it) => (it.team ? `<span class="pl-team" title="A replay this team's player chose on BSCompStats (Teams page). It is removed there.">${esc(it.team)}</span> ` : `<span class="pl-team own" title="From your own list: always in the break mix">Yours</span> `)
    + (it.team && out.has(it.team.toLowerCase()) ? `<span class="pl-mark out" title="${esc(it.team)} is out of the bracket: left out of the break mix">Knocked out</span> ` : "")
    + (played.has(it.id) ? `<span class="pl-mark" title="Has had its turn in a break. It plays again once everything in the mix has">Played</span> ` : "");
  const sub = (it) => it.error ? `<span class="err">${esc(it.error)}</span>` : !it.info ? "looking it up…" :
    [it.info.player && `played by ${esc(it.info.player)}`, it.info.difficulty, it.info.stars ? `★ ${it.info.stars.toFixed(2)}` : "",
      it.info.acc ? `${(it.info.acc * 100).toFixed(2)}%` : "", it.info.duration ? fmt(it.info.duration) : ""].filter(Boolean).join(" · ");
  $("#plNow").innerHTML = cur
    ? `<img src="${esc(cur.info?.cover ?? "")}" alt=""><div class="t"><div class="muted" id="plWhat"></div><b>${name(cur)}</b><div class="muted">${sub(cur)}</div>
        <div class="pl-bar"><i id="plBar"></i></div></div>`
    : `<div class="muted">${pl.items.length ? "Starts when a scene with the big box (Starting Soon, Intermission, Be Right Back) is on." : "The playlist is empty. Add replay links below."}</div>`;
  $("#plList").innerHTML = pl.items.length ? pl.items.map((it, i) => `<div class="pl-item ${it.id === pl.current?.id ? "on" : ""} ${inMix(it) ? "" : "left-out"}">
      <span class="n">${i + 1}</span><img src="${esc(it.info?.cover ?? "")}" alt="">
      <div class="t">${tag(it)}${name(it)}<br><small>${sub(it)}</small></div>
      <button data-pl="play" data-id="${it.id}" title="Play this one now">▶</button><button data-pl="up" data-id="${it.id}" title="Move up" ${i ? "" : "disabled"}>↑</button>
      <button data-pl="down" data-id="${it.id}" title="Move down" ${i < pl.items.length - 1 ? "" : "disabled"}>↓</button><button data-pl="remove" data-id="${it.id}" title="${it.team ? "A team's replay: take it off on the site's Teams page" : "Remove"}" ${it.team ? "disabled" : ""}>✕</button></div>`).join("")
    : `<div class="pl-empty">No replays yet</div>`;
  tickPlaylist();
}
// the song clock, between server updates
function tickPlaylist() {
  const c = S?.playlist?.current;
  if (!c) { $("#plState").textContent = ""; return; }
  const now = Date.now() + clockOffset;
  const pos = c.pausedAt ?? (c.startAt == null ? null : (now - c.startAt) / 1000);
  const what = pos === null || pos < 0 ? "Up next (the card is on, the replay is loading)" : c.pausedAt !== null ? "Paused: no replay scene on stream" : "Now playing";
  $("#plState").textContent = what;
  if ($("#plWhat")) $("#plWhat").textContent = pos !== null && pos >= 0 ? `${fmt(pos)} / ${c.duration ? fmt(c.duration) : "?"}` : "";
  if ($("#plBar")) $("#plBar").style.width = `${c.duration && pos > 0 ? Math.min(100, (pos / c.duration) * 100) : 0}%`;
}
setInterval(tickPlaylist, 500);
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// ---------------------------------------------------------------- whiteboard
// What is drawn here goes to the server a few points at a time and from there to the stream and to every other open
// panel. This panel draws its own strokes itself, at once (it does not wait to hear them back), and other people's
// as they arrive.
const BOARD_COLORS = ["#f2ead8", "#ffd23f", "#ff5a6e", "#b3233f", "#5ee0a0", "#4db8ff", "#c9a0ff", "#111111"];
const padCanvas = $("#boardPad"), pad = makeBoard(padCanvas), mine = new Set();
const pen = { color: BOARD_COLORS[0], width: 10, erase: false };
$("#boardColors").innerHTML = BOARD_COLORS.map((c) => `<button class="swatch" data-board-color="${c}" style="background:${c}" title="Draw in this colour" aria-label="Colour ${c}"></button>`).join(" ");
function boardTools() {
  for (const b of document.querySelectorAll("[data-board-color]")) b.classList.toggle("on", !pen.erase && b.dataset.boardColor === pen.color);
  for (const b of document.querySelectorAll("[data-board-size]")) b.classList.toggle("on", Number(b.dataset.boardSize) === pen.width);
  $("#boardEraser").classList.toggle("on", pen.erase);
}
boardTools();
function boardSet(m) {
  const b = m.box ?? { width: 1140, height: 600 };
  $(".board-pad").style.aspectRatio = `${b.width} / ${b.height}`;
  if (padCanvas.width !== b.width || padCanvas.height !== b.height) { padCanvas.width = b.width; padCanvas.height = b.height; }
  pad.set(m.strokes);
  mine.clear();
  if (document.activeElement?.id !== "boardOpen") $("#boardOpen").checked = !!m.open;
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.boardColor) { pen.color = t.dataset.boardColor; pen.erase = false; boardTools(); }
  if (t.dataset.boardSize) { pen.width = Number(t.dataset.boardSize); boardTools(); }
  if (t.id === "boardEraser") { pen.erase = !pen.erase; boardTools(); }
  if (t.id === "boardUndo") send("board", { op: "undo" });
  if (t.id === "boardClear") ask("Wipe the whole whiteboard? This cannot be undone.", "Clear board").then((yes) => yes && send("board", { op: "clear" }));
});
$("#boardOpen").addEventListener("change", (e) => send("board", { op: "open", on: e.target.checked }));
let drawing = null;       // the stroke under the pointer: { id, unsent: [x, y, …], timer }
const padPoint = (e) => { const r = padCanvas.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))].map((v) => Math.round(v * 10000) / 10000); };
const flushStroke = () => { if (drawing?.unsent.length) { send("board", { op: "append", id: drawing.id, points: drawing.unsent }); drawing.unsent = []; } };
padCanvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 && e.pointerType === "mouse") return;
  e.preventDefault();
  padCanvas.setPointerCapture(e.pointerId);
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, p = padPoint(e);
  // an eraser is wider than the pen it replaces: rubbing out with a thin line is fiddly
  const stroke = { id, color: pen.color, width: pen.erase ? pen.width * 3 : pen.width, ...(pen.erase ? { erase: true } : {}), points: p };
  mine.add(id);
  pad.add(stroke);
  send("board", { op: "stroke", stroke });
  drawing = { id, unsent: [], last: p, timer: setInterval(flushStroke, 45) };
});
padCanvas.addEventListener("pointermove", (e) => {
  if (!drawing) return;
  // every point the device reported since the last frame, not only the latest: a fast line stays a curve
  for (const ev of e.getCoalescedEvents?.() ?? [e]) {
    const p = padPoint(ev);
    if (Math.hypot(p[0] - drawing.last[0], p[1] - drawing.last[1]) < 0.0015) continue;
    drawing.last = p;
    drawing.unsent.push(...p);
    pad.append(drawing.id, p);
  }
});
const endStroke = () => { if (!drawing) return; clearInterval(drawing.timer); flushStroke(); drawing = null; };
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) padCanvas.addEventListener(type, endStroke);

// ---------------------------------------------------------------- the players' voice channel
// Who is deafened while they play. Rows are rebuilt only when something in them changed, and never while one of
// their lists is open (rebuilding would close it under the mouse).
let roomKey = "";
function renderRoom(dc) {
  const r = dc.room ?? { players: [], members: [] };
  if (document.activeElement?.id !== "roomChannel") {
    $("#roomChannel").innerHTML = `<option value="">None: nobody is deafened</option>`
      + dc.channels.map((c) => `<option value="${esc(c.id)}" ${c.id === r.chosen ? "selected" : ""}>${esc(c.name)} · ${esc(c.guild)} (${c.people} in it)</option>`).join("")
      + (r.chosen && !dc.channels.some((c) => c.id === r.chosen) ? `<option value="${esc(r.chosen)}" selected>A channel the bot cannot see now</option>` : "");
  }
  $("#roomDeafen").checked = !!r.on;
  const here = new Map((r.members ?? []).map((m) => [m.id, m]));
  const playing = new Set((r.playing?.players ?? []).map((p) => p.id));
  const live = r.line && r.fresh;
  const warn = [];
  if (r.chosen && r.on) {
    if (!live) warn.push("The Discord bot is not connected to the overlay: nobody is being deafened.");
    else if (r.channelId !== r.chosen) warn.push("The bot cannot see this channel: nobody in it can be deafened.");
    else if (!r.may) warn.push("The bot may not deafen in this channel. Give its role the Deafen Members permission in Discord (server settings, or this channel's permissions).");
    if (r.error) warn.push(`The bot says: ${r.error}`);
    const away = (r.owed ?? []).filter((id) => !here.has(id));
    if (away.length) warn.push(`${away.length} player${away.length > 1 ? "s" : ""} left this channel while deafened. The bot undeafens them the moment they are in a voice channel again.`);
    const unset = (r.players ?? []).filter((p) => !p.discordId);
    if (unset.length && (r.players ?? []).length) warn.push(`No Discord account set for ${unset.map((p) => p.name).join(", ")}: they will not be deafened.`);
  }
  $("#roomWarn").textContent = warn.join("\n");
  const deafNow = (r.members ?? []).filter((m) => m.deaf).length;
  $("#roomState").textContent = !r.chosen ? "off" : !r.on ? "deafening switched off" : !live ? "bot not connected" : playing.size ? `song playing · ${deafNow} deafened` : "ready";
  $("#roomState").style.color = r.chosen && r.on && live && !warn.length ? "#7be0a0" : "";
  $("#roomRelease").disabled = !live;
  const key = JSON.stringify([r.chosen, r.on, live, r.players, r.members, [...playing]]);
  if (key === roomKey || $("#roomPlayers").contains(document.activeElement)) return;
  roomKey = key;
  const row = (p) => {
    const m = here.get(p.discordId);
    const state = !p.discordId ? `<small class="err">no account set</small>`
      : !m ? `<small>not in the channel</small>`
      : m.deaf ? `<small style="color:#ffb86b">deafened${playing.has(p.id) ? " (playing)" : ""}</small>` : `<small style="color:#7be0a0">in the channel</small>`;
    const options = `<option value="" ${!p.discordId ? "selected" : ""}>Nobody (never deafened)</option>`
      + (p.site ? `<option value="site" ${p.from === "site" ? "selected" : ""}>Their site sign-in${here.get(p.site) ? `: ${esc(here.get(p.site).name)}` : ""}</option>` : "")
      + (r.members ?? []).filter((x) => x.id !== p.site || p.from !== "site").map((x) => `<option value="${esc(x.id)}" ${p.from === "panel" && x.id === p.discordId ? "selected" : ""}>${esc(x.name)} ${esc(x.handle)}</option>`).join("")
      + (p.from === "panel" && p.discordId && !here.has(p.discordId) ? `<option value="${esc(p.discordId)}" selected>The account picked before (not in the channel)</option>` : "");
    return `<div class="who">${m?.avatar ? `<img src="${esc(m.avatar)}" alt="">` : `<span class="noimg"></span>`}<span class="n">${esc(p.name)} <small>${esc(p.team)}</small> ${state}</span>
      <select data-room-player="${esc(p.id)}" title="Which Discord account is ${esc(p.name)}" style="flex:0 1 13em;min-width:0">${options}</select>
      <button data-room-test="${esc(p.discordId)}" ${p.discordId && m && live ? "" : "disabled"} title="Deafen ${esc(p.name)} for 4 seconds, then undeafen: shows that the bot may. Tell them first">Test</button></div>`;
  };
  $("#roomPlayers").innerHTML = !r.chosen ? "" : (r.players ?? []).length ? r.players.map(row).join("")
    : `<div class="muted">No match is being followed, so there are no players to list yet.</div>`;
}

// ---------------------------------------------------------------- the caster bot's sign of life
// It says hello every 8 s. The line by the card's title is worked out here, on a clock, so that it goes stale by
// itself when the bot stops (nothing arrives to say that it has).
function botState() {
  const dc = S?.discord;
  if (!dc) return;
  const ago = dc.seenAt ? Math.round((Date.now() + clockOffset - dc.seenAt) / 1000) : null;
  const el = $("#botState");
  el.textContent = ago === null ? "caster bot not connected" : ago < 25 ? `${dc.bot || "caster bot"} connected` : `caster bot not heard from for ${ago < 120 ? `${ago} s` : `${Math.round(ago / 60)} min`}`;
  el.style.color = ago !== null && ago < 25 ? "#7be0a0" : "";
}
setInterval(botState, 5000);

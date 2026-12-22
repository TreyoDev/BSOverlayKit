// The casters (from the Discord voice channel, or typed in), and the players' channel where the bot deafens them.
import { $, $$, P, busy, cur, esc, now, on, send, tick } from "./core.js";

on("state", () => {
  const sh = cur(), dc = P.S.discord ?? { channels: [], people: [] }, fromDiscord = sh.castersFrom === "discord";
  for (const b of $$("#castersFrom button")) b.classList.toggle("on", (b.dataset.from === "discord") === fromDiscord);
  $("#discordBox").hidden = !fromDiscord;
  $("#casters").hidden = fromDiscord;
  botState();
  if (!busy($("#discordChannel"))) {
    const following = dc.channels.find((c) => c.id === dc.following);
    $("#discordChannel").innerHTML = `<option value="">${following && !dc.chosen ? `The one in the bot's settings: ${esc(following.name)}` : "None picked: the bot joins no channel"}</option>`
      + dc.channels.map((c) => `<option value="${esc(c.id)}" ${c.id === dc.chosen ? "selected" : ""}>${esc(c.name)} · ${esc(c.guild)} (${c.people} in it)</option>`).join("")
      + (dc.chosen && !dc.channels.some((c) => c.id === dc.chosen) ? `<option value="${esc(dc.chosen)}" selected>A channel the bot cannot see now</option>` : "");
  }
  $("#discordPeople").innerHTML = dc.people.length
    ? dc.people.map((c) => `<div class="who ${c.hidden ? "off" : ""}">${c.avatar ? `<img src="${esc(c.avatar)}" alt="">` : `<span class="noimg"></span>`}<span class="n">${esc(c.name)} <small>${esc(c.handle)}</small></span>
        <label class="switch" title="Off: they stay in the channel but are not shown or heard as a caster"><input type="checkbox" data-discord-show="${esc(c.id)}" ${c.hidden ? "" : "checked"}> On stream</label></div>`).join("")
    : `<p class="empty">${dc.seenAt ? "Nobody is in the channel." : "The caster bot is not running."}</p>`;
  // always four places (the scene holds up to four); not rebuilt while one is being typed in
  if (!fromDiscord && !$("#casters").contains(document.activeElement)) $("#casters").innerHTML = [...sh.casters, {}, {}, {}, {}].slice(0, Math.max(4, sh.casters.length)).map((c, i) => `<div class="caster">
      <input data-c="${i}" data-k="name" value="${esc(c.name ?? "")}" placeholder="Caster ${i + 1}" aria-label="Caster ${i + 1} name">
      <input data-c="${i}" data-k="handle" value="${esc(c.handle ?? "")}" placeholder="@handle" aria-label="Caster ${i + 1} handle">
      <input data-c="${i}" data-k="avatar" value="${esc(c.avatar ?? "")}" placeholder="Picture link" aria-label="Caster ${i + 1} picture"></div>`).join("");
  renderRoom(dc);
});

document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.from) send("castersFrom", { from: t.dataset.from });
  if (t.id === "roomRelease") send("discordRelease");
  if (t.dataset.roomTest) send("discordDeafenTest", { id: t.dataset.roomTest });
});
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.c !== undefined) {
    const rows = {};
    for (const i of $$("#casters input[data-c]")) (rows[i.dataset.c] ??= {})[i.dataset.k] = i.value.trim();
    send("casters", { casters: Object.values(rows).filter((c) => c.name || c.handle || c.avatar) });
  }
  if (el.id === "discordChannel") send("discordChannel", { channelId: el.value });
  if (el.dataset.discordShow) send("discordHide", { id: el.dataset.discordShow, hidden: !el.checked });
  if (el.id === "roomChannel") send("discordRoom", { channelId: el.value });
  if (el.id === "roomDeafen") send("discordDeafen", { on: el.checked });
  if (el.dataset.roomPlayer) { send("discordPlayer", { playerId: el.dataset.roomPlayer, discordId: el.value === "site" ? null : el.value }); el.blur(); }
});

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
  $("#roomState").classList.toggle("good", !!(r.chosen && r.on && live && !warn.length));
  $("#roomRelease").disabled = !live;
  const key = JSON.stringify([r.chosen, r.on, live, r.players, r.members, [...playing]]);
  if (key === roomKey || $("#roomPlayers").contains(document.activeElement)) return;
  roomKey = key;
  const row = (p) => {
    const m = here.get(p.discordId);
    const state = !p.discordId ? `<small class="err">no account set</small>`
      : !m ? `<small>not in the channel</small>`
      : m.deaf ? `<small class="warn">deafened${playing.has(p.id) ? " (playing)" : ""}</small>` : `<small class="good">in the channel</small>`;
    const options = `<option value="" ${!p.discordId ? "selected" : ""}>Nobody (never deafened)</option>`
      + (p.site ? `<option value="site" ${p.from === "site" ? "selected" : ""}>Their site sign-in${here.get(p.site) ? `: ${esc(here.get(p.site).name)}` : ""}</option>` : "")
      + (r.members ?? []).filter((x) => x.id !== p.site || p.from !== "site").map((x) => `<option value="${esc(x.id)}" ${p.from === "panel" && x.id === p.discordId ? "selected" : ""}>${esc(x.name)} ${esc(x.handle)}</option>`).join("")
      + (p.from === "panel" && p.discordId && !here.has(p.discordId) ? `<option value="${esc(p.discordId)}" selected>The account picked before (not in the channel)</option>` : "");
    return `<div class="who">${m?.avatar ? `<img src="${esc(m.avatar)}" alt="">` : `<span class="noimg"></span>`}<span class="n">${esc(p.name)} <small>${esc(p.team)}</small> ${state}</span>
      <select data-room-player="${esc(p.id)}" title="Which Discord account is ${esc(p.name)}">${options}</select>
      <button data-room-test="${esc(p.discordId)}" ${p.discordId && m && live ? "" : "disabled"} title="Deafen ${esc(p.name)} for 4 seconds, then undeafen: shows that the bot may. Tell them first">Test</button></div>`;
  };
  $("#roomPlayers").innerHTML = !r.chosen ? "" : (r.players ?? []).length ? r.players.map(row).join("")
    : `<div class="muted">No match is being followed, so there are no players to list yet.</div>`;
}

// ---------------------------------------------------------------- the caster bot's sign of life
// It says hello every 8 s. The line by the card's title is worked out here, on a clock, so that it goes stale by
// itself when the bot stops (nothing arrives to say that it has).
function botState() {
  const dc = P.S?.discord;
  if (!dc) return;
  const ago = dc.seenAt ? Math.round((now() - dc.seenAt) / 1000) : null;
  const el = $("#botState");
  el.textContent = ago === null ? "caster bot not connected" : ago < 25 ? `${dc.bot || "caster bot"} connected` : `caster bot not heard from for ${ago < 120 ? `${ago} s` : `${Math.round(ago / 60)} min`}`;
  el.classList.toggle("good", ago !== null && ago < 25);
}
setInterval(botState, 5000);

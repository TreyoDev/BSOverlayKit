// The mixer: music, hitsounds, each scene's own level, and the casters' voices. Acts on what is on air, as you drag.
import { $, $$, P, busy, esc, on, send, slide } from "./core.js";

const row = (attrs, name, max, title = "") => `<label class="fader"><span title="${esc(title || name)}">${esc(name)}</span><input type="range" min="0" max="${max}" step="1" ${attrs}><output></output></label>`;
const set = (el, v) => { if (!busy(el)) el.value = Math.round(v * 100); el.nextElementSibling.textContent = `${el.value}%`; };

on("state", () => {
  const { S } = P, mix = S.show.mix ?? { music: 1, scenes: {} };
  // built when the lists change, not every time: rebuilding would drop a slider mid-drag
  const scenes = Object.entries(S.scenes).filter(([id]) => !S.soundScenes || S.soundScenes.includes(id));
  const heard = (S.discord?.people ?? []).filter((c) => !c.hidden);
  const key = JSON.stringify([scenes, heard.map((c) => [c.id, c.name])]);
  if ($("#mixer").dataset.for !== key) {
    $("#mixer").dataset.for = key;
    $("#mixMain").innerHTML = row(`data-mix="music"`, "Replay music", 100) + row(`data-mix="hits"`, "Hitsounds", 100);
    $("#mixScenes").innerHTML = scenes.map(([id, label]) => row(`data-mix-scene="${esc(id)}"`, label, 100)).join("");
    $("#mixPeople").innerHTML = row(`data-mix="voices"`, "All casters", 200) + heard.map((c) => row(`data-mix-person="${esc(c.id)}"`, c.name, 200, `${c.name} ${c.handle}`)).join("");
  }
  const level = { music: mix.music, hits: mix.hits ?? 1, voices: mix.voices ?? 1 };
  for (const el of $$("#mixer [data-mix]")) set(el, level[el.dataset.mix]);
  for (const el of $$("#mixer [data-mix-scene]")) { set(el, mix.scenes?.[el.dataset.mixScene] ?? 1); el.parentElement.classList.toggle("air", S.show.scene === el.dataset.mixScene); }
  for (const el of $$("#mixer [data-mix-person]")) set(el, mix.people?.[el.dataset.mixPerson] ?? 1);
  $("#mixVoicesOn").checked = mix.voicesOn !== false;
  const line = S.discord?.voice ?? {};
  $("#voicesHint").textContent = !S.discord?.seenAt ? "The caster bot is not running, so there are no voices to mix."
    : !line.bot ? "The bot is not connected to the overlay, so no voices arrive (its log says why)." : heard.length ? "" : "Nobody is in the voice channel.";
});
document.addEventListener("input", (e) => {
  const el = e.target, d = el.dataset ?? {};
  if (!d.mix && !d.mixScene && !d.mixPerson) return;
  el.nextElementSibling.textContent = `${el.value}%`;
  const v = Number(el.value) / 100;
  slide(`mix ${d.mix ?? ""} ${d.mixScene ?? ""} ${d.mixPerson ?? ""}`, () => send("mix", d.mix ? { [d.mix]: v } : d.mixPerson ? { person: d.mixPerson, level: v } : { scene: d.mixScene, level: v }));
});
$("#mixVoicesOn").addEventListener("change", (e) => send("mix", { voicesOn: e.target.checked }));

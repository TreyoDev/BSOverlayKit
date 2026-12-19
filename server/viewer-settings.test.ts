// What the overlay tells each replay viewer.   deno test server/viewer-settings.test.ts
import { assertEquals } from "jsr:@std/assert@1";
// @ts-ignore: a plain browser module (web/engine), no types
import { FIXED_VIEWER_SETTINGS, viewerSettings } from "../web/engine/viewer-settings.js";

const base = {
  cam: { lockPitch: true, pitchUp: 12, pitchDown: 12 }, colours: { customColors: false, preferReplayColors: true },
  fov: 70, camZ: -0.55, hold: 0, scale: 1, quality: "medium", distortion: true, hsv: "",
};

Deno.test("trails are off in every replay the overlay shows: live players' boxes and the playlist alike", () => {
  assertEquals(FIXED_VIEWER_SETTINGS.showSaberTrails, false);
  for (const colours of [base.colours, { customColors: true, preferReplayColors: false, leftColor: "#ff0000", rightColor: "#0000ff" }]) {
    for (const hsv of ["", '{"majorVersion":3,"minorVersion":3,"patchVersion":3,"judgments":[]}']) {
      assertEquals(viewerSettings({ ...base, colours, hsv }).showSaberTrails, false);
    }
  }
  // nothing passed in turns them back on
  assertEquals(viewerSettings({ ...base, colours: { showSaberTrails: true } }).showSaberTrails, false);
});

Deno.test("the hit-score config replaces each replay's own only when one is set", () => {
  const off = viewerSettings(base);
  assertEquals(["overrideHsvProfile", "hsvProfile"].filter((k) => k in off), []);
  const text = clubHsvText();
  const on = viewerSettings({ ...base, hsv: text });
  assertEquals([on.overrideHsvProfile, on.preferReplayHsvProfile, on.hsvProfile], [true, false, text]);
});

Deno.test("the club's hit-score config is the 3.3.3 one from MSU_HSV.json, and small enough for the viewer", () => {
  const text = clubHsvText();
  const cfg = JSON.parse(text);
  assertEquals([cfg.majorVersion, cfg.minorVersion, cfg.patchVersion], [3, 3, 3]);
  // ChroViewer refuses a profile over 32 KiB (MAX_HSV_PROFILE_BYTES)
  assertEquals(new TextEncoder().encode(text).length <= 32 * 1024, true);
});

/** design/msu/MSU-HSV.json, the file overlay.yaml's `hsv:` names. */
function clubHsvText(): string {
  const yaml = Deno.readTextFileSync(new URL("../overlay.yaml", import.meta.url));
  const path = /^hsv:\s*(\S+)/m.exec(yaml)?.[1];
  assertEquals(path, "msu/MSU-HSV.json");
  return Deno.readTextFileSync(new URL(`../design/${path}`, import.meta.url));
}

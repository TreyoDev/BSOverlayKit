// The settings the overlay sends each replay viewer it runs (ChroViewer's `msu:settings` message): live players'
// boxes and the break playlist alike. Kept apart from overlay.js so the page and its test build the same thing.
// Test: deno test server/viewer-settings.test.ts

/** Always the same on stream, whatever the panel or a replay says. */
export const FIXED_VIEWER_SETTINGS = Object.freeze({
  // No saber trails in the overlay's replays (asked 2026-12: they clutter the small boxes).
  showSaberTrails: false,
  // The map's own environment, not the one each player had chosen in their game (asked 2026-12-19).
  preferReplayEnvironment: false,
  // No fog: it washed the far end of maps out into the glow (Cosmic Blaster, asked 2026-12-20).
  fog: false,
});

/**
 * One viewer's settings from the panel's camera card and what is shown in its hole.
 * `colours`: the saber/environment colour settings (a lineup player's own, or the replay's).
 * `hsv`: the hit-score config's text (overlay.yaml `hsv:`), "" to let each replay keep its own.
 */
export function viewerSettings({ cam, colours, fov, camZ, hold, scale, quality, distortion, hsv }) {
  return {
    ...colours,
    replayCameraFov: fov,
    replayCameraDepthOffset: camZ,
    replayCameraLockPitch: !!cam.lockPitch,
    replayCameraPitchUp: Number(cam.pitchUp) || 0,
    replayCameraPitchDown: Number(cam.pitchDown) || 0,
    replayCameraPitchHold: cam.lockPitch ? hold : 0,
    renderScale: scale,
    graphicsQuality: quality,
    screenDisplacementEffects: !!distortion,
    // our own hit-score look (overlay.yaml `hsv:`) instead of whatever each replay was recorded with
    ...(hsv ? { overrideHsvProfile: true, preferReplayHsvProfile: false, hsvProfile: hsv } : {}),
    ...FIXED_VIEWER_SETTINGS,
  };
}

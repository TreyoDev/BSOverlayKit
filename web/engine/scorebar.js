// The score bar's arithmetic, apart from bind.js (no imports) so the server's tests can load it:
//   deno test server/scorebar.test.ts

/**
 * What a tugbar follows, as a share of the bar (-1 .. 1). A number is an accuracy lead (`diff`): the whole bar is 100 %.
 * The score bar's `bar` ({ points, lead, full }, server/model.ts `scoreBar`) is a lead in its own units out of `full`
 * (match points: a side whose every player hit the perfect accuracy), so its scale reads in points.
 */
export function tugValue(v) {
  if (v && typeof v === "object") {
    const full = Number(v.full) > 0 ? Number(v.full) : 1;
    return { raw: Number(v.lead) / full, full, points: !!v.points };
  }
  return { raw: Number(v), full: 1, points: false };
}

/** A scale mark in points: two significant figures at most ("2", "0.4", "13", "130"). */
export function tugPoints(x) {
  return String(Number(x.toPrecision(2)));
}

/** Filter `gap`: a difference of two accuracies as percentage points, without its sign: 0.0042 -> "0.42%". */
export function fmtGap(v) {
  return typeof v === "number" ? (Math.abs(v) * 100).toFixed(2) + "%" : "";
}

/** Filter `pts`: match points, 77.584 -> "77.58" ("—" before there are any). */
export function fmtPoints(v, d = "2") {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(Number(d)) : "—";
}

/** Filter `lead`: the score bar's lead (`bar`) without its sign, in what the bar counts: points ("3.21") or accuracy ("0.42%"). */
export function fmtLead(v) {
  if (v && typeof v === "object") return v.points ? Math.abs(Number(v.lead) || 0).toFixed(2) : fmtGap(Number(v.lead) || 0);
  return fmtGap(v);
}

// The score bar's numbers and the match points behind them.   deno test server/scorebar.test.ts
import { assert, assertAlmostEquals, assertEquals } from "jsr:@std/assert@1";
import { blankSide, curvePoints, rawCurve, scoreBar, sideFigures, sidePoints, type OverlayData } from "./model.ts";
// @ts-ignore: a plain browser module (web/engine), no types
import { fmtLead, fmtPoints, tugPoints, tugValue } from "../web/engine/scorebar.js";

const assertNotAlmostEquals = (a: number, b: number, tol: number) => assert(Math.abs(a - b) > tol, `${a} is within ${tol} of ${b}`);
const curve = { padding: 0.03, slope: 80, perfectPoints: 100 };   // BSCompStats' default curve
const points = { scoring: "points" as const, curve, perfectAcc: 0.97 };

Deno.test("0% is worth 0 points; the map's perfect accuracy is worth the perfect points (same curve as BSCompStats)", () => {
  assertEquals(curvePoints(0, 0.97, curve), 0);
  assertAlmostEquals(curvePoints(0.97, 0.97, curve)!, 100, 1e-9);
  // calculator.png: perfect 97.49 %, worth 10, showed 0.10 at 0 %
  assertEquals(curvePoints(0, 0.9749, { ...curve, perfectPoints: 10 }), 0);
  // BSCompStats' hand-worked figure (packages/core/src/match/points.test.ts): Brown Eyes, perfect 99.5 %
  assertAlmostEquals(curvePoints(370_000 / 398_469, 0.995, curve)!, 77.5844, 1e-3);
  assertEquals(curvePoints(0.9, null, curve), null);
});

Deno.test("a side's match points are the mean of its players' own points, as BSCompStats gives them", () => {
  const fig = sideFigures([0.98, 0.8], points);
  const own = [curvePoints(0.98, 0.97, curve)!, curvePoints(0.8, 0.97, curve)!];
  assertAlmostEquals(fig.each[0]!, own[0], 1e-9);
  assertAlmostEquals(fig.each[1]!, own[1], 1e-9);
  assertAlmostEquals(fig.matchPoints!, (own[0] + own[1]) / 2, 1e-9);
  // not the average accuracy turned into points
  assertNotAlmostEquals(fig.matchPoints!, curvePoints(0.89, 0.97, curve)!, 1e-3);
  // the side's accuracy is the one that earns those mean points: what the map is decided on
  assertAlmostEquals(rawCurve(fig.acc!, curve), (rawCurve(0.98, curve) + rawCurve(0.8, curve)) / 2, 1e-6);
  assertAlmostEquals(curvePoints(fig.acc!, 0.97, curve)!, fig.matchPoints!, 1e-6);
});

Deno.test("a player with no accuracy yet is left out of the mean; a side with none has no points", () => {
  const fig = sideFigures([0.95, null], points);
  assertEquals(fig.each[1], null);
  assertAlmostEquals(fig.matchPoints!, curvePoints(0.95, 0.97, curve)!, 1e-9);
  assertEquals(sideFigures([null, null], points).matchPoints, null);
  assertEquals(sidePoints([]), null);
});

Deno.test("a match scored on accuracy has no points, and the plain mean accuracy", () => {
  const fig = sideFigures([0.98, 0.8], { scoring: "accuracy", curve: null, perfectAcc: 0.97 });
  assertEquals(fig.matchPoints, null);
  assertEquals(fig.each, [null, null]);
  assertAlmostEquals(fig.acc!, 0.89, 1e-12);
});

Deno.test("the bar points at the side the site gives the map to, also when the sides have different numbers of scores", () => {
  // two players at 90 % against one at 95 %: the one wins the map (the higher mean), though the two have more points in total
  const two = sideFigures([0.9, 0.9], points), one = sideFigures([0.95], points);
  assert(two.each[0]! + two.each[1]! > one.each[0]!, "the two have more points added up");
  assert(two.matchPoints! < one.matchPoints!, "and fewer as the site counts them");
  const bar = scoreBar({ diff: two.acc! - one.acc! });
  assertEquals([bar.points, bar.full], [false, 1]);
  assert(bar.lead < 0, "the bar is on the single player's side");
  assertAlmostEquals(bar.lead, 0.9 - 0.95, 1e-9);     // in percentage terms: 5 points behind
  // the same sign as the difference in the site's points, whatever the accuracies
  for (const [a, b] of [[[0.99, 0.5], [0.93, 0.93]], [[0.97], [0.99, 0.6]], [[0.8, 0.8], [0.8, 0.8001]]] as number[][][]) {
    const fa = sideFigures(a, points), fb = sideFigures(b, points);
    assertEquals(Math.sign(scoreBar({ diff: fa.acc! - fb.acc! }).lead), Math.sign(fa.matchPoints! - fb.matchPoints!), `${a} v ${b}`);
  }
  assertEquals(scoreBar({ diff: 0.02 }), { points: false, lead: 0.02, full: 1 });
});

Deno.test("the bar engine reads a points bar in points and an accuracy lead as before", () => {
  assertEquals(tugValue(0.02), { raw: 0.02, full: 1, points: false });
  assertEquals(tugValue({ points: true, lead: 9.25, full: 200 }), { raw: 9.25 / 200, full: 200, points: true });
  assertEquals([0.01, 0.02, 0.04, 0.32, 1].map((s) => tugPoints(s * 200)), ["2", "4", "8", "64", "200"]);
  assertEquals(tugPoints(0.01 * 20), "0.2");
  assertEquals(fmtLead({ points: true, lead: -9.254, full: 200 }), "9.25");
  assertEquals(fmtLead({ points: false, lead: -0.0042, full: 1 }), "0.42%");
  assertEquals(fmtLead(0.0042), "0.42%");
  assertEquals(fmtPoints(180.456), "180.46");
  assertEquals(fmtPoints(null), "—");
});

// deno test -A server/sources/schedule.test.ts   The day's matches and a team's matches so far, from the site's lists.
import { assertEquals } from "jsr:@std/assert@1";
import { scheduleOf, soFar } from "./bscompstats.ts";
import { withClocks } from "../model.ts";

const now = 1_800_000_000_000, H = 3600_000;
const T = (id: string) => ({ id, name: id.toUpperCase() });
const slot = (key: string, section: string, round: number, a: string | null, b: string | null, match: unknown = null, winnerId: string | null = null) =>
  ({ key, section, round, position: 0, state: "", teamA: a && T(a), teamB: b && T(b), match, winnerId }) as never;
const match = (id: string, a: string, b: string, x: Record<string, unknown> = {}) => ({ id, name: `${a} v ${b}`, state: "PICKBAN", scheduledAt: null, winnerId: null, teamA: T(a), teamB: T(b), ...x });
const slots = [
  slot("w1", "W", 1, "x", "y", { id: "m1", state: "COMPLETE", a: 3, b: 1 }, "x"),
  slot("w2", "W", 1, "p", "q", { id: "m2", state: "PLAYING", a: 1, b: 0 }),
  slot("wf", "W", 2, "x", null), slot("l1", "L", 1, "y", null), slot("gf", "GF", 1, null, null),
];

Deno.test("done first, then live, then what is to come; rounds named; scores follow the match's own team order", () => {
  // m1's teams are the other way round on the site's match than in its bracket slot
  const rows = scheduleOf([match("m2", "p", "q", { state: "PLAYING" }), match("m1", "y", "x", { state: "COMPLETE", winnerId: "x" })], slots, "DOUBLE_ELIM", now);
  assertEquals(rows.map((r) => [r.label, r.a, r.b, r.state, r.aScore, r.bScore, r.winner]), [
    ["Winners Semifinal", "Y", "X", "done", 1, 3, "b"], ["Winners Semifinal", "P", "Q", "live", 1, 0, null],
    ["Winners Final", "X", "TBD", "upcoming", null, null, null], ["Losers Final", "Y", "TBD", "upcoming", null, null, null],
  ]);
});
Deno.test("a test match (no time, no bracket) and another day's match are left out; today's go by time", () => {
  const at = (h: number) => ({ scheduledAt: new Date(now + h * H).toISOString() });
  const rows = scheduleOf([match("scrim", "a", "b"), match("late", "a", "b", at(5)), match("soon", "c", "d", at(1)), match("nextweek", "e", "f", at(170))], [], undefined, now);
  assertEquals(rows.map((r) => r.id), ["soon", "late"]);
});
Deno.test("at most seven, the finished ones make room", () => {
  const ms = Array.from({ length: 10 }, (_, i) => match(`m${i}`, "a", "b", { scheduledAt: new Date(now + i * H).toISOString(), ...(i < 4 ? { state: "COMPLETE", winnerId: "a" } : {}) }));
  assertEquals(scheduleOf(ms, [], undefined, now).map((r) => r.id), ["m3", "m4", "m5", "m6", "m7", "m8", "m9"]);
});
Deno.test("a team's matches so far, seen from its own side", () => {
  assertEquals(soFar("y", slots), { path: [{ won: false, opponent: "X", people: [], score: "1-3" }], record: { won: 0, lost: 1 } });
  assertEquals(soFar("y", slots, new Map([["x", [{ name: "Xan", avatar: "" }]]])).path![0].people, [{ name: "Xan", avatar: "" }]);
  assertEquals(soFar("p", slots), { path: [], record: null });
});
Deno.test("a grand finalist's five matches come in the order they were played", () => {
  const won = (key: string, sec: string, round: number, a: string, b: string, w: string) => slot(key, sec, round, a, b, { id: key, state: "COMPLETE", a: 3, b: 0 }, w);
  const all = [won("lf", "L", 4, "z", "e", "z"), won("l1", "L", 1, "b", "z", "z"), won("q", "W", 1, "a", "z", "a"), won("l3", "L", 3, "z", "d", "z"), won("l2", "L", 2, "z", "c", "z")];
  assertEquals(soFar("z", all).path!.map((p) => `${p.won ? "beat" : "lost to"} ${p.opponent}`), ["lost to A", "beat B", "beat C", "beat D", "beat E"]);
  assertEquals(soFar("z", all).record, { won: 4, lost: 1 });
});

// MSU's winter bracket (8 teams, double elimination) with the times on the site's bracket slots
const winter = (t0: number, claimed: Record<string, number>) => {
  const E = (key: string, section: string, round: number, playOrder: number, h: number | null, a: string | null = null, b: string | null = null) =>
    ({ ...(slot(key, section, round, a, b) as object), playOrder, scheduledAt: h === null ? null : new Date(t0 + h * H).toISOString() }) as never;
  const at = (k: string) => claimed[k] ?? null, n = (k: string, d: number) => claimed[k] === undefined ? d : 1 + claimed[k] * 2;
  return [
    E("W1-1", "W", 1, n("W1-1", 1), at("W1-1"), "a", "b"), E("W1-2", "W", 1, n("W1-2", 2), at("W1-2"), "c", "d"), E("W1-3", "W", 1, n("W1-3", 3), at("W1-3"), "e", "f"), E("W1-4", "W", 1, n("W1-4", 4), at("W1-4"), "g", "h"),
    E("W2-1", "W", 2, 7, 3), E("W2-2", "W", 2, 8, 3.5), E("W3-1", "W", 3, 11, 25), E("L1-1", "L", 1, 5, 2), E("L1-2", "L", 1, 6, 2.5), E("L2-1", "L", 2, 9, 24), E("L2-2", "L", 2, 10, 24.5), E("L3-1", "L", 3, 12, 25.8), E("L4-1", "L", 4, 13, 26.7), E("GF", "GF", 1, 14, 27.5),
  ];
};
Deno.test("the first four go by the time they claimed; later matches show with their time before anyone is in them", () => {
  const rows = scheduleOf([], winter(now, { "W1-3": 0, "W1-1": 0.5, "W1-4": 1, "W1-2": 1.5 }), "DOUBLE_ELIM", now);
  assertEquals(rows.map((r) => [r.label, r.a]), [["Winners Quarterfinal", "E"], ["Winners Quarterfinal", "A"], ["Winners Quarterfinal", "G"], ["Winners Quarterfinal", "C"], ["Losers Round 1", "TBD"], ["Losers Round 1", "TBD"], ["Winners Semifinal", "TBD"]]);
});
Deno.test("nobody has claimed a time yet: the first round still comes first, and tomorrow's matches stay out", () => {
  const rows = scheduleOf([], winter(now, {}), "DOUBLE_ELIM", now);
  assertEquals(rows.slice(0, 5).map((r) => [r.a, r.time > 0]), [["A", false], ["C", false], ["E", false], ["G", false], ["TBD", true]]);
  assertEquals(rows.some((r) => r.time > now + 18 * H), false);
});
Deno.test("a match that was made keeps its slot's time", () => {
  const slots = [{ ...(slot("w1", "W", 1, "x", "y", { id: "m1", state: "PICKBAN", a: 0, b: 0 }) as object), scheduledAt: new Date(now + H).toISOString(), playOrder: 1 }] as never;
  assertEquals(scheduleOf([match("m1", "x", "y")], slots, "DOUBLE_ELIM", now).map((r) => r.time), [now + H]);
});
Deno.test("times are written in the show's zone and the others", () => {
  const time = Date.parse("2027-01-09T17:30:00-06:00");
  const [a, b] = withClocks([{ time }, { time: 0 }] as never, ["America/Chicago", "America/New_York", "America/Los_Angeles"]);
  assertEquals([a.clock, a.clocks, b.clock, b.clocks], ["5:30 PM CT", "6:30 PM ET · 3:30 PM PT", "", ""]);
});

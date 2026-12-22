// deno test -A server/sources/schedule.test.ts   The day's matches and a team's matches so far, from the site's lists.
import { assertEquals } from "jsr:@std/assert@1";
import { scheduleOf, soFar } from "./bscompstats.ts";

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

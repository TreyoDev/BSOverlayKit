// The playlist's rules for whose replay plays, and which have had their turn.   deno test server/playlist.test.ts
import { PlaylistControl, emptyPlaylist, whose, withSides } from "./playlist.ts";
import type { PlaylistItem } from "./model.ts";

// no lookups: every replay is 100 s long, known from the start
globalThis.fetch = () => Promise.resolve(new Response("{}", { status: 404 }));
const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };
const INFO = { source: "beatleader", song: "s", duration: 100 } as unknown as PlaylistItem["info"];

const TEAMS = [
  { name: "Alpha", replays: ["a1-x", "a1-y", "a2-x"], players: [{ name: "Ann", replays: ["a1-x", "a1-y"] }, { name: "Abe", replays: ["a2-x"] }] },
  { name: "Bravo", replays: ["b1-x", "b2-x"], players: [{ name: "Bea", replays: ["b1-x"] }, { name: "Bob", replays: ["b2-x"] }] },
  { name: "Charlie", replays: ["c1-x", "c1-y"], players: [{ name: "Cy", replays: ["c1-x", "c1-y"] }], out: true },
  { name: "Delta", replays: [], players: [] },
];
function make(own = ["caster-1", "caster-2"]) {
  const pc = new PlaylistControl(emptyPlaylist(), () => {});
  pc.add(own);
  pc.setTeams(TEAMS, null, false);
  for (const it of pc.p.items) it.info = INFO;
  return pc;
}
const cur = (pc: PlaylistControl) => pc.p.items.find((x) => x.id === pc.p.current?.id)!;
/** The current replay has been playing for `s` seconds. */
const playFor = (pc: PlaylistControl, s: number) => { pc.p.current!.duration = 100; pc.p.current!.startAt = Date.now() - s * 1000; pc.p.current!.pausedAt = null; };
const MIX = ["caster-1", "caster-2", "a1-x", "a1-y", "a2-x", "b1-x", "b2-x"];

Deno.test("the break mix is the panel's own replays and those of every team still in", () => {
  const pc = make();
  assert(pc.p.scope?.kind === "mix", `kind ${pc.p.scope?.kind}`);
  assert(JSON.stringify(pc.p.scope?.out) === '["Charlie"]', `out ${JSON.stringify(pc.p.scope?.out)}`);
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) { pc.next(); seen.add(cur(pc).ref); playFor(pc, 100); }
  assert([...seen].sort().join() === [...MIX].sort().join(), `played ${[...seen].sort()}`);
});

Deno.test("each replay has its turn before any has a second, then they all start over, never the same one twice running", () => {
  const pc = make();
  pc.next();
  for (let round = 0; round < 5; round++) {
    const order: string[] = [];
    for (let i = 0; i < MIX.length; i++) { order.push(cur(pc).ref); playFor(pc, 100); const was = cur(pc).ref; pc.next(); assert(cur(pc).ref !== was, "same replay twice running"); }
    assert(new Set(order).size === MIX.length, `round ${round}: a repeat before everything had a turn: ${order}`);
  }
});

Deno.test("a replay cut short keeps its turn; one played half way or more has had it", () => {
  const pc = make();
  pc.next(); const first = cur(pc); playFor(pc, 30); pc.next();
  assert(!pc.p.played!.includes(first.id), "30 of 100 s counted as played");
  const second = cur(pc); playFor(pc, 55); pc.next();
  assert(pc.p.played!.includes(second.id), "55 of 100 s did not count");
});

Deno.test("Getting Ready plays someone about to play, at once, and that never counts as a turn", () => {
  const pc = make();
  pc.next(); const inBreak = cur(pc); playFor(pc, 20);
  pc.setTeams(TEAMS, { teams: ["Alpha", "Bravo"], players: ["Abe", "Bea"] }, true);
  assert(pc.p.scope?.kind === "lineup", `kind ${pc.p.scope?.kind}`);
  assert(["a2-x", "b1-x"].includes(cur(pc).ref), `on Getting Ready: ${cur(pc).ref}`);
  assert(pc.p.current!.passing === true, "not marked as a glimpse");
  assert(!pc.p.played!.includes(inBreak.id), "the break's replay, cut at 20 s, counted");
  const glimpse = cur(pc); playFor(pc, 90);
  for (let i = 0; i < 6; i++) { pc.next(); assert(["a2-x", "b1-x"].includes(cur(pc).ref), "left the lineup"); playFor(pc, 90); }
  assert(!pc.p.played!.includes(glimpse.id) && pc.p.played!.length === 0, `glimpses counted: ${pc.p.played}`);
  // the match starts (no replay scene), then a break: a fresh replay from the mix, not the rest of the glimpse
  pc.setTeams(TEAMS, null, false);
  assert(pc.p.scope?.kind === "mix" && !pc.p.current!.passing, "back in the mix");
  assert(pc.p.played!.length === 0, "leaving Getting Ready counted the glimpse");
});

Deno.test("a lineup with no replays of its own: their teams'; teams with none: the mix goes on", () => {
  const pc = make();
  pc.setTeams(TEAMS, { teams: ["Alpha", "Bravo"], players: ["Nobody", "Else"] }, true);
  assert(pc.p.scope?.kind === "teams", `kind ${pc.p.scope?.kind}`);
  assert(["a1-x", "a1-y", "a2-x", "b1-x", "b2-x"].includes(cur(pc)?.ref ?? pc.p.items.find((x) => x.team === "Alpha")!.ref), "not theirs");
  pc.setTeams(TEAMS, { teams: ["Delta", "Echo"], players: ["Dee"] }, true);
  assert(pc.p.scope?.kind === "mix", `kind ${pc.p.scope?.kind}`);
});

Deno.test("a team that is knocked out leaves the mix; when it is back in (a result undone) it returns", () => {
  const pc = make();
  const without = TEAMS.map((t) => (t.name === "Bravo" ? { ...t, out: true } : t));
  pc.setTeams(without, null, false);
  for (let i = 0; i < 100; i++) { pc.next(); assert(cur(pc).team !== "Bravo" && cur(pc).team !== "Charlie", `knocked-out team played: ${cur(pc).ref}`); playFor(pc, 100); }
  pc.setTeams(TEAMS, null, false);
  const seen = new Set<string>(); for (let i = 0; i < 100; i++) { pc.next(); seen.add(cur(pc).ref); playFor(pc, 100); }
  assert(seen.has("b1-x") && seen.has("b2-x"), "did not return");
});

Deno.test("everyone out: your own list; that empty too: every team's; players' replays switched off: only your own", () => {
  const allOut = TEAMS.map((t) => ({ ...t, out: true }));
  let pc = make(); pc.setTeams(allOut, null, false);
  assert(pc.p.scope?.kind === "special", `kind ${pc.p.scope?.kind}`);
  pc = make([]); pc.setTeams(allOut, null, false);
  assert(pc.p.scope?.kind === "all", `kind ${pc.p.scope?.kind}`);
  pc = make(); pc.setFollowTeams(false);
  assert(pc.p.scope?.kind === "special", `kind ${pc.p.scope?.kind}`);
  pc.next(); const a = cur(pc).ref; pc.next(); const b = cur(pc).ref; pc.next();
  assert(a !== b && cur(pc).ref === a && a.startsWith("caster"), `order ${a} ${b} ${cur(pc).ref}`);
});

Deno.test("forgetting what has played, and a removed replay, leave no stale marks", () => {
  const pc = make();
  pc.next(); playFor(pc, 100); pc.next(); playFor(pc, 100); pc.next();
  assert(pc.p.played!.length === 2, `marks ${pc.p.played!.length}`);
  pc.resetPlayed(); assert(pc.p.played!.length === 0, "not forgotten");
  pc.next(); playFor(pc, 100); const gone = cur(pc); pc.next();
  pc.setTeams(TEAMS.filter((t) => t.name !== gone.team), null, false); pc.remove(gone.id);
  assert(!pc.p.played!.some((id) => !pc.p.items.some((x) => x.id === id)), "a mark for a replay that is gone");
});

Deno.test("a custom match's sides add no copies of replays the players' own teams already list", () => {
  // sides named for this match only, made of Alpha's Ann and Bravo's Bea, one with a replay no team lists
  const { teams, follow } = withSides(TEAMS, [{ name: "Alpha (2)", replays: ["a1-x", "a1-y"] }, { name: "Mixed", replays: ["b1-x", "guest-x"] }]);
  const pc = new PlaylistControl(emptyPlaylist(), () => {});
  pc.setTeams(teams, null, false);
  const refs = pc.p.items.map((x) => x.ref);
  assert(refs.length === new Set(refs).size, `copies: ${refs}`);
  assert(pc.p.items.find((x) => x.ref === "guest-x")?.team === "Mixed", "a replay only the side has is kept, under the side");
  assert(follow.join() === "Alpha (2),Alpha,Mixed,Bravo", `follow ${follow}`);
  // Getting Ready for that match: the lineup's own replays, found under their teams
  pc.setTeams(teams, { teams: follow.map((n) => n.toLowerCase()), players: ["ann", "bea"] }, false);
  assert(pc.p.scope?.kind === "lineup" && pc.p.scope.names.sort().join() === "Ann,Bea", `scope ${JSON.stringify(pc.p.scope)}`);
  // a side that is one of the teams changes nothing
  assert(withSides(TEAMS, [{ name: "alpha", replays: ["a1-x"] }]).teams.length === TEAMS.length, "a tournament team added twice");
});

// ---------------------------------------------------------------- inbox #47: one replay from every player before anyone gets a second
// Uneven numbers of replays: Pia five, Quinn two, Rae one; a team replay that names no player; a caster's own
// replay that BeatLeader says is Pia's; one nobody can be told for.
const UNEVEN = [
  { name: "Papa", replays: ["p1", "p2", "p3", "p4", "p5", "papa-team"], players: [{ name: "Pia", replays: ["p1", "p2", "p3", "p4", "p5"] }, { name: "Quinn", replays: [] }] },
  { name: "Quebec", replays: ["q1", "q2", "r1"], players: [{ name: "Quinn", replays: ["q1", "q2"] }, { name: "Rae", replays: ["r1"] }] },
];
function makeUneven() {
  const pc = new PlaylistControl(emptyPlaylist(), () => {});
  pc.add(["caster-pia", "caster-anon"]);
  pc.setTeams(UNEVEN, null, false);
  for (const it of pc.p.items) it.info = { ...INFO!, player: it.ref === "caster-pia" ? "PIA" : "" } as PlaylistItem["info"];
  return pc;
}
const ownerOf = (x: PlaylistItem) => whose(x);

Deno.test("whose replay it is: the tournament player, else the player BeatLeader names, else the replay itself", () => {
  const pc = makeUneven();
  const by = (ref: string) => ownerOf(pc.p.items.find((x) => x.ref === ref)!);
  assert(by("p1") === by("p5") && by("p1") === by("caster-pia"), "Pia's replays are not all hers");
  assert(by("q1") === by("q2") && by("q1") !== by("p1"), "Quinn");
  assert(by("papa-team") !== by("caster-anon") && by("papa-team").startsWith("replay:"), "replays nobody is named for");
});

Deno.test("every player has one on before anyone gets a second, and so on; a player out of replays sits out the rest of the round", () => {
  for (let trial = 0; trial < 50; trial++) {
    const pc = makeUneven();
    const counts = new Map<string, number>();
    for (const x of pc.p.items) counts.set(ownerOf(x), (counts.get(ownerOf(x)) ?? 0) + 1);
    const round = pc.p.items.length;     // one round: every replay once (12)
    pc.next();
    const turns = new Map<string, number>();
    const order: string[] = [];
    for (let i = 0; i < round; i++) {
      const who = ownerOf(cur(pc));
      const t = (turns.get(who) ?? 0) + 1;
      // this player's t-th: everyone with at least t-1 replays has had t-1 turns already
      for (const [o, n] of counts) if (o !== who && n >= t - 1) assert((turns.get(o) ?? 0) >= t - 1, `trial ${trial}: ${who} got turn ${t} before ${o} had ${t - 1}: ${order}`);
      turns.set(who, t);
      order.push(`${cur(pc).ref}`);
      playFor(pc, 100); pc.next();
    }
    assert(new Set(order).size === round, `trial ${trial}: a replay twice in one round: ${order}`);
    // the round's opening: one from each of the five (Pia, Quinn, Rae, the team's unnamed replay, the caster's anonymous one)
    const firstOwners = order.slice(0, counts.size).map((ref) => ownerOf(pc.p.items.find((x) => x.ref === ref)!));
    assert(new Set(firstOwners).size === counts.size, `trial ${trial}: a second before everyone had a first: ${order}`);
  }
});

Deno.test("still random: who goes first and in what order varies; the same player never twice running while anyone else can go", () => {
  const firsts = new Set<string>(), orders = new Set<string>();
  for (let trial = 0; trial < 200; trial++) {
    const pc = makeUneven();
    pc.next();
    firsts.add(ownerOf(cur(pc)));
    const seq: string[] = [];
    for (let i = 0; i < 30; i++) {
      const before = ownerOf(cur(pc));
      seq.push(cur(pc).ref); playFor(pc, 100); pc.next();
      // across a round's end too: only Pia has replays left late in a round, and that is the one exception
      const remaining = new Set(pc.p.items.filter((x) => !pc.p.played!.includes(x.id) && x.id !== pc.p.current!.id).map(ownerOf));
      if (ownerOf(cur(pc)) === before) assert(remaining.size <= 1 || [...remaining].every((o) => o === before), `same player twice running: ${seq}`);
    }
    orders.add(seq.slice(0, 6).join());
  }
  assert(firsts.size >= 5, `the first replay is not random enough: ${[...firsts]}`);
  assert(orders.size > 100, `orders repeat too often: ${orders.size} of 200 distinct`);
});

Deno.test("Getting Ready still plays someone about to play first, and takes turns among them", () => {
  const pc = makeUneven();
  pc.next(); playFor(pc, 10);
  pc.setTeams(UNEVEN, { teams: ["Papa", "Quebec"], players: ["Pia", "Rae"] }, true);
  assert(pc.p.scope?.kind === "lineup", `kind ${pc.p.scope?.kind}`);
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) { seen.push(ownerOf(cur(pc))); playFor(pc, 90); pc.next(); }
  assert(seen.every((o) => o === "player:pia" || o === "player:rae"), `left the lineup: ${seen}`);
  // Rae's single replay comes up between Pia's, not after all five of them
  for (let i = 1; i < seen.length; i++) assert(seen[i] !== seen[i - 1], `the same lineup player twice running: ${seen}`);
});

Deno.test("Getting Ready neither uses up nor wipes the break's turns: back in the break, those who had one wait for the rest", () => {
  let tested = 0;
  for (let trial = 0; trial < 100; trial++) {
    const pc = makeUneven();
    // the break, until Rae (one replay) and Quinn (two) have had every one of theirs on, while someone else still waits
    const lineup = ["player:quinn", "player:rae"];
    const usedUp = () => pc.p.items.filter((x) => lineup.includes(ownerOf(x))).every((x) => pc.p.played!.includes(x.id));
    pc.next();
    for (let i = 0; i < 6 && !usedUp(); i++) { playFor(pc, 100); pc.next(); }
    if (!usedUp()) continue;
    playFor(pc, 100);                                                   // the one on air finishes its turn too
    // Getting Ready with those two about to play: their replays have all had a break turn (exhausted), and far more
    // glimpses than they have replays (the switch credits the break's replay that was on, then the marks are taken)
    pc.setTeams(UNEVEN, { teams: ["Quebec"], players: ["Quinn", "Rae"] }, true);
    const marks = JSON.stringify([...pc.p.played!].sort());
    const waiting = new Set(pc.p.items.filter((x) => !pc.p.played!.includes(x.id)).map(ownerOf));
    if (!waiting.size) continue;
    tested++;
    for (let i = 0; i < 12; i++) { assert(lineup.includes(ownerOf(cur(pc))), `glimpse off the lineup: ${cur(pc).ref}`); playFor(pc, 100); pc.next(); }
    assert(JSON.stringify([...pc.p.played!].sort()) === marks, `trial ${trial}: Getting Ready changed the break's marks`);
    // back to the break: everyone still waiting for a turn this round goes before Quinn or Rae get another
    pc.setTeams(UNEVEN, null, true);
    const order: string[] = [];
    for (let i = 0; i < waiting.size; i++) { order.push(ownerOf(cur(pc))); playFor(pc, 100); pc.next(); }
    assert(order.every((o) => !lineup.includes(o)), `trial ${trial}: ${order} — Quinn or Rae again before ${[...waiting]} had theirs`);
  }
  assert(tested >= 10, `only ${tested} trials reached the case`);
});

Deno.test("a replay that was only ever a glimpse still gets its turn: the round does not end without it, and its player does not wait behind the others", () => {
  for (let t = 0; t < 60; t++) {
    // the last replay of the round is on as Getting Ready's glimpse when the break comes back
    const pc = make([]);
    pc.next();
    const total = MIX.length - 2;     // the teams' five
    for (let i = 0; i < total - 1; i++) { playFor(pc, 100); pc.next(); }     // all but one credited; the last has just come on
    assert((pc.p.played ?? []).length === total - 1, `could not play all but one: ${(pc.p.played ?? []).length}`);
    const last = cur(pc);
    playFor(pc, 10);
    pc.setTeams(TEAMS, { teams: [last.team!], players: [last.player!] }, true);
    for (let i = 0; i < 20 && cur(pc).id !== last.id; i++) pc.next();
    assert(cur(pc).id === last.id && pc.p.current!.passing, "the last one is not on as a glimpse");
    playFor(pc, 100);
    pc.setTeams(TEAMS, null, true);     // the break again
    assert(cur(pc).id === last.id, `the round's last replay was skipped for ${cur(pc).ref}`);
    assert(!pc.p.current!.passing && pc.p.played!.length === total - 1, "the round was started over without it");
    playFor(pc, 100); pc.next();
    assert(pc.p.played!.length <= 1, "the round did not start over after it");
  }
  for (let t = 0; t < 60; t++) {
    // Abe's only replay is the glimpse when the break comes back; Ann and Bea have had a turn, Abe and Bob have not
    const pc = make([]);
    const id = (ref: string) => pc.p.items.find((x) => x.ref === ref)!.id;
    pc.next(); playFor(pc, 10);
    pc.p.played = [id("a1-x"), id("b1-x")];
    pc.setTeams(TEAMS, { teams: ["Alpha"], players: ["Abe"] }, true);
    assert(cur(pc).ref === "a2-x" && pc.p.current!.passing, "Abe's replay is not the glimpse");
    playFor(pc, 100);
    pc.setTeams(TEAMS, null, true);
    const first = cur(pc).player; playFor(pc, 100); pc.next();
    const second = cur(pc).player;
    assert([first, second].sort().join() === "Abe,Bob", `after the glimpse ${first} then ${second} played: Abe and Bob were waiting`);
  }
});

// ---------------------------------------------------------------- the queue: what plays next is known, and can be changed
const refs = (pc: PlaylistControl) => pc.p.queue!.map((e) => pc.p.items.find((x) => x.id === e.id)!.ref);
const idOf = (pc: PlaylistControl, ref: string) => pc.p.items.find((x) => x.ref === ref)!.id;

Deno.test("the queue says what comes: nothing plays that it did not announce, and it stays five long", () => {
  const pc = makeUneven();
  pc.next();
  for (let i = 0; i < 60; i++) {
    assert(pc.p.queue!.length === 5, `queue of ${pc.p.queue!.length}`);
    const said = pc.upNext()!.ref;
    playFor(pc, 100); pc.next();
    assert(cur(pc).ref === said, `announced ${said}, played ${cur(pc).ref}`);
  }
});
Deno.test("play next goes first and stays; skip gives up this round's turn; redraw keeps the rules", () => {
  const pc = make(); pc.next();
  const c = idOf(pc, "c1-x");                    // Charlie is out: only an operator can bring it on
  const saw = refs(pc);
  pc.queueAdd(c); assert(refs(pc).join() === ["c1-x", ...saw].join(), `first, the rest as they were: ${saw} -> ${refs(pc)}`);
  pc.queueAdd(c, 2); assert(refs(pc)[2] === "c1-x" && refs(pc).filter((r) => r === "c1-x").length === 1, `moved: ${refs(pc)}`);
  pc.queueAdd(c, 0); playFor(pc, 100); pc.next(); assert(cur(pc).ref === "c1-x", "not played next");
  const gone = refs(pc)[0]; pc.queueSkip(idOf(pc, gone));
  assert(refs(pc)[0] !== gone && pc.p.played!.includes(idOf(pc, gone)), "skipped one came straight back");
  pc.queueRedraw(); assert(pc.p.queue!.length === 5 && !refs(pc).includes("c1-y"), `redrawn: ${refs(pc)}`);
});
Deno.test("a replay switched off is never drawn, not even for Getting Ready, and comes back when switched on", () => {
  const pc = make(); pc.next();
  pc.use([idOf(pc, "a1-x"), idOf(pc, "a2-x")], false);
  for (let i = 0; i < 60; i++) { playFor(pc, 100); pc.next(); assert(!["a1-x", "a2-x"].includes(cur(pc).ref), `drew ${cur(pc).ref}`); }
  pc.setTeams(TEAMS, { teams: ["Alpha"], players: ["Abe", "Ann"] }, true); assert(cur(pc).ref === "a1-y", `glimpse ${cur(pc).ref}`);
  pc.setTeams(TEAMS, null, true); pc.use([idOf(pc, "a2-x")], true);
  const seen = new Set<string>(); for (let i = 0; i < 20; i++) { playFor(pc, 100); pc.next(); seen.add(cur(pc).ref); }
  assert(seen.has("a2-x") && !seen.has("a1-x"), `seen ${[...seen]}`);
});
Deno.test("previous goes back and next returns; repeat stays until switched off; one replay alone keeps going", () => {
  const pc = make(); pc.next(); const a = cur(pc).ref; playFor(pc, 100); pc.next(); const b = cur(pc).ref;
  pc.prev(); assert(cur(pc).ref === a && pc.upNext()!.ref === b, `back to ${cur(pc).ref}, then ${pc.upNext()?.ref}`);
  pc.next(); assert(cur(pc).ref === b, "did not return");
  pc.setMode("repeat"); assert(pc.upNext()!.ref === b, "repeat not announced");
  playFor(pc, 101); pc.tick(true); assert(cur(pc).ref === b, "did not repeat");
  const one = new PlaylistControl(emptyPlaylist(), () => {}); one.add(["solo"]);
  for (let i = 0; i < 3; i++) { one.next(); assert(cur(one).ref === "solo", "stopped"); playFor(one, 100); }
});

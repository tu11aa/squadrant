// t86: what follows from a round of a review: tries per finding, levels, five rounds, follow-ups and blockers.
import { describe, expect, it } from "vitest";
import type { PlannerFinding, PlannerFindingLevel, PlannerRounds } from "@squadrant/shared";
import { againFrom, openOf, playRound, rootOf, roundsOf, roundSays, roundText, type RoundSaid } from "../rounds.js";

const found = (level: PlannerFindingLevel, what: string, more: Partial<RoundSaid["found"][number]> = {}) => ({ level, where: "a.ts:1", what, ...more });
const said = (s: Partial<RoundSaid> = {}): RoundSaid => ({ by: "claude opus", card: "c1", notes: "", earlier: [], found: [], ...s });
/** Plays the rounds one after the other, and keeps what each led to. */
function play(rounds: Partial<RoundSaid>[], o: { was?: PlannerRounds; operatorAt?: number } = {}) {
  let was = o.was;
  return rounds.map((s, i) => { const r = playRound(was, said(s), { at: 100 * (i + 1), ...(o.operatorAt ? { operatorAt: o.operatorAt } : {}) }); was = r.rounds; return r; });
}
const ids = (l: PlannerFinding[]) => l.map((f) => f.id);
const still = (...l: string[]) => l.map((id) => ({ id, state: "open" as const, says: "still there" }));

describe("what a finding does", () => {
  it.each([
    ["blocker", "back"], ["bug", "back"], ["minor", "ok"],
  ] as const)("a %s of the first round: %s", (level, end) => {
    const [r] = play([{ found: [found(level, "x")] }]);
    expect(r.end).toBe(end);
    expect(r.rounds).toMatchObject({ n: 1, loop: 1, findings: [{ id: "F1", level, tries: level === "minor" ? 0 : 1, state: level === "minor" ? "noted" : "open" }] });
  });
  it("sends only what is open, with ids over all rounds", () => {
    const [a, b] = play([{ found: [found("bug", "x"), found("minor", "y"), found("blocker", "z")] }, { earlier: [{ id: "F1", state: "fixed" }, ...still("F3")], found: [found("bug", "w")] }]);
    expect(ids(a.back)).toEqual(["F3", "F1"]); // the most serious first
    expect(ids(b.back)).toEqual(["F3", "F4"]);
    expect(b.rounds.findings.map((f) => [f.id, f.state, f.tries])).toEqual([["F1", "fixed", 1], ["F2", "noted", 0], ["F3", "open", 2], ["F4", "open", 1]]);
  });
  it("an earlier one that nobody mentions stays open", () => {
    const [, b] = play([{ found: [found("bug", "x")] }, {}]);
    expect(b.end).toBe("back"); expect(ids(b.back)).toEqual(["F1"]);
    expect(b.back[0].says).toMatch(/did not say/);
  });
});

describe("three tries for each finding", () => {
  it("a bug is a follow-up when it is open after the third, and the work goes on", () => {
    const r = play([{ found: [found("bug", "x")] }, { earlier: still("F1") }, { earlier: still("F1") }, { earlier: still("F1") }]);
    expect(r.map((x) => x.end)).toEqual(["back", "back", "back", "ok"]);
    expect(ids(r[3].follow)).toEqual(["F1"]);
    expect(r[3].rounds.findings[0]).toMatchObject({ state: "follow-up", tries: 3 });
  });
  it("a blocker stops the card, and is never a follow-up", () => {
    const r = play([{ found: [found("blocker", "x")] }, { earlier: still("F1") }, { earlier: still("F1") }, { earlier: still("F1") }]);
    expect(r.map((x) => x.end)).toEqual(["back", "back", "back", "stop"]);
    expect(ids(r[3].blockers)).toEqual(["F1"]); expect(r[3].follow).toEqual([]);
    expect(openOf(r[3].rounds)).toHaveLength(1);
  });
  it("are counted for each one: a new finding has its own", () => {
    const r = play([{ found: [found("bug", "x")] }, { earlier: still("F1") }, { earlier: still("F1") }, { earlier: still("F1"), found: [found("bug", "new")] }]);
    expect(r[3].end).toBe("back");
    expect(ids(r[3].follow)).toEqual(["F1"]); expect(ids(r[3].back)).toEqual(["F2"]);
  });
  it("a blocker that stops keeps the other open ones without a try", () => {
    const r = play([{ found: [found("blocker", "x")] }, { earlier: still("F1") }, { earlier: still("F1") }, { earlier: still("F1"), found: [found("bug", "new")] }]);
    expect(r[3].end).toBe("stop"); expect(r[3].back).toEqual([]);
    expect(r[3].rounds.findings[1]).toMatchObject({ id: "F2", state: "open", tries: 0 });
  });
});

describe("at most five reviews", () => {
  const every = (level: PlannerFindingLevel) => Array.from({ length: 5 }, (_, i) => ({ earlier: i ? [{ id: `F${i}`, state: "fixed" as const }] : [], found: [found(level, `new ${i}`)] }));
  it("a new bug in every round: the fifth goes on, with a follow-up", () => {
    const r = play(every("bug"));
    expect(r.map((x) => x.end)).toEqual(["back", "back", "back", "back", "ok"]);
    expect(ids(r[4].follow)).toEqual(["F5"]);
  });
  it("a new blocker in every round: the fifth stops", () => {
    expect(play(every("blocker")).map((x) => x.end)).toEqual(["back", "back", "back", "back", "stop"]);
  });
  it("begin again with the tries, and the rounds go on being numbered", () => {
    const was = againFrom(play(every("blocker"))[4].rounds)!;
    expect(was).toMatchObject({ n: 5, loop: 0 }); expect(was.findings.at(-1)).toMatchObject({ state: "open", tries: 0 });
    const [r] = play([{ earlier: still("F5") }], { was });
    expect(r.end).toBe("back"); expect(r.rounds).toMatchObject({ n: 6, loop: 1 });
  });
});

it("what is open is listed with the most serious first", () => {
  const [, b] = play([{ found: [found("bug", "1"), found("bug", "2")] }, { found: [found("blocker", "3")] }]);
  expect(ids(openOf(b.rounds))).toEqual(["F3", "F1", "F2"]);
});

describe("another old place of an earlier finding", () => {
  it("is a follow-up at once, unless it is a blocker", () => {
    const [, b] = play([{ found: [found("bug", "x")] }, { earlier: [{ id: "F1", state: "fixed" }], found: [found("bug", "there too", { caseOf: "F1" }), found("blocker", "and here", { caseOf: "F1" })] }]);
    expect(ids(b.follow)).toEqual(["F2"]); expect(ids(b.back)).toEqual(["F3"]);
  });
  it("shares its cause with that one, also through another case", () => {
    const [, , c] = play([{ found: [found("bug", "x")] }, { earlier: still("F1"), found: [found("bug", "2", { caseOf: "F1" })] }, { earlier: still("F1"), found: [found("bug", "3", { caseOf: "F2" })] }]);
    expect(c.rounds.findings.map((f) => rootOf(c.rounds, f).id)).toEqual(["F1", "F1", "F1"]);
  });
  it("of a finding that does not exist is a finding like any other", () => {
    const [r] = play([{ found: [found("bug", "x", { caseOf: "F9" })] }]);
    expect(r.end).toBe("back"); expect(r.back[0].caseOf).toBeUndefined();
  });
});

describe("the second agent", () => {
  it.each([
    ["stands", "back", "blocker", "open"], ["bug", "back", "bug", "open"], ["minor", "ok", "minor", "noted"], ["wrong", "ok", "blocker", "disproved"],
  ] as const)("says %s: %s", (verdict, end, level, state) => {
    const [r] = play([{ found: [found("blocker", "x", { second: { verdict, says: "I looked" } })] }]);
    expect(r.end).toBe(end); expect(r.rounds.findings[0]).toMatchObject({ level, state });
    if (verdict !== "stands") expect(r.rounds.findings[0].says).toMatch(/I looked/);
  });
  it("can still disprove a blocker of an earlier round", () => {
    const [, b] = play([{ found: [found("blocker", "x")] }, { earlier: [{ id: "F1", state: "open", second: { verdict: "wrong", says: "the caller checks it" } }] }]);
    expect(b.end).toBe("ok"); expect(b.rounds.findings[0].state).toBe("disproved");
  });
});

describe("what the card lets stand", () => {
  const rounds = (level: PlannerFindingLevel): Partial<RoundSaid>[] => [{ found: [found(level, "x")] }, { earlier: [{ id: "F1", state: "allowed", says: "the card says so" }] }];
  it("a bug is settled", () => expect(play(rounds("bug"))[1]).toMatchObject({ end: "ok", rounds: { findings: [{ state: "allowed" }] } }));
  it("a blocker only when the operator did something here after it was found", () => {
    const no = play(rounds("blocker"))[1];
    expect(no.end).toBe("back"); expect(no.back[0].says).toMatch(/only the operator/);
    expect(play(rounds("blocker"), { operatorAt: 50 })[1].end).toBe("back");
    expect(play(rounds("blocker"), { operatorAt: 150 })[1].end).toBe("ok");
  });
});

describe("a card from before (plain text findings)", () => {
  it("has them as open bugs, sent once", () => {
    const was = roundsOf({ lastReview: { sha: "a", at: 5, card: "c", notes: "", findings: ["src/a.ts:3: no limit", "no test"] } });
    expect(was.findings).toEqual([
      { id: "F1", level: "bug", where: "src/a.ts:3", what: "no limit", round: 1, at: 5, tries: 1, state: "open" },
      { id: "F2", level: "bug", where: "", what: "no test", round: 1, at: 5, tries: 1, state: "open" },
    ]);
    expect(play([{ earlier: [{ id: "F1", state: "fixed" }, { id: "F2", state: "fixed" }] }], { was })[0]).toMatchObject({ end: "ok", rounds: { n: 2, loop: 2 } });
  });
  it("without any starts at nothing", () => expect(roundsOf({})).toEqual({ n: 0, loop: 0, findings: [] }));
});

describe("t58 played back: 14, 2, 3 and 1 findings", () => {
  // One of the 14 was open-ended ("errors are swallowed"), and rounds 2 and 3 named further old files for it.
  const first = Array.from({ length: 14 }, (_, i) => found(i < 2 ? "blocker" : i < 11 ? "bug" : "minor", `finding ${i + 1}`));
  const fixed = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `F${from + i}`, state: "fixed" as const }));
  it("ends in the third round by itself, with a follow-up for the open-ended one", () => {
    const r = play([
      { found: first },
      { earlier: fixed(1, 11), found: [found("bug", "swallowed there too", { caseOf: "F5" }), found("bug", "a new one")] },
      { earlier: fixed(13, 16), found: [found("bug", "and there", { caseOf: "F5" }), found("bug", "and there", { caseOf: "F15" }), found("minor", "a name")] },
    ]);
    expect(r.map((x) => x.end)).toEqual(["back", "back", "ok"]);
    expect(ids(r[1].follow)).toEqual(["F15"]); expect(ids(r[1].back)).toEqual(["F16"]);
    expect(ids(r[2].follow)).toEqual(["F17", "F18"]);
    expect(new Set(r[2].follow.map((f) => rootOf(r[2].rounds, f).id))).toEqual(new Set(["F5"])); // one card
  });
});

describe("what is written down", () => {
  const long = `it loses rows. ${"x".repeat(3000)}END`;
  const r = play([
    { found: [found("blocker", long, { check: "run it twice" }), found("bug", "slow"), found("minor", "a name")] },
    { earlier: [{ id: "F1", state: "open", says: "still loses one" }, { id: "F2", state: "fixed" }], found: [found("bug", "there too", { caseOf: "F2" }), found("blocker", "not one", { second: { verdict: "wrong", says: "it is checked before" } })], notes: "a.ts reads" },
  ]);
  it("the file of a round has every finding whole, and what became of the earlier ones", () => {
    const one = roundText({ task: { id: "t1", title: "Add a list" }, round: r[0], said: said({ notes: "I read a.ts" }), sha: "abcdef1234567890", at: 0 });
    for (const s of ["# Review 1 of t1", "abcdef12", "claude opus", long, "How to check: run it twice", "F2", "a name", "I read a.ts"]) expect(one).toContain(s);
    const two = roundText({ task: { id: "t1", title: "Add a list" }, round: r[1], said: said({ notes: "a.ts reads", since: "abcdef1234567890" }), sha: "bbbbbbb234567890", at: 0 });
    for (const s of ["abcdef12..bbbbbbb2", long, "still loses one", "it is checked before", "case of F2"]) expect(two).toContain(s);
  });
  it("the history has one line for it", () => {
    expect(roundSays(r[0])).toBe("Review 1: 1 blocker and 1 bug sent back, 1 minor");
    expect(roundSays({ ...r[1], follow: r[1].follow.map((f) => ({ ...f, card: "t9" })) })).toBe("Review 2: 1 blocker sent back, 1 fixed, 1 follow-up (t9), 1 disproved");
    expect(roundSays(play([{}])[0])).toBe("Review 1: nothing found");
    expect(roundSays(play([{ found: [found("blocker", "x")] }, { earlier: still("F1") }, { earlier: still("F1") }, { earlier: still("F1") }])[3])).toBe("Review 4: 1 blocker still open after 3 tries");
  });
});

import { describe, expect, it } from "vitest";
import { countRefusals, type Refusal } from "../index.js";

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-10T12:00:00Z");
const no = (task: string, said = "No live check", at = NOW, project = "demo"): Refusal => ({ at, said, project, task, text: `${task} was refused` });
/** One run after the other: what each of them lists. */
const runs = (...all: Refusal[][]) => {
  let kept: Refusal[] = [];
  return all.map((fresh) => { const r = countRefusals(kept, fresh, NOW); kept = r.kept; return r.many.map((x) => x.task); });
};

describe("the same refusal on many cards", () => {
  it("is worth a look at the third card, with all three, and then for each new card", () => {
    expect(runs([no("t1")], [no("t2")], [], [no("t3")], [], [no("t4")])).toEqual([[], [], [], ["t1", "t2", "t3"], [], ["t4"]]);
  });
  it("not on one card again and again, nor on two", () => {
    expect(runs([no("t1"), no("t1")], [no("t1")], [no("t2")], [no("t2")])).toEqual([[], [], [], []]);
  });
  it("cards of two projects with the same number are two", () => {
    expect(runs([no("t1"), no("t2"), no("t1", undefined, NOW, "other")])[0]).toHaveLength(3);
  });
  it("is the same without its numbers and paths, and another one with other words", () => {
    expect(runs([no("t1", "2 files are not committed"), no("t2", "14 files are not committed"), no("t3", "3 files are not committed")])[0]).toHaveLength(3);
    expect(runs([no("t1", "Review: a.ts is wrong"), no("t2", "Review: the list is empty"), no("t3", "Review: no test")])[0]).toEqual([]);
  });
  it("the seven days of a card run from its last refusal", () => {
    let kept: Refusal[] = [];
    const on = (day: number, task: string) => { const r = countRefusals(kept, [no(task, undefined, NOW + day * DAY)], NOW + day * DAY); kept = r.kept; return r.many.map((x) => x.task); };
    expect([on(0, "t1"), on(6, "t1"), on(8, "t2"), on(9, "t3")]).toEqual([[], [], [], ["t1", "t2", "t3"]]);
    // Listed already, it is not listed again as long as it goes on.
    expect([on(12, "t1"), on(18, "t1")]).toEqual([[], []]);
  });
  it("counts seven days, and keeps no more", () => {
    expect(runs([no("t1", undefined, NOW - 7 * DAY - 1), no("t2"), no("t3")])[0]).toEqual([]);
    const many = Array.from({ length: 600 }, (_, i) => no(`t${i}`, `word${"a".repeat(i)}`, NOW - i));
    const { kept } = countRefusals([], many, NOW);
    expect(kept).toHaveLength(500);
    expect(kept.at(-1)!.at).toBe(NOW);
  });
});

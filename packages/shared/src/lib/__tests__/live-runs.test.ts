import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { liveFolder, liveRuns, newRun, runDir } from "../live-runs.js";

const dir = () => mkdtempSync(join(tmpdir(), "live-runs-"));
const review = (folder: string, build: string, ...statuses: string[]) => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "review.json"), JSON.stringify({ build, checks: statuses.map((status) => ({ status })) }));
};

describe("the runs of a live check", () => {
  it("never gives a run the folder of an earlier one, also within one second", () => {
    const card = dir(), at = new Date(2026, 11, 31, 13, 5, 9);
    const made = [newRun(card, at), newRun(card, at), newRun(join(card, "run-20261231-130509"), at)];
    expect(made).toEqual(["run-20261231-130509", "run-20261231-130509-2", "run-20261231-130509-3"].map((n) => join(card, n)));
  });
  it("lists them newest first, with when, the commit and the result", () => {
    const card = dir();
    review(join(card, "run-20261231-100000"), "aaa", "pass", "fail", "fail");
    review(join(card, "run-20261231-120000"), "bbb", "pass", "unsure");
    mkdirSync(join(card, "run-20261231-130000")); // the check script broke before it wrote anything
    expect(liveRuns(card)).toEqual([
      { dir: join(card, "run-20261231-130000"), at: new Date(2026, 11, 31, 13).getTime(), counts: {} },
      { dir: join(card, "run-20261231-120000"), at: new Date(2026, 11, 31, 12).getTime(), build: "bbb", counts: { pass: 1, unsure: 1 } },
      { dir: join(card, "run-20261231-100000"), at: new Date(2026, 11, 31, 10).getTime(), build: "aaa", counts: { pass: 1, fail: 2 } },
    ]);
  });
  it("opens the newest run that wrote something; a named run is that run", () => {
    const card = dir(), old = join(card, "run-20261231-100000"), broke = join(card, "run-20261231-130000");
    review(old, "aaa", "pass"); mkdirSync(broke);
    expect(runDir(card)).toBe(old);
    expect(runDir(broke)).toBe(broke);
    expect(liveFolder(broke)).toBe(card);
  });
  it("counts the check of an old folder, without runs, as the first one", () => {
    const card = dir();
    review(card, "old", "pass");
    expect(liveRuns(card)).toEqual([]);
    expect(runDir(card)).toBe(card);
    utimesSync(join(card, "review.json"), 1000, 1000);
    review(join(card, "run-20261231-100000"), "new", "pass");
    expect(liveRuns(card).map((r) => r.build)).toEqual(["new", "old"]);
    expect(liveRuns(card)[1]).toMatchObject({ dir: card, at: 1_000_000 });
  });
  it("finds no runs where there is no folder", () => {
    expect(liveRuns("/no/such")).toEqual([]);
    expect(runDir("/no/such")).toBe("/no/such");
  });
});

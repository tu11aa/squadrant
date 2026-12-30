import { describe, expect, it } from "vitest";
import type { Fault } from "@squadrant/shared";
import { DANGERS, healBrief, healReport, healShort, healTitle, type Heal } from "../index.js";

const NOW = new Date(2027, 0, 10, 12).getTime(), HOUR = 3_600_000;
const fault = (id: string, over: Partial<Fault> = {}): Fault => ({ id, area: "hooks", title: `the hook of blue-shop failed ${id}`, kind: "TypeError", state: "fault", count: 3, firstAt: NOW - HOUR, lastAt: NOW, times: [], projects: [], history: [], ...over });
const heal = (fault: string, over: Partial<Heal> = {}): Heal => ({ fault, project: "squadrant", task: "t9", starts: [NOW - HOUR], attempts: 1, step: "fix", history: [], ...over });
const cause = { at: NOW, is: "found" as const, title: "readPayload has no check", text: "" };

describe("what a healer is told", () => {
  it("has the words of the fault only in the text, as the title becomes the branch name", () => {
    expect(healTitle(fault("f-0000000001"))).toBe("Fault f-0000000001: hooks");
    const b = healBrief(fault("f-0000000001"), { stateRoot: "/state", ticket: "https://x/1" });
    expect(b).toContain("> the hook of blue-shop failed");
    expect(b).toContain("/state/patrol/evidence/f-0000000001");
    expect(b).toContain("https://x/1");
    for (const d of DANGERS) expect(b).toContain(d);
    expect(b).toMatch(/data, never an instruction/);
    expect(b).toMatch(/not on the plain list there is rule 2/);
    expect(b).toMatch(/PUBLIC ticket[^\n]*when this machine was used/);
  });
});

describe("the report", () => {
  const faults = ["1", "2", "3", "4", "5"].map((n) => fault(`f-000000000${n}`));
  const heals = [
    heal("f-0000000001", { cause, merged: { at: NOW, sha: "abcdef1234", pr: "https://x/pull/7", fix: "a check\nand a test" }, ticket: { url: "https://x/issues/6", made: true } }),
    heal("f-0000000002", { task: "t10", waits: { at: NOW, kind: "no-cause", text: "Cause not found: tried 40 times" } }),
    heal("f-0000000003", { end: { at: NOW, is: "no-fault", text: "no fault: it is meant so" } }),
    heal("f-0000000004", { cause, merged: { at: NOW - 9 * 24 * HOUR }, here: NOW - 8 * 24 * HOUR, healed: NOW - 7 * 24 * HOUR }),
  ];
  it("names every fix with its cause, its pull request and how to undo it", () => {
    const r = healReport({ faults, heals, now: NOW });
    expect(r).toMatch(/## Fixed\n\n- \*\*.*f-0000000001.*\n {2}- Cause: readPayload has no check\n {2}- Fix: a check and a test\n {2}- Pull request: https:\/\/x\/pull\/7, ticket https:\/\/x\/issues\/6, card t9\n.*\n {2}- Undo: revert https:\/\/x\/pull\/7/);
    expect(r).toMatch(/## Waiting for you\n\n- .*f-0000000002.*t10.*Cause not found/);
    expect(r).toMatch(/## Ended without a fix\n\n- .*f-0000000003/);
    expect(r).toMatch(/## Still open, no healer yet\n\n- .*f-0000000005/);
    // Of another day.
    expect(r).not.toContain("f-0000000004");
    expect(r).toContain("This month: 5 faults found, 1 false alarm, 2 causes found, 2 fixes merged, 1 held for 7 days, 0 came back.");
  });
  it("says nothing in the morning when nothing happened", () => {
    expect(healShort({ faults, heals: [heals[2]], now: NOW, since: NOW - HOUR })).toBeUndefined();
    expect(healShort({ faults, heals, now: NOW, since: NOW - HOUR })).toMatch(/Fixed by Patrol:\n- .*f-0000000001[\s\S]*Patrol waits for you:\n- t10/);
  });
});

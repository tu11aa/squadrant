import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Fault } from "@squadrant/shared";
import { createHeals, nextHeal, standOf, startedOn, wantsHealer, type Heal, type QueueFacts } from "../index.js";

const NOW = new Date(2027, 0, 10, 12).getTime();
const HOUR = 3_600_000;
const fault = (over: Partial<Fault> = {}): Fault => ({
  id: "f-0000000001", area: "hooks", title: "the stop hook failed", kind: "TypeError", state: "fault", count: 1, firstAt: NOW - HOUR, lastAt: NOW - HOUR, times: [], projects: [], history: [], ...over,
});
const heal = (over: Partial<Heal> = {}): Heal => ({ fault: "f-0000000001", project: "squadrant", attempts: 1, starts: [NOW - HOUR], step: "cause", task: "t9", history: [], ...over });
const facts = (over: Partial<QueueFacts> = {}): QueueFacts => ({ faults: [fault()], heals: [], now: NOW, atWork: 0, healers: 1, perDay: 5, ...over });

describe("the records", () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-heals-")); });
  it("are one file per fault, read back as they were", () => {
    const heals = createHeals(root);
    expect(heals.all()).toEqual([]);
    heals.put(heal());
    expect(heals.get("f-0000000001")).toEqual(heal());
    expect(heals.all()).toEqual([heal()]);
    expect(heals.get("../faults/x")).toBeUndefined();
  });
  it("one that is damaged does not hide the others", () => {
    const heals = createHeals(root);
    heals.put(heal());
    fs.writeFileSync(path.join(root, "patrol", "heals", "f-0000000002.json"), "{");
    expect(heals.all()).toHaveLength(1);
  });
});

describe("which fault gets a healer", () => {
  it("an open fault, not one that was seen once, is only worth a look, or was ignored", () => {
    expect(wantsHealer(fault())).toBe(true);
    for (const state of ["seen", "look", "ignored"] as const) expect(wantsHealer(fault({ state }))).toBe(false);
  });
  it("a repair by script does not remove the cause: the daemon, or the second repair of the same kind", () => {
    const once = [{ at: 1, text: "a fault at the first time" }, { at: 1, text: "repaired by script: reopened" }];
    expect(wantsHealer(fault({ state: "repaired", history: once }))).toBe(false);
    expect(wantsHealer(fault({ state: "repaired", area: "daemon", history: once }))).toBe(true);
    expect(wantsHealer(fault({ state: "repaired", history: [...once, ...once] }))).toBe(true);
  });
  it("not one on a card that already asks the operator", () => { expect(wantsHealer(fault({ asked: true }))).toBe(false); });
  it("not one that has or had a healer, whatever came of it", () => {
    expect(wantsHealer(fault(), heal())).toBe(false);
    expect(wantsHealer(fault(), heal({ end: { at: NOW, is: "no-fault", text: "" } }))).toBe(false);
  });
  it("any that a person asked for, except one that is ignored", () => {
    const asked = heal({ asked: { at: NOW, by: "operator" }, task: undefined, starts: [], attempts: 0 });
    expect(wantsHealer(fault({ state: "seen", asked: true }), asked)).toBe(true);
    expect(wantsHealer(fault({ state: "ignored" }), asked)).toBe(false);
  });
});

describe("which one is next", () => {
  const ids = (f: QueueFacts) => nextHeal(f).waiting.map((x) => x.id);
  it("asked for, then the daemon, then lost work, then lost messages, then the rest; oldest first", () => {
    const f = (id: string, over: Partial<Fault>) => fault({ id: `f-000000000${id}`, ...over });
    const faults = [f("1", { area: "config" }), f("2", { area: "messages" }), f("3", { area: "crews", firstAt: NOW }), f("4", { area: "planner", firstAt: 5 }), f("5", { area: "daemon" }), f("6", { area: "github", state: "seen" })];
    const asked = heal({ fault: "f-0000000006", asked: { at: 1, by: "operator" }, task: undefined, starts: [], attempts: 0 });
    expect(ids(facts({ faults, heals: [asked] })).map((x) => x.slice(-1)).join("")).toBe("654321");
    expect(nextHeal(facts({ faults, heals: [asked] })).next?.id).toBe("f-0000000006");
  });
  it("none while another is at work, and says so", () => {
    expect(nextHeal(facts({ atWork: 1 }))).toEqual({ waiting: expect.any(Array), why: "another healer is at work" });
    expect(nextHeal(facts({ atWork: 1, healers: 2 })).next?.id).toBe("f-0000000001");
  });
  it("five on one day, whatever came of them; the next day goes on", () => {
    const heals = [1, 2, 3, 4, 5].map((n) => heal({ fault: `f-000000001${n}`, starts: [NOW - n * HOUR], ...(n < 3 ? { end: { at: NOW, is: "no-fault" as const, text: "" } } : {}) }));
    expect(startedOn(heals, NOW)).toBe(5);
    expect(nextHeal(facts({ heals }))).toEqual({ waiting: expect.any(Array), why: "5 healers were started today, the rest wait until tomorrow" });
    expect(nextHeal(facts({ heals: heals.slice(1) })).next).toBeDefined();
    expect(nextHeal(facts({ heals, now: NOW + 13 * HOUR })).next).toBeDefined();
    // One that a person asked for counts too.
    expect(nextHeal(facts({ heals: [...heals, heal({ asked: { at: NOW, by: "operator" }, task: undefined, starts: [], attempts: 0 })] })).next).toBeUndefined();
  });
  it("none at 0 a day, or while the machine says no", () => {
    expect(nextHeal(facts({ perDay: 0 })).why).toBe("healing is off (0 a day)");
    expect(nextHeal(facts({ held: "no network" }))).toEqual({ waiting: expect.any(Array), why: "no network" });
  });
  it("none while auto fix is off, not even one that was asked for; one at work is not touched", () => {
    const asked = heal({ asked: { at: NOW, by: "operator" }, task: undefined, starts: [], attempts: 0 });
    expect(nextHeal(facts({ autoFix: false, heals: [asked], atWork: 1 }))).toEqual({ waiting: expect.any(Array), why: "auto fix is off" });
    expect(nextHeal(facts({ autoFix: true })).next).toBeDefined();
  });
  it("not one about the card of another fault: a healer that hangs starts no healer", () => {
    expect(nextHeal(facts({ faults: [fault({ id: "f-0000000002", task: "t9", projects: ["squadrant"] })], heals: [heal()] })).waiting).toEqual([]);
    expect(nextHeal(facts({ faults: [fault({ id: "f-0000000002", task: "t9", projects: ["other"] })], heals: [heal()] })).waiting).toHaveLength(1);
  });
  it("says nothing when nothing waits", () => { expect(nextHeal(facts({ faults: [], atWork: 1 }))).toEqual({ waiting: [] }); });
});

describe("where a fault stands", () => {
  it.each([
    [undefined, "fault"],
    [heal({ asked: { at: 1, by: "x" }, task: undefined }), "fault"],
    [heal(), "fixing"],
    [heal({ waits: { at: 1, kind: "danger", text: "x" } }), "waits"],
    [heal({ step: "merged", merged: { at: 1 } }), "merged"],
    [heal({ step: "here", merged: { at: 1 }, healed: 2 }), "healed"],
    [heal({ step: "merged", merged: { at: 1 }, waits: { at: 2, kind: "back", text: "x" } }), "waits"],
    [heal({ end: { at: 1, is: "no-fault", text: "" } }), "no-fault"],
    [heal({ end: { at: 1, is: "same", text: "" } }), "elsewhere"],
    [heal({ end: { at: 1, is: "fixed-already", text: "" } }), "elsewhere"],
    [heal({ end: { at: 1, is: "dropped", text: "" } }), "left"],
  ] as const)("%#: %s", (h, stand) => { expect(standOf(fault(), h as Heal | undefined)).toBe(stand); });
  it("an ignored one is ignored, whatever its card did", () => { expect(standOf(fault({ state: "ignored" }), heal())).toBe("ignored"); });
});

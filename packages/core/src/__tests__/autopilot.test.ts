import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseMachineSafety, newRun, evaluateAutopilot, autopilotPreflight, readRun, writeRun, type TrackedTask, type MachineSafety } from "../autopilot.js";

const OK: MachineSafety = { onAC: true, batteryPct: 90, sleepDisabled: true };
const T0 = 1_000_000;
const run = () => newRun({ project: "p", plan: "/plan.md", integrationBranch: "autopilot/p", base: "develop", now: T0 });
const task = (o: Partial<TrackedTask> & { id: string }): TrackedTask => ({ state: "working", createdAt: T0 + 1, ctxTokens: null, ...o });
const ev = (r: ReturnType<typeof run>, tasks: TrackedTask[], now: number, machine = OK) => evaluateAutopilot({ run: r, tasks, machine, now, crewSoft: 150_000 });

describe("parseMachineSafety", () => {
  it("reads AC, percent and SleepDisabled", () => {
    expect(parseMachineSafety("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t95%; charging", " SleepDisabled\t\t1\n")).toEqual({ onAC: true, batteryPct: 95, sleepDisabled: true });
    expect(parseMachineSafety("Now drawing from 'Battery Power'\n -InternalBattery-0\t18%; discharging", " SleepDisabled\t\t0")).toEqual({ onAC: false, batteryPct: 18, sleepDisabled: false });
  });
  it("unknown stays null", () => {
    expect(parseMachineSafety("", "")).toEqual({ onAC: null, batteryPct: null, sleepDisabled: null });
  });
});

describe("evaluateAutopilot", () => {
  it("says nothing when all is well, and records a digest", () => {
    const r = ev(run(), [task({ id: "a" })], T0 + 60_000);
    expect(r.messages).toEqual([]);
    expect(r.run.lastDigest?.counts).toEqual({ working: 1 });
  });
  it("machine unsafe: one message, then one when it recovers", () => {
    const bad = { ...OK, onAC: false };
    const a = ev(run(), [], T0, bad);
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0]).toMatch(/Do not spawn/);
    expect(ev(a.run, [], T0 + 1, bad).messages).toEqual([]);
    const b = ev(a.run, [], T0 + 2, OK);
    expect(b.messages).toHaveLength(1);
    expect(b.messages[0]).toMatch(/safe again/);
  });
  it("a daytime run (machineCheck false) never nags about charger or battery", () => {
    const day = newRun({ project: "p", plan: "/plan.md", integrationBranch: "autopilot/p", base: "develop", now: T0, machineCheck: false });
    expect(ev(day, [], T0, { onAC: false, batteryPct: 10, sleepDisabled: false }).messages).toEqual([]);
    expect(ev(run(), [], T0, { onAC: false, batteryPct: 10, sleepDisabled: false }).messages).toHaveLength(1);
  });
  it("low battery counts as unsafe", () => {
    expect(ev(run(), [], T0, { ...OK, batteryPct: 15 }).messages[0]).toMatch(/battery low/);
  });
  it("reminds once about a crew blocked for 10+ minutes, not before", () => {
    const blocked = task({ id: "b", name: "crew-1", state: "blocked", question: "which db?" });
    const a = ev(run(), [blocked], T0 + 60_000);
    expect(a.messages).toEqual([]);
    const b = ev(a.run, [blocked], T0 + 60_000 + 10 * 60_000);
    expect(b.messages).toHaveLength(1);
    expect(b.messages[0]).toContain("crew-1");
    expect(b.messages[0]).toContain("which db?");
    expect(ev(b.run, [blocked], T0 + 60_000 + 20 * 60_000).messages).toEqual([]);
  });
  it("blockedAfterMin on the run shortens or lengthens the reminder", () => {
    const quick = newRun({ project: "p", plan: "/plan.md", integrationBranch: "a/p", base: "develop", now: T0, blockedAfterMin: 1 });
    const blocked = task({ id: "b", state: "blocked" });
    const a = ev(quick, [blocked], T0 + 1000);
    expect(ev(a.run, [blocked], T0 + 1000 + 61_000).messages).toHaveLength(1);
    const a2 = ev(run(), [blocked], T0 + 1000);
    expect(ev(a2.run, [blocked], T0 + 1000 + 61_000).messages).toEqual([]);
  });
  it("forgets a crew that stopped being blocked", () => {
    const a = ev(run(), [task({ id: "b", state: "blocked" })], T0);
    const b = ev(a.run, [task({ id: "b", state: "working" })], T0 + 1);
    expect(b.run.latch.blocked).toEqual({});
  });
  it("tells the captain once to compact a big crew waiting in review", () => {
    const big = task({ id: "c", name: "crew-2", state: "review", ctxTokens: 180_000 });
    const a = ev(run(), [big], T0 + 5);
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0]).toMatch(/crew compact p crew-2/);
    expect(ev(a.run, [big], T0 + 6).messages).toEqual([]);
    expect(ev(run(), [{ ...big, ctxTokens: 100_000 }], T0 + 5).messages).toEqual([]);
    expect(ev(run(), [{ ...big, state: "working" }], T0 + 5).messages).toEqual([]);
  });
  it("announces completion once, only for crews created during the run", () => {
    expect(ev(run(), [task({ id: "old", state: "done", createdAt: T0 - 5 })], T0 + 9).messages).toEqual([]);
    const a = ev(run(), [task({ id: "x", state: "done" }), task({ id: "y", state: "cancelled" })], T0 + 9);
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0]).toMatch(/do not merge/);
    expect(ev(a.run, [task({ id: "x", state: "done" })], T0 + 10).messages).toEqual([]);
  });
  it("completion with a failed crew says so and names it", () => {
    const m = ev(run(), [task({ id: "x", name: "crew-1", state: "failed" }), task({ id: "y", state: "done" })], T0 + 9).messages[0];
    expect(m).toMatch(/1 failed \(crew-1\)/);
    expect(m).toMatch(/Re-task or park/);
  });
  it("a new live crew re-arms the completion message", () => {
    const a = ev(run(), [task({ id: "x", state: "done" })], T0 + 9);
    const b = ev(a.run, [task({ id: "x", state: "done" }), task({ id: "z" })], T0 + 10);
    const c = ev(b.run, [task({ id: "x", state: "done" }), task({ id: "z", state: "done" })], T0 + 11);
    expect(c.messages).toHaveLength(1);
  });
  describe("stall ping to the operator", () => {
    const stallRun = () => newRun({ project: "p", plan: "/plan.md", integrationBranch: "a/p", base: "develop", now: T0, stallAfterMin: 5 });
    const MIN = 60_000;
    it("pings once when nothing has worked for the stall window, with no crews at all", () => {
      const a = ev(stallRun(), [], T0 + 4 * MIN);
      expect(a.operatorMessages).toEqual([]);
      const b = ev(a.run, [], T0 + 6 * MIN);
      expect(b.operatorMessages).toHaveLength(1);
      expect(b.operatorMessages[0]).toMatch(/may be stuck[\s\S]*no crew running/);
      expect(ev(b.run, [], T0 + 30 * MIN).operatorMessages).toEqual([]);
      expect(b.messages).toEqual([]);
    });
    it("counts a crew waiting for the captain as stuck, and names it", () => {
      const waiting = task({ id: "w", name: "crew-1", state: "blocked", lastActivityAt: T0 });
      const m = ev(stallRun(), [waiting], T0 + 6 * MIN).operatorMessages[0];
      expect(m).toMatch(/crew-1:blocked/);
    });
    it("a working crew keeps it quiet, and work resuming re-arms the ping", () => {
      const working = task({ id: "x", state: "working", lastActivityAt: T0 + 1 });
      expect(ev(stallRun(), [working], T0 + 60 * MIN).operatorMessages).toEqual([]);
      const stalled = ev(stallRun(), [], T0 + 6 * MIN);
      const resumed = ev(stalled.run, [working], T0 + 7 * MIN);
      expect(resumed.run.latch.stalled).toBe(false);
      expect(ev(resumed.run, [], T0 + 7 * MIN + 6 * MIN + 1).operatorMessages).toHaveLength(1);
    });
    it("recent activity (even from a finished crew) postpones it; a finished run never pings", () => {
      const doneRecently = task({ id: "d", state: "done", lastActivityAt: T0 + 4 * MIN });
      expect(ev(stallRun(), [doneRecently, task({ id: "y", state: "blocked", lastActivityAt: T0 + 4 * MIN })], T0 + 8 * MIN).operatorMessages).toEqual([]);
      expect(ev(stallRun(), [doneRecently], T0 + 60 * MIN).operatorMessages).toEqual([]);
    });
  });
  it("does nothing for a stopped run and never mutates the input", () => {
    const stopped = { ...run(), status: "stopped" as const };
    expect(ev(stopped, [task({ id: "b", state: "blocked" })], T0 + 99_999_999).messages).toEqual([]);
    const r = run(); const before = JSON.stringify(r);
    ev(r, [task({ id: "b", state: "blocked" })], T0);
    expect(JSON.stringify(r)).toBe(before);
  });
});

describe("autopilotPreflight", () => {
  const base = { planExists: true, projectRegistered: true, existing: null, machine: OK };
  it("passes when everything is ready", () => expect(autopilotPreflight(base)).toEqual([]));
  it("lists every problem", () => {
    const p = autopilotPreflight({ ...base, planExists: false, projectRegistered: false, machine: { onAC: false, batteryPct: 50, sleepDisabled: false } });
    expect(p).toHaveLength(4);
  });
  it("refuses a second active run but allows a restart after stop", () => {
    expect(autopilotPreflight({ ...base, existing: run() })[0]).toMatch(/already active/);
    expect(autopilotPreflight({ ...base, existing: { ...run(), status: "stopped" } })).toEqual([]);
  });
  it("skipMachine allows a daytime run on battery", () => {
    expect(autopilotPreflight({ ...base, machine: { onAC: false, batteryPct: 50, sleepDisabled: false }, skipMachine: true })).toEqual([]);
  });
});

describe("run file", () => {
  it("round-trips and ignores garbage", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ap-"));
    expect(readRun(root, "p")).toBeNull();
    writeRun(root, run());
    expect(readRun(root, "p")?.integrationBranch).toBe("autopilot/p");
    fs.writeFileSync(path.join(root, "autopilot", "p.json"), "{nope");
    expect(readRun(root, "p")).toBeNull();
  });
});

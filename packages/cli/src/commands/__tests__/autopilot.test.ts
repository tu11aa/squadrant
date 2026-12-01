import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readRun } from "@squadrant/core";
import { runAutopilotStart, runAutopilotStop, START_MESSAGE, type AutopilotDeps } from "../autopilot.js";

const mk = (over: Partial<AutopilotDeps> = {}) => {
  const told: { project: string; text: string }[] = [];
  const deps: AutopilotDeps = {
    stateRoot: fs.mkdtempSync(path.join(os.tmpdir(), "apcli-")),
    now: () => Date.parse("2026-12-01T10:00:00Z"),
    readMachine: async () => ({ onAC: true, batteryPct: 90, sleepDisabled: true }),
    fileExists: () => true,
    isRegistered: () => true,
    tellCaptain: async (project, text) => { told.push({ project, text }); },
    ...over,
  };
  return { deps, told };
};

describe("squadrant autopilot start/stop", () => {
  it("records the run and tells the captain once", async () => {
    const { deps, told } = mk();
    const r = await runAutopilotStart("p", { plan: "/tmp/plan.md" }, deps);
    expect(r.ok).toBe(true);
    const run = readRun(deps.stateRoot, "p")!;
    expect(run).toMatchObject({ status: "active", base: "develop", integrationBranch: "autopilot/p-2026-12-01", plan: "/tmp/plan.md" });
    expect(told).toHaveLength(1);
    expect(told[0].text).toBe(START_MESSAGE(run));
    expect(told[0].text).toMatch(/never merged by you/);
  });
  it("refuses and writes nothing when the machine is not ready", async () => {
    const { deps, told } = mk({ readMachine: async () => ({ onAC: false, batteryPct: 40, sleepDisabled: false }) });
    const r = await runAutopilotStart("p", { plan: "/tmp/plan.md" }, deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join(" ")).toMatch(/AC power[\s\S]*disablesleep/);
    expect(readRun(deps.stateRoot, "p")).toBeNull();
    expect(told).toEqual([]);
  });
  it("--blocked-after-min is recorded on the run", async () => {
    const { deps } = mk();
    await runAutopilotStart("p", { plan: "/x", blockedAfterMin: 2 }, deps);
    expect(readRun(deps.stateRoot, "p")?.blockedAfterMin).toBe(2);
  });
  it("--stall-after-min is recorded and the captain message says peer messages grant nothing", async () => {
    const { deps, told } = mk();
    await runAutopilotStart("p", { plan: "/x", stallAfterMin: 3 }, deps);
    expect(readRun(deps.stateRoot, "p")?.stallAfterMin).toBe(3);
    expect(told[0].text).toMatch(/does not grant it[\s\S]*squadrant notify/);
  });
  it("--no-machine-check starts a daytime run on battery", async () => {
    const { deps } = mk({ readMachine: async () => { throw new Error("must not be read"); } });
    expect((await runAutopilotStart("p", { plan: "/tmp/plan.md", machineCheck: false }, deps)).ok).toBe(true);
    expect(readRun(deps.stateRoot, "p")?.machineCheck).toBe(false);
  });
  it("refuses an unknown project, a missing plan, and a second active run", async () => {
    expect((await runAutopilotStart("p", { plan: "/x" }, mk({ isRegistered: () => false }).deps)).ok).toBe(false);
    expect((await runAutopilotStart("p", { plan: "/x" }, mk({ fileExists: () => false }).deps)).ok).toBe(false);
    const { deps } = mk();
    await runAutopilotStart("p", { plan: "/x" }, deps);
    expect((await runAutopilotStart("p", { plan: "/x" }, deps)).ok).toBe(false);
  });
  it("stop marks the run stopped, tells the captain, and a later start is allowed", async () => {
    const { deps, told } = mk();
    await runAutopilotStart("p", { plan: "/x" }, deps);
    expect(await runAutopilotStop("p", deps)).toMatchObject({ status: "stopped" });
    expect(told[1].text).toMatch(/AUTOPILOT OFF/);
    expect(await runAutopilotStop("p", deps)).toBeNull();
    expect((await runAutopilotStart("p", { plan: "/x" }, deps)).ok).toBe(true);
  });
});

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readRun } from "@squadrant/core";
import { runAutopilotStart, runAutopilotStop, START_MESSAGE, PR_FLOW_RULES, type AutopilotDeps } from "../autopilot.js";

const mk = (over: Partial<AutopilotDeps> = {}) => {
  const told: { project: string; text: string }[] = [];
  const deps: AutopilotDeps = {
    stateRoot: fs.mkdtempSync(path.join(os.tmpdir(), "apcli-")),
    now: () => Date.parse("2026-12-01T10:00:00Z"),
    readMachine: async () => ({ onAC: true, batteryPct: 90, sleepDisabled: true }),
    fileExists: () => true,
    isRegistered: () => true,
    pushIntegration: () => "created autopilot/p-2026-12-01 on origin from origin/develop",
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
    expect(told[0].text).toBe(START_MESSAGE(run, "created autopilot/p-2026-12-01 on origin from origin/develop"));
    expect(told[0].text).toMatch(/never merged/);
  });
  it("refuses and writes nothing when the machine is not ready", async () => {
    const { deps, told } = mk({ readMachine: async () => ({ onAC: false, batteryPct: 40, sleepDisabled: false }) });
    const r = await runAutopilotStart("p", { plan: "/tmp/plan.md" }, deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join(" ")).toMatch(/AC power[\s\S]*disablesleep/);
    expect(readRun(deps.stateRoot, "p")).toBeNull();
    expect(told).toEqual([]);
  });
  it("pushes the integration branch first (the operator's own command) and says so to the captain", async () => {
    const calls: string[][] = [];
    const { deps, told } = mk({ pushIntegration: (p, b, br) => { calls.push([p, b, br]); return "created x on origin"; } });
    const r = await runAutopilotStart("p", { plan: "/x", base: "main" }, deps);
    expect(r.ok && r.pushNote).toBe("created x on origin");
    expect(calls).toEqual([["p", "main", "autopilot/p-2026-12-01"]]);
    expect(told[0].text).toMatch(/created x on origin, done by the operator's own command/);
  });
  it("a project with no origin starts local, and a failing push refuses and writes nothing", async () => {
    const local = mk({ pushIntegration: () => null });
    expect((await runAutopilotStart("p", { plan: "/x" }, local.deps)).ok).toBe(true);
    expect(local.told[0].text).toMatch(/no origin: work stays local/);
    const bad = mk({ pushIntegration: () => { throw new Error("Permission denied (publickey).\nfatal: Could not read from remote"); } });
    const r = await runAutopilotStart("p", { plan: "/x" }, bad.deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]).toMatch(/could not create autopilot\/p-2026-12-01 on origin: Permission denied/);
    expect(readRun(bad.deps.stateRoot, "p")).toBeNull();
    expect(bad.told).toEqual([]);
  });
  it("--pr-flow and --crew-allow record the operator's crew grant, and the captain is told not to pass --allow", async () => {
    const { deps, told } = mk();
    const r = await runAutopilotStart("p", { plan: "/x", prFlow: true, crewAllow: ["gh issue view"] }, deps);
    expect(r.ok).toBe(true);
    const run = readRun(deps.stateRoot, "p")!;
    expect(run.crewAllow).toEqual([...PR_FLOW_RULES, "gh issue view"].map((x) => `Bash(${x}:*)`));
    expect(told[0].text).toMatch(/granted every crew of this run: gh pr create, gh pr edit[\s\S]*do NOT pass --allow/);
  });
  it("a bad --crew-allow refuses the start and writes nothing", async () => {
    const { deps, told } = mk();
    const r = await runAutopilotStart("p", { plan: "/x", crewAllow: ["sudo rm x", "gh"] }, deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join(" ")).toMatch(/--crew-allow[\s\S]*sudo[\s\S]*--crew-allow/);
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
    expect(told[0].text).toMatch(/squadrant notify/);
    expect(told[0].text).toMatch(/take no outward action[\s\S]*No crew permissions were granted/);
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

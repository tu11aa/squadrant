import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { reportFault, _resetReportCapForTest, type TaskRecord } from "@squadrant/shared";
import { createFaults, readRunState, runPatrol, watchPatrol, type RunDeps } from "../index.js";

const MIN = 60_000;
let root: string;
let now: number;
let answers: boolean;
let did: string[];
let looks: number;
let hanging: { project: string; task: string; cause: string; says: string; repaired: boolean }[];
let crews: TaskRecord[];
let deps: RunDeps;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-run-"));
  now = Date.parse("2027-01-10T12:00:00Z");
  answers = true;
  did = [];
  looks = 0;
  hanging = [];
  crews = [];
  _resetReportCapForTest();
  deps = {
    stateRoot: root, daemonLog: path.join(root, "daemon.log"), now: () => now, on: () => true, everyMs: () => 30 * MIN, log: () => {},
    daemon: { job: () => ({ registered: true, runs: 1 }), answers: async () => answers, busy: () => false, restart: () => { did.push("restart"); }, takeBack: async () => false },
    notify: (text) => { did.push(`notify ${text}`); },
    look: async () => { looks++; return hanging; },
    crews: () => crews, crewFacts: () => ({}),
    tellCaptain: async (project, text) => { did.push(`captain ${project}: ${text}`); },
  };
});

const step = async (o?: { now?: boolean }) => { now += MIN; return runPatrol(deps, o); };
const faults = () => createFaults(root).all().map((f) => `${f.area} ${f.state} ${f.count}`).sort();

describe("one run", () => {
  it("a quiet run writes no fault and sends nothing", async () => {
    for (let i = 0; i < 3; i++) await step();
    expect(faults()).toEqual([]);
    expect(did).toEqual([]);
    expect(readRunState(root)!.last).toMatchObject({ at: now, found: 0 });
  });

  it("does nothing at all while Patrol is off", async () => {
    deps.on = () => false;
    await step();
    expect(readRunState(root)).toBeUndefined();
    expect(looks).toBe(0);
  });

  it("turns reports into faults and empties the inbox", async () => {
    reportFault({ area: "hooks", what: "stop failed", first: true }, { stateRoot: root });
    await step();
    await step();
    expect(faults()).toEqual(["hooks fault 1"]);
  });

  it("restarts a daemon that is silent twice, and calls the fault repaired when it answers", async () => {
    answers = false;
    await step();
    await step();
    expect(did).toEqual(["restart"]);
    expect(faults()).toEqual(["daemon fault 1"]);
    answers = true;
    await step();
    expect(faults()).toEqual(["daemon repaired 1"]);
  });

  it("tells the operator once when the restarts did not help", async () => {
    answers = false;
    for (let i = 0; i < 8; i++) await step();
    expect(did.filter((d) => d === "restart")).toHaveLength(2);
    expect(did.filter((d) => d.startsWith("notify"))).toHaveLength(1);
  });

  it("looks for hanging work every 30 minutes, at once when asked, and not with a daemon that is down", async () => {
    await step();
    await step();
    expect(looks).toBe(1);
    await step({ now: true });
    expect(looks).toBe(2);
    now += 30 * MIN;
    await step();
    expect(looks).toBe(3);
    answers = false;
    await step({ now: true });
    expect(looks).toBe(3);
  });

  it("records what hangs, and what a script repaired", async () => {
    hanging = [{ project: "demo", task: "t1", cause: "no-report", says: "nothing reported", repaired: true }, { project: "demo", task: "t2", cause: "dialog", says: "a dialog is open", repaired: false }];
    await step();
    expect(faults()).toEqual(["planner fault 1", "planner repaired 1"]);
  });

  it("tells a project's captain of a hung crew, once", async () => {
    crews = [{ id: "c1", name: "login", project: "flat", provider: "claude", mode: "interactive", state: "working", task: "x", createdAt: 0, lastHeartbeat: now - 90 * MIN, lastEvent: "x", heartbeatBudgetMs: 1, attempts: [] }];
    await step();
    now += 30 * MIN;
    await step();
    expect(did).toHaveLength(1);
    expect(did[0]).toMatch(/^captain flat: .*login/s);
    expect(faults()).toEqual(["crews fault 1"]);
  });

  it("goes on with the rest when one part fails, and records that", async () => {
    deps.look = async () => { throw new TypeError("boom"); };
    reportFault({ area: "hooks", what: "stop failed", first: true }, { stateRoot: root });
    await step();
    expect(faults()).toEqual(["hooks fault 1", "patrol fault 1"]);
  });

  it("joins a run that is out already", async () => {
    let free!: () => void;
    deps.look = () => new Promise((resolve) => { free = () => resolve([]); });
    const first = step();
    await new Promise((r) => setTimeout(r, 20));
    expect(await runPatrol(deps)).toEqual({ joined: true });
    free();
    await first;
  });
});

describe("the daemon watching Patrol", () => {
  const T = 100 * MIN;
  it("starts it once after 10 awake minutes without a run", () => {
    expect(watchPatrol({ lastRunAt: T - 11 * MIN, awakeSince: 0, now: T })).toBe(true);
    expect(watchPatrol({ lastRunAt: T - 9 * MIN, awakeSince: 0, now: T })).toBe(false);
    expect(watchPatrol({ lastRunAt: T - 11 * MIN, awakeSince: T - MIN, now: T })).toBe(false);
    expect(watchPatrol({ lastRunAt: T - 11 * MIN, awakeSince: 0, now: T, startedFor: T - 11 * MIN })).toBe(false);
    expect(watchPatrol({ awakeSince: T - 11 * MIN, now: T })).toBe(true);
  });
});

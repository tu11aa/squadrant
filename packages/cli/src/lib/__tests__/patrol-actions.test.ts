import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PlannerActor, SquadrantConfig } from "@squadrant/shared";
import { createFaults } from "@squadrant/patrol";
import { faultLine, patrolAct, patrolList, patrolShow, patrolState, statusLines, type PatrolDeps } from "../patrol-actions.js";
import { createPatrolTools } from "../patrol-mcp-tools.js";

const OP: PlannerActor = { role: "operator", via: "cli" };
const CAPTAIN: PlannerActor = { role: "captain", via: "mcp" };
const CREW: PlannerActor = { role: "crew", via: "cli" };

let root: string;
let d: PatrolDeps;
let reported: unknown[];
let full: boolean;
let config: SquadrantConfig;
const now = Date.parse("2027-01-10T12:00:00Z");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-actions-"));
  reported = [];
  full = false;
  config = { projects: {}, defaults: {} } as unknown as SquadrantConfig;
  const faults = createFaults(root);
  faults.add({ at: now, area: "crews", what: "secret crew of beta hung", project: "beta", first: true }, { lines: ["beta internals"] });
  faults.add({ at: now, area: "hooks", what: "alpha hook failed", project: "alpha", first: true }, { lines: ["alpha line"] });
  faults.add({ at: now, area: "daemon", what: "sweep failed", first: true }, { lines: ["line naming beta"] });
  d = {
    stateRoot: root, now: () => now, config: () => config, report: (r) => { reported.push(r); return !full; }, run: vi.fn(async () => ({ found: 0, did: [] })),
    switch: { config: () => config, save: (c) => { config = c; }, automatic: () => [], toManual: async () => {}, forget: () => {}, sync: () => {} },
  };
});

const titles = (by: PlannerActor, project?: string) => patrolList({}, { by, project }, d).map((f) => f.title).sort();

describe("what a reader sees", () => {
  it("what is worth a look stands apart from the open faults (t81)", () => {
    expect(statusLines(patrolState(d, { by: OP }))).toContain("3 open faults, 0 seen. By module");
    createFaults(root).add({ at: now, area: "done-steps", what: "the same refusal on many cards: No live check", project: "alpha", look: "cards" });
    expect(statusLines(patrolState(d, { by: OP }))).toContain("3 open faults, 0 seen, 1 worth a look. By module: daemon 1, crews 1, hooks 1.");
    expect(patrolList({ state: "look" }, { by: OP }, d).map(faultLine)).toEqual([expect.stringMatching(/done-steps +worth a look +1× .*the same refusal on many cards: No live check/)]);
  });
  it("the operator: everything", () => {
    expect(titles(OP)).toEqual(["alpha hook failed", "secret crew of beta hung", "sweep failed"]);
  });
  it("an agent: of another project only the kind of fault and when", () => {
    expect(titles(CAPTAIN, "alpha")).toEqual(["a fault in another project", "alpha hook failed", "sweep failed"]);
    const all = patrolList({}, { by: CAPTAIN, project: "alpha" }, d);
    expect(JSON.stringify(all)).not.toMatch(/beta/);
    for (const f of all) expect(JSON.stringify(patrolShow(f.id, { by: CAPTAIN, project: "alpha" }, d))).not.toMatch(/beta/);
    const own = all.find((f) => f.area === "hooks")!;
    expect(patrolShow(own.id, { by: CAPTAIN, project: "alpha" }, d).evidence[0].lines).toEqual(["alpha line"]);
  });
  it("an agent: not by naming that project, and nothing it wrote into a fault both have", async () => {
    const [read, , ] = createPatrolTools("captain", d);
    const own = { currentProject: () => "alpha" };
    const beta = createFaults(root).all().find((f) => f.projects.includes("beta"))!;
    expect(await read.run({ project: "beta", fault: beta.id }, "beta", own)).not.toMatch(/secret|internals/);
    const faults = createFaults(root);
    const f = faults.add({ at: now, area: "planner", what: "a card hangs: nothing reported", project: "beta", task: "t9", first: true })!;
    faults.repaired(f.id, "beta t9: secret branch", now);
    faults.add({ at: now + 1, area: "planner", what: "a card hangs: nothing reported", project: "alpha", task: "t2", first: true });
    const seen = JSON.stringify(patrolShow(f.id, { by: CAPTAIN, project: "alpha" }, d));
    expect(seen).not.toMatch(/beta|secret|t9/);
    expect(seen).toMatch(/t2/);
  });
  it("an agent: what the last run did without naming who for", async () => {
    fs.mkdirSync(path.join(root, "patrol"), { recursive: true });
    fs.writeFileSync(path.join(root, "patrol", "run-state.json"), JSON.stringify({ at: now, awakeSince: 0, told: [], last: { at: now, ms: 5, found: 2, did: ["repaired beta t9", "told the captain of beta", "restarted the daemon"] } }));
    expect(patrolState(d, { by: CAPTAIN, project: "alpha" }).lastRun!.did).toEqual(["repaired a card", "told a captain", "restarted the daemon"]);
    expect(patrolState(d, { by: OP }).lastRun!.did[0]).toBe("repaired beta t9");
    d.run = async () => ({ found: 1, did: ["repaired beta t9"] });
    expect((await patrolAct({ type: "run" }, { by: CREW }, d)).message).not.toMatch(/beta/);
    const said = createFaults(root).add({ at: now, area: "dashboard", what: "beta is blank", first: true, said: true });
    expect(patrolShow(said.id, { by: CAPTAIN, project: "alpha" }, d).fault.title).toBe("a fault that belongs to no project");
  });
  it("an agent: a line of the machine's log only by module, kind and time; an error of the machine without its words", () => {
    const faults = createFaults(root);
    const line = faults.add({ at: now, area: "messages", what: "delivery project=beta: secret failed", first: true, raw: true })!;
    const crash = faults.add({ at: now, area: "commands", what: "squadrant status crashed", error: { name: "TypeError", message: "beta secret", stack: "TypeError: beta secret\n    at run (/x/dist/index.js:1:2)" } })!;
    const text = (id: string) => JSON.stringify(patrolShow(id, { by: CAPTAIN, project: "alpha" }, d));
    expect(text(line.id)).not.toMatch(/beta|secret/);
    expect(text(crash.id)).not.toMatch(/beta|secret/);
    expect(text(crash.id)).toMatch(/squadrant status crashed.*at run/);
    expect(JSON.stringify(patrolShow(line.id, { by: OP }, d))).toMatch(/secret/);
  });
  it("searching does not find another project's words", () => {
    expect(patrolList({ search: "secret" }, { by: CAPTAIN, project: "alpha" }, d)).toEqual([]);
    expect(patrolList({ search: "secret" }, { by: OP }, d)).toHaveLength(1);
  });
});

describe("what a session may do", () => {
  const id = () => patrolList({}, { by: OP }, d).find((f) => f.area === "daemon")!.id;
  it("every session tells of a fault and starts a run", async () => {
    await patrolAct({ type: "report", what: "the tab went blank", area: "dashboard" }, { by: CREW, project: "alpha" }, d);
    expect(reported).toEqual([{ area: "dashboard", what: "the tab went blank", project: "alpha", first: true, said: true }]);
    await patrolAct({ type: "run" }, { by: CREW }, d);
    expect(d.run).toHaveBeenCalled();
    full = true;
    expect(await patrolAct({ type: "report", what: "the tab went blank" }, { by: CREW }, d)).toMatchObject({ ok: false, message: expect.stringMatching(/not saved/) });
    await expect(patrolAct({ type: "report", what: "x", area: "nope" }, { by: CREW }, d)).rejects.toThrow(/area/);
    await expect(patrolAct({ type: "report", what: " " }, { by: CREW }, d)).rejects.toThrow(/what happened/);
  });
  it("ignoring is for the commander, captains and the operator", async () => {
    await expect(patrolAct({ type: "ignore", fault: id(), why: "known" }, { by: CREW }, d)).rejects.toThrow(/commander, a captain or the operator/);
    const daemon = id();
    await patrolAct({ type: "ignore", fault: daemon, why: "known" }, { by: CAPTAIN }, d);
    expect(createFaults(root).all().find((f) => f.area === "daemon")!.state).toBe("ignored");
  });
  it("switching and limits are the operator's", async () => {
    await expect(patrolAct({ type: "off" }, { by: CAPTAIN }, d)).rejects.toThrow(/operator/);
    await patrolAct({ type: "off" }, { by: OP }, d);
    expect(config.defaults.patrol).toBe("off");
    expect((await patrolAct({ type: "report", what: "x" }, { by: CREW }, d)).message).toMatch(/off/);
    await patrolAct({ type: "set", every: 45 }, { by: OP }, d);
    expect(config.defaults.patrolEveryMinutes).toBe(45);
  });
});

describe("the MCP tools", () => {
  it("are two, built like the planner's", async () => {
    const tools = createPatrolTools("commander", d);
    expect(tools.map((t) => t.name)).toEqual(["patrol_status", "patrol_do"]);
    expect(await tools[0].run({}, "alpha", { currentProject: () => "alpha" })).toMatch(/Patrol is on[\s\S]*alpha hook failed/);
    expect(await tools[0].run({}, "alpha", { currentProject: () => "alpha" })).not.toMatch(/beta/);
  });
});

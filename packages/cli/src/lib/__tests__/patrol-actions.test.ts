import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PlannerActor, SquadrantConfig } from "@squadrant/shared";
import { createFaults, createHeals, type UpdateView } from "@squadrant/patrol";
import { faultLine, faultText, patrolAct, patrolList, patrolShow, patrolState, statusLines, type PatrolDeps } from "../patrol-actions.js";
import { createPatrolTools } from "../patrol-mcp-tools.js";

const OP: PlannerActor = { role: "operator", via: "cli" };
const CAPTAIN: PlannerActor = { role: "captain", via: "mcp" };
const CREW: PlannerActor = { role: "crew", via: "cli" };

let root: string;
let d: PatrolDeps;
let reported: unknown[];
let full: boolean;
let asked: Record<string, unknown>[];
let config: SquadrantConfig;
let update: UpdateView | undefined;
const now = Date.parse("2027-01-10T12:00:00Z");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-actions-"));
  reported = [];
  full = false;
  asked = [];
  update = undefined;
  config = { projects: {}, defaults: {} } as unknown as SquadrantConfig;
  const faults = createFaults(root);
  faults.add({ at: now, area: "crews", what: "secret crew of beta hung", project: "beta", first: true }, { lines: ["beta internals"] });
  faults.add({ at: now, area: "hooks", what: "alpha hook failed", project: "alpha", first: true }, { lines: ["alpha line"] });
  faults.add({ at: now, area: "daemon", what: "sweep failed", first: true }, { lines: ["line naming beta"] });
  d = {
    stateRoot: root, now: () => now, config: () => config, report: (r) => { reported.push(r); return !full; }, run: vi.fn(async () => ({ found: 0, did: [] })),
    switch: { config: () => config, save: (c) => { config = c; }, automatic: () => [], toManual: async () => {}, forget: () => {}, sync: () => {}, goOn: () => {} },
    update: () => update, back: async (confirm) => ({ ok: confirm, message: confirm ? "back" : "2 crews are live" }),
    call: async (msg) => { asked.push(msg); return { message: "the daemon's answer" }; },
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
  it("the build this Mac runs: the operator with captains and crews, an agent without", () => {
    update = { version: "0.50.0-dev.gbbbbbbbb", is: "waits", since: now, captains: ["beta"], before: "0.50.0", waits: { why: "1 crew is live (beta/c1)", since: now } };
    const says = statusLines(patrolState(d, { by: OP }), now);
    expect(says).toMatch(/This Mac runs develop bbbbbbbb since .*waits since .*1 crew is live \(beta\/c1\)\. Captains to restart for the new code: beta\. Back to 0\.50\.0: squadrant patrol back\./);
    expect(JSON.stringify(patrolState(d, { by: CAPTAIN, project: "alpha" }).update)).not.toMatch(/beta/);
  });
  it("going back is the operator's, or the commander's with their words, and asks before it interrupts something", async () => {
    await expect(patrolAct({ type: "back" }, { by: CAPTAIN }, d)).rejects.toThrow(/operator/);
    expect(await patrolAct({ type: "back" }, { by: OP }, d)).toMatchObject({ ok: false });
    expect(await patrolAct({ type: "back", confirm: true }, { by: { role: "commander", via: "mcp", word: "go back" } }, d)).toMatchObject({ ok: true });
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

describe("a fault with a healer", () => {
  const find = (area: string) => createFaults(root).all().find((f) => f.area === area)!.id;
  const healer: PlannerActor = { role: "captain", via: "cli", task: "t9" };
  beforeEach(() => {
    createHeals(root).put({ fault: find("crews"), project: "squadrant", task: "t9", starts: [now], attempts: 1, step: "plan", waits: { at: now, kind: "danger", text: "dangerous, rule 2" }, cause: { at: now, is: "found", title: "secret cause of beta", text: "" }, ticket: { url: "https://x/issues/1" }, history: [{ at: now, text: "a healer is started" }] });
  });
  it("shows where it stands, with card and ticket", () => {
    expect(patrolList({ state: "waits" }, { by: OP }, d)).toHaveLength(1);
    expect(patrolList({ search: "issues/1" }, { by: OP }, d)).toHaveLength(1);
    expect(faultText(patrolShow(find("crews"), { by: OP }, d))).toMatch(/waits for you[\s\S]*Cause \(found\): secret cause[\s\S]*card t9 of squadrant, attempt 1, ticket https:\/\/x\/issues\/1/);
    expect(statusLines(patrolState(d, { by: OP }))).toContain("0 being fixed, 1 waiting for the operator. 0 of 5 healers started today, at most 1 at work.");
  });
  it("its healer reads all of it; the captain of another card and another fault stay cut", () => {
    const id = find("crews");
    expect(patrolShow(id, { by: healer, project: "squadrant" }, d)).toMatchObject({ fault: { title: "secret crew of beta hung" }, evidence: [{ lines: ["beta internals"] }] });
    for (const w of [{ by: { ...healer, task: "t8" }, project: "squadrant" }, { by: healer, project: "beta2" }, { by: CAPTAIN, project: "squadrant" }]) {
      expect(JSON.stringify(patrolShow(id, w, d))).not.toMatch(/secret|internals/);
    }
    expect(JSON.stringify(patrolShow(find("daemon"), { by: healer, project: "squadrant" }, d))).not.toContain("line naming beta");
  });
  it("of a fault without a project, an agent of another project sees where the fix stands and not what the healer wrote", () => {
    createHeals(root).put({ fault: find("daemon"), project: "squadrant", task: "t10", starts: [now], attempts: 1, step: "plan", waits: { at: now, kind: "danger", text: "the plan's words" }, history: [{ at: now, text: "the history" }] });
    const f = patrolList({}, { by: CAPTAIN, project: "alpha" }, d).find((x) => x.id === find("daemon"))!;
    expect(f).toMatchObject({ stand: "waits", heal: { step: "plan" } });
    expect(JSON.stringify(f)).not.toMatch(/plan's words|the history/);
  });
  it("what changes a healing goes to the daemon, with who asks", async () => {
    const w = { by: healer, project: "squadrant" };
    expect(await patrolAct({ type: "cause", fault: "f-1", is: "found", title: "t", text: "x" }, w, d)).toEqual({ ok: true, message: "the daemon's answer" });
    await patrolAct({ type: "same", fault: "f-1", as: "#12" }, w, d);
    await patrolAct({ type: "heal", fault: "f-1" }, w, d);
    await patrolAct({ type: "tell-commander", text: "x" }, w, d);
    expect(asked).toEqual([
      { kind: "patrol-cause", project: "squadrant", fault: "f-1", is: "found", title: "t", text: "x", by: healer },
      { kind: "patrol-same", project: "squadrant", fault: "f-1", as: "#12", by: healer },
      { kind: "patrol-heal", fault: "f-1", by: healer }, { kind: "patrol-tell", project: "squadrant", text: "x", by: healer },
    ]);
    await expect(patrolAct({ type: "tell-commander", text: "x" }, { by: healer }, d)).rejects.toThrow(/project/);
  });
});

describe("the MCP tools", () => {
  it("name the healer's own actions only to a captain with a card", () => {
    const says = (role: Parameters<typeof createPatrolTools>[0]) => createPatrolTools(role, d)[1].description;
    expect(says("task-captain")).toContain('"type":"cause"');
    for (const r of ["commander", "captain", "open-captain"] as const) expect(says(r)).not.toContain('"type":"cause"');
  });
  it("are two, built like the planner's", async () => {
    const tools = createPatrolTools("commander", d);
    expect(tools.map((t) => t.name)).toEqual(["patrol_status", "patrol_do"]);
    expect(await tools[0].run({}, "alpha", { currentProject: () => "alpha" })).toMatch(/Patrol is on[\s\S]*alpha hook failed/);
    expect(await tools[0].run({}, "alpha", { currentProject: () => "alpha" })).not.toMatch(/beta/);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { reportFault, _resetReportCapForTest, type TaskRecord } from "@squadrant/shared";
import { createFaults, patrolStatus, withHeal, readRunState, runPatrol, watchPatrol, type RunDeps, type TakenBack } from "../index.js";

const MIN = 60_000;
let root: string;
let now: number;
let answers: boolean;
let did: string[];
let looks: number;
let online: boolean;
let lookedSince: number;
let hanging: { project: string; task: string; cause: string; says: string; repaired: boolean }[];
let crews: TaskRecord[];
let deps: RunDeps;
let installed: string;
let back: TakenBack | undefined;
let wrong: string | undefined;
let runs: number;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-run-"));
  now = Date.parse("2027-01-10T12:00:00Z");
  answers = true;
  did = [];
  looks = 0;
  online = true;
  lookedSince = -1;
  hanging = [];
  crews = [];
  installed = "";
  back = wrong = undefined;
  runs = 1;
  _resetReportCapForTest();
  deps = {
    stateRoot: root, daemonLog: path.join(root, "daemon.log"), now: () => now, on: () => true, everyMs: () => 30 * MIN, log: () => {},
    daemon: { job: () => ({ registered: true, runs, pid: 7 }), answers: async () => ({ answer: answers ? "answered" as const : "silent" as const, late: false }), load: () => ({ load: 1, cores: 10 }), busy: () => false, restart: () => { did.push("restart"); }, takeBack: async (why) => { did.push(`take back ${why}`); return back; } },
    follow: { installed: () => ({ version: installed || "0.50.0", npm: true }), on: () => true, newest: async () => "b".repeat(40), quiet: async () => ({ crews: [], steps: [] }), start: () => { did.push("update"); } },
    own: { build: () => installed || undefined, adopt: async () => { did.push("adopt"); return wrong; } },
    notify: (text) => { did.push(`notify ${text}`); },
    online: async () => online,
    look: async (since) => { looks++; lookedSince = since; return hanging; },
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

  it("without a network it pauses like in a sleep: hanging work is not looked for, the daemon and the faults are", async () => {
    crews = [{ id: "c1", project: "p", name: "c1", state: "working", lastHeartbeat: now } as TaskRecord];
    for (let i = 0; i < 40; i++) await step();
    online = false;
    looks = 0;
    for (let i = 0; i < 120; i++) await step();
    expect(looks).toBe(0);
    expect(did).toEqual([]);
    expect(readRunState(root)!.offline).toBe(true);
    reportFault({ area: "hooks", what: "stop failed", first: true }, { stateRoot: root });
    answers = false;
    await step();
    await step();
    expect(did).toEqual(["restart"]);
    expect(faults()).toEqual(["daemon fault 1", "hooks fault 1"]);
    answers = online = true;
    did.length = 0;
    const back = now;
    await step();
    expect(readRunState(root)!.offline).toBeUndefined();
    expect(looks).toBe(1);
    expect(lookedSince).toBe(back);
    for (let i = 0; i < 50; i++) await step();
    expect(did).toEqual([]);
    for (let i = 0; i < 45; i++) await step();
    expect(did).toHaveLength(1);
    expect(did[0]).toMatch(/captain p/);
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
    expect(createFaults(root).all().map((f) => f.title).sort()).toEqual(["a card hangs: a dialog is open", "a card hangs: nothing reported"]);
  });

  it("the same refusal on three cards is worth a look, over runs; off forgets the count (t81)", async () => {
    const file = path.join(root, "_planner", "demo", "events.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const refused = (task: string) => fs.appendFileSync(file, `${JSON.stringify({ seq: 1, at: now, project: "demo", task, kind: "report.refused", text: "The local gate refused the report: No live check. Run it.", by: { role: "daemon" }, said: ["No live check"] })}\n`);
    await step();
    for (const t of ["t1", "t1", "t2"]) { refused(t); await step(); }
    expect(faults()).toEqual([]);
    deps.on = () => false; await step(); deps.on = () => true; await step();
    for (const t of ["t3", "t4"]) { refused(t); await step(); }
    expect(faults()).toEqual([]);
    refused("t5"); await step();
    expect(faults()).toEqual(["done-steps look 3"]);
    const f = createFaults(root).all()[0];
    expect(f.title).toBe("the same refusal on many cards: No live check");
    expect(createFaults(root).evidence(f.id).map((e) => e.task).sort()).toEqual(["t3", "t4", "t5"]);
    refused("t6"); await step(); await step();
    expect(faults()).toEqual(["done-steps look 4"]);
    expect(patrolStatus({ stateRoot: root, on: true, everyMinutes: 30, faults: createFaults(root).all().map((x) => withHeal(x, undefined)), limits: { healers: 1, perDay: 5 } })).toMatchObject({ open: 0, seen: 0, look: 1 });
  });

  it("a repair that is done again and again is a fault, another line that repeats only worth a look", async () => {
    const at = () => new Date(now).toISOString();
    const log = (n: number, line: (i: number) => string) => fs.appendFileSync(deps.daemonLog, Array.from({ length: n }, (_, i) => `${line(i)}\n`).join(""));
    log(1, () => "before the first look");
    await step();
    log(19, (i) => `[squadrant-cli] ${at()} restart-trigger action=plist-write (no restart) pid=${i}`);
    log(499, (i) => `[squadrantd] ${at()} captain-channel: no session for project ${i}, falling back to pane`);
    await step();
    expect(faults()).toEqual([]);
    log(3, (i) => `[squadrant-cli] ${at()} restart-trigger action=plist-write (no restart) pid=${i}`);
    log(3, (i) => `[squadrantd] ${at()} captain-channel: no session for project ${i}, falling back to pane`);
    await step();
    await step();
    expect(faults()).toEqual(["daemon fault 1", "daemon look 1"]);
    expect(createFaults(root).all().map((f) => f.title).sort()).toEqual([
      "the same log line 500 times within 24 hours: captain-channel: no session for project #, falling back to pane",
      "the same repair 20 times within 24 hours: restart-trigger action=plist-write (no restart) pid=#",
    ]);
    // The next day it counts from the start, and it is the same record.
    now += 24 * 60 * MIN;
    log(20, (i) => `[squadrant-cli] ${at()} restart-trigger action=plist-write (no restart) pid=${i}`);
    await step();
    expect(faults()).toEqual(["daemon fault 2", "daemon look 1"]);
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

  const hung = (over: Partial<TaskRecord> = {}): TaskRecord => ({ id: "c1", name: "login", project: "flat", provider: "claude", mode: "interactive", state: "working", task: "x", createdAt: 0, lastHeartbeat: now, lastEvent: "x", heartbeatBudgetMs: 1, attempts: [], ...over });
  const minutes = async (n: number) => { for (let i = 0; i < n; i++) await step(); };

  it("waits an awake hour after a sleep, and tells of one hang once", async () => {
    await step();
    crews = [hung()];
    now += 8 * 60 * MIN;
    await minutes(55);
    expect(did).toEqual([]);
    await minutes(40);
    expect(did).toHaveLength(1);
    now += 8 * 60 * MIN;
    await minutes(100);
    expect(did).toHaveLength(1);
  });

  it("waits 30 awake minutes after a sleep for an open question", async () => {
    await step();
    crews = [hung({ state: "blocked", question: "which?" })];
    now += 8 * 60 * MIN;
    await step();
    expect(did).toEqual([]);
    await minutes(65);
    expect(did).toHaveLength(1);
  });

  it("does not tell again of a hang because something under it worked for one look", async () => {
    let working = false;
    deps.crewFacts = () => ({ working });
    crews = [hung({ lastHeartbeat: now - 90 * MIN })];
    await step();
    working = true;
    await step({ now: true });
    working = false;
    await step({ now: true });
    expect(did).toHaveLength(1);
  });

  it("collects nothing from the time it was off, and starts over", async () => {
    const log = (text: string) => fs.appendFileSync(deps.daemonLog, `[squadrantd] ${new Date(now).toISOString()} ${text}\n`);
    log("start");
    await step();
    answers = false;
    await step();
    reportFault({ area: "hooks", what: "left in the inbox", first: true }, { stateRoot: root });
    deps.on = () => false;
    await step();
    log("telegram send failed: one");
    crews = [hung({ lastHeartbeat: now - 90 * MIN })];
    now += 5 * 60 * MIN;
    await step();
    deps.on = () => true;
    await step();
    expect(faults()).toEqual([]);
    expect(did).toEqual([]);
    answers = true;
    log("telegram send failed: two");
    await step();
    expect(faults()).toEqual(["telegram seen 1"]);
  });

  it("leaves a slow daemon on a full machine alone, and records it once with the load", async () => {
    deps.daemon.load = () => ({ load: 60, cores: 10 });
    await step();
    deps.daemon.answers = async () => ({ answer: "timeout", late: false });
    deps.log = (l) => console.log(l);
    await step();
    await step();
    await step();
    expect(did).toEqual([]);
    const all = createFaults(root).all();
    expect(all.map((f) => [f.title, f.count])).toEqual([["the daemon answers too slowly: the machine is overloaded", 1]]);
    expect(createFaults(root).evidence(all[0]!.id)[0]!.lines).toEqual(["load 60 on 10 cores, daemon process 7"]);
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

describe("the installed build", () => {
  const titles = () => createFaults(root).all().map((f) => `${f.area} ${f.state}: ${f.title}`).sort();
  const crash = async (n: number) => { for (let i = 0; i < n; i++) { runs++; await step(); } };

  beforeEach(() => { installed = "0.50.0"; });

  it("starts the update of a develop build, and none while the daemon is down", async () => {
    installed = "0.50.0-dev.gaaaaaaaa";
    answers = false;
    await step();
    expect(did).toEqual([]);
    answers = true;
    await step();
    expect(did).toEqual(["update"]);
    expect(readRunState(root)!.last.did).toEqual(["started the update to develop bbbbbbbb"]);
  });

  it("a build that crash-loops is taken back before the operator has to do something", async () => {
    await step();
    back = { bad: "0.50.0-dev.gbbbbbbbb", back: "0.50.0", answers: true };
    await crash(2);
    // The taking back holds the run up, so that the first look at the network comes too late.
    let asks = 0;
    deps.online = async () => ++asks > 1;
    await crash(1);
    expect(readRunState(root)!.offline).toBeUndefined();
    deps.online = async () => true;
    expect(did).toHaveLength(2);
    expect(did[0]).toBe("take back the daemon kept crashing");
    expect(did[1]).toMatch(/^notify squadrant 0\.50\.0-dev\.gbbbbbbbb was taken back: .*0\.50\.0 runs again\. Updating is stopped/);
    expect(titles()).toEqual(["daemon repaired: the daemon starts again and again", "update fault: an update was taken back: the daemon kept crashing"]);
    // The restart by the taking back is no crash.
    runs++;
    for (let i = 0; i < 5; i++) await step();
    expect(did).toHaveLength(2);
  });

  it("a daemon that keeps crashing on the build before too is told as always, and nothing older is tried", async () => {
    await step();
    back = { bad: "b", back: "a", answers: false };
    await crash(3);
    back = undefined;
    did.length = 0;
    await crash(8);
    expect(did.filter((x) => x.startsWith("take back"))).toHaveLength(1);
    expect(did.filter((x) => x.startsWith("notify"))).toEqual([expect.stringMatching(/crash loop/)]);
  });

  it("when the taking back itself fails the operator is told at once", async () => {
    await step();
    deps.daemon.takeBack = async () => { throw new Error("EACCES"); };
    await crash(3);
    expect(did).toEqual([expect.stringMatching(/^notify .*crash loop/)]);
    expect(titles()).toContainEqual(expect.stringMatching(/^patrol fault: Patrol could not take the last update back: EACCES/));
  });

  it("takes its own copy from a build after 10 minutes without trouble", async () => {
    for (let i = 0; i < 10; i++) await step();
    expect(did).toEqual([]);
    await step();
    expect(did).toEqual(["adopt"]);
    // Another build, a crash and a sleep each begin the 10 minutes again.
    for (let i = 0; i < 20; i++) await step();
    expect(did).toEqual(["adopt"]);
    installed = "0.51.0"; did.length = 0;
    for (let i = 0; i < 6; i++) await step();
    runs++;
    for (let i = 0; i < 12; i++) await step();
    expect(did).toEqual([]);
    now += 60 * MIN;
    for (let i = 0; i < 10; i++) await step();
    expect(did).toEqual([]);
    await step();
    expect(did).toEqual(["adopt"]);
  });

  it("a build whose Patrol does not run is tried once, is a fault, and the next build is tried again", async () => {
    wrong = "SyntaxError: boom";
    for (let i = 0; i < 30; i++) await step();
    expect(did).toEqual(["adopt"]);
    expect(titles()).toEqual(["patrol fault: the installed build's Patrol does not run, so the copy from before stays"]);
    installed = "0.51.0"; wrong = undefined;
    for (let i = 0; i < 11; i++) await step();
    expect(did).toEqual(["adopt", "adopt"]);
  });
});

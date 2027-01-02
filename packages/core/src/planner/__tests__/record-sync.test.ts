import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ControlEvent, SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { keepHookEntry } from "../inbox.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { statusText } from "../status-text.js";
import { CMD, crewRecord, OP, WED } from "./helpers.js";

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

function setup(root = mkdtempSync(join(tmpdir(), "planner-rt-"))) {
  const s = {
    root, now: WED, calls: [] as string[], operator: [] as string[], commander: [] as string[], morning: [] as string[], intoRole: [] as string[],
    activity: {} as Record<string, SessionActivity["activity"]>, activityAt: {} as Record<string, number>, crews: {} as Record<string, TaskRecord>,
    gate: undefined as Promise<void> | undefined, fail: {} as Partial<Record<"start" | "deliver" | "resume" | "end", string>>, hang: false, pr: "open" as "open" | "merged", branchPr: undefined as "open" | "merged" | undefined, sessions: [] as ReturnType<PlannerHost["sessions"]>,
    /** Which session each pane follows ("x" when a test does not care), and the conversations that run. */
    follows: {} as Record<string, string>, runs: [] as string[],
  };
  const step = async (what: "start" | "deliver" | "resume" | "close" | "pick" | "end", line: string) => {
    s.calls.push(line);
    if (s.hang) await new Promise(() => {});
    if (s.gate) await s.gate;
    const why = s.fail[what as "start"];
    if (why) throw new Error(why);
  };
  const host: PlannerHost = {
    start: (p, t) => step("start", `start ${t}`),
    resume: (p, t, m) => step("resume", `resume ${t}: ${m ?? ""}`),
    deliver: (p, t, from, text) => step("deliver", `deliver ${t}: ${text}`),
    close: async (p, t) => { await step("close", `close ${t}`); s.activity[taskPaneKey(p, t)] = s.activity[`crew:crew-${t}`] = "ended"; },
    end: async (p, t) => { await step("end", `end ${t}`); s.activity[taskPaneKey(p, t)] = s.activity[`crew:crew-${t}`] = "ended"; return `Closed the session of ${t}`; },
    pick: (p, t, o) => step("pick", `pick ${t} ${o}`),
    prState: async () => s.pr,
    prOf: async (cwd) => (s.branchPr && cwd === "/w/alpha/.worktrees/t1" ? { url: "https://github.com/x/y/pull/9", state: s.branchPr } : undefined),
    sessions: () => s.sessions, runs: (id) => s.runs.includes(id),
    notice: async () => {},
    options: async (_p, t) => { s.calls.push(`options ${t}`); return ["Yes", "No"]; },
    showTab: async (_p, t) => { s.calls.push(`show ${t}`); },
  };
  const config = { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true }, off: { path: "/w/off", captainName: "o" } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => config, now: () => s.now, log: () => {},
    crew: (_p, id) => s.crews[id],
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: s.follows[k] ?? "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.activityAt[k] ?? s.now } : undefined),
    bind: (k, _p, h) => { s.activity[k] = "idle"; s.activityAt[k] = s.now; s.follows[k] = h.sessionId!; s.calls.push(`bind ${k}`); }, host: () => host, intoRole: (_p, t) => { s.intoRole.push(t); },
    toCommander: async (_p, t) => { s.commander.push(t); }, toOperator: (_p, _id, t) => { s.operator.push(t); }, morning: (_p, t) => { s.morning.push(t); },
    crewTier: () => "alert_only",
  });
  const tick = async (ms = 1000) => { s.now += ms; planner.tick(); await flush(); };
  const act = async (a: object, by: object = OP) => { s.now += 1000; const r = planner.act("alpha", a, by); await flush(); return r; };
  const task = (id: string) => planner.board().tasks.find((t) => t.id === id)!;
  /** A captain's session, up and working on its task. */
  const captainUp = async (id: string) => {
    planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}` });
    s.activity[taskPaneKey("alpha", id)] = "busy";
    planner.prompted("alpha", { task: id, text: "📨 daemon → side.open" });
  };
  const crewUp = (id: string) => {
    const c = `crew-${id}`;
    planner.holder("alpha", id, { role: "crew", name: id, crewTaskId: c, agent: "claude", sessionId: `s-${id}` });
    s.crews[c] = crewRecord(c, "working", { name: id }); s.activity[`crew:${c}`] = "busy";
    planner.prompted("alpha", { crewTaskId: c, text: "📨 brief" });
  };
  /** What the daemon does with a crew's event: the record first, then the notice. */
  const crewSays = (id: string, state: TaskRecord["state"], ev: ControlEvent, message: string) => {
    const rec = { ...s.crews[ev.id], state }; s.crews[ev.id] = rec;
    planner.onCrewEvent(rec, ev);
    return planner.routeNotice({ project: "alpha", message, record: rec, event: ev });
  };
  return { s, config, planner, tick, act, task, captainUp, crewUp, crewSays };
}

type Setup = ReturnType<typeof setup>;

/** A hard task with its captain up. */
async function hard(x: Setup) {
  await x.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard" });
  await x.captainUp("t1");
}
/** What the hooks of that captain's session report when its turn ends. */
const turnEnds = (x: Setup, waits = false) => {
  x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
  x.planner.stopped("alpha", { task: "t1", waits, at: x.s.now });
};
const nudges = (x: Setup) => x.planner.task("alpha", "t1")!.messages.filter((m) => m.kind === "nudge");
const CAPTAIN = { role: "captain", via: "mcp", task: "t1" };
const wait = async (x: Setup, minutes: number) => { for (let i = 0; i < minutes * 6; i++) await x.tick(10_000); };

describe("a captain that ends its turn without a report", () => {
  it("gets one message, and only one; then the operator sees that it waits, with one notice", async () => {
    const x = setup();
    await hard(x);
    turnEnds(x);
    await x.tick(30_000);
    expect(nudges(x)).toEqual([]);
    await x.tick(40_000);
    await x.tick();
    expect(nudges(x)).toMatchObject([{ state: "delivered", from: "daemon", text: expect.stringMatching(/report\.ask.*report\.plan-ready.*report\.finished.*report\.gave-up/s) }]);
    expect(x.task("t1").waiting).toBeUndefined();
    // the captain takes the message and ends the turn silent again
    x.planner.prompted("alpha", { task: "t1", text: "📨 daemon → task.message" });
    await x.tick();
    turnEnds(x);
    await wait(x, 10);
    expect(nudges(x)).toHaveLength(1);
    expect(x.task("t1")).toMatchObject({ column: "waiting", waiting: { kind: "silent" } });
    expect(statusText(x.planner.board())).toContain("without a report");
    expect(x.s.operator.filter((t) => t.includes("without a report"))).toHaveLength(1);
  });

  it("is asked again after the operator typed, not after a change it made itself", async () => {
    const x = setup();
    await hard(x);
    turnEnds(x);
    await wait(x, 2);
    await x.act({ type: "task.edit", id: "t1", text: "clearer" }, CAPTAIN);
    turnEnds(x);
    await wait(x, 2);
    expect(nudges(x)).toHaveLength(1);
    x.planner.prompted("alpha", { task: "t1", text: "and?" });
    expect(x.task("t1").waiting).toBeUndefined();
    turnEnds(x);
    await wait(x, 2);
    expect(nudges(x)).toHaveLength(2);
  });

  it("is left alone while its crew works, for as long as that takes", async () => {
    const x = setup();
    await hard(x);
    x.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: CAPTAIN });
    x.crewUp("t2");
    turnEnds(x);
    await wait(x, 10);
    expect(nudges(x)).toEqual([]);
  });

  it("is left alone while its crew is called stalled in a long command", async () => {
    const x = setup();
    await hard(x);
    x.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: CAPTAIN });
    x.crewUp("t2");
    x.s.crews["crew-t2"] = { ...x.s.crews["crew-t2"]!, state: "stalled" };
    turnEnds(x);
    await wait(x, 10);
    expect(x.task("t2").light).toBe("stalled");
    expect(nudges(x)).toEqual([]);
  });

  it.each([
    ["a question is open", { type: "report.ask", id: "t1", question: "which?" }],
    ["a plan waits", { type: "report.plan-ready", id: "t1", note: "plan" }],
    ["it reported finished", { type: "report.finished", id: "t1", note: "done" }],
    ["it gave up", { type: "report.gave-up", id: "t1", reason: "no" }],
  ])("is left alone while %s", async (_why, report) => {
    const x = setup();
    await hard(x);
    await x.act(report, CAPTAIN);
    turnEnds(x);
    await wait(x, 3);
    expect(nudges(x)).toEqual([]);
  });

  it("is left alone while it waits for a background task or a wakeup, and after a turn that never ended", async () => {
    const x = setup();
    await hard(x);
    turnEnds(x, true);
    await wait(x, 3);
    expect(nudges(x)).toEqual([]);
    // interrupted: the session is idle, but no turn-end was reported after the last prompt
    x.planner.prompted("alpha", { task: "t1", text: "stop" });
    await wait(x, 3);
    expect(nudges(x)).toEqual([]);
  });
});

/** An easy task with its crew up, started by the commander: no captain. */
async function easy(x: Setup) {
  await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" });
  x.crewUp("t1");
}
/** A captain's task with a crew of its own at work on t2. */
async function withCrew(x: Setup) {
  await hard(x);
  await x.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", step: "2.1", by: CAPTAIN });
  x.crewUp("t2");
}
/** The hooks of a crew's session report that its turn ended. */
const crewTurnEnds = (x: Setup, id: string, waits = false) => {
  x.s.activity[`crew:crew-${id}`] = "idle"; x.s.activityAt[`crew:crew-${id}`] = x.s.now;
  x.planner.stopped("alpha", { crewTaskId: `crew-${id}`, waits, at: x.s.now });
};
const crewTakes = (x: Setup, id: string, text = "📨 daemon → task.message") => {
  x.s.activity[`crew:crew-${id}`] = "busy"; x.s.activityAt[`crew:crew-${id}`] = x.s.now;
  x.planner.prompted("alpha", { crewTaskId: `crew-${id}`, text });
};
const sentTo = (x: Setup, id: string, kind: string) => x.planner.task("alpha", id)!.messages.filter((m) => m.kind === kind);

describe("a crew that ends its turn without a signal, on Manual (t49)", () => {
  it("without a captain: is asked once, then the card waits for the operator, with one notice", async () => {
    const x = setup();
    await easy(x);
    crewTurnEnds(x, "t1");
    await x.tick(30_000);
    expect(nudges(x)).toEqual([]);
    await x.tick(40_000);
    await x.tick();
    expect(nudges(x)).toMatchObject([{ state: "delivered", from: "daemon", text: expect.stringContaining("your crew signal") }]);
    expect(x.task("t1").waiting).toBeUndefined();
    crewTakes(x, "t1");
    await x.tick();
    crewTurnEnds(x, "t1");
    await wait(x, 10);
    expect(nudges(x)).toHaveLength(1);
    expect(x.task("t1")).toMatchObject({ column: "waiting", waiting: { kind: "silent" } });
    expect(x.s.operator.filter((t) => t.includes("without a report"))).toHaveLength(1);
  });

  it("with a captain: the captain is told, not the operator, and is not asked itself before that", async () => {
    const x = setup();
    await withCrew(x);
    turnEnds(x);
    crewTurnEnds(x, "t2");
    await wait(x, 2);
    expect(sentTo(x, "t2", "nudge")).toHaveLength(1);
    crewTakes(x, "t2");
    await x.tick();
    crewTurnEnds(x, "t2");
    await x.tick(5000);
    expect(nudges(x)).toEqual([]);
    await wait(x, 1);
    expect(sentTo(x, "t1", "crew-report")).toMatchObject([{ state: "delivered", text: expect.stringMatching(/t2 "Kid" \(step 2\.1\).*without a signal.*crew_read.*crew_send/s) }]);
    expect(x.task("t2").waiting).toBeUndefined();
    expect(x.s.operator).toEqual([]);
    // The captain does nothing about it: then it is asked, and after that the operator sees it.
    x.planner.prompted("alpha", { task: "t1", text: "📨 daemon" });
    turnEnds(x);
    await wait(x, 2);
    expect(nudges(x)).toHaveLength(1);
    x.planner.prompted("alpha", { task: "t1", text: "📨 daemon" });
    turnEnds(x);
    await wait(x, 1);
    expect(x.task("t1").waiting).toMatchObject({ kind: "silent" });
  });

  it("with a captain whose card has ended: the operator is told", async () => {
    const x = setup();
    await withCrew(x);
    crewTurnEnds(x, "t2");
    await wait(x, 2);
    crewTakes(x, "t2");
    crewTurnEnds(x, "t2");
    await x.act({ type: "report.finished", id: "t1", note: "done" }, CAPTAIN);
    await x.act({ type: "task.done", id: "t1", keepSessions: true });
    await wait(x, 1);
    expect(x.task("t2").stage).toBe("progress");
    expect(x.task("t2").waiting).toMatchObject({ kind: "silent" });
  });

  it("is told once more when its captain answered it and it stops silently again", async () => {
    const x = setup();
    await withCrew(x);
    for (let round = 1; round <= 2; round++) {
      crewTurnEnds(x, "t2");
      await wait(x, 2);
      crewTakes(x, "t2");
      crewTurnEnds(x, "t2");
      await wait(x, 1);
      expect(sentTo(x, "t1", "crew-report")).toHaveLength(round);
      x.planner.captainSent("alpha", "crew-t2", "go on with the footer", CAPTAIN);
      expect(x.planner.task("alpha", "t2")!.nudge).toBeUndefined();
      crewTakes(x, "t2", "go on with the footer");
      await x.tick();
    }
  });

  it.each<[string, (x: Setup) => unknown]>([
    ["it waits for a background task or a wakeup", (x) => crewTurnEnds(x, "t2", true)],
    ["it asked something", (x) => { x.crewSays("t2", "blocked", { type: "task.blocked", id: "crew-t2", question: "which?" } as unknown as ControlEvent, "asks"); crewTurnEnds(x, "t2"); }],
    ["it signalled done", (x) => { x.crewSays("t2", "done", { type: "task.done", id: "crew-t2", message: "built" } as unknown as ControlEvent, "done"); crewTurnEnds(x, "t2"); }],
    ["its captain got its last words", (x) => { crewTurnEnds(x, "t2"); x.crewSays("t2", "awaiting-input", { type: "task.turn.completed", id: "crew-t2", turnId: "1", lastMessage: "Built it.", reply: true }, "CREW IDLE: Built it."); }],
    ["its turn died on an API error, which its captain was told", (x) => { x.s.activity["crew:crew-t2"] = "idle"; x.s.activityAt["crew:crew-t2"] = x.s.now + 1; x.crewSays("t2", "awaiting-input", { type: "task.turn.failed", id: "crew-t2", turnId: "1", error: "529" }, "CREW TURN FAILED"); }],
  ])("is left alone while %s", async (_why, ends) => {
    const x = setup();
    await withCrew(x);
    ends(x);
    const told = sentTo(x, "t1", "crew-report").length;
    await wait(x, 20);
    expect(sentTo(x, "t2", "nudge")).toEqual([]);
    expect(sentTo(x, "t1", "crew-report")).toHaveLength(told);
  });

  it("plain words that nobody got do not count as told", async () => {
    const x = setup();
    await withCrew(x);
    crewTurnEnds(x, "t2");
    x.crewSays("t2", "awaiting-input", { type: "task.turn.completed", id: "crew-t2", turnId: "1", lastMessage: "Built it." }, "CREW IDLE: Built it.");
    await wait(x, 2);
    expect(sentTo(x, "t2", "nudge")).toHaveLength(1);
  });

  it("a crew without Claude's hooks is followed by its own events", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" });
    x.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "crew-t1", agent: "codex", sessionId: "s-t1" });
    x.s.crews["crew-t1"] = crewRecord("crew-t1", "working", { name: "t1", provider: "codex" });
    const says = (state: TaskRecord["state"], ev: ControlEvent) => { const rec = x.s.crews["crew-t1"] = { ...x.s.crews["crew-t1"]!, state }; x.planner.onCrewEvent(rec, ev); };
    says("working", { type: "task.first-turn.confirmed", id: "crew-t1" } as unknown as ControlEvent);
    says("awaiting-input", { type: "task.turn.completed", id: "crew-t1", turnId: "1" });
    await wait(x, 2);
    expect(nudges(x)).toHaveLength(1);
    says("working", { type: "task.turn.started", id: "crew-t1", turnId: "2" });
    await wait(x, 2);
    says("awaiting-input", { type: "task.turn.completed", id: "crew-t1", turnId: "2" });
    await wait(x, 1);
    expect(x.task("t1").waiting).toMatchObject({ kind: "silent" });
  });
});

describe("a turn that a person cut off (Esc, a denied permission), on Manual (t49)", () => {
  /** Idle, and no hook said that the turn ended. */
  const cut = (x: Setup, key: string) => { x.s.now += 1000; x.s.activity[key] = "idle"; x.s.activityAt[key] = x.s.now; };
  const captainKey = taskPaneKey("alpha", "t1");
  const CUT = "its turn was cut off and nothing was said since";

  it.each(["captain", "crew without a captain"])("of a %s: one notice after 10 minutes, and the session is not asked", async (who) => {
    const x = setup();
    if (who === "captain") await hard(x); else await easy(x);
    cut(x, who === "captain" ? captainKey : "crew:crew-t1");
    await wait(x, 9);
    expect(x.task("t1").waiting).toBeUndefined();
    await wait(x, 20);
    expect(x.task("t1")).toMatchObject({ column: "waiting", waiting: { kind: "silent", text: CUT } });
    expect(x.s.operator.filter((t) => t.includes(CUT))).toHaveLength(1);
    expect(nudges(x)).toEqual([]);
  });

  it("of a crew with a captain: the captain is told, with what to look at first", async () => {
    const x = setup();
    await withCrew(x);
    turnEnds(x);
    cut(x, "crew:crew-t2");
    await wait(x, 9);
    expect(nudges(x)).toEqual([]);
    await wait(x, 2);
    expect(sentTo(x, "t1", "crew-report")).toMatchObject([{ text: expect.stringMatching(/cut off by a person.*only when you know why.*report\.ask/s) }]);
    expect(x.task("t2").waiting).toBeUndefined();
    expect(sentTo(x, "t2", "nudge")).toEqual([]);
    expect(x.s.operator).toEqual([]);
  });

  it("is over with the next word, and a turn that ends after it counts like any other", async () => {
    const x = setup();
    await hard(x);
    cut(x, captainKey);
    await wait(x, 11);
    x.planner.prompted("alpha", { task: "t1", text: "go on" });
    expect(x.task("t1").waiting).toBeUndefined();
    expect(x.planner.task("alpha", "t1")!.nudge).toBeUndefined();
    turnEnds(x);
    await wait(x, 2);
    expect(nudges(x)).toHaveLength(1);
  });

  it("a message to it after the notice gives no second one, and ends it when its turn begins", async () => {
    const x = setup();
    await easy(x);
    cut(x, "crew:crew-t1");
    await wait(x, 11);
    await x.act({ type: "task.tell", id: "t1", text: "go on" }, CMD);
    await wait(x, 20);
    expect(x.s.operator.filter((t) => t.includes(CUT))).toHaveLength(1);
    crewTakes(x, "t1", "📨 commander → task.message");
    expect(x.task("t1").waiting).toBeUndefined();
    expect(x.planner.task("alpha", "t1")!.nudge).toBeUndefined();
  });

  it("is one notice, however often the operator changes the card", async () => {
    const x = setup();
    await hard(x);
    cut(x, captainKey);
    await wait(x, 11);
    for (const title of ["Returns 2", "Returns 3"]) {
      await x.act({ type: "task.edit", id: "t1", title });
      await wait(x, 12);
      expect(x.task("t1").waiting).toMatchObject({ kind: "silent", text: CUT });
    }
    expect(x.s.operator.filter((t) => t.includes(CUT))).toHaveLength(1);
  });

  it("is one message to its captain, also when that edits the card or sends words that begin no turn", async () => {
    const x = setup();
    await withCrew(x);
    cut(x, "crew:crew-t2");
    await wait(x, 11);
    await x.act({ type: "task.edit", id: "t2", text: "clearer" }, CAPTAIN);
    await wait(x, 12);
    x.planner.captainSent("alpha", "crew-t2", "go on", CAPTAIN);
    await wait(x, 12);
    expect(sentTo(x, "t1", "crew-report")).toHaveLength(1);
  });

  it("is one notice, also when a crew of that captain works and stops meanwhile", async () => {
    const x = setup();
    await withCrew(x);
    crewTurnEnds(x, "t2");
    x.crewSays("t2", "awaiting-input", { type: "task.turn.completed", id: "crew-t2", turnId: "1", lastMessage: "Built it.", reply: true }, "CREW IDLE: Built it.");
    await x.tick();
    cut(x, captainKey);
    await wait(x, 11);
    crewTakes(x, "t2", "and the footer");
    await wait(x, 2);
    crewTurnEnds(x, "t2", true);
    await wait(x, 2);
    x.s.activity["crew:crew-t2"] = "ended";
    await wait(x, 12);
    expect(x.s.operator.filter((t) => t.includes(CUT))).toHaveLength(1);
  });

  it("does not outlive its turn: a turn end that is reported after all is asked about like any other", async () => {
    const x = setup();
    await hard(x);
    cut(x, captainKey);
    await wait(x, 11);
    turnEnds(x);
    expect(x.task("t1").waiting).toBeUndefined();
    await wait(x, 2);
    expect(nudges(x)).toHaveLength(1);
  });

  it("of a captain whose crew waits for its answer: the operator is told, with the crew", async () => {
    const x = setup();
    await withCrew(x);
    x.crewSays("t2", "blocked", { type: "task.blocked", id: "crew-t2", question: "which?" } as unknown as ControlEvent, "asks");
    await x.tick();
    cut(x, captainKey);
    await wait(x, 11);
    expect(x.task("t1").waiting).toMatchObject({ kind: "silent", text: `${CUT}; its crew on t2 waits for an answer` });
    expect(x.s.operator.filter((t) => t.includes("t2 waits for an answer"))).toHaveLength(1);
    expect(nudges(x)).toEqual([]);
  });

  it("a captain that ended its turn itself while its crew asks is not asked by the daemon: that is Patrol's after 30 minutes", async () => {
    const x = setup();
    await withCrew(x);
    x.crewSays("t2", "blocked", { type: "task.blocked", id: "crew-t2", question: "which?" } as unknown as ControlEvent, "asks");
    await x.tick();
    x.planner.prompted("alpha", { task: "t1", text: "📨 crew → asks" });
    turnEnds(x);
    await wait(x, 20);
    expect(nudges(x)).toEqual([]);
    expect(x.s.operator).toEqual([]);
  });

  it("of a captain whose crew works: nobody is told", async () => {
    const x = setup();
    await withCrew(x);
    cut(x, captainKey);
    await wait(x, 20);
    expect(x.s.operator).toEqual([]);
  });

  const automatic = async (x: Setup, inRun: boolean) => {
    mkdirSync(join(x.s.root, "docs", "alpha"), { recursive: true });
    writeFileSync(join(x.s.root, "docs", "alpha", "done.yaml"), "pre-done:\n  - run: 'true'\n    review: true\n");
    await x.act({ type: "goal.create", text: "Ship", horizon: "week" });
    await x.act({ type: "task.link", id: "t1", goal: "g1" });
    if (inRun) await x.act({ type: "goal.order", id: "g1", order: "t1" });
    if (inRun) await x.act({ type: "goal.include", id: "g1", go: true });
    await x.act({ type: "mode.set", mode: "automatic" });
  };
  it("is told on Automatic too for a card outside the run, which Patrol leaves alone", async () => {
    const x = setup();
    await hard(x);
    await automatic(x, false);
    cut(x, captainKey);
    await wait(x, 11);
    expect(x.task("t1").waiting).toMatchObject({ kind: "silent", text: CUT });
  });

  it.each<[string, (x: Setup) => unknown]>([
    ["an API error ended it", (x) => { cut(x, captainKey); x.planner.turnFailed(captainKey, "529"); }],
    ["the session was closed in it and opened again without a word", (x) => { x.planner.holder("alpha", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", sessionId: "s-t1" }); cut(x, captainKey); }],
    ["its tab was closed in it by hand and the session came back without a word", async (x) => { x.s.now += 1000; x.s.activity[captainKey] = "ended"; x.s.activityAt[captainKey] = x.s.now; await x.tick(); cut(x, captainKey); }],
    ["the words began no turn", (x) => { x.s.activity[captainKey] = "idle"; x.s.activityAt[captainKey] = x.s.now - 1; }],
    ["automatic mode decides for its goal: Patrol asks", async (x) => { await automatic(x, true); cut(x, captainKey); }],
  ])("is not told when %s", async (_why, ends) => {
    const x = setup();
    await hard(x);
    await ends(x);
    await wait(x, 20);
    expect(x.task("t1").waiting).toBeUndefined();
    expect(nudges(x)).toEqual([]);
  });
});

describe("a crew that the operator took over (t49)", () => {
  const hold = (x: Setup, id: string, on: boolean) => {
    const { operatorHold: _was, ...rec } = x.s.crews[`crew-${id}`]!;
    x.s.crews[`crew-${id}`] = on ? { ...rec, operatorHold: { since: x.s.now } } : rec;
  };
  const cut = (x: Setup, id: string) => { x.s.now += 1000; x.s.activity[`crew:crew-${id}`] = "idle"; x.s.activityAt[`crew:crew-${id}`] = x.s.now; };

  it.each([["ended", crewTurnEnds], ["was cut off", cut]] as const)("nobody is asked or told while its turn %s, until it is handed back", async (how, stops) => {
    const x = setup();
    await withCrew(x);
    turnEnds(x);
    hold(x, "t2", true);
    stops(x, "t2");
    await wait(x, 30);
    expect([...sentTo(x, "t2", "nudge"), ...sentTo(x, "t1", "crew-report"), ...nudges(x)]).toEqual([]);
    expect(x.s.operator).toEqual([]);
    hold(x, "t2", false);
    await wait(x, 1);
    expect(sentTo(x, "t2", "nudge")).toHaveLength(how === "ended" ? 1 : 0);
    expect(sentTo(x, "t1", "crew-report")).toHaveLength(how === "ended" ? 0 : 1);
  });

  it.each([["ended", crewTurnEnds], ["was cut off", cut]] as const)("without a captain: no notice while its turn %s", async (_how, stops) => {
    const x = setup();
    await easy(x);
    hold(x, "t1", true);
    stops(x, "t1");
    await wait(x, 30);
    expect(nudges(x)).toEqual([]);
    expect(x.task("t1").waiting).toBeUndefined();
    expect(x.s.operator).toEqual([]);
  });

  it("Patrol does not ask it either, until it is handed back", async () => {
    const x = setup();
    await easy(x);
    hold(x, "t1", true);
    x.s.activity["crew:crew-t1"] = "idle"; x.s.activityAt["crew:crew-t1"] = x.s.now;
    x.crewSays("t1", "awaiting-input", { type: "task.turn.failed", id: "crew-t1", turnId: "1", error: "529" }, "CREW TURN FAILED"); // only Patrol asks after that
    await wait(x, 10);
    const found = [{ project: "alpha", task: "t1", cause: "no-report", says: "seen", since: 0 }];
    await x.planner.patrolFindings(found as never);
    expect(nudges(x)).toEqual([]);
    hold(x, "t1", false);
    await x.planner.patrolFindings(found as never);
    expect(nudges(x)).toHaveLength(1);
  });

  it("reopened without a word after its captain got its last words, it is not asked", async () => {
    const x = setup();
    await withCrew(x);
    crewTurnEnds(x, "t2");
    x.crewSays("t2", "awaiting-input", { type: "task.turn.completed", id: "crew-t2", turnId: "1", lastMessage: "Built it.", reply: true }, "CREW IDLE: Built it.");
    x.planner.holder("alpha", "t2", { role: "crew", name: "t2", crewTaskId: "crew-t2", agent: "claude", sessionId: "s-t2" });
    await wait(x, 5);
    expect(sentTo(x, "t2", "nudge")).toEqual([]);
  });
});

describe("an answer in the question dialog", () => {
  const asked = async (x: Setup) => { await hard(x); await x.act({ type: "report.ask", id: "t1", question: "which colour?" }, CAPTAIN); x.s.now += 1000; };

  it("is the operator's word, like typed text", async () => {
    const x = setup();
    await asked(x);
    x.planner.answered("alpha", { task: "t1", text: "which colour? red", at: x.s.now });
    expect(x.planner.task("alpha", "t1")).toMatchObject({ operatorPrompt: { text: "which colour? red" } });
    expect(x.planner.task("alpha", "t1")!.question).toBeUndefined();
  });

  it("is not when squadrant crew answer gave it; the next one is again", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" });
    x.crewUp("t1");
    x.crewSays("t1", "blocked", { type: "task.blocked", id: "crew-t1", question: "which?" } as unknown as ControlEvent, "asks");
    x.s.now += 1000;
    x.planner.carried("alpha", { crewTaskId: "crew-t1", at: x.s.now });
    x.planner.answered("alpha", { crewTaskId: "crew-t1", text: "which? A", at: x.s.now + 500 });
    expect(x.planner.task("alpha", "t1")!.question).toMatchObject({ text: "which?" });
    x.planner.answered("alpha", { crewTaskId: "crew-t1", text: "which? B", at: x.s.now + 900 });
    expect(x.planner.task("alpha", "t1")!.question).toBeUndefined();
  });
});

describe("what the hooks report while the daemon is down", () => {
  it("is applied once, in order, with the time it was typed", async () => {
    const a = setup();
    await hard(a);
    await a.act({ type: "report.ask", id: "t1", question: "which colour?" }, CAPTAIN);
    const typed = a.s.now + 5_000;
    const keep = (e: object) => keepHookEntry(join(a.s.root, "state"), { project: "alpha", task: "t1", ...e } as never);
    keep({ kind: "scheduled", at: typed - 1, text: "check again" });
    keep({ kind: "prompted", at: typed, text: "green" });
    keep({ kind: "prompted", at: typed + 1, text: "check again" });
    const b = setup(a.s.root);
    b.s.now = typed + 60_000;
    b.planner.boot();
    b.planner.drain();
    expect(b.planner.task("alpha", "t1")!.operatorPrompt).toEqual({ at: typed, text: "green" });
    expect(b.planner.events("alpha").filter((e) => e.kind === "question.answered")).toMatchObject([{ at: typed }]);
    expect(readdirSync(join(a.s.root, "state", "_planner", "_inbox"))).toEqual([]);
  });

  it("does not accept a plan that was reported after it was typed", async () => {
    const x = setup();
    await hard(x);
    const typed = x.s.now;
    x.s.now += 60_000;
    await x.act({ type: "report.plan-ready", id: "t1", note: "plan" }, CAPTAIN);
    keepHookEntry(join(x.s.root, "state"), { project: "alpha", task: "t1", kind: "prompted", at: typed, text: "yes" });
    await expect(x.act({ type: "task.accept-plan", id: "t1" }, CAPTAIN)).rejects.toThrow("has not answered");
  });
});

describe('the operator\'s typed "done", passed on by the captain', () => {
  const done = { type: "task.done", id: "t1" };

  it("does not count when it was typed before the finished report, also when it is applied after it", async () => {
    const x = setup();
    await hard(x);
    const typed = x.s.now;
    x.s.now += 60_000;
    await x.act({ type: "report.finished", id: "t1", note: "built" }, CAPTAIN);
    keepHookEntry(join(x.s.root, "state"), { project: "alpha", task: "t1", kind: "prompted", at: typed, text: "done" });
    await expect(x.act(done, CAPTAIN)).rejects.toThrow("has not typed in this tab since you reported finished");
    expect(x.task("t1").stage).not.toBe("done");
  });

  it.each(["prompted", "answered"] as const)("counts when it came after the report (%s), also kept while the daemon was down", async (kind) => {
    const x = setup();
    await hard(x);
    await x.act({ type: "report.finished", id: "t1", note: "built" }, CAPTAIN);
    keepHookEntry(join(x.s.root, "state"), { project: "alpha", task: "t1", kind, at: x.s.now + 500, text: "done" });
    await x.act(done, CAPTAIN);
    expect(x.task("t1").stage).toBe("done");
  });
});

describe("a session whose start the daemon never heard", () => {
  it("is followed when it runs, and left as lost when it does not", async () => {
    const x = setup();
    await hard(x);
    delete x.s.activity[taskPaneKey("alpha", "t1")]; // the daemon was down: nothing is known of the pane
    await x.tick();
    expect(x.task("t1").light).toBe("closed");
    x.s.sessions.push({ sessionId: "s-t1", agent: "claude", cwd: "/w/alpha", activity: "idle" });
    await x.tick();
    expect(x.s.calls).toContain(`bind ${taskPaneKey("alpha", "t1")}`);
    expect(x.task("t1").light).toBe("idle");
  });
});

describe("a card that follows another session than its own (#1460)", () => {
  const ended = (x: Setup) => x.planner.events("alpha").filter((e) => e.kind === "session.ended");
  const faults = (x: Setup) => { try { return readdirSync(join(x.s.root, "state", "patrol", "inbox")).map((f) => JSON.parse(readFileSync(join(x.s.root, "state", "patrol", "inbox", f), "utf-8")) as { area: string; task?: string; what: string }); } catch { return []; } };
  const up = async (role: "captain" | "crew") => {
    const x = setup();
    if (role === "captain") await hard(x);
    else { await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" }); x.crewUp("t1"); x.s.crews["crew-t1"].sessionId = "s-t1"; }
    const key = role === "captain" ? taskPaneKey("alpha", "t1") : "crew:crew-t1";
    x.s.runs.push("s-t1"); x.s.follows[key] = "s-t1";
    await x.tick();
    return { x, key };
  };
  const taken = (x: Setup, key: string, activity: "busy" | "ended" = "ended") => { x.s.follows[key] = "child"; x.s.activity[key] = activity; x.s.activityAt[key] = x.s.now; };

  it.each(["captain", "crew"] as const)("goes back to its own while that runs, without an end in the history, and Patrol hears of it once (%s)", async (role) => {
    const { x, key } = await up(role);
    taken(x, key);
    await wait(x, 3);
    expect(x.s.follows[key]).toBe("s-t1");
    expect(x.task("t1").light).not.toBe("closed");
    expect(ended(x)).toEqual([]);
    expect(faults(x)).toMatchObject([{ area: "planner", task: "t1", what: "a card followed another session than its own" }]);
  });

  it("also while the other one still works, and with a plan that waits for the operator", async () => {
    const { x, key } = await up("captain");
    await x.act({ type: "report.plan-ready", id: "t1", note: "the plan" }, CAPTAIN);
    taken(x, key, "busy");
    await wait(x, 3);
    expect(x.s.follows[key]).toBe("s-t1");
  });

  it("leaves a card alone whose own session is over, and one that /clear just gave a new session", async () => {
    const { x, key } = await up("captain");
    x.s.follows[key] = "cleared"; x.s.activity[key] = "busy";
    await x.tick(3000); // the list of running sessions is a few seconds old
    x.s.runs = ["cleared"];
    await wait(x, 3);
    expect(x.s.follows[key]).toBe("cleared");
    expect(faults(x)).toEqual([]);
  });
});

describe("a session that ends without squadrant closing it (#1311)", () => {
  const lines = (x: Setup, id = "t1") => x.planner.events("alpha").filter((e) => e.task === id && e.kind === "session.ended");
  const gone = (x: Setup, key: string) => { x.s.activity[key] = "ended"; x.s.activityAt[key] = x.s.now; };
  const captainKey = taskPaneKey("alpha", "t1");

  it.each(["captain", "crew"] as const)("gets one history line with its time, also across a restart (%s)", async (role) => {
    const x = setup();
    if (role === "captain") await hard(x);
    else { await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" }); x.crewUp("t1"); }
    const at = x.s.now;
    gone(x, role === "captain" ? captainKey : "crew:crew-t1");
    await wait(x, 2);
    expect(lines(x)).toMatchObject([{ at, text: expect.stringContaining("not closed by squadrant") }]);
    const b = setup(x.s.root);
    b.s.now = x.s.now;
    b.s.activity[role === "captain" ? captainKey : "crew:crew-t1"] = "ended";
    b.planner.boot();
    await wait(b, 2);
    expect(lines(b)).toHaveLength(1);
  });

  it("keeps the time the hook saw it, while the daemon was down", async () => {
    const a = setup();
    await hard(a);
    const at = a.s.now + 2000;
    keepHookEntry(join(a.s.root, "state"), { project: "alpha", task: "t1", kind: "ended", at, text: "other" });
    const b = setup(a.s.root);
    b.s.now = at + 600_000;
    b.planner.boot();
    await wait(b, 1);
    expect(lines(b)).toMatchObject([{ at }]);
  });

  it.each(["clear", "resume"])("is not an end after /%s", async (reason) => {
    const x = setup();
    await hard(x);
    keepHookEntry(join(x.s.root, "state"), { project: "alpha", task: "t1", kind: "ended", at: x.s.now, text: reason });
    await wait(x, 2);
    expect(lines(x)).toEqual([]);
  });

  it("writes none when squadrant closed it: task close, crew close, shutdown", async () => {
    const x = setup();
    await hard(x);
    await x.act({ type: "task.close-session", id: "t1" });
    gone(x, captainKey);
    await wait(x, 2);
    expect(lines(x)).toEqual([]);

    for (const [i, entry] of [{ crewTaskId: "crew-t2" }, {}].entries()) {
      const id = `t${i + 2}`;
      await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" });
      x.crewUp(id);
      keepHookEntry(join(x.s.root, "state"), { project: "alpha", ...(i ? {} : { crewTaskId: "crew-t2" }), kind: "closing", at: x.s.now });
      await x.tick();
      gone(x, `crew:crew-${id}`);
      await wait(x, 2);
      expect(lines(x, id)).toEqual([]);
    }
  });

  it("writes none for a session that is back at once, or for a task that is over", async () => {
    const x = setup();
    await hard(x);
    gone(x, captainKey);
    await x.tick();
    x.s.activity[captainKey] = "idle"; x.s.activityAt[captainKey] = x.s.now + 1;
    await wait(x, 2);
    await x.act({ type: "task.done", id: "t1" });
    gone(x, captainKey);
    await wait(x, 2);
    expect(lines(x)).toEqual([]);
  });
});

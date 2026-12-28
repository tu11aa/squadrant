import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ControlEvent, SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { keepHookEntry } from "../inbox.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { statusText } from "../status-text.js";
import { crewRecord, OP, WED } from "./helpers.js";

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

function setup(root = mkdtempSync(join(tmpdir(), "planner-rt-"))) {
  const s = {
    root, now: WED, calls: [] as string[], operator: [] as string[], commander: [] as string[], morning: [] as string[], intoRole: [] as string[],
    activity: {} as Record<string, SessionActivity["activity"]>, activityAt: {} as Record<string, number>, crews: {} as Record<string, TaskRecord>,
    gate: undefined as Promise<void> | undefined, fail: {} as Partial<Record<"start" | "deliver" | "resume" | "end", string>>, hang: false, pr: "open" as "open" | "merged", branchPr: undefined as "open" | "merged" | undefined, sessions: [] as ReturnType<PlannerHost["sessions"]>,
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
    sessions: () => s.sessions,
    notice: async () => {},
    options: async (_p, t) => { s.calls.push(`options ${t}`); return ["Yes", "No"]; },
    showTab: async (_p, t) => { s.calls.push(`show ${t}`); },
  };
  const config = { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true }, off: { path: "/w/off", captainName: "o" } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => config, now: () => s.now, log: () => {},
    crew: (_p, id) => s.crews[id],
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.activityAt[k] ?? s.now } : undefined),
    bind: (k) => { s.activity[k] = "idle"; s.calls.push(`bind ${k}`); }, host: () => host, intoRole: (_p, t) => { s.intoRole.push(t); },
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

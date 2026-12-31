// #1320: a task's captain is compacted when its plan is accepted, before it builds.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ContextBudget, SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import type { PluginOffer, PluginResult, PluginRoute, PluginTarget } from "../../plugin-control/types.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import type { ContextMeter } from "../../context-meter.js";
import { taskBrief } from "../brief.js";
import { statusText, taskText } from "../status-text.js";
import { OP, WED } from "./helpers.js";

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const CMD = { role: "commander", via: "mcp", word: "yes, build it" };
const TAB = { role: "captain", via: "mcp", task: "t1" };

function setup(root = mkdtempSync(join(tmpdir(), "planner-roll-"))) {
  const s = {
    root, now: WED, calls: [] as string[], operator: [] as string[],
    activity: {} as Record<string, SessionActivity["activity"]>,
    tokens: 200_000 as number | "unknown",
    offer: "done" as "done" | "rejected" | "failed" | "not-answering" | "off" | "hold",
    at: undefined as number | undefined,
    reason: "", answering: true, resumeUp: true, resumeFails: "",
    finish: undefined as ((r: PluginResult) => void) | undefined,
    background: false, turnOnDeliver: false, limits: { captainHard: 350_000, crewGate: 250_000, enabled: true },
    offered: [] as { target: PluginTarget; instructions?: string }[],
    logs: [] as string[],
  };
  const plugin: PluginRoute = {
    answering: () => (s.answering ? "h" : undefined),
    moduleState: () => undefined,
    async offer(target, req): Promise<PluginOffer> {
      s.calls.push(req.verb);
      s.offered.push({ target, ...(req.verb === "compact" ? { instructions: req.args.instructions } : {}) });
      if (s.offer === "not-answering" || s.offer === "off") return { picked: false, why: s.offer };
      const result = s.offer === "hold" ? new Promise<PluginResult>((r) => { s.finish = r; }) : Promise.resolve<PluginResult>({ status: s.offer, ...(s.reason ? { reason: s.reason } : {}) });
      return { picked: true, result, dropped: new Promise<string>(() => {}) };
    },
  };
  const host: PlannerHost = {
    start: async (_p, t) => { s.calls.push(`start ${t}`); },
    resume: async (p, t, m) => {
      s.calls.push(`resume ${t}: ${m ?? ""}`);
      if (s.resumeFails) throw new Error(s.resumeFails);
      if (s.resumeUp) s.activity[taskPaneKey(p, t)] = "idle";
    },
    deliver: async (p, t, _from, text) => {
      s.calls.push(`deliver ${t}: ${text}`);
      // As in life: the turn starts, and the delivery is confirmed only some seconds later.
      if (s.turnOnDeliver) { s.activity[taskPaneKey(p, t)] = "busy"; s.at = s.now; s.now += 6000; }
    },
    close: async (p, t) => { s.activity[taskPaneKey(p, t)] = "ended"; }, end: async () => "closed", pick: async () => {}, prState: async () => "open", prOf: async () => undefined,
    sessions: () => [], notice: async () => {}, options: async () => [], showTab: async () => {},
  };
  const config = { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => config, now: () => s.now, log: (l) => { s.logs.push(l); },
    crew: () => undefined,
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.at ?? s.now, ...(s.background ? { backgroundWork: true } : {}) } as SessionActivity : undefined),
    budget: () => s.limits as ContextBudget,
    bind: () => {}, host: () => host, intoRole: () => {},
    toCommander: async () => {}, toOperator: (_p, _id, t) => { s.operator.push(t); }, morning: () => {},
    crewTier: () => "alert_only",
    plugin: () => plugin,
    meter: (): ContextMeter => (s.tokens === "unknown" ? "unknown" : { tokens: s.tokens, measuredAt: 0 }),
    moduleWaitMs: 50,
  });
  const tick = async (ms = 1000) => { s.now += ms; planner.tick(); await flush(); };
  const act = async (a: object, by: object = OP) => { s.now += 1000; const r = planner.act("alpha", a, by); await flush(); return r; };
  const task = () => planner.board().tasks.find((t) => t.id === "t1")!;
  const delivered = () => s.calls.filter((c) => c.startsWith("deliver "));
  /** A captain with a plan waiting for a yes. */
  const planned = async (extra: object = {}) => {
    await act({ type: "task.create", title: "Big", start: true, difficulty: "hard" });
    planner.holder("alpha", "t1", { role: "captain", name: "t1-big", side: "t1-big", agent: "claude", sessionId: "s1", cwd: "/w/alpha/wt" });
    s.activity[taskPaneKey("alpha", "t1")] = "busy";
    planner.prompted("alpha", { task: "t1", text: "📨 daemon → side.open" });
    await act({ type: "report.plan-ready", id: "t1", note: "three steps", path: "/docs/plan.md", handoff: "Decided: use X. Start with the parser.", ...extra }, TAB);
    s.activity[taskPaneKey("alpha", "t1")] = "idle";
    s.calls.length = 0;
  };
  /** The operator's yes in the captain's tab. */
  const yesInTab = async () => {
    s.now += 1000;
    planner.prompted("alpha", { task: "t1", text: "yes" });
    return act({ type: "task.accept-plan", id: "t1" }, TAB);
  };
  /** Ticks until everything due has gone out. */
  const settle = async () => { for (let i = 0; i < 4; i++) await tick(11_000); };
  return { s, planner, act, tick, task, delivered, planned, yesInTab, settle };
}

const COMPACTED = "your context was compacted";

describe("the rollover after an accepted plan (#1320)", () => {
  it.each([
    ["on the board", (x: ReturnType<typeof setup>) => x.act({ type: "task.accept-plan", id: "t1" }, { role: "operator", via: "board" })],
    ["through the commander", (x: ReturnType<typeof setup>) => x.act({ type: "task.accept-plan", id: "t1" }, CMD)],
    ["by a move on the board", (x: ReturnType<typeof setup>) => x.act({ type: "task.move", id: "t1", to: "progress" }, { role: "operator", via: "board" })],
    ["in the tab", (x: ReturnType<typeof setup>) => x.yesInTab()],
  ])("accepted %s: compacts the same session, then delivers one message", async (_n, accept) => {
    const x = setup();
    await x.planned();
    await accept(x);
    await x.settle();
    expect(x.s.calls[0]).toBe("compact");
    expect(x.s.offered[0]).toMatchObject({ target: { role: "side", project: "alpha", name: "t1-big" } });
    expect(x.delivered()).toHaveLength(1);
    const msg = x.delivered()[0];
    expect(msg).toContain(COMPACTED);
    expect(msg).toContain("/docs/plan.md");
    expect(msg).toContain("Start with the parser.");
    expect(x.task()).toMatchObject({ stage: "progress" });
    expect(x.task().op).toBeUndefined();
    expect(x.planner.events("alpha").map((e) => e.kind)).toContain("session.compacted");
  });

  it("shows the compact as under way, holds every message and tells the tab to end its turn", async () => {
    const x = setup();
    await x.planned();
    x.s.offer = "hold";
    const r = await x.yesInTab();
    expect(r.message).toContain("End your turn now");
    await x.settle();
    expect(x.delivered()).toEqual([]);
    expect(x.task().op).toMatchObject({ what: "compact" });
    expect(x.task().op!.failed).toBeUndefined();
    expect(statusText(x.planner.board())).toContain("compacting");
    x.s.finish!({ status: "done" });
    await flush();
    await x.settle();
    expect(x.delivered()).toHaveLength(1);
  });

  it("does not ask the captain for a report right after a long compact", async () => {
    const x = setup();
    await x.planned();
    x.s.offer = "hold";
    await x.yesInTab();
    x.planner.stopped("alpha", { task: "t1", waits: false, at: x.s.now });
    await x.tick(3 * 60_000);
    x.s.finish!({ status: "done" });
    await flush();
    await x.tick(11_000);
    await x.tick(1000);
    expect(x.delivered()).toHaveLength(1);
    expect(x.task().nudge).toBeUndefined();
  });

  it.each([["under 100k", 99_999], ["of unknown size", "unknown" as const]])("leaves a context %s alone, as before", async (_n, tokens) => {
    const x = setup();
    await x.planned();
    x.s.tokens = tokens;
    const r = await x.yesInTab();
    expect(r.message).toBe("Plan of t1 accepted.");
    await x.settle();
    expect(x.s.calls).toEqual([]);
    const y = setup();
    await y.planned();
    y.s.tokens = tokens;
    await y.act({ type: "task.accept-plan", id: "t1" });
    await y.settle();
    expect(y.s.calls).toEqual(["deliver t1: The operator accepted the plan. Start building."]);
  });

  it.each([
    ["no module answers", "not-answering" as const, "", /no module/],
    ["plugin control is off", "off" as const, "", /plugin control is off/],
    ["the compact is rejected", "rejected" as const, "the session is busy", /the session is busy/],
    ["the compact fails", "failed" as const, "compaction was skipped", /compaction was skipped/],
  ])("when %s the captain still builds, and the card says why, with no retry", async (_n, offer, reason, why) => {
    const x = setup();
    await x.planned();
    x.s.offer = offer;
    x.s.reason = reason;
    x.s.at = x.s.now; // idle since before the yes
    await x.yesInTab();
    await x.settle();
    expect(x.delivered()).toHaveLength(1);
    expect(x.delivered()[0]).toContain("Build now");
    expect(x.delivered()[0]).not.toContain(COMPACTED);
    expect(x.task().op).toMatchObject({ what: "compact", failed: expect.stringMatching(why) });
    expect(x.task().facts).toContain("action-failed");
    await expect(x.act({ type: "task.retry", id: "t1" })).rejects.toThrow(/not tried again/);
    // until the captain's next report
    await x.act({ type: "report.ask", id: "t1", question: "which?" }, TAB);
    expect(x.task().op).toBeUndefined();
  });

  it("opens a closed session without a turn, compacts it, then tells it to build", async () => {
    const x = setup();
    await x.planned();
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await x.act({ type: "task.accept-plan", id: "t1" });
    await x.settle();
    expect(x.s.calls.slice(0, 2)).toEqual(["resume t1: ", "compact"]);
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toHaveLength(1);
    expect(x.delivered()).toHaveLength(1);
    expect(x.delivered()[0]).toContain(COMPACTED);
  });

  it("keeps the message for later when the closed session cannot be opened", async () => {
    const x = setup();
    await x.planned();
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    x.s.resumeFails = "cmux is not running";
    await x.act({ type: "task.accept-plan", id: "t1" });
    await x.settle();
    expect(x.s.calls).toEqual(["resume t1: "]);
    expect(x.task().op).toMatchObject({ what: "compact", failed: "cmux is not running" });
    expect(x.task().messages.at(-1)).toMatchObject({ kind: "plan-accepted", state: "not-delivered" });
  });

  it("a message sent while a closed session is reopened waits for the compact", async () => {
    const x = setup();
    await x.planned();
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    x.s.resumeUp = false;
    await x.act({ type: "task.accept-plan", id: "t1" });
    await expect(x.act({ type: "task.resume", id: "t1" })).rejects.toThrow(/compact/);
  });

  /** The daemon restarts while the compact runs; the session idles since before. */
  const restarted = async () => {
    const a = setup();
    await a.planned();
    a.s.offer = "hold";
    await a.act({ type: "task.accept-plan", id: "t1" });
    const b = setup(a.s.root);
    b.s.now = a.s.now + 60_000;
    b.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    b.s.at = a.s.now;
    b.planner.boot();
    return b;
  };
  const gone = (b: ReturnType<typeof setup>) => {
    expect(b.task().op).toBeUndefined();
    expect(b.task().facts).not.toContain("action-failed");
    expect(b.planner.events("alpha", {}).some((e) => /failed: the daemon stopped/.test(e.text))).toBe(true);
  };

  it("a daemon stopped while it runs: the card says so and the message still goes out, once", async () => {
    const b = await restarted();
    await b.settle();
    expect(b.task().op).toMatchObject({ what: "compact", failed: expect.stringContaining("daemon stopped") });
    expect(b.delivered()).toHaveLength(1);
    expect(b.delivered()[0]).not.toContain(COMPACTED);
  });

  it("the notice goes when the turn that the message started is running (t112)", async () => {
    const b = await restarted();
    b.s.turnOnDeliver = true;
    await b.settle();
    gone(b);
  });

  it("the notice goes when a turn that ran at the delivery has ended (t112)", async () => {
    const b = await restarted();
    b.s.activity[taskPaneKey("alpha", "t1")] = "busy";
    await b.settle();
    expect(b.task().op!.failed).toBeDefined();
    b.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    b.s.at = b.s.now;
    await b.tick();
    gone(b);
  });

  it("a task dropped while it is compacted gets no build message", async () => {
    const x = setup();
    await x.planned();
    x.s.offer = "hold";
    await x.act({ type: "task.accept-plan", id: "t1" });
    await x.act({ type: "task.drop", id: "t1" });
    x.s.finish!({ status: "failed", reason: "no" });
    await flush();
    await x.settle();
    expect(x.delivered().filter((c) => c.includes("Build now"))).toEqual([]);
    expect(x.task().op).toBeUndefined();
  });

  it("a task pulled back while it is compacted is closed after that, never told to build", async () => {
    const x = setup();
    await x.planned();
    x.s.offer = "hold";
    await x.act({ type: "task.accept-plan", id: "t1" });
    await x.act({ type: "task.move", id: "t1", to: "backlog" });
    x.s.finish!({ status: "done" });
    await flush();
    await x.settle();
    expect(x.delivered()).toEqual([]);
    expect(x.task()).toMatchObject({ stage: "backlog", light: "closed" });
    expect(x.task().op).toBeUndefined();
    expect(x.task().messages.find((m) => m.kind === "plan-accepted")).toMatchObject({ state: "not-delivered", reason: "the task was pulled back" });
    // started again, its captain is told to go on
    x.s.calls.length = 0;
    await x.act({ type: "task.move", id: "t1", to: "progress" });
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    await x.settle();
    expect(x.delivered()).toEqual([expect.stringContaining("Go on from where you stopped")]);
  });

  it("closing the session while it is compacted leaves nothing behind", async () => {
    const x = setup();
    await x.planned();
    x.s.offer = "hold";
    await x.act({ type: "task.accept-plan", id: "t1" });
    await x.act({ type: "task.close-session", id: "t1" });
    x.s.finish!({ status: "done" });
    await flush();
    await x.settle();
    expect(x.delivered()).toEqual([]);
    expect(x.task().op).toBeUndefined();
    expect(x.task().messages.filter((m) => m.state === "pending")).toEqual([]);
    expect(x.task()).toMatchObject({ stage: "progress" });
    expect(x.task().messages.find((m) => m.kind === "plan-accepted")).toMatchObject({ state: "not-delivered" });
    // resumed later, it is still told to build
    await x.act({ type: "task.resume", id: "t1" });
    expect(x.s.calls.at(-1)).toMatch(/^resume t1: The operator accepted the plan\. Build now\./);
  });

  it("logs one line when the size of the context is unknown", async () => {
    const x = setup();
    await x.planned();
    x.s.tokens = "unknown";
    x.s.logs.length = 0;
    await x.yesInTab();
    await x.settle();
    expect(x.s.logs.filter((l) => /t1.*unknown/.test(l))).toHaveLength(1);
  });

  it("keeps the handoff with the plan: brief, reminder, task show; a new plan replaces it", async () => {
    const x = setup();
    await x.planned();
    expect(x.planner.brief("alpha", "t1").brief).toContain("Start with the parser.");
    expect(x.planner.remind("alpha", { task: "t1" })).toContain("Start with the parser.");
    expect(taskText(x.task(), x.planner.board(), [])).toContain("Start with the parser.");
    expect(taskBrief(x.task())).toContain("Start with the parser.");
    await x.act({ type: "report.plan-ready", id: "t1", note: "two steps" }, TAB);
    expect(x.task().plan!.handoff).toBeUndefined();
  });
});

describe("a session that grows over its limit while it builds (t86)", () => {
  const pane = taskPaneKey("alpha", "t1");
  const ASK = "end your turn";
  /** A captain that builds, in the middle of a turn, with this much context. */
  const building = async (tokens: number) => {
    const x = setup();
    await x.planned();
    x.s.tokens = 50_000;
    await x.act({ type: "task.accept-plan", id: "t1" });
    await x.settle();
    x.s.calls.length = 0;
    x.s.activity[pane] = "busy";
    x.s.tokens = tokens;
    return x;
  };
  /** Its turn ended just now. */
  const turnOver = (x: ReturnType<typeof setup>) => { x.s.activity[pane] = "idle"; x.s.at = x.s.now + 1; };
  const compacts = (x: ReturnType<typeof setup>) => x.s.calls.filter((c) => c === "compact").length;

  it("is asked to end its turn, compacted when it did, and told to go on", async () => {
    const x = await building(360_000);
    await x.tick(31_000); await x.tick(11_000);
    expect(x.delivered()).toEqual([expect.stringMatching(/360k tokens[^]*commit[^]*end your turn/)]);
    await x.settle();
    expect(compacts(x)).toBe(0); // its turn still runs
    turnOver(x);
    await x.tick(5_000); expect(compacts(x)).toBe(0);
    x.s.tokens = 30_000;
    await x.settle();
    expect(compacts(x)).toBe(1);
    expect(x.s.offered.at(-1)!.instructions).toMatch(/what is left, and the next step/);
    expect(x.delivered().slice(1)).toEqual([expect.stringMatching(/Your context was compacted\. Go on with t1/)]);
    expect(x.task().trim).toBeUndefined(); expect(x.task().nudge).toBeUndefined();
  });
  it("is compacted too when its turn was over before the delivery was confirmed", async () => {
    const x = await building(360_000);
    await x.tick(31_000); await x.tick(11_000);
    x.s.activity[pane] = "idle"; x.s.at = x.s.now - 12_000;
    await x.tick(30_000); expect(compacts(x)).toBe(0);
    x.s.tokens = 30_000;
    await x.tick(31_000); await x.settle();
    expect(compacts(x)).toBe(1); expect(x.delivered().at(-1)).toMatch(/Go on with t1/);
  });
  it("a crew that ends its turn for this is no news for anybody", async () => {
    const x = await building(260_000);
    x.planner.holder("alpha", "t1", { role: "crew", name: "t1-big", side: "t1-big", crewTaskId: "c1", agent: "claude", sessionId: "s1", cwd: "/w/alpha/wt" });
    x.s.activity["crew:c1"] = "busy";
    const idle = () => x.planner.routeNotice({ project: "alpha", message: "CREW IDLE", record: { id: "c1", project: "alpha", name: "t1-big" } as TaskRecord, event: { type: "task.turn.completed", id: "c1", turnId: "1" } });
    await x.tick(31_000); await x.tick(11_000);
    expect(x.delivered().at(-1)).toContain(ASK); expect(x.task().trim!.asked).toBe(true);
    expect(idle()).toBe(true); expect(x.s.operator.filter((l) => l.includes("CREW IDLE"))).toEqual([]);
    x.planner.board(); x.s.activity["crew:c1"] = "idle"; x.s.at = x.s.now + 1; x.s.tokens = 30_000; await x.settle();
    idle(); expect(x.s.operator.filter((l) => l.includes("CREW IDLE"))).toHaveLength(1);
  });
  it("under the limit, or with the budget switched off, nothing happens", async () => {
    const x = await building(349_000);
    await x.settle(); await x.settle();
    expect(x.s.calls).toEqual([]);
    x.s.tokens = 900_000; x.s.limits.enabled = false;
    await x.settle(); await x.settle();
    expect(x.s.calls).toEqual([]);
  });
  it("one that idles while something of its own runs is compacted without a word", async () => {
    const x = await building(360_000);
    x.s.background = true; turnOver(x);
    x.s.now += 31_000; await x.tick();
    expect(compacts(x)).toBe(1);
    x.s.tokens = 30_000;
    await x.settle();
    expect(compacts(x)).toBe(1); expect(x.delivered()).toEqual([]);
  });
  it("after one that failed it goes on, and is asked again only 100k later", async () => {
    const x = await building(360_000);
    x.s.offer = "failed"; x.s.reason = "compaction was skipped";
    await x.tick(31_000); await x.tick(11_000);
    turnOver(x); await x.settle();
    expect(x.delivered().at(-1)).toMatch(/did not run \(compaction was skipped\)[^]*Go on with t1/);
    expect(x.task().op).toBeUndefined();
    x.s.activity[pane] = "busy"; x.s.tokens = 450_000;
    await x.settle(); await x.settle();
    expect(x.delivered()).toHaveLength(2);
    x.s.tokens = 465_000;
    await x.settle();
    expect(x.delivered()).toHaveLength(3);
  });
  it("not while a question is open or the operator is in the tab, and not when it reported something else instead", async () => {
    const x = await building(360_000);
    x.planner.prompted("alpha", { task: "t1", text: "also do this" });
    await x.settle();
    expect(x.s.calls).toEqual([]);
    x.s.now += 10 * 60_000; await x.settle();
    expect(x.delivered().filter((c) => c.includes(ASK))).toHaveLength(1);
    await x.act({ type: "report.ask", id: "t1", question: "A or B?" }, TAB);
    turnOver(x); await x.settle();
    expect(compacts(x)).toBe(0); expect(x.task().trim).toBeUndefined();
  });
  it("one that reports a plan instead is done with it: asked for a report like any other, and not compacted by surprise after the yes", async () => {
    const x = await building(360_000);
    await x.tick(31_000); await x.tick(11_000);
    expect(x.task().trim!.asked).toBe(true);
    await x.act({ type: "report.plan-ready", id: "t1", note: "another way" }, TAB);
    await x.tick(); expect(x.task().trim).toBeUndefined();
    x.s.tokens = 50_000;
    await x.act({ type: "task.accept-plan", id: "t1" });
    turnOver(x); await x.settle(); await x.settle();
    expect(compacts(x)).toBe(0);
  });
  it("one that got small by hand is measured from the start", async () => {
    const x = await building(360_000);
    x.s.offer = "failed"; x.s.reason = "no";
    await x.tick(31_000); await x.tick(11_000); turnOver(x); await x.settle();
    expect(x.task().trim).toEqual({ tokens: 360_000 });
    x.s.tokens = 50_000; await x.tick(31_000); expect(x.task().trim).toBeUndefined();
    x.s.activity[pane] = "busy"; x.s.tokens = 352_000; const n = x.delivered().length;
    await x.settle(); await x.settle();
    expect(x.delivered()).toHaveLength(n + 1);
  });
});

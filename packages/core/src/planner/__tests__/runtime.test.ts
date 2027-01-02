import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ControlEvent, PlannerActor, SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { buildSignalRequest, keepCrewReport } from "../../crew-signal.js";
import { createDaemon } from "../../daemon/reduce.js";
import { createStore } from "../../store.js";
import { createPlanner, isRelayedPrompt, taskPaneKey, type PlannerHost } from "../runtime.js";
import { statusText, taskText } from "../status-text.js";
import { keepHookEntry } from "../inbox.js";
import { crewRecord, OP, WED } from "./helpers.js";

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

function setup(root = mkdtempSync(join(tmpdir(), "planner-rt-")), reopenAgainMs = 4) {
  const s = {
    root, now: WED, calls: [] as string[], operator: [] as string[], operatorTab: [] as (string | undefined)[], commander: [] as string[], morning: [] as string[], intoRole: [] as string[],
    activity: {} as Record<string, SessionActivity["activity"]>, activityAt: {} as Record<string, number>, crews: {} as Record<string, TaskRecord>,
    gate: undefined as Promise<void> | undefined, fail: {} as Partial<Record<"start" | "deliver" | "resume" | "end", string>>, hang: false, pr: "open" as "open" | "merged", issue: "open" as "open" | "closed", branchPr: undefined as "open" | "merged" | undefined, sessions: [] as ReturnType<PlannerHost["sessions"]>,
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
    issue: async (url) => { s.calls.push(`issue ${url}`); if (url.endsWith("/9")) throw new Error("no"); return { title: "The orders export", state: s.issue }; },
    prOf: async (cwd) => (s.branchPr && cwd === "/w/alpha/.worktrees/t1" ? { url: "https://github.com/x/y/pull/9", state: s.branchPr } : undefined),
    sessions: () => s.sessions,
    notice: async () => {},
    options: async (_p, t) => { s.calls.push(`options ${t}`); return ["Yes", "No"]; },
    showTab: async (_p, t) => { s.calls.push(`show ${t}`); },
  };
  const config = { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true }, off: { path: "/w/off", captainName: "o" } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => config, now: () => s.now, log: () => {},
    crew: (_p, id) => s.crews[id], reopenCrew: (_p, id) => { s.calls.push(`reopen ${id}`); },
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.activityAt[k] ?? s.now } : undefined),
    bind: (k) => { s.activity[k] = "idle"; s.calls.push(`bind ${k}`); }, host: () => host, intoRole: (_p, t) => { s.intoRole.push(t); },
    toCommander: async (_p, t) => { s.commander.push(t); }, toOperator: (_p, id, t) => { s.operator.push(t); s.operatorTab.push(id); }, morning: (_p, t) => { s.morning.push(t); },
    crewTier: () => "alert_only", reopenAgainMs,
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
  return { s, config, host, planner, tick, act, task, captainUp, crewUp, crewSays };
}

describe("a crew of an ended card (#1304)", () => {
  it("tells its captain what it reports", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: { role: "captain", via: "mcp", task: "t1" } });
    x.crewUp("t2");
    await x.act({ type: "task.drop", id: "t2" });
    expect(x.crewSays("t2", "done", { type: "task.done", id: "crew-t2", message: "built" } as unknown as ControlEvent, "CREW DONE: built")).toBe(true);
    expect(x.planner.task("alpha", "t1")!.messages.at(-1)).toMatchObject({ kind: "crew-report", text: expect.stringContaining("CREW DONE: built") });
  });
});

describe("related cards (t37)", () => {
  it("are in the brief and in what a session is told after a resume", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Login", start: true, difficulty: "hard" }); await x.captainUp("t1");
    await x.act({ type: "task.create", title: "Logout" });
    await x.act({ type: "task.attach", id: "t1", card: "t2" });
    const line = 'Related card t2 "Logout": in the backlog';
    expect(x.planner.brief("alpha", "t1").brief).toContain(line);
    expect(x.planner.remind("alpha", { task: "t1" })).toContain(line);
    expect(x.s.calls.some((c) => c.startsWith("deliver t1:") && c.includes(line))).toBe(false);
    await x.tick();
    expect(x.s.calls).toContain(`deliver t1: ${line}`);
    expect(taskText(x.task("t1"), x.planner.board(), [])).toContain("Related: t2 Logout");
  });
});

describe("a crew without a captain (#1405)", () => {
  const steps = (root: string, yaml: string) => { mkdirSync(join(root, "docs/alpha"), { recursive: true }); writeFileSync(join(root, "docs/alpha/done.yaml"), yaml); };
  const withSteps = () => { const x = setup(); steps(x.s.root, "pre-done:\n  - run: 'true'\n"); return x; };

  it("reads in its brief what the gate wants with the first done signal", async () => {
    const x = withSteps();
    await x.act({ type: "task.create", title: "A line", start: true, difficulty: "easy" });
    const { brief } = x.planner.brief("alpha", "t1");
    expect(brief).toMatch(/no captain.*`live_check`.*`no_live_check`.*`pr_text`/);
  });

  it("is not asked for a pull request text the gate does not want", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "A line", start: true, difficulty: "easy" });
    for (const yaml of [undefined, "workflow: ignore\n"]) {
      if (yaml) steps(x.s.root, yaml);
      const { brief } = x.planner.brief("alpha", "t1");
      expect(brief).toMatch(/no captain.*`no_live_check`/);
      expect(brief).not.toContain("pr_text");
    }
    // A file that cannot be read: the gate wants the text then.
    steps(x.s.root, "steps: [");
    expect(x.planner.brief("alpha", "t1").brief).toContain("`pr_text`");
  });

  it("is the only one who reads it: not a captain, and not a captain's crew until that captain's card ended", async () => {
    const x = withSteps();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: { role: "captain", via: "mcp", task: "t1" } });
    x.crewUp("t2");
    for (const id of ["t1", "t2"]) expect(x.planner.brief("alpha", id).brief).not.toMatch(/no captain|pr_text/);
    await x.act({ type: "task.drop", id: "t1" });
    expect(x.planner.brief("alpha", "t2").brief).toMatch(/no captain.*`pr_text`/);
  });
});

describe("starting", () => {
  it("is on disk before the session is opened, survives a daemon stop midway, and is retried", async () => {
    const a = setup();
    a.s.hang = true;
    await a.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard" });
    expect(a.s.calls).toEqual(["start t1"]);
    // the daemon dies here; a new one reads the same folders
    const b = setup(a.s.root);
    b.planner.boot();
    expect(b.task("t1")).toMatchObject({ column: "planning", facts: ["setup-failed"] });
    expect(b.task("t1").setup!.steps.find((x) => x.state === "failed")).toMatchObject({ key: "start", reason: expect.stringContaining("daemon stopped") });
    await b.act({ type: "task.retry", id: "t1" });
    expect(b.s.calls).toEqual(["start t1"]);
    expect(b.task("t1").setup!.steps.map((x) => x.state)).toEqual(["ok", "ok", "running"]);
    await b.captainUp("t1");
    expect(b.task("t1")).toMatchObject({ light: "working", column: "planning" });
    expect(b.task("t1").setup).toBeUndefined();
  });

  it("keeps the task with the reason when the session cannot be opened", async () => {
    const a = setup();
    a.s.fail.start = "Captain workspace is not running";
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "easy" });
    expect(a.task("t1").setup!.steps[1]).toMatchObject({ state: "failed", reason: "Captain workspace is not running" });
  });

  it("a session that never picks the task up is a failed step after two minutes, and a late one still counts", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" });
    await a.tick(121_000);
    expect(a.task("t1").setup!.steps[2]).toMatchObject({ key: "pickup", state: "failed", reason: "no sign of the captain after 120 s" });
    await a.captainUp("t1");
    expect(a.task("t1").setup).toBeUndefined();
  });

  it("a session that is at work has its task, also when its report was lost while the daemon was down", async () => {
    const a = setup();
    a.s.hang = true;
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" });
    a.planner.holder("alpha", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", sessionId: "s" });
    const b = setup(a.s.root);
    b.planner.boot();
    expect(b.task("t1").facts).toEqual(["setup-failed"]);
    b.s.now += 60_000;
    b.s.activity[taskPaneKey("alpha", "t1")] = "busy";
    await b.tick();
    expect(b.task("t1")).toMatchObject({ light: "working", facts: [] });
    expect(b.task("t1").setup).toBeUndefined();
  });

  it("asks the commander to judge, and says so when it does not answer", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true });
    expect(a.s.commander[0]).toContain('"type":"task.judge","id":"t1"');
    expect(a.s.calls).toEqual([]);
    await a.tick(11 * 60_000);
    expect(a.task("t1").setup!.steps[1]).toMatchObject({ key: "judge", state: "failed" });
    await a.act({ type: "task.retry", id: "t1" });
    expect(a.s.commander).toHaveLength(2);
    await a.act({ type: "task.judge", id: "t1", difficulty: "easy", why: "one line" }, { role: "commander", via: "mcp" });
    expect(a.s.calls).toEqual(["start t1"]);
  });

  it("restarts the operator's own session into its role instead of opening a second one", async () => {
    const a = setup();
    const ref = { sessionId: "own", agent: "claude", cwd: "/w/alpha", workspaceId: "w", surfaceId: "f" };
    const take = { type: "session.take", title: "Mine", ...ref };
    await expect(a.act(take, { role: "session", via: "cli" })).rejects.toThrow(/no running session own/);
    a.s.sessions = [{ ...ref, cwd: "/elsewhere", activity: "busy" }];
    await expect(a.act(take, { role: "session", via: "cli" })).rejects.toThrow(/outside alpha/);
    expect(a.planner.board().tasks).toEqual([]);
    a.s.sessions = [{ ...ref, activity: "busy" }];
    await a.act(take, { role: "session", via: "cli" });
    expect([a.s.intoRole, a.s.calls]).toEqual([["t1"], ["bind task:alpha/t1"]]);
    a.planner.intoRoleDone("alpha", "t1", "never went idle");
    a.s.sessions = [{ ...ref, activity: "idle" }];
    await a.act({ type: "task.retry", id: "t1" });
    expect(a.s.intoRole).toEqual(["t1", "t1"]);
    expect(a.s.calls.filter((c) => !c.startsWith("bind"))).toEqual([]);
  });

  it("#1317: finds the task's folder before the restart, and restarts nothing when the task was dropped meanwhile", async () => {
    const a = setup();
    const ref = { sessionId: "own", agent: "claude", cwd: "/w/alpha", workspaceId: "w", surfaceId: "f" };
    a.s.sessions = [{ ...ref, activity: "busy", openCaptain: true }];
    let ready = () => {};
    a.host.place = async (_p, t) => { a.s.calls.push(`place ${t}`); await new Promise<void>((r) => { ready = r; }); };
    const settle = () => new Promise((r) => { setTimeout(r, 5); });
    // A captain without a task is nobody's loose end, and may take one.
    expect(a.planner.board().loose).toEqual([]);
    await a.act({ type: "session.take", title: "Mine", ...ref }, { role: "session", via: "cli" });
    await settle();
    expect([a.s.calls, a.s.intoRole]).toEqual([["place t1"], []]);
    ready(); await settle();
    expect(a.s.intoRole).toEqual(["t1"]);

    a.s.sessions = [{ ...ref, sessionId: "two", activity: "busy" }];
    await a.act({ type: "session.take", title: "Other", ...ref, sessionId: "two" }, { role: "session", via: "cli" });
    await settle();
    await a.act({ type: "task.drop", id: "t2" });
    ready(); await settle();
    expect(a.s.intoRole).toEqual(["t1"]);
  });
});

describe("starting a card whose session was closed (#1325)", () => {
  const pane = taskPaneKey("alpha", "t1");
  /** In the backlog, its session closed; `s.activity` still says "ended" when it is started again. */
  async function closedInBacklog(reopenAgainMs?: number) {
    const a = setup(undefined, reopenAgainMs);
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); await a.captainUp("t1");
    a.s.activity[pane] = "idle";
    await a.act({ type: "task.move", id: "t1", to: "backlog" }); await a.tick();
    expect(a.s.calls.at(-1)).toBe("close t1");
    expect(a.task("t1")).toMatchObject({ column: "backlog", light: "closed" });
    a.s.calls.length = 0;
    return a;
  }
  const delivered = (a: ReturnType<typeof setup>) => a.s.calls.filter((c) => c.startsWith("deliver"));
  const goOn = expect.stringContaining("Go on from where you stopped");

  it("keeps the note until the session reports that it is open", async () => {
    const a = await closedInBacklog();
    await a.act({ type: "task.move", id: "t1", to: "planning" });
    await a.tick(); await a.tick();
    expect(delivered(a)).toEqual([]);
    expect(a.task("t1").messages.at(-1)).toMatchObject({ kind: "note", state: "pending" });
    a.s.activity[pane] = "idle"; // its SessionStart hook came
    await a.tick();
    expect(delivered(a)).toEqual([goOn]);
    a.planner.prompted("alpha", { task: "t1", text: "📨 note" });
    expect(a.task("t1").setup).toBeUndefined();
  });

  it("gives the note up only when the session never comes", async () => {
    const a = await closedInBacklog();
    await a.act({ type: "task.move", id: "t1", to: "planning" });
    await a.tick(121_000);
    expect(a.task("t1").setup!.steps.at(-1)).toMatchObject({ key: "pickup", state: "failed" });
    expect(a.task("t1").messages.at(-1)).toMatchObject({ state: "not-delivered", reason: expect.stringContaining("closed") });
  });

  it("also gets what it missed while it was closed, first", async () => {
    const a = await closedInBacklog();
    a.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: { role: "captain", via: "mcp", task: "t1" } });
    a.crewUp("t2");
    a.crewSays("t2", "done", { type: "task.done", id: "crew-t2", message: "built" } as unknown as ControlEvent, "CREW DONE: built");
    await a.tick();
    expect(a.planner.task("alpha", "t1")!.messages.at(-1)).toMatchObject({ kind: "crew-report", state: "not-delivered" });
    await a.act({ type: "task.move", id: "t1", to: "planning" });
    a.s.activity[pane] = "idle";
    await a.tick(); await a.tick();
    expect(delivered(a)).toEqual([expect.stringContaining("CREW DONE: built"), goOn]);
  });

  it("a new session gets nothing that was for the one before", async () => {
    const a = await closedInBacklog();
    await a.act({ type: "task.move", id: "t1", to: "planning" });
    await a.tick(121_000); // the note is dropped with the reason "closed"
    a.host.start = async (_p, t) => { a.s.calls.push(`start ${t}`); a.planner.holder("alpha", t, { role: "captain", name: t, side: t, agent: "claude", sessionId: "another" }); };
    await a.act({ type: "task.retry", id: "t1" });
    a.s.activity[pane] = "idle";
    await a.tick(); await a.tick();
    expect(delivered(a)).toEqual([expect.stringContaining("Your task (t1)")]);
  });

  it("a reopening that fails is tried three more times, with growing waits, before the step fails", async () => {
    const a = await closedInBacklog();
    const starts = () => a.s.calls.filter((c) => c.startsWith("start")).length;
    a.s.fail.start = "claude did not come up";
    await a.act({ type: "task.move", id: "t1", to: "planning" });
    expect(starts()).toBe(1);
    expect(a.task("t1").light).toBe("starting");
    await vi.waitFor(() => expect(a.task("t1").setup!.steps.find((x) => x.key === "start")).toMatchObject({ state: "failed", reason: "claude did not come up" }));
    expect(starts()).toBe(4);
    // one that works on the way is not a failure
    const b = await closedInBacklog(200); // time to mend it before the next try, also on a busy machine
    b.s.fail.start = "request timed out";
    await b.act({ type: "task.move", id: "t1", to: "planning" });
    delete b.s.fail.start;
    await vi.waitFor(() => expect(b.task("t1").setup!.steps.at(-1)).toMatchObject({ key: "pickup", state: "running" }));
    expect(b.s.calls).toEqual(["start t1", "start t1"]);
    expect(b.s.operator.join()).not.toContain("failed");
  });

  it("a dropped card is not reopened any more", async () => {
    const a = await closedInBacklog();
    a.s.fail.start = "claude did not come up";
    vi.useFakeTimers({ toFake: ["setTimeout"] }); // the next try waits until the card is dropped, however busy the machine is
    try {
      await a.act({ type: "task.move", id: "t1", to: "planning" });
      await a.act({ type: "task.drop", id: "t1" });
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    } finally { vi.useRealTimers(); }
    expect(a.s.calls.filter((c) => c.startsWith("start"))).toHaveLength(1);
  });
});

describe("one thing at a time", () => {
  it("a start asked for while the session is being closed waits its turn and is not lost", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); await a.captainUp("t1");
    const pane = taskPaneKey("alpha", "t1");
    a.s.activity[pane] = "idle";
    let release = () => {};
    a.s.gate = new Promise<void>((r) => { release = r; });
    await a.act({ type: "task.close-session", id: "t1" });
    await a.act({ type: "task.move", id: "t1", to: "backlog" });
    await a.act({ type: "task.start", id: "t1" });
    expect(a.s.calls.filter((c) => c.startsWith("start"))).toHaveLength(1);
    a.s.activity[pane] = "ended"; a.s.gate = undefined; release();
    await flush();
    expect(a.s.calls.filter((c) => c.startsWith("start"))).toHaveLength(2);
    expect(a.task("t1").setup!.steps.find((x) => x.key === "start")!.state).toBe("ok");
  });

  it("a crew whose tab never opened can be tried again", async () => {
    const a = setup();
    a.s.fail.start = "no tab";
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "easy" });
    a.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "c", agent: "claude", sessionId: "s" });
    a.s.crews.c = crewRecord("c", "failed");
    delete a.s.fail.start;
    await a.act({ type: "task.retry", id: "t1" });
    expect(a.s.calls.filter((c) => c.startsWith("start"))).toHaveLength(2);
  });

  it("a project taken out of the config while a PR is checked does not end the daemon", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); await a.captainUp("t1");
    await a.act({ type: "task.create", title: "B", start: true, difficulty: "hard" }); await a.captainUp("t2");
    for (const id of ["t1", "t2"]) a.planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: id, cwd: `/w/alpha/.worktrees/${id}` });
    const check = a.planner.checkPrs();
    delete (a.config.projects as Record<string, unknown>).alpha;
    await expect(check).resolves.toBeUndefined();
  });
});

describe("messages to a session", () => {
  async function running() { const a = setup(); await a.act({ type: "goal.create", text: "Four screens", horizon: "week" }); await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard", goal: "g1" }); await a.captainUp("t1"); return a; }

  it("are delivered once and the record says so", async () => {
    const a = await running();
    await a.act({ type: "goal.edit", id: "g1", horizon: "month" });
    await a.tick(); await a.tick(); await a.tick();
    expect(a.s.calls.filter((c) => c.startsWith("deliver"))).toEqual([expect.stringContaining("this month")]);
    expect(a.task("t1").messages.at(-1)).toMatchObject({ kind: "goal", state: "delivered" });
  });

  it("a message held for approval in the session is not delivered, and is not sent again: each try would add a prompt (#1266)", async () => {
    const a = await running();
    a.s.fail.deliver = "Message to crew 'x' is held: approval. Resolve it in the crew's session, then re-send.";
    await a.act({ type: "goal.edit", id: "g1", horizon: "month" });
    await a.tick(); await a.tick(60_000); await a.tick(60_000);
    expect(a.s.calls.filter((c) => c.startsWith("deliver"))).toHaveLength(1);
    expect(a.task("t1")).toMatchObject({ facts: ["not-delivered"], messages: [expect.objectContaining({ state: "not-delivered", reason: expect.stringContaining("is held") })] });
  });

  it("a message that cannot be delivered is tried for five minutes, then marked not delivered", async () => {
    const a = await running();
    a.s.fail.deliver = "an open dialog";
    await a.act({ type: "goal.edit", id: "g1", horizon: "month" });
    await a.tick(); expect(a.task("t1").messages.at(-1)!.state).toBe("pending");
    await a.tick(6 * 60_000);
    expect(a.task("t1")).toMatchObject({ facts: ["not-delivered"], messages: [expect.objectContaining({ state: "not-delivered", reason: "an open dialog" })] });
  });

  it("a closed session gets what it missed when it is reopened", async () => {
    const a = await running();
    a.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await a.act({ type: "goal.edit", id: "g1", horizon: "month" });
    await a.tick();
    expect(a.task("t1").messages.at(-1)).toMatchObject({ state: "not-delivered", reason: expect.stringContaining("closed") });
    expect(a.task("t1")).toMatchObject({ column: "waiting", waiting: { kind: "lost" }, light: "closed" });
    await a.act({ type: "task.resume", id: "t1" });
    expect(a.s.calls.at(-1)).toMatch(/^resume t1: Goal: "Four screens" \(this month/);
    expect(a.task("t1").messages.at(-1)!.state).toBe("delivered");
  });

  it("a crew that gave up but still has its tab is messaged, not opened a second time", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "easy" }); a.crewUp("t1");
    a.crewSays("t1", "failed", { type: "task.failed", id: "crew-t1", error: "no access" }, "x");
    a.s.activity["crew:crew-t1"] = "idle";
    expect(a.task("t1")).toMatchObject({ column: "waiting", waiting: { kind: "gave-up", text: "no access" } });
    await a.act({ type: "task.redo", id: "t1", comment: "you have access now" });
    await a.tick();
    expect(a.s.calls.filter((c) => /resume|deliver/.test(c))).toEqual([expect.stringMatching(/^deliver t1: .*[\s\S]*you have access now/)]);
  });

  it("a message missed while the session looked closed goes out once it turns out to be there", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "easy" }); a.crewUp("t1");
    a.crewSays("t1", "failed", { type: "task.failed", id: "crew-t1", error: "e" }, "x");
    a.s.activity["crew:crew-t1"] = "gone";
    a.s.fail.resume = "Crew 't1' is already open";
    await a.act({ type: "task.redo", id: "t1", comment: "again" });
    expect(a.task("t1").messages.at(-1)).toMatchObject({ state: "not-delivered", reason: "Crew 't1' is already open" });
    a.s.activity["crew:crew-t1"] = "idle";
    await a.act({ type: "task.resume", id: "t1" });
    await a.tick();
    expect(a.s.calls.at(-1)).toMatch(/^deliver t1: [\s\S]*again/);
    expect(a.task("t1").messages.at(-1)!.state).toBe("delivered");
  });

  it("a session asked to stop is stopped and closed once its turn after the message has ended", async () => {
    const a = await running();
    await a.act({ type: "task.move", id: "t1", to: "backlog" });
    await a.tick(); await a.tick();
    expect(a.task("t1").facts).toContain("stopping");
    expect(a.s.calls).not.toContain("close t1");
    a.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    await a.tick();
    expect(a.task("t1")).toMatchObject({ stage: "backlog", facts: [], light: "closed" });
    expect(a.s.calls.filter((c) => c === "close t1")).toHaveLength(1);
  });
});

describe("a captain's crew", () => {
  async function split() {
    const a = setup();
    await a.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await a.captainUp("t1");
    a.planner.crewStarting({ project: "alpha", parent: "t1", title: "Child", text: "x", step: "2.1", by: { role: "captain", via: "cli", task: "t1" } });
    a.crewUp("t2");
    await a.tick();
    return a;
  }
  const blocked = (q: string): ControlEvent => ({ type: "task.blocked", id: "crew-t2", reason: "explicit", question: q });

  it("reports to that captain, not to the commander or the operator", async () => {
    const a = await split();
    expect(a.crewSays("t2", "blocked", blocked("Which table?"), "CREW BLOCKED t2: Which table?")).toBe(true);
    await a.tick();
    expect(a.s.calls.at(-1)).toMatch(/^deliver t1: t2 \(step 2\.1\): CREW BLOCKED t2: Which table\?/);
    await a.tick(60_000);
    expect([a.s.operator, a.s.commander]).toEqual([[], []]);
    a.crewSays("t2", "done", { type: "task.done", id: "crew-t2", resultRef: "", message: "all green" }, "CREW DONE t2: all green");
    await a.tick(20_000);
    expect(a.s.calls.at(-1)).toContain("CREW DONE t2: all green");
    expect(a.task("t2")).toMatchObject({ finished: { note: "all green", for: "captain" }, column: "progress" });
    expect(a.s.operator).toEqual([]);
  });

  it("a question passed up reaches the operator once, with where to answer", async () => {
    const a = await split();
    a.crewSays("t2", "blocked", blocked("Drop the column?"), "x");
    await a.act({ type: "report.pass-up", id: "t2" }, { role: "captain", via: "mcp", task: "t1" });
    await a.tick(); await a.tick(); await a.tick();
    expect(a.s.operator).toEqual(['"Child" [t2] asks: Drop the column? (⚓ alpha:t1 or 🔧 alpha:t2)']);
  });

  it("a crew the commander started shows in the records and is never typed into the commander", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "Easy", start: true, difficulty: "easy" }); a.crewUp("t1");
    a.planner.tick(); // the daemon has been running for a while
    expect(a.crewSays("t1", "blocked", { type: "task.blocked", id: "crew-t1", reason: "explicit", question: "Which?" }, "x")).toBe(true);
    await a.tick();
    expect(a.s.operator).toEqual(['"Easy" [t1] asks: Which? (🔧 alpha:t1)']);
    expect(a.s.commander).toEqual([]);
  });
});

it("a question while planning is told to the operator once, like any other", async () => {
  const a = setup();
  await a.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard" }); await a.captainUp("t1");
  await a.tick();
  await a.act({ type: "report.ask", id: "t1", question: "A or B?" }, { role: "captain", via: "mcp", task: "t1" });
  await a.tick(); await a.tick();
  expect(a.task("t1")).toMatchObject({ column: "planning", waiting: { kind: "question" } });
  expect(a.s.operator).toEqual(['"Returns" [t1] asks: A or B? (⚓ alpha:t1)']);
});

describe("a task that is over closes its session", () => {
  const pane = (id: string) => taskPaneKey("alpha", id);
  const ends = (a: ReturnType<typeof setup>) => a.s.calls.filter((c) => c.startsWith("end"));
  const last = (a: ReturnType<typeof setup>, id = "t1") => a.planner.events("alpha", { task: id }).at(-1)!;
  async function up(as: "captain" | "crew", activity: "busy" | "idle") {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: as === "captain" ? "hard" : "easy" });
    if (as === "captain") await a.captainUp("t1"); else a.crewUp("t1");
    await a.tick();
    const key = as === "captain" ? pane("t1") : "crew:crew-t1";
    a.s.activity[key] = activity;
    return { ...a, key };
  }

  it.each([["captain", "task.done"], ["crew", "task.done"], ["captain", "task.drop"], ["crew", "task.drop"]] as const)("an idle %s after %s: at once, but after the answer", async (as, type) => {
    const a = await up(as, "idle");
    await a.act({ type, id: "t1" });
    expect(ends(a)).toEqual([]); // the operator's click waited for nothing
    a.s.activity[a.key] = "idle";
    if (as === "captain") { // an idle captain is told first (#1305) and closed when it has read it
      a.s.activityAt[a.key] = a.s.now;
      await a.tick(); await a.tick();
      expect([a.s.calls.filter((c) => c.startsWith("deliver")).length, ends(a)]).toEqual([1, []]);
      a.s.activityAt[a.key] = a.s.now + 500;
    }
    await a.tick();
    expect(ends(a)).toEqual(["end t1"]);
    await a.tick();
    expect(last(a)).toMatchObject({ kind: "session.closed", text: "Closed the session of t1" });
    expect(a.planner.task("alpha", "t1")).not.toHaveProperty("closing");
    await a.tick(120_000);
    expect(ends(a)).toHaveLength(1);
    expect(a.task("t1")).toMatchObject({ column: type === "task.done" ? "done" : "dropped", facts: [] });
    expect(a.task("t1").waiting).toBeUndefined();
    expect([a.s.operator, a.s.commander]).toEqual([[], []]);
  });

  it("one at work is told first and closed when that turn is over; one that never ends stays, and can be closed by hand", async () => {
    const a = await up("captain", "busy");
    await a.act({ type: "task.done", id: "t1" });
    await a.tick(); await a.tick();
    expect(a.s.calls.at(-1)).toMatch(/^deliver t1: The operator marked this task done\.\nThere is nothing left to do/);
    await a.tick(30_000);
    expect([ends(a), a.task("t1").facts]).toEqual([[], []]);
    await a.tick(40_000);
    expect([ends(a), a.task("t1").facts]).toEqual([[], ["session-open"]]);
    expect(statusText(a.planner.board())).toContain('"A" [t1]: its session is still open');
    const b = await up("captain", "busy");
    await b.act({ type: "task.done", id: "t1" });
    await b.tick(); await b.tick(); b.s.activity[b.key] = "idle"; b.s.activityAt[b.key] = b.s.now + 500;
    await b.tick();
    expect(ends(b)).toEqual(["end t1"]);
    await a.act({ type: "task.close-session", id: "t1" });
    await a.tick();
    expect(ends(a)).toEqual(["end t1"]);
  });

  it("an idle captain whose message cannot be delivered is closed all the same", async () => {
    const a = await up("captain", "idle");
    a.s.fail.deliver = "no socket";
    await a.act({ type: "task.done", id: "t1" });
    for (let i = 0; i < 12; i++) await a.tick(60_000);
    expect(ends(a)).toEqual(["end t1"]);
  });

  it("is not closed while the daemon does not know yet what it does", async () => {
    const a = await up("captain", "idle");
    await a.act({ type: "task.done", id: "t1" });
    a.s.activity[a.key] = "unknown";
    await a.tick();
    expect(ends(a)).toEqual([]);
  });

  it("a resume asked for while the closing runs waits until it is over (t22)", async () => {
    const a = await up("crew", "idle");
    let open!: () => void;
    a.s.gate = new Promise<void>((r) => { open = r; });
    await a.act({ type: "task.done", id: "t1" });
    await a.tick();
    expect(ends(a)).toEqual(["end t1"]);
    expect(a.planner.resumeWait("alpha", "crew-t1")).toEqual({ wait: true });
    open();
    await flush();
    expect(a.planner.resumeWait("alpha", "crew-t1")).toEqual({ wait: false });
  });

  it("a closing that has not started stops when the crew of the card is resumed (t22)", async () => {
    const a = await up("crew", "busy");
    await a.act({ type: "task.done", id: "t1" });
    expect(a.planner.resumeWait("alpha", "crew-t1")).toEqual({ wait: false });
    a.s.activity[a.key] = "ended";
    await a.tick(); // the resume is on its way: not closed under it
    expect(ends(a)).toEqual([]);
    a.crewSays("t1", "working", { type: "task.reopened", id: "crew-t1" }, "");
    a.s.activity[a.key] = "idle"; // the resumed session is up
    await a.tick(120_000);
    expect(ends(a)).toEqual([]);
    expect(a.planner.task("alpha", "t1")).not.toHaveProperty("closing");
    expect(a.task("t1")).toMatchObject({ column: "done", facts: ["session-open"] });
    expect(last(a)).toMatchObject({ kind: "session.resumed" });
  });

  it("a resume that never reopens the crew only holds the closing for a while (t22)", async () => {
    const a = await up("crew", "idle");
    await a.act({ type: "task.done", id: "t1" });
    a.planner.resumeWait("alpha", "crew-t1");
    await a.tick();
    expect(ends(a)).toEqual([]);
    await a.tick(60_000);
    expect(ends(a)).toEqual(["end t1"]);
  });

  it("a close that fails is one line in the history, and done stays done", async () => {
    const a = await up("crew", "idle");
    a.s.fail.end = "Crew 't1' is under operator takeover";
    await a.act({ type: "task.done", id: "t1" });
    await a.tick(); await a.tick(); await a.tick(120_000);
    expect(ends(a)).toHaveLength(1);
    expect(last(a)).toMatchObject({ kind: "session.close-failed", text: "Its session could not be closed: Crew 't1' is under operator takeover" });
    expect(a.task("t1")).toMatchObject({ column: "done", facts: ["session-open"] });
    // #1306: a command that failed is never silent.
    expect(a.s.operator).toEqual([expect.stringContaining("operator takeover")]);
  });

  it("the operator's own session stays open and is without a task again", async () => {
    const a = setup();
    a.s.sessions = [{ sessionId: "mine", agent: "claude", cwd: "/w/alpha", activity: "idle", socket: "/s" }];
    await a.act({ type: "session.adopt", sessionId: "mine" });
    expect(a.planner.board().loose).toEqual([]);
    await a.act({ type: "task.done", id: "t1" });
    await a.tick(); await a.tick(120_000);
    expect(ends(a)).toEqual([]);
    expect(a.planner.board().loose).toMatchObject([{ sessionId: "mine" }]);
    expect(a.task("t1").facts).toEqual([]);
    await expect(a.act({ type: "task.close-session", id: "t1" })).rejects.toThrow(/your own/);
  });

  /** t70: a session that took the task and was restarted into its role, in the tab the operator opened. */
  async function restartedInPlace() {
    const a = setup();
    const ref = { sessionId: "mine", agent: "claude", cwd: "/w/alpha", workspaceId: "w", surfaceId: "f" };
    a.s.sessions = [{ ...ref, activity: "idle" }];
    await a.act({ type: "session.take", title: "Mine", ...ref }, { role: "session", via: "cli" });
    a.planner.holder("alpha", "t1", { role: "captain", name: "t1-mine", side: "t1-mine", agent: "claude", sessionId: "mine", cwd: "/w/alpha" }, true);
    a.planner.intoRoleDone("alpha", "t1");
    a.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    return a;
  }

  it("says that the operator opened its session only as long as it is that conversation (t73)", async () => {
    const a = await restartedInPlace();
    const by = () => a.planner.task("alpha", "t1")!.holder!.startedBy.role;
    const again = (sessionId: string) => a.planner.holder("alpha", "t1", { role: "captain", name: "t1-mine", side: "t1-mine", agent: "claude", sessionId, cwd: "/w/alpha" });
    again("mine"); expect(by()).toBe("session");
    again("new"); expect(by()).toBe("daemon");
  });

  it("a session that took a task and was restarted into its role is closed like any other after done (t70)", async () => {
    const a = await restartedInPlace();
    await a.act({ type: "task.done", id: "t1" });
    await a.tick(); await a.tick(120_000);
    expect(ends(a)).toEqual(["end t1"]);
    expect(a.planner.board().loose).toEqual([]);
  });

  it("'Close session' works on it, when done kept it open (t70)", async () => {
    const a = await restartedInPlace();
    await a.act({ type: "task.done", id: "t1", keepSessions: true });
    expect(a.task("t1").facts).toEqual(["session-open"]);
    await a.act({ type: "task.close-session", id: "t1" });
    await a.tick(); await a.tick();
    expect(ends(a)).toEqual(["end t1"]);
  });

  it("reopened and started, it gets its conversation back and is not told to stop", async () => {
    const a = await up("captain", "busy");
    await a.act({ type: "task.done", id: "t1" });
    a.s.activity[a.key] = "ended"; // it went before the message reached it
    await a.tick(); await a.tick();
    expect(ends(a)).toEqual(["end t1"]);
    await a.act({ type: "task.reopen", id: "t1" });
    await a.act({ type: "task.resume", id: "t1" });
    expect(a.s.calls.at(-1)).toMatch(/^resume t1: /);
    expect(a.s.calls.at(-1)).not.toMatch(/marked this task done/);
  });

  it("nothing about it reaches the commander, its parent or the operator; a child still open keeps its session and asks the operator from now on", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await a.captainUp("t1");
    const by = { role: "captain", via: "cli", task: "t1" };
    for (const title of ["Finished", "Open"]) a.planner.crewStarting({ project: "alpha", parent: "t1", title, text: "x", by });
    a.crewUp("t2"); a.crewUp("t3");
    a.crewSays("t2", "done", { type: "task.done", id: "crew-t2", resultRef: "", message: "ok" }, "CREW DONE");
    a.crewSays("t3", "blocked", { type: "task.blocked", id: "crew-t3", reason: "explicit", question: "Which?" }, "CREW BLOCKED");
    await a.tick();
    for (const k of [pane("t1"), "crew:crew-t2", "crew:crew-t3"]) a.s.activity[k] = "idle";
    await a.act({ type: "task.done", id: "t1" });
    const delivered = a.s.calls.length;
    await a.tick(); await a.tick();
    expect(ends(a).sort()).toEqual(["end t1", "end t2"]);
    expect(a.crewSays("t2", "cancelled", { type: "task.cancelled", id: "crew-t2", reason: "closed by captain" }, "CREW gone")).toBe(true);
    await a.tick();
    expect(a.s.calls.slice(delivered).filter((c) => c.startsWith("deliver")).map((c) => c.slice(0, 10))).toEqual(["deliver t1"]);
    expect(a.task("t3")).toMatchObject({ column: "waiting", waiting: { kind: "question", where: "🔧 alpha:t3" } });
    expect(a.s.operator).toEqual(['"Open" [t3] asks: Which? (🔧 alpha:t3)']);
    expect(a.s.commander).toEqual([]);
  });
});

describe("the operator's day", () => {
  it("writes the daily log each evening and closes the day after midnight", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "Fix rounding", start: true, difficulty: "easy" }); a.crewUp("t1");
    await a.tick();
    const file = join(a.s.root, "docs", "alpha", "daily", "2026-12-23.md");
    expect(existsSync(file)).toBe(false);
    a.s.now = new Date(2026, 11, 23, 21, 5).getTime(); await a.tick();
    expect(readFileSync(file, "utf-8")).not.toContain("## Done");
    await a.act({ type: "task.done", id: "t1" });
    a.s.now = new Date(2026, 11, 24, 0, 5).getTime(); await a.tick();
    expect(readFileSync(file, "utf-8")).toMatch(/## Done\n\n- 21:05 t1 Fix rounding/);
  });

  it("sends one morning message with what waits and yesterday's goal", async () => {
    const a = setup();
    await a.act({ type: "goal.create", text: "Ship it", horizon: "day" });
    await a.tick();
    a.s.now = new Date(2026, 11, 24, 8, 0).getTime(); await a.tick();
    expect(a.s.morning).toEqual([]); // switched on at 09:00 yesterday, and it is 08:00 now
    a.s.now = new Date(2026, 11, 24, 8, 31).getTime(); await a.tick(); await a.tick(120_000);
    expect(a.s.morning).toHaveLength(1);
    expect(a.s.morning[0]).toMatch(/carry over or let go\? \(1\)\n  g1 "Ship it"/);
  });

  it("reads the GitHub tickets of open cards with the pull requests, each address once a round (#1327)", async () => {
    const a = setup();
    const gh = (n: number) => `https://github.com/x/y/issues/${n}`;
    await a.act({ type: "task.create", title: "A", text: `${gh(1)} ${gh(9)} https://linear.app/acme/issue/ENG-4` });
    await a.act({ type: "task.create", title: "B", text: gh(1) });
    await a.act({ type: "task.create", title: "Over", text: gh(2) });
    await a.act({ type: "task.done", id: "t3" });
    await a.planner.checkPrs();
    expect(a.s.calls.filter((c) => c.startsWith("issue"))).toEqual([`issue ${gh(1)}`, `issue ${gh(9)}`]);
    expect(a.task("t2").tickets).toEqual([{ url: gh(1), key: "#1", title: "The orders export", state: "open" }]);
    expect(a.task("t1").tickets?.map((k) => k.state)).toEqual(["open", undefined, undefined]);
    a.s.issue = "closed"; await a.planner.checkPrs();
    expect(a.task("t1").tickets?.[0].state).toBe("closed");
  });
  it("says when a PR was merged and nobody reported", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); await a.captainUp("t1");
    await a.act({ type: "report.finished", id: "t1", note: "ok", pr: "https://github.com/x/y/pull/3" }, { role: "captain", via: "mcp", task: "t1" });
    await a.act({ type: "task.redo", id: "t1" });
    a.s.pr = "merged"; await a.planner.checkPrs();
    expect(a.task("t1")).toMatchObject({ pr: { state: "merged", number: 3 }, facts: expect.arrayContaining(["pr-merged-unreported"]) });
  });

  it("finds the PR of the task's own branch when nobody mentioned one", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); await a.captainUp("t1");
    a.planner.holder("alpha", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", sessionId: "s-t1", cwd: "/w/alpha/.worktrees/t1" });
    await a.planner.checkPrs(); expect(a.task("t1").pr).toBeUndefined();
    a.s.branchPr = "open"; await a.planner.checkPrs(); expect(a.task("t1").pr).toMatchObject({ state: "open", number: 9 });
    a.s.pr = "merged"; await a.planner.checkPrs();
    expect(a.task("t1").facts).toContain("pr-merged-unreported");
  });

  it("lists running sessions without a task, and not the ones it knows", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); await a.captainUp("t1");
    a.s.sessions = [
      { sessionId: "s-t1", agent: "claude", cwd: "/w/alpha", activity: "idle" }, { sessionId: "loose-1", agent: "claude", cwd: "/w/alpha/sub", activity: "busy", name: "notes" },
      { sessionId: "other", agent: "claude", cwd: "/w/alphabet", activity: "busy" },
    ];
    expect(a.planner.board().loose).toEqual([{ project: "alpha", sessionId: "loose-1", agent: "claude", name: "notes", cwd: "/w/alpha/sub", light: "working" }]);
    await a.act({ type: "session.dismiss", sessionId: "loose-1" });
    expect(a.planner.board().loose).toEqual([]);
  });

  it("keeps the task's own copies", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", text: "Do A well", start: true, difficulty: "hard" }); await a.captainUp("t1");
    await a.act({ type: "report.ask", id: "t1", question: "B or C?" }, { role: "captain", via: "mcp", task: "t1" });
    a.s.now += 1000; a.planner.prompted("alpha", { task: "t1", text: "C" });
    await a.act({ type: "report.finished", id: "t1", note: "A is done" }, { role: "captain", via: "mcp", task: "t1" });
    const read = (f: string) => readFileSync(join(a.s.root, "docs", "alpha", "tasks", "t1", f), "utf-8");
    expect(read("brief.md")).toContain("Do A well");
    expect(read("messages.md")).toMatch(/Question: B or C\?[\s\S]*Answer: C/);
    expect(read("result.md")).toContain("A is done");
  });
});

describe("a project with the switch off", () => {
  it("is left alone", async () => {
    const a = setup();
    expect(() => a.planner.act("off", { type: "task.create", title: "x" }, OP)).toThrow(/commander is off for off/);
    const rec = { ...crewRecord("c", "blocked"), project: "off" };
    const event: ControlEvent = { type: "task.blocked", id: "c", reason: "explicit", question: "?" };
    a.planner.onCrewEvent(rec, event);
    expect(a.planner.routeNotice({ project: "off", message: "m", record: rec, event })).toBe(false);
    a.planner.prompted("off", { crewTaskId: "c", text: "hello" });
    await a.tick();
    expect([a.s.calls, a.s.operator, a.s.commander, a.s.morning]).toEqual([[], [], [], []]);
    expect(existsSync(join(a.s.root, "state", "_planner", "off"))).toBe(false);
  });
});

describe("small gaps (#1313, #1314)", () => {
  const KID = { role: "captain", via: "mcp", task: "t1" };
  async function family() {
    const x = setup();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: KID });
    x.crewUp("t2");
    return x;
  }
  it("the notice that a goal is through goes to no task's tab: that tab is closing", async () => {
    const x = setup();
    await x.act({ type: "goal.create", text: "Ship", horizon: "week" });
    await x.act({ type: "task.create", title: "A", goal: "g1", start: true, difficulty: "hard" }); await x.captainUp("t1");
    await x.act({ type: "task.done", id: "t1", noWorkflow: true });
    await x.tick();
    const at = x.s.operator.findIndex((t) => t.includes("Mark it reached?"));
    expect([at >= 0, x.s.operatorTab[at]]).toEqual([true, undefined]);
  });
  it("#1342: a phase that can start is one notice to the operator and one message to the commander, and starts nothing", async () => {
    const x = setup();
    await x.act({ type: "goal.create", text: "Ship", horizon: "week" });
    for (const title of ["A", "B"]) await x.act({ type: "task.create", title, difficulty: "easy" });
    await x.act({ type: "goal.order", id: "g1", order: "t1 > t2" });
    await x.act({ type: "goal.start", id: "g1" }); x.crewUp("t1");
    await x.tick();
    expect(x.s.commander).toEqual([]);
    x.crewSays("t1", "done", { type: "task.done", id: "crew-t1", message: "built" } as unknown as ControlEvent, "CREW DONE: built");
    await x.tick(); await x.tick();
    const says = 'Goal "Ship" [g1]: phase 2 can start: t2 "B".';
    expect(x.s.operator.filter((t) => t.includes("can start"))).toEqual([`${says} Start it on the board, or tell the commander.`]);
    expect(x.s.commander).toEqual([expect.stringContaining(says)]);
    expect(x.s.calls.filter((c) => c.startsWith("start"))).toEqual(["start t1"]);
    await x.act({ type: "goal.start", id: "g1" });
    expect(x.s.calls.filter((c) => c.startsWith("start"))).toEqual(["start t1", "start t2"]);
  });
  it("a finished child says so in its parent's record", async () => {
    const x = await family();
    x.crewSays("t2", "done", { type: "task.done", id: "crew-t2", message: "built" } as unknown as ControlEvent, "CREW DONE: built");
    x.s.activity["crew:crew-t2"] = "idle";
    const b = x.planner.board();
    expect(taskText(b.tasks.find((t) => t.id === "t1")!, b, [])).toMatch(/"Kid" \[t2\]: finished, its captain checks it\n/);
  });
  it("what a captain sent while the daemon was down counts once it is back, by the crew's id or its name", async () => {
    for (const who of [{ crewTaskId: "crew-t2" }, { crew: "t2" }]) {
      const x = await family();
      x.crewSays("t2", "done", { type: "task.done", id: "crew-t2", message: "built" } as unknown as ControlEvent, "CREW DONE: built");
      x.s.crews["crew-t2"].lastHeartbeat = x.s.now;
      await x.act({ type: "task.done", id: "t2", noWorkflow: true });
      expect(x.task("t2").stage).toBe("done");
      keepHookEntry(join(x.s.root, "state"), { project: "alpha", ...who, kind: "sent", text: "Once more", by: KID as PlannerActor, at: x.s.now + 10 });
      await x.tick(); await x.tick();
      expect(x.task("t2").stage).toBe("progress");
      expect(x.s.calls.filter((c) => c === "reopen crew-t2")).toHaveLength(1);
      expect(x.planner.events("alpha", { task: "t2" }).filter((e) => e.text === "Reopened by the captain: Once more")).toHaveLength(1);
    }
  });
  it("a crew's report kept before the captain's message is applied before it, also when the daemon starts", async () => {
    const x = await family();
    const reported = x.s.now + 10;
    keepHookEntry(join(x.s.root, "state"), { project: "alpha", crewTaskId: "crew-t2", kind: "sent", text: "Once more", by: KID as PlannerActor, at: reported + 10 });
    x.s.now += 1000;
    const report = { project: "alpha", at: reported, taskId: "crew-t2", signal: "done", message: "built" } as const;
    keepCrewReport(join(x.s.root, "state"), report);
    x.planner.boot();
    // The look at the work takes seconds; ticks and the look itself take in the hooks' files meanwhile.
    await x.tick();
    await x.planner.checkKept(report);
    expect(x.s.calls).not.toContain("reopen crew-t2");
    x.s.crews["crew-t2"] = { ...x.s.crews["crew-t2"], state: "done", lastHeartbeat: reported };
    x.planner.onCrewEvent(x.s.crews["crew-t2"], { type: "task.done", id: "crew-t2", message: "built" } as unknown as ControlEvent, reported);
    expect(x.task("t2").finished).toBeDefined();
    rmSync(join(x.s.root, "state", "_crew-inbox"), { recursive: true });
    await x.tick();
    expect(x.task("t2").finished).toBeUndefined();
    expect(x.s.calls).toContain("reopen crew-t2");
  });
});

describe("what only the board asks for (#1269)", () => {
  it("a chat message reaches the commander with how to answer, and touches no session", async () => {
    const a = setup();
    await a.act({ type: "chat.ask", text: "Where am I?" }, { role: "operator", via: "board" });
    expect(a.s.commander).toEqual([expect.stringMatching(/^Where am I\?[^]*chat\.reply/)]);
    expect(a.s.calls).toEqual([]);
  });
  it("one pick at a time: a second one could land in the next dialog", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "easy" }); a.crewUp("t1");
    a.s.hang = true;
    await a.act({ type: "task.pick", id: "t1", option: "Yes" });
    await expect(a.act({ type: "task.pick", id: "t1", option: "Yes" })).rejects.toThrow(/on its way/);
    expect(a.s.calls.filter((c) => c.startsWith("pick"))).toHaveLength(1);
  });
  it("the options of a dialog are read for a crew only; a tab is shown for any session", async () => {
    const a = setup();
    await a.act({ type: "task.create", title: "A", start: true, difficulty: "easy" }); a.crewUp("t1");
    await a.act({ type: "task.create", title: "B", start: true, difficulty: "hard" }); await a.captainUp("t2");
    await a.act({ type: "task.create", title: "C" });
    a.s.calls.length = 0;
    expect(await a.planner.tab("alpha", "t1", "options")).toEqual({ options: ["Yes", "No"] });
    expect(await a.planner.tab("alpha", "t2", "options")).toEqual({ options: [] });
    await a.planner.tab("alpha", "t2", "show");
    expect(a.s.calls).toEqual(["options t1", "show t2"]);
    await expect(a.planner.tab("alpha", "t3", "show")).rejects.toThrow(/no session/);
    await expect(a.planner.tab("off", "t1", "options")).rejects.toThrow(/commander is off/);
  });
});

it("knows relayed text from what the operator typed", () => {
  for (const s of ["📨 captain:x → side.send", "<cross-session-message from-name=\"x\">", "<task-notification>", "<<autonomous-loop>>", "/compact", "/squadrant:take-task t3", "<command-name>/loop</command-name>"]) expect([s, isRelayedPrompt(s)]).toEqual([s, true]);
  for (const s of ["go on", "see 📨 above", "/Users/me/x.md is the file", "< 3 s is fine", "yes"]) expect([s, isRelayedPrompt(s)]).toEqual([s, false]);
});

it("a prompt the session set for itself does not accept its plan or answer its question", async () => {
  const a = setup();
  await a.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); await a.captainUp("t1");
  const captain = { role: "captain", via: "mcp", task: "t1" };
  await a.act({ type: "report.plan-ready", id: "t1", note: "steps" }, captain);
  a.planner.scheduled("alpha", { task: "t1", text: "check the build" });
  a.s.now += 1000;
  a.planner.prompted("alpha", { task: "t1", text: "check the build\n" });
  await expect(a.act({ type: "task.accept-plan", id: "t1" }, captain)).rejects.toThrow(/has not answered/);
  a.planner.prompted("alpha", { task: "t1", text: "yes, build it" });
  await a.act({ type: "task.accept-plan", id: "t1" }, captain);
  expect(a.planner.events("alpha", { task: "t1" }).at(-1)!.by).toEqual({ role: "operator", via: "tab", word: "yes, build it" });
});

describe("a crew's next permission prompt (#1312)", () => {
  it("is announced once with its own text", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" }); x.crewUp("t1");
    const crew = x.s.crews["crew-t1"]!;
    const dialog = async (question: string) => {
      x.s.crews["crew-t1"] = { ...crew, state: "blocked", question, blockedOnPermission: true };
      x.s.activity["crew:crew-t1"] = "waiting"; x.s.activityAt["crew:crew-t1"] = x.s.now;
      await x.tick(16_000); await x.tick();
    };
    await x.tick();
    await dialog("run Bash(a)");
    await dialog("run signal_done");
    expect(x.s.operator.filter((m) => m.includes("has an open dialog")).map((m) => m.replace(/.*has an open dialog: (.*?)( \(.*)?$/, "$1"))).toEqual(["run Bash(a)", "run signal_done"]);
  });
});

describe("a report that waited for the daemon", () => {
  it("is announced to the operator once, like any other", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" }); x.crewUp("t1");
    await x.tick();
    const y = setup(x.s.root);
    y.s.now = x.s.now; y.s.crews = x.s.crews; y.s.activity = { ...x.s.activity };
    y.planner.boot();
    y.crewSays("t1", "done", { type: "task.done", id: "crew-t1", message: "built" } as unknown as ControlEvent, "CREW DONE: built");
    await y.tick(); await y.tick();
    expect(y.s.operator.filter((m) => m.includes("finished: built"))).toHaveLength(1);
  });
});

describe("two done signals of a crew that overlap", () => {
  it("write one Finished line", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "A line", start: true, difficulty: "easy" });
    x.crewUp("t1");
    const store = createStore(join(x.s.root, "tasks"));
    store.put(x.s.crews["crew-t1"]!);
    const d = createDaemon({ store, now: () => x.s.now, onEvent: (rec, ev) => { x.s.crews[rec.id] = rec; x.planner.onCrewEvent(rec, ev); } });
    // Both were checked against a working record before either was applied, and neither has a key.
    const done = () => d.handle(buildSignalRequest("done", { taskId: "crew-t1", project: "alpha", message: "built" }) as never);
    await Promise.all([done(), done()]);
    expect(x.planner.events("alpha", { task: "t1" }).filter((e) => e.kind === "report.finished").map((e) => e.text)).toEqual(["Finished: built"]);
  });
});

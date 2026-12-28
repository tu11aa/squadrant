import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ControlEvent, SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { createPlanner, isRelayedPrompt, taskPaneKey, type PlannerHost } from "../runtime.js";
import { statusText } from "../status-text.js";
import { crewRecord, OP, WED } from "./helpers.js";

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

function setup(root = mkdtempSync(join(tmpdir(), "planner-rt-"))) {
  const s = {
    root, now: WED, calls: [] as string[], operator: [] as string[], commander: [] as string[], morning: [] as string[], intoRole: [] as string[],
    activity: {} as Record<string, SessionActivity["activity"]>, activityAt: {} as Record<string, number>, crews: {} as Record<string, TaskRecord>,
    gate: undefined as Promise<void> | undefined, fail: {} as Partial<Record<"start" | "deliver" | "resume" | "close" | "pick" | "end", string>>, noHost: false, running: true, chatFails: false, hang: false, pr: "open" as "open" | "merged", branchPr: undefined as "open" | "merged" | undefined, sessions: [] as ReturnType<PlannerHost["sessions"]>,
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
    close: (p, t) => step("close", `close ${t}`),
    end: async (p, t) => { await step("end", `end ${t}`); s.activity[taskPaneKey(p, t)] = s.activity[`crew:crew-${t}`] = "ended"; return `Closed the session of ${t}`; },
    pick: (p, t, o) => step("pick", `pick ${t} ${o}`),
    prState: async () => s.pr,
    prOf: async (cwd) => (s.branchPr && cwd === "/w/alpha/.worktrees/t1" ? { url: "https://github.com/x/y/pull/9", state: s.branchPr } : undefined),
    sessions: () => s.sessions,
    runs: () => s.running,
    notice: async () => {},
    options: async (_p, t) => { s.calls.push(`options ${t}`); return ["Yes", "No"]; },
    showTab: async (_p, t) => { s.calls.push(`show ${t}`); },
  };
  const config = { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true }, off: { path: "/w/off", captainName: "o" } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => config, now: () => s.now, log: () => {},
    crew: (_p, id) => s.crews[id],
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.activityAt[k] ?? s.now } : undefined),
    bind: (k) => { s.activity[k] = "idle"; s.calls.push(`bind ${k}`); }, host: () => (s.noHost ? undefined : host), intoRole: (_p, t) => { s.intoRole.push(t); },
    toCommander: async (_p, t) => { if (s.chatFails) throw new Error("mailbox is full"); s.commander.push(t); }, toOperator: (_p, _id, t) => { s.operator.push(t); }, morning: (_p, t) => { s.morning.push(t); },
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

// #1306: no command fails silently. Each path: the reply, the record, the history and who is told.

const COMMANDER = { role: "commander", via: "mcp", word: "do it" };
const CAPTAIN = { role: "captain", via: "mcp", task: "t1" };
const NOT_DONE = /^Requested, not done yet: .*squadrant task show t\d+ --project alpha/s;
const history = (x: ReturnType<typeof setup>, id: string) => x.planner.events("alpha", { task: id }).map((e) => e.text);
const rec = (x: ReturnType<typeof setup>, id: string) => x.planner.task("alpha", id)!;

/** A hard task whose captain is up and then closed. */
async function closedCaptain(x = setup()) {
  await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" });
  await x.captainUp("t1");
  x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
  return x;
}

describe("resume", () => {
  it("replies that it is not done, writes no Reopened before it is, and tells the operator and the commander why it failed", async () => {
    const x = await closedCaptain();
    x.s.fail.resume = "its tab runs 'vim'";
    const holder = rec(x, "t1").holder;
    const r = await x.act({ type: "task.resume", id: "t1" }, COMMANDER);
    expect(r.message).toMatch(NOT_DONE);
    expect(rec(x, "t1").op).toMatchObject({ what: "reopen", failed: "its tab runs 'vim'" });
    expect(rec(x, "t1").holder).toEqual(holder);
    expect(history(x, "t1")).toContain("Reopening captain \"t1\" failed: its tab runs 'vim'");
    expect(history(x, "t1").join("\n")).not.toContain("Reopened");
    expect(x.s.operator.filter((t) => t.includes("vim"))).toHaveLength(1);
    expect(x.s.commander.filter((t) => t.includes("vim"))).toHaveLength(1);
    expect(x.task("t1").facts).toContain("action-failed");
    expect(statusText(x.planner.board())).toContain("reopening failed: its tab runs 'vim'");
  });

  it("is cleared by the next success, which is the first time the history says Reopened", async () => {
    const x = await closedCaptain();
    x.s.fail.resume = "no";
    await x.act({ type: "task.resume", id: "t1" });
    delete x.s.fail.resume;
    const r = await x.act({ type: "task.retry", id: "t1" });
    expect(r.message).toMatch(NOT_DONE);
    expect(rec(x, "t1").op).toBeUndefined();
    expect(history(x, "t1")).toContain("Reopened captain \"t1\"");
  });

  it("tells a captain that asked for its child's, once", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.planner.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: CAPTAIN });
    x.crewUp("t2"); x.s.activity["crew:crew-t2"] = "ended"; x.s.crews["crew-t2"] = crewRecord("crew-t2", "cancelled", { name: "t2" });
    x.s.fail.resume = "boom";
    await x.act({ type: "task.resume", id: "t2" }, CAPTAIN);
    for (let i = 0; i < 3; i++) await x.tick();
    expect(rec(x, "t1").messages.filter((m) => m.text.includes("boom"))).toHaveLength(1);
    expect(x.s.commander.join()).not.toContain("boom");
  });

  it("set off by a redo of a closed session says so in the reply and on the record", async () => {
    const x = await closedCaptain();
    await x.act({ type: "task.judge", id: "t1", difficulty: "hard", why: "x" });
    x.planner.holder("alpha", "t1", rec(x, "t1").holder!);
    x.s.fail.resume = "boom";
    await x.act({ type: "report.finished", id: "t1", note: "built" }, { role: "captain", via: "mcp", task: "t1", sessionId: "s-t1" });
    const r = await x.act({ type: "task.redo", id: "t1" });
    expect(r.message).toMatch(NOT_DONE);
    expect(rec(x, "t1").op).toMatchObject({ what: "reopen", failed: "boom" });
    expect(rec(x, "t1").messages.at(-1)).toMatchObject({ state: "not-delivered", reason: "boom" });
  });
});

describe("a crew whose agent was ended (#1306)", () => {
  it.each(["ended", "gone"] as const)("shows closed and can be resumed (%s), although its record says it waits", async (a) => {
    const x = setup();
    await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" }); x.crewUp("t1");
    x.s.crews["crew-t1"] = crewRecord("crew-t1", "awaiting-input", { name: "t1" });
    x.s.activity["crew:crew-t1"] = a;
    expect(x.task("t1").light).toBe("closed");
    await x.act({ type: "task.resume", id: "t1" });
    expect(x.s.calls.at(-1)).toContain("resume t1");
  });
});

it("#1306: after a daemon restart, a crew whose agent is not running is closed, one that runs is not", async () => {
  const x = setup();
  await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" }); x.crewUp("t1");
  x.s.crews["crew-t1"] = crewRecord("crew-t1", "awaiting-input", { name: "t1", sessionId: "s-t1" });
  delete x.s.activity["crew:crew-t1"];
  x.s.running = true;
  expect(x.task("t1").light).toBe("idle");
  x.s.running = false;
  expect(x.task("t1").light).toBe("closed");
});

describe("a second resume while one runs (#1311)", () => {
  it("is refused whoever asks, one Reopened line, and the holder of the first try is what a failure puts back", async () => {
    const x = await closedCaptain();
    let release!: () => void;
    x.s.gate = new Promise<void>((r) => { release = r; });
    const holder = rec(x, "t1").holder;
    await x.act({ type: "task.resume", id: "t1" });
    x.planner.holder("alpha", "t1", { ...holder!, name: "t1-2" }); // what the launch does before it launches
    for (const by of [OP, COMMANDER]) await expect(x.act({ type: "task.resume", id: "t1" }, by)).rejects.toThrow(/already being resumed/);
    expect(rec(x, "t1").op!.before).toEqual(holder);
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toHaveLength(1);
    release(); await x.tick();
    expect(history(x, "t1").filter((l) => l.startsWith("Reopened"))).toHaveLength(1);
  });

  it("a message that would reopen it waits for the one under way", async () => {
    const x = await closedCaptain();
    await x.act({ type: "report.finished", id: "t1", note: "built" }, { role: "captain", via: "mcp", task: "t1", sessionId: "s-t1" });
    let release!: () => void;
    x.s.gate = new Promise<void>((r) => { release = r; });
    const holder = rec(x, "t1").holder;
    await x.act({ type: "task.resume", id: "t1" });
    await x.act({ type: "task.redo", id: "t1" });
    expect(rec(x, "t1").op!.before).toEqual(holder);
    expect(rec(x, "t1").messages.at(-1)).toMatchObject({ kind: "redo", state: "pending" });
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    release(); await x.tick(); await x.tick(60_000);
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toHaveLength(1);
    expect(rec(x, "t1").messages.at(-1)).toMatchObject({ kind: "redo", state: "delivered" });
  });
});

describe("close, pick, end", () => {
  it("a failed close is on the record and the history never says Closed", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.s.fail.close = "its session was not found";
    const r = await x.act({ type: "task.close-session", id: "t1" });
    expect(r.message).toMatch(NOT_DONE);
    expect(rec(x, "t1").op).toMatchObject({ what: "close", failed: "its session was not found" });
    expect(history(x, "t1").join("\n")).not.toMatch(/^Closed/m);
    expect(x.s.operator.join()).toContain("its session was not found");
  });

  it("a close that worked says Closed", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await x.act({ type: "task.close-session", id: "t1" });
    expect(history(x, "t1")).toContain("Closed captain \"t1\"");
    expect(rec(x, "t1").op).toBeUndefined();
  });

  it("a failed pick is on the record and nothing says Picked", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Kid", start: true, difficulty: "easy" }); x.crewUp("t1");
    x.s.fail.pick = "no dialog is open";
    const r = await x.act({ type: "task.pick", id: "t1", option: "Yes" });
    expect(r.message).toMatch(NOT_DONE);
    expect(rec(x, "t1").op).toMatchObject({ what: "answer", failed: "no dialog is open" });
    expect(history(x, "t1").join("\n")).not.toContain("Picked \"Yes\" in");
    expect(x.s.operator.join()).toContain("no dialog is open");
  });

  it("a failed end of a done task tells who ended it", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    x.s.fail.end = "its tab was not found";
    await x.act({ type: "task.done", id: "t1" }, COMMANDER);
    for (let i = 0; i < 3; i++) await x.tick();
    expect(rec(x, "t1").closing?.failed).toBe("its tab was not found");
    expect(x.s.commander.filter((t) => t.includes("its tab was not found"))).toHaveLength(1);
    expect(history(x, "t1").join("\n")).not.toContain("Closed the session");
  });
});

describe("no host", () => {
  it("refuses at once what needs a session, and records nothing", async () => {
    const x = await closedCaptain();
    x.s.noHost = true;
    const before = history(x, "t1");
    for (const a of [{ type: "task.resume", id: "t1" }, { type: "task.close-session", id: "t1" }]) {
      await expect(x.act(a)).rejects.toThrow("the daemon has no way to");
    }
    expect(history(x, "t1")).toEqual(before);
  });

  it("a start with none is a failed step with its reason, told to who asked", async () => {
    const x = setup();
    x.s.noHost = true;
    const r = await x.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard", why: "big", ticket: null }, COMMANDER);
    expect(r.message).toMatch(NOT_DONE);
    expect(rec(x, "t1").setup!.steps.find((s) => s.state === "failed")).toMatchObject({ key: "start" });
    expect(x.s.commander.join()).toContain("no way to open sessions");
    expect(x.s.operator.join()).toContain("no way to open sessions");
  });
});

describe("start, judge, into-role, deliver, chat", () => {
  it("a failed start says why everywhere and never Started", async () => {
    const x = setup();
    x.s.fail.start = "maxCrew reached";
    await x.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard", why: "big", ticket: null }, COMMANDER);
    expect(history(x, "t1")).toContain("starting the session failed: maxCrew reached");
    expect(history(x, "t1").join("\n")).not.toMatch(/^Started/m);
    expect(x.s.commander.filter((t) => t.includes("maxCrew"))).toHaveLength(1);
    expect(x.s.operator.filter((t) => t.includes("maxCrew"))).toHaveLength(1);
  });

  it("the history says Starting when the session is recorded and Started only once it is", async () => {
    const x = setup();
    x.s.hang = true;
    await x.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard" });
    x.planner.holder("alpha", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", sessionId: "s-t1" });
    expect(history(x, "t1")).toContain("Starting captain \"t1\"");
    expect(history(x, "t1").join("\n")).not.toMatch(/^Started/m);
  });

  it("an unjudged task whose commander cannot be reached says so", async () => {
    const x = setup();
    x.s.chatFails = true;
    await x.act({ type: "task.create", title: "Returns", start: true });
    expect(rec(x, "t1").setup!.steps.find((s) => s.state === "failed")).toMatchObject({ key: "judge", reason: "mailbox is full" });
    expect(x.s.operator.join()).toContain("mailbox is full");
  });

  it("a restart into the role that failed says why", async () => {
    const x = setup();
    x.s.hang = true;
    await x.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard" });
    x.planner.intoRoleDone("alpha", "t1", "the session never went idle");
    expect(x.s.operator.join()).toContain("the session never went idle");
  });

  it("a message that never arrives is a failure of its own, cleared by the next that does", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); await x.captainUp("t1");
    x.s.fail.deliver = "no socket";
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    await x.act({ type: "task.edit", id: "t1", text: "new text" });
    for (let i = 0; i < 8; i++) await x.tick(60_000);
    expect(rec(x, "t1").op).toMatchObject({ what: "message", failed: "no socket" });
    expect(x.s.operator.filter((t) => t.includes("no socket"))).toHaveLength(1);
    delete x.s.fail.deliver;
    await x.act({ type: "task.retry", id: "t1" });
    await x.tick(60_000);
    expect(rec(x, "t1").op).toBeUndefined();
    expect(rec(x, "t1").messages.at(-1)!.state).toBe("delivered");
  });

  it("a chat message the commander cannot get shows in the chat", async () => {
    const x = setup();
    x.s.chatFails = true;
    await x.act({ type: "chat.ask", text: "where are we?" });
    expect(x.planner.events("alpha", {}).find((e) => e.kind === "chat.failed")?.text).toContain("mailbox is full");
  });
});

describe("a daemon that stops in the middle", () => {
  it.each([["resume", "reopen"], ["close", "close"]] as const)("marks a %s that was running as failed, with the holder as it was", async (type, what) => {
    const x = await closedCaptain();
    x.s.hang = true;
    await x.act({ type: type === "resume" ? "task.resume" : "task.close-session", id: "t1" });
    const holder = rec(x, "t1").holder;
    if (what === "reopen") x.planner.holder("alpha", "t1", { ...holder!, name: "t1-2" });
    const y = setup(x.s.root);
    y.planner.boot();
    expect(rec(y, "t1").op).toMatchObject({ what, failed: "the daemon stopped while this was running" });
    expect(rec(y, "t1").holder!.name).toBe("t1");
    expect(y.s.operator).toHaveLength(1);
  });
});

describe("a session that comes up after its resume failed (#1306)", () => {
  it("is Reopened on the record and the history at its first sign of life, not before", async () => {
    const x = await closedCaptain();
    x.s.fail.resume = "claude did not come up in the tab";
    await x.act({ type: "task.resume", id: "t1" });
    await x.tick();
    expect(rec(x, "t1").op).toMatchObject({ what: "reopen", failed: "claude did not come up in the tab" });
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    await x.tick();
    expect(rec(x, "t1").op).toBeUndefined();
    expect(history(x, "t1").at(-1)).toBe('Reopened captain "t1"');
  });

  it("activity from before the resume does not count", async () => {
    const x = await closedCaptain();
    x.s.fail.resume = "no";
    await x.act({ type: "task.resume", id: "t1" });
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    x.s.activityAt[taskPaneKey("alpha", "t1")] = WED;
    await x.tick();
    expect(rec(x, "t1").op).toMatchObject({ failed: "no" });
  });
});

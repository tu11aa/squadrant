// #1318: the card follows its session. More work on a card that waits, and a card that goes back to the backlog.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ControlEvent, PlannerActor, PlannerCheck, SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { workChanged } from "../finish-check.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { statusText, taskText } from "../status-text.js";
import { captain, CMD, crewRecord, OP, WED } from "./helpers.js";

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const ME = captain("t1");
const CREW: PlannerActor = { role: "crew", via: "mcp", task: "t1" };

function setup() {
  const root = mkdtempSync(join(tmpdir(), "planner-more-"));
  const s = { now: WED, calls: [] as string[], operator: [] as string[], activity: {} as Record<string, SessionActivity["activity"]>, at: {} as Record<string, number>, background: false, crews: {} as Record<string, TaskRecord>, closeFails: "" };
  const host = {
    start: async (_p: string, t: string) => { s.calls.push(`start ${t}`); },
    resume: async (p: string, t: string, m?: string) => { s.calls.push(`resume ${t}: ${m ?? ""}`); be(t, "busy"); },
    deliver: async (_p: string, t: string, _f: string, text: string) => { s.calls.push(`deliver ${t}: ${text}`); },
    close: async (_p: string, t: string) => { s.calls.push(`close ${t}`); if (s.closeFails) throw new Error(s.closeFails); be(t, "ended"); },
    end: async (_p: string, t: string) => { s.calls.push(`end ${t}`); be(t, "ended"); return "closed"; },
    pick: async () => {}, prState: async () => "open", prOf: async () => undefined, sessions: () => [], notice: async () => {}, options: async () => [], showTab: async () => {},
  } as unknown as PlannerHost;
  const config = { projects: { alpha: { path: root, captainName: "c", commander: true } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => config, now: () => s.now, log: () => {},
    crew: (_p, id) => s.crews[id], reopenCrew: (_p, id) => { s.calls.push(`reopen ${id}`); s.crews[id] = { ...s.crews[id], state: "awaiting-input" }; },
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.at[k] ?? s.now, ...(s.background ? { backgroundWork: true } : {}) } : undefined),
    bind: () => {}, host: () => host, intoRole: () => {}, toCommander: async () => {}, toOperator: (_p, _id, t) => { s.operator.push(t); }, morning: () => {}, crewTier: () => "alert_only",
  });
  const paneOf = (id: string) => (planner.task("alpha", id)?.holder?.crewTaskId ? `crew:crew-${id}` : taskPaneKey("alpha", id));
  function be(id: string, a: SessionActivity["activity"]) { s.activity[paneOf(id)] = a; s.at[paneOf(id)] = s.now; }
  const tick = async (ms = 1000) => { s.now += ms; planner.tick(); await flush(); };
  const act = async (a: object, by: object = OP) => { s.now += 1000; const r = planner.act("alpha", a, by); await flush(); return r; };
  const task = (id = "t1") => planner.board().tasks.find((t) => t.id === id)!;
  const who = (id: string) => (task(id).holder?.crewTaskId ? { crewTaskId: `crew-${id}` } : { task: id });
  const up = async (id = "t1", extra: object = {}) => {
    planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}`, ...extra });
    be(id, "busy"); planner.prompted("alpha", { ...who(id), text: "📨 brief" }); await flush();
  };
  const crewUp = async (id: string) => { s.crews[`crew-${id}`] = crewRecord(`crew-${id}`, "working", { name: id }); await up(id, { role: "crew", side: undefined, crewTaskId: `crew-${id}` }); };
  /** The operator types in the tab: a turn begins. What the hook answers. */
  const type = (text: string, id = "t1") => { s.now += 1000; planner.prompted("alpha", { ...who(id), text }); s.now += 10; be(id, "busy"); return planner.drain("alpha", who(id)); };
  const turnEnds = (id = "t1", waits = false) => { s.now += 1000; be(id, "idle"); planner.stopped("alpha", { ...who(id), waits, at: s.now }); };
  const wait = async (seconds: number) => { for (let i = 0; i < seconds; i += 5) await tick(5000); };
  const says = (type: "task.done" | "task.blocked", message: string, id: string) => {
    const rec = s.crews[`crew-${id}`] = { ...s.crews[`crew-${id}`], state: type === "task.done" ? "done" : "blocked" };
    planner.onCrewEvent(rec, (type === "task.done" ? { type, id: rec.id, message } : { type, id: rec.id, question: message }) as unknown as ControlEvent);
  };
  const hard = async () => { await act({ type: "task.create", title: "Returns", text: "Build the returns page", start: true, difficulty: "hard" }); await up(); };
  const finished = async () => { await hard(); await act({ type: "report.finished", id: "t1", note: "page built" }, ME); turnEnds(); await tick(); };
  const history = (id = "t1") => planner.events("alpha", { task: id }).map((e) => e.kind);
  return { s, planner, tick, act, task, up, crewUp, type, turnEnds, wait, says, hard, finished, history, be };
}

describe("more work on a finished card", () => {
  it("goes back to In progress when the operator types, and keeps the report", async () => {
    const x = setup();
    await x.finished();
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "finished" } });
    const told = x.type("also add an export button");
    expect(x.task()).toMatchObject({ column: "progress", light: "working", finished: { note: "page built" } });
    expect(x.task().waiting).toBeUndefined();
    expect(told).toMatch(/task\.edit.*report finished again.*task\.done.*question/s);
    expect(x.planner.drain("alpha", { task: "t1" })).toBeUndefined(); // once
    expect(taskText(x.task(), x.planner.board(), [])).toContain("also add an export button");
    expect(statusText(x.planner.board())).toContain("[t1]: working, on what you wrote");
  });

  it("a question changes nothing: the card waits again with the same report and no second notice", async () => {
    const x = setup();
    await x.finished();
    const report = x.task().finished;
    const notices = x.s.operator.length;
    x.type("why a page and not a dialog?");
    await x.wait(30);
    expect(x.task().column).toBe("progress"); // for as long as it answers
    x.turnEnds();
    await x.wait(20);
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "finished" }, finished: report });
    expect(x.task().more).toBeUndefined();
    expect(x.s.operator).toHaveLength(notices);
    await x.wait(200);
    expect(x.task().messages.filter((m) => m.kind === "nudge")).toEqual([]);
  });

  it("words that began no turn settle too", async () => {
    const x = setup();
    await x.finished();
    x.s.now += 1000; x.planner.prompted("alpha", { task: "t1", text: "hm" });
    x.s.at[taskPaneKey("alpha", "t1")] = x.s.now - 500;
    await x.wait(70);
    expect(x.task().column).toBe("waiting");
  });

  it("changed work takes the old report back; the session is asked once, then the card shows it as silent", async () => {
    const x = setup();
    await x.finished();
    x.type("also add an export button");
    await x.act({ type: "task.edit", id: "t1", title: "Returns with export", text: "Build the returns page, with an export button" }, ME);
    x.turnEnds();
    await x.wait(20);
    expect(x.task()).toMatchObject({ column: "progress", title: "Returns with export" });
    expect(x.task().finished).toBeUndefined();
    expect(x.history()).toContain("report.taken-back");
    await x.wait(70);
    expect(x.task().messages.filter((m) => m.kind === "nudge")).toHaveLength(1);
    x.planner.prompted("alpha", { task: "t1", text: "📨 daemon" }); x.turnEnds();
    await x.wait(30);
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "silent" } });
  });

  it("settles only when nothing is still to come: a background task, a wakeup, a crew, a question", async () => {
    const x = setup();
    await x.finished();
    x.type("run the long check once more");
    x.s.background = true; x.turnEnds();
    await x.wait(60);
    expect(x.task().column).toBe("progress");
    x.s.background = false; x.turnEnds("t1", true);
    await x.wait(60);
    expect(x.task().column).toBe("progress");
    x.be("t1", "busy"); await x.act({ type: "report.ask", id: "t1", question: "both formats?" }, ME); x.turnEnds();
    await x.wait(60);
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "question" }, more: expect.anything() });
  });

  it("\"done\" still counts for the report it answers, and ends the card", async () => {
    const x = setup();
    await x.finished();
    x.type("ok, done");
    await x.act({ type: "task.done", id: "t1" }, ME);
    expect(x.task().stage).toBe("done");
    expect(x.task().more).toBeUndefined();
  });

  it("a session that was closed on the way settles by the same evidence", async () => {
    const x = setup();
    await x.finished();
    x.type("one more thing"); x.be("t1", "ended");
    await x.wait(20);
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "finished" } });
  });

  it("a daemon message, a slash command or a prompt of its own moves nothing", async () => {
    const x = setup();
    await x.finished();
    for (const t of ["📨 daemon → message", "/compact", "<task-notification>done</task-notification>"]) x.type(t);
    expect(x.task().column).toBe("waiting");
  });

  it("a message from the commander does the same, with what to do in it", async () => {
    const x = setup();
    await x.finished();
    await x.act({ type: "task.tell", id: "t1", text: "add the export too" }, CMD);
    expect(x.task().column).toBe("progress");
    await x.tick();
    expect(x.s.calls.at(-1)).toMatch(/add the export too[\s\S]*task\.edit/);
  });

  it("so does a message a closed session is resumed with", async () => {
    const x = setup();
    await x.finished(); x.be("t1", "ended"); await x.tick();
    await x.act({ type: "task.resume", id: "t1", message: "add the export too" });
    expect(x.s.calls.at(-1)).toMatch(/^resume t1: add the export too[\s\S]*task\.edit/);
    expect(x.task().column).toBe("progress");
  });

  it("the reminder after a compact says it again", async () => {
    const x = setup();
    await x.finished();
    x.type("also add an export button");
    expect(x.planner.remind("alpha", { task: "t1" })).toMatch(/task\.edit[\s\S]*also add an export button/);
  });
});

describe("the next finished report", () => {
  const report = (x: ReturnType<typeof setup>) => x.planner.door("alpha", { type: "report.finished", id: "t1", note: "export too" }, ME);

  it("is refused until the card says what was added, and quotes the operator", async () => {
    const x = setup();
    await x.finished();
    x.type("also add an export button");
    await expect(report(x)).rejects.toThrow(/also add an export button[\s\S]*task\.edit/);
    expect(x.task().gate!.text).toContain("also add an export button");
    // a title fixed by the operator is not the session's word
    await x.act({ type: "task.edit", id: "t1", title: "Returns." });
    await expect(report(x)).rejects.toThrow(/also add/);
    await x.act({ type: "task.edit", id: "t1", title: "Returns with export" }, ME);
    await report(x);
    expect(x.task()).toMatchObject({ column: "waiting", finished: { note: "export too" } });
    expect(x.task().more).toBeUndefined();
  });

  it("is refused also after the old one was taken back", async () => {
    const x = setup();
    await x.finished();
    x.type("add an export");
    await x.act({ type: "task.edit", id: "t1", text: "with export" }, ME);
    x.type("and an import");
    x.turnEnds(); await x.wait(20);
    expect(x.task().finished).toBeUndefined();
    await expect(report(x)).rejects.toThrow(/and an import/);
  });

  it("needs no second edit for the answer to its own question", async () => {
    const x = setup();
    await x.finished();
    x.type("add an export");
    await x.act({ type: "task.edit", id: "t1", text: "with export" }, ME);
    await x.act({ type: "report.ask", id: "t1", question: "csv?" }, ME);
    x.type("yes");
    await report(x);
    expect(x.task().finished!.note).toBe("export too");
  });

  it("work that was sent back asks for the edit without a refusal", async () => {
    const x = setup();
    await x.finished();
    await x.act({ type: "task.redo", id: "t1", comment: "the button is missing" });
    expect(x.task().messages.at(-1)!.text).toMatch(/the button is missing[\s\S]*task\.edit/);
    await report(x);
    expect(x.task().finished).toBeDefined();
  });

  it("another agent, which cannot say which card it holds, is not held to it", async () => {
    const x = setup();
    await x.hard(); await x.up("t1", { agent: "codex" });
    await x.act({ type: "report.finished", id: "t1", note: "page built" }, ME);
    await x.act({ type: "task.tell", id: "t1", text: "add the export too" });
    await report(x);
    expect(x.task().finished!.note).toBe("export too");
  });
});

describe("a plan that waits", () => {
  it("stands in Planning while the captain is on the operator's words, and waits again after", async () => {
    const x = setup();
    await x.hard();
    await x.act({ type: "report.plan-ready", id: "t1", note: "two steps" }, ME); x.turnEnds(); await x.tick();
    const notices = x.s.operator.length;
    const told = x.type("why two?");
    expect(told).toContain("task.accept-plan");
    expect(x.task()).toMatchObject({ column: "planning", plan: { note: "two steps" } });
    x.turnEnds(); await x.wait(20);
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "plan" } });
    expect(x.s.operator).toHaveLength(notices);
    x.type("yes");
    await x.act({ type: "task.accept-plan", id: "t1" }, ME);
    expect(x.task()).toMatchObject({ column: "progress" });
    expect(x.task().more).toBeUndefined();
  });
});

describe("a crew that signalled done", () => {
  async function doneCrew() {
    const x = setup();
    await x.act({ type: "task.create", title: "Fix", start: true, difficulty: "easy" }); await x.crewUp("t1");
    x.says("task.done", "fixed", "t1"); x.turnEnds(); await x.tick();
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "finished" } });
    return x;
  }

  it("is at work again, with its own record open for the next report", async () => {
    const x = await doneCrew();
    expect(x.type("also the footer")).toContain("to the commander");
    expect(x.s.calls).toContain("reopen crew-t1");
    expect(x.task().column).toBe("progress");
    await expect(x.planner.checkCrew("alpha", "crew-t1", {})).rejects.toThrow(/also the footer/);
    await x.act({ type: "task.edit", id: "t1", title: "Fix header and footer" }, CREW);
    await x.planner.checkCrew("alpha", "crew-t1", {});
    x.says("task.done", "footer too", "t1");
    expect(x.task()).toMatchObject({ column: "waiting", finished: { note: "footer too" } });
  });

  it("a signal kept while the daemon was down is refused too until the card was edited", async () => {
    const x = await doneCrew();
    x.type("also the footer");
    const signal = { project: "alpha", at: x.s.now, taskId: "crew-t1", signal: "done", message: "footer too" } as const;
    await expect(x.planner.checkKept(signal)).rejects.toThrow(/also the footer/);
    expect(x.task().messages.at(-1)).toMatchObject({ kind: "redo", from: "daemon", text: expect.stringContaining("also the footer") });
    await x.act({ type: "task.edit", id: "t1", title: "Fix header and footer" }, CREW);
    await x.planner.checkKept(signal);
  });

  it("is asked for its report when it stops without one, and shows as silent after that", async () => {
    const x = await doneCrew();
    x.type("also the footer");
    await x.act({ type: "task.edit", id: "t1", title: "Fix header and footer" }, CREW);
    x.turnEnds(); await x.wait(80);
    expect(x.task().messages.filter((m) => m.kind === "nudge")).toMatchObject([{ state: "delivered", text: expect.stringContaining("crew signal") }]);
    expect(x.task().column).toBe("progress");
    x.be("t1", "busy"); x.turnEnds(); await x.wait(20);
    expect(x.task()).toMatchObject({ column: "waiting", waiting: { kind: "silent" } });
  });

  it.each([["the operator cut its turn off", false], ["the operator took it over", true]])("is not asked for it when %s (t49)", async (_why, held) => {
    const x = await doneCrew();
    x.type("also the footer");
    await x.act({ type: "task.edit", id: "t1", title: "Fix header and footer" }, CREW);
    if (held) { x.s.crews["crew-t1"] = { ...x.s.crews["crew-t1"]!, operatorHold: { since: x.s.now } }; x.turnEnds(); } else x.be("t1", "idle");
    await x.wait(300);
    expect(x.history()).toContain("report.taken-back");
    expect(x.task().messages.filter((m) => m.kind === "nudge")).toEqual([]);
  });
});

describe("what counts as changed work", () => {
  it("a new commit or a file that is not committed; never a repo that cannot be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "more-git-"));
    const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf-8" }).trim();
    git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "a");
    const c: PlannerCheck = { at: 1, code: true, cwd: dir, sha: git("rev-parse", "HEAD") };
    expect(await workChanged(c)).toBe(false);
    writeFileSync(join(dir, "f"), "x");
    expect(await workChanged(c)).toBe(true);
    git("add", "f"); git("commit", "-q", "-m", "b");
    expect(await workChanged(c)).toBe(true);
    expect(await workChanged({ ...c, sha: git("rev-parse", "HEAD") })).toBe(false);
    expect(await workChanged({ ...c, cwd: join(dir, "gone") })).toBe(false);
    expect(await workChanged({ at: 1, code: false, cwd: dir })).toBe(false);
  });
});

describe("a card back in the backlog closes its session", () => {
  const back = (x: ReturnType<typeof setup>, by: object = OP, id = "t1") => x.act({ type: "task.move", id, to: "backlog" }, by);

  it("an idle one at once, and a start opens it again", async () => {
    const x = setup();
    await x.finished();
    expect((await back(x)).message).toContain("being closed");
    await x.tick();
    expect(x.s.calls.filter((c) => /^(close|end|deliver) /.test(c))).toEqual(["close t1"]);
    expect(x.task()).toMatchObject({ column: "backlog", light: "closed", holder: { sessionId: "s-t1" } });
    expect(x.history()).toContain("session.closed");
    await x.act({ type: "task.start", id: "t1" });
    expect(x.s.calls.at(-1)).toBe("start t1");
  });

  it("one at work after it was asked to stop and its turn is over", async () => {
    const x = setup();
    await x.hard();
    await back(x); await x.tick(); await x.wait(30);
    expect(x.s.calls.at(-1)).toMatch(/^deliver t1: [\s\S]*closed after that/);
    expect(x.task().facts).toContain("stopping");
    x.turnEnds(); await x.tick();
    expect(x.s.calls.at(-1)).toBe("close t1");
  });

  it("one with an open dialog at once: nobody answers it there", async () => {
    const x = setup();
    await x.hard(); x.be("t1", "waiting");
    await back(x); await x.tick();
    expect(x.s.calls.at(-1)).toBe("close t1");
  });

  it("a captain that moves its own card after its turn", async () => {
    const x = setup();
    await x.hard();
    expect((await back(x, ME)).message).toContain("End your turn");
    await x.wait(30);
    expect(x.s.calls.filter((c) => c.startsWith("close"))).toEqual([]);
    x.turnEnds(); await x.tick();
    expect(x.s.calls.at(-1)).toBe("close t1");
  });

  it("never a tab the operator opened, and says so", async () => {
    const x = setup();
    await x.hard(); await x.up("t1", { side: undefined });
    expect((await back(x)).message).toContain("stays open");
    await x.tick(); x.turnEnds(); await x.wait(30);
    expect(x.s.calls.filter((c) => c.startsWith("close"))).toEqual([]);
    expect(x.task().facts).toEqual([]);
  });

  it("started again before the close: nothing is closed", async () => {
    const x = setup();
    await x.hard();
    await back(x);
    await x.act({ type: "task.start", id: "t1" });
    x.turnEnds(); await x.wait(30);
    expect(x.s.calls.filter((c) => c.startsWith("close"))).toEqual([]);
  });

  it("a close that fails is on the card and can be tried again", async () => {
    const x = setup();
    await x.finished(); x.s.closeFails = "the tab did not close";
    await back(x); await x.tick();
    expect(x.task()).toMatchObject({ op: { what: "close", failed: "the tab did not close" }, facts: ["action-failed"] });
    x.s.closeFails = "";
    await x.act({ type: "task.retry", id: "t1" });
    await vi.waitFor(() => expect(x.task().light).toBe("closed"));
  });

  it("takes the open crews of a captain along, not the finished ones, and tells it when it starts again", async () => {
    const x = setup();
    await x.hard();
    for (const [i, id] of ["t2", "t3"].entries()) { x.planner.crewStarting({ project: "alpha", parent: "t1", title: `Kid ${i + 1}`, text: "k", by: ME }); await x.crewUp(id); }
    x.says("task.done", "ok", "t3"); x.turnEnds("t3");
    x.turnEnds("t2"); x.turnEnds();
    expect((await back(x)).message).toContain("t2");
    await x.tick();
    expect(x.s.calls.filter((c) => c.startsWith("close")).sort()).toEqual(["close t1", "close t2"]);
    expect(x.task("t2").column).toBe("backlog");
    expect(x.task("t3").column).toBe("progress");
    await x.act({ type: "task.start", id: "t1" });
    expect(x.task().messages.at(-1)!.text).toMatch(/went to the backlog with it: t2 "Kid 1"/);
    expect(x.task("t2").asideWith).toBeUndefined();
  });

  it("also a done card whose session was kept open", async () => {
    const x = setup();
    await x.finished();
    await x.act({ type: "task.done", id: "t1", keepSessions: true });
    await back(x); await x.tick();
    expect(x.s.calls.filter((c) => /^(close|end)/.test(c))).toEqual(["close t1"]);
  });
});

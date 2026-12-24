// #1312: a crew reads as working again once its permission prompt is answered, and each new prompt has its own text.
import { describe, it, expect } from "vitest";
import type { ControlEvent, TaskRecord } from "@squadrant/shared";
import { reduce, EXPLICIT_BLOCK_REASON, PERMISSION_ANSWERED_NOTE, PERMISSION_ECHO_REASON } from "../state-machine.js";
import { ActivityTracker, type SessionActivity } from "../session-activity.js";

const working = (): TaskRecord => ({
  id: "t1", project: "p", provider: "claude", mode: "interactive", state: "working", task: "x",
  createdAt: 1, lastHeartbeat: 1, lastEvent: "", heartbeatBudgetMs: 1000, attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
});
const ask = (q: string): ControlEvent => ({ type: "task.blocked", id: "t1", reason: "crew awaiting permission (permission-request hook)", question: q, permission: true });
const echo: ControlEvent = { type: "task.blocked", id: "t1", reason: PERMISSION_ECHO_REASON, question: "Claude needs your permission", permission: true };
const yes: ControlEvent = { type: "task.progress", id: "t1", note: PERMISSION_ANSWERED_NOTE };
const own: ControlEvent = { type: "task.blocked", id: "t1", reason: EXPLICIT_BLOCK_REASON, question: "which db?" };
const run = (events: ControlEvent[], from = working()) => events.reduce((r, e, i) => reduce(r, e, 100 + i), from);

describe("permission prompt (#1312)", () => {
  it("Yes: working again, with no question left", () => {
    const r = run([ask("Bash(a)"), yes]);
    expect(r.state).toBe("working");
    expect(r.question).toBeUndefined();
    expect(r.blockedOnPermission).toBeUndefined();
  });

  it("an echo, or a repeat, changes nothing", () => {
    expect(run([ask("Bash(a)"), echo, ask("Bash(a)")]).question).toBe("Bash(a)");
  });

  it("two prompts in one turn: each has its own text", () => {
    const r = run([ask("Bash(a)"), yes, ask("signal_done")]);
    expect(r).toMatchObject({ state: "blocked", question: "signal_done" });
  });

  it("a new prompt on a still blocked record replaces the text", () => {
    expect(run([ask("Bash(a)"), ask("Bash(b)")])).toMatchObject({ state: "blocked", question: "Bash(b)" });
  });

  it("No or Esc: as before, the idle prompt ends the block", () => {
    const r = run([ask("Bash(a)"), { type: "task.turn.completed", id: "t1", turnId: "idle-prompt", idlePrompt: true }]);
    expect(r.state).toBe("awaiting-input");
    expect(r.question).toBeUndefined();
  });

  it("an ended tool does not clear the block", () => {
    expect(run([ask("Bash(a)"), { type: "task.progress", id: "t1", note: "posttooluse" }]).state).toBe("blocked");
  });

  it("the crew's own question stays through a prompt and its answer", () => {
    const r = run([own, ask("Bash(a)"), yes]);
    expect(r).toMatchObject({ state: "blocked", question: "which db?" });
  });

  it("a question asked from behind a prompt stays after the answer", () => {
    expect(run([ask("signal_blocked"), own, yes])).toMatchObject({ state: "blocked", question: "which db?" });
  });

  it("an answer with nothing blocked changes nothing", () => {
    const idle = { ...working(), state: "awaiting-input" as const };
    expect(reduce(idle, yes, 5)).toBe(idle);
  });
});

describe("the session says that a dialog was answered", () => {
  const tracked = () => {
    const answered: SessionActivity[] = [];
    const a = new ActivityTracker();
    a.onAnswered = (s) => answered.push(s);
    a.applyHook({ kind: "hook", at: 1, paneKey: "crew:t1", agent: "claude", project: "p", role: "crew", event: "SessionStart", source: "startup", sessionId: "s" });
    a.applyHook({ kind: "hook", at: 2, paneKey: "crew:t1", agent: "claude", project: "p", role: "crew", event: "PermissionRequest", sessionId: "s", detail: "Bash" });
    const file = (at: number, activity: "busy" | "idle" | "waiting") => a.applyFile({ kind: "file", at, agent: "claude", sessionId: "s", pid: 1, procStart: "x", activity });
    return { answered, file };
  };

  it("waiting to busy is an answer, once", () => {
    const t = tracked();
    t.file(3, "waiting"); t.file(4, "busy"); t.file(4, "busy");
    expect(t.answered.map((s) => s.paneKey)).toEqual(["crew:t1"]);
  });

  it("waiting to idle (No, Esc) is not", () => {
    const t = tracked();
    t.file(3, "idle"); t.file(4, "busy");
    expect(t.answered).toEqual([]);
  });

  it("a reading older than the prompt is not", () => {
    const t = tracked();
    t.file(1, "busy");
    expect(t.answered).toEqual([]);
  });
});

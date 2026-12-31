// packages/core/src/__tests__/state-machine.test.ts
import { describe, it, expect } from "vitest";
import { reduce } from "../state-machine.js";
import type { TaskRecord, DispatchAttempt } from "@squadrant/shared";

function rec(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "t1", project: "p", provider: "claude", mode: "headless",
    state: "submitted", task: "do x", createdAt: 1000,
    lastHeartbeat: 1000, lastEvent: "", heartbeatBudgetMs: 300000,
    attempts: [{ attemptId: "a0", startedAt: 1000, lastHeartbeatAt: 1000 }],
    ...overrides,
  };
}

describe("state-machine reduce", () => {
  it("submitted + task.started → working, records pid/sessionId", () => {
    const next = reduce(rec(), { type: "task.started", id: "t1", pid: 42, sessionId: "s1" }, 2000);
    expect(next.state).toBe("working");
    expect(next.pid).toBe(42);
    expect(next.sessionId).toBe("s1");
    expect(next.lastHeartbeat).toBe(2000);
    expect(next.lastEvent).toBe("task.started");
  });

  it("working + task.done → done with resultRef", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.done", id: "t1", resultRef: "/r" }, 3000);
    expect(next.state).toBe("done");
    expect(next.resultRef).toBe("/r");
  });

  it("working + task.failed → failed with error+exitCode", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.failed", id: "t1", error: "boom", exitCode: 1 }, 3000);
    expect(next.state).toBe("failed");
    expect(next.error).toBe("boom");
    expect(next.exitCode).toBe(1);
  });

  it("submitted + task.blocked → blocked", () => {
    const next = reduce(rec(), { type: "task.blocked", id: "t1", reason: "need input", question: "which path?" }, 3500);
    expect(next.state).toBe("blocked");
    expect(next.question).toBe("which path?");
  });

  it("working + task.blocked → blocked carrying the question (#174 auto-detect)", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.blocked", id: "t1", reason: "crew asked a question (auto-detected)", question: "which db?" }, 3600);
    expect(next.state).toBe("blocked");
    expect(next.question).toBe("which db?");
  });

  it("blocked + an EXPLICIT task.blocked with a different question takes the new question, state unchanged (#1100)", () => {
    const next = reduce(
      rec({ state: "blocked", question: "old?" }),
      { type: "task.blocked", id: "t1", reason: "crew signaled blocked", question: "new?" },
      4200,
    );
    expect(next.state).toBe("blocked");
    expect(next.question).toBe("new?");
  });

  it("blocked + task.blocked is idempotent — the FIRST question wins, no overwrite (#174)", () => {
    // The explicit `squadrant crew signal blocked` fires BEFORE the turn ends; the
    // auto-detect Stop hook may re-emit task.blocked afterward. The first question
    // must survive so the captain sees what the crew actually typed.
    const next = reduce(
      rec({ state: "blocked", question: "explicit question?" }),
      { type: "task.blocked", id: "t1", reason: "crew asked a question (auto-detected)", question: "auto-detected question?" },
      4200,
    );
    expect(next.state).toBe("blocked");
    expect(next.question).toBe("explicit question?");
    expect(next.lastHeartbeat).toBe(4200); // liveness still updates
  });

  it("blocked + task.turn.completed does NOT auto-unblock (opencode SSE bridge trailing idle)", () => {
    // An opencode crew runs `signal blocked` mid-turn; the turn then ends and the
    // SSE bridge emits task.turn.completed. That trailing turn-end must preserve
    // the blocked state + question — only the captain's answer clears it.
    const next = reduce(
      rec({ state: "blocked", question: "which color?" }),
      { type: "task.turn.completed", id: "t1", turnId: "ses_x" },
      4100,
    );
    expect(next.state).toBe("blocked");
    expect(next.question).toBe("which color?");
    expect(next.lastHeartbeat).toBe(4100); // liveness still updates
  });

  it("blocked + task.progress does NOT auto-unblock (explicit reply required)", () => {
    const next = reduce(rec({ state: "blocked", question: "q?" }), { type: "task.progress", id: "t1" }, 4000);
    expect(next.state).toBe("blocked");
    expect(next.lastHeartbeat).toBe(4000); // liveness still updates
    expect(next.lastEvent).toBe("task.progress"); // lastEvent stays consistent
  });

  // #599: review-gate checkpoint. Not terminal — crew commits, signals review,
  // captain either approves (task.done) or sends feedback (task.started).
  it("working + task.review → review, carries the crew's summary as reviewNote", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.review", id: "t1", message: "ready: added the flag" }, 5000);
    expect(next.state).toBe("review");
    expect(next.reviewNote).toBe("ready: added the flag");
    expect(next.lastHeartbeat).toBe(5000);
    expect(next.lastEvent).toBe("task.review");
  });

  it("working + task.review with no message → reviewNote is undefined", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.review", id: "t1" }, 5000);
    expect(next.state).toBe("review");
    expect(next.reviewNote).toBeUndefined();
  });

  it("review + task.started (captain feedback/reject path) → working", () => {
    const next = reduce(rec({ state: "review", reviewNote: "ready" }), { type: "task.started", id: "t1" }, 5100);
    expect(next.state).toBe("working");
  });

  // #605: the review gate must be ENFORCING, not advisory. A crew's own
  // completion-protocol task.done (no provenance) must not bypass review —
  // only `squadrant crew approve`'s task.done (source: 'approve') terminalizes.
  it("review + crew-originated task.done (no source) → stays review, vetoed (#605)", () => {
    const next = reduce(rec({ state: "review", reviewNote: "ready" }), { type: "task.done", id: "t1", resultRef: "/r" }, 5200);
    expect(next.state).toBe("review");
    expect(next.reviewNote).toBe("ready");
  });

  it("review + task.done with source: 'approve' (captain approve path) → done", () => {
    const next = reduce(rec({ state: "review", reviewNote: "ready" }), { type: "task.done", id: "t1", resultRef: "/r", source: "approve" }, 5200);
    expect(next.state).toBe("done");
    expect(next.resultRef).toBe("/r");
  });

  it("approve-sourced task.done records branch + PR and opens the human-review stage (#1015)", () => {
    const pr = { url: "https://github.com/x/y/pull/42", number: 42, branch: "crew/fix" };
    const next = reduce(rec({ state: "review" }), { type: "task.done", id: "t1", resultRef: "", source: "approve", pr }, 5200);
    expect(next).toMatchObject({ state: "done", branch: "crew/fix", prUrl: pr.url, prNumber: 42, reviewStage: "pr-open" });
  });

  it("a plain task.done never sets a review stage (#1015)", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.done", id: "t1", resultRef: "/r" }, 5200);
    expect(next.reviewStage).toBeUndefined();
    expect(next.prUrl).toBeUndefined();
  });

  it("review + task.turn.started (crew resumes after feedback) → working (#605)", () => {
    const next = reduce(rec({ state: "review", reviewNote: "ready" }), { type: "task.turn.started", id: "t1", turnId: "ses_x" }, 5300);
    expect(next.state).toBe("working");
  });

  // #608: review must be as sticky as blocked against every non-terminal
  // turn-boundary/heartbeat event, not just task.done (#605 only closed
  // that one path). A crew's normal turn-end (task.turn.completed) always
  // fires after signalling review — if that knocked the record out of
  // review, `crew approve` becomes unreachable (state already moved on).
  it("review + task.turn.completed does NOT auto-exit review (#608)", () => {
    const next = reduce(
      rec({ state: "review", reviewNote: "ready" }),
      { type: "task.turn.completed", id: "t1", turnId: "ses_x" },
      5400,
    );
    expect(next.state).toBe("review");
    expect(next.reviewNote).toBe("ready");
    expect(next.lastHeartbeat).toBe(5400); // liveness still updates
  });

  it("review + heartbeat does NOT auto-exit review (#608)", () => {
    const next = reduce(rec({ state: "review", reviewNote: "ready" }), { type: "heartbeat", id: "t1" }, 5500);
    expect(next.state).toBe("review");
    expect(next.reviewNote).toBe("ready");
    expect(next.lastHeartbeat).toBe(5500);
  });

  it("review + task.progress does NOT auto-exit review (#608)", () => {
    const next = reduce(rec({ state: "review", reviewNote: "ready" }), { type: "task.progress", id: "t1" }, 5600);
    expect(next.state).toBe("review");
    expect(next.reviewNote).toBe("ready");
    expect(next.lastHeartbeat).toBe(5600);
  });

  it("review clears pendingTool (mirrors task.blocked's turn-boundary reset)", () => {
    const next = reduce(rec({ state: "working", pendingTool: { name: "Bash", since: 100 } }), { type: "task.review", id: "t1" }, 5000);
    expect(next.pendingTool).toBeUndefined();
  });

  it("stalled + task.done → done", () => {
    const next = reduce(rec({ state: "stalled" }), { type: "task.done", id: "t1", resultRef: "/r" }, 4500);
    expect(next.state).toBe("done");
    expect(next.resultRef).toBe("/r");
  });

  it("blocked + task.started (resume after reply) → working, clears question", () => {
    const next = reduce(rec({ state: "blocked", question: "q?" }), { type: "task.started", id: "t1" }, 5000);
    expect(next.state).toBe("working");
    expect(next.question).toBeUndefined();
  });

  it("terminal state absorbs late events idempotently", () => {
    const done = rec({ state: "done", resultRef: "/r" });
    const next = reduce(done, { type: "task.failed", id: "t1", error: "late" }, 6000);
    expect(next).toBe(done); // same reference — no-op
  });

  describe("idle_prompt turn-end (#1226)", () => {
    const idle = { type: "task.turn.completed", id: "t1", turnId: "idle-prompt", idlePrompt: true } as const;
    const perm = { type: "task.blocked", id: "t1", reason: "perm", question: "needs permission", permission: true } as const;

    it("clears a stale pendingTool that vetoes a plain turn-end (denied/cancelled tool)", () => {
      const w = rec({ state: "working", pendingTool: { name: "Bash", since: 1 } });
      const plain = reduce(w, { type: "task.turn.completed", id: "t1", turnId: "x" }, 2000);
      expect(plain.state).toBe("working"); // #492 veto still holds for a Stop
      const next = reduce(w, idle, 2000);
      expect(next.state).toBe("awaiting-input");
      expect(next.pendingTool).toBeUndefined();
    });

    it("clears a permission-raised block, and only that", () => {
      const b = reduce(rec({ state: "working" }), perm, 1000);
      expect(b.state).toBe("blocked");
      const next = reduce(b, idle, 2000);
      expect(next.state).toBe("awaiting-input");
      expect(next.question).toBeUndefined();
      expect(next.blockedOnPermission).toBeUndefined();
    });

    it("keeps a question-block and review sticky", () => {
      const q = reduce(rec({ state: "working" }), { type: "task.blocked", id: "t1", reason: "q", question: "which?" }, 1000);
      expect(reduce(q, idle, 2000).state).toBe("blocked");
      expect(reduce(rec({ state: "review" }), idle, 2000).state).toBe("review");
      const input = reduce(reduce(rec({ state: "working" }), perm, 1000), { type: "task.input.requested", id: "t1", requestId: 1, question: "pick" }, 1500);
      expect(reduce(input, idle, 2000).state).toBe("blocked");
    });

    it("never moves an idle task to working, and keeps the pendingMonitor veto", () => {
      expect(reduce(rec({ state: "awaiting-input" }), idle, 2000).state).toBe("awaiting-input");
      const m = reduce(rec({ state: "working", pendingMonitor: { since: 1 } }), idle, 2000);
      expect(m.state).toBe("working");
    });
  });

  it("task.reopened drops a stale pendingTool/pendingMonitor (#1226)", () => {
    const d = rec({ state: "done", pendingTool: { name: "Bash", since: 1 }, pendingMonitor: { since: 1 } });
    const next = reduce(d, { type: "task.reopened", id: "t1" }, 7000);
    expect(next.pendingTool).toBeUndefined();
    expect(next.pendingMonitor).toBeUndefined();
  });

  it("task.reopened revives done → working, clears question and error", () => {
    const d = rec({ state: "done", resultRef: "/r", question: "old question", error: undefined });
    const next = reduce(d, { type: "task.reopened", id: "t1" }, 7000);
    expect(next.state).toBe("working");
    expect(next.question).toBeUndefined();
    expect(next.error).toBeUndefined();
    expect(next.lastHeartbeat).toBe(7000);
    expect(next.lastEvent).toBe("task.reopened");
    // resultRef is preserved even after reopen (informational)
    expect(next.resultRef).toBe("/r");
  });

  it("task.reopened revives failed → working, clears error", () => {
    const f = rec({ state: "failed", error: "boom", exitCode: 1 });
    const next = reduce(f, { type: "task.reopened", id: "t1" }, 8000);
    expect(next.state).toBe("working");
    expect(next.error).toBeUndefined();
    expect(next.exitCode).toBe(1); // preserved, informational
    expect(next.lastEvent).toBe("task.reopened");
  });

  it("task.reopened on working stays working (already active)", () => {
    const w = rec({ state: "working" });
    const next = reduce(w, { type: "task.reopened", id: "t1" }, 9000);
    expect(next.state).toBe("working");
    expect(next.lastHeartbeat).toBe(9000);
    expect(next.lastEvent).toBe("task.reopened");
  });

  it("task.reopened on stalled transitions to working", () => {
    const s = rec({ state: "stalled" });
    const next = reduce(s, { type: "task.reopened", id: "t1" }, 10000);
    expect(next.state).toBe("working");
    expect(next.lastEvent).toBe("task.reopened");
  });

  it("task.reopened on blocked transitions to working, clears question", () => {
    const b = rec({ state: "blocked", question: "which path?" });
    const next = reduce(b, { type: "task.reopened", id: "t1" }, 11000);
    expect(next.state).toBe("working");
    expect(next.question).toBeUndefined();
    expect(next.lastEvent).toBe("task.reopened");
  });

  it("terminal state STILL absorbs non-reopened events after task.reopened handling", () => {
    // Regression: opening one event does not disable the absorbing guard.
    const done = rec({ state: "done", resultRef: "/r" });
    const next = reduce(done, { type: "heartbeat", id: "t1" }, 12000);
    expect(next).toBe(done); // same reference — no-op
  });

  it("task.progress on working stays working (liveness tick, never terminal)", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "PostToolUse" }, 7000);
    expect(next.state).toBe("working");
    expect(next.lastHeartbeat).toBe(7000);
  });

  it("task.turn.completed transitions working → awaiting-input (#131 false-stall fix)", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.turn.completed", id: "t1", turnId: "hook-stop" }, 8000);
    expect(next.state).toBe("awaiting-input");
    expect(next.lastHeartbeat).toBe(8000);
  });

  // #763: a crew's turn died on an API error (StopFailure hook). Structurally
  // identical to task.turn.completed — same turn-boundary transition, same
  // #492 pendingTool veto, same #608 sticky-attention guard — so the watchdog
  // never independently re-reports the same turn as a stall.
  it("task.turn.failed transitions working → awaiting-input, same as task.turn.completed (#763)", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.turn.failed", id: "t1", turnId: "p1", error: "529 Overloaded" }, 8000);
    expect(next.state).toBe("awaiting-input");
    expect(next.lastHeartbeat).toBe(8000);
    expect(next.lastEvent).toBe("task.turn.failed");
  });

  it("task.turn.failed respects the #492 pendingTool veto", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    const stillOpen = reduce(open, { type: "task.turn.failed", id: "t1", turnId: "p1", error: "529" }, 8000);
    expect(stillOpen.state).toBe("working");
    expect(stillOpen.pendingTool).toEqual({ name: "Bash", since: 7000 });
  });

  it("task.turn.failed does NOT auto-unblock a blocked task (#608 sticky-attention guard)", () => {
    const blocked = reduce(rec({ state: "blocked", question: "q?" }), { type: "task.turn.failed", id: "t1", turnId: "p1", error: "529" }, 5000);
    expect(blocked.state).toBe("blocked");
    expect(blocked.question).toBe("q?");
  });

  it("task.progress on awaiting-input transitions back to working (#131 fix: next turn resumes)", () => {
    const taskTurnEnd = reduce(rec({ state: "working" }), { type: "task.turn.completed", id: "t1", turnId: "hook-stop" }, 8000);
    expect(taskTurnEnd.state).toBe("awaiting-input");
    const postToolUse = reduce(taskTurnEnd, { type: "task.progress", id: "t1", note: "posttooluse" }, 9000);
    expect(postToolUse.state).toBe("working");
    expect(postToolUse.lastHeartbeat).toBe(9000);
    expect(postToolUse.lastEvent).toBe("task.progress");
  });

  // ── #354: pendingTool lifecycle (hung-tool vs thinking discriminator) ────────
  it("task.progress PreToolUse opens a pendingTool window with the tool name", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    expect(next.pendingTool).toEqual({ name: "Bash", since: 7000 });
  });

  it("task.progress PreToolUse with no tool name falls back to a generic label", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse" }, 7000);
    expect(next.pendingTool).toEqual({ name: "tool", since: 7000 });
  });

  it("task.progress PostToolUse closes the pendingTool window", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    const closed = reduce(open, { type: "task.progress", id: "t1", note: "posttooluse" }, 8000);
    expect(closed.pendingTool).toBeUndefined();
  });

  // #542: the cmux events-bridge closer spelling — a real tool completion
  // observed on the daemon's `cmux events` stream, distinct from the claude
  // native-hook bridge's lower-cased "posttooluse".
  it("task.progress agent.hook.PostToolUse (cmux events-bridge spelling) closes the pendingTool window (#542)", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    const closed = reduce(open, { type: "task.progress", id: "t1", note: "agent.hook.PostToolUse" }, 8000);
    expect(closed.pendingTool).toBeUndefined();
  });

  it("task.progress UserPromptSubmit (new turn) closes the pendingTool window", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    const closed = reduce(open, { type: "task.progress", id: "t1", note: "agent.hook.UserPromptSubmit" }, 8000);
    expect(closed.pendingTool).toBeUndefined();
  });

  it("a non-bounding liveness note (notification) leaves pendingTool untouched", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    const still = reduce(open, { type: "task.progress", id: "t1", note: "notification" }, 8000);
    expect(still.pendingTool).toEqual({ name: "Bash", since: 7000 });
  });

  it("a genuine turn boundary (no tool in flight) clears pendingTool on turn.completed / task.started", () => {
    const started = reduce(reduce(rec({ state: "working" }), { type: "task.blocked", id: "t1", reason: "r", question: "q?" }, 8000),
      { type: "task.started", id: "t1" }, 9000);
    expect(started.pendingTool).toBeUndefined();
  });

  // ── #492: CREW IDLE flood — turn.completed contradicted by an in-flight tool ──
  // Multiple parallel lifecycle sources (cmux-store file-watch, native claude
  // hooks, cmux's forwarded event stream) independently report turn-end for the
  // same crew. A stale/heuristic report can assert task.turn.completed while a
  // real tool call is still open (pendingTool set from its own PreToolUse) — that
  // is self-contradictory (the daemon's own evidence says a tool never returned),
  // so it must not be trusted as a genuine turn boundary.
  it("task.turn.completed while a tool is genuinely in flight is NOT trusted as a turn boundary (#492)", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    const stillOpen = reduce(open, { type: "task.turn.completed", id: "t1", turnId: "x" }, 8000);
    expect(stillOpen.state).toBe("working"); // never flips to awaiting-input
    expect(stillOpen.pendingTool).toEqual({ name: "Bash", since: 7000 }); // tool window untouched
    expect(stillOpen.lastHeartbeat).toBe(8000); // still counts as liveness
  });

  it("repeated contradicted task.turn.completed reports never re-enter awaiting-input (flood guard)", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    // Simulate several racing lifecycle sources each independently re-asserting
    // turn-end on every watchdog tick while the same tool call is still open.
    let cur = open;
    for (const t of [8000, 9000, 10000, 11000]) {
      cur = reduce(cur, { type: "task.turn.completed", id: "t1", turnId: "x" }, t);
      expect(cur.state).toBe("working");
    }
  });

  it("once the tool genuinely returns (PostToolUse), a subsequent task.turn.completed IS a real boundary", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Bash" }, 7000);
    const closed = reduce(open, { type: "task.progress", id: "t1", note: "posttooluse" }, 7500);
    expect(closed.pendingTool).toBeUndefined();
    const ended = reduce(closed, { type: "task.turn.completed", id: "t1", turnId: "x" }, 8000);
    expect(ended.state).toBe("awaiting-input");
    expect(ended.pendingTool).toBeUndefined();
  });

  // ── #594a: CREW IDLE flood — turn.completed while a registered background ──
  // Monitor is still armed. Calling the `Monitor` tool arms a background watch
  // and returns almost immediately (its own PreToolUse/PostToolUse close fast),
  // but the watch itself keeps running and delivers async notifications later —
  // during that gap the crew's own turn genuinely ends (Stop hook fires) with NO
  // tool in flight. Squadrant must not read that as "awaiting the captain": the
  // crew will self-resume on its own Monitor notification. Live evidence: a real
  // brove-mobile crew (task 2506214d) fired CREW IDLE 3x for the SAME turnId
  // while polling in a Stop→(auto-resume)→Stop loop, 23s and 76s apart.
  it("task.progress PreToolUse for Monitor opens a pendingMonitor window", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Monitor" }, 7000);
    expect(next.pendingMonitor).toEqual({ since: 7000 });
  });

  it("Monitor's own PostToolUse does NOT close the pendingMonitor window (unlike pendingTool)", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Monitor" }, 7000);
    const afterPost = reduce(open, { type: "task.progress", id: "t1", note: "posttooluse" }, 7100);
    expect(afterPost.pendingMonitor).toEqual({ since: 7000 }); // still armed
    expect(afterPost.pendingTool).toBeUndefined(); // ordinary tool tracking closes as usual
  });

  it("task.turn.completed while a Monitor is armed is NOT trusted as a turn boundary (#594a)", () => {
    const open = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Monitor" }, 7000);
    const closed = reduce(open, { type: "task.progress", id: "t1", note: "posttooluse" }, 7100); // Monitor's own quick PostToolUse
    const stillOpen = reduce(closed, { type: "task.turn.completed", id: "t1", turnId: "x" }, 8000);
    expect(stillOpen.state).toBe("working"); // never flips to awaiting-input
    expect(stillOpen.pendingMonitor).toEqual({ since: 7000 }); // watch window untouched
    expect(stillOpen.lastHeartbeat).toBe(8000); // still counts as liveness
  });

  it("repeated contradicted task.turn.completed reports while Monitor is armed never re-enter awaiting-input (flood guard)", () => {
    const armed = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Monitor" }, 7000);
    let cur = reduce(armed, { type: "task.progress", id: "t1", note: "posttooluse" }, 7100);
    for (const t of [8000, 8023000 - 8000000, 9000, 10000]) {
      cur = reduce(cur, { type: "task.turn.completed", id: "t1", turnId: "x" }, t);
      expect(cur.state).toBe("working");
    }
  });

  it("a genuine turn boundary clears pendingMonitor on task.started", () => {
    const armed = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Monitor" }, 7000);
    const started = reduce(armed, { type: "task.started", id: "t1" }, 9000);
    expect(started.pendingMonitor).toBeUndefined();
  });

  it("task.blocked and task.review clear pendingMonitor (mirrors pendingTool's turn-boundary reset)", () => {
    const armed = reduce(rec({ state: "working" }), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "Monitor" }, 7000);
    const blocked = reduce(armed, { type: "task.blocked", id: "t1", reason: "r", question: "q?" }, 8000);
    expect(blocked.pendingMonitor).toBeUndefined();
    const reviewed = reduce(armed, { type: "task.review", id: "t1", message: "done" }, 8000);
    expect(reviewed.pendingMonitor).toBeUndefined();
  });

  it("once no Monitor is armed, a real task.turn.completed IS a real boundary", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.turn.completed", id: "t1", turnId: "x" }, 8000);
    expect(next.state).toBe("awaiting-input");
    expect(next.pendingMonitor).toBeUndefined();
  });

  it("stalled + task.progress (matching PostToolUse) recovers to working AND clears pendingTool (#354 auto-clear)", () => {
    const stalledHung = rec({ state: "stalled", pendingTool: { name: "Bash", since: 1000 } });
    const recovered = reduce(stalledHung, { type: "task.progress", id: "t1", note: "posttooluse" }, 9000);
    expect(recovered.state).toBe("working");
    expect(recovered.pendingTool).toBeUndefined();
    expect(recovered.lastHeartbeat).toBe(9000);
  });

  it("task.quiet is a no-op (notify-only; crew stays in its current state)", () => {
    const working = rec({ state: "working" });
    const next = reduce(working, { type: "task.quiet", id: "t1", quietMs: 400000 }, 9000);
    expect(next).toBe(working); // same reference — pure no-op
  });

  it("#704: task.warn is a no-op (notify-only; a pane-scraped error string never terminalizes)", () => {
    const working = rec({ state: "working" });
    const next = reduce(working, { type: "task.warn", id: "t1", message: "CREW WARN t1: ..." }, 9000);
    expect(next).toBe(working); // same reference — pure no-op, crew stays working
  });

  it("awaiting-input + task.done still transitions to done (terminal not blocked)", () => {
    const next = reduce(rec({ state: "awaiting-input" }), { type: "task.done", id: "t1", resultRef: "/r" }, 10000);
    expect(next.state).toBe("done");
  });

  it("awaiting-input + task.failed still transitions to failed", () => {
    const next = reduce(rec({ state: "awaiting-input" }), { type: "task.failed", id: "t1", error: "boom" }, 11000);
    expect(next.state).toBe("failed");
  });

  // ── Issue #184: crew close terminalization ──────────────────────────────────
  it("task.cancelled on working task → state 'cancelled', terminal and silent (#184)", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.cancelled", id: "t1", reason: "closed by captain" }, 5000);
    expect(next.state).toBe("cancelled");
    expect(next.lastHeartbeat).toBe(5000);
    expect(next.lastEvent).toBe("task.cancelled");
  });

  it("task.cancelled on blocked task → cancelled (#184)", () => {
    const next = reduce(rec({ state: "blocked", question: "q?" }), { type: "task.cancelled", id: "t1" }, 5001);
    expect(next.state).toBe("cancelled");
  });

  it("task.cancelled on awaiting-input task → cancelled (#184)", () => {
    const next = reduce(rec({ state: "awaiting-input" }), { type: "task.cancelled", id: "t1" }, 5002);
    expect(next.state).toBe("cancelled");
  });

  it("cancelled task absorbs task.progress — same reference, no transition (#184)", () => {
    const cancelled = rec({ state: "cancelled" });
    const next = reduce(cancelled, { type: "task.progress", id: "t1" }, 6000);
    expect(next).toBe(cancelled);
  });

  it("cancelled task absorbs task.blocked — stays cancelled, no re-notification (#184)", () => {
    const cancelled = rec({ state: "cancelled" });
    const next = reduce(cancelled, { type: "task.blocked", id: "t1", reason: "r", question: "q?" }, 6001);
    expect(next).toBe(cancelled);
  });

  it("done task absorbs task.cancelled — already terminal, no state change (#184)", () => {
    const done = rec({ state: "done", resultRef: "/r" });
    const next = reduce(done, { type: "task.cancelled", id: "t1", reason: "closed" }, 7000);
    expect(next).toBe(done);
  });

  // ── Issue #139: a dead claude session terminalizes, never resumes 'working' ──
  // SessionEnd maps to task.session.ended (NOT task.progress). The crew process
  // is gone, so the record must reach a terminal state instead of being revived
  // to 'working' (where nothing heartbeats and the watchdog later false-stalls).
  it("task.session.ended on awaiting-input → cancelled (NOT working) (#139)", () => {
    const next = reduce(rec({ state: "awaiting-input" }), { type: "task.session.ended", id: "t1" }, 8000);
    expect(next.state).toBe("cancelled");
    expect(next.lastHeartbeat).toBe(8000);
    expect(next.lastEvent).toBe("task.session.ended");
  });

  it("task.session.ended on working → cancelled (#139)", () => {
    const next = reduce(rec({ state: "working" }), { type: "task.session.ended", id: "t1" }, 8001);
    expect(next.state).toBe("cancelled");
  });

  it("task.session.ended on blocked → cancelled (dead session can't be answered) (#139)", () => {
    const next = reduce(rec({ state: "blocked", question: "q?" }), { type: "task.session.ended", id: "t1" }, 8002);
    expect(next.state).toBe("cancelled");
  });

  it("done task absorbs task.session.ended — already terminal, no state change (#139)", () => {
    const done = rec({ state: "done", resultRef: "/r" });
    const next = reduce(done, { type: "task.session.ended", id: "t1" }, 8003);
    expect(next).toBe(done);
  });

  // ── Issue #87: exhaustive reduce — never return undefined ──────────────────
  it("unknown/future event type is a no-op — returns the original record, never undefined (#87)", () => {
    const r = rec({ state: "working" });
    const next = reduce(r, { type: "future.unknown.event.type" } as any, 5000);
    expect(next).toBe(r);          // same reference — unchanged record
    expect(next).not.toBeUndefined(); // the accidental store.put(undefined) path must be closed
  });
});

describe("DispatchAttempt schema", () => {
  it("a fresh TaskRecord has a single attempt with attemptId, startedAt, lastHeartbeatAt", () => {
    const rec: TaskRecord = {
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
    };
    expect(rec.attempts.length).toBe(1);
    expect(rec.attempts[0]?.attemptId).toBe("a1");
  });
});

describe("reducer · resumeRef-on-every-transition", () => {
  function base(): TaskRecord {
    return {
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 60000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
    };
  }
  it("task.session stamps resumeRef on the current attempt", () => {
    const r = reduce(base(), { type: "task.session", id: "t1", resumeRef: "TH-1" }, 100);
    expect(r.attempts.at(-1)?.resumeRef).toBe("TH-1");
    expect(r.attempts.length).toBe(1);
  });
  it("task.started updates pid on current attempt without losing resumeRef", () => {
    let r = reduce(base(), { type: "task.session", id: "t1", resumeRef: "TH-1" }, 100);
    r = reduce(r, { type: "task.started", id: "t1", pid: 1234 }, 200);
    expect(r.attempts.at(-1)?.resumeRef).toBe("TH-1");
    expect(r.attempts.at(-1)?.pid).toBe(1234);
    expect(r.state).toBe("working");
  });
});

describe("operator takeover (#649)", () => {
  const base = (over: Partial<TaskRecord> = {}): TaskRecord => ({
    id: "t1", project: "p", provider: "claude", mode: "interactive",
    state: "working", task: "x", createdAt: 0, lastHeartbeat: 0,
    lastEvent: "task.started", heartbeatBudgetMs: 1000, attempts: [],
    ...over,
  });

  it("records a takeover on a working task without changing state", () => {
    const next = reduce(base(), { type: "crew.takeover.started", id: "t1", note: "local stack" }, 5000);
    expect(next.state).toBe("working");
    expect(next.operatorHold).toEqual({ since: 5000, note: "local stack" });
  });

  // THE load-bearing case: prism-app's crew was `done` when the operator adopted it.
  it("records a takeover on a DONE (terminal) task", () => {
    const next = reduce(base({ state: "done" }), { type: "crew.takeover.started", id: "t1" }, 5000);
    expect(next.state).toBe("done");
    expect(next.operatorHold?.since).toBe(5000);
  });

  it("handback clears the hold and leaves state untouched", () => {
    const held = reduce(base({ state: "done" }), { type: "crew.takeover.started", id: "t1" }, 5000);
    const next = reduce(held, { type: "crew.takeover.ended", id: "t1" }, 9000);
    expect(next.state).toBe("done");
    expect(next.operatorHold).toBeUndefined();
  });

  it("a second takeover is idempotent — `since` does not drift", () => {
    const a = reduce(base(), { type: "crew.takeover.started", id: "t1" }, 5000);
    const b = reduce(a, { type: "crew.takeover.started", id: "t1" }, 8000);
    expect(b.operatorHold?.since).toBe(5000);
  });

  it("handback with no hold is a no-op, not a throw", () => {
    expect(() => reduce(base(), { type: "crew.takeover.ended", id: "t1" }, 5000)).not.toThrow();
  });
});

// #1157: a tool call that FAILS fires PostToolUseFailure, never PostToolUse. If that
// does not close the window PreToolUse opened, the #492 veto swallows the crew's
// turn-end and the watchdog later reports a false stall.
describe("pendingTool closes on a failed tool call (#1157)", () => {
  const working = () => rec({ mode: "interactive", state: "working" });
  for (const note of ["posttoolusefailure", "agent.hook.PostToolUseFailure"]) {
    it(`${note} closes the tool window; the following turn-end is not vetoed`, () => {
      const opened = reduce(working(), { type: "task.progress", id: "t1", note: "agent.hook.PreToolUse", tool: "SendMessage" }, 2000);
      expect(opened.pendingTool).toEqual({ name: "SendMessage", since: 2000 });
      const failed = reduce(opened, { type: "task.progress", id: "t1", note }, 3000);
      expect(failed.pendingTool).toBeUndefined();
      const ended = reduce(failed, { type: "task.turn.completed", id: "t1", turnId: "x" }, 4000);
      expect(ended.state).toBe("awaiting-input");
    });
  }
});

// t114: Claude Code runs side agents of its own after a turn; their SubagentStop arrives after the Stop.
describe("SubagentStop after the turn's end (t114)", () => {
  const late = { type: "task.progress", id: "t1", note: "subagentstop" } as const;

  it("leaves an awaiting-input crew as it is", () => {
    const ended = reduce(rec({ mode: "interactive", state: "working" }), { type: "task.turn.completed", id: "t1", turnId: "x" }, 2000);
    expect(reduce(ended, late, 3000)).toBe(ended);
  });

  it("is still a sign of life during a turn", () => {
    expect(reduce(rec({ mode: "interactive", state: "working" }), late, 3000).lastHeartbeat).toBe(3000);
    expect(reduce(rec({ mode: "interactive", state: "stalled" }), late, 3000).state).toBe("working");
  });
});

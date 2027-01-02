// src/control/state-machine.ts
import type { ControlEvent, TaskRecord, DispatchAttempt } from "@squadrant/shared";
import { TERMINAL_STATES } from "@squadrant/shared";

/**
 * Pure helper: merges `patch` into the last attempt and updates lastHeartbeatAt.
 * Returns a new TaskRecord; never mutates the input.
 */
function stampAttempt(
  rec: TaskRecord,
  patch: Partial<DispatchAttempt>,
  now: number,
): TaskRecord {
  const attempts = rec.attempts.slice();
  const last = attempts.at(-1) ?? { attemptId: "a0", startedAt: now, lastHeartbeatAt: now };
  attempts[attempts.length === 0 ? 0 : attempts.length - 1] = { ...last, ...patch, lastHeartbeatAt: now };
  if (attempts.length === 0) attempts.push(last);
  return { ...rec, attempts };
}

/**
 * #608: 'blocked' and 'review' are both attention states that pause a crew
 * pending a human decision — neither may be knocked out by a liveness or
 * turn-boundary event, only by their own explicit exits (reply/feedback or
 * approve). Every stickiness guard below must treat them identically, or a
 * future attention state repeats this bug a fourth time (#492 → #605 → #608
 * → #629, which reused this exact predicate to also exempt the sweep's
 * wall-clock task-timeout ceiling — see reduce.ts).
 */
export function isStickyAttention(state: TaskRecord["state"]): boolean {
  return state === "blocked" || state === "review";
}

/**
 * #354: compute the next pendingTool marker for a task.progress liveness signal.
 * A PreToolUse (carried from the cmux events-bridge, with the tool name) opens a
 * tool-in-flight window; a PostToolUse or a new UserPromptSubmit closes it. Other
 * liveness notes (subagentstop / notification) leave the marker untouched — they
 * do not bound a tool call. The note strings match two feeds, each with its own
 * PostToolUse spelling: the events-bridge emits the raw cmux hook name for both
 * the opener ("agent.hook.PreToolUse") and, per #542, its closer
 * ("agent.hook.PostToolUse"); the claude native-hook bridge emits the
 * lower-cased event ("posttooluse"). #1157: a tool call that errors fires
 * PostToolUseFailure (never PostToolUse), which closes the window likewise.
 */
function nextPendingTool(
  current: TaskRecord["pendingTool"],
  ev: Extract<ControlEvent, { type: "task.progress" }>,
  now: number,
): TaskRecord["pendingTool"] {
  if (ev.note === "agent.hook.PreToolUse") return { name: ev.tool ?? "tool", since: now };
  if (
    ev.note === "posttooluse" ||
    ev.note === QUESTION_ANSWERED_NOTE ||
    ev.note === "agent.hook.PostToolUse" ||
    // #1157: a FAILED tool call fires PostToolUseFailure instead — same close.
    ev.note === "posttoolusefailure" ||
    ev.note === "agent.hook.PostToolUseFailure" ||
    ev.note === "agent.hook.UserPromptSubmit"
  ) {
    return undefined;
  }
  return current;
}

/**
 * #594a: compute the next pendingMonitor marker. A PreToolUse naming the
 * `Monitor` tool arms a background watch. Unlike pendingTool, this is
 * deliberately NOT closed by that same call's own PostToolUse: Monitor's tool
 * call returns almost immediately after arming (it doesn't block), but the
 * watch — and its async notifications — keeps running well past that. Only a
 * genuine new turn boundary (handled by the reduce() cases that clear it
 * explicitly, mirroring pendingTool) or the watchdog's own stall budget ends
 * the exemption, so a crew whose turn ends while a Monitor is still armed is
 * not misread as "awaiting the captain".
 */
function nextPendingMonitor(
  current: TaskRecord["pendingMonitor"],
  ev: Extract<ControlEvent, { type: "task.progress" }>,
  now: number,
): TaskRecord["pendingMonitor"] {
  if (ev.note === "agent.hook.PreToolUse" && ev.tool === "Monitor") return { since: now };
  return current;
}

/**
 * #961: a terminal record carries no open tool window. The signal tool that ends a
 * task (e.g. crew_signal_done) terminalizes it before its own PostToolUse, which a
 * terminal record then absorbs — so the transition itself must drop the markers.
 */
export const CLEAR_TOOL_MARKERS = { pendingTool: undefined, pendingMonitor: undefined } as const;

/**
 * Pure transition. `now` is injected (epoch ms) so callers control time.
 * Returns a new record; never mutates the input.
 */
/** The `reason` of a task.blocked raised by an explicit `squadrant crew signal blocked`. */
export const EXPLICIT_BLOCK_REASON = "crew signaled blocked";
/** The Notification hook reports a prompt the PermissionRequest hook already reported, ~6s later, in other words. */
export const PERMISSION_ECHO_REASON = "crew awaiting permission (notification hook)";
/** #1312: the note of the task.progress that says the session's open prompt was answered. */
export const PERMISSION_ANSWERED_NOTE = "permission-answered";
/** #1286: the note of the task.progress of a finished AskUserQuestion call: its prompt was answered. Mirrored in the claude hook mapping. */
export const QUESTION_ANSWERED_NOTE = "question-answered";

export function reduce(rec: TaskRecord, ev: ControlEvent, now: number): TaskRecord {
  // task.reopened is the ONE event allowed to escape a terminal state.
  // From ANY state (done/failed/stalled/awaiting-input/working) → working, or
  // awaiting-input when a resumed crew has no new turn yet (#1064).
  // Clears question and error so the revived task looks fresh.
  if (ev.type === "task.reopened") {
    // #1226: a reopen is a new turn — drop a tool window the terminal turn left stale.
    return { ...rec, state: ev.awaitingInput ? "awaiting-input" : "working", question: undefined, error: undefined, pendingTool: undefined, pendingMonitor: undefined, lastHeartbeat: now, lastEvent: ev.type, workingStretchStartedAt: now };
  }

  if (ev.type === "crew.takeover.started") {
    // Idempotent: keep the original `since` so a repeat does not reset the
    // clock the HELD-LONG nudge measures from.
    if (rec.operatorHold) return { ...rec, lastHeartbeat: now, lastEvent: ev.type };
    return {
      ...rec,
      operatorHold: { since: now, ...(ev.note !== undefined ? { note: ev.note } : {}) },
      lastHeartbeat: now,
      lastEvent: ev.type,
    };
  }

  if (ev.type === "crew.takeover.ended") {
    // Over-releasing must never be punished — a no-op, not an error.
    const { operatorHold: _dropped, ...rest } = rec;
    return { ...rest, lastHeartbeat: now, lastEvent: ev.type };
  }

  // Terminal states are absorbing: ignore any late/duplicate event idempotently.
  if (TERMINAL_STATES.has(rec.state)) return rec;

  const base = { ...rec, lastHeartbeat: now, lastEvent: ev.type };

  switch (ev.type) {
    case "task.started":
      return {
        ...stampAttempt(base, { pid: ev.pid }, now),
        state: "working",
        pid: ev.pid ?? rec.pid,
        sessionId: ev.sessionId ?? rec.sessionId,
        question: undefined, // resuming after a blocked→reply clears the question
        pendingTool: undefined, // #354: a new turn closes any prior tool window
        pendingMonitor: undefined, // #594a: same reset — a new turn moots any prior watch
        workingStretchStartedAt: now,
      };
    case "task.progress": {
      // task.progress is a real-activity signal (stdout chunk for headless,
      // PreToolUse/PostToolUse/SubagentStop hook for interactive). Stamp the
      // attempt so lastHeartbeatAt stays current and the watchdog stall-check
      // (#89) can key off it without false-stalling long-running headless tasks.
      // #354: also track the in-flight tool (PreToolUse opens, PostToolUse closes)
      // so a hung tool call is distinguishable from a quiet thinking turn.
      // #594a: also track a registered background Monitor watch (PreToolUse
      // opens, but — unlike pendingTool — its own PostToolUse does NOT close it).
      // From blocked: liveness only — do not auto-unblock (explicit reply required).
      // From awaiting-input OR stalled: resume to working — the next real activity
      // (e.g. the matching PostToolUse) auto-clears a hung-tool warn instantly.
      // #1312: no hook fires for a Yes; the session's own status does. A crew's own question has no
      // blockedOnPermission and stays.
      if (ev.note === PERMISSION_ANSWERED_NOTE) {
        if (rec.state !== "blocked" || !rec.blockedOnPermission) return rec;
        return { ...stampAttempt(base, {}, now), state: "working", question: undefined, blockedOnPermission: undefined };
      }
      // #1286: the prompt's own tool call finishing is its answer. A block from `crew signal blocked` is not marked.
      if (ev.note === QUESTION_ANSWERED_NOTE && rec.state === "blocked" && rec.blockedOnPrompt) {
        return { ...stampAttempt(base, {}, now), state: "working", question: undefined, blockedOnPrompt: undefined, blockedOnPermission: undefined };
      }
      // t114: Claude Code runs side agents of its own after a turn, and their SubagentStop arrives after the
      // Stop. It is no sign of a new turn; a real one is told by its tool calls and its own Stop.
      if (ev.note === "subagentstop" && rec.state === "awaiting-input") return rec;
      const pendingTool = nextPendingTool(rec.pendingTool, ev, now);
      const pendingMonitor = nextPendingMonitor(rec.pendingMonitor, ev, now);
      if (isStickyAttention(rec.state)) return { ...rec, lastHeartbeat: now, lastEvent: ev.type, pendingTool, pendingMonitor };
      const b = { ...base, pendingTool, pendingMonitor };
      if (rec.state === "awaiting-input" || rec.state === "stalled") return { ...stampAttempt(b, {}, now), state: "working" };
      return stampAttempt(b, {}, now);
    }
    case "heartbeat":
      // Raw liveness ping — intentionally does NOT stamp the attempt so a late
      // heartbeat from a dead dispatch cannot mask stalls on the new one (#89).
      // From awaiting-input: resume to working (mirrors task.progress).
      if (isStickyAttention(rec.state)) return { ...rec, lastHeartbeat: now, lastEvent: ev.type };
      if (rec.state === "awaiting-input") return { ...base, state: "working" };
      return base;
    case "task.blocked":
      // ev.reason is protocol/logging-only and intentionally not persisted;
      // only `question` is stored on the record.
      // Idempotency (#174): the explicit `squadrant crew signal blocked` fires
      // BEFORE the turn ends; the auto-detect Stop hook may then re-emit
      // task.blocked on an already-blocked task. Treat a repeat block as a
      // no-op so the FIRST (explicit) question wins and no duplicate CREW
      // BLOCKED fires. Terminal states are already absorbed above.
      // #1100: a DIFFERENT question from an explicit `crew signal blocked` is new information the
      // captain must get (firePush notifies on the changed question; the state stays blocked).
      // Auto-detected, permission and re-nudge blocks keep the #174 rule: they are echoes of the
      // block already reported, worded differently.
      if (rec.state === "blocked") {
        const q = (ev.question ?? "").trim();
        if (ev.reason === EXPLICIT_BLOCK_REASON && q && q !== (rec.question ?? "").trim()) {
          return { ...rec, lastHeartbeat: now, lastEvent: ev.type, question: ev.question, blockedOnPermission: undefined, blockedOnPrompt: undefined };
        }
        // #1312: another prompt on top of a prompt is its own thing; its echo and a repeat are not.
        if (rec.blockedOnPermission && ev.permission && ev.reason !== PERMISSION_ECHO_REASON && q && q !== (rec.question ?? "").trim()) {
          return { ...rec, lastHeartbeat: now, lastEvent: ev.type, question: ev.question };
        }
        return { ...rec, lastHeartbeat: now, lastEvent: ev.type };
      }
      return { ...base, state: "blocked", question: ev.question, pendingTool: undefined, pendingMonitor: undefined, blockedOnPermission: ev.permission, blockedOnPrompt: undefined };
    case "task.review":
      // #599: review-gate checkpoint. Not terminal — `crew send` (feedback)
      // or `crew approve` (task.done) are the only ways out.
      return { ...base, state: "review", reviewNote: ev.message, pendingTool: undefined, pendingMonitor: undefined };
    case "task.done":
      // #605: the review gate must be ENFORCING, not advisory. A crew's normal
      // completion protocol always signals done at turn end — if that alone
      // could terminalize a task sitting in 'review', the gate is bypassed by
      // crew habit and `crew approve` becomes unreachable (state is already
      // 'done'). Per #492: gate at the transition, not on crew discipline.
      // Only `squadrant crew approve`'s task.done (source: 'approve') is a
      // distinct terminal channel the veto does not block; any other task.done
      // while in review is liveness-only and the record stays in review.
      if (rec.state === "review" && ev.source !== "approve") {
        return { ...rec, lastHeartbeat: now, lastEvent: ev.type };
      }
      return {
        ...base,
        state: "done",
        ...CLEAR_TOOL_MARKERS,
        resultRef: ev.resultRef,
        parseWarning: ev.parseWarning,
        // #1015: only the approve-sourced done carries a PR; record it so the ledger
        // can tell "approved, awaiting human merge" apart from "merged".
        ...(ev.source === "approve" && ev.pr
          ? { branch: ev.pr.branch, prUrl: ev.pr.url, prNumber: ev.pr.number, reviewStage: "pr-open" as const }
          : {}),
      };
    case "task.failed":
      return { ...base, ...CLEAR_TOOL_MARKERS, state: "failed", error: ev.error, exitCode: ev.exitCode };
    case "task.cancelled":
      return { ...base, ...CLEAR_TOOL_MARKERS, state: "cancelled" };
    case "task.session.ended":
      // #139: the claude crew session ended (SessionEnd hook). The process is
      // gone, so terminalize instead of resuming 'working'. Reuses the silent
      // 'cancelled' state — no alarming push, just a clean terminal record.
      return { ...base, ...CLEAR_TOOL_MARKERS, state: "cancelled" };
    case "task.session":
      return stampAttempt(base, { resumeRef: ev.resumeRef }, now);
    case "task.turn.started":
      return { ...stampAttempt(base, {}, now), state: "working", pendingTool: undefined, pendingMonitor: undefined };
    case "task.turn.failed":
      // #763: a crew's turn died on an API error (StopFailure hook). Anti-#2576:
      // NOT task.failed — a hook may never terminalize a task. Falls through to
      // the exact same turn-boundary transition as task.turn.completed below;
      // only the notify message (reduce.ts formatMessage) differs.
    case "task.turn.completed":
      // #1226: idle_prompt = the input box is idle with nothing pending, so no tool is in
      // flight and no permission prompt is open. A deny or Esc fires no PostToolUse/Stop, so
      // this is the turn-end for them: it clears a stale pendingTool and a permission-raised
      // `blocked`. A question-block and review stay sticky; a pendingMonitor keeps its veto;
      // it never moves a task to working (#1173).
      if (ev.type === "task.turn.completed" && ev.idlePrompt) {
        if (rec.state === "blocked" && rec.blockedOnPermission) {
          return { ...stampAttempt(base, {}, now), state: "awaiting-input", question: undefined, blockedOnPermission: undefined, pendingTool: undefined };
        }
        if (isStickyAttention(rec.state) || rec.pendingMonitor) return { ...rec, lastHeartbeat: now, lastEvent: ev.type };
        return { ...stampAttempt(base, {}, now), state: "awaiting-input", pendingTool: undefined };
      }
      // Anti-#2576 invariant: TurnCompleted is liveness, NEVER completion. Spec §4.8.
      // A turn ending while blocked must NOT unblock — only the captain's answer
      // (task.started via `crew send`) clears blocked. Mirrors task.progress: the
      // opencode SSE bridge emits task.turn.completed right after an explicit
      // `signal blocked`, and that trailing turn-end must not drop the question.
      // #608: 'review' needs the identical guard — a crew's normal turn-end always
      // fires right after `signal review`, and without this it fell through to
      // 'awaiting-input' below, making `crew approve` unreachable.
      if (isStickyAttention(rec.state)) return { ...rec, lastHeartbeat: now, lastEvent: ev.type };
      // #492: several parallel lifecycle sources (cmux store-file watch, native
      // claude hooks, cmux's forwarded event stream) each independently report
      // turn-end for the same crew. A stale/heuristic report can assert
      // task.turn.completed while a real tool call is still open (pendingTool set
      // from its own PreToolUse) — that directly contradicts the daemon's own
      // evidence (no matching PostToolUse yet), so it is not a genuine turn
      // boundary. Treat it as liveness only; the real turn-end arrives once the
      // tool actually returns and pendingTool clears.
      // #594a: a registered background Monitor (pendingMonitor) gets the same
      // veto. Its own tool call closes almost immediately (pendingTool clears
      // fast), but the watch it armed keeps running — a Stop hook firing while
      // it's still outstanding means the crew is asleep awaiting its OWN
      // notification, not the captain's. Without this, that turn-end reads as
      // genuine and floods CREW IDLE on every self-resume (live evidence: task
      // 2506214d fired CREW IDLE 3x for the same turnId, 23s/76s apart).
      if (rec.pendingTool || rec.pendingMonitor) return stampAttempt(base, {}, now);
      return { ...stampAttempt(base, {}, now), state: "awaiting-input", pendingTool: undefined, pendingMonitor: undefined };
    case "task.delta":
      return stampAttempt(base, {}, now);  // heartbeat-only
    case "task.input.requested":
    case "task.approval.requested": {
      // #1286: a prompt drawn over a `crew signal blocked` question must not take that block with it when answered.
      const blockedOnPrompt = rec.state !== "blocked" || rec.blockedOnPermission || rec.blockedOnPrompt ? true as const : undefined;
      return { ...stampAttempt(base, {}, now), state: "blocked", question: ev.question, pendingTool: undefined, pendingMonitor: undefined, blockedOnPermission: undefined, blockedOnPrompt };
    }
    case "task.reattached":
      return stampAttempt(base, {}, now);
    case "task.first-turn.confirmed":
      // #466/#470: stamp firstTurnConfirmedAt on the FIRST occurrence only.
      // UserPromptSubmit fires on every prompt submit (incl. captain follow-ups);
      // subsequent events are treated as liveness so the field is never re-stamped.
      if (rec.firstTurnConfirmedAt) {
        return { ...rec, lastEvent: "task.progress" };
      }
      return { ...rec, firstTurnConfirmedAt: now, lastEvent: ev.type };
    case "task.idle":
    case "task.quiet":
    case "task.warn":
    case "task.timeout":
    case "task.reconcile-failed":
      // Synthetic notify-only events; the daemon has already updated state
      // directly via the watchdog/reconcile paths (task.quiet carries no state
      // change at all — the crew stays `working`). Reducer is a no-op.
      return rec;
    default:
      // #87: unknown/future event type from the wire — safe no-op.
      // The socket boundary (handle()) validates known types before calling
      // reduce; this default is a deep-defense fallback so reduce() can
      // never return undefined regardless of how it is called.
      return rec;
  }
}

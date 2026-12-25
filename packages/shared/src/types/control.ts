// src/control/types.ts
export type Provider = "claude" | "opencode" | "codex" | "gemini";
export type Mode = "headless" | "interactive";

export type TaskState =
  | "submitted"
  | "working"
  | "blocked"
  // #599: crew has committed to crew/<name> and is paused awaiting the
  // captain's review verdict (approve → push+PR+done, or feedback → crew
  // send reopens to 'working'). NOT terminal — mirrors 'blocked', but the
  // crew is waiting on a review decision rather than an answer to a question.
  | "review"
  | "done"
  | "failed"
  | "stalled"
  | "awaiting-input"
  | "cancelled";

export interface DispatchAttempt {
  attemptId: string;
  startedAt: number;
  pid?: number;
  resumeRef?: string;       // opaque, hashed-treated, NEVER parsed (orca #1148)
  lastHeartbeatAt: number;
  error?: string;
  exitCode?: number;
  circuitBroken?: boolean;
}

export interface Gate {
  gateId: string;
  taskId: string;
  kind: "input" | "approval";
  question: string;
  state: "pending" | "resolved" | "timeout";
  createdAt: number;
  resolvedBy?: string;
  resolution?: unknown;
}

export interface TaskRecord {
  id: string;
  /** Human-readable crew name (e.g. the `--name` arg to `squadrant crew spawn`).
   *  Optional for backward-compat with records written before this field
   *  existed; relay/daemon fall back to the short id when absent. */
  name?: string;
  project: string;
  provider: Provider;
  mode: Mode;
  state: TaskState;
  task: string;            // one-line title of the dispatched instruction (full brief: brief.md / `task.dispatched` entry via briefSeq); pre-shrink records hold the whole text
  sessionId?: string;      // provider session id for resume (blocked→reply)
  cwd?: string;            // working dir for the spawned headless child (project/worktree); unset → daemon cwd
  pid?: number;            // headless child pid (daemon-owned)
  question?: string;       // populated when state === "blocked"
  /** #599: the crew's own summary carried on `signal review`; populated when
   *  state === "review". Surfaced in the CREW REVIEW notification. */
  reviewNote?: string;
  error?: string;          // populated when state === "failed"
  /** #1030: mailbox seq of the last word-for-word crew reply or BLOCKED question.
   *  A pointer for `squadrant crew msg`; the text itself lives only in the mailbox. */
  lastReplySeq?: number;
  /** #1177: idempotency keys (`appliedKeyFor`) of the last events that moved the task (bounded) — a retried signal with a seen key is a no-op. */
  appliedKeys?: string[];
  /** Mailbox seq of this task's `task.dispatched` entry, which holds the full brief
   *  (`squadrant crew msg`). A pointer only, like lastReplySeq. */
  briefSeq?: number;
  exitCode?: number;
  resultRef?: string;      // filesystem path to captured output/artifact
  parseWarning?: boolean;  // headless exit 0 but unparseable result
  createdAt: number;       // epoch ms
  workingStretchStartedAt?: number; // epoch ms (reset on task.started/reopened to measure ceiling)

  /** #649: set while the OPERATOR is driving this crew's tab directly rather
   *  than the captain. Deliberately orthogonal to `state`, not a TaskState:
   *  a takeover must be recordable on a terminal record (at prism-app the crew
   *  was `done` when the operator adopted it), and modelling it as a state
   *  would force a reopen on takeover plus prior-state restoration on handback.
   *  While set, the CLI refuses `crew close` and `crew send` without --force,
   *  and the daemon suppresses actionable captain pushes for this task. */
  operatorHold?: { since: number; note?: string; lastNudgeAt?: number };

  lastHeartbeat: number;   // epoch ms
  lastEvent: string;       // last event type applied
  heartbeatBudgetMs: number; // per-task stall threshold
  /** Append-only dispatch attempt history. Current attempt = at(-1). */
  attempts: DispatchAttempt[];
  /** Interactive-codex HITL slice (spec §4.9). */
  gates?: Gate[];
  /** Codex AskForApproval policy forwarded to startThread (interactive only).
   *  When set to "untrusted", codex requests approval for tool/shell calls,
   *  exercising the gate-promotion flow end-to-end. */
  approvalPolicy?: string;
  /** Role-priming content forwarded to startThread's developerInstructions
   *  (interactive only). Parity with claude's --append-system-prompt-file:
   *  injects crew rules / Karpathy discipline before the first user turn. */
  roleInstructions?: string;
  /** TCP port of an interactive opencode crew's embedded HTTP server
   *  (`opencode --port <N>`). The daemon's SSE bridge subscribes to
   *  http://127.0.0.1:<serverPort>/event for reliable turn-end detection. */
  serverPort?: number;
  /** #667 slice 3: claude UDS inbox path chosen at spawn. Mirrors serverPort's
   *  role for opencode — persisted so the daemon can re-address the session
   *  after a bounce (daemon/start.ts re-reads store.listAll()). */
  messagingSocketPath?: string;
  /** #246: cross-project intra-group delegation — set to the origin project's
   *  name when this task was dispatched by a sibling captain. When the task
   *  settles, the daemon fans the outcome back to originProject's mailbox. */
  originProject?: string;
  /** #1298: the task record this crew works on, in a project that runs the commander. */
  plannerTask?: string;
  /** #354: the tool call currently in flight, if any. Set when a PreToolUse
   *  liveness signal arrives (cmux events-bridge carries the tool name); cleared
   *  the moment its PostToolUse / next turn boundary arrives. A `working` crew
   *  whose pendingTool has been outstanding past TOOL_STALL_BUDGET_MS is treated
   *  as hung-on-a-tool (CREW STALLED warn) — distinct from a quiet thinking turn
   *  (no pendingTool → CREW QUIET). Auto-clears: the next PostToolUse recovers
   *  the record to `working` (state-machine + recoverStall). */
  pendingTool?: { name: string; since: number };
  /** #594a: a registered background Monitor watch, if any. Set when a PreToolUse
   *  liveness signal names the `Monitor` tool. Unlike pendingTool, this is NOT
   *  cleared by that call's own PostToolUse — Monitor's tool call returns almost
   *  immediately after arming the watch, but the watch itself (and its async
   *  notifications) keeps running well past that. A crew whose turn genuinely
   *  ends (Stop hook) while a Monitor is still armed is not awaiting the
   *  captain — it will self-resume on its own notification — so the
   *  turn.completed veto treats pendingMonitor the same as pendingTool. Cleared
   *  only by a genuine new turn boundary (task.started/blocked/review/
   *  turn.started/input-approval-requested), by a terminal transition or reopen
   *  (#961), or by the watchdog once it has been outstanding past
   *  MONITOR_STALL_BUDGET_MS — the longest timeout a Monitor can have, so the
   *  watch is over by then (#961: cleared, never a stall). */
  pendingMonitor?: { since: number };
  /** #997: the question of the current blocked episode that already got its one
   *  CREW BLOCKED REMINDER (#857). Persisted so a daemon restart does not remind
   *  again; cleared each time the task enters 'blocked'. */
  blockedRenudgedFor?: string;
  /** #1112 (spec D11): the working stretch (workingStretchStartedAt, else
   *  createdAt) that already got its CREW OVERTIME. Persisted so it fires once
   *  per stretch, across restarts. */
  overtimeNotifiedFor?: number;
  /** #1226: the current `blocked` came from a permission prompt (not a crew question), so an
   *  idle_prompt (denied/cancelled prompt, crew idle at its input) may clear it. */
  blockedOnPermission?: true;
  /** #466: epoch ms when the spawn path positively confirmed the first turn was
   *  delivered (paste rendered in the box → box emptied = submitted). Unset means
   *  either the crew was spawned before this field existed, OR delivery was never
   *  confirmed. The watchdog uses this to emit CREW UNDELIVERED instead of the
   *  misleading "deep thinking" message for a crew that never received its task. */
  firstTurnConfirmedAt?: number;
  /** #1015: the crew branch and the PR `crew approve` opened for it. Set only by the
   *  approve-sourced task.done; the record is terminal (`done`) but the work is not
   *  finished until a human merges the PR — `reviewStage` carries that. */
  branch?: string;
  prUrl?: string;
  prNumber?: number;
  /** #1015: human-review stage after approve. Set to `pr-open` by approve; `merged` /
   *  `closed` are resolved lazily from `gh` when the handoff facts are read. */
  reviewStage?: "pr-open" | "merged" | "closed";
}

export type ControlEvent =
  | { type: "task.started"; id: string; pid?: number; sessionId?: string }
  | { type: "task.progress"; id: string; note?: string; tool?: string }
  | { type: "heartbeat"; id: string }
  // #1226: `permission` marks a block raised by a permission prompt (PermissionRequest /
  // permission Notification), the only block an idle prompt may later clear.
  | { type: "task.blocked"; id: string; reason: string; question: string; permission?: true }
  // #599: explicit review-gate checkpoint — parallel to task.blocked/task.done
  // but NOT terminal. Emitted by `squadrant crew signal review` once the crew
  // has committed to crew/<name> and wants the captain to inspect the diff
  // before it is pushed/PR'd. `message` is an optional crew summary (parity
  // with task.done's optional message).
  | { type: "task.review"; id: string; message?: string }
  // #605: `source: 'approve'` is the review-gate's distinct terminal channel —
  // stamped only by `squadrant crew approve` (runCrewApprove). reduce() vetoes
  // any OTHER task.done while state === 'review' (a crew's own completion
  // protocol), so the gate can't be bypassed by crew habit; approve's stamped
  // done is the one path the veto lets through.
  | { type: "task.done"; id: string; resultRef: string; message?: string; parseWarning?: boolean; source?: "approve"; pr?: { url: string; number?: number; branch: string } }
  | { type: "task.failed"; id: string; error: string; exitCode?: number }
  | { type: "task.session"; id: string; resumeRef: string }
  | { type: "task.turn.started"; id: string; turnId: string }
  // #1017: lastMessage = the crew's final assistant text for the turn (bounded),
  // when the agent's turn-end payload carries one. Core classifies it.
  // `reply` is stamped by the daemon (never an agent): this is the first turn-end
  // after a captain message to the crew, i.e. the answer to the captain.
  // #1226: `idlePrompt` = Claude's idle_prompt Notification (the input box sat idle ~60s with
  // nothing pending). A deny or Esc fires no Stop, so this is the only turn-end such a turn gets.
  | { type: "task.turn.completed"; id: string; turnId: string; lastMessage?: string; reply?: boolean; idlePrompt?: true }
  // #763: a crew's turn died on an API error (e.g. 529/overload) — Claude's
  // StopFailure hook. Anti-#2576: NOT task.failed — a hook may never
  // terminalize a task. Structurally identical to task.turn.completed (same
  // turn-boundary transition, same #492 pendingTool veto, same #608 sticky-
  // attention guard); only the notify message differs, so the watchdog's
  // stall path is never independently triggered for the same turn — the
  // record has already left 'working' for 'awaiting-input' by the time the
  // hook fires.
  | { type: "task.turn.failed"; id: string; turnId: string; error: string }
  | { type: "task.delta"; id: string; turnId: string; chunk: string }
  | { type: "task.input.requested"; id: string; requestId: number; question: string }
  | { type: "task.approval.requested"; id: string; requestId: number; question: string; kind: string }
  | { type: "task.reattached"; id: string }
  // Reopen: the only event allowed to revive a terminal task. Emitted by
  // `squadrant crew send` when the target crew's daemon task is in a terminal
  // state, allowing the next `signal done` to be a real transition.
  // #1064: `crew resume` without a message reopens to awaiting-input (no turn is running).
  | { type: "task.reopened"; id: string; awaitingInput?: true }
  // Synthetic events: emitted by the daemon (watchdog / reconcile) purely as
  // notify payloads. They are never sent over the wire and the reducer treats
  // them as no-ops; the watchdog has already updated state directly.
  // #354: `tool`/`elapsedMs` are set when the stall is a hung interactive tool
  // call (PreToolUse with no matching PostToolUse past TOOL_STALL_BUDGET_MS),
  // letting the notifier render "still running {tool} ~{N}min" instead of the
  // generic headless "no heartbeat" message.
  // #1017: escalated = the one-shot hard escalation (no tool result for the hard budget).
  | { type: "task.stalled"; id: string; heartbeatBudgetMs: number; tool?: string; elapsedMs?: number; escalated?: boolean }
  // task.idle is the interactive analogue of task.stalled: the watchdog has
  // already moved an idle interactive task to 'awaiting-input', and this carries
  // the accurate (non-alarming) notify payload to the captain.
  | { type: "task.idle"; id: string; heartbeatBudgetMs: number }
  // #354: a `working` interactive crew that has been quiet past its heartbeat
  // budget with NO tool in flight — alive but deep-thinking (no hook fires
  // during pure model thinking). Notify-only (reducer no-op): the crew stays
  // `working`, NOT awaiting-input. Real CREW IDLE still comes only from the Stop
  // hook (a genuine turn-end). `quietMs` = how long it has been silent.
  | { type: "task.quiet"; id: string; quietMs: number }
  // #704: the pane error-detector matched an error banner, but ground truth
  // (surface liveness) could not confirm the crew is actually gone — a scraped
  // string alone must never terminalize a task. Notify-only (reducer no-op):
  // the crew stays `working`, exactly like task.quiet. `message` carries the
  // "CREW WARN ... not terminalized" text verbatim.
  | { type: "task.warn"; id: string; message: string }
  // #225: emitted by the sweep when a task's wall-clock age exceeds the ceiling.
  // Notify-only (detect-first, #77); reducer is a no-op.
  // Since #1112 (spec D11) only a headless task is cancelled on timeout; a live
  // interactive crew gets task.overtime instead.
  | { type: "task.timeout"; id: string; taskTimeoutMs: number }
  // #1112 (spec D11): an interactive crew past the ceiling whose surface is alive
  // (or cannot be checked). Notify-only: no state change, the captain decides.
  | { type: "task.overtime"; id: string; taskTimeoutMs: number }
  | { type: "task.reconcile-failed"; id: string; reason: string }
  // Emitted by runCrewClose before closing the pane; transitions a non-terminal
  // task to the absorbing 'cancelled' state. Silent: captain initiated the close
  // so no CREW CANCELLED push is fired (not in ATTENTION_STATES).
  | { type: "task.cancelled"; id: string; reason?: string }
  // #466: emitted by runCrewSpawn after positively confirming the first turn was
  // delivered. Stamps firstTurnConfirmedAt on the record so the watchdog can
  // distinguish a quiet-thinking crew from one that never received its task.
  | { type: "task.first-turn.confirmed"; id: string }
  // #139: a claude crew's SessionEnd hook fired — the session is GONE. Unlike
  // the other turn-boundary hooks (PostToolUse/SubagentStop = liveness), a dead
  // session must NOT resume 'working' (nothing heartbeats → false CREW STALLED
  // ~budget later). Terminalizes the record to the absorbing 'cancelled' state.
  // Silent (not in ATTENTION_STATES), like task.cancelled.
  /** `source: "pid-floor"`: the process is confirmed dead by pid + start time (authoritative; #1186). */
  | { type: "task.session.ended"; id: string; source?: "pid-floor" }
  // #649: the operator has taken over / handed back this crew's tab. Neither
  // event mutates `state`, so both are valid on a terminal record — that is the
  // whole point (see TaskRecord.operatorHold).
  | { type: "crew.takeover.started"; id: string; note?: string }
  | { type: "crew.takeover.ended"; id: string; note?: string };


// 'stalled' is intentionally excluded — recoverable by the watchdog.
// 'cancelled' is terminal and silent (captain-initiated close).
export const TERMINAL_STATES: ReadonlySet<TaskState> = new Set([
  "done",
  "failed",
  "cancelled",
]);

/** #1177: an idempotency key as `TaskRecord.appliedKeys` holds it — scoped by event type, so one key on two signals stays two. */
export function appliedKeyFor(eventType: string, key: string): string {
  return `${eventType}:${key}`;
}

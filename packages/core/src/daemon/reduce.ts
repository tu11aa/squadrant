// src/control/daemon.ts
import type { Store } from "../store.js";
import type { ControlEvent, TaskRecord, TaskState } from "@squadrant/shared";
import { reportFault, TERMINAL_STATES, appliedKeyFor } from "@squadrant/shared";
import { reduce, isStickyAttention, CLEAR_TOOL_MARKERS } from "../state-machine.js";
import { evaluateStall, recoverStall } from "../watchdog.js";
import { isAddressedTurnEnd } from "./captain-noise.js";
import { taskTitle } from "../task-brief.js";
export interface DaemonDeps {
  store: Store;
  now: () => number;
  /** Injected in Task 14; resumes a blocked session. Optional until then. */
  deliverReply?: (rec: TaskRecord, message: string) => Promise<void>;
  /** Defaults to a real process.kill(pid,0) check at the call site (Task 17). */
  isPidAlive?: (pid: number) => boolean;
  /**
   * #139 backstop: the interactive analogue of isPidAlive. Resolves whether an
   * interactive crew's backing cmux surface (pane/tab) still exists. Three-valued
   * so a transient cmux outage never false-reaps a live crew:
   *   - "alive"   → the crew's pane is present; keep watching.
   *   - "gone"    → cmux answered AND the pane is provably absent → terminalize.
   *   - "unknown" → could not determine (cmux down, no captain, error) → do nothing.
   * Defaults to always-"unknown" (never reaps) when not wired — pure unit tests
   * and any non-cmux deployment are unaffected.
   */
  isSurfaceAlive?: (rec: TaskRecord) => Promise<"alive" | "gone" | "unknown">;
  /** Wired in squadrantd to runHeadless; absent in pure unit tests. */
  launchHeadless?: (rec: TaskRecord) => Promise<void>;
  /**
   * #259: true when a launchHeadless call for this task ID is currently in
   * flight (process spawned but no pid yet). reconcile() skips these so a
   * crash-restart re-run does NOT mark an actively-launching task as failed
   * and re-dispatch it, multiplying orphaned headless processes.
   * Defaults to () => false when not wired (pure unit tests, non-headless modes).
   */
  isHeadlessInFlight?: (id: string) => boolean;
  /**
   * Forward hook for the deferred interactive-wiring spec. While absent,
   * interactive dispatch fails LOUD (red-team #4) instead of silently
   * black-holing in `submitted` forever.
   */
  launchInteractive?: (rec: TaskRecord) => Promise<void>;
  /**
   * Wired in squadrantd to codexDriver.answer(). Delivers the captain's gate
   * resolution payload back to the interactive session (spec §4.9).
   */
  resolveInteractiveGate?: (taskId: string, payload: unknown) => Promise<void> | void;
  /**
   * Push notification hook (#109, refactored under mailbox-injector spec).
   * Called on every state transition into {done, blocked, failed, stalled}.
   * Implementations append to the mailbox; errors are caught + swallowed here
   * so an unhealthy notifier never breaks the event-ingest path.
   */
  notify?: (args: {
    project: string;
    message: string;
    record: TaskRecord;
    event: ControlEvent;
  }) => Promise<void> | void;
  /**
   * #225 hard crew task-timeout: wall-clock ceiling in ms. When a non-terminal
   * task's age (now - createdAt) exceeds this, the sweep fires a CREW TIMEOUT
   * escalation via the notify hook. Defaults to DEFAULT_TASK_TIMEOUT_MS (8h).
   * #1112 (spec D11): only a headless task, or an interactive one whose surface
   * is gone, is cancelled; a live interactive crew gets CREW OVERTIME instead.
   * Distinct from the per-task heartbeat budget (stall detection).
   */
  taskTimeoutMs?: number;
  /** #1017: no-tool-result window after which a stalled crew gets its single hard escalation. Defaults to DEFAULT_STALL_ESCALATION_MS (30 min). */
  stallEscalationMs?: number;
  /** #1017: how long a text-less turn-end from a provider that also has a text-carrying source (claude: Stop hook) waits for that text before deciding. Defaults to DEFAULT_IDLE_TEXT_GRACE_MS. */
  idleTextGraceMs?: number;
  /**
   * #466 self-heal: re-deliver a crew's first turn when the daemon detects it
   * never landed (firstTurnConfirmedAt still absent past firstTurnUndeliveredBudgetMs).
   * MUST re-check TUI/pane readiness itself before sending — never blind-send
   * into a still-booting pane — and return { delivered: true } ONLY on a
   * positively-confirmed submit (mirrors sendFirstTurnWhenReady/confirmedSendToPane).
   * When absent, sweep falls back to the prior alert-only behavior (pure unit
   * tests, non-cmux deployments).
   */
  resendFirstTurn?: (rec: TaskRecord) => Promise<{ delivered: boolean }>;
  /** Record a dispatched task's brief (mailbox `task.dispatched` entry); returns
   *  its seq, stamped on the record as briefSeq. Best-effort: a failure never
   *  blocks the dispatch. */
  recordDispatch?: (rec: TaskRecord) => Promise<number>;
  /**
   * #649: Notify the captain when a crew has been held by the operator longer than this.
   */
  takeoverNudgeHours?: number;
  /** Override for testing; production default is DEFAULT_FIRST_TURN_UNDELIVERED_BUDGET_MS. */
  firstTurnUndeliveredBudgetMs?: number;
  /** Override for testing; production default is DEFAULT_FIRST_TURN_RESEND_COOLDOWN_MS. */
  firstTurnResendCooldownMs?: number;
  /**
   * #857: once a crew has been 'blocked' continuously for longer than this, the
   * sweep emits ONE reminder (CREW BLOCKED REMINDER) — explicitly the same
   * question, not a new one — then stays quiet for the rest of the episode.
   * Defaults to DEFAULT_BLOCKED_RENUDGE_MS (30min).
   */
  blockedRenudgeMs?: number;
  /**
   * #1112: awake time between two instants (wall time minus machine suspensions).
   * Every timer-based budget in sweep() uses it. Defaults to wall time.
   */
  awakeElapsed?: (from: number, to: number) => number;
  /**
   * #1112: true during the post-wake grace window after a suspension. Timer-based
   * actions (ceiling, stall, escalation, quiet, re-nudge, first-turn resend,
   * takeover nudge) are skipped while it holds; evidence-based reaps are not.
   */
  timersPaused?: (at: number) => boolean;
  /** #1112: observer hook, called after every applied event. Best-effort: errors are swallowed. */
  onEvent?: (rec: TaskRecord, event: ControlEvent, at?: number) => void;
}

// #466: dedicated, tight budget for detecting an undelivered first turn —
// measured from createdAt (monotonic; never reset by heartbeat activity), NOT
// from lastHeartbeat/heartbeatBudgetMs. The frozen-frame root cause showed
// heartbeats can keep flowing on a crew whose first turn never landed, which
// would mask the drop indefinitely under a heartbeat-based gate. The default
// sits comfortably above crew-pane's own SEND_FIRST_TURN_TIMEOUT_MS (90s) plus
// its confirmedSendToPane fallback retries (worst case ~100s), so the daemon's
// resend never races the crew's own in-flight first-turn delivery attempt.
export const DEFAULT_FIRST_TURN_UNDELIVERED_BUDGET_MS = 120_000;
// Minimum gap between resend attempts for the same task — avoids hammering a
// still-not-ready pane with pastes every sweep tick.
export const DEFAULT_FIRST_TURN_RESEND_COOLDOWN_MS = 60_000;

// #857: how long a crew may sit in 'blocked' before the sweep emits a single
// reminder. Bounded per blocked episode (the episode ends when the crew leaves
// 'blocked'), so an unanswered crew is nudged once — never spammed.
export const DEFAULT_BLOCKED_RENUDGE_MS = 30 * 60 * 1000;

// #1017: a crew still stalled (no tool result) this long gets ONE hard
// escalation that always reaches the captain, even though the first stall is
// informational. Configurable via DaemonDeps.stallEscalationMs.
export const DEFAULT_STALL_ESCALATION_MS = 30 * 60 * 1000;

// #1017: providers whose turn-end ALSO arrives with the final message text (claude:
// Stop hook). Their text-less turn-ends (cmux-store / native-hook lifecycle sources)
// race the hook and must not decide delivery alone.
const TEXT_SOURCE_PROVIDERS: ReadonlySet<string> = new Set(["claude"]);
export const DEFAULT_IDLE_TEXT_GRACE_MS = 3000;

// #225 hard crew task-timeout: default wall-clock ceiling (8h). A crew can
// heartbeat continuously yet be stuck on one task — the stall watchdog won't
// catch it. This ceiling does. Configurable via DaemonDeps.taskTimeoutMs.
export const DEFAULT_TASK_TIMEOUT_MS = 8 * 60 * 60 * 1000;

// #378: GC TTL for terminal records (done/failed/cancelled). Records older
// than this are pruned from the store during sweep().
export const TERMINAL_RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// #457: Max terminal records to keep per project. Bounds accumulation for
// short-lived test sessions where many tasks finish before the 7-day TTL.
export const TERMINAL_RECORD_KEEP_PER_PROJECT = 20;

// 'awaiting-input' is an attention state: entering it (idle watchdog OR a
// Stop-hook turn boundary) fires exactly one accurate CREW IDLE push. The
// firePush prev===next guard keeps it from re-firing while the task sits idle.
// #599: 'review' joins the attention states — a CREW REVIEW push fires exactly
// like CREW DONE/BLOCKED, just without terminalizing the task.
const ATTENTION_STATES: ReadonlySet<TaskState> = new Set(["done", "blocked", "review", "failed", "stalled", "awaiting-input"]);

// #139: non-terminal, post-launch states an interactive crew can be sitting in
// while its session has actually died. Any of these with a provably-gone surface
// is a zombie → reap to 'cancelled'. 'submitted' is excluded: it is pre-launch
// (no surface yet), so reaping it would race the spawn.
// #599: 'review' included — a crew that signaled review then crashed/closed
// must not linger forever awaiting an approval that will never come.
const REAPABLE_SURFACE_STATES: ReadonlySet<TaskState> = new Set(["working", "stalled", "awaiting-input", "blocked", "review"]);

// #210: CREW IDLE (awaiting-input) is debounced — suppressed when the turn-end
// lands within this window of the captain's own last turn to the crew (a
// `crew send`/reply emits task.started). This silences the rapid
// send→respond→turn-end churn of an active back-and-forth while still
// delivering a genuine self-idle (turn-end / idle-watchdog long after the
// captain last engaged). Only awaiting-input is debounced; every other
// attention state always delivers.
export const IDLE_DEBOUNCE_MS = 12_000;

function shortId(id: string): string {
  return id.slice(0, 8);
}

/**
 * Build a disambiguated notification tag for a task record. Always appends
 * the short id so reused crew names are distinguishable across distinct ids.
 * Named: [provider/name · shortId]  Unnamed: [provider/shortId]
 */
export function crewTag(r: TaskRecord): string {
  const suffix = shortId(r.id);
  if (r.name != null) {
    return `[${r.provider}/${r.name} · ${suffix}]`;
  }
  return `[${r.provider}/${suffix}]`;
}

function formatMessage(rec: TaskRecord, event?: ControlEvent): string | null {
  const tag = crewTag(rec);
  switch (rec.state) {
    case "done": {
      // Prefer the crew's own done message (`signal done --message`), carried on
      // the task.done event — this is what captains relied on under the old
      // relay formatter and must not regress (#214 unification). The task
      // snippet is the documented fallback when no message was provided.
      const doneMsg = event?.type === "task.done" ? event.message : undefined;
      const body =
        doneMsg != null && doneMsg.trim().length > 0
          ? doneMsg.trim() // #1030: whole message; the single cap + pointer is applied at mailbox append
          : taskTitle(rec.task);
      return `CREW DONE ${tag}: ${body}`;
    }
    case "blocked":
      return `CREW BLOCKED ${tag}: ${(rec.question ?? "(no question)").trim()}`;
    case "review": {
      // #599: crew has committed and is awaiting the captain's review verdict.
      const note = (rec.reviewNote ?? "").trim();
      return `CREW REVIEW ${tag}: ${note || "ready for review"} — run 'squadrant diff ${rec.project} ${rec.name ?? rec.id}' then 'squadrant crew approve' or send feedback.`;
    }
    case "failed":
      return `CREW FAILED ${tag}: ${(rec.error ?? "(no error)").trim()}`;
    case "stalled": {
      // #354: a hung interactive tool call reads differently from a headless
      // heartbeat stall — name the tool and how long it has been outstanding,
      // and frame it as "possibly hung" (recoverable, auto-clears on the tool's
      // PostToolUse), NOT a death notice.
      if (event?.type === "task.stalled" && event.escalated) {
        const mins = event.elapsedMs != null ? Math.max(1, Math.round(event.elapsedMs / 60000)) : null;
        return `CREW STALLED ${tag}: ESCALATION — no tool result for ~${mins ?? "?"}min${event.tool ? ` (still running ${event.tool})` : ""}; likely hung. Reported once.`;
      }
      if (event?.type === "task.stalled" && event.tool) {
        const mins = event.elapsedMs != null ? Math.max(1, Math.round(event.elapsedMs / 60000)) : null;
        return `CREW STALLED ${tag}: still running ${event.tool}${mins != null ? ` ~${mins}min` : ""} — possibly hung (no result yet).`;
      }
      return `CREW STALLED ${tag}: no heartbeat in ${rec.heartbeatBudgetMs}ms`;
    }
    case "awaiting-input":
      // #1064: `crew resume` reopened it idle — the captain asked for that, so no CREW IDLE.
      if (event?.type === "task.reopened") return null;
      // #763: a turn that ended on an API error reads very differently from
      // a genuine turn-end — must not be worded like a stall (that story is
      // reserved for the 'stalled' state's own heartbeat-timeout message).
      if (event?.type === "task.turn.failed") {
        return `CREW TURN FAILED ${tag}: API error ended the turn (not a stall) — ${event.error}`;
      }
      // #522: 'awaiting-input' is reached via a genuine turn-boundary event
      // (task.turn.completed — see state-machine.ts). #542 NARROW EXCEPTION:
      // evaluateStall's watchdog path can also land here — a Stop that was
      // vetoed by #492 for looking premature, later confirmed once its
      // pendingTool outlived the stall budget — but that is still a genuine
      // turn-end, just recognized late. So this always means "the crew
      // deliberately ended its turn", including the common case of a
      // long-lived crew pausing between sequential subtasks. The former
      // "review and reply or close" phrasing read like a possible fault and
      // forced a spot-check every time; state calmly instead.
      // #1017: a turn-end addressed to the captain carries the crew's own words.
      if (event && isAddressedTurnEnd(event) && event.type === "task.turn.completed") {
        return `CREW IDLE ${tag}: turn ended with a message for you (word for word):\n${event.lastMessage!.trim()}`;
      }
      return `CREW IDLE ${tag}: turn ended, awaiting your reply.`;
    default:
      return null;
  }
}

/** #246: cross-project delegation report-back message. Called when a task
 *  with originProject settles to a terminal state. Returns a captain-facing
 *  one-liner delivered verbatim to the origin project's captain. */
function formatDelegationReport(rec: TaskRecord, originProject: string, targetProject: string): string | null {
  const shortTask = taskTitle(rec.task);
  const task = `taskId: ${shortId(rec.id)}`;
  switch (rec.state) {
    case "done":
      return `✅ Cross-project task → ${targetProject} (${task}): done — ${shortTask}`;
    case "blocked":
      return `⛔ Cross-project task → ${targetProject} (${task}): blocked — ${(rec.question ?? "(no question)").trim()}`;
    case "failed":
      // #585: reconcile fails a headless record whose exit it never saw. That is
      // "unknown", not a failure — the target crew may be alive or already done.
      if (rec.lastEvent === "reconcile") {
        return `❔ Cross-project task → ${targetProject} (${task}): status unknown after a daemon restart (exit not observed) — re-verify in ${targetProject} before acting; do NOT re-dispatch.`;
      }
      return `⛔ Cross-project task → ${targetProject} (${task}): failed — ${(rec.error ?? "(no error)").trim()}`;
    case "stalled":
      return `⚠️ Cross-project task → ${targetProject} (${task}): stalled (no heartbeat in ${rec.heartbeatBudgetMs}ms)`;
    default:
      return null;
  }
}

function firePush(
  deps: DaemonDeps,
  project: string,
  prev: TaskState,
  next: TaskRecord,
  event: ControlEvent,
  lastCaptainTurnAt?: number,
  prevRec?: TaskRecord,
): void {
  if (!deps.notify) return;
  // #857: a new question arriving while already 'blocked' keeps the state but is
  // genuinely new information — notify. A literally-identical repeat stays
  // suppressed (preserves #174's "first question wins, no duplicate" intent).
  const questionChanged =
    prev === "blocked" &&
    next.state === "blocked" &&
    prevRec != null &&
    (prevRec.question ?? "").trim() !== (next.question ?? "").trim();
  // #1100: same for a repeated `review` signal carrying a different note — the crew revised what it
  // wants the captain to look at; an identical repeat stays suppressed.
  const reviewNoteChanged =
    prev === "review" &&
    next.state === "review" &&
    prevRec != null &&
    (prevRec.reviewNote ?? "").trim() !== (next.reviewNote ?? "").trim();
  if (prev === next.state && !questionChanged && !reviewNoteChanged) return;
  if (!ATTENTION_STATES.has(next.state)) return;

  // #649: the operator is driving this tab. Any attention state now reflects
  // THEIR work, not the captain's delegated task — pushing it invites the
  // captain to act on a conversation it cannot see. Handback re-enables pushes.
  if (next.operatorHold) return;

  // #210 idle debounce: a turn-end (awaiting-input) within IDLE_DEBOUNCE_MS of
  // the captain's last turn is part of an active back-and-forth — suppress the
  // CREW IDLE. All other attention states are never debounced.
  // #1017: an addressed turn-end is the crew's reply, not churn — never debounced.
  if (
    next.state === "awaiting-input" &&
    !isAddressedTurnEnd(event) &&
    lastCaptainTurnAt != null &&
    deps.now() - lastCaptainTurnAt <= IDLE_DEBOUNCE_MS
  ) {
    return;
  }
  const message = formatMessage(next, event);
  if (!message) return;
  // Fire-and-forget; swallow errors so the daemon never trips on a flaky
  // notifier. Sync throws and async rejections both land here.
  try {
    const r = deps.notify({ project, message, record: next, event });
    if (r && typeof (r as Promise<void>).catch === "function") {
      (r as Promise<void>).catch((error: unknown) => reportFault({ area: "messages", what: "a notice to the captain was not delivered", error, project, task: next.id, first: true }));
    }
  } catch (error) {
    // Swallowed, so that a flaky notifier never trips the daemon; Patrol is told.
    reportFault({ area: "messages", what: "a notice to the captain was not delivered", error, project, task: next.id, first: true });
  }
  // #246: cross-project delegation report-back. When a delegated task settles
  // (done/blocked/failed/stalled/cancelled), fan the outcome back to the origin
  // project's mailbox so A's relay wakes A's captain (dispatch-and-yield, never
  // poll). 'awaiting-input' is excluded — the origin doesn't need a noise push
  // every time the target crew ends a turn.
  const reportState = next.state === "done" || next.state === "blocked" || next.state === "failed" || next.state === "stalled" || next.state === "cancelled";
  if (next.originProject && next.originProject !== project && reportState) {
    const originMsg = formatDelegationReport(next, next.originProject, project);
    if (originMsg && deps.notify) {
      try {
        const r = deps.notify({ project: next.originProject, message: originMsg, record: next, event });
        const lost = (error: unknown) => reportFault({ area: "messages", what: "a report to another project was not delivered", error, project: next.originProject, task: next.id, first: true });
        if (r && typeof (r as Promise<void>).catch === "function") (r as Promise<void>).catch(lost);
      } catch (error) { reportFault({ area: "messages", what: "a report to another project was not delivered", error, project: next.originProject, task: next.id, first: true }); }
    }
  }
}

type Req =
  | { kind: "dispatch"; record: TaskRecord }
  | { kind: "event"; project: string; event: ControlEvent; idempotencyKey?: string; at?: number }
  | { kind: "status"; project: string; id: string }
  | { kind: "list"; project: string }
  | { kind: "reply"; project: string; id: string; message: string }
  | { kind: "gate-resolve"; project: string; gateId: string; resolvedBy: string; payload: unknown }
  | { kind: "purge"; project: string; id: string; force?: boolean };

// #87: exhaustive set of known ControlEvent types for socket-boundary validation.
// Any event.type arriving from the wire that is not in this set is rejected with
// a clean structured error before it can reach reduce() or the store.
const KNOWN_EVENT_TYPES: ReadonlySet<string> = new Set([
  "task.started", "task.progress", "heartbeat",
  "task.blocked", "task.review", "task.done", "task.failed",
  "task.session", "task.turn.started", "task.turn.completed", "task.turn.failed",
  "task.delta", "task.input.requested", "task.approval.requested",
  "task.reattached", "task.reopened",
  "task.stalled", "task.idle", "task.quiet", "task.warn", "task.timeout", "task.overtime", "task.reconcile-failed",
  "task.cancelled", "task.session.ended",
  "task.first-turn.confirmed",  // #466: delivery confirmation
  "crew.takeover.started", "crew.takeover.ended", // #649: operator takeover
]);

export function createDaemon(deps: DaemonDeps) {
  const { store, now } = deps;
  // #210: per-task timestamp of the captain's most recent turn (a `crew send`/
  // reply/answer emits task.started). Used to debounce CREW IDLE during an
  // active back-and-forth. Bounded by the live task set; never read after a
  // task terminates (terminal states don't transition to awaiting-input).
  const lastCaptainTurnAt = new Map<string, number>();
  // #354: per-task debounce for CREW QUIET. Keyed to the liveness timestamp of
  // the quiet episode so exactly one QUIET fires per episode; when the crew shows
  // activity again, liveness advances and a later quiet episode re-notifies.
  const quietNotifiedAt = new Map<string, number>();
  // #1017: one CREW STALLED per stall episode (per task, keyed by the hung tool),
  // plus one hard escalation. An episode ends when the crew leaves working/stalled
  // (turn boundary, blocked, terminal) — see applyEvent.
  const stallEpisode = new Map<string, string>();
  const stallEscalated = new Set<string>();
  // #1017: crews the captain has spoken to since their last turn-end — the next
  // turn-end is the reply and is always delivered (language-neutral, no text sniffing).
  const replyPending = new Set<string>();
  // #1017: text-less turn-end that already moved a text-source crew to
  // awaiting-input, waiting up to the grace window for the text-carrying event.
  const pendingIdle = new Map<string, { timer: ReturnType<typeof setTimeout>; event: ControlEvent }>();
  const cancelPendingIdle = (id: string): boolean => {
    const p = pendingIdle.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    pendingIdle.delete(id);
    return true;
  };
  // #466: per-task debounce for first-turn resend attempts — avoids hammering
  // a still-not-ready pane with pastes every sweep tick.
  const resendAttemptedAt = new Map<string, number>();
  const firstTurnUndeliveredBudgetMs = deps.firstTurnUndeliveredBudgetMs ?? DEFAULT_FIRST_TURN_UNDELIVERED_BUDGET_MS;
  const firstTurnResendCooldownMs = deps.firstTurnResendCooldownMs ?? DEFAULT_FIRST_TURN_RESEND_COOLDOWN_MS;

  // Shared event-application core (extracted from handle()'s "event" case) so
  // the #466 self-heal path below can stamp task.first-turn.confirmed through
  // the same reduce → store.put → firePush pipeline as a normal socket event.
  const eventsInFlight = new Map<string, Promise<TaskRecord>>();
  async function applyEvent(project: string, event: ControlEvent, at?: number): Promise<TaskRecord> {
    if (!KNOWN_EVENT_TYPES.has((event as any).type)) {
      throw new Error(`unknown event type '${(event as any).type}' — not a valid ControlEvent`);
    }
    const cur = store.get(project, event.id);
    if (!cur) throw new Error(`unknown task ${event.id}`);
    // #1032: a reopen is the captain speaking to a terminal crew — its next turn-end is a reply too.
    if (event.type === "task.started" || (event.type === "task.reopened" && !event.awaitingInput)) { lastCaptainTurnAt.set(event.id, now()); replyPending.add(event.id); }
    const isTurnEnd = event.type === "task.turn.completed";
    const hasText = event.type === "task.turn.completed" && !!event.lastMessage?.trim();
    const textLessRace = isTurnEnd && !hasText && TEXT_SOURCE_PROVIDERS.has(cur.provider) && cur.state !== "awaiting-input";
    // The reply stamp is applied by whichever event finally DECIDES delivery: the
    // text-carrying one, or any turn-end of a provider with no text source.
    if (event.type === "task.turn.completed" && replyPending.has(event.id) && !textLessRace && (hasText || !TEXT_SOURCE_PROVIDERS.has(cur.provider))) event = { ...event, reply: true };
    // A pid-floor end is authoritative (pid + start time confirmed the process dead): the cmux tab (the shell)
    // outlives a SIGKILLed crew, so the surface check would keep it forever. Every other source must still
    // prove the surface gone.
    if (event.type === "task.session.ended" && event.source !== "pid-floor" && !TERMINAL_STATES.has(cur.state)) {
      const liveness = deps.isSurfaceAlive ? await deps.isSurfaceAlive(cur) : "unknown";
      if (liveness !== "gone") return cur; // alive/unknown: no-op, keep current state
    }
    const next = reduce(cur, event, at ?? now()); // `at`: a report that waited on disk for the daemon
    if (next !== cur) {
      store.put(next); // skip redundant write on terminal no-ops
      if (next.state !== "working" && next.state !== "stalled") { stallEpisode.delete(next.id); stallEscalated.delete(next.id); }
      if (textLessRace && next.state === "awaiting-input") {
        // Defer the push: the Stop hook's text-carrying event (reply / question / plain)
        // decides if it arrives in time; otherwise fall back below.
        const turnEvent = event;
        const timer = setTimeout(() => {
          pendingIdle.delete(turnEvent.id);
          const fresh = store.get(project, turnEvent.id);
          // No text arrived: generic CREW IDLE only if the captain is awaiting a reply.
          if (!fresh || fresh.state !== "awaiting-input" || !replyPending.delete(turnEvent.id)) return;
          firePush(deps, project, "working", fresh, { ...turnEvent, reply: true } as ControlEvent, lastCaptainTurnAt.get(fresh.id));
        }, deps.idleTextGraceMs ?? DEFAULT_IDLE_TEXT_GRACE_MS);
        timer.unref?.();
        cancelPendingIdle(event.id);
        pendingIdle.set(event.id, { timer, event });
        return next;
      }
      // The text-carrying event for a deferred turn-end decides, from the state the
      // crew was in BEFORE the text-less one moved it.
      const wasDeferred = hasText && cur.state === "awaiting-input" && cancelPendingIdle(event.id);
      if (!wasDeferred && next.state !== "awaiting-input") cancelPendingIdle(event.id);
      if (event.type === "task.turn.completed" && event.reply) replyPending.delete(next.id);
      firePush(deps, project, wasDeferred ? "working" : cur.state, next, event, lastCaptainTurnAt.get(next.id), cur);
    }
    return next;
  }

  // #466 self-heal: attempt to recover a task whose first turn never landed.
  // Called from sweep() once undeliveredMs exceeds firstTurnUndeliveredBudgetMs.
  // Debounced per-task via resendAttemptedAt. Re-fetches the record from the
  // store right before acting so a confirmation that lands concurrently (e.g.
  // the UserPromptSubmit hook) is never double-delivered — CRITICAL SAFETY.
  const elapsed = (from: number, to: number): number => (deps.awakeElapsed ? deps.awakeElapsed(from, to) : to - from);

  async function attemptFirstTurnRecovery(r: TaskRecord, undeliveredMs: number): Promise<void> {
    const lastAttempt = resendAttemptedAt.get(r.id);
    if (lastAttempt != null && elapsed(lastAttempt, now()) < firstTurnResendCooldownMs) return;
    resendAttemptedAt.set(r.id, now());

    const fresh = store.get(r.project, r.id);
    if (!fresh || fresh.firstTurnConfirmedAt) return; // already landed — idempotent no-op

    const tag = crewTag(fresh);
    const fireNotify = (message: string) => {
      if (!deps.notify) return;
      // task.warn (not task.quiet): UNDELIVERED is actionable, never informational (#1017).
      const synthEvent: ControlEvent = { type: "task.warn", id: fresh.id, message };
      try {
        const p = deps.notify({ project: fresh.project, message, record: store.get(fresh.project, fresh.id) ?? fresh, event: synthEvent });
        if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
      } catch { /* harmless: the delivery itself tells of a notice it cannot write */ }
    };

    if (!deps.resendFirstTurn) {
      // No resend capability wired (pure unit tests / non-cmux deployment) —
      // preserve the prior alert-only behavior.
      fireNotify(`⚠️ CREW UNDELIVERED ${tag}: first turn may not have landed (0 activity) — re-send the task or check the spawn.`);
      return;
    }

    let result: { delivered: boolean };
    let error: unknown;
    try { result = await deps.resendFirstTurn(fresh); }
    catch (e) { result = { delivered: false }; error = e; }

    if (result.delivered) {
      // The reducer's task.first-turn.confirmed path is itself idempotent
      // (first occurrence only — #470), so calling it here is safe even if the
      // resend's own hook confirmation raced ahead of us.
      try { await applyEvent(fresh.project, { type: "task.first-turn.confirmed", id: fresh.id }); } catch (error) { reportFault({ area: "crews", what: "a crew's first message arrived, and its record does not say so", error, project: fresh.project, task: fresh.id }); }
      fireNotify(`🔁 CREW FIRST-TURN AUTO-RESENT ${tag}: first turn had not landed after ${Math.round(undeliveredMs / 1000)}s — re-sent automatically.`);
    } else {
      reportFault({ area: "messages", what: "a crew's first message did not arrive, and sending it again failed", ...(error ? { error } : {}), project: fresh.project, task: fresh.id, first: true });
      fireNotify(`⚠️ CREW UNDELIVERED ${tag}: first turn may not have landed — auto-resend attempted but the pane wasn't ready; will retry.`);
    }
  }

  return {
    async handle(req: Req): Promise<TaskRecord | TaskRecord[]> {
      switch (req.kind) {
        case "dispatch": {
          // What the task was asked lives in the mailbox; the record keeps a title
          // and a pointer. Launchers and the cross-project notice get `full`, which
          // still carries the whole brief. Only a recorded brief is shrunk: if the
          // mailbox write failed, the record keeps the text rather than lose it.
          const briefSeq = deps.recordDispatch ? await deps.recordDispatch(req.record).catch(() => /* harmless: the brief is on the crew's record as well */ undefined) : undefined;
          const full: TaskRecord = briefSeq !== undefined ? { ...req.record, briefSeq } : req.record;
          const record: TaskRecord = briefSeq !== undefined ? { ...full, task: taskTitle(full.task) } : full;
          store.put(record);
          // #1195: a cross-project dispatch launches below exactly like a local
          // one (it used to stop here and only notify B, so nothing ever ran).
          // B's captain is told a crew was started for the origin; the origin
          // gets the report-back from firePush when the task settles.
          if (record.originProject && record.originProject !== record.project) {
            const msg = `CREW STARTED ${crewTag(record)}: dispatched by captain:${record.originProject} (${record.mode}); the result reports back to ${record.originProject} when it settles.\n${full.task}`;
            if (deps.notify) {
              try {
                const r = deps.notify({ project: record.project, message: msg, record: full, event: { type: "task.started", id: record.id } });
                if (r && typeof (r as Promise<void>).catch === "function") (r as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
              } catch { /* harmless: the delivery itself tells of a notice it cannot write */ }
            }
          }
          // A launch that throws settles the task failed. Pushed like any other
          // failure so a dispatched task still reports back to its origin (#1195).
          const launchFailed = (e: unknown) => {
            const error = e instanceof Error ? e.message : String(e);
            reportFault({ area: "crews", what: "a crew could not be launched", error: e, project: record.project, task: record.id, first: true });
            const cur = store.get(record.project, record.id) ?? record;
            const failed: TaskRecord = { ...cur, state: "failed", lastEvent: "launch-error", error };
            store.put(failed);
            firePush(deps, record.project, cur.state, failed, { type: "task.failed", id: record.id, error });
          };
          if (record.mode === "headless" && deps.launchHeadless) {
            deps.launchHeadless(full).catch(launchFailed);
            return record;
          }
          if (record.mode === "interactive" && deps.launchInteractive) {
            deps.launchInteractive(full).catch(launchFailed);
            return record;
          }
          // No launcher for this mode → fail LOUD, never silently park in
          // `submitted` (red-team #4). Interactive launcher is the deferred
          // interactive-wiring spec; until then, say so explicitly.
          const failed: TaskRecord = {
            ...record,
            state: "failed",
            lastEvent: "no-launcher",
            error:
              record.mode === "interactive"
                ? "interactive mode is not yet implemented (deferred interactive-wiring spec); use --mode headless"
                : `no launcher available for mode '${record.mode}'`,
          };
          store.put(failed);
          return failed;
        }
        case "event": {
          // #87: validate event.type at the socket boundary before touching state.
          if (!KNOWN_EVENT_TYPES.has((req.event as any).type)) {
            throw new Error(`unknown event type '${(req.event as any).type}' — not a valid ControlEvent`);
          }
          // #1177: a retried event with the same idempotency key is applied once (also while the first is in flight).
          // Keys are scoped by event type, so a `blocked` and a `done` that share a key stay two signals.
          const key = req.idempotencyKey ? appliedKeyFor(req.event.type, req.idempotencyKey) : undefined;
          const flightKey = key ? `${req.project}\0${(req.event as { id?: string }).id}\0${key}` : undefined;
          const before = key ? store.get(req.project, (req.event as { id: string }).id) : undefined;
          if (key && flightKey) {
            if (before?.appliedKeys?.includes(key)) return before;
            const inFlight = eventsInFlight.get(flightKey);
            if (inFlight) return inFlight;
          }
          const run = (async () => {
            const applied = await applyEvent(req.project, req.event, req.at);
            // An observer must never break event handling.
            try { deps.onEvent?.(applied, req.event, req.at); } catch (error) { reportFault({ area: "planner", what: "an event did not reach the task records and incidents", error, project: req.project, task: applied.id, first: true }); }
            // Only an event that moved the task consumes its key. A no-op (a `done` that lost a race, an ignored
            // session end) must stay retryable, or the retry is swallowed and CREW DONE is lost.
            if (!key || applied.state === before?.state) return applied;
            const cur = store.get(req.project, applied.id) ?? applied;
            const marked = { ...cur, appliedKeys: [...(cur.appliedKeys ?? []), key].slice(-16) };
            store.put(marked);
            return marked;
          })();
          if (flightKey) {
            eventsInFlight.set(flightKey, run);
            void run.then(() => eventsInFlight.delete(flightKey), () => /* harmless: only a cleanup; the failure goes to whoever sent the event */ eventsInFlight.delete(flightKey));
          }
          return run;
        }
        case "status": {
          const r = store.get(req.project, req.id);
          if (!r) throw new Error(`unknown task ${req.id}`);
          return r;
        }
        case "list":
          return store.list(req.project);
        case "reply": {
          const r = store.get(req.project, req.id);
          if (!r) throw new Error(`unknown task ${req.id}`);
          if (r.state !== "blocked") throw new Error(`task ${req.id} is not blocked (state=${r.state})`);
          // The captain's answer is a turn to the crew (#210 debounce key).
          lastCaptainTurnAt.set(r.id, now());
          const next = reduce(r, { type: "task.started", id: r.id }, now());
          store.put(next); // persist the transition before delivering (durable first)
          if (deps.deliverReply) await deps.deliverReply(r, req.message);
          return next;
        }
        case "gate-resolve": {
          // Find the task that owns this gate.
          const owning = deps.store.listAll().find((r) => r.gates?.some((g) => g.gateId === req.gateId));
          if (!owning || !owning.gates) throw new Error(`gate ${req.gateId} not found`);
          const updatedGates = owning.gates.map((g) =>
            g.gateId === req.gateId
              ? { ...g, state: "resolved" as const, resolvedBy: req.resolvedBy, resolution: req.payload }
              : g,
          );
          deps.store.put({ ...owning, gates: updatedGates });
          // Driver answers via the saved requestId (it tracks it per-task internally).
          if (deps.resolveInteractiveGate) await deps.resolveInteractiveGate(owning.id, req.payload);
          return { ...owning, gates: updatedGates };
        }
        case "purge": {
          const r = store.get(req.project, req.id);
          if (!r) throw new Error(`unknown task ${req.id}`);
          if (!TERMINAL_STATES.has(r.state) && !req.force) {
            throw new Error(`task ${req.id} is not terminal (state=${r.state}); use --force to purge anyway`);
          }
          store.delete(req.project, req.id);
          return r;
        }
        default: { const _exhaustive: never = req; throw new Error(`unhandled request kind`); }
      }
    },
    async sweep(): Promise<void> {
      const t = now();
      const surfaceAlive = deps.isSurfaceAlive ?? (async () => "unknown" as const);
      // #1112: post-wake grace — timer-based actions below are skipped, evidence-based reaps are not.
      const paused = deps.timersPaused?.(t) ?? false;

      // #457: Per-project overflow prune — keep only the most-recent K terminal
      // records. Bounds accumulation for short-lived sessions where many tasks
      // finish before the 7-day TTL expires.
      const projects = new Set(store.listAll().map((r) => r.project).filter((p): p is string => Boolean(p))); // #795 belt-and-braces
      for (const project of projects) {
        const terminal = store.list(project)
          .filter((r) => TERMINAL_STATES.has(r.state))
          .sort((a, b) => b.lastHeartbeat - a.lastHeartbeat);
        for (const r of terminal.slice(TERMINAL_RECORD_KEEP_PER_PROJECT)) {
          store.delete(r.project, r.id);
        }
      }

      // #466: first-turn recovery attempts fired this tick — awaited together at
      // the end so the loop below never blocks on a slow pane round-trip.
      const recoveryPromises: Promise<void>[] = [];

      // `let`: a branch that persists a marker (overtime, re-nudge) rebinds r so a
      // later store.put in this iteration cannot write the stale copy back.
      for (let r of store.listAll()) {
        // #378: GC terminal records whose last heartbeat is older than the TTL.
        if (TERMINAL_STATES.has(r.state) && t - r.lastHeartbeat > TERMINAL_RECORD_TTL_MS) {
          store.delete(r.project, r.id);
          continue;
        }

        // #649: CREW HELD-LONG nudge. Never auto-releases.
        if (r.operatorHold && !paused) {
          const threshold = (deps.takeoverNudgeHours ?? 6) * 3600000;
          const holdAge = elapsed(r.operatorHold.since, t);
          if (holdAge > threshold) {
            const timeSinceLastNudge = elapsed(r.operatorHold.lastNudgeAt ?? 0, t);
            if (timeSinceLastNudge > threshold) {
              const hrs = Math.round(holdAge / 3600000);
              const tag = crewTag(r);
              const message = `CREW HELD-LONG ${tag} — held ${hrs}h. Ask the operator whether it is still in use. Do not release it yourself.`;
              store.put({ ...r, operatorHold: { ...r.operatorHold, lastNudgeAt: t } });
              if (deps.notify) {
                try {
                  const p = deps.notify({ project: r.project, message, record: r, event: { type: "task.progress", id: r.id } as any });
                  if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
                } catch { /* harmless: the delivery itself tells of a notice it cannot write */ }
              }
            }
          }
          // Fall through: a held crew can still be GC'd (if terminal) or timeout (if not).
        }

        // #225 root-fix: terminate non-terminal tasks that exceeded the wall-clock
        // ceiling. Terminalization is the persistent dedup — a daemon restart sees
        // the cancelled record and the TERMINAL_STATES gate above blocks re-fire.
        // The volatile firedTimeout Set is removed; terminal state replaces it.
        // #629: 'blocked'/'review' (isStickyAttention) are exempt — they pause a
        // crew pending a human decision with no natural time bound (the captain
        // might not look for hours). The ceiling exists to catch a crew stuck
        // actually WORKING; applying it here cancelled a crew that had already
        // finished and was correctly waiting on `crew approve`, permanently
        // closing that path. A still-live surface keeps waiting indefinitely;
        // a dead one is still caught by the surface-gone reap right below.
        // #595: 'awaiting-input' is the same "waiting on a human" state — a
        // crew that finished a turn and is idle until the captain's next
        // instruction has no natural time bound either. Without this exemption
        // the wall-clock ceiling alone terminalized a healthy, live crew after
        // ~24h of legitimate idle waiting. REAPABLE_SURFACE_STATES already
        // covers 'awaiting-input', so a dead surface is still reaped below.
        if (!TERMINAL_STATES.has(r.state) && !isStickyAttention(r.state) && r.state !== "awaiting-input") {
          const ceiling = deps.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
          const refTime = r.workingStretchStartedAt ?? r.createdAt;
          if (!paused && elapsed(refTime, t) > ceiling) {
            const tag = crewTag(r);
            const hrs = Math.round(ceiling / 3_600_000);
            // #1112 (spec D11): check liveness first. A live interactive crew is
            // never cancelled by the clock — cancelling it refused its own done
            // signal later. "unknown" (cmux down) counts as live.
            const liveness = r.mode === "interactive" ? await surfaceAlive(r) : null;
            if (liveness === "alive" || liveness === "unknown") {
              // CREW OVERTIME: notify-only, once per working stretch (persisted).
              if (r.overtimeNotifiedFor !== refTime) {
                r = { ...r, overtimeNotifiedFor: refTime };
                store.put(r);
                const msg = `CREW OVERTIME ${tag}: working past the ${hrs}h ceiling (id: ${r.id}, state: ${r.state}) — still running, not cancelled. Check on it; close it yourself if it is stuck.`;
                const synthEvent: ControlEvent = { type: "task.overtime", id: r.id, taskTimeoutMs: ceiling };
                if (deps.notify) {
                  try {
                    const p = deps.notify({ project: r.project, message: msg, record: r, event: synthEvent });
                    if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
                  } catch { /* harmless: the delivery itself tells of a notice it cannot write */ }
                }
              }
            } else {
              const msg = `CREW TIMEOUT ${tag}: wall-clock exceeded ${hrs}h (id: ${r.id}, state: ${r.state})`;
              const synthEvent: ControlEvent = { type: "task.timeout", id: r.id, taskTimeoutMs: ceiling };
              // Terminalize first — persisted to store so any future daemon instance
              // sees a terminal record and skips it (flood-proof across restarts).
              const cancelled: TaskRecord = { ...r, ...CLEAR_TOOL_MARKERS, state: "cancelled", lastEvent: "sweep.task-timeout" };
              store.put(cancelled);
              // #457: an interactive crew whose surface is provably gone was already
              // abandoned — terminalize silently. Headless tasks always notify.
              if (deps.notify && liveness !== "gone") {
                try {
                  const p = deps.notify({ project: r.project, message: msg, record: cancelled, event: synthEvent });
                  if (p && typeof (p as Promise<void>).catch === "function") {
                    (p as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
                  }
                } catch {
                  // harmless: the delivery itself tells of a notice it cannot write
                }
              }
              continue; // #378: skip remaining sweep body — stale `r` must not clobber just-written terminal state
            }
          }
        }
        // #139 backstop: reap interactive records whose backing surface is
        // PROVABLY gone (crew session died with no terminal signal — opencode has
        // no SessionEnd hook, and a hard kill can drop claude's). This is
        // liveness-based reaping, NOT a shorter timeout: the 24h heartbeat budget
        // is untouched, so a legitimately-idle LIVE crew is never reaped (its
        // surface answers "alive" and falls through to evaluateStall → CREW IDLE).
        // "unknown" (cmux down) never reaps. cancelled is silent (not in
        // ATTENTION_STATES) — no false CREW STALLED re-emitted.
        if (r.mode === "interactive" && REAPABLE_SURFACE_STATES.has(r.state)) {
          const liveness = await surfaceAlive(r);
          if (liveness === "gone") {
            store.put({ ...r, ...CLEAR_TOOL_MARKERS, state: "cancelled", lastEvent: "sweep.surface-gone" });
            continue;
          }
        }
        // #857: a crew that STAYS blocked past the threshold gets ONE reminder —
        // explicitly the same question (not a new one) — then stays quiet for the
        // rest of the episode. Placed after the surface-gone reap so a dead
        // surface is terminalized silently instead of nudged. Skipped while the
        // operator holds the crew (#649 owns every push for a held crew).
        if (r.state === "blocked" && !r.operatorHold && !paused) {
          const threshold = deps.blockedRenudgeMs ?? DEFAULT_BLOCKED_RENUDGE_MS;
          const blockedFor = elapsed(r.lastHeartbeat, t);
          const episodeKey = r.question ?? "";
          // #997: the marker lives on the record, so a daemon restart does not remind again.
          if (blockedFor > threshold && r.blockedRenudgedFor !== episodeKey) {
            r = { ...r, blockedRenudgedFor: episodeKey };
            store.put(r);
            if (deps.notify) {
              const tag = crewTag(r);
              const mins = Math.max(1, Math.round(blockedFor / 60000));
              const message = `CREW BLOCKED REMINDER ${tag}: still blocked ~${mins}min (reminder — same question, not a new one): ${(r.question ?? "(no question)").trim()}`;
              const synthEvent: ControlEvent = { type: "task.blocked", id: r.id, reason: "renudge", question: r.question ?? "" };
              try {
                const p = deps.notify({ project: r.project, message, record: r, event: synthEvent });
                if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
              } catch { /* harmless: the delivery itself tells of a notice it cannot write */ }
            }
          }
        }
        // #466-single: An interactive crew spawned but never started stays in
        // `submitted` — no task.started hook ever fires, so the working-state
        // undelivered check below is unreachable. Recover it here too, keyed
        // off createdAt (not lastHeartbeat/heartbeatBudgetMs — see #466 self-heal
        // below) so a silently-dropped first turn is caught regardless of state.
        if (r.mode === "interactive" && r.state === "submitted" && !r.firstTurnConfirmedAt && !paused) {
          const undeliveredMs = elapsed(r.createdAt, t);
          if (undeliveredMs > firstTurnUndeliveredBudgetMs) {
            recoveryPromises.push(attemptFirstTurnRecovery(r, undeliveredMs));
            continue;
          }
        }
        // #354: evaluateStall now only stalls a HEADLESS heartbeat timeout or a
        // hung INTERACTIVE tool call (PreToolUse with no PostToolUse past the
        // tool-stall budget). A quiet interactive thinking turn no longer stalls
        // here — it is surfaced as CREW QUIET below, keeping the crew `working`.
        const idle = paused ? null : evaluateStall(r, t, undefined, undefined, elapsed);
        if (idle) {
          store.put(idle);
          // #961: an expired Monitor marker was dropped — nothing to announce.
          if (idle.state === "working") continue;
          if (idle.state === "awaiting-input") {
            // #542: evaluateStall recovered a stale pendingTool using positive
            // idle evidence (a Stop the #492 veto had deferred acting on)
            // instead of stalling — notify CREW IDLE, same as an un-vetoed
            // turn.completed would have.
            const recoveredEvent: ControlEvent = { type: "task.turn.completed", id: r.id, turnId: "watchdog-recover" };
            firePush(deps, r.project, r.state, idle, recoveredEvent, lastCaptainTurnAt.get(r.id));
            continue;
          }
          // The synth event only carries the notify payload; the reducer treats
          // it as a no-op (state already updated above). A hung-tool or expired-
          // Monitor stall carries the tool name + elapsed so the notifier renders
          // the accurate message (#594a: idle.pendingTool is already cleared by
          // the time a Monitor-only stall fires, so the two branches don't overlap).
          const synthEvent: ControlEvent = idle.pendingTool
            ? { type: "task.stalled", id: r.id, heartbeatBudgetMs: r.heartbeatBudgetMs, tool: idle.pendingTool.name, elapsedMs: elapsed(idle.pendingTool.since, t) }
            : idle.pendingMonitor
            ? { type: "task.stalled", id: r.id, heartbeatBudgetMs: r.heartbeatBudgetMs, tool: "Monitor", elapsedMs: elapsed(idle.pendingMonitor.since, t) }
            : { type: "task.stalled", id: r.id, heartbeatBudgetMs: r.heartbeatBudgetMs };
          const episodeKey = synthEvent.type === "task.stalled" ? synthEvent.tool ?? "heartbeat" : "heartbeat";
          if (stallEpisode.get(r.id) !== episodeKey) {
            stallEpisode.set(r.id, episodeKey);
            firePush(deps, r.project, r.state, idle, synthEvent, lastCaptainTurnAt.get(r.id));
          }
          continue;
        }
        // #1017 hard escalation: a crew still stalled with no tool result past the
        // hard budget surfaces exactly once (per episode) so a truly hung crew is
        // never invisible even though the first stall is informational.
        if (r.state === "stalled" && deps.notify && !stallEscalated.has(r.id) && !paused && elapsed(r.lastHeartbeat, t) > r.heartbeatBudgetMs) {
          const since = r.pendingTool?.since ?? r.pendingMonitor?.since ?? r.lastHeartbeat;
          const stalledMs = elapsed(since, t);
          if (stalledMs >= (deps.stallEscalationMs ?? DEFAULT_STALL_ESCALATION_MS)) {
            stallEscalated.add(r.id);
            const tool = r.pendingTool?.name ?? (r.pendingMonitor ? "Monitor" : undefined);
            const synthEvent: ControlEvent = { type: "task.stalled", id: r.id, heartbeatBudgetMs: r.heartbeatBudgetMs, tool, elapsedMs: stalledMs, escalated: true };
            const message = formatMessage(r, synthEvent);
            if (message) {
              try {
                const p = deps.notify({ project: r.project, message, record: r, event: synthEvent });
                if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
              } catch { /* harmless: the delivery itself tells of a notice it cannot write */ }
            }
          }
        }
        // #466 self-heal: an interactive `working` crew that has NEVER had
        // firstTurnConfirmedAt set may be sitting at an empty prompt (the crew
        // pane never actually ingested the first turn). Checked BEFORE the
        // heartbeat-driven CREW QUIET branch below and gated on createdAt, NOT
        // on heartbeat liveness — the frozen-frame root cause showed heartbeats
        // can keep flowing on a crew whose first turn never landed, which would
        // otherwise mask the drop indefinitely.
        if (r.mode === "interactive" && r.state === "working" && !r.pendingTool && !r.firstTurnConfirmedAt && !paused) {
          const undeliveredMs = elapsed(r.createdAt, t);
          if (undeliveredMs > firstTurnUndeliveredBudgetMs) {
            recoveryPromises.push(attemptFirstTurnRecovery(r, undeliveredMs));
            continue;
          }
        }
        // #354 CREW QUIET: a `working` interactive crew quiet past its heartbeat
        // budget with NO tool in flight is alive but deep-thinking (no hook fires
        // during pure model thinking). Surface a distinct, non-alarming nudge —
        // NOT 'awaiting-input' (the turn never ended; real CREW IDLE comes only
        // from the Stop hook). State stays `working`; notify once per episode.
        // Only reachable once firstTurnConfirmedAt is set — the undelivered
        // check above owns the !firstTurnConfirmedAt case.
        if (r.mode === "interactive" && r.state === "working" && !r.pendingTool && r.firstTurnConfirmedAt) {
          const liveness = r.attempts.at(-1)?.lastHeartbeatAt ?? r.lastHeartbeat;
          const quiet = elapsed(liveness, t);
          if (quiet > r.heartbeatBudgetMs) {
            if (deps.notify && !paused && quietNotifiedAt.get(r.id) !== liveness) {
              quietNotifiedAt.set(r.id, liveness);
              const tag = crewTag(r);
              const synthEvent: ControlEvent = { type: "task.quiet", id: r.id, quietMs: quiet };
              const mins = Math.max(1, Math.round(quiet / 60000));
              const message = `CREW QUIET ${tag}: working ~${mins}min with no tool activity — likely deep thinking (no reply expected yet).`;
              try {
                const p = deps.notify({ project: r.project, message, record: r, event: synthEvent });
                if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => { /* harmless: the delivery itself tells of a notice it cannot write */ });
              } catch { /* harmless: the delivery itself tells of a notice it cannot write */ }
            }
            continue;
          }
        }
        // Activity resumed (or never went quiet) → drop any QUIET debounce marker
        // so the next genuine quiet episode notifies again, and avoid map growth.
        if (quietNotifiedAt.has(r.id)) quietNotifiedAt.delete(r.id);
        const recovered = recoverStall(r, t);
        // recoverStall does NOT check heartbeat freshness — guard per its contract
        if (recovered && t - r.lastHeartbeat <= r.heartbeatBudgetMs) store.put(recovered);
      }
      // #466: wait for this tick's first-turn recovery attempts. They ran
      // independently (not serialized in the loop above), so this only adds
      // the latency of the slowest single attempt, not their sum.
      await Promise.all(recoveryPromises);
    },
    async reconcile(): Promise<void> {
      const alive = deps.isPidAlive ?? (() => true);
      const surfaceAlive = deps.isSurfaceAlive ?? (async () => "unknown" as const);
      for (const r of store.listAll()) {
        if (r.state !== "working" && r.state !== "submitted") continue;
        if (r.mode === "headless") {
          if (r.pid != null && alive(r.pid)) continue; // still running, keep watching
          if (deps.isHeadlessInFlight?.(r.id)) continue; // #259: launch in-flight, pid not yet set
          const failed: TaskRecord = {
            ...r, ...CLEAR_TOOL_MARKERS, state: "failed", lastEvent: "reconcile",
            error: "orphaned by daemon restart; exit unobserved (conservative fail)",
          };
          store.put(failed);
          const synthEvent: ControlEvent = {
            type: "task.failed",
            id: r.id,
            error: failed.error ?? "reconcile",
          };
          firePush(deps, r.project, r.state, failed, synthEvent, lastCaptainTurnAt.get(r.id));
        } else {
          // #139: an interactive crew's cmux pane SURVIVES a daemon bounce, so a
          // live crew must stay 'working' for the reattach loop to re-subscribe
          // it. The old unconditional → 'stalled' both false-stalled live crews
          // AND fired CREW STALLED on every restart. Reap ONLY when the surface
          // is provably gone; alive/unknown stay working (sweep re-checks later).
          const liveness = await surfaceAlive(r);
          if (liveness === "gone") {
            store.put({ ...r, ...CLEAR_TOOL_MARKERS, state: "cancelled", lastEvent: "reconcile.surface-gone" });
            // silent — the crew is gone; no alarming push (consistent with close).
          }
        }
      }
    },
  };
}

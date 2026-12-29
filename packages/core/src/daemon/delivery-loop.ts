// src/control/daemon/delivery.ts
// Mailbox notification + daemon-direct captain delivery loop (#332).
import { appendToMailbox, appendCaptainMessage, readUndelivered, readCursor, writeCursor, readFromCursor, readMailboxEntry, type MailboxEntry } from "../mailbox.js";
import { statSync } from "node:fs";
import { recordReceipt, foldReceipts, offerVerdict, readGeneration, setGeneration, startupHold, captainBusy as isCaptainBusy, REOFFER_AFTER_MS, STARTUP_HOLD_MS } from "../receipts.js";
import { CaptainDelivery, deliverable, type CaptainDeliveryStats, type DeliverDeferReason } from "../delivery/captain-delivery.js";
import { DeferDelivery, SubmitUnconfirmed } from "../delivery/defer-delivery.js";
import { reportFault, TERMINAL_STATES, loadProjectOverride, resolveCaptainCrewTier, findTitled, slotRole, targetTitles, workspaceTitle, type CrewTier, type SlotRole } from "@squadrant/shared";
import { loadConfigOrLastGood } from "../daemon-config.js";
import { captainPaneAllows, isAddressedTurnEnd, isInformational, InformationalDigest } from "./captain-noise.js";
import { crewTag } from "./reduce.js";
import { STALE_THRESHOLD_MS } from "./interactive-probe.js";
import { coalesceBacklog } from "./backlog-coalesce.js";
import { deriveCaptainState } from "../liveness.js";
import { deliverToCaptain } from "../captain-channel.js";
import { frameEntry } from "../squadrant-message.js";
import { readCaptainAddress, writeCaptainAddress, type CaptainAddress } from "../captain-record.js";
import { listSessions, newestSessionInDirectory, discoverLiveOpencodeServer } from "../opencode-session.js";
import type { DeliveryOutcome, LateReceipt } from "../control-channel.js";
import type { TaskRecord, ControlEvent, RuntimeLivenessRecord, LivenessEntry } from "@squadrant/shared";
import type { PaneRef } from "@squadrant/shared";
import type { Store } from "../store.js";
import type { DaemonSurfaceDriver } from "../interfaces.js";
import type { DaemonContext } from "./context.js";
import { offerSubmit } from "../plugin-control/submit.js";
import { moduleInputDefer } from "../plugin-control/input-defer.js";
import type { LivenessRegistry } from "./liveness-registry.js";

const CURSOR_SUBSCRIBER = "captain";

/**
 * #1209: how long a captain whose old session is gone may have a live peer socket and still no SessionStart before the
 * backlog goes out anyway. Claude binds the socket before its SessionStart hooks finish (they can take seconds), and
 * the launch prompt is the first turn only if nothing is delivered in that gap.
 */
export const SESSION_START_GRACE_MS = 30_000;

/**
 * #1266: how long after a held send the same message is offered again: 5 min (Claude Code drops an unanswered hold
 * after that by default, and does not always say so), then doubling up to the cap. Each offer is a new approval prompt.
 */
export const HELD_REOFFER_MS = 5 * 60_000;
export const HELD_REOFFER_CAP_MS = 30 * 60_000;
/** Nothing was sent (a moved session with no running process), so trying again adds no prompt. */
export const HELD_UNSENT_RETRY_MS = 30_000;
/** A hold younger than this raises no alert: one taken while a session starts clears by itself. */
export const HELD_ALERT_MS = 30_000;
/** #1266: the slowest retry while the captain is stopped or gone. Its next SessionStart ends the wait at once. */
export const DOWN_RETRY_CAP_MS = 30 * 60_000;

/** A message waiting at the recipient's approval prompt; the project's later messages wait behind it. */
interface Hold {
  seq: number; reason: string; since: number; retryAt: number; offers: number; session: string;
  msgIds: string[]; alerted: boolean; settled?: "delivered" | "denied";
}

// Must-deliver event kinds that bypass the stale-skip path (#474 D1).
// Includes terminal transitions (done/failed/cancelled), task.blocked, task.timeout (a silent
// reaper cancel must always reach the captain, #1112), task.overtime (D11's replacement for
// cancelling a live crew, #1112), AND task.review:
// a dropped task.blocked leaves the captain waiting forever on a crew question, and a
// dropped task.review leaves the crew waiting forever on the captain's diff review (#1073).
// Coalescing (#890) still skips a review superseded by a later review/terminal event.
const TERMINAL_KINDS = new Set(["task.done", "task.failed", "task.cancelled", "task.blocked", "task.review", "task.timeout", "task.overtime"]);

// #714: the DELIVERY STUCK alert must name the reason that actually fired —
// a binary modal-vs-everything-else text sent the operator hunting for a draft
// that never existed (the 2026-08-22 no-box jam pointed at an input box when
// the real cause was a destroyed surface). One distinct sentence per reason;
// "stable"/"unknown" have no operator action of their own, so they keep the
// generic retry-assurance wording.
export const STUCK_ALERT_TEXT: Record<DeliverDeferReason, (n: number, role?: SlotRole) => string> = {
  "no-box": (n, role = "captain") =>
    `⚠️ DELIVERY STUCK: your ${role} pane's input box could not be confirmed visible (an overlay, menu, or scrolled view may be covering it) and has blocked pending notification(s) for ${n}+ retries. This keeps retrying safely and will deliver automatically once the input box is visible again.`,
  modal: (n, role = "captain") =>
    `⚠️ DELIVERY STUCK: a modal question is open in your ${role} pane and has blocked pending notification(s) for ${n}+ retries. This keeps retrying safely and will deliver automatically once you answer or dismiss it.`,
  draft: (n) =>
    `⚠️ DELIVERY STUCK: an in-progress draft (or ghost text) in your input box has blocked pending notification(s) for ${n}+ retries. Your input is never touched — this keeps retrying safely and will deliver automatically once you submit or clear it.`,
  "probe-failed": (n, role = "captain") =>
    `⚠️ DELIVERY STUCK: reading your ${role} pane failed (stale/dead surface reference or cmux unavailable) and has blocked pending notification(s) for ${n}+ retries. Delivery re-resolves the pane automatically; if this persists after a restart, bounce the daemon to refresh its surface references.`,
  "no-channel": (n, role = "captain") =>
    `⚠️ ${role.toUpperCase()} NOT DELIVERABLE: this project's ${role} has no control channel (missing launch record, or a manually opened session). Crew notifications are queued and not lost, but cannot be delivered until the ${role} is launched by squadrant. Run \`squadrant launch <project>\` — a manually opened \`opencode -c\` cannot receive lifecycle notifications. (blocked for ${n}+ retries)`,
  stable: (n) =>
    `⚠️ DELIVERY STUCK: pending notification(s) have been blocked for ${n}+ retries. This keeps retrying safely and will deliver automatically once the blocker clears.`,
  held: (n, role = "captain") =>
    `⚠️ DELIVERY STUCK: ${n} squadrant message(s) are held for your approval in the ${role}'s session and have NOT been delivered. Answer the prompt there; squadrant never approves for you.`,
  down: (_n, role = "captain") =>
    `⚠️ DELIVERY STUCK: your ${role} is not running. Its messages wait and none is lost; they are delivered as soon as it runs again (\`squadrant launch <project>\`).`,
  unknown: (n) =>
    `⚠️ DELIVERY STUCK: pending notification(s) have been blocked for ${n}+ retries. This keeps retrying safely and will deliver automatically once the blocker clears.`,
};

/**
 * #1177: does this handoff already count as an ack? claude acks through its UserPromptSubmit hook (the prompt
 * carries the entry's `seq:`), so only a peer-socket handoff with a receipt (`confirmed: true`) acks at once — or one
 * to a session that was moved to the background: squadrant's captain hooks do not act there, so nothing else would ack it (#1266).
 * A `held` message is not handed over at all; the loop keeps it (see Hold).
 * Every other agent has no such hook — the channel's own accept (opencode's HTTP 204) or the pane submit
 * confirmation is its ack. Legacy callers with no agent resolver keep the pre-receipt behaviour (acked).
 */
export function ackedOnHandoff(agent: string | undefined, outcome?: DeliveryOutcome): boolean {
  if (agent !== "claude") return true;
  if (outcome?.status !== "accepted" && outcome?.status !== "queued") return false;
  return outcome.moved !== undefined || (outcome.status === "accepted" && outcome.confirmed === true);
}

/** Pure: find the captain surface by title in a surface list (#332). Several titles: the first that matches wins. */
export function discoverCaptainSurface(surfaces: PaneRef[], captainTitle: string | readonly string[]): PaneRef | null {
  return findTitled(surfaces, captainTitle, (s) => s.title) ?? null;
}

/**
 * Re-resolve an opencode captain's address (#861). Discovers the live server
 * for this captain FIRST — by its own recorded session id, else by directory
 * cwd — then picks the newest session in the directory on THAT port via
 * `newestSessionInDirectory`. A live server's own reported `sessionId` can be
 * absent (found only by directory match) or itself stale, so it is never
 * trusted directly — only `newestSessionInDirectory` against the live port
 * decides which session is current. Trusting a bare `live.sessionId` (or
 * silently keeping the old recorded one) is exactly how #861 stayed wrong
 * forever after a relaunch.
 *
 * Returns null when there is nothing to change: no live server was found AND
 * the recorded port/session already match what re-resolution would pick.
 */
async function reresolveOpencodeAddress(
  rec: CaptainAddress,
): Promise<{ port: number; sessionId: string } | null> {
  const live = discoverLiveOpencodeServer({ directory: rec.directory, sessionId: rec.sessionId });
  const port = live?.port ?? rec.port;
  if (port === undefined) return null;
  const newest = newestSessionInDirectory(
    await listSessions(port), rec.directory, Date.parse(rec.launchedAt),
  );
  const sessionId = newest ?? live?.sessionId ?? rec.sessionId;
  if (!sessionId || (port === rec.port && sessionId === rec.sessionId)) return null;
  return { port, sessionId };
}

/**
 * Verify that a recorded opencode captain address is still fresh, and correct
 * captain.json when it isn't. Called from the delivery-FAILURE branch
 * (#786/#797: heal, then retry against the refreshed address) — a fresh
 * `squadrant launch` writes its own record synchronously (#861), so a failed
 * delivery against a stale one is what this heals.
 *
 * `reresolveOpencodeAddress` awaits network I/O, so a concurrent relaunch can
 * land a brand-new captain.json (new `launchedAt`) while this was resolving.
 * Compare-and-swap on `launchedAt`, re-read right before writing: if it no
 * longer matches the record this heal started from, a newer launch already
 * won the race and this write must be dropped, never merged over it (#861).
 * Returns true when the record was corrected.
 */
async function healStaleOpencodeAddress(
  stateRoot: string, project: string, log: (m: string) => void, logPrefix: string,
): Promise<boolean> {
  const rec = readCaptainAddress(stateRoot, project);
  if (!rec) return false;
  const resolved = await reresolveOpencodeAddress(rec);
  if (!resolved) return false;
  const current = readCaptainAddress(stateRoot, project);
  if (!current || current.launchedAt !== rec.launchedAt) {
    log(`captain-channel ${project}: skipped stale-address heal — a newer launch record won the race`);
    return false;
  }
  writeCaptainAddress(stateRoot, project, { ...current, port: resolved.port, sessionId: resolved.sessionId });
  log(`captain-channel ${project}: ${logPrefix} → port ${resolved.port}`);
  return true;
}

/**
 * Reap a stopped project's orphaned crews (#324). When the user closes the
 * captain workspace, its crew panes die with it — every non-terminal
 * interactive crew is orphaned. Terminalize them to 'cancelled' with a distinct
 * `captain-stopped` marker (traceable; not a fault). Silent: no push fires (the
 * captain that would receive it is gone). Returns the count reaped.
 *
 * Headless crews are excluded — they run as detached processes, not panes in the
 * captain's workspace, and are reconciled by their own pid liveness instead.
 *
 * #595: the caller only knows the CAPTAIN reads as stopped/gone — #697 showed
 * that liveness signal can false-positive on a captain that is still very much
 * alive and working. That is not proof the crew's own pane is gone too, so
 * this must never cancel on captain-liveness alone: only a crew whose own
 * surface is confirmed 'gone' is reaped. 'alive'/'unknown' (cmux down,
 * transient) fail safe and are left running — the invariant this issue exists
 * to restore is that a task record must never go terminal while its crew
 * surface is alive.
 */
export async function reapOrphanedCrews(
  store: Pick<Store, "list" | "put">,
  project: string,
  isSurfaceAlive: (rec: TaskRecord) => Promise<"alive" | "gone" | "unknown">,
): Promise<number> {
  let reaped = 0;
  for (const r of store.list(project)) {
    if (TERMINAL_STATES.has(r.state)) continue;
    if (r.mode !== "interactive") continue;
    const liveness = await isSurfaceAlive(r);
    if (liveness !== "gone") continue;
    store.put({ ...r, state: "cancelled", lastEvent: "captain-stopped" });
    reaped++;
  }
  return reaped;
}

export interface LivenessTickDeps {
  registry: LivenessRegistry;
  liveness: () => Promise<RuntimeLivenessRecord[]>;
  isPidAlive: (pid: number) => boolean;
  now: () => number;
  /** Reap a stopped/gone captain's orphaned crews (#324 — fold-in of the old
   *  streak-triggered reap, now driven by the registry). Optional so pure
   *  liveness-only callers can omit it. Idempotent (already-terminal crews are
   *  skipped), so calling it every tick for a non-alive captain is safe. */
  reap?: (project: string) => number | Promise<number>;
  /** One grep-able line per applied/transitioned record (§4.4): `[role/source]
   *  project pid=… → state`. Optional so pure liveness-only callers can omit it. */
  log?: (msg: string) => void;
}

function logEntry(log: ((msg: string) => void) | undefined, project: string, e: LivenessEntry | undefined): void {
  if (!log || !e) return;
  log(`[${e.role}/${e.source}] ${project} pid=${e.pid} → ${deriveCaptainState(e)}`);
}

/** One reconcile+floor pass over captain records. Runtime snapshot is authoritative;
 *  the pid floor arbitrates liveness; a captain absent from the snapshot is marked
 *  cleanly-closed (stopped) but NOT dropped. */
export async function runLivenessTick(deps: LivenessTickDeps): Promise<void> {
  const now = deps.now();
  let records: RuntimeLivenessRecord[] = [];
  try { records = await deps.liveness(); } catch { /* harmless: the runtime is not reached; what is known stays as it is */ return; } // runtime unreachable → leave registry as-is
  const seen = new Set<string>();

  // #565: cmux's own store can degrade a session's launchCommand (observed live:
  // a crash/reattach left it as bare `["claude"]`, no --append-system-prompt-file)
  // so the record reads role:"unknown" even though it's the exact same session
  // already confirmed as this project's captain. SessionId identity outranks a
  // degraded launchCommand classification — restore "captain" for any record
  // whose sessionId matches an already-known captain for that project.
  const knownCaptainSessions = new Map<string, string>(); // sessionId → project
  for (const e of deps.registry.all()) {
    if (e.role === "captain") knownCaptainSessions.set(e.sessionId, e.project);
  }

  // #527: multiple cmux sessions can share a cwd, producing duplicate project
  // entries. Group by project and pick one winner to avoid last-write-wins
  // collision (dead pid overwriting live).
  const byProject = new Map<string, RuntimeLivenessRecord[]>();
  for (const r of records) {
    const role = r.role === "captain" || knownCaptainSessions.get(r.sessionId) === r.project
      ? "captain" : r.role;
    if (role !== "captain") continue;
    let arr = byProject.get(r.project);
    if (!arr) { arr = []; byProject.set(r.project, arr); }
    arr.push(r);
  }

  // A record that carries its own floor verdict (the activity tracker: pid + start time) wins over a bare
  // kill(pid,0), which reads a reused pid as alive.
  const alive = (r: RuntimeLivenessRecord): boolean => r.pidAlive ?? deps.isPidAlive(r.pid!);
  for (const [project, recs] of byProject) {
    seen.add(project);
    // Prefer pidAlive===true (or pid:null hibernated), then first in order.
    const winner = recs.find(r => r.pid == null || alive(r)) ?? recs[0];
    const entry: LivenessEntry = {
      project, role: "captain", pid: winner.pid, sessionId: winner.sessionId,
      startedAt: now, lastState: "start", lastSeenAt: now,
      pidAlive: winner.pid != null ? alive(winner) : true,
      source: winner.source ?? "runtime",
    };
    // Preserve original startedAt if we already knew this captain (avoid churn):
    const prev = deps.registry.get(project);
    if (prev && prev.lastState === "start") entry.startedAt = prev.startedAt;
    // #732: only log on a state transition (or first observation, where
    // prev is undefined → deriveCaptainState returns "unknown") — otherwise a
    // dead-but-still-listed captain re-logs its "gone" line every tick forever.
    const prevState = deriveCaptainState(prev);
    deps.registry.apply(entry);
    if (winner.pid != null) deps.registry.setPidAlive(project, alive(winner), now);
    const updated = deps.registry.get(project);
    if (deriveCaptainState(updated) !== prevState) logEntry(deps.log, project, updated);
  }

  // Captains we knew but the snapshot no longer lists → clean close — but ONLY
  // with positive evidence the pid is actually dead (#565). Absence from a
  // single snapshot read is not proof of death (a store-file parsing glitch,
  // a degraded record, a transient cmux hiccup); inferring "ended" from
  // absence alone silently and permanently pauses delivery for a captain that
  // is still running. When the tracked pid can't be confirmed dead (still
  // alive, or unknown/null), leave the entry alone.
  for (const e of deps.registry.all()) {
    if (e.role !== "captain" || e.lastState !== "start" || seen.has(e.project)) continue;
    if (e.pid == null || deps.isPidAlive(e.pid)) {
      deps.log?.(`[${e.role}/runtime] ${e.project} pid=${e.pid} missing from snapshot but not confirmed dead — leaving alive`);
      continue;
    }
    deps.registry.markEnded(e.project, now);
    logEntry(deps.log, e.project, deps.registry.get(e.project));
  }

  // Reap orphaned crews for any captain the registry now considers stopped
  // (clean close) or gone (crash).
  if (deps.reap) {
    for (const e of deps.registry.all()) {
      if (e.role !== "captain") continue;
      const state = deriveCaptainState(e);
      if (state === "stopped" || state === "gone") await deps.reap(e.project);
    }
  }
}

export interface DeliveryResult {
  defaultNotify: (args: { project: string; message: string; record: TaskRecord; event: ControlEvent }) => Promise<void>;
  /** Guarded delivery tick — undefined when daemon-direct mode is OFF. */
  deliveryTick: (() => Promise<void>) | undefined;
  /** Read-only per-project deferral stats (B1). undefined when daemon-direct mode is OFF,
   *  or when the project has no CaptainDelivery instance yet (no delivery attempted). */
  deliveryStats: (project: string) => CaptainDeliveryStats | undefined;
  /** #589: the single most-deferred in-flight delivery across all projects right
   *  now, if any — embedded in the exit marker so a SIGTERM mid-jam is
   *  diagnosable (which project/seq/deferCount was stuck when the daemon died). */
  inFlightDelivery: () => { project: string; seq: number; deferCount: number } | null;
}

export function createDelivery(
  ctx: DaemonContext,
  daemonCmux: DaemonSurfaceDriver | undefined,
  /** #595: crew surface liveness probe, used to gate reapOrphanedCrews so a
   *  captain that merely reads as stopped/gone never terminalizes a crew whose
   *  own pane is still alive. Defaults to always-"unknown" (never reap) so
   *  callers that don't wire a real probe (tests) get the safe, inert default
   *  rather than the old unconditional-reap behavior. */
  isSurfaceAlive?: (rec: TaskRecord) => Promise<"alive" | "gone" | "unknown">,
): DeliveryResult {
  const { stateRoot, store, log, livenessRegistry, isPidAlive, opts, telegramBridge } = ctx;
  const surfaceProbe = isSurfaceAlive ?? (async () => "unknown" as const);
  // Default to a no-op so tests that construct a bare ctx object (not via
  // buildContext) don't need to inject this. squadrantd.ts always overrides
  // ctx.notifyFault with the real one in production (see context.ts).
  const notifyFault = ctx.notifyFault ?? (() => {});

  // #1017: captain-pane crew tier (per-project override, default alert_only) and
  // the per-crew digest for informational events under tier `all`.
  const captainCrewTier: (project: string) => CrewTier =
    opts.captainCrewTier ?? ((project) => resolveCaptainCrewTier(loadProjectOverride(project)));
  const digest = new InformationalDigest((key, message) => {
    const sep = key.indexOf(":");
    const project = key.slice(0, sep);
    const record = store.get(project, key.slice(sep + 1));
    if (!record || TERMINAL_STATES.has(record.state)) return; // stale: the crew has since finished
    void appendEntry({ project, message, record, event: { type: "task.quiet", id: record.id, quietMs: 0 } });
  }, opts.captainDigestWindowMs ?? 60_000);

  // ── Default push-notification wiring (mailbox-injector spec) ─────────────
  const defaultNotify = async (args: {
    project: string;
    message: string;
    record: TaskRecord;
    event: ControlEvent;
  }): Promise<void> => {
    // #594b: firePush decides to notify off a TaskRecord snapshot captured
    // synchronously at the state transition, but this mailbox write is
    // awaited I/O — a concurrent `crew close` (task.cancelled) can land on the
    // daemon's store in that gap and terminalize the SAME task. The reducer's
    // own terminal-absorb guard can't help here (the close is a separate,
    // later applyEvent call; this notify was already decided before it ran).
    // Re-check the daemon's own CURRENT record right before writing: if the
    // crew has since reached a terminal state different from what we're about
    // to announce, the notification is stale — the crew is gone — so drop it
    // rather than deliver e.g. "CREW IDLE" for a task that's already closed.
    // A terminal notification (CREW DONE/FAILED) always matches its own fresh
    // state and is unaffected; a missing record (e.g. purged) fails open.
    const fresh = store.get(args.project, args.record.id);
    if (fresh && TERMINAL_STATES.has(fresh.state) && fresh.state !== args.record.state) {
      return;
    }
    // #1017: same CrewTier model as Telegram. Informational events (plain idle,
    // first stall, quiet) take no captain turn by default; under tier `all` they
    // coalesce into one digest per crew. Actionable events flush that crew's
    // pending digest first (order preserved) and are delivered unchanged.
    const tier = captainCrewTier(args.project);
    if (!captainPaneAllows(tier, args.event)) return;
    const digestKey = `${args.project}:${args.record.id}`;
    if (tier === "all" && isInformational(args.event)) {
      digest.push(digestKey, crewTag(args.record), args.event, args.message);
      return;
    }
    digest.flush(digestKey);
    await appendEntry(args);
  };
  const appendEntry = async (args: { project: string; message: string; record: TaskRecord; event: ControlEvent }): Promise<void> => {
    try {
      const seq = await appendToMailbox({
        stateRoot,
        project: args.project,
        taskRecord: args.record,
        event: args.event,
        // Persist the daemon-rendered message (#214/#210): delivered verbatim
        // rather than re-derived from the raw event (which drifted).
        message: args.message,
      });
      // #1030: pointer to the crew's own words (reply or BLOCKED question), never the text.
      if (isAddressedTurnEnd(args.event) || args.event.type === "task.blocked") {
        const cur = store.get(args.project, args.record.id);
        if (cur) store.put({ ...cur, lastReplySeq: seq });
      }
    } catch (e) {
      log(`mailbox append failed project=${args.project}: ${(e as Error).message}`);
      reportFault({ area: "messages", what: "a message for the captain could not be written", error: e, project: args.project, task: args.record.id, first: true }, { stateRoot });
    }
  };

  // ── Daemon-direct delivery loop ───────────────────────────────────────────
  if (!daemonCmux) {
    return { defaultNotify, deliveryTick: undefined, deliveryStats: () => undefined, inFlightDelivery: () => null };
  }

  const cmux = daemonCmux;
  // Read once at boot: delivery.* is listed in DAEMON_CACHED_PREFIXES, so `config set` restarts the daemon (#1224).
  const cfg = loadConfigOrLastGood();
  const deliveries = new Map<string, CaptainDelivery>();
  // #1266: messages held for approval, and the moves to the background already reported, per project.
  const holds = new Map<string, Hold>();
  const moveReported = new Map<string, string>();
  // #1266: the entries that waited behind a message held when this daemon started; waiting does not make them stale.
  const spared = new Map<string, number>();
  const isDown = (project: string): boolean => {
    // Only a Claude captain reports its end; another agent's record here can be an old Claude captain's.
    if ((ctx.captainAgentFor?.(project) ?? "claude") !== "claude") return false;
    const state = deriveCaptainState(livenessRegistry.get(project));
    return state === "stopped" || state === "gone";
  };
  const deliveryStats = (project: string): CaptainDeliveryStats | undefined => {
    const hold = holds.get(project);
    if (hold) return { maxDeferCount: hold.offers, stuck: Date.now() - hold.since >= HELD_ALERT_MS, reason: "held" };
    const s = deliveries.get(project)?.stats();
    if (!s) return s;
    if (s.stuck && isDown(project)) return { ...s, reason: "down" };
    // #786: no-channel is not a UI condition — nothing the operator does in the
    // pane can clear it, so it reads as stuck from the FIRST defer (the alert and
    // the health row both act on this within seconds, not after maxDefers).
    return s.reason === "no-channel" ? { ...s, stuck: true } : s;
  };
  // #589: last-known deferred entry per project, for the exit-marker snapshot.
  // Cleared on delivery; set/updated whenever a defer happens.
  const lastDeferred = new Map<string, { seq: number; deferCount: number }>();
  const inFlightDelivery = (): { project: string; seq: number; deferCount: number } | null => {
    let worst: { project: string; seq: number; deferCount: number } | null = null;
    for (const [project, v] of lastDeferred) {
      if (!worst || v.deferCount > worst.deferCount) worst = { project, ...v };
    }
    return worst;
  };
  // #590: once a project's delivery is stuck (deferCount ≥ maxDefers), skip
  // whole-project attempts on an exponentially growing cadence (capped 60s)
  // instead of retrying every 1s tick forever — cuts churn without ever
  // dropping the message (the cursor never advances past a deferred entry, so
  // it still delivers the moment the blocker clears).
  // `mark` (#1266) names the captain session it was taken against: another one ends the wait.
  const projectBackoff = new Map<string, { nextAttemptAt: number; streak: number; mark: string }>();
  /** The captain session and its last start: a relaunch can keep the session id. */
  const sessionMark = async (project: string): Promise<string> => {
    const g = await readGeneration(stateRoot, project);
    return `${g?.generation} ${g?.startedAt}`;
  };
  const captainMark = async (project: string): Promise<string> => `${isDown(project)} ${await sessionMark(project)}`;
  // #579/#484: deferring forever behind an actively-changing draft is the
  // correct, SAFE behaviour — but safe-and-silent is #560's disease. Track
  // which projects we've already alerted on for the CURRENT stall episode so
  // the alert fires exactly once per episode (edge-triggered, mirrors the
  // #354 quietNotifiedAt / #492 anti-flood pattern), not once per poll. Clears
  // when stats().stuck drops back to false, re-arming for a later episode.
  const stuckNotified = new Set<string>();
  // Captured once at delivery-loop setup. Entries older than
  // sessionStartMs - STALE_THRESHOLD_MS are silently acked (cursor advanced)
  // without delivery. This stops a fresh/empty cursor from re-delivering the
  // entire historical backlog.
  const sessionStartMs = Date.now();
  // #890: last seq per project whose stale-* outcome was logged — a deferred
  // stale head used to re-log on every retry (~1/s), flooding the log for hours.
  const lastStaleLogged = new Map<string, number>();
  // #1209: first-turn gate state, per project — what was last logged, and when a live socket first lacked a session.
  const startupGateLogged = new Map<string, string>();
  const sessionWaitSince = new Map<string, number>();
  const logGateOnce = (project: string, state: string, line: string): void => {
    if (startupGateLogged.get(project) === state) return;
    startupGateLogged.set(project, state);
    log(line);
  };
  /**
   * #1209: true while the captain's launch prompt must be its first turn. Two parts, both bounded and never dropping:
   * (1) the old session is gone and the new one has opened its peer socket but not yet reported SessionStart, and
   * (2) the new session is in its startup turn (SessionStart seen, first Stop not yet). The entries stay on the mailbox.
   */
  const captainStartingUp = async (project: string): Promise<boolean> => {
    if (ctx.captainAgentFor?.(project) !== "claude") return false;
    const now = Date.now();
    // (a) A live captain peer socket whose session has not reported SessionStart for the current generation: no
    // generation yet (first launch), or the socket was created after the last recorded SessionStart (a new or resumed
    // session whose hooks are still running). Independent of any earlier session or tracker state, so it also holds
    // right after a daemon restart.
    const host = ctx.captainRestartHost;
    let sock: string | undefined;
    // The command workspace is no captain (its name is no socket filename): nothing to gate there.
    try { sock = project === cfg.commandName ? undefined : host?.captainSocket(project); } catch { /* harmless: without its socket it counts as started */ sock = undefined; }
    if (host && sock && await host.socketLive(sock)) {
      const g = await readGeneration(stateRoot, project);
      let born: number | undefined;
      try { born = statSync(sock).birthtimeMs; } catch { /* harmless: unreadable: treat the socket as established */ }
      const started = g ? (g.startedAt ?? Date.parse(g.since)) : undefined;
      if (!g || (born !== undefined && Number.isFinite(started) && born > started!)) {
        const since = sessionWaitSince.get(project) ?? now;
        sessionWaitSince.set(project, since);
        if (now - since < SESSION_START_GRACE_MS) {
          logGateOnce(project, "await-session", `delivery project=${project}: held — captain socket is up but its session has not reported SessionStart`);
          return true;
        }
        logGateOnce(project, "await-session-lapsed", `delivery project=${project}: captain socket up ${Math.round((now - since) / 1000)}s with no SessionStart — delivering`);
        return false;
      }
    }
    sessionWaitSince.delete(project);
    const hold = startupHold(await readGeneration(stateRoot, project), now);
    if (hold === "held") {
      logGateOnce(project, "startup", `delivery project=${project}: held until the captain's first turn (its launch prompt) ends`);
      return true;
    }
    if (hold === "lapsed") {
      logGateOnce(project, "startup-lapsed", `delivery project=${project}: first turn did not end within ${STARTUP_HOLD_MS / 1000}s — delivering`);
      return false;
    }
    startupGateLogged.delete(project);
    return false;
  };

  // #1266: a person answered the approval prompt. The next pass settles the entry.
  const onLateReceipt = (r: LateReceipt): void => {
    if (r.status !== "delivered" && r.status !== "denied") return; // an expired hold is offered again on the timer
    for (const h of holds.values()) if (h.msgIds.includes(r.msgId)) h.settled = r.status;
  };
  const tellOperator = (project: string, text: string): void => {
    Promise.resolve(notifyFault(project, text)).catch((e) => log(`delivery alert failed project=${project}: ${(e as Error).message}`));
    telegramBridge?.pushRaw(project, text);
  };
  const noteHeld = async (project: string, seq: number, o: Extract<DeliveryOutcome, { status: "held" }>): Promise<void> => {
    const prev = holds.get(project);
    const same = prev?.seq === seq ? prev : undefined;
    const now = Date.now();
    const offers = (same?.offers ?? 0) + 1;
    const wait = o.msgId ? Math.min(HELD_REOFFER_CAP_MS, HELD_REOFFER_MS * 2 ** (offers - 1)) : HELD_UNSENT_RETRY_MS;
    holds.set(project, {
      seq, reason: o.reason, since: same?.since ?? now, retryAt: now + wait, offers, session: await sessionMark(project),
      msgIds: [...(same?.msgIds ?? []), ...(o.msgId ? [o.msgId] : [])], alerted: same?.alerted ?? false,
    });
    // On disk, so that a daemon restart does not take the entry for a stale one.
    if (offers === 1) await recordReceipt({ stateRoot, project, seq, stage: "held" });
    if (offers === 1 || o.msgId) log(`delivery seq=${seq} outcome=held project=${project} offer=${offers} — not delivered, offered again in ${Math.round(wait / 1000)}s unless it is approved`);
  };
  /**
   * #1266: does a held message still keep this project's queue waiting? It ends when a person answered (the late
   * receipt, or the captain's own hook acked the entry), when another captain session started, or when it is time to
   * offer the message again. Nothing here approves it, and it is never typed into the pane instead.
   */
  const stillHeld = async (project: string): Promise<boolean> => {
    const h = holds.get(project);
    if (!h) return false;
    const gen = (await readGeneration(stateRoot, project))?.generation ?? null;
    const stage = (await foldReceipts(stateRoot, project)).get(h.seq)?.stage;
    if (h.settled === "delivered" && stage !== "acked") {
      await recordReceipt({ stateRoot, project, seq: h.seq, stage: "handed", gen: gen ?? undefined });
      await recordReceipt({ stateRoot, project, seq: h.seq, stage: "acked", gen: gen ?? undefined });
    } else if (h.settled === "denied") {
      log(`delivery seq=${h.seq} outcome=declined project=${project} — denied in the recipient's session; read it with: squadrant crew msg ${project} ${h.seq}`);
      await recordReceipt({ stateRoot, project, seq: h.seq, stage: "expired" });
    }
    if (h.settled || stage === "acked" || stage === "replied" || stage === "expired" || (await sessionMark(project)) !== h.session) { holds.delete(project); return false; }
    const now = Date.now();
    if (!h.alerted && now - h.since >= HELD_ALERT_MS) {
      h.alerted = true;
      const waiting = (await readUndelivered(stateRoot, project)).length;
      log(`delivery held project=${project} seq=${h.seq} waiting=${waiting}: ${h.reason}`);
      tellOperator(project, `${STUCK_ALERT_TEXT.held(waiting, slotRole(cfg.projects?.[project]))} (${h.reason})`);
    }
    return now < h.retryAt;
  };
  /** #1266: once per move, to the operator and (through the mailbox) into the session itself. */
  const noteMoved = async (project: string, session: string): Promise<void> => {
    if (moveReported.get(project) === session) return;
    moveReported.set(project, session);
    const role = slotRole(cfg.projects?.[project]);
    const text = `⚠️ ${role.toUpperCase()} MOVED TO THE BACKGROUND: Claude Code continues this ${role} as background session ${session.slice(0, 8)} (one ← on an empty prompt does that). Messages are delivered there, but squadrant's tools and hooks are not reliable in it. Run /squadrant:restart in it to get a full ${role} back in its tab.`;
    log(`captain-channel ${project}: moved to background session ${session} — delivering there`);
    tellOperator(project, text);
    await appendCaptainMessage({ stateRoot, project, text, source: "daemon" });
  };

  // Re-entrancy guard: each tick does multiple slow cmux subprocess calls and
  // can exceed the 1s interval.
  let delivering = false;
  // #1034: per-project — only the project whose pass is running is busy, so one
  // captain's delivery never blocks another captain's compact.
  const deliveringProjects = new Set<string>();
  ctx.deliveryBusy = (project) => deliveringProjects.has(project);

  const deliveryCore = async () => {
    // Registry is the liveness authority (Task 4) — reconcile it from the
    // runtime snapshot + pid floor before this tick's per-project pass.
    await runLivenessTick({
      registry: livenessRegistry,
      // #1178: captain liveness is the agent's own report (hooks + session file + pid floor), not a cmux store.
      liveness: async () => ctx.activity.livenessRecords(),
      isPidAlive,
      now: () => Date.now(),
      log,
      reap: async (project) => {
        const reaped = await reapOrphanedCrews(store, project, surfaceProbe);
        if (reaped > 0) {
          log(`${workspaceTitle(project, cfg.projects?.[project])}: reaped ${reaped} orphaned crew(s)`);
        }
        return reaped;
      },
    });

    const injectedSurfaces = opts.captainSurfaces ?? {};
    const allProjects = [...new Set([
      ...Object.keys(cfg.projects ?? {}),
      ...Object.keys(injectedSurfaces),
      ...store.listAll().map((t) => t.project),
      cfg.commandName,
    ])];

    for (const project of allProjects) {
      deliveringProjects.add(project);
      // #590: a stuck/throwing project must never delay or take down delivery
      // for every OTHER project in this same tick — each project's pass is
      // isolated, so one jam only ever costs that one project's slot.
      try {
        // #590: still backing off this stuck project — skip the whole pass
        // (including the cmux round trips below) until nextAttemptAt.
        const backoff = projectBackoff.get(project);
        if (backoff && Date.now() < backoff.nextAttemptAt && backoff.mark === await captainMark(project)) continue;
        // #1015: a captain /compact is armed or running — type nothing. Entries stay on the
        // durable mailbox, the cursor does not move, and they deliver in order afterwards.
        if (ctx.captainDeliveryHeld?.(project)) continue;
        // #1209: the launch prompt is the captain's first turn — hold the backlog behind it.
        if (await captainStartingUp(project)) continue;
        // #1266: a message waits for approval in the captain's session — send nothing more until it is settled.
        if (await stillHeld(project)) continue;

        const titles = targetTitles(cfg, project);

        // Surface discovery is ONLY for the delivery target (where to cmux.send);
        // captain presence/liveness authority now lives in livenessRegistry.
        let surface: PaneRef | null = null;
        const resolveCaptainSurface = async (): Promise<PaneRef | null> => {
          const wsId = cmux.findWorkspaceId ? await cmux.findWorkspaceId(titles.workspace) : null;
          if (!wsId) return injectedSurfaces[project] ?? null;
          const surfaces = await cmux.listSurfaces(wsId);
          // Fall back to injected surface (tests / config-less projects).
          return discoverCaptainSurface(surfaces, titles.tab) ?? injectedSurfaces[project] ?? null;
        };
        surface = await resolveCaptainSurface();

        if (!surface) continue;

        const cursor = await readCursor({ stateRoot, project, subscriber: CURSOR_SUBSCRIBER });
        const lastAcked = cursor?.lastAckedSeq ?? 0;
        let d = deliveries.get(project);
        if (!d) {
          d = new CaptainDelivery({
            maxDefers: cfg.delivery?.maxDeferDeliveries ?? 300,
            stableProbePolls: cfg.delivery?.stableProbePolls ?? 3,
          });
          deliveries.set(project, d);
        }
        // One handoff to the captain, shared by the first offer and by re-offers (#1177).
        let ackNow = false;
        let heldNow: Extract<DeliveryOutcome, { status: "held" }> | undefined;
        const sendFn = async (text: string, sendOpts?: { probe?: boolean }): Promise<void> => {
          ackNow = false;
          heldNow = undefined;
          const agent = ctx.captainAgentFor?.(project);
          // #786: with no agent resolver, fall back to the legacy single channel —
          // byte-for-byte the pre-#786 behaviour (existing tests rely on it).
          const picked = ctx.captainAgentFor
            ? (agent ? ctx.captainChannels?.[agent] : undefined)
            : ctx.captainChannel;
          const mode = ctx.captainChannelMode?.() ?? "off";
          // #1246: a Claude (or legacy, unresolved) captain can take the message through its in-session
          // module. Only a pickup counts; the controller's ruling is to ack on pickup, since a re-offer
          // would submit twice and the typed path never runs after pickup.
          const moduleCapable = !ctx.captainAgentFor || agent === "claude";
          const offerModule = async (): Promise<boolean> => {
            if (!moduleCapable) return false;
            const r = await offerSubmit(ctx.plugin, { role: "captain", project }, text, { label: `captain ${project}`, log });
            if (r.sent) ackNow = true;
            return r.sent;
          };

          if (picked) {
            // #667 slice 4: try the native channel first. A throw here must never
            // break delivery — fall through to the pane, which is the behaviour that
            // predates this slice.
            try {
              picked.onLateReceipt?.(onLateReceipt);
              const r = await deliverToCaptain(project, text, { channel: picked, mode, log });
              if (r.outcome?.status === "held") { heldNow = r.outcome; return; }
              if (r.outcome && "moved" in r.outcome && r.outcome.moved) await noteMoved(project, r.outcome.moved);
              if (r.handled) { ackNow = ackedOnHandoff(agent, r.outcome); return; }
            } catch (e) {
              log(`captain-channel ${project}: threw, falling back to pane — ${(e as Error).message}`);
            }
            // Addressable but the channel reports gone/unsupported / is off.
            if (agent === "opencode" && mode !== "off") {
              // #786/#797: the record's port and/or session id can go stale
              // (captain relaunched, or opencode restarted on a different
              // port). Re-resolve the address, then retry ONCE against it.
              // If nothing can be re-resolved, fall through to the pane
              // rather than a permanent no-channel defer (#797).
              const healed = await healStaleOpencodeAddress(stateRoot, project, log, "re-resolved opencode address");
              if (healed) {
                // Retry with the refreshed address — the channel re-reads the
                // captain record, so this dials the new port/session.
                try {
                  const retry = await deliverToCaptain(project, text, { channel: picked, mode, log });
                  if (retry.handled) { ackNow = ackedOnHandoff(agent, retry.outcome); return; }
                } catch (e) {
                  log(`captain-channel ${project}: retry after re-resolve threw — ${(e as Error).message}`);
                }
                log(`captain-channel ${project}: re-resolved address still unreachable — falling back to pane`);
              } else {
                // Nothing left to try over the channel — scrape the pane instead
                // of declaring the captain permanently undeliverable (#797).
                log(`captain-channel ${project}: no live opencode server — falling back to pane`);
              }
            }
            // claude with a channel: the in-session module, else the pane, unchanged.
            if (await offerModule()) return;
          } else if (ctx.captainAgentFor && (agent === "claude" || agent === "opencode")) {
            // #786: the daemon knows the agent, and it needs a channel it does not
            // have. Never guess at a pane.
            if (await offerModule()) return;
            if (mode !== "off") throw new DeferDelivery(null, "no-channel");
          }

          if (!picked && !ctx.captainAgentFor) {
            if (await offerModule()) return;
            // #1100: the peer channel is still being built at boot — wait for it instead of typing
            // into the pane (the pane path re-enters draft/ghost/modal deferral and is not a receipt).
            if (ctx.captainChannelBuilding) throw new DeferDelivery(null, "no-channel");
          }
          // #1246: the module may know the box holds a draft or a dialog; that only defers.
          if (moduleCapable) { const d = moduleInputDefer(ctx.plugin, { role: "captain", project }); if (d) throw d; }

          // #786: carry the captain's agent into the pane path so it picks the
          // right input-box grammar — the opencode gate vs the claude parser.
          // Absent/other → the claude parser, byte-for-byte unchanged.
          const paneOpts = { ...sendOpts, agent };

          try {
            await cmux.send(surface!, text, paneOpts);
            ackNow = ackedOnHandoff(agent);
            return;
          } catch (e) {
            // #713: probe-failed (#714) means the cmux invocation itself failed
            // — most likely a stale surface ref after a captain restart. The
            // resolved surface is never re-resolved otherwise, so a dead ref
            // would defer forever (the ~4h 2026-08-22 jam). Re-resolve once via
            // the same discovery path and retry against the new surface. Only
            // probe-failed triggers this: no-box/modal/draft mean the surface
            // is alive and the pane is merely busy — re-resolving those would
            // churn. Guarded against looping: no new surface (none found, or
            // the SAME one that just failed) defers normally.
            if (e instanceof SubmitUnconfirmed) log(`delivery project=${project}: submit unconfirmed — entry not acked, retries next poll`);
            if (!(e instanceof DeferDelivery) || e.reason !== "probe-failed") throw e;
            const next = await resolveCaptainSurface();
            const same = next !== null
              && next.workspaceId === surface!.workspaceId
              && next.surfaceId === surface!.surfaceId;
            if (!next || same) {
              log(`delivery project=${project}: probe-failed but surface re-resolution found ${next ? "the same dead surface" : "no captain surface"} — deferring`);
              throw e;
            }
            log(`delivery project=${project}: probe-failed on ${surface!.workspaceId}/${surface!.surfaceId} — re-resolved to ${next.workspaceId}/${next.surfaceId}, retrying`);
            surface = next;
            await cmux.send(next, text, paneOpts);
            ackNow = ackedOnHandoff(agent);
            return;
          }
        };

        // #1177: generation = the captain's current session id. claude's SessionStart hook writes it; an opencode
        // captain's launch record carries it. A handed-but-unacked entry from an older generation is offered again.
        if (ctx.captainAgentFor?.(project) === "opencode") {
          const sid = readCaptainAddress(stateRoot, project)?.sessionId;
          if (sid) await setGeneration(stateRoot, project, sid);
        }
        const genRec = await readGeneration(stateRoot, project);
        const gen = genRec?.generation ?? null;
        const captainBusy = isCaptainBusy(genRec, Date.now(), cfg.delivery?.busyCapMs);
        const handoffReceipt = async (seq: number): Promise<void> => {
          await recordReceipt({ stateRoot, project, seq, stage: "handed", gen: gen ?? undefined });
          // The command workspace is no captain session: no captain hook acks it, so its handoff is its ack.
          if (ackNow || project === cfg.commandName) await recordReceipt({ stateRoot, project, seq, stage: "acked", gen: gen ?? undefined });
        };
        // Re-offer entries that were handed over but never acked (fenced by a new generation, or past the timeout).
        // A timeout never counts as delivery: after MAX_HANDOFFS the entry expires instead.
        const reofferMs = cfg.delivery?.reofferAfterMs ?? REOFFER_AFTER_MS;
        const handed = [...(await foldReceipts(stateRoot, project)).values()].filter((r) => r.stage === "handed").sort((a, b) => a.seq - b.seq);
        for (const r of handed) {
          if (ctx.captainDeliveryHeld?.(project)) break;
          const verdict = offerVerdict(r, gen, Date.now(), reofferMs, captainBusy);
          if (verdict === "wait") continue;
          const e = verdict === "expire" ? null : await readMailboxEntry(stateRoot, project, r.seq);
          const body = e ? deliverable(e) : null;
          if (!e || body === null) {
            log(`delivery seq=${r.seq} outcome=expired reason=${verdict === "expire" ? "no-ack-after-max-handoffs" : "entry-unavailable"}`);
            await recordReceipt({ stateRoot, project, seq: r.seq, stage: "expired" });
            continue;
          }
          // Re-read just before typing: an ack (or a busy mark) may have landed since the pass began.
          const nowRec = (await foldReceipts(stateRoot, project)).get(r.seq);
          const g = await readGeneration(stateRoot, project);
          const busyNow = isCaptainBusy(g, Date.now(), cfg.delivery?.busyCapMs);
          if (nowRec?.stage !== "handed" || offerVerdict(nowRec, g?.generation ?? null, Date.now(), reofferMs, busyNow) !== "offer") continue;
          const res = await d.deliver({ ...e, message: frameEntry(project, e, body) }, sendFn);
          if (heldNow) { await noteHeld(project, r.seq, heldNow); break; }
          if ("delivered" in res) {
            log(`delivery seq=${r.seq} kind=${e.kind} outcome=re-offered reason=${r.gen && gen && r.gen !== gen ? "new-generation" : "no-ack"} attempt=${r.handoffs + 1}`);
            await handoffReceipt(r.seq);
          } else break;
        }
        if (heldNow) continue;
        // #890: read the whole pending backlog first so each entry can be judged
        // against what is queued behind it and the task's current state —
        // a recovered captain gets the current truth, not a chronological flood.
        const pending: MailboxEntry[] = [];
        for await (const entry of readFromCursor({ stateRoot, project, fromSeq: lastAcked + 1 })) pending.push(entry);
        const decisions = coalesceBacklog(pending, {
          now: Date.now(),
          taskState: (taskId) => store.get(project, taskId)?.state,
        });
        const receipts = await foldReceipts(stateRoot, project);
        if (pending.length && receipts.get(pending[0].seq)?.stage === "held") spared.set(project, pending.at(-1)!.seq);
        for (const [i, entry] of pending.entries()) {
          // #1015: the hold can land mid-pass (between entries) — stop before typing the next one.
          if (ctx.captainDeliveryHeld?.(project)) break;
          // #1266: a held entry that was answered meanwhile (approved and acked, or declined) is not sent again.
          // Only an entry that was held: an ack for one that was never offered (a pasted header line) proves nothing.
          const known = receipts.get(entry.seq);
          if (known?.held && known.stage !== "held" && known.stage !== "handed") {
            log(`delivery seq=${entry.seq} kind=${entry.kind} outcome=${known.stage === "expired" ? "expired" : "delivered"} reason=already-settled`);
            await writeCursor({ stateRoot, project, subscriber: CURSOR_SUBSCRIBER, lastAckedSeq: entry.seq });
            continue;
          }
          // #332 storm BUG 3: silently ack entries that pre-date this daemon
          // session by more than STALE_THRESHOLD_MS.
          // #890: stale-* outcomes are logged once per seq, not on every retry.
          const logStale = lastStaleLogged.get(project) !== entry.seq;
          if (entry.seq > (spared.get(project) ?? 0) && new Date(entry.ts).getTime() < sessionStartMs - STALE_THRESHOLD_MS) {
            // D1 (#474): terminal events must deliver regardless of age — an
            // undelivered CREW DONE must reach the captain even after a daemon
            // restart >5min after enqueue. Non-terminal backlog suppression stays.
            if (!TERMINAL_KINDS.has(entry.kind)) {
              // #531: exempt non-daemon captain.message (human/cli) from stale-skip.
              // Reactor messages are exempt too: their receipt is the cursor passing the seq,
              // so a silent skip would lose the events.
              const isExemptMessage = entry.kind === "captain.message"
                && (entry.payload?.source !== "daemon" || entry.payload?.from === "reactor");
              if (!isExemptMessage) {
                log(`delivery seq=${entry.seq} kind=${entry.kind} outcome=stale-skipped`);
                await recordReceipt({ stateRoot, project, seq: entry.seq, stage: "expired" });
                await writeCursor({ stateRoot, project, subscriber: CURSOR_SUBSCRIBER, lastAckedSeq: entry.seq });
                continue;
              }
              if (logStale) log(`delivery seq=${entry.seq} kind=${entry.kind} outcome=stale-exempt-deliver`);
            } else if (logStale) {
              log(`delivery seq=${entry.seq} kind=${entry.kind} outcome=stale-terminal-deliver`);
            }
            lastStaleLogged.set(project, entry.seq);
          }
          // #890 (+ #744 stale prefix): only reached once every earlier entry
          // was acked, so a skip here is safe — must-deliver kinds never skip.
          const decision = decisions[i];
          if (decision.action === "skip") {
            log(`delivery seq=${entry.seq} kind=${entry.kind} outcome=coalesced reason=${decision.reason}`);
            await recordReceipt({ stateRoot, project, seq: entry.seq, stage: "expired" });
            await writeCursor({ stateRoot, project, subscriber: CURSOR_SUBSCRIBER, lastAckedSeq: entry.seq });
            continue;
          }
          // Sender frame (#1029): applied here, once, for every transport (peer socket,
          // opencode, pane fallback). The mailbox keeps the bare text, so a retry re-frames.
          const body = deliverable(decision.entry);
          const framedEntry = body === null ? decision.entry : { ...decision.entry, message: frameEntry(project, decision.entry, body) };
          heldNow = undefined;
          const result = await d.deliver(framedEntry, sendFn);
          if (heldNow) { await noteHeld(project, entry.seq, heldNow); break; }
          holds.delete(project);
          if ("delivered" in result) {
            log(`delivery seq=${entry.seq} kind=${entry.kind} outcome=delivered`);
            if (body !== null) await handoffReceipt(entry.seq); // nothing to show ⇒ nothing to receipt
            await writeCursor({ stateRoot, project, subscriber: CURSOR_SUBSCRIBER, lastAckedSeq: entry.seq });
            lastDeferred.delete(project);
            projectBackoff.delete(project);
          } else {
            // #617: project+reason make a defer episode attributable after the
            // fact (previously: no project, no cause — see issue). Logging every
            // 1s tick for up to maxDefers (~300, ~30min) would flood the log for
            // no forensic gain once the cause is known, so we log the onset
            // (first defer of this seq) and then every 30th tick (~30s cadence)
            // — enough resolution to correlate a later stuck/SIGTERM event
            // without adding meaningful volume.
            const { maxDeferCount } = d.stats();
            // #786: use the derived value so no-channel backs off like the jam it
            // is (relaunch heals it), instead of retrying every 1s tick forever.
            const stuckNow = deliveryStats(project)?.stuck ?? false;
            if (maxDeferCount === 1 || maxDeferCount % 30 === 0) {
              log(`delivery seq=${entry.seq} kind=${entry.kind} outcome=deferred project=${project} reason=${result.reason}`);
            }
            lastDeferred.set(project, { seq: entry.seq, deferCount: maxDeferCount });
            // #590: once stuck, grow the retry interval (1s → 2s → 4s … capped
            // 60s) instead of retrying every tick forever. The message is never
            // dropped — the cursor still hasn't advanced past it, so the very
            // next attempt (once nextAttemptAt passes) picks up right where this
            // left off and delivers the instant the blocker clears.
            if (stuckNow) {
              const streak = (projectBackoff.get(project)?.streak ?? 0) + 1;
              // #786: a no-channel captain is healed by a RELAUNCH, not by a pane
              // change, so retry on a slower cadence than the UI-condition cap.
              // #1266: nor is one that is stopped or gone.
              const cap = isDown(project) ? DOWN_RETRY_CAP_MS : d.stats().reason === "no-channel" ? 300_000 : 60_000;
              const backoffMs = Math.min(cap, 1000 * 2 ** streak);
              projectBackoff.set(project, { nextAttemptAt: Date.now() + backoffMs, streak, mark: await captainMark(project) });
            }
            break;
          }
        }

        // #579/#484: fail LOUD, not silent, once this project's delivery is
        // stuck (deferCount crossed maxDefers — an actively-changing draft that
        // never stabilizes, so the structural probe never gets to run).
        //
        // The mailbox entry alone is NOT enough: it's drained by this same
        // stuck delivery pipeline, so it queues behind the very block it's
        // reporting and only surfaces once the stall has already resolved
        // (fail-silent-then-apologize). Kept here as a post-resolution audit
        // trail, discoverable even if the operator never opens the dashboard.
        //
        // Two independent out-of-band channels fire alongside it, neither of
        // which touches the stuck pane/mailbox:
        //  - notifyFault: the notifier plugin slot (cmux by default — see
        //    @squadrant/workspaces' NotifierRegistry). ALWAYS resolved in
        //    production (never undefined), so it's the channel that works with
        //    ZERO Telegram configuration — closing the gap where Telegram alone
        //    left every non-Telegram install silent.
        //  - telegramBridge.pushRaw: reaches a phone even when the operator
        //    isn't watching a terminal. Optional — only when Telegram is set up.
        // The daemon's own health snapshot (`deferral.stuck`) is also surfaced
        // as `detail` on the captain's ComponentHealth row (see liveness.ts),
        // so `squadrant doctor` / `squadrant status --detailed` show it too —
        // a third, pull-based, zero-configuration surface.
        const stats = d.stats();
        // #786: no-channel is not a UI condition — nothing the operator does in the
        // pane can clear it, so alert on the FIRST defer instead of after maxDefers.
        const stuck = stats.stuck || stats.reason === "no-channel";
        if (stuck && !stuckNotified.has(project)) {
          stuckNotified.add(project);
          const { maxDeferCount, reason } = deliveryStats(project) ?? stats;
          log(`delivery stuck project=${project} deferCount=${maxDeferCount} reason=${reason ?? "unknown"}`);
          // #617/#714: report the ACTUAL blocker instead of always blaming the
          // input box — a modal (#484) isn't a draft, and a failed screen probe
          // (#714) is neither: it's a dead surface/cmux invocation failure that
          // re-resolution should heal (#713). One distinct sentence per reason.
          const text = STUCK_ALERT_TEXT[reason ?? "unknown"](maxDeferCount, slotRole(cfg.projects?.[project]));
          // #590: awaited (not fire-and-forget) — once a project can be backed
          // off to a whole tick's worth of no-op skips, this write needs to be
          // durably landed before the tick "completes" rather than racing
          // whatever the caller does next.
          try {
            await appendCaptainMessage({ stateRoot, project, text, source: "daemon" });
          } catch (e) {
            log(`delivery stuck alert failed project=${project}: ${(e as Error).message}`);
          }
          Promise.resolve(notifyFault(project, text))
            .catch((e) => log(`delivery stuck fault-notify failed project=${project}: ${(e as Error).message}`));
          telegramBridge?.pushRaw(project, text);
        } else if (!stuck && stuckNotified.has(project)) {
          stuckNotified.delete(project);
        }
      } catch (e) {
        // #590: isolate one project's failure — log and move on to the next
        // project this same tick, rather than aborting the whole pass (the
        // pre-fix behaviour: an exception here used to skip every project
        // that iterates after this one, every tick, for as long as the fault
        // persisted).
        log(`delivery project=${project}: unhandled error — ${(e as Error).message}`);
      } finally {
        deliveringProjects.delete(project);
      }
    }
  };

  const deliveryTick = async () => {
    if (delivering) return;
    delivering = true;
    try {
      await deliveryCore();
    } finally {
      delivering = false;
    }
  };

  return { defaultNotify, deliveryTick, deliveryStats, inFlightDelivery };
}

// src/control/daemon/context.ts
// SquadrantdOpts, defaultIsPidAlive, DaemonContext, and buildContext.
// Kept here (not in squadrantd.ts) so daemon/* modules can import this file
// without creating a circular dependency on the host entrypoint.
// squadrantd.ts re-exports SquadrantdOpts and defaultIsPidAlive for backward compat.
import { join } from "node:path";
import { spawn as realSpawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { createStore } from "../store.js";
import { createDaemon } from "./reduce.js";
import { DAEMON_SOCK_PATH, stateRoot as defaultStateRoot } from "@squadrant/shared";
import { loadConfigOrLastGood } from "../daemon-config.js";
import type { TaskRecord, ControlEvent, Gate, AutoConfigResult } from "@squadrant/shared";
import type { Socket } from "node:net";
import type { PaneRef } from "@squadrant/shared";
import type { AgentDriver, OpencodeBridge, CmuxEventsBridge, DaemonSurfaceDriver } from "../interfaces.js";
import type { TelegramBridge } from "../telegram/bridge.js";
import type { RouterService } from "../router/service.js";
import type { AttachFrame } from "../protocol.js";
import type { LifecycleSource } from "../lifecycle-source.js";
import { LivenessRegistry } from "./liveness-registry.js";
import { ActivityTracker } from "../session-activity.js";

// ── Public injectable options (equivalent of old squadrantd.ts SquadrantdOpts) ───

export interface SquadrantdOpts {
  stateRoot?: string;
  sockPath?: string;
  sweepMs?: number; // 0 disables the interval (tests)
  isPidAlive?: (pid: number) => boolean;
  isSurfaceAlive?: (rec: TaskRecord) => Promise<"alive" | "gone" | "unknown">;
  spawn?: typeof realSpawn;
  /**
   * Push-notification hook (#109). Defaults to appending a structured event
   * to the mailbox file at <stateRoot>/inbox/<project>.log; an injector
   * process inside the captain workspace tails the file and delivers entries
   * to the captain pane. Tests inject a fake to assert call shape.
   */
  notify?: (args: {
    project: string;
    message: string;
    record: TaskRecord;
    event: ControlEvent;
  }) => Promise<void> | void;
  /** Background rotation timer interval (ms). 0 disables. Default 60_000. */
  rotationIntervalMs?: number;
  /** Extra work for the 60s rotation tick (#898 KB reconcile scheduler); supplied by the host, never reads config here. */
  knowledgeTick?: () => Promise<void>;
  /** Mailbox rotation thresholds (size/age/retention). */
  mailboxConfig?: {
    maxBytes?: number;
    maxAgeMs?: number;
    keepCount?: number;
  };
  /** Inject a fake driver for tests. Defaults to a real CodexInteractiveDriver. */
  codexDriver?: AgentDriver;
  /** Inject a fake headless launcher for tests to avoid real process spawns. */
  launchHeadless?: (rec: TaskRecord) => Promise<void>;
  /** Override which projects appear in the Tier 2 per-project snapshot. */
  registeredProjects?: string[];
  /** Inject a fake opencode SSE bridge for tests. */
  opencodeBridge?: OpencodeBridge;
  /** B1: inject a fake cmux events bridge for tests. */
  cmuxEventsBridge?: CmuxEventsBridge;
  /** Opt-in Telegram bridge (#65). Inject a fake for tests; in production the host
   *  builds the real one only when config.telegram is present (and not under vitest,
   *  since pushLifecycle is composed onto notify and would hit the network). */
  telegramBridge?: TelegramBridge;
  /** #1017: override the per-project captain-pane crew tier (tests). Default: project override → alert_only. */
  captainCrewTier?: (project: string) => import("@squadrant/shared").CrewTier;
  /** #1017: quiet window before a crew's informational events leave as one digest (default 60s). */
  captainDigestWindowMs?: number;
  /** Inject a fake router service for tests. */
  routerService?: RouterService;
  /** B4: registered LifecycleSource instances (cmux-store/native-hook/codex-appserver),
   *  for aggregating per-source health into the snapshot. Empty in tests unless injected. */
  lifecycleSources?: LifecycleSource[];
  /** Inject a fake surface driver for testing daemon-direct delivery. */
  daemonCmux?: DaemonSurfaceDriver;
  /** Factory for constructing the surface driver in production. */
  makeDaemonCmux?: () => DaemonSurfaceDriver;
  /** Injected captain-surface mapping (project → PaneRef) for tests. */
  captainSurfaces?: Record<string, PaneRef>;
  /** #348: override the cmux socket auto-config re-check. */
  runCmuxAutoConfig?: () => Promise<AutoConfigResult>;
  /** #466 self-heal: re-deliver a crew's first turn when the daemon detects it
   *  never landed. Production wiring lives in squadrantd.ts (host); inject a
   *  fake for tests. See DaemonDeps.resendFirstTurn (daemon/reduce.ts) for the
   *  full contract. */
  resendFirstTurn?: (rec: TaskRecord) => Promise<{ delivered: boolean }>;
  /** #579/#484 Gap 1: config-free, out-of-band fault-alert channel — routed
   *  through the notifier plugin slot (@squadrant/workspaces' NotifierRegistry,
   *  cmux by default) rather than hardwired to Telegram, so it works for every
   *  install (most have no Telegram configured) and for any future notifier
   *  provider. core can't import @squadrant/workspaces (one-way DAG), so the
   *  host (squadrantd.ts) builds the real implementation and injects it here —
   *  mirrors how telegramBridge is wired. Must never throw/block; best-effort. */
  notifyFault?: (project: string, text: string) => Promise<void> | void;
  /** I1 test hook: force the events LifecycleSource's start() to run even
   *  under vitest (where the real-I/O boot block is normally skipped). Pure
   *  registration, no I/O — safe to force in tests. Defaults to false, so
   *  behavior is unchanged unless a test opts in. */
  forceStartEventsSource?: boolean;
  /** #1015: project → the captain's Claude transcript path (null when unknown).
   *  Supplied by the host (the session registry lives in the CLI package). Absent ⇒
   *  the context advisor is not constructed — zero behavior change. Suggest/warn only. */
  captainTranscript?: (project: string) => string | null;
  /** #1292: writes a parked pane thread's decision document. Supplied by the host (the catalog is not core's). */
  saveDecisionDocument?: import("../threads.js").SaveDecisionDocument;
}

export function defaultIsPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e: any) { /* harmless: EPERM: alive but not ours; anything else: the process is gone */ return e?.code === "EPERM"; }
}

// ── Shared state bag ──────────────────────────────────────────────────────────

/** All shared mutable state for the running daemon. Most fields are set in
 *  buildContext; late-bound fields (d, notify, broadcast, etc.) are assigned
 *  by start.ts after building the daemon and factories, before any event fires. */
export interface DaemonContext {
  opts: SquadrantdOpts;
  stateRoot: string;
  sockPath: string;
  store: ReturnType<typeof createStore>;
  bootedAt: number;
  /** Mutable box so sweep timer can update lastSweepAt without a closure rebind. */
  lastSweepAt: { value: number | null };
  taskTimeoutMs: number | undefined;
  takeoverNudgeHours: number | undefined;
  isPidAlive: (pid: number) => boolean;
  spawn: typeof realSpawn;
  resultsDir: string;
  writeResult: (id: string, payload: string) => string;
  log: (m: string) => void;
  /** Per-task live attach connections (spec §4.5/§4.6). */
  attachConns: Map<string, Set<Socket>>;
  /** Tasks being launched headlessly with no pid yet (#259). */
  inFlightHeadlessIds: Set<string>;
  /** Cancel handles for in-flight headless runs. */
  activeHeadlessKills: Set<() => void>;
  /** Ground-truth captain liveness — persisted, survives daemon restart (§4.1/§5.3). */
  livenessRegistry: LivenessRegistry;
  /** #1178: native per-session activity (agent self-report), keyed by squadrant pane key. */
  activity: ActivityTracker;
  /** #1178: health of the activity adapter (e.g. status file version-gated → hook fallback). Set by the host. */
  activityHealth?: () => { active: boolean; error: string | null };

  // ── Late-bound: assigned by start.ts before any timer/server fires ──────────

  /** Resolved daemon instance. */
  d: ReturnType<typeof createDaemon>;
  /** Resolved notify function. */
  notify: (args: { project: string; message: string; record: TaskRecord; event: ControlEvent }) => Promise<void> | void;
  /** Resolved surface driver for daemon-direct delivery. */
  daemonCmux: DaemonSurfaceDriver | undefined;
  /** #466 self-heal: resolved first-turn resend function (undefined when
   *  opts.resendFirstTurn was not provided, e.g. non-cmux deployments). */
  resendFirstTurn: ((rec: TaskRecord) => Promise<{ delivered: boolean }>) | undefined;
  /** Resolved agent driver. */
  codexDriver: AgentDriver;
  /** Resolved opencode SSE bridge. */
  opencodeBridge: OpencodeBridge;
  /** Resolved cmux events bridge. */
  cmuxEventsBridge: CmuxEventsBridge;
  /** Resolved Telegram bridge — undefined when config.telegram is absent. */
  telegramBridge?: TelegramBridge;
  /** Resolved router shim service (opt-in #774) — undefined when config.defaults.router is absent. */
  routerService?: RouterService;
  /** Resolved out-of-band fault-alert function (#579/#484 Gap 1) — ALWAYS a
   *  real function, never undefined: defaults to a no-op here (core has no
   *  notifier implementation to fall back to) but squadrantd.ts (the host)
   *  always overrides it with the real notifier-registry-backed one before any
   *  event can fire, so production never silently no-ops. Tests that construct
   *  DaemonContext directly (bypassing squadrantd.ts) keep the no-op, which is
   *  correct for isolated unit tests. */
  notifyFault: (project: string, text: string) => Promise<void> | void;
  /** B4: registered LifecycleSource instances for per-source health aggregation. */
  lifecycleSources: LifecycleSource[];
  /** #667 slice 4: injected captain control channel. Absent ⇒ pane-only, exactly
   *  as before this slice. core may not import @squadrant/agents. */
  captainChannel?: import("../control-channel.js").ControlChannel;
  captainChannelMode?: () => import("../control-channel.js").ControlChannelMode;
  /** #1246: the in-session plugin module route. Absent ⇒ typed path only. */
  plugin?: import("../plugin-control/types.js").PluginRoute;
  /** t104: a Claude session of this pane started, so its module has to say hello. */
  expectPluginHello?: (paneKey: string, project: string) => void;
  /** #786: per-agent captain channels (claude peer / opencode http). When absent,
   *  behaviour is exactly as before: `captainChannel` only. */
  captainChannels?: Record<string, import("../control-channel.js").ControlChannel>;
  /** #786: the captain's agent for a project (launch record, else config). */
  captainAgentFor?: (project: string) => string | undefined;
  /** #1100: true from the moment the host starts building the captain channels until the build resolves
   *  (they are built asynchronously at boot); delivery waits instead of falling back to the pane. */
  captainChannelBuilding?: boolean;
  /** #1010: queue a /compact for a project's captain (set by start.ts; absent without a cmux surface driver). */
  requestCaptainCompact?: (project: string, focus?: string, first?: import("./captain-compact.js").CompactFirst) => { queued: true };
  /** #1015/#1179: true while the captain's delivery is held (a compact armed/running, or a restart) — the
   *  delivery loop must not type or send, and must not advance the cursor (set by start.ts). */
  captainDeliveryHeld?: (project: string) => boolean;
  /** #1015: the SessionStart(source=compact) hook arrived — end the delivery hold. */
  captainCompactDone?: (project: string) => void;
  /** #1179: queue a captain restart (set by start.ts; absent without a cmux surface driver). */
  requestCaptainRestart?: (project: string, o: { fresh?: boolean; timeoutMs?: number }) => import("./captain-restart.js").RestartRequestResult;
  /** #1179: why the captain's delivery is held ("compact" | "restart"), or undefined. */
  captainHoldReason?: (project: string) => import("./captain-hold.js").CaptainHoldReason | undefined;
  /** #1179: the project's restart in progress (or failed), for `squadrant status`. */
  captainRestartState?: (project: string) => import("./captain-restart.js").RestartState | undefined;
  /** #1179: CLI-edge operations for captain restart (launch line, shell typing, CMUX ids, peer socket); set by the host. */
  captainRestartHost?: import("./captain-restart.js").CaptainRestartHost;
  /** #1051: queue a /compact for a crew (set by start.ts; absent without a cmux surface driver). Rejects with a clear message when the crew cannot be compacted. */
  requestCrewCompact?: (project: string, crew: string, keep?: string) => Promise<{ queued: true; agent: string; joined: boolean }>;
  /** #1051: true while a crew compact is queued or running — `crew send` waits for it to clear. */
  crewCompactHolds?: (project: string, crew: string) => boolean;
  /** t86: compact an idle crew through its module, without a notice; resolves with the reason when it did not happen. */
  compactCrewNow?: (project: string, taskId: string, keep: string) => Promise<string | undefined>;
  /** #1089: PreCompact(manual) fired in this crew's session. */
  crewCompactBegin?: (project: string, taskId: string) => void;
  /** #1051: SessionStart(source=compact) reached this crew's session — end the hold. */
  crewCompactDone?: (taskId: string) => void;
  /** #1051: drop a queued crew compact and its send hold. `running`: the in-session module already runs one, which cannot be cancelled. */
  cancelCrewCompact?: (project: string, crew: string) => { cancelled: boolean; running?: true };
  /** #1246: offer a message to the in-session module (set by start.ts); `{sent:false}` ⇒ the caller types it as before. */
  pluginSubmit?: (target: import("../plugin-control/types.js").PluginTarget, text: string, label: string, waitAnsweringMs?: number) => Promise<import("../plugin-control/submit.js").SubmitOutcome>;
  /** #1298: task records and goals; does nothing for a project without the `commander` switch (set by start.ts). */
  planner?: import("../planner/runtime.js").Planner;
  /** #1298: restart the operator's own session into the role of the task it took (set by start.ts with a cmux driver). */
  plannerIntoRole?: (project: string, task: string) => void;
  /** #1298: how the planner opens, reopens and messages sessions; set by the host. */
  plannerHost?: import("../planner/runtime.js").PlannerHost & { roleLaunchLine(project: string, task: string): Promise<string>; roleSocket(project: string, task: string): string | undefined; joinLaunchLine(join: import("./planner.js").SessionJoin): Promise<string> };
  /** #1317: restart an ordinary session, in its tab, into a captain without a task (set by start.ts with a cmux driver). */
  joinSession?: (project: string, o: { sessionId: string; name?: string; pane: { workspaceId: string; surfaceId: string } }) => { name: string };
  /** #1196: pane threads that run as agents inside the captain's session (set by start.ts); absent ⇒ no module can answer. */
  pluginThread?: import("../plugin-control/thread-rpc.js").PluginThread;
  /** #1015/#1034: true while the delivery loop is mid-pass for THIS project (set by createDelivery). */
  deliveryBusy?: (project: string) => boolean;
  /** Fan-out to attach clients (set by createAttach). */
  broadcast: (taskId: string, f: AttachFrame) => void;
  /** Schedule gate promotion (set by createAttach). */
  schedulePromotion: (taskId: string, requestId: number, kind: "input" | "approval", question: string) => void;
  /** Cancel gate timers for a task (set by createAttach). */
  cancelPromotionsFor: (taskId: string) => void;
}

/** Initialize the pure-state fields of DaemonContext from opts.
 *  Late-bound fields are zero-initialized and MUST be set by start.ts
 *  (or squadrantd.ts for drivers) before any event, timer, or socket fires. */
export function buildContext(opts: SquadrantdOpts): DaemonContext {
  const stateRoot = opts.stateRoot ?? defaultStateRoot();
  const sockPath = opts.sockPath ?? DAEMON_SOCK_PATH;
  const store = createStore(stateRoot);
  const bootedAt = Date.now();
  const config = loadConfigOrLastGood();
  const taskTimeoutMs = config.defaults.taskTimeoutMs;
  const takeoverNudgeHours = config.defaults.takeoverNudgeHours;
  const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive;
  const spawn = opts.spawn ?? realSpawn;
  const resultsDir = join(stateRoot, "_results");
  mkdirSync(resultsDir, { recursive: true });
  const writeResult = (id: string, payload: string) => {
    const p = join(resultsDir, `${id}.txt`);
    writeFileSync(p, payload);
    return p;
  };
  const log = (m: string) =>
    process.stderr.write(`[squadrantd] ${new Date().toISOString()} ${m}\n`);

  return {
    opts,
    stateRoot,
    sockPath,
    store,
    bootedAt,
    lastSweepAt: { value: null },
    taskTimeoutMs,
    takeoverNudgeHours,
    isPidAlive,
    spawn,
    resultsDir,
    writeResult,
    log,
    attachConns: new Map(),
    inFlightHeadlessIds: new Set(),
    activeHeadlessKills: new Set(),
    livenessRegistry: (() => {
      const r = new LivenessRegistry({ path: join(stateRoot, "liveness.json") });
      r.load();
      return r;
    })(),
    activity: (() => {
      const a = new ActivityTracker({ path: join(stateRoot, "activity.json") });
      a.load();
      return a;
    })(),
    resendFirstTurn: opts.resendFirstTurn,
    // Late-bound — start.ts fills these before first use:
    d: null as unknown as ReturnType<typeof createDaemon>,
    notify: null as unknown as DaemonContext["notify"],
    daemonCmux: undefined,
    codexDriver: null as unknown as AgentDriver,
    opencodeBridge: null as unknown as OpencodeBridge,
    cmuxEventsBridge: null as unknown as CmuxEventsBridge,
    telegramBridge: undefined,
    routerService: undefined,
    notifyFault: opts.notifyFault ?? (() => {}),
    lifecycleSources: opts.lifecycleSources ?? [],
    broadcast: () => {},
    schedulePromotion: () => {},
    cancelPromotionsFor: () => {},
  };
}

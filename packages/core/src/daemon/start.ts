// src/control/daemon/start.ts
// Core daemon assembly: wires all daemon/* factories, runs boot recovery,
// starts timers, and returns the DaemonHandle.
// Concrete driver construction (CodexInteractiveDriver, DaemonCmux, etc.)
// lives in the host (squadrantd.ts) — this file stays free of those imports.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { forgetRun, PATROL_LABEL } from "@squadrant/patrol";
import { createPatrolWatch } from "./patrol-watch.js";
import { readdir } from "node:fs/promises";
import { createDaemon } from "./reduce.js";
import { createProbes, buildSurfaceProbe } from "./probes.js";
import { createDelivery } from "./delivery-loop.js";
import { deliverToCaptain } from "../captain-channel.js";
import { frameMessage } from "../squadrant-message.js";
import { createCaptainCompact, COMMANDER_COMPACT_FOCUS, compactBacklogCount, deliverCompactResume, COMPACT_RESUME_TEXT } from "./captain-compact.js";
import { createCaptainHold } from "./captain-hold.js";
import { createCaptainRestart } from "./captain-restart.js";
import { readCaptainAddress } from "../captain-record.js";
import { createCrewCompact } from "./crew-compact.js";
import { createPluginControl, type PluginControl } from "../plugin-control/index.js";
import { createPluginSubmit } from "../plugin-control/submit.js";
import { createPluginThread } from "../plugin-control/thread-rpc.js";
import { openPaneRecords, threadEventHandler } from "../plugin-control/pane-threads.js";
import { DEFAULT_MAX_THREADS } from "../threads.js";
import { createGateResolver } from "./gates.js";
import { createServer } from "./server.js";
import { rotateIfNeeded, mailboxStats, readCursor, readUndelivered, appendCaptainMessage, appendDispatchEntry } from "../mailbox.js";
import { createContextAdvisor, boundaryOf } from "../context-suggest.js";
import { readClaudeContext, contextTokens, meterTask } from "../context-meter.js";
import { createWarmNudger } from "../crew-warm-nudge.js";
import { applyKeptReports } from "../crew-signal.js";
import { PERMISSION_ANSWERED_NOTE } from "../state-machine.js";
import { writeExitMarker, consumeExitMarker, writeRunningMarker, readRunningMarker, removeRunningMarker } from "./exit-marker.js";
import { formatDownAlertText } from "./down-alert.js";
import { projectHealth, deriveCaptainState, type ComponentHealth } from "../liveness.js";
import type { DaemonSnapshotInputs } from "../snapshot.js";
import {
  TERMINAL_STATES, ensureCmuxAutoConfig, loadProjectOverride, resolveContextBudget,
  stateRoot as defaultStateRoot, pluginControlSocketPath, resolvePluginControlMode, workspacePath, workspaceTitle, daemonLogPath, isolatedConfigDir, patrolOn, legacyDaemonLogPath, resolveReadPath,
  reportFault,
} from "@squadrant/shared";
import { loadConfigOrLastGood } from "../daemon-config.js";
import { distBuiltAt, gatherLogStats, gatherStoreStats, gatherResults } from "./snapshot-gather.js";
import type { SquadrantdOpts, DaemonContext } from "./context.js";
import { SUSPENSION_TICK_MS } from "./suspensions.js";
import { createStatusRuntime, feedEvent } from "./status-observer.js";
import { createDaemonPlanner, createRoleRestart } from "./planner.js";

const CURSOR_SUBSCRIBER = "captain";
const SNAPSHOT_LOG_WINDOW_MS = 60 * 60 * 1000;

export interface DaemonHandle {
  /** `reason` is folded into the exit log line (e.g. "SIGTERM", "SIGINT") so a
   *  restart is diagnosable from the log instead of inferred (#535). */
  stop(reason?: string): Promise<void>;
  tickDelivery: (() => Promise<void>) | undefined;
  tickProbe: (() => Promise<void>) | undefined;
  /** #589: the mailbox-rotation tick, exposed for tests — also touches the
   *  running-marker heartbeat (see exit-marker.ts). undefined when rotation
   *  is disabled (rotationIntervalMs <= 0). */
  tickRotation: (() => Promise<void>) | undefined;
}

/** Wire all daemon/* factories, run boot recovery, start timers.
 *  ctx must already have: attach handlers, codexDriver, opencodeBridge,
 *  cmuxEventsBridge, daemonCmux, daemonDirectCmux set on it by the host. */
export function startDaemon(ctx: DaemonContext, opts: SquadrantdOpts, pkgVersion: string): DaemonHandle {
  const {
    stateRoot, store, log, isPidAlive, resultsDir,
    taskTimeoutMs, inFlightHeadlessIds, activeHeadlessKills,
    broadcast, cancelPromotionsFor,
  } = ctx;
  const { daemonCmux } = ctx;

  const probes = createProbes(ctx);
  // #595: built before createDelivery so reapOrphanedCrews can be gated on the
  // crew's own surface liveness instead of the captain's alone.
  const surfaceProbe = buildSurfaceProbe(ctx, probes, daemonCmux);
  const { defaultNotify, deliveryTick: initialDeliveryTick, deliveryStats, inFlightDelivery } = createDelivery(ctx, daemonCmux, surfaceProbe);
  // Compose the Telegram outbound push onto the notify fan-out: a captain
  // notification also pushes to the project's Telegram topic. When no bridge is
  // configured, notify is the base function unchanged (zero behavior change).
  // pushLifecycle is best-effort and never throws (the bridge swallows errors),
  // so it can't delay or break captain delivery.
  // #1298: in a project that runs the commander, the task records take crew notices (Telegram included).
  const planner = createDaemonPlanner(ctx);
  ctx.planner = planner;
  const mailboxNotify = opts.notify ?? defaultNotify;
  const baseNotify: typeof mailboxNotify = (args) => (planner.routeNotice(args) ? undefined : mailboxNotify(args));
  const notify: DaemonContext["notify"] = ctx.telegramBridge
    ? async (args) => {
        if (planner.routeNotice(args)) return;
        await mailboxNotify(args);
        ctx.telegramBridge!.pushLifecycle(args.project, args.event);
      }
    : baseNotify;
  // #704: DaemonContext.notify is documented as late-bound by start.ts (see
  // context.ts's "d, notify, broadcast, etc." comment) but was never actually
  // assigned — probes.ts's interactive-probe needs a direct notify call for its
  // notify-only task.warn push (task.warn is a reducer no-op, so routing it
  // through ctx.d.handle() alone would never fire a captain push).
  ctx.notify = notify;

  const ingest = (project: string) => (e: import("@squadrant/shared").ControlEvent) =>
    void ctx.d.handle({ kind: "event", project, event: e });

  // #1112: awake-time clock. Budgets exclude time the machine was suspended and pause
  // for a post-wake grace window.
  // status.enabled=false turns the clock and observer off (budgets go back to wall time).
  // #1112 P1: the observer records conditions + incidents under <stateRoot>/status/; it never changes alerts.
  const status = createStatusRuntime(loadConfigOrLastGood().status, stateRoot, log);
  const suspensions = status?.clock;
  const observer = status?.observer;
  observer?.flush(true);
  const tickClock = (): void => status?.tick();
  const d = createDaemon({
    store, now: () => Date.now(), isPidAlive, notify, taskTimeoutMs, takeoverNudgeHours: ctx.takeoverNudgeHours,
    awakeElapsed: suspensions?.awakeElapsed, timersPaused: suspensions?.paused,
    onEvent: (rec, ev, at) => {
      if (observer) feedEvent(observer, rec, ev);
      planner.onCrewEvent(rec, ev, at);
    },
    isSurfaceAlive: surfaceProbe,
    resendFirstTurn: ctx.resendFirstTurn,
    recordDispatch: (rec) => appendDispatchEntry({ stateRoot: ctx.stateRoot, project: rec.project, taskRecord: rec }),
    launchHeadless: opts.launchHeadless!,
    isHeadlessInFlight: (id) => inFlightHeadlessIds.has(id),
    launchInteractive: async (rec) => {
      if (rec.provider === "codex") {
        await ctx.codexDriver.dispatch(rec as any);
        return;
      }
      if (rec.provider === "claude") {
        ingest(rec.project)({ type: "task.started", id: rec.id });
        return;
      }
      if (rec.provider === "opencode") {
        ingest(rec.project)({ type: "task.started", id: rec.id });
        if (rec.serverPort) ctx.opencodeBridge.start({ taskId: rec.id, port: rec.serverPort });
        return;
      }
      throw new Error(
        `interactive mode is not yet implemented for provider '${rec.provider}'; only 'codex', 'claude', and 'opencode' are supported`,
      );
    },
    resolveInteractiveGate: createGateResolver(ctx),
  });

  ctx.d = d;
  // #1298: a crew that works on a task record is its holder from the moment it is dispatched.
  const dispatchAndHandle = d.handle.bind(d);
  d.handle = async (req) => {
    if (req.kind === "dispatch" && req.record.plannerTask && planner.enabled(req.record.project)) {
      const r = req.record;
      planner.holder(r.project, r.plannerTask!, { role: "crew", name: r.name ?? r.id.slice(0, 8), agent: r.provider, crewTaskId: r.id, ...(r.sessionId ? { sessionId: r.sessionId } : {}), ...(r.cwd ? { cwd: r.cwd } : {}) });
    }
    return dispatchAndHandle(req);
  };

  // #1015: boundary-based rollover suggestions. Suggest/warn only — appends one
  // line to the captain mailbox and never compacts anything. Built only when the
  // host supplies a captain-transcript lookup.
  const captainTranscript = opts.captainTranscript;
  const advisor = captainTranscript
    ? createContextAdvisor({
        now: () => Date.now(),
        budgetFor: (project) => resolveContextBudget(loadConfigOrLastGood().defaults.contextBudget, loadProjectOverride(project)),
        captainTokens: (project) => {
          const p = captainTranscript(project);
          return p ? contextTokens(readClaudeContext(p)) : null;
        },
        hasOpenQuestion: (project) => store.list(project).some((t) => t.state === "blocked" && !t.operatorHold),
        mailboxBacklog: async (project) => {
          const cursor = await readCursor({ stateRoot, project, subscriber: CURSOR_SUBSCRIBER });
          return (await mailboxStats(stateRoot, project)).maxSeq > (cursor?.lastAckedSeq ?? 0);
        },
        // #1298: the commander keeps nothing in its context, so a full one is simply compacted.
        enqueue: async (project, text) => (planner.enabled(project)
          ? ctx.requestCaptainCompact?.(project, COMMANDER_COMPACT_FOCUS)
          : appendCaptainMessage({ stateRoot, project, text, source: "daemon" })),
        log,
      })
    : undefined;
  if (advisor) {
    // Watch task transitions for boundaries: a crew reached done / was closed,
    // or its blocked question was answered. Observation only — the result and
    // errors of the real handler pass through untouched.
    const handle = d.handle.bind(d);
    d.handle = async (req) => {
      const target = req.kind === "event" ? { project: req.project, id: req.event.id }
        : req.kind === "reply" ? { project: req.project, id: req.id } : null;
      const before = target ? store.get(target.project, target.id)?.state : undefined;
      const res = await handle(req);
      if (target && before) {
        const after = store.get(target.project, target.id)?.state;
        const kind = boundaryOf(before, after);
        if (kind) advisor.noteBoundary(target.project, kind);
      }
      return res;
    };
  }

  // #1126: warm-compact nudge — one captain line per idle period for an idle, large-context crew
  // whose prompt cache is about to expire. Nudge only; never compacts.
  let crewHasPane: ((project: string, name: string) => Promise<boolean>) | undefined;
  const warmNudger = createWarmNudger({
    now: () => Date.now(),
    budgetFor: (project) => resolveContextBudget(loadConfigOrLastGood().defaults.contextBudget, loadProjectOverride(project)),
    tasks: (project) => store.list(project),
    crewTokens: (t) => contextTokens(meterTask(t)),
    hasLiveSurface: async (project, name) => (crewHasPane ? crewHasPane(project, name) : false),
    enqueue: (project, text) => appendCaptainMessage({ stateRoot, project, text, source: "daemon" }),
    log,
  });

  // ── Health + snapshot ─────────────────────────────────────────────────────

  async function buildHealth(only?: string): Promise<ComponentHealth[]> {
    const config = loadConfigOrLastGood();
    const now = Date.now();
    const known = new Set<string>([
      ...Object.keys(config.projects),
      ...store.listAll().map((t) => t.project),
    ]);
    const names = only ? [only] : [...known];
    const out: ComponentHealth[] = [];
    for (const project of names) {
      const proj = config.projects[project];
      const captainName = workspaceTitle(project, proj);
      // Captain liveness from the ground-truth registry (Task 4) — runtime
      // snapshot + pid floor, survives daemon restart (§4.1/§4.5).
      const capEntry = ctx.livenessRegistry.get(project);
      const deferral = deliveryStats(project);
      out.push(
        ...projectHealth({
          project, now, captainName, commander: proj?.commander === true,
          captainStopped: null,
          captainState: deriveCaptainState(capEntry),
          commandPresent: null,
          crews: store.list(project),
          // #579/#484 Gap 3: surface the same deferral stats already exposed to
          // the snapshot (line ~135 below) on the health row too, so `squadrant
          // doctor` / `squadrant status --detailed` show a stuck delivery with
          // zero configuration.
          captainDeferral: deferral && { ...deferral, ...(deferral.stuck ? { waiting: (await readUndelivered(stateRoot, project)).length } : {}) },
        }),
      );
    }
    return out;
  }

  async function gatherSnapshotInputs(now: number): Promise<DaemonSnapshotInputs> {
    // #983 6a: the log lives in <stateRoot>/logs (= logsRoot() for the real
    // daemon). launchd keeps writing the legacy ~/.config path until its plist
    // is reloaded, so the real daemon falls back to it while the new file is absent.
    const logPath = stateRoot === defaultStateRoot()
      ? resolveReadPath(daemonLogPath(), legacyDaemonLogPath())
      : join(stateRoot, "logs", "squadrantd.log");
    const tier2Projects = opts.registeredProjects ?? Object.keys(loadConfigOrLastGood().projects);
    const projects = await Promise.all(
      tier2Projects.map(async (project) => {
        const cursor = await readCursor({ stateRoot, project, subscriber: CURSOR_SUBSCRIBER });
        const storeStats = gatherStoreStats(store, stateRoot, project);
        return {
          project,
          mailbox: await mailboxStats(stateRoot, project),
          lastAckedSeq: cursor?.lastAckedSeq ?? 0,
          storeByState: storeStats.byState,
          corruptCount: storeStats.corruptCount,
          deferral: deliveryStats(project),
          routerUsage: ctx.routerService?.usage(project),
        };
      }),
    );
    return {
      pid: process.pid,
      processStartedAt: ctx.bootedAt,
      version: pkgVersion,
      distBuiltAt: distBuiltAt(),
      lastSweepAt: ctx.lastSweepAt.value,
      sweepCadenceMs: opts.sweepMs ?? 30_000,
      log: gatherLogStats(logPath, now, SNAPSHOT_LOG_WINDOW_MS),
      telegram: ctx.telegramBridge
        ? { configured: true, ...ctx.telegramBridge.health() }
        : { configured: false, polling: false, lastSuccessfulPollAt: null, lastError: null, lastErrorAt: null },
      lifecycleSources: [
        ...ctx.lifecycleSources.map((s) => ({ name: s.name, ...(s.health?.() ?? { active: true, error: null }) })),
        ...(ctx.activityHealth ? [{ name: "claude-activity", ...ctx.activityHealth() }] : []),
      ],
      health: await buildHealth(),
      projects,
      results: gatherResults(resultsDir),
    };
  }

  // ── Boot recovery ─────────────────────────────────────────────────────────

  const applyKept = () => applyKeptReports(stateRoot, (req) => d.handle(req), log)
    ?.catch((e: unknown) => log(`applying kept reports failed: ${(e as Error).message}`));
  // #1312: no hook fires when a permission prompt is answered; the session's status does.
  ctx.activity.onAnswered = (s) => {
    if (s.role !== "crew" || !s.paneKey.startsWith("crew:")) return;
    void d.handle({ kind: "event", project: s.project, event: { type: "task.progress", id: s.paneKey.slice("crew:".length), note: PERMISSION_ANSWERED_NOTE } })
      .catch((e: unknown) => log(`answered prompt of ${s.paneKey}: ${(e as Error).message}`));
  };

  void (async () => {
    try { planner.boot(); }
    catch (e) { log(`planner boot failed: ${(e as Error).message}`); }
    const kept = applyKept(); // before reconcile: what a crew said counts before what its tab looks like now
    if (kept) await kept;
    try { await d.reconcile(); }
    catch (e) { log(`reconcile on boot failed: ${(e as Error).message}`); }

    // Restart-reattach: reattach live codex crews. Guard against the storm
    // (each reattach re-spawns per-thread MCP servers). Skip terminal and stale tasks.
    // Inline predicate avoids importing from the concrete codex driver module.
    const bootNow = Date.now();
    const REATTACH_STALE_MS = 10 * 60_000;
    for (const rec of store.listAll()) {
      if (rec.provider !== "codex" || rec.mode !== "interactive") continue;
      if (TERMINAL_STATES.has(rec.state)) continue;
      // Inline of shouldReattachCodex (concrete driver module stays in host).
      const lastAttempt = rec.attempts?.at(-1);
      const last = lastAttempt?.lastHeartbeatAt ?? rec.lastHeartbeat ?? 0;
      if (bootNow - last > REATTACH_STALE_MS) continue;
      if (!lastAttempt?.resumeRef) continue;
      ctx.codexDriver.reattach(rec).catch((e: unknown) => {
        log(`reattach failed for ${rec.id}: ${(e as Error).message}`);
      });
    }

    // Re-subscribe opencode SSE bridge after a daemon bounce.
    for (const rec of store.listAll()) {
      if (rec.provider !== "opencode" || rec.mode !== "interactive") continue;
      if (TERMINAL_STATES.has(rec.state)) continue;
      if (!rec.serverPort) continue;
      ctx.opencodeBridge.start({ taskId: rec.id, port: rec.serverPort });
    }

    // B1: start cmux native-events bridge. Skipped under vitest unless injected.
    const enableCmuxEvents = loadConfigOrLastGood().defaults.cmuxEventsBridge !== false;
    const cmuxEventsSafe = !!opts.cmuxEventsBridge || !process.env.VITEST;
    if (enableCmuxEvents && cmuxEventsSafe) {
      try { ctx.cmuxEventsBridge.start(); }
      catch (e) { log(`cmux events bridge start failed: ${(e as Error).message}`); }
    }

    // Telegram inbound long-poll (opt-in). The real bridge is only constructed
    // by the host when config.telegram is present and not under vitest, so
    // ctx.telegramBridge here is either that real bridge or an injected fake.
    if (ctx.telegramBridge) {
      try { ctx.telegramBridge.start(); }
      catch (e) { log(`telegram bridge start failed: ${(e as Error).message}`); }
    }

    // Router shim (opt-in #774). Constructed by the host only when
    // config.defaults.router is present; starting it is best-effort — a bind
    // failure must not take the daemon down.
    if (ctx.routerService) {
      void ctx.routerService.start()
        .then(() => log(`router: listening ${ctx.routerService!.url()}`))
        .catch((e) => {
          log(`router service start failed: ${(e as Error).message}`);
          reportFault({ area: "router", what: "the router did not start, so no session can use another model", error: e, first: true });
        });
    }

    // #348: cmux socket auto-config on boot.
    const autoConfigSafe = !!opts.runCmuxAutoConfig || !process.env.VITEST;
    if (autoConfigSafe) {
      try {
        const r = await (opts.runCmuxAutoConfig ?? ensureCmuxAutoConfig)();
        if (r.configChanged) log(`cmux autoconfig: wrote automation socket mode to ${r.configPath}`);
        if (r.needsRestart && r.promptedThisRun) {
          log("cmux autoconfig: socket still rejects the daemon — restart cmux to enable daemon-direct delivery");
        }
      } catch (e) {
        log(`cmux autoconfig failed: ${(e as Error).message}`);
      }
    }
  })();

  // ── Server + timers ───────────────────────────────────────────────────────

  const server = createServer(ctx, { buildHealth, gatherSnapshotInputs, cancelPromotionsFor, broadcast });
  // #535: greppable boot marker — a restart must be diagnosable from the log,
  // never inferred from process START time.
  log(`boot pid=${process.pid} version=${pkgVersion} socket=${ctx.sockPath} stateRoot=${stateRoot}`);

  // #589: read back the previous exit marker (if any) and surface the gap
  // between that exit and this boot — the 2026-07-20 outage's 23-minutes-awake
  // silent gap must be visible from the log alone next time, not reconstructed
  // after the fact from unrelated timestamps.
  const bootTs = new Date().toISOString();
  {
    const sendDownAlert = (startTs: string, endTs: string, minutes: number, reasonText: string) => {
      const text = formatDownAlertText({ startTs, endTs, minutes, reasonText });
      // Same project-list source as the Tier 2 snapshot below — injectable
      // for tests, defaults to every configured project in production.
      const alertProjects = opts.registeredProjects ?? Object.keys(loadConfigOrLastGood().projects);
      for (const project of alertProjects) {
        appendCaptainMessage({ stateRoot, project, text, source: "daemon" })
          .catch((e) => log(`boot-gap alert failed project=${project}: ${(e as Error).message}`));
      }
    };

    const { marker, gapMs } = consumeExitMarker(stateRoot);
    // Read BEFORE writing this boot's own fresh running marker below.
    const prevRunning = readRunningMarker(stateRoot);
    // #1112: the downtime/sleep between the previous daemon's last sign of life and
    // this boot must not count against awake-time budgets (a restart after an
    // overnight sleep would otherwise fire the task ceiling at once).
    {
      const prevTs = marker?.ts ?? prevRunning?.lastHeartbeatTs;
      const prevMs = prevTs ? new Date(prevTs).getTime() : NaN;
      if (Number.isFinite(prevMs) && suspensions) {
        const gap = suspensions.recordBootGap(prevMs, Date.now());
        if (gap) observer?.noteSuspension(gap);
      }
    }
    if (marker) {
      log(`previous exit ts=${marker.ts} reason=${marker.reason} gap=${((gapMs ?? 0) / 1000).toFixed(1)}s`);
      if ((gapMs ?? 0) > 60_000) sendDownAlert(marker.ts, bootTs, Math.round((gapMs ?? 0) / 60_000), marker.reason);
    } else if (prevRunning) {
      // #589: a running marker survived with no exit marker to explain it —
      // the prior daemon died without running any JS shutdown code (SIGKILL,
      // OOM, power loss). Without this heartbeat marker, this is exactly the
      // silent case #589 is about: it would read as "previous exit: none",
      // indistinguishable from a genuine first boot.
      const lastHeartbeatMs = new Date(prevRunning.lastHeartbeatTs).getTime();
      const uncleanGapMs = Math.max(0, Date.now() - lastHeartbeatMs);
      log(`previous exit: UNCLEAN (no marker; last heartbeat ${prevRunning.lastHeartbeatTs}, gap=${(uncleanGapMs / 1000).toFixed(1)}s)`);
      if (uncleanGapMs > 60_000) {
        sendDownAlert(
          prevRunning.lastHeartbeatTs, bootTs, Math.round(uncleanGapMs / 60_000),
          "unclean/unknown — no exit marker, likely SIGKILL/OOM/power-loss",
        );
      }
    } else {
      log("previous exit: none (clean or first boot)");
    }
    // A fresh running marker for THIS boot, regardless of which branch above
    // fired — the rotation-tick heartbeat below re-touches lastHeartbeatTs.
    writeRunningMarker(stateRoot, { pid: process.pid, bootTs, lastHeartbeatTs: bootTs }, log);
  }

  let deliveryTick: (() => Promise<void>) | undefined = initialDeliveryTick;
  let probeTick: (() => Promise<void>) | undefined;

  if (daemonCmux) {
    probeTick = probes.buildInteractiveProbe({
      cmux: daemonCmux,
      onError: observer ? (rec, cls, text) => observer.sessionError(rec.project, rec.id, cls, "probe", text) : undefined,
    });
  }

  let deliveryTimer: NodeJS.Timeout | undefined;
  if (daemonCmux && opts.sweepMs && opts.sweepMs > 0) {
    deliveryTimer = setInterval(() => {
      void deliveryTick!().catch((e: unknown) => log(`delivery tick error: ${(e as Error).message}`));
    }, 1000);
    deliveryTimer.unref?.();
  }

  let compactTimer: NodeJS.Timeout | undefined;
  let abandonCompacts: (() => Promise<unknown>) | undefined;
  let pluginControl: PluginControl | undefined;
  if (daemonCmux) {
    // #1245: the in-session module's control socket; mode is read per offer (no bounce).
    pluginControl = createPluginControl({
      socketPath: pluginControlSocketPath(stateRoot),
      log,
      mode: () => resolvePluginControlMode(loadConfigOrLastGood().defaults),
      // #1196: pane-thread hello list and park/lost events; the registry exists once createPluginControl returns.
      threads: {
        openPane: (project) => openPaneRecords(stateRoot, project),
        onEvent: (ev) => threadEventHandler({
          route: pluginControl!.registry, stateRoot, workspaceDir: (project) => workspacePath(project), now: () => new Date(), log,
          saveDecisionDocument: opts.saveDecisionDocument,
        })(ev),
      },
    });
    const captainNotify = async (project: string, text: string) => {
      await Promise.resolve(ctx.notifyFault(project, text));
      ctx.telegramBridge?.pushRaw(project, text);
    };
    // #1179: one delivery hold, shared by compact and restart.
    const captainHold = createCaptainHold();
    const captainActivity = (project: string) => ctx.activity.get(`captain:${project}`);
    const compact = createCaptainCompact({
      cmux: daemonCmux,
      log,
      hold: captainHold,
      activity: captainActivity,
      injectedSurfaces: ctx.opts.captainSurfaces,
      plugin: pluginControl.registry,
      notify: captainNotify,
      // #1266: a message held for approval does not hold a compact up: it is offered again afterwards.
      undeliveredCount: async (project) => (deliveryStats(project)?.reason === "held" ? 0 : compactBacklogCount(stateRoot, project)),
      deliveryBusy: (project) => ctx.deliveryBusy?.(project) ?? false,
      // #1038: straight over the peer channel (not the mailbox — the compact hold gates that, and a
      // pane fallback would type over the compact). Claude Code queues it until the compact ends.
      resume: async (project) => {
        const agent = ctx.captainAgentFor?.(project);
        const channel = ctx.captainAgentFor ? (agent ? ctx.captainChannels?.[agent] : undefined) : ctx.captainChannel;
        await deliverCompactResume(project, COMPACT_RESUME_TEXT, {
          sendOverChannel: () => deliverToCaptain(project, frameMessage({ from: "daemon", project, kind: "compact.resume" }, COMPACT_RESUME_TEXT), { channel, mode: ctx.captainChannelMode?.() ?? "off", log }),
          enqueue: (p, text) => appendCaptainMessage({ stateRoot, project: p, text, source: "daemon" }),
          log,
        });
      },
    });
    ctx.plugin = pluginControl.registry;
    ctx.pluginSubmit = createPluginSubmit({
      route: pluginControl.registry,
      log,
      notify: captainNotify,
      projectOfTask: (id) => store.listAll().find((t) => t.id === id)?.project,
    });
    ctx.pluginThread = createPluginThread({
      route: pluginControl.registry,
      stateRoot,
      maxThreads: () => loadConfigOrLastGood().defaults.maxThreads ?? DEFAULT_MAX_THREADS,
      workspaceDir: (project) => workspacePath(project),
      saveDecisionDocument: opts.saveDecisionDocument,
      now: () => new Date(),
      log,
    });
    ctx.requestCaptainCompact = compact.request;
    ctx.captainDeliveryHeld = captainHold.held;
    ctx.captainHoldReason = captainHold.reason;
    ctx.captainCompactDone = compact.compactDone;
    const captainAgent = (project: string) =>
      ctx.captainAgentFor?.(project) ?? readCaptainAddress(stateRoot, project)?.agent ?? loadConfigOrLastGood().defaults.roles?.captain?.agent;
    const restart = createCaptainRestart({
      cmux: daemonCmux,
      log,
      hold: captainHold,
      resolveSurface: compact.resolveSurface,
      activity: captainActivity,
      agentFor: captainAgent,
      plugin: pluginControl.registry,
      signal: (pid) => { process.kill(pid, "SIGTERM"); },
      channelExpected: (project) => (captainAgent(project) ?? "claude") === "claude" && (ctx.captainChannelMode?.() ?? "off") !== "off",
      host: () => ctx.captainRestartHost,
      deliveryBusy: (project) => ctx.deliveryBusy?.(project) ?? false,
      notify: captainNotify,
    });
    ctx.requestCaptainRestart = restart.request;
    ctx.captainRestartState = restart.state;
    const crewCompact = createCrewCompact({
      cmux: daemonCmux,
      log,
      tasks: (project) => store.list(project),
      notify: (project, text) => appendCaptainMessage({ stateRoot, project, text, source: "daemon" }),
      endTurn: (project, id) => ingest(project)({ type: "task.turn.completed", id, turnId: "compact" }),
      plugin: pluginControl.registry,
    });
    crewHasPane = crewCompact.hasPane;
    ctx.requestCrewCompact = crewCompact.request;
    ctx.cancelCrewCompact = crewCompact.cancel;
    ctx.crewCompactHolds = crewCompact.holdsCrew;
    ctx.crewCompactBegin = crewCompact.compactBegin;
    ctx.crewCompactDone = crewCompact.compactDone;
    const roleRestart = createRoleRestart(ctx, daemonCmux, captainNotify);
    abandonCompacts = () => Promise.all([compact.abandon(), crewCompact.abandon()]);
    if (opts.sweepMs && opts.sweepMs > 0) {
      compactTimer = setInterval(() => {
        void compact.tick(); void crewCompact.tick(); void restart.tick(); void roleRestart.tick();
        try { planner.tick(); } catch (e) { log(`planner tick failed: ${(e as Error).message}`); }
      }, 1000);
      compactTimer.unref?.();
    }
  }

  let probeTimer: NodeJS.Timeout | undefined;
  if (daemonCmux && opts.sweepMs && opts.sweepMs > 0) {
    probeTimer = setInterval(() => {
      void probeTick!().catch((e: unknown) => log(`probe tick error: ${(e as Error).message}`));
    }, 10_000);
    probeTimer.unref?.();
  }

  // #1112: own heartbeat so a wake is recorded even when nothing else is due.
  let suspensionTimer: NodeJS.Timeout | undefined;
  if (suspensions && opts.sweepMs && opts.sweepMs > 0) {
    suspensionTimer = setInterval(tickClock, SUSPENSION_TICK_MS);
    suspensionTimer.unref?.();
  }

  let timer: NodeJS.Timeout | undefined;
  if (opts.sweepMs && opts.sweepMs > 0) {
    let sweeping = false;
    timer = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      ctx.lastSweepAt.value = Date.now();
      tickClock(); // detect a wake BEFORE the sweep reads awake time
      void applyKept(); // one kept just after boot
      observer?.syncSessions(store.listAll().filter((r) => !TERMINAL_STATES.has(r.state)).map((r) => ({ project: r.project, id: r.id })));
      void d.sweep()
        .catch((e: unknown) => log(`sweep failed: ${(e as Error).message}`))
        .finally(() => { sweeping = false; });
    }, opts.sweepMs);
    timer.unref?.();
  }

  // #1015: evaluate pending boundaries / hard threshold. Cheap: transcript tail reads are mtime-cached.
  let contextTimer: NodeJS.Timeout | undefined;
  if (opts.sweepMs && opts.sweepMs > 0) {
    contextTimer = setInterval(() => {
      const projects = opts.registeredProjects ?? Object.keys(loadConfigOrLastGood().projects);
      void advisor?.tick(projects);
      // #1298: a commander does not look after crews, so it gets no nudge about them.
      void warmNudger.tick(projects.filter((p) => !planner.enabled(p)));
    }, 15_000);
    contextTimer.unref?.();
  }

  // Patrol's own run is a launchd job; here only its absence is noticed. An isolated (dev) daemon has none, unless a
  // test names the label of its own.
  let patrolTimer: NodeJS.Timeout | undefined;
  const patrolLabel = process.env.SQUADRANT_PATROL_LABEL ?? (isolatedConfigDir() ? undefined : PATROL_LABEL);
  if (patrolLabel && process.platform === "darwin" && opts.sweepMs && opts.sweepMs > 0) {
    const job = `gui/${process.getuid?.() ?? 0}/${patrolLabel}`;
    const launchctl = (args: string[]) => { execFileSync("launchctl", args, { stdio: "ignore" }); };
    const watch = createPatrolWatch({
      stateRoot, now: () => Date.now(),
      on: () => patrolOn(loadConfigOrLastGood()),
      off: () => forgetRun(stateRoot),
      registered: () => { try { launchctl(["print", job]); return true; } catch { /* harmless: an error is the answer: it is not registered */ return false; } },
      start: () => { try { launchctl(["kickstart", job]); } catch (e) { log(`patrol could not be started: ${(e as Error).message}`); } },
    });
    patrolTimer = setInterval(() => watch.tick(), 60_000);
    patrolTimer.unref?.();
  }

  const rotationInterval = opts.rotationIntervalMs ?? 60_000;
  const mboxCfg = {
    maxBytes: opts.mailboxConfig?.maxBytes ?? 5 * 1024 * 1024,
    maxAgeMs: opts.mailboxConfig?.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000,
    keepCount: opts.mailboxConfig?.keepCount ?? 3,
  };
  let rotationTimer: NodeJS.Timeout | undefined;
  let rotationTick: (() => Promise<void>) | undefined;
  if (rotationInterval > 0) {
    const inboxPath = join(stateRoot, "inbox");
    rotationTick = async () => {
      try {
        let entries: string[];
        try { entries = await readdir(inboxPath); } catch { /* harmless: nothing was ever put into the inbox */ return; }
        const projects = new Set(
          entries.filter((e) => e.endsWith(".log")).map((e) => e.slice(0, -".log".length)),
        );
        for (const project of projects) await rotateIfNeeded({ stateRoot, project, ...mboxCfg });
        await opts.knowledgeTick?.();
      } catch (e) {
        log(`rotation timer error: ${(e as Error).message}`);
      } finally {
        // #589: this timer is the daemon's existing ~60s cadence — piggyback
        // the running-marker heartbeat on it rather than adding a new timer.
        writeRunningMarker(stateRoot, { pid: process.pid, bootTs, lastHeartbeatTs: new Date().toISOString() }, log);
      }
    };
    rotationTimer = setInterval(() => { void rotationTick!(); }, rotationInterval);
    rotationTimer.unref?.();
  }

  return {
    async stop(reason = "requested"): Promise<void> {
      // #589/#590: capture signal-source evidence (ppid, whether launchd is
      // the parent, process uptime) and the in-flight delivery state BEFORE
      // any async teardown — Node gives no siginfo for who sent a signal, so
      // ppid + uptime + in-flight delivery is the evidence actually available,
      // and it must be captured synchronously so it lands even if the caller
      // fires-and-forgets stop() (the historical #535 bug).
      const ppid = process.ppid;
      const uptimeMs = Math.round(process.uptime() * 1000);
      const inFlight = inFlightDelivery();
      planner.stop();
      log(
        `exit pid=${process.pid} reason=${reason} ppid=${ppid} launchd=${ppid === 1} ` +
        `uptimeMs=${uptimeMs} inFlightDelivery=${inFlight ? `${inFlight.project}#${inFlight.seq}(defers=${inFlight.deferCount})` : "none"}`,
      );
      writeExitMarker(stateRoot, { ts: new Date().toISOString(), pid: process.pid, reason, ppid, uptimeMs, inFlightDelivery: inFlight }, log);
      // #589: a graceful stop diagnoses itself (the exit marker above) — the
      // running marker's only job is flagging an UNCLEAN death, so remove it
      // here. Its absence next boot (alongside the fresh exit marker) is what
      // marks this shutdown as clean, not unclean.
      removeRunningMarker(stateRoot, log);
      if (deliveryTimer) clearInterval(deliveryTimer);
      if (compactTimer) clearInterval(compactTimer);
      if (patrolTimer) clearInterval(patrolTimer);
      if (probeTimer) clearInterval(probeTimer);
      if (contextTimer) clearInterval(contextTimer);
      if (timer) clearInterval(timer);
      if (suspensionTimer) clearInterval(suspensionTimer);
      observer?.flush(true);
      if (rotationTimer) clearInterval(rotationTimer);
      try { ctx.cmuxEventsBridge.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
      try { ctx.telegramBridge?.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
      try { ctx.codexDriver.stop?.(); } catch { /* harmless: the daemon ends, and this ends with it */ }
      for (const kill of ctx.activeHeadlessKills) kill();
      try { await abandonCompacts?.(); } catch (e) { log(`compact notices on stop failed: ${(e as Error).message}`); }
      try { await pluginControl?.close(); } catch { /* harmless: the daemon ends, and this ends with it */ }
      try { await ctx.routerService?.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
      return new Promise<void>((resolve) => server.close(() => { log(`exit-complete pid=${process.pid}`); resolve(); }));
    },
    tickDelivery: deliveryTick,
    tickProbe: probeTick,
    tickRotation: rotationTick,
  };
}

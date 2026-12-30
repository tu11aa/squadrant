// src/squadrantd.ts — host: constructs concrete drivers + thin shim.
// All daemon logic lives in daemon/start.ts; this file owns only the
// concrete class instantiation and the launchd entry guard.
import "./lib/suppress-sqlite-warning.js";
import { homedir } from "node:os";
import { join, dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, statSync, existsSync } from "node:fs";
import { buildContext, tickKnowledgeSchedule, maybeRunProfileBridge, bootProfileBridge } from "@squadrant/core";
import { createAttach } from "@squadrant/core";
import { startDaemon } from "@squadrant/core";
import { isDaemonSocketLive } from "@squadrant/core";
import { captainTranscriptPath } from "./lib/captain-context.js";
import { resendFirstTurnViaModule } from "./lib/first-turn-resend.js";
import { writeExitMarker } from "@squadrant/patrol";
import { appendCaptainMessage, readCursor, createTelegramClient, createTelegramBridge, createEnsureCaptainAlive, createRouterService, shouldBuildRouterService, createInboundLifecycle, createCaptainPaneReader, notePaneScreen } from "@squadrant/core";
import { reduceLifecycle } from "@squadrant/core";
import type { TelegramBridge } from "@squadrant/core";
import type { LifecycleSnapshot, LifecycleSourceDeps } from "@squadrant/core";
import type { TelegramConfig } from "@squadrant/shared";
import { createRunCommand, createIsCaptainAlive, createLaunch } from "@squadrant/core";
import { frameFirstTurn, firstTurnResendMessage } from "@squadrant/core";
import { createEventsSource } from "@squadrant/core";
export type { SquadrantdOpts } from "@squadrant/core";
export { defaultIsPidAlive } from "@squadrant/core";
export { discoverCaptainSurface } from "@squadrant/core";
import type { AttachFrame, SessionActivity } from "@squadrant/core";
import { crewTag } from "@squadrant/core";
import type { PaneRef, TaskRecord, ControlEvent } from "@squadrant/shared";
import { runHeadless, CodexInteractiveDriver, OpencodeSseBridge, CodexAppServerSource,
         ClaudePeerRegistrySource, ClaudeActivityAdapter, createOpencodeFactAdapter, syncShippedOpencodeSkills } from "@squadrant/agents";
import { CmuxEventsBridge, DaemonCmux, NativeHookSource, resendCrewFirstTurn, RuntimeRegistry } from "@squadrant/workspaces";
import {
  loadConfig, reportFault, resolveCaptainChannelMode, TERMINAL_STATES, DAEMON_SOCK_PATH, CONFIG_DIR, DEFAULT_CONFIG_PATH,
  stateRoot as defaultStateRoot, legacyStateDir, seedStateFromLegacy, isolatedConfigDir, linkEntrySkills, runtimeDir, slotTabTitles, workspaceTitles,
  reportDamaged,
} from "@squadrant/shared";
import { loadConfigOrLastGood } from "@squadrant/core";
import { createCmuxDriver } from "@squadrant/workspaces";
import { createCmuxNotifier, NotifierRegistry } from "@squadrant/workspaces";
import { resolveHookTask } from "./lib/cmux-hook-attribution.js";
import { hookCliCmd } from "./lib/hook-command.js";
import { removeCrewHookLeftovers } from "./lib/crew-hook-leftovers.js";
import { maybeBroadcastDaemonRestart } from "./lib/daemon-restart-broadcast.js";
import { runDaemonUpdateCheck, UPDATE_TICK_MS } from "./lib/daemon-update-notice.js";
import { createWorkspaceTick } from "./lib/workspace-tick.js";
import { changedAt, createDashboardSupervisor, dashboardSetting, spawnDashboard, DASHBOARD_TICK_MS } from "./lib/dashboard-child.js";
import { saveDecisionDocument } from "./lib/thread-decision-doc.js";
import { runReactorTick } from "./lib/reactor/tick.js";
import { reactorIntervalMs, DEFAULT_REACTOR_INTERVAL_MS, loadReactorOverride } from "./lib/reactor/config.js";
import { execSource, githubSourceCommand } from "./lib/reactor/runner.js";
import { buildCaptainChannelsWithRetry, resolveCaptainSocket } from "./lib/captain-channel-factory.js";
import { buildCaptainRestartHost } from "./lib/captain-restart-host.js";
import { buildPlannerHost } from "./lib/planner-host.js";
import { codeOf, runningVersion } from "./lib/running-version.js";

const SELF_PATH = fileURLToPath(import.meta.url);
// Bundled CLI bin sits next to this daemon entry (dist/index.js · dist/squadrantd.js).
// Dist-relative + invariant to source moves (see learning #363). Run via
// `process.execPath <CLI_BIN> ...argv` so we don't depend on PATH (launchd's is minimal).
const CLI_BIN = join(dirname(SELF_PATH), "index.js");
function readPkgVersion(): string {
  try {
    const pkgPath = join(dirname(SELF_PATH), "..", "package.json");
    return (JSON.parse(readFileSync(pkgPath, "utf-8")).version as string) ?? "unknown";
  } catch { /* harmless: the version is shown as unknown */ return "unknown"; }
}
const PKG_VERSION = readPkgVersion();
/** The file this daemon was started from; an update can put another one in its place while it runs. */
const SELF_CODE = codeOf(SELF_PATH);

export type ListSurfacesFn = (wsId: string) => Promise<PaneRef[]>;

/** Construct the real Telegram bridge over a fetch-based client. Token comes from
 *  config or the TELEGRAM_BOT_TOKEN env var; with neither, the bridge is disabled. */
function buildTelegramBridge(
  cfg: TelegramConfig,
  stateRoot: string,
  log: (m: string) => void,
  deliverInbound?: (project: string, text: string) => Promise<{ handled: boolean; outcome?: import("@squadrant/core").DeliveryOutcome }>,
  usageFor?: (project: string) => import("@squadrant/core").ProjectUsage | undefined,
): TelegramBridge | undefined {
  const token = cfg.botToken ?? process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    log("telegram: config present but no botToken / TELEGRAM_BOT_TOKEN set — bridge disabled");
    return undefined;
  }
  const client = createTelegramClient({ token });
  // Control surfaces (#402/#403). These act only when remoteControl is on AND the
  // sender is allowlisted (gated inside the bridge); passing them is always safe.
  const ensureCaptainAlive = createEnsureCaptainAlive({
    isAlive: createIsCaptainAlive(DAEMON_SOCK_PATH),
    launch: createLaunch(CLI_BIN, log),
  });
  const runCommand = createRunCommand(CLI_BIN);
  const sendReply = (threadId: number | undefined, text: string, replyMarkup?: unknown) =>
    client.sendMessage(cfg.supergroupId, threadId, text, replyMarkup);
  // #838/#839: typing keep-alive + the shared reply signal + the 15-min watchdog.
  // Constructed here (host) because it needs the concrete Telegram client and the
  // cmux pane reader; the DAEMON starts/stops it alongside the bridge so the poll
  // loop never owns its timers.
  const lifecycle = createInboundLifecycle({
    stateRoot,
    cfg: { supergroupId: cfg.supergroupId },
    sendChatAction: (chatId, threadId, action) => client.sendChatAction(chatId, threadId, action),
    sendReply: async (threadId, text) => { await client.sendMessage(cfg.supergroupId, threadId, text); },
    readPane: createCaptainPaneReader(
      new DaemonCmux(createCmuxDriver()),
      (project) => workspaceTitles(project, loadConfigOrLastGood().projects[project]),
      {
        tabTitles: (project) => slotTabTitles(project, loadConfigOrLastGood().projects[project]),
        log,
        // #839 staleness, measured for real: cmux has no pane activity
        // timestamp, so the reader hashes the screen and asks the persisted
        // pending store how long that exact screen has been up. Persisted, so a
        // daemon restart cannot hand a dead captain a fresh 15 minutes.
        noteScreen: (project, hash) => notePaneScreen(stateRoot, project, hash, Date.now()),
      },
    ),
    log,
  });
  return createTelegramBridge({
    cfg, stateRoot, configRoot: CONFIG_DIR, client, appendCaptainMessage, log,
    ensureCaptainAlive, runCommand, sendReply, deliverInbound, usageFor, lifecycle,
    // #321 registry prune. Read the file directly: a missing or unreadable config
    // must not look like "no projects registered", or the prune would delete every
    // link on the machine. `undefined` correctly means "don't prune".
    registeredProjects: () => {
      try {
        const parsed = JSON.parse(readFileSync(DEFAULT_CONFIG_PATH, "utf8")) as { projects?: Record<string, unknown> };
        return Object.keys(parsed.projects ?? {});
      } catch {
        // harmless: undefined means that no link is removed
        return undefined;
      }
    },
  });
}

/** Construct the real out-of-band fault-alert channel (#579/#484 Gap 1) via the
 *  notifier plugin slot — cmux by default (@squadrant/workspaces), or whichever
 *  provider `config.notifier` names, so this works with ZERO extra config for
 *  the vast majority of installs (cmux is squadrant's own runtime, not an
 *  opt-in integration like Telegram). Best-effort: a notify failure is logged,
 *  never thrown into the daemon's delivery loop. */
function buildNotifyFault(log: (m: string) => void): (project: string, text: string) => Promise<void> {
  const registry = new NotifierRegistry({ cmux: createCmuxNotifier });
  return async (project: string, text: string) => {
    try {
      await registry.get(loadConfigOrLastGood()).notify(`[${project}] ${text}`);
    } catch (e) {
      log(`fault notify failed project=${project}: ${(e as Error).message}`);
    }
  };
}

export function startSquadrantd(opts: import("@squadrant/core").SquadrantdOpts = {}) {
  // #670/#682: a checkout build must not silently become the shared production
  // daemon. But a DELIBERATE local install is the long-standing dev topology here
  // (symlinked global bin + launchd running the repo's dist/), so the refusal
  // distinguishes three cases instead of blanket-refusing every checkout:
  //
  //   linked worktree        -> ALWAYS refuse. This is the 2026-08-18 incident: a
  //                             crew's .worktrees/ build seized the plist and became
  //                             the control plane for every project. No opt-out.
  //   checkout, not opted in -> refuse, and say how to opt in.
  //   checkout + opt-in      -> allow, loudly. The operator asked for it.
  // #1046: an isolated SQUADRANT_CONFIG (dev daemon) derives its own socket and
  // state, so it is never the production daemon even on DAEMON_SOCK_PATH.
  const isDefaultSocket = (!opts.sockPath || opts.sockPath === DAEMON_SOCK_PATH) && !isolatedConfigDir();
  if (isDefaultSocket && isMonorepoCheckout(SELF_PATH)) {
    if (isLinkedWorktree(SELF_PATH)) {
      process.stderr.write(
        `[squadrantd] refusing to start: '${SELF_PATH}' is a git WORKTREE build. A worktree must never ` +
        "become the shared production daemon — this is exactly the #682 incident, where a crew's worktree " +
        "took over the launchd plist for every project. There is no opt-out for worktrees; use a dedicated " +
        "sockPath, or run the test suite (`pnpm test`).\n",
      );
      process.exit(1);
    }
    if (!process.env.SQUADRANT_DEV_DAEMON) {
      process.stderr.write(
        `[squadrantd] refusing to start: '${SELF_PATH}' is a monorepo checkout, not an installed copy, ` +
        "so it will not silently become the shared production daemon (#670). If this IS your intended " +
        "local dev install, set SQUADRANT_DEV_DAEMON=1 for the daemon process. Otherwise use a dedicated " +
        "sockPath, or run the test suite (`pnpm test`).\n",
      );
      process.exit(1);
    }
    process.stderr.write(
      `[squadrantd] WARNING: running the shared production daemon from a monorepo checkout ` +
      `('${SELF_PATH}') because SQUADRANT_DEV_DAEMON=1. Unreviewed local code is now the control plane ` +
      "for every registered project. Unset it and reinstall from npm to go back.\n",
    );
  }

  // #983 6a: state moved from ~/.config/squadrant to stateRoot(). One-time,
  // no-overwrite copy of the legacy tree (never deletes). Only a daemon that
  // will actually run seeds: after ALL refusal guards (the live-socket guard in
  // the entry block and the checkout/worktree guards above), so a refused
  // daemon can't write the marker while an old daemon still writes the legacy
  // dir. Only the production daemon (default socket + default state root) —
  // never a test or a dedicated-socket instance. A failure is logged, not fatal:
  // no marker is written, so the next boot retries the copy.
  if (isDefaultSocket && !opts.stateRoot) {
    try {
      const seed = seedStateFromLegacy();
      if (seed.seeded) process.stderr.write(`[squadrantd] ${new Date().toISOString()} state seeded from legacy ${legacyStateDir()} → ${defaultStateRoot()}\n`);
    } catch (err) {
      process.stderr.write(`[squadrantd] ${new Date().toISOString()} legacy state seed failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  const ctx = buildContext(opts);
  const { stateRoot, store, log, spawn, writeResult, inFlightHeadlessIds, activeHeadlessKills } = ctx;

  const { broadcast, schedulePromotion, cancelPromotionsFor } = createAttach(ctx);
  ctx.broadcast = broadcast;
  ctx.schedulePromotion = schedulePromotion;
  ctx.cancelPromotionsFor = cancelPromotionsFor;

  // ── Concrete driver construction ──────────────────────────────────────────
  // Emit callbacks close over ctx lazily: ctx.d, ctx.broadcast, and
  // ctx.schedulePromotion are late-bound by startDaemon before any emit fires.

  // D5: codex app-server LifecycleSource — must be created before codexDriver
  // so the emit closure can call observe(). start() is called in the VITEST-
  // guarded block below after startDaemon() sets ctx.d.
  const codexAppServerSource = new CodexAppServerSource();

  const codexDriver = opts.codexDriver ?? new CodexInteractiveDriver({
    emit: (ev) => {
      const found = ctx.store.listAll().find((r) => r.id === ev.id);
      if (!found) return;
      void ctx.d.handle({ kind: "event", project: found.project, event: ev });
      if (ev.type === "task.delta")
        ctx.broadcast(ev.id, { type: "delta", taskId: ev.id, text: ev.chunk } as AttachFrame);
      else if (ev.type === "task.turn.started")
        ctx.broadcast(ev.id, { type: "turn-started", taskId: ev.id } as AttachFrame);
      else if (ev.type === "task.turn.completed")
        ctx.broadcast(ev.id, { type: "turn-completed", taskId: ev.id } as AttachFrame);
      else if (ev.type === "task.input.requested") {
        ctx.broadcast(ev.id, { type: "input-requested", taskId: ev.id, requestId: ev.requestId, question: ev.question } as AttachFrame);
        ctx.schedulePromotion(ev.id, ev.requestId, "input", ev.question);
      } else if (ev.type === "task.approval.requested") {
        ctx.broadcast(ev.id, { type: "approval-requested", taskId: ev.id, requestId: ev.requestId, question: ev.question, kind: ev.kind } as AttachFrame);
        ctx.schedulePromotion(ev.id, ev.requestId, "approval", ev.question);
      } else if (ev.type === "task.reattached")
        ctx.broadcast(ev.id, { type: "reattached", taskId: ev.id } as AttachFrame);
      codexAppServerSource.observe(ev);
    },
  });

  // C1 (optional): a chatty crew can otherwise write one I5 "unknown fact" log
  // line per unrecognised frame. Log the first occurrence of a given
  // (taskId, code) pair in full, then a periodic summary rather than a line
  // per occurrence.
  const violationLogState = new Map<string, { count: number; loggedAt: number }>();
  const VIOLATION_LOG_SUMMARY_MS = 60_000;
  const onEventsViolation = (v: { code: string; taskId: string; message: string }) => {
    const key = `${v.taskId}:${v.code}`;
    const prev = violationLogState.get(key);
    if (!prev) {
      violationLogState.set(key, { count: 1, loggedAt: Date.now() });
      log(`[events] ${v.code} ${v.taskId}: ${v.message}`);
      return;
    }
    prev.count++;
    const now = Date.now();
    if (now - prev.loggedAt > VIOLATION_LOG_SUMMARY_MS) {
      log(`[events] ${v.code} ${v.taskId}: seen ${prev.count}x since last log (latest: ${v.message})`);
      prev.count = 0;
      prev.loggedAt = now;
    }
  };

  // The one fact pipeline. Adapters are registered here; the facade owns
  // identity, the flight recorder, invariants, and the ControlEvent boundary.
  const opencodeRequestIds = { n: 1 };
  const eventsSource = createEventsSource({
    adapters: [createOpencodeFactAdapter({ nextRequestId: () => opencodeRequestIds.n++ })],
    emit: (ev) => {
      const found = store.listAll().find((r) => r.id === ev.id);
      if (!found) return;
      void ctx.d.handle({ kind: "event", project: found.project, event: ev });
      if (ev.type === "task.approval.requested")
        ctx.schedulePromotion(ev.id, ev.requestId, "approval", ev.question);
    },
    onViolation: onEventsViolation,
    check: { stallBudgetMs: 60_000, disagreeWindowMs: 5_000 },
  });

  const opencodeBridge = opts.opencodeBridge ?? new OpencodeSseBridge({
    emit: (ev) => {
      const found = store.listAll().find((r) => r.id === ev.id);
      if (!found) return;
      void ctx.d.handle({ kind: "event", project: found.project, event: ev });
      if (ev.type === "task.approval.requested")
        ctx.schedulePromotion(ev.id, ev.requestId, "approval", ev.question);
    },
    ingest: (raw, taskId) => eventsSource.ingest("opencode-sse", raw, { taskId }),
    // #828: a crew wrapped by auto-gate has BOTH bash and edit at "ask" in its
    // per-task config (CP3 --approval alone only gates bash). Read the config
    // as ground truth rather than re-deriving the wrap decision in the daemon
    // (its env may lack the credential the crew's shell had).
    isGateWrapped: (taskId) => {
      const rec = store.listAll().find((r) => r.id === taskId);
      if (!rec) return false;
      try {
        const cfg = JSON.parse(readFileSync(join(stateRoot, rec.project, taskId, "opencode.json"), "utf8"));
        return cfg?.permission?.bash === "ask" && cfg?.permission?.edit === "ask";
      } catch (e) { reportDamaged("gate", join(stateRoot, rec.project, taskId, "opencode.json"), e, { stateRoot, project: rec.project }); return false; }
    },
    log,
  });

  const cmuxEventsBridge = opts.cmuxEventsBridge ?? new CmuxEventsBridge({
    emit: (ev) => {
      const found = store.listAll().find((r) => r.id === ev.id);
      if (!found) return;
      void ctx.d.handle({ kind: "event", project: found.project, event: ev });
    },
    resolve: (hook) => resolveHookTask(store.listAll(), hook),
    cursorFile: join(stateRoot, "cmux-events.seq"),
    log,
  });

  // #615: opt-in env overlay — defaults.claudeEnv deep-merges into ~/.claude/settings.json
  // 'env' (e.g. AFK timeouts). Absent ⇒ installClaudeHooks writes nothing to env.
  const nativeHookSource = new NativeHookSource({
    log,
    hookInstall: {
      // #872: absolute node + CLI paths — Claude runs hooks via /bin/sh with its
      // own PATH, which often lacks a version-managed Node's global bin.
      cliCmd: hookCliCmd(dirname(CLI_BIN)),
      claudeEnv: loadConfigOrLastGood().defaults.claudeEnv,
      // #P6 (§15#5): only an explicit gate mode "on" lets squadrant remove a
      // foreign auto-gate PermissionRequest handler; auto/absent leaves it alone.
      gateMode: loadConfigOrLastGood().defaults.gate?.mode,
    },
  });

  ctx.codexDriver = codexDriver;
  ctx.opencodeBridge = opencodeBridge;
  ctx.cmuxEventsBridge = cmuxEventsBridge;

  // #667 slice 1: claude's own session registry (~/.claude/sessions/<pid>.json).
  // Polled, but origin:"agent" — see the note in registry.ts on why.
  const claudePeerRegistrySource = new ClaudePeerRegistrySource({ log });
  // #1178: native session activity — Claude's own status file + pid floor feed ctx.activity; the
  // squadrant hooks (incl. captains') feed it over the `session-activity` request.
  const claudeActivityAdapter = new ClaudeActivityAdapter({
    projects: () => loadConfigOrLastGood().projects,
    crews: () => store.listAll()
      .filter((r) => r.mode === "interactive" && r.provider === "claude" && !TERMINAL_STATES.has(r.state))
      .map((r) => ({ id: r.id, project: r.project, cwd: r.cwd })),
    log,
  });
  // A crew whose process died (SIGKILL/crash, or exited) is reported by the pid+start-time floor.
  ctx.activityHealth = () => claudeActivityAdapter.health();
  ctx.activity.onGone = (s) => {
    void reapDeadCrew(s, { list: () => store.listAll(), handle: (req) => ctx.d.handle(req), notify: (a) => ctx.notify(a) })
      .catch((e: unknown) => log(`activity: reap of ${s.paneKey} failed: ${(e as Error).message}`));
  };

  // B4: register for per-source health aggregation in the snapshot. Registering
  // is inert (no I/O) — only start() below (VITEST-guarded) actually runs a
  // source, so health() correctly reports inactive until then.
  ctx.lifecycleSources = [
    eventsSource,
    nativeHookSource, codexAppServerSource,
    claudePeerRegistrySource,
  ];

  // ── Telegram bridge (opt-in #65) ──────────────────────────────────────────
  // Built only when config.telegram is present. Skipped under vitest because the
  // bridge's pushLifecycle is composed onto notify and would hit the network;
  // tests inject opts.telegramBridge instead.
  const tgCfg = loadConfigOrLastGood().telegram;
  ctx.telegramBridge = opts.telegramBridge
    ?? (tgCfg && !process.env.VITEST ? buildTelegramBridge(tgCfg, stateRoot, log, (project, text) =>
      // #1179: during a captain restart the message goes through the mailbox (handled:false), which the hold
      // keeps for the new session — a direct send could land in the session that is about to exit.
      ctx.captainHoldReason?.(project) === "restart" ? Promise.resolve({ handled: false }) :
      import("@squadrant/core").then((core) => core.deliverToCaptain(project, text, {
        channel: ctx.captainChannel,
        mode: ctx.captainChannelMode?.() ?? "off",
        log,
      }))
    , (project) => ctx.routerService?.usage(project)) : undefined);

  // ── Router shim (opt-in #774) ─────────────────────────────────────────────
  // Built only when config.defaults.router exists. Skipped under vitest (tests
  // inject opts.routerService); absent config ⇒ undefined ⇒ zero behavior change.
  const cfg = loadConfigOrLastGood();
  const routerCfg = cfg.defaults.router;
  ctx.routerService = opts.routerService
    ?? (shouldBuildRouterService(routerCfg, !!process.env.VITEST) && routerCfg
      ? createRouterService(routerCfg, Object.keys(cfg.projects), { log })
      : undefined);

  // ── Out-of-band fault-alert channel (#579/#484 Gap 1) ─────────────────────
  // Skipped under vitest (would shell out to the real `squadrant` CLI); tests
  // inject opts.notifyFault, or fall back to buildContext()'s no-op default.
  if (opts.notifyFault) ctx.notifyFault = opts.notifyFault;
  else if (!process.env.VITEST) ctx.notifyFault = buildNotifyFault(log);

  // ── daemonCmux resolution ─────────────────────────────────────────────────
  ctx.daemonCmux = opts.daemonCmux
    ?? (opts.makeDaemonCmux ?? (() => new DaemonCmux(createCmuxDriver())))();

  // ── #667 slice 4: captain channel ─────────────────────────────────────────
  // #1179: the claude captain's peer socket — the derived path, else the socket of the session the
  // activity tracker holds for this captain (a captain not started by `squadrant launch`).
  const captainSocketFor = (project: string) => resolveCaptainSocket(project, { tracked: (p) => ctx.activity.get(`captain:${p}`) });
  if (!process.env.VITEST) {
    // t35: a step of done.yaml runs this CLI, not whichever 'squadrant' is on the PATH (a dev daemon's least of all).
    process.env.SQUADRANT_CLI = CLI_BIN;
    // t57: a daemon that runs from a checkout is no build: its version says nothing about its commit.
    const version = SELF_PATH.includes(`${sep}node_modules${sep}`) ? { running: () => runningVersion(PKG_VERSION, readPkgVersion, SELF_CODE, SELF_PATH), installed: readPkgVersion } : undefined;
    ctx.plannerHost = buildPlannerHost(ctx, { cliBin: CLI_BIN, ...(version ? { version } : {}), projects: () => loadConfigOrLastGood().projects });
    ctx.captainRestartHost = buildCaptainRestartHost({ cliBin: CLI_BIN, captainSocket: captainSocketFor });
    ctx.captainChannelMode = () => resolveCaptainChannelMode(loadConfigOrLastGood().defaults);
    // Build ONLY when the operator has opted in. This used to run unconditionally,
    // so an off-by-default feature bound a socket at every boot — and on 2026-08-19
    // a leftover socket file made that bind throw, killing the daemon and the whole
    // control plane. An `off` feature must not touch the filesystem at all.
    if (ctx.captainChannelMode() !== "off") {
      // #712: a transient bind failure (e.g. `listen EACCES` racing directory
      // setup) used to log once and latch the daemon into pane-only delivery
      // for its entire process lifetime. Retry with backoff instead of a
      // one-shot .catch — never take the daemon down with us either way.
      // #786: build BOTH agent channels (claude peer + opencode http) and the
      // agent resolver, so captain-bound delivery routes by the captain's agent.
      ctx.captainChannelBuilding = true;
      void buildCaptainChannelsWithRetry({
        stateRoot: ctx.stateRoot,
        configAgent: loadConfigOrLastGood().defaults.roles?.captain?.agent,
        socketFor: captainSocketFor,
        log,
        // #1100: wait for the channel only during the first attempt; a failing build must not
        // leave captain delivery waiting forever — the pane fallback applies while retries go on.
        onAttemptFailed: () => { ctx.captainChannelBuilding = false; },
      })
        .then(({ channels, agentFor }) => {
          ctx.captainChannels = channels;
          ctx.captainAgentFor = agentFor;
          // Keep the claude channel on the legacy field so any other consumer of
          // ctx.captainChannel keeps working.
          ctx.captainChannel = channels.claude;
        })
        // The retry loop itself only stops by resolving; this only guards a
        // throwing `log` from escaping as an unhandled rejection.
        .catch((e) => log(`captain-channel: unexpected retry-loop error: ${(e as Error).message}`))
        .finally(() => { ctx.captainChannelBuilding = false; });
    }
  }

  // ── #466 self-heal: first-turn resend wiring ──────────────────────────────
  // Uses a fresh cmux RuntimeDriver (independent of daemonCmux's narrower
  // DaemonSurfaceDriver seam, which lacks the paste/sendKey primitives) to
  // drive the same paste-settle-Enter delivery path a manual `crew send` uses.
  // Scoped to claude crews — the facet #466's frozen frame confirmed; other
  // providers safely report non-delivery (the daemon's sweep loop still alerts
  // via CREW UNDELIVERED rather than silently retrying forever).
  const resendRuntime = createCmuxDriver();
  ctx.resendFirstTurn = opts.resendFirstTurn ?? (async (rec) => {
    if (rec.provider !== "claude" || !rec.name) return { delivered: false };
    const proj = loadConfigOrLastGood().projects[rec.project];
    // A crew launched with an init prompt gets the same init.md again; older
    // crews (or a spawn that fell back to a first-turn send) get the brief.
    // rec.task is a title: without init.md the brief comes from brief.md / the dispatch entry (old records hold it whole).
    const message = await firstTurnResendMessage(ctx.stateRoot, rec);
    return resendFirstTurnViaModule(rec, message, ctx.pluginSubmit, () =>
      resendCrewFirstTurn(resendRuntime, workspaceTitles(rec.project, proj), rec.project, rec.name!, message));
  });

  // ── launchHeadless default ────────────────────────────────────────────────
  // Kept here so this file is the sole importer of headless-launcher (daemon/* can't).
  const launchHeadless = opts.launchHeadless ?? (async (rec) => {
    const ingest = (e: import("@squadrant/shared").ControlEvent) =>
      void ctx.d.handle({ kind: "event", project: rec.project, event: e });
    const handle = runHeadless({
      provider: rec.provider, task: frameFirstTurn(rec.task, { project: rec.project, originProject: rec.originProject, taskId: rec.id }), id: rec.id, sessionId: rec.sessionId,
      cwd: rec.cwd, spawn, emit: ingest, writeResult,
    });
    inFlightHeadlessIds.add(rec.id);
    activeHeadlessKills.add(handle.kill);
    try { await handle.result; } finally {
      inFlightHeadlessIds.delete(rec.id);
      activeHeadlessKills.delete(handle.kill);
    }
  });

  const h = startDaemon(ctx, { ...opts, launchHeadless, saveDecisionDocument }, PKG_VERSION);

  // The fact pipeline resolves by taskId only — the strongest correlation
  // hint (SQUADRANT_CREW_TASK_ID), already threaded through by the bridge's
  // ingest() call. deps.report() is unused: the facade emits ControlEvents
  // directly via its own `emit` option, not through the reducer's report seam.
  //
  // C1: this used to call store.listAll() (a full directory walk + JSON.parse
  // of every task file) on every ingested frame. The bridge now filters chatty
  // frame families before calling ingest(), but recognised lifecycle frames
  // (session.idle, permission.asked, …) can still arrive in quick bursts
  // across concurrent crews. A short-TTL in-memory index absorbs those bursts
  // with a single scan instead of one per frame, while staying simple enough
  // not to need any store-API changes or a mutation-hook wiring.
  //
  // I1: extracted to a named function (rather than inlined in the VITEST
  // guard below) so it is independently callable — see forceStartEventsSource.
  const startEventsLifecycleSource = () => {
    let eventsTaskIndex: Map<string, { id: string }> | undefined;
    let eventsTaskIndexAt = 0;
    const EVENTS_TASK_INDEX_TTL_MS = 500;
    const eventsSourceDeps: LifecycleSourceDeps = {
      resolve: (hint) => {
        if (!hint.taskId) return undefined;
        const now = Date.now();
        if (!eventsTaskIndex || now - eventsTaskIndexAt > EVENTS_TASK_INDEX_TTL_MS) {
          eventsTaskIndex = new Map();
          for (const r of store.listAll()) {
            if (!TERMINAL_STATES.has(r.state)) eventsTaskIndex.set(r.id, { id: r.id });
          }
          eventsTaskIndexAt = now;
        }
        const cached = eventsTaskIndex.get(hint.taskId);
        if (cached) return cached;
        // Cache miss: fall back to live store lookup for records that exist but may not yet be indexed
        return store.listAll().find(
          (r) => r.id === hint.taskId && !TERMINAL_STATES.has(r.state),
        );
      },
      report: () => {},
      log,
    };
    try { eventsSource.start(eventsSourceDeps); }
    catch (e) { log(`events source start failed: ${(e as Error).message}`); }
  };

  // A1 (cmux store-file lifecycle source) was removed in #1178: session status is the agent's own report.
  if (!process.env.VITEST) {
    // C1: start native hook source (primary LifecycleSource C). Installs squadrant-
    // owned hooks into ~/.claude/settings.json (idempotent, namespaced per D4).
    try { nativeHookSource.install(); }
    catch (e) { log(`native hook install failed: ${(e as Error).message}`); }

    // #791: same self-heal guarantee for opencode's global skills dir — refresh
    // the projected squadrant skills on boot so a version update is reflected
    // before any opencode captain/crew session starts and scans for skills.
    // #1046: global, so production-only — an isolated daemon leaves it alone.
    if (!isolatedConfigDir()) {
      // An isolated config may name the operator's own checkouts, which a dev daemon does not touch.
      try { removeCrewHookLeftovers({ projects: loadConfigOrLastGood().projects, tasks: store.listAll(), log }); }
      catch (e) { reportFault({ area: "hooks", what: "leftover crew hooks were not looked for", error: e }); }
      try { syncShippedOpencodeSkills({ pkgRoot: join(dirname(SELF_PATH), "..") }); }
      catch (e) { log(`opencode skills sync failed: ${(e as Error).message}`); }
      // #1317: the entry skills for every Claude session.
      try { linkEntrySkills({ runtimeRoot: runtimeDir(), skillsRoot: join(homedir(), ".claude", "skills") }); }
      catch (e) { log(`entry skills not linked: ${(e as Error).message}`); }
    }
    const hookPrevSnaps = new Map<string, LifecycleSnapshot>();
    const hookDeps: LifecycleSourceDeps = {
      resolve: (hint) => {
        if (!hint.cwd && hint.pid == null) return undefined;
        return store.listAll().find(
          (r) => r.mode === "interactive" && !TERMINAL_STATES.has(r.state) &&
            (r.cwd === hint.cwd || (hint.pid != null && r.pid === hint.pid)),
        );
      },
      report: (snap) => {
        const found = store.listAll().find((r) => r.id === snap.taskId);
        if (!found) return;
        const prev = hookPrevSnaps.get(snap.taskId);
        const newState = reduceLifecycle(prev, snap);
        const changed = !prev || newState !== prev.state;
        hookPrevSnaps.set(snap.taskId, snap);
        if (!snap.alive) {
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.session.ended", id: snap.taskId } });
          return;
        }
        if (!changed) return;
        if (newState === "idle") {
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.turn.completed", id: snap.taskId, turnId: "native-hook" } });
        } else if (newState === "running") {
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.progress", id: snap.taskId } });
        } else if (newState === "needsInput") {
          const question = snap.detail?.note ?? snap.detail?.reason ?? "crew awaiting input";
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.blocked", id: snap.taskId, reason: "needsInput", question } });
        }
      },
      log,
    };
    try { nativeHookSource.start(hookDeps); }
    catch (e) { log(`native hook source start failed: ${(e as Error).message}`); }

    // D5: start codex app-server lifecycle source. codexAppServerSource.observe()
    // is already wired into the codexDriver emit above; start() connects the deps.
    const codexPrevSnaps = new Map<string, LifecycleSnapshot>();
    const codexSourceDeps: LifecycleSourceDeps = {
      resolve: () => undefined,  // taskId comes from ControlEvent.id; resolve() unused
      report: (snap) => {
        const found = store.listAll().find((r) => r.id === snap.taskId);
        if (!found) return;
        const prev = codexPrevSnaps.get(snap.taskId);
        const newState = reduceLifecycle(prev, snap);
        const changed = !prev || newState !== prev.state;
        codexPrevSnaps.set(snap.taskId, snap);
        if (!snap.alive) {
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.session.ended", id: snap.taskId } });
          return;
        }
        if (!changed) return;
        if (newState === "idle") {
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.turn.completed", id: snap.taskId, turnId: "codex-appserver" } });
        } else if (newState === "running") {
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.progress", id: snap.taskId } });
        } else if (newState === "needsInput") {
          const question = snap.detail?.note ?? snap.detail?.reason ?? "crew awaiting input";
          void ctx.d.handle({ kind: "event", project: found.project, event: { type: "task.blocked", id: snap.taskId, reason: "needsInput", question } });
        }
      },
      log,
    };
    try { codexAppServerSource.start(codexSourceDeps); }
    catch (e) { log(`codex app-server source start failed: ${(e as Error).message}`); }

    // #667 slice 1: start claude peer registry source
    const claudeSourceDeps: LifecycleSourceDeps = {
      resolve: (hint) => {
        return store.listAll().find(
          (r) => !TERMINAL_STATES.has(r.state) && (
            (hint.taskId && r.id === hint.taskId) ||
            (hint.sessionId && r.sessionId === hint.sessionId) ||
            (hint.pid != null && r.pid === hint.pid)
          )
        );
      },
      report: () => {}, // read-only slice: caching is internal to the source
      log,
    };
    try { claudePeerRegistrySource.start(claudeSourceDeps); }
    catch (e) { log(`claude peer registry source start failed: ${(e as Error).message}`); }

    try { claudeActivityAdapter.start(ctx.activity); }
    catch (e) { log(`claude activity adapter start failed: ${(e as Error).message}`); }

    startEventsLifecycleSource();
  }

  // I1: forced test hook — under vitest the guard above never runs, so
  // nothing previously verified eventsSource.start() actually gets called; a
  // future refactor could delete that one line and every existing test would
  // stay green while opencode's event pipeline silently went dead (ingest()
  // early-returns until start() runs). Opt-in only, zero effect otherwise.
  if (opts.forceStartEventsSource) startEventsLifecycleSource();

  // Daemon-restart broadcast: notify every running captain that the daemon
  // bounced, but only when the running version or install path changed — a
  // same-install restart (reinstall + heal, config restart, crash) stays silent.
  // Skipped under vitest (touches the real config + cmux driver, mirrors the
  // other real-I/O boot actions guarded the same way above).
  if (!process.env.VITEST) {
    try {
      const restartConfig = loadConfigOrLastGood();
      const registry = new RuntimeRegistry({ cmux: createCmuxDriver() });
      void maybeBroadcastDaemonRestart({
        version: PKG_VERSION,
        installPath: SELF_PATH,
        stateRoot,
        config: restartConfig,
        driver: registry.global(restartConfig),
        appendCaptainMessage: (project: string, text: string) =>
          appendCaptainMessage({ stateRoot, project, text, source: "daemon" }),
      });
      // #1150: daily update check; pushes ONE notice per important/below-minSafe version.
      const updateTick = () => void runDaemonUpdateCheck({
        version: PKG_VERSION,
        stateRoot,
        config: loadConfigOrLastGood(),
        driver: registry.global(loadConfigOrLastGood()),
        appendCaptainMessage: (project: string, text: string) =>
          appendCaptainMessage({ stateRoot, project, text, source: "daemon" }),
      });
      updateTick();
      const updateTimer = setInterval(updateTick, UPDATE_TICK_MS);
      updateTimer.unref();
      const stopWithTimer = h.stop.bind(h);
      h.stop = async (reason?: string) => { clearInterval(updateTimer); return stopWithTimer(reason); };
    } catch (e) {
      log(`daemon-restart broadcast setup failed: ${(e as Error).message}`);
    }
  }

  // Reactor (opt-in): own setup so a failure in the restart-broadcast block above can't
  // stop it. The loop always runs; each tick re-reads config and no-ops when off, and the next tick is scheduled
  // from the current intervalMs, so neither enabled nor intervalMs needs a restart. Ticks never overlap.
  if (!process.env.VITEST) {
    try {
      const registry = new RuntimeRegistry({ cmux: createCmuxDriver() });
      let reactorStopped = false;
      let reactorTimer: ReturnType<typeof setTimeout> | undefined;
      // Kept across ticks: own-repo lookups are cached per daemon run, and a failure is logged once.
      const ownTopicCache = new Map<string, string | null>();
      const loggedLookupFailures = new Set<string>();
      const sources = [execSource("github", "GitHub", githubSourceCommand(dirname(SELF_PATH)), { log })];
      const reactorTick = async () => {
        let next = DEFAULT_REACTOR_INTERVAL_MS;
        try {
          const cfg = loadConfig();
          next = reactorIntervalMs(cfg);
          await runReactorTick({
            stateRoot, config: cfg, log, sources, ownTopicCache, loggedLookupFailures,
            loadOverride: (p) => loadReactorOverride(p, isolatedConfigDir() ?? undefined),
            isOpen: async (p) => !!(await registry.global(cfg).status(workspaceTitles(p, cfg.projects[p]))),
            appendCaptainMessage: (project, text) => appendCaptainMessage({ stateRoot, project, text, source: "daemon", from: "reactor" }),
            isDelivered: async (project, seq) => ((await readCursor({ stateRoot, project, subscriber: "captain" }))?.lastAckedSeq ?? 0) >= seq,
            quiet: (project) => ctx.planner?.quietPrs(project) ?? [],
          });
        } catch (e) { log(`reactor tick failed: ${(e as Error).message}`); }
        if (!reactorStopped) { reactorTimer = setTimeout(() => void reactorTick(), next); reactorTimer.unref(); }
      };
      reactorTimer = setTimeout(() => void reactorTick(), reactorIntervalMs(loadConfigOrLastGood()));
      reactorTimer.unref();
      const stopWithReactor = h.stop.bind(h);
      h.stop = async (reason?: string) => { reactorStopped = true; clearTimeout(reactorTimer); return stopWithReactor(reason); };
    } catch (e) {
      log(`reactor setup failed: ${(e as Error).message}`);
    }
  }

  const origStop = h.stop.bind(h);
  h.stop = async (reason?: string) => {
    try { nativeHookSource.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
    try { codexAppServerSource.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
    try { claudePeerRegistrySource.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
    try { claudeActivityAdapter.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
    try { eventsSource.stop(); } catch { /* harmless: the daemon ends, and this ends with it */ }
    return origStop(reason);
  };

  return h;
}

/** Greppable crash marker (#535) — matches the `[squadrantd] <iso> <msg>` shape
 *  ctx.log uses, but writes directly since ctx.log doesn't exist until buildContext()
 *  runs; a crash before that point must still be diagnosable.
 *
 *  #589: also persists the same exit-marker JSON the graceful stop() path
 *  writes (see daemon/start.ts), so an uncaught crash is exactly as
 *  diagnosable on the next boot as a clean SIGTERM/SIGINT — no separate,
 *  duplicated marker scheme. Uses the production default state root: this
 *  handler is only ever registered below the `endsWith("squadrantd.js")`
 *  guard, i.e. the real launchd-run daemon, which never overrides stateRoot. */
function logCrashMarker(kind: "uncaughtException" | "unhandledRejection", err: unknown): void {
  const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
  process.stderr.write(`[squadrantd] ${new Date().toISOString()} ${kind} pid=${process.pid} error=${message}\n`);
  reportFault({ area: "daemon", what: `the daemon crashed: ${kind}`, error: err, first: true });
  const stateRoot = defaultStateRoot();
  writeExitMarker(stateRoot, {
    ts: new Date().toISOString(),
    pid: process.pid,
    reason: kind,
    ppid: process.ppid,
    uptimeMs: Math.round(process.uptime() * 1000),
    inFlightDelivery: null, // crash path has no access to the delivery loop's live state
  }, (m: string) => process.stderr.write(`[squadrantd] ${new Date().toISOString()} ${m}\n`));
}

/**
 * #1186 F1: the pid floor saw a crew's process die. Its cmux tab (the shell) usually stays open, so the
 * event carries `source: "pid-floor"` to pass the reducer's surface guard, and the captain is told —
 * `cancelled` itself pushes nothing.
 */
export async function reapDeadCrew(
  s: SessionActivity,
  d: {
    list: () => TaskRecord[];
    handle: (req: { kind: "event"; project: string; event: ControlEvent }) => Promise<unknown>;
    notify: (a: { project: string; message: string; record: TaskRecord; event: ControlEvent }) => Promise<void> | void;
  },
): Promise<void> {
  if (s.role !== "crew") return;
  const taskId = s.paneKey.replace(/^crew:/, "");
  const found = d.list().find((r) => r.id === taskId && !TERMINAL_STATES.has(r.state));
  if (!found) return;
  const event: ControlEvent = { type: "task.session.ended", id: found.id, source: "pid-floor" };
  const next = await d.handle({ kind: "event", project: found.project, event }) as TaskRecord | undefined;
  if (next?.state !== "cancelled" || next.operatorHold) return;
  const how = s.activity === "ended" ? "its session ended and the process exited" : "its process died without a SessionEnd (killed or crashed)";
  await d.notify({
    project: found.project, record: next, event,
    message: `CREW GONE ${crewTag(next)}: ${how}, so the task was cancelled. Its tab may still be open; reopen or respawn it if the work should continue.`,
  });
}

/**
 * #670 (live incident): a git worktree/dev checkout must never bind the
 * shared PRODUCTION socket, even when the real daemon is down — the #360
 * isDaemonSocketLive check only stops seizing a socket that's currently
 * live, and #670-B's plist-ownership guard lives in ensureDaemon, which a
 * bare `node dist/squadrantd.js &` bypasses entirely. This checks repo
 * STRUCTURE rather than a known install root: the published npm package's
 * "files" are only dist/, plugin/, scripts/, templates/ (see root
 * package.json) — never packages/ — so any monorepo checkout (a plain
 * clone or any git worktree of it, which always carries the full working
 * tree) is unambiguously distinguishable from an installed copy.
 */
export function isMonorepoCheckout(scriptPath: string, dirExists: (p: string) => boolean = existsSync): boolean {
  return dirExists(join(dirname(resolve(scriptPath)), "..", "packages"));
}

/**
 * Distinguish a LINKED git worktree from the operator's main checkout.
 *
 * Why this distinction has to exist: linking the main checkout as the global
 * install and letting launchd run its dist/ was the STANDARD dev topology here
 * for months (recorded 2026-06-18: "rebuilding repo dist updates BOTH CLI +
 * daemon; only the daemon needs a restart"). #670's blanket checkout refusal
 * outlawed that workflow as collateral — the incident it was reacting to was a
 * crew's `.worktrees/…` build seizing the plist, not a deliberate local install.
 *
 * Structural signal, not a path convention: `git worktree add` writes `.git` as a
 * FILE containing `gitdir: …`, whereas a clone's `.git` is a DIRECTORY. So this
 * holds regardless of where the worktree lives or what it is named.
 */
export function isLinkedWorktree(
  scriptPath: string,
  statFile: (p: string) => { isFile: boolean } | undefined = (p) => {
    try { return { isFile: statSync(p).isFile() }; } catch { /* harmless: no such path is no worktree */ return undefined; }
  },
): boolean {
  const dotGit = join(dirname(resolve(scriptPath)), "..", ".git");
  return statFile(dotGit)?.isFile === true;
}

/**
 * One 60 s knowledge tick: the KB reconcile scheduler, then the profile bridge (#982), each in its own try so a
 * scheduler failure never skips the bridge. Never throws.
 */
export async function runKnowledgeTick(d: { schedule: () => Promise<unknown>; bridge: () => Promise<unknown>; log: (m: string) => void }): Promise<void> {
  try { await d.schedule(); } catch (e) { d.log(`knowledge schedule tick failed: ${(e as Error).message}`); }
  try { await d.bridge(); } catch (e) { d.log(`profile bridge tick failed: ${(e as Error).message}`); }
}

// Executed by launchd (ProgramArguments → this file's compiled .js).
if (process.argv[1] && process.argv[1].endsWith("squadrantd.js")) {
  // Registered before any boot work so a crash during startup is still logged.
  process.on("uncaughtException", (err) => { logCrashMarker("uncaughtException", err); process.exit(1); });
  process.on("unhandledRejection", (reason) => { logCrashMarker("unhandledRejection", reason); process.exit(1); });

  void (async () => {
    // #360 layer 1: this entry takes no CLI flags. A build smoke-test like
    // `node dist/squadrantd.js --help` must NOT boot a daemon — it would hang
    // and steal the shared socket. Print a one-liner and exit.
    const arg = process.argv[2];
    if (arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v") {
      process.stdout.write("squadrantd: launchd-managed daemon entry (no CLI args). Use `squadrant` for commands.\n");
      process.exit(0);
    }
    // #360 layer 2: refuse to start if a live daemon already owns the socket.
    // startServer does unlink-then-bind; without this guard a second invocation
    // unlinks the live socket, orphaning the running daemon on its now-anonymous
    // inode so every new connect() to the path is refused.
    if (await isDaemonSocketLive(DAEMON_SOCK_PATH)) {
      process.stderr.write(`[squadrantd] refusing to start: a live daemon already owns ${DAEMON_SOCK_PATH}\n`);
      process.exit(0);
    }
    const workspaceTick = createWorkspaceTick(join(dirname(SELF_PATH), "index.js"), (m) => process.stderr.write(`[squadrantd] ${m}\n`));
    const h = startSquadrantd({
      sweepMs: 30000,
      // #1015: captain context meter source for boundary rollover suggestions (suggest/warn only).
      captainTranscript: captainTranscriptPath,
      // #898: KB reconcile scheduler on the 60s tick. Enqueues to the home captain's mailbox; never spawns.
      knowledgeTick: async () => {
        const stateRoot = defaultStateRoot(); // same default as buildContext
        const log = (m: string) => process.stderr.write(`[squadrantd] ${m}\n`);
        await runKnowledgeTick({
          log,
          schedule: () => tickKnowledgeSchedule({
            cfg: loadConfig(), stateRoot, log,
            enqueue: (project, text) => appendCaptainMessage({ stateRoot, project, text, source: "daemon" }),
          }),
          // #982: native-memory → profile bridge, hourly. Read-only on ~/.claude; proposals only.
          bridge: () => maybeRunProfileBridge({ cfg: loadConfig(), stateRoot, log }),
        });
        workspaceTick(); // #1268: the catalog's daily reconcile
      },
    });
    // #982: the bridge also runs once at boot, outside the rotation tick (first fire after 60 s; skipped without an inbox dir).
    try {
      void bootProfileBridge({ cfg: loadConfig(), stateRoot: defaultStateRoot(), log: (m) => process.stderr.write(`[squadrantd] ${m}\n`) });
    } catch (e) { process.stderr.write(`[squadrantd] profile bridge skipped at boot: ${(e as Error).message}\n`); }
    // #1301: the web dashboard runs with the daemon. The setting is read each tick, so no restart is needed.
    const dashboard = createDashboardSupervisor({
      stateRoot: defaultStateRoot(),
      log: (m) => process.stderr.write(`[squadrantd] ${new Date().toISOString()} ${m}\n`),
      setting: () => dashboardSetting(loadConfigOrLastGood().defaults, isolatedConfigDir() !== null),
      spawn: (port) => spawnDashboard(CLI_BIN, port),
      code: () => changedAt(CLI_BIN),
    });
    dashboard.tick();
    setInterval(() => dashboard.tick(), DASHBOARD_TICK_MS).unref();
    // #535: await stop() before exiting — it writes the exit marker and runs
    // teardown (bridges, in-flight headless kills) synchronously-then-async;
    // exiting immediately after firing it (not awaiting) raced process.exit()
    // against that work and silently dropped it every time.
    const shutdown = (signal: "SIGTERM" | "SIGINT") => { dashboard.stop(); void h.stop(signal).finally(() => process.exit(0)); };
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  })();
}

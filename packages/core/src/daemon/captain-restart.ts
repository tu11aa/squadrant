// #1179: `squadrant captain restart` — a daemon-owned operation next to captain compact.
//
// Quick (default): relaunch only the captain's agent inside its own surface. Crews, side sessions and
// every other tab keep running.
//   request → hold delivery at once → wait for an idle captain → stop the session through the agent's
//   stop adapter (Claude: `/exit`; fallback: SIGTERM the pid, pid + start time verified) → wait until
//   the old session has ended and its peer socket is released → type the launch command (built by
//   `squadrant launch --print-command`, the one launch path) into the shell the agent leaves behind →
//   the new session is up (#1178: new session id, peer socket live) → lift the hold.
// Fresh (`--fresh`, or an agent with no stop adapter, or no tracked session): close the whole captain
// workspace and `launch --fresh`, as #1137 did — now run by the daemon too, under the same hold.
//
// One idle check and one delivery hold, shared with compact (captain-idle.ts, captain-hold.ts). Unlike
// compact's, the restart hold never lapses: a captain that did not come back is a bare shell, and
// nothing may be typed into it. Failure leaves the hold on, shows `restart-failed` in `squadrant status`
// and tells the operator; running the restart again skips the stop step once the old session is over.
// Entries handed to the old captain and never acked are re-offered to the new one by the mailbox's
// generation fencing (#1177) once the hold lifts.
import type { PaneRef } from "@squadrant/shared";
import type { DaemonSurfaceDriver } from "../interfaces.js";
import type { SessionActivity } from "../session-activity.js";
import { DeferDelivery, SubmitUnconfirmed } from "../delivery/defer-delivery.js";
import { shellQuote } from "../crew-protocol.js";
import { slotRoleOf } from "../daemon-config.js";
import { captainIdleVerdict, CAPTAIN_IDLE_POLLS } from "./captain-idle.js";
import type { CaptainHold } from "./captain-hold.js";
import type { PluginRoute } from "../plugin-control/types.js";
import { moduleInputDefer } from "../plugin-control/input-defer.js";
import { reportFault } from "@squadrant/shared";

export const RESTART_IDLE_TIMEOUT_MS = 10 * 60_000;
/** `/exit` typed → session ended. Past this the pid gets SIGTERM. */
export const RESTART_EXIT_TIMEOUT_MS = 20_000;
/** SIGTERM sent → session ended. Past this the restart fails. */
export const RESTART_SIGNAL_TIMEOUT_MS = 10_000;
/** Session ended → its peer socket stops accepting (Claude Code refuses to start on a live socket, #1104). */
export const RESTART_SOCKET_RELEASE_MS = 10_000;
/** Launch typed (or `launch --fresh` done) → new session up. */
export const RESTART_UP_TIMEOUT_MS = 2 * 60_000;

/** Polls (one a second) an unreadable input box may stay so before the restart is given up. */
const UNREADABLE_POLLS = 15;

export type RestartMode = "quick" | "fresh";
export type RestartPhase = "waiting-idle" | "stopping" | "relaunching" | "failed";

/** How to end an agent's session from its own pane. An agent without one restarts fresh. */
export interface CaptainStopAdapter { exitCommand: string }
export const CAPTAIN_STOP_ADAPTERS: Readonly<Record<string, CaptainStopAdapter>> = { claude: { exitCommand: "/exit" } };

/** The CLI-edge operations the daemon host provides (core may not import agents/workspaces). */
export interface CaptainRestartHost {
  /** `squadrant launch <project> --fresh --print-command`: the captain's launch line, `cd` included. */
  launchLine(project: string): Promise<string>;
  /** Clear the shell's input line, type a line and press Enter (a bare shell: no agent input-box guard). */
  typeLine(surface: PaneRef, line: string): Promise<void>;
  /** Give the workspace and the slot's tab their current titles, once the new session is launched in it. */
  retitle?(project: string, surface: PaneRef): Promise<void>;
  /** The surface's CMUX_* ids, read fresh from the live tree (undefined when they can't be resolved). */
  paneEnv(surface: PaneRef): Promise<Record<string, string> | undefined>;
  /** `squadrant launch <project> --fresh --headless` — closes the captain workspace; throws on failure. */
  launchFresh(project: string): Promise<void>;
  /** The tracked captain's peer socket (derived path, else the tracked session's own), or undefined. */
  captainSocket(project: string): string | undefined;
  /** #1298: what is in the surface's input box; undefined when it cannot be read. */
  inputState?(surface: PaneRef): Promise<"empty" | "draft" | "dialog" | undefined>;
  /** #1266: the captain was moved to the background; is the turn that runs there over? Undefined when it was not moved. */
  movedAway?(socket: string): { idle: boolean } | undefined;
  socketLive(path: string): Promise<boolean>;
  /** The pid floor (#1178): is this pid still the same process instance? */
  processAlive(pid: number, procStart: string | null): boolean;
}

export interface CaptainRestartDeps {
  cmux: DaemonSurfaceDriver;
  log: (line: string) => void;
  hold: CaptainHold;
  resolveSurface: (project: string) => Promise<PaneRef | null>;
  /** The captain's tracked session (#1178), undefined when untracked. */
  activity: (project: string) => SessionActivity | undefined;
  agentFor: (project: string) => string | undefined;
  /** #1246: the in-session module; its draft/dialog report defers the typed /exit. */
  plugin?: PluginRoute;
  /** SIGTERM the pid. */
  signal: (pid: number) => void;
  /** A live peer socket is part of "the new session is up" (captain channel on/shadow for this agent). */
  channelExpected: (project: string) => boolean;
  /** Late-bound: the host sets it after the daemon starts. */
  host: () => CaptainRestartHost | undefined;
  /** Operator notice (notifier + Telegram when configured). */
  notify: (project: string, text: string) => Promise<void>;
  deliveryBusy?: (project: string) => boolean;
  /**
   * #1298: the launch line resumes the same conversation. The old process is ended with SIGTERM (nothing is typed
   * into a tab squadrant did not open), and "up" is a new process, because the session id stays.
   */
  keepsSession?: boolean;
  now?: () => number;
  timeouts?: Partial<{ idle: number; exit: number; signal: number; socketRelease: number; up: number }>;
}

interface OldSession { sessionId: string | null; pid: number | null; procStart: string | null; socket?: string }

interface Job {
  mode: RestartMode;
  phase: RestartPhase;
  phaseAt: number;
  idleDeadline: number;
  idlePolls: number;
  unreadable: number;
  lastReason?: string;
  old?: OldSession;
  exitSentAt?: number;
  signalledAt?: number;
  endedAt?: number;
  launchedAt?: number;
  error?: string;
}

export interface RestartState { mode: RestartMode; phase: RestartPhase; since: number; error?: string }
export type RestartRequestResult =
  | { status: "queued"; mode: RestartMode; note?: string }
  | { status: "pending"; mode: RestartMode; phase: RestartPhase };

const over = (a: SessionActivity | undefined) => a?.activity === "ended" || a?.activity === "gone";

export function createCaptainRestart(deps: CaptainRestartDeps) {
  const { log } = deps;
  const now = deps.now ?? Date.now;
  const t = {
    idle: RESTART_IDLE_TIMEOUT_MS, exit: RESTART_EXIT_TIMEOUT_MS, signal: RESTART_SIGNAL_TIMEOUT_MS,
    socketRelease: RESTART_SOCKET_RELEASE_MS, up: RESTART_UP_TIMEOUT_MS, ...deps.timeouts,
  };
  const jobs = new Map<string, Job>();

  const toPhase = (job: Job, phase: RestartPhase) => { job.phase = phase; job.phaseAt = now(); };

  /** Queue a restart; returns at once. A failed restart is replaced (the hold is still on). */
  function request(project: string, o: { fresh?: boolean; timeoutMs?: number } = {}): RestartRequestResult {
    if (!deps.host()) throw new Error("captain restart needs the daemon host (cmux runtime + CLI) — none is wired");
    const cur = jobs.get(project);
    if (cur && cur.phase !== "failed") return { status: "pending", mode: cur.mode, phase: cur.phase };

    let mode: RestartMode = o.fresh ? "fresh" : "quick";
    let note: string | undefined;
    if (mode === "quick") {
      const agent = deps.agentFor(project) ?? "claude";
      if (!CAPTAIN_STOP_ADAPTERS[agent]) note = `no stop adapter for ${agent} — falling back to a fresh (whole-workspace) restart`;
      else if (!deps.activity(project)?.sessionId) note = "no tracked captain session to stop — falling back to a fresh (whole-workspace) restart";
      if (note) { mode = "fresh"; log(`captain-restart ${project}: ${note}`); }
    }
    const at = now();
    const job: Job = {
      mode, phase: "waiting-idle", phaseAt: at, idleDeadline: at + (o.timeoutMs ?? t.idle), idlePolls: 0, unreadable: 0,
      // A re-run keeps what it learned about the old session, so a captain that is already over is not stopped again.
      // Not with keepsSession: that is asked for only while the session runs, and by now it may be a new process.
      old: deps.keepsSession ? undefined : cur?.old,
    };
    jobs.set(project, job);
    deps.hold.set(project, "restart");
    log(`captain-restart ${project}: ${cur ? "re-requested after failure" : "requested"} (${mode}) — delivery held`);
    return { status: "queued", mode, ...(note ? { note } : {}) };
  }

  function state(project: string): RestartState | undefined {
    const j = jobs.get(project);
    return j ? { mode: j.mode, phase: j.phase, since: j.phaseAt, ...(j.error ? { error: j.error } : {}) } : undefined;
  }

  async function fail(project: string, job: Job, reason: string): Promise<void> {
    toPhase(job, "failed");
    job.error = reason;
    const text = `captain restart ${project} failed: ${reason}. Messages to the ${slotRoleOf(project)} stay held. Fix the cause, then run \`squadrant captain restart ${project}\` again (it skips the stop step once the old session is over).`;
    log(`captain-restart ${project}: FAILED — ${reason} (delivery stays held)`);
    reportFault({ area: "captains", what: `a captain could not be restarted: ${reason}`, project, first: true });
    await deps.notify(project, text).catch((e: unknown) => log(`captain-restart ${project}: operator notice failed: ${(e as Error).message}`));
  }

  function done(project: string, sessionId: string | null | undefined): void {
    jobs.delete(project);
    deps.hold.release(project, "restart");
    log(`captain-restart ${project}: new session ${sessionId ?? "(untracked)"} up — delivery resumed`);
  }

  function snapshotOld(project: string): OldSession {
    const a = deps.activity(project);
    return { sessionId: a?.sessionId ?? null, pid: a?.pid ?? null, procStart: a?.procStart ?? null, socket: deps.host()?.captainSocket(project) };
  }

  /** The old session's process is still running (pid floor). Unknown pid → false. */
  function oldAlive(old: OldSession): boolean {
    return old.pid != null && deps.host()!.processAlive(old.pid, old.procStart);
  }

  /** The old session is over. With a known pid only the process ending counts: `/clear` (or a stray hook
   *  rebind) gives a live process a new session id, and SessionEnd fires before the process exits — typing
   *  the launch line then would land in a live agent's input box. Without a pid: its tracked record says
   *  so, or the pane rebound. */
  function oldEnded(project: string, old: OldSession): boolean {
    if (old.pid != null) return !oldAlive(old);
    const a = deps.activity(project);
    if (a && old.sessionId && a.sessionId !== old.sessionId) return true;
    return over(a);
  }

  async function waitIdle(project: string, job: Job): Promise<void> {
    if (now() > job.idleDeadline) {
      jobs.delete(project);
      deps.hold.release(project, "restart");
      const waited = Math.round((job.idleDeadline - job.phaseAt) / 60_000);
      const text = `captain restart ${project}: gave up after ${waited} min — the ${slotRoleOf(project)} never went idle (last: ${job.lastReason ?? "busy"}). Nothing was restarted and delivery resumed; end the turn and run \`squadrant captain restart ${project}\` again.`;
      log(`captain-restart ${project}: ${text}`);
      await deps.notify(project, text).catch(() => { /* harmless: the daemon logs a notice that was not shown */ });
      return;
    }
    // A re-run (or a captain that crashed meanwhile) whose old session is already over: nothing to stop.
    // Through `stopping`, which still waits for the old peer socket to be released.
    if (job.mode === "quick" && job.old && oldEnded(project, job.old)) {
      log(`captain-restart ${project}: old session already over — skipping the stop step`);
      toPhase(job, "stopping");
      return;
    }
    const surface = await deps.resolveSurface(project);
    // A missing surface may be a cmux read error: never treat it as gone (a launch would add a second captain).
    if (!surface) { job.idlePolls = 0; job.lastReason = "no-surface"; return; }
    // #1266: a captain moved to the background. `/exit` typed in its tab would reach Claude Code's session list or the
    // moved session, never the process left behind, so that one is ended directly, once the moved session's turn (which
    // may be writing the handoff) is over.
    const socket = job.mode === "quick" && !deps.keepsSession ? deps.host()!.captainSocket(project) : undefined;
    const moved = socket ? deps.host()!.movedAway?.(socket) : undefined;
    if (moved) {
      if (!moved.idle) { job.idlePolls = 0; job.lastReason = "its background session is mid-turn"; return; }
      if (++job.idlePolls < CAPTAIN_IDLE_POLLS) return;
      if (deps.deliveryBusy?.(project)) { job.lastReason = "delivery-in-flight"; return; }
      job.old = snapshotOld(project);
      if (job.old.pid == null || !oldAlive(job.old)) { job.lastReason = "pid-unknown"; return; }
      deps.signal(job.old.pid);
      job.exitSentAt = job.signalledAt = now();
      toPhase(job, "stopping");
      log(`captain-restart ${project}: captain was moved to the background — sent SIGTERM to the process left in its tab (pid ${job.old.pid})`);
      return;
    }
    const a = deps.activity(project);
    // #1246: a live module's own session state is the idle truth; the screen is only read without it.
    const module = deps.plugin?.moduleState?.({ role: "captain", project })?.session;
    const verdict = captainIdleVerdict({ activity: a, screen: module ? null : await deps.cmux.readPaneScreen(surface), module });
    if (!verdict.idle) {
      job.idlePolls = 0;
      if (verdict.reason !== job.lastReason) log(`captain-restart ${project}: not idle: ${verdict.reason}`);
      job.lastReason = verdict.reason;
      return;
    }
    if (!verdict.exited && ++job.idlePolls < CAPTAIN_IDLE_POLLS) return;
    // #1034: a delivery pass that began before the hold may still be typing.
    if (deps.deliveryBusy?.(project)) { job.lastReason = "delivery-in-flight"; return; }

    job.old = snapshotOld(project);
    if (job.mode === "fresh") { await relaunchFresh(project, job); return; }
    if (verdict.exited) {
      log(`captain-restart ${project}: captain session ${verdict.exited} — nothing to stop`);
      toPhase(job, "stopping"); // waits for its process to end and its socket to be released
      return;
    }
    if (deps.keepsSession) {
      if (job.old.pid == null) { job.lastReason = "pid-unknown"; return; }
      // Ending the process would throw away what the operator has typed and not sent.
      const box = await deps.host()!.inputState?.(surface);
      if (box === "draft" || box === "dialog") { job.idlePolls = 0; job.lastReason = box === "draft" ? "unsent text in its input box" : "an open dialog"; return; }
      if (box === undefined) {
        job.lastReason = "input box not readable";
        if (++job.unreadable > UNREADABLE_POLLS) await fail(project, job, "its input box could not be read, so it was not restarted: text that was typed and not sent would be lost");
        return;
      }
      deps.signal(job.old.pid);
      job.exitSentAt = job.signalledAt = now();
      toPhase(job, "stopping");
      log(`captain-restart ${project}: session ${job.old.sessionId} idle — sent SIGTERM to pid ${job.old.pid}`);
      return;
    }
    const adapter = CAPTAIN_STOP_ADAPTERS[deps.agentFor(project) ?? "claude"];
    try {
      const busy = (deps.agentFor(project) ?? "claude") === "claude" ? moduleInputDefer(deps.plugin, { role: "captain", project }) : undefined;
      if (busy) throw busy;
      await deps.cmux.send(surface, adapter.exitCommand, { agent: "claude" });
    } catch (e) {
      // An unconfirmed Enter may still have landed (the box vanishes as the agent exits): go on to the
      // stop wait, whose SIGTERM fallback covers a stop command that did not take.
      if (e instanceof SubmitUnconfirmed) log(`captain-restart ${project}: ${adapter.exitCommand} submit unconfirmed — waiting for the session to end anyway`);
      else if (e instanceof DeferDelivery) { job.idlePolls = 0; job.lastReason = e.reason; return; }
      else throw e;
    }
    job.exitSentAt = now();
    toPhase(job, "stopping");
    log(`captain-restart ${project}: captain idle — ${adapter.exitCommand} sent to session ${job.old.sessionId}`);
  }

  async function stopping(project: string, job: Job): Promise<void> {
    const old = job.old!;
    if (!oldEnded(project, old)) {
      if (job.signalledAt === undefined && now() - (job.exitSentAt ?? job.phaseAt) > t.exit) {
        if (old.pid == null || !deps.host()!.processAlive(old.pid, old.procStart)) {
          await fail(project, job, "the captain did not exit after the stop command and its pid is unknown");
          return;
        }
        deps.signal(old.pid);
        job.signalledAt = now();
        log(`captain-restart ${project}: no exit within ${Math.round(t.exit / 1000)}s — sent SIGTERM to pid ${old.pid}`);
      } else if (job.signalledAt !== undefined && now() - job.signalledAt > t.signal) {
        await fail(project, job, `the captain (pid ${old.pid}) did not exit after the stop command and SIGTERM`);
      }
      return;
    }
    job.endedAt ??= now();
    if (old.socket && (await deps.host()!.socketLive(old.socket))) {
      if (now() - job.endedAt > t.socketRelease) await fail(project, job, `the old session ended but ${old.socket} still accepts connections`);
      return;
    }
    log(`captain-restart ${project}: old session ended and its socket released — relaunching in the same surface`);
    toPhase(job, "relaunching");
  }

  async function relaunchFresh(project: string, job: Job): Promise<void> {
    toPhase(job, "relaunching");
    const host = deps.host()!;
    log(`captain-restart ${project}: running launch --fresh (whole workspace)`);
    try { await host.launchFresh(project); } catch (e) { await fail(project, job, `launch --fresh failed: ${(e as Error).message}`); return; }
    job.launchedAt = now();
  }

  async function relaunching(project: string, job: Job): Promise<void> {
    const host = deps.host()!;
    if (job.launchedAt === undefined) {
      const surface = await deps.resolveSurface(project);
      if (!surface) {
        if (now() - job.phaseAt > t.up) await fail(project, job, "the captain surface is gone — nothing to type the launch command into");
        return;
      }
      let line: string;
      try { line = await host.launchLine(project); } catch (e) { await fail(project, job, `could not build the launch command: ${(e as Error).message}`); return; }
      // The shell's own CMUX_* ids go stale after a workspace drag: export the live ones first.
      const env = await host.paneEnv(surface).catch(() => /* harmless: undefined says that the environment is not known */ undefined);
      if (!env) log(`captain-restart ${project}: could not resolve the surface's CMUX ids — launching with the shell's own`);
      const exports = env && Object.keys(env).length > 0
        ? `export ${Object.entries(env).map(([k, v]) => `${k}=${shellQuote(v)}`).join(" ")}; `
        : "";
      // Last check before typing: the old process must be gone, or the line lands in a live agent's input
      // box. Back to the idle wait, which stops it again through the stop adapter and the send guard.
      if (job.old && oldAlive(job.old)) {
        log(`captain-restart ${project}: old captain pid ${job.old.pid} is still alive — not typing the launch command; stopping it again`);
        Object.assign(job, { idlePolls: 0, idleDeadline: now() + t.idle, exitSentAt: undefined, signalledAt: undefined, endedAt: undefined });
        toPhase(job, "waiting-idle");
        return;
      }
      try { await host.typeLine(surface, exports + line); } catch (e) { await fail(project, job, `typing the launch command failed: ${(e as Error).message}`); return; }
      job.launchedAt = now();
      await host.retitle?.(project, surface).catch((e: unknown) => log(`captain-restart ${project}: old titles kept: ${(e as Error).message}`));
      log(`captain-restart ${project}: launch command typed into ${surface.workspaceId}/${surface.surfaceId}`);
      return;
    }
    const agent = deps.agentFor(project) ?? "claude";
    // An agent with no native activity (non-claude, fresh fallback) has no session id to wait for.
    if (agent !== "claude") { done(project, undefined); return; }
    const a = deps.activity(project);
    const up = !!a?.sessionId && (deps.keepsSession ? a.pid != null && (a.pid !== job.old?.pid || a.procStart !== job.old?.procStart) : a.sessionId !== job.old?.sessionId) && !over(a);
    if (up && deps.channelExpected(project)) {
      const sock = host.captainSocket(project);
      if (sock && (await host.socketLive(sock))) { done(project, a!.sessionId); return; }
    } else if (up) { done(project, a!.sessionId); return; }
    if (now() - job.launchedAt > t.up) {
      await fail(project, job, up
        ? `new session ${a!.sessionId} started but its peer socket is not live after ${Math.round(t.up / 1000)}s`
        : `no new captain session within ${Math.round(t.up / 1000)}s of the launch`);
    }
  }

  async function step(project: string, job: Job): Promise<void> {
    switch (job.phase) {
      case "waiting-idle": return waitIdle(project, job);
      case "stopping": return stopping(project, job);
      case "relaunching": return relaunching(project, job);
      case "failed": return;
    }
  }

  // Same overlap guard as compact: an interval tick mid-step must not type twice.
  let ticking = false;
  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      for (const [project, job] of [...jobs]) {
        try { await step(project, job); }
        catch (e) { await fail(project, job, (e as Error).message); }
      }
    } finally { ticking = false; }
  }

  return { request, tick, state, pendingCount: () => jobs.size };
}

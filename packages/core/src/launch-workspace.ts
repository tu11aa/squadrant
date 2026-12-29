// Workspace-boot orchestration — driver-agnostic algorithm (#367 command-thinning).
// CLI-edge concerns (concrete driver construction, cmuxLocal, buildAgentCmd) are
// injected as closures; core only imports from @squadrant/shared.

import type { RuntimeDriver, WorkspaceRef } from "@squadrant/shared";
import { reportFault, findTitled, isolatedSessionEnvPrefix, isSlotTabTitle } from "@squadrant/shared";
import { shouldStartFresh, recordSession } from "./session-freshness.js";
import { boundedLaunchLine } from "./launch-line.js";
import { isDaemonSocketLive } from "./protocol.js";
import { shellQuote } from "./crew-protocol.js";

// ─── deliverStartupPrompt ────────────────────────────────────────────────────

export type StartupSurfaceState = "loading" | "idle" | "working";

export interface StartupDeliveryOptions {
  /** Max time to wait for the surface to leave the cold-init splash. */
  readyTimeoutMs?: number;
  /** Pause after a send before checking whether the turn started. */
  settleMs?: number;
  /** Poll cadence while waiting for readiness. */
  pollMs?: number;
  /** Hard cap on (re)send attempts. */
  maxAttempts?: number;
  /**
   * Injected surface-state classifier. CLI injects classifyStartupSurface from
   * @squadrant/workspaces. Defaults to () => "idle" (always ready) when omitted.
   */
  classifyScreen?: (screen: string) => StartupSurfaceState;
}

/**
 * #292: deliver the captain/command startup prompt deterministically instead of
 * on a fixed 8s timer. CC cold-init takes 5–15s, so a fixed delay either wastes
 * boot time or — on a slow boot — drops the prompt on the splash screen (#235),
 * leaving the captain idle and the relay unbooted.
 *
 * The loop, per attempt: (1) poll until the surface is past the splash; (2) if a
 * turn is already running, stop — never queue a duplicate startup run; (3) send;
 * (4) after a short settle, re-check — a real submit flips the surface to
 * "working", so we re-send ONLY while it's still "idle" (keystrokes were dropped).
 * Re-sending strictly on observed-still-idle is what guards against duplicate
 * runs: a prompt that landed is never sent twice. Best-effort and never throws.
 *
 * #789: confirm-or-fail. Returns true only when the prompt is observed to land
 * (the surface changed after a send) or a turn was already in flight. A prompt
 * that never lands — the silent-empty-captain path this issue is about — returns
 * false AND writes an actionable warning to stderr, so a launch can never end
 * with an idle captain and no signal. The loading-timeout branch (unrecognized
 * chrome) still sends at most once: a second blind prompt into an unreadable
 * pane risks a duplicate turn, so it fails loud instead.
 */
export async function deliverStartupPrompt(
  runtime: Pick<RuntimeDriver, "readScreen" | "send">,
  refId: string,
  prompt: string,
  opts: StartupDeliveryOptions = {},
): Promise<boolean> {
  const classify = opts.classifyScreen ?? (() => "idle" as const);
  const readyTimeoutMs = opts.readyTimeoutMs ?? 30_000;
  const settleMs = opts.settleMs ?? 2_500;
  const pollMs = opts.pollMs ?? 1_000;
  const maxAttempts = opts.maxAttempts ?? 3;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const read = async () => runtime.readScreen(refId).catch(() => /* harmless: an empty screen is looked at again */ "");

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Phase 1 — wait out cold init (poll, don't guess with a fixed delay).
    // Keep the last-read screen as the pre-send baseline for the Phase-3 check.
    const deadline = Date.now() + readyTimeoutMs;
    let preSend = await read();
    let state = classify(preSend);
    while (state === "loading" && Date.now() < deadline) {
      await sleep(pollMs);
      preSend = await read();
      state = classify(preSend);
    }

    // A turn is already in flight (a prior attempt landed, or a resumed session
    // auto-continued). Never keystroke into it — that would queue a duplicate run.
    if (state === "working") return true;

    // Phase 2 — deliver. We send on "idle" (input-ready) and, as a non-hanging
    // fallback, on a "loading" timeout (e.g. a non-Claude agent whose chrome we
    // don't recognize) so a launch is never left silently without its prompt.
    await runtime.send(refId, prompt).catch((error) => reportFault({ area: "captains", what: "the first message of a captain could not be sent; it is tried again", error, first: false }));

    // Phase 3 — confirm by whether the surface CHANGED, not by re-matching a
    // working-spinner. The old guard re-sent "while still idle", relying on
    // classifyStartupSurface → CC_WORKING_RE matching the live spinner. The newer
    // CC renders the early turn as a bare "✽ Synthesizing…" (no timer/token/shell
    // marker) and streams "⏺ Thinking…" with no spinner line at all — none of
    // which CC_WORKING_RE matches — so a captain that ALREADY accepted the prompt
    // and is busy thinking reads as "idle" at the +settleMs sample, and the loop
    // re-sends → duplicate startup run (cmux/CC render drift, audit A3; the code
    // is unchanged since v0.6.2). A LANDED prompt always mutates the surface (the
    // submitted message echoes into the transcript and the turn begins); DROPPED
    // keystrokes (#235) leave the surface byte-identical to the pre-send baseline.
    // Re-send only on no-change — robust to whatever the spinner renders as.
    await sleep(settleMs);
    const after = await read();
    if (after !== preSend) return true;

    // Never appeared ready: the single blind send is all we can safely do. A
    // second blind send could duplicate a turn in a pane we cannot read, so fail
    // loud instead of looping.
    if (state === "loading") break;
  }

  process.stderr.write(
    `⚠️  Startup prompt not confirmed on ${refId} after ${maxAttempts} attempt(s) — ` +
      `the agent may be idle with no startup prompt. Re-run launch, or send it manually.\n`,
  );
  return false;
}

// ─── bootWorkspace ───────────────────────────────────────────────────────────

/** What an open workspace and its slot tab may be called; the first of each is what they are called now. */
export interface SlotTitles { workspace: readonly string[]; tab: readonly string[] }

/**
 * Give a workspace that was opened under an older title its current titles, in place. A tab that already names a role
 * keeps it: the session in it was not restarted, so a switch of the role has not reached it. Best effort: the old
 * titles keep working.
 */
async function retitleOpen(runtime: RuntimeDriver, ws: WorkspaceRef, titles: SlotTitles): Promise<void> {
  try {
    const tab = findTitled(await runtime.listSurfaces(ws.id), titles.tab, (s) => s.title);
    if (tab && !isSlotTabTitle(tab.title ?? "")) await runtime.renamePane?.(tab, titles.tab[0]);
    if (ws.name !== titles.workspace[0]) await runtime.renameWorkspace?.(ws.id, titles.workspace[0]);
  } catch (e) {
    process.stderr.write(`(workspace '${ws.name}' keeps its old title: ${(e as Error).message})\n`);
  }
}

export interface BootWorkspaceOpts {
  runtime: RuntimeDriver;
  workspaceName: string;
  /** A project's workspace: every title to look for, and the slot tab's. Absent: `workspaceName` alone names both. */
  titles?: SlotTitles;
  agentCmd: string;
  cwd?: string;
  forceFresh?: boolean;
  pinToTop?: boolean;
  initialPrompt?: string;
  classifyScreen?: (screen: string) => StartupSurfaceState;
  onStoppingStale?: (name: string) => void;
  onAlreadyExists?: (name: string) => void;
  onCreated?: (name: string) => void;
  /**
   * #1104: the agent's `--messaging-socket-path`. Stopping a stale workspace
   * only signals its agent; the old process keeps listening here for a few
   * seconds, and Claude Code refuses to start on a live socket path (the
   * startup prompt then lands in the bare shell). When set, spawn waits until
   * nothing listens here.
   */
  messagingSocketPath?: string;
  /** Bound for that wait (default 10s); on timeout the boot throws without spawning. */
  staleExitTimeoutMs?: number;
}

async function waitForSocketRelease(sockPath: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (await isDaemonSocketLive(sockPath)) {
    if (Date.now() >= deadline) {
      throw new Error(
        `the old agent is still listening on ${sockPath} ${Math.round(timeoutMs / 1000)}s after its workspace was closed — ` +
          `stop that process, then re-run launch`,
      );
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

/**
 * Spawn (or re-focus) a workspace and deliver the startup prompt.
 * Mirrors the old launchWorkspace implementation but with CLI-edge
 * concerns (cmuxLocal, chalk) injected as callbacks.
 */
export async function bootWorkspace(opts: BootWorkspaceOpts): Promise<void> {
  const {
    runtime, workspaceName, agentCmd, cwd,
    forceFresh = false, pinToTop = false, initialPrompt,
  } = opts;

  const existing = await runtime.status(opts.titles?.workspace ?? workspaceName);
  if (existing && forceFresh) {
    opts.onStoppingStale?.(workspaceName);
    try {
      await runtime.stop(existing.id);
    } catch (e) {
      process.stderr.write(`(stale workspace '${workspaceName}' close failed: ${(e as Error).message})\n`);
    }
    if (opts.messagingSocketPath) {
      await waitForSocketRelease(opts.messagingSocketPath, opts.staleExitTimeoutMs ?? 10_000);
    }
  } else if (existing) {
    if (opts.titles) await retitleOpen(runtime, existing, opts.titles);
    opts.onAlreadyExists?.(workspaceName);
    return;
  }

  const ref = await runtime.spawn({
    name: workspaceName,
    ...(opts.titles ? { tabTitle: opts.titles.tab[0] } : {}),
    workdir: cwd ?? process.cwd(),
    command: boundedLaunchLine(agentCmd),
    pinToTop,
  });

  if (initialPrompt) {
    // #292: deterministic delivery — poll for input-readiness, send, and bounded
    // re-send if the first turn was dropped (replaces the racy fixed 8s delay
    // that dropped the prompt on slow 5–15s cold boots). Fire-and-forget, as the
    // old setTimeout was, so launch stays non-blocking and `--all` dispatches
    // captains in parallel; the loop's pending poll timers keep the CLI process
    // alive until delivery completes.
    void deliverStartupPrompt(runtime, ref.id, initialPrompt, {
      classifyScreen: opts.classifyScreen,
    });
  }

  opts.onCreated?.(workspaceName);
}

// ─── launchOneWorkspace ──────────────────────────────────────────────────────

export interface LaunchOneOpts {
  workspaceName: string;
  /** See BootWorkspaceOpts.titles. */
  titles?: SlotTitles;
  /** The workspace's key in sessions.json (default: `workspaceName`). It must outlive a new title, or the next launch reads as the first one. */
  sessionKey?: string;
  role: string;
  /** #1298: the role file when it is not `role`'s own (`commander` in the captain slot). */
  roleFile?: string;
  cwd: string;
  /** Honour the --fresh CLI flag when true. */
  forceFreshOverride?: boolean;
  /**
   * Honour the --keep CLI flag when true: suppress the "new day" and
   * "template instructions updated" auto-fresh reasons so the session
   * resumes. Never suppresses "first launch" — there is no session to
   * resume yet.
   */
  keepOverride?: boolean;
  sessionsPath: string;
  /** #983 6a: pre-move sessions.json, read until `sessionsPath` exists. */
  legacySessionsPath?: string;
  templatesDir: string;
  /**
   * CLI-edge factory: called with the resolved forceFresh flag so the CLI can
   * pass it through to buildAgentCmd (from @squadrant/agents, unavailable here).
   */
  agentCmdFactory: (forceFresh: boolean) => string;
  initialPrompt?: string;
  runtime: RuntimeDriver;
  pinToTop?: boolean;
  classifyScreen?: (screen: string) => StartupSurfaceState;
  onFreshReason?: (reason: string) => void;
  onStoppingStale?: (name: string) => void;
  onAlreadyExists?: (name: string) => void;
  onCreated?: (name: string) => void;
  /** #1104: see BootWorkspaceOpts.messagingSocketPath. */
  messagingSocketPath?: string;
  /** #1178: squadrant's own pane key (`captain:<project>`), injected into the captain's env so its
   *  hooks report activity against a key that survives cmux workspace drag/restore. */
  paneKey?: string;
}

/**
 * Full workspace-boot orchestration: fresh-session check → recordSession →
 * agentCmd build → bootWorkspace (spawn + prompt delivery).
 *
 * Mirrors the old launchOne inner function with driver construction and
 * chalk output extracted to injectable callbacks.
 */
/**
 * The fresh-session decision + the full agent command line (env prefixes included) + recordSession.
 * Shared by launchOneWorkspace (spawn a workspace) and captainLaunchLine (#1179: type it into a shell).
 */
function prepareLaunch(opts: LaunchOneOpts): { agentCmd: string; forceFresh: boolean } {
  let forceFresh = !!opts.forceFreshOverride;
  if (!forceFresh) {
    const auto = shouldStartFresh(opts.sessionKey ?? opts.workspaceName, opts.roleFile ?? opts.role, {
      sessionsPath: opts.sessionsPath,
      legacySessionsPath: opts.legacySessionsPath,
      templatesDir: opts.templatesDir,
    });
    if (auto.fresh && opts.keepOverride && auto.reason !== "first launch") {
      opts.onFreshReason?.(`keeping previous session (--keep) despite: ${auto.reason}`);
    } else if (auto.fresh) {
      opts.onFreshReason?.(auto.reason ?? "starting fresh");
      forceFresh = true;
    }
  }

  const builtCmd = opts.agentCmdFactory(forceFresh);
  // #636: this is the ONLY place a captain session is spawned, so it's the
  // one place we can positively mark a process tree as "captain" — inherited
  // by the agent CLI and every `squadrant` subcommand later run from inside
  // this pane. ensureDaemon() requires this marker before it will mutate the
  // shared daemon's registration; every other role is deliberately unmarked.
  // #1046: an isolated config (dev daemon) also carries SQUADRANT_CONFIG.
  const agentCmd = isolatedSessionEnvPrefix() + (opts.role === "captain"
    ? `${opts.paneKey ? `SQUADRANT_PANE_KEY=${opts.paneKey} ` : ""}SQUADRANT_ROLE=captain ${opts.roleFile === "commander" ? "SQUADRANT_COMMANDER=1 " : ""}${builtCmd}`
    : builtCmd);
  recordSession(opts.sessionKey ?? opts.workspaceName, opts.roleFile ?? opts.role, {
    sessionsPath: opts.sessionsPath,
    legacySessionsPath: opts.legacySessionsPath,
    templatesDir: opts.templatesDir,
  });
  return { agentCmd, forceFresh };
}

/**
 * #1179: the line a captain restart types into the shell its agent left behind — the same command
 * launchOneWorkspace would spawn, preceded by a `cd` to the captain's directory. Long lines go through a
 * file (boundedLaunchLine), exactly as a spawn does.
 */
/** `launch --print-command` prints the line after this marker (other launch output may share stdout). */
export const LAUNCH_LINE_MARKER = "squadrant-launch-line: ";

/** Pure. The launch line from `launch --print-command` output, or undefined. */
export function parseLaunchLine(stdout: string): string | undefined {
  const l = stdout.split("\n").find((s) => s.startsWith(LAUNCH_LINE_MARKER));
  return l ? l.slice(LAUNCH_LINE_MARKER.length) : undefined;
}

export function captainLaunchLine(opts: LaunchOneOpts): string {
  const { agentCmd } = prepareLaunch(opts);
  return `cd ${shellQuote(opts.cwd)} && ${boundedLaunchLine(agentCmd)}`;
}

export async function launchOneWorkspace(opts: LaunchOneOpts): Promise<void> {
  const { agentCmd, forceFresh } = prepareLaunch(opts);

  await bootWorkspace({
    runtime: opts.runtime,
    workspaceName: opts.workspaceName,
    titles: opts.titles,
    agentCmd,
    cwd: opts.cwd,
    forceFresh,
    pinToTop: opts.pinToTop,
    initialPrompt: opts.initialPrompt,
    classifyScreen: opts.classifyScreen,
    onStoppingStale: opts.onStoppingStale,
    onAlreadyExists: opts.onAlreadyExists,
    onCreated: opts.onCreated,
    messagingSocketPath: opts.messagingSocketPath,
  });
}

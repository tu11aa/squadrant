// packages/cli/src/lib/captain-channel-factory.ts
//
// #667 slice 4: build a ClaudePeerChannel aimed at ONE project's captain.
//
// A captain is not a TaskRecord, so every lookup here is keyed by project name
// and the "taskId" argument the port passes is the project name. That is a
// deliberate reuse of the port's shape, not a mistake — captainSocketPath()
// derives the address from the project name alone.

import { createServer, connect as netConnect } from "node:net";
import fs from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import chalk from "chalk";
import { ClaudePeerChannel, ClaudeReceiptListener, writeLine, readClaudeStatusBySocketPath, movedSession, CLAUDE_SESSIONS_DIR, OpencodeHttpChannel, parseRegistryDir, sameProcessStart } from "@squadrant/agents";
import { captainSocketPath, CC_SOCKS_DIR, ensureSocksDir, readCaptainAddress } from "@squadrant/core";
import type { ControlChannel } from "@squadrant/core";

let shared: ClaudeReceiptListener | undefined;

/**
 * #711: register a name for the socket we just bound.
 *
 * The receiving Claude session resolves a sender's display name by looking the
 * sender's socket path up in ~/.claude/sessions/<pid>.json. We bind a socket
 * but never wrote such an entry, so every daemon-sent lifecycle message
 * (CREW DONE / BLOCKED / IDLE / TAKEOVER) rendered as anonymous "Another Claude
 * session" plus Claude's reduced-trust peer guardrail — squadrant's own signals
 * delivered under third-party framing.
 *
 * Tradeoff accepted (issue #711, direction 1): this entry makes this process
 * visible as a peer in ListAgents to every Claude session on the machine.
 * Stray traffic is inert — the receipt listener discards every frame that is
 * not a peer_message_status receipt.
 *
 * Best-effort: a write failure must degrade to the old anonymous-wrapper
 * behaviour, never block channel construction.
 */
const registryEntryPath = (): string => join(CLAUDE_SESSIONS_DIR, `${process.pid}.json`);

function unregisterSenderIdentity(): void {
  try {
    fs.unlinkSync(registryEntryPath());
  } catch {
    // harmless: absent is the normal case after a failed write or a prior clean exit
  }
}

function registerSenderIdentity(socketPath: string): void {
  try {
    // Pids get reused: a leftover file from a dead process that owned this pid
    // must never survive as "our" identity.
    unregisterSenderIdentity();
    fs.mkdirSync(CLAUDE_SESSIONS_DIR, { recursive: true });
    // kind:"daemon" is one of Claude's own registry kinds — verified in the
    // compiled binary at ~/.local/share/claude/versions/2.1.241 (Mach-O, not an
    // npm cli.js): strings -a <binary> | grep 'interactive","bg","daemon'
    // → ["interactive","bg","daemon","daemon-worker"]. Name resolution reads
    // `name` regardless of kind, so the registry stays truthful and the
    // receiver renders `name` instead of "Another Claude session".
    // No status/statusUpdatedAt: we never refresh them, and a frozen timestamp
    // reads as a live-but-stuck session to anything trusting it.
    fs.writeFileSync(
      registryEntryPath(),
      JSON.stringify({
        pid: process.pid,
        sessionId: randomUUID(),
        name: "squadrantd",
        messagingSocketPath: socketPath,
        kind: "daemon",
        peerProtocol: 1,
      }),
    );
    // Same contract Claude itself uses for this file (process.on("exit") unlink
    // + graceful-stop unlink): a SIGKILLed writer leaves the entry behind, but
    // readers liveness-check by pid, so a dead daemon's entry is inert. A CLEAN
    // exit never leaves one — the frozen-fresh-forever class is reserved for
    // hard kills, where no handler can run.
    process.on("exit", unregisterSenderIdentity);
  } catch {
    // harmless: anonymous wrapper is the pre-#711 behaviour — acceptable degradation
  }
}

/**
 * One listener per process — it binds a socket, so constructing several would EADDRINUSE.
 *
 * The path is PID-scoped. A fixed `squadrantd.sock` was shared by the daemon and
 * every CLI invocation, so whichever started second died on EADDRINUSE — and when
 * that was the daemon, the whole control plane went down (live, 2026-08-19).
 * Receipts are routed by the `from` address we advertise, so a per-process name
 * costs nothing and removes the collision class entirely.
 */
export async function sharedReceiptListener(): Promise<ClaudeReceiptListener> {
  if (shared) return shared;
  // The daemon is usually the first process to touch CC_SOCKS_DIR after a
  // reboot clears /tmp — if it leaves the directory 755, no claude session can
  // launch afterwards (2026-09-03).
  ensureSocksDir();
  const socketPath = `${CC_SOCKS_DIR}/squadrantd-${process.pid}.sock`;
  const listener = new ClaudeReceiptListener({
    socketPath,
    createServer: (h) => createServer(h),
    // A UDS path is not cleaned up when a process is killed, so our own leftover
    // must never be the reason we refuse to start.
    unlinkStale: (p) => { try { fs.unlinkSync(p); } catch { /* harmless: absent is the normal case */ } },
    log: (m) => console.error(chalk.dim(m)),
  });
  // Cache only AFTER a successful bind (#712). Assigning `shared` before start()
  // resolves meant a transient listen failure permanently poisoned the module-level
  // singleton: every later call saw `shared` truthy and returned the never-started
  // listener without retrying the bind at all.
  await listener.start();
  registerSenderIdentity(socketPath);
  shared = listener;
  return shared;
}

/**
 * An unstarted receipt listener private to one short-lived CLI command (`crew send`).
 *
 * The path is PID-scoped like the daemon's, and `unlinkStale` is set: a fixed
 * path with no unlink meant one interrupted send left the file behind and every
 * later send died on EADDRINUSE; two concurrent sends collided the same way (#1033).
 * Receipts are routed by the `from` address the listener advertises, so a
 * per-process name needs no receiver-side change. stop() removes the file.
 */
export function createCliReceiptListener(opts: { pid?: number; dir?: string } = {}): ClaudeReceiptListener {
  const dir = opts.dir ?? CC_SOCKS_DIR;
  if (!opts.dir) ensureSocksDir();
  return new ClaudeReceiptListener({
    socketPath: `${dir}/squadrantd-cli-${opts.pid ?? process.pid}.sock`,
    createServer: (h) => createServer(h),
    unlinkStale: (p) => { try { fs.unlinkSync(p); } catch { /* harmless: absent is the normal case */ } },
    log: (m) => console.error(chalk.dim(m)),
  });
}

/**
 * Resolve a captain's own session id from the registry entry keyed by the
 * socket path squadrant chose at launch (#709) — the same entry
 * readClaudeStatusBySocketPath already reads for statusFor. Wiring this into
 * sessionIdFor restores the pid-reuse guard and drops the "Another Claude
 * session sent a message" wrapper on the captain side. A captain that has not
 * registered yet (just booted) resolves to undefined here, same as before: no
 * session_id is sent, and the guard is skipped for that send rather than
 * throwing.
 */
export function captainSessionIdFor(taskId: string, socketFor: (project: string) => string = captainSocketPath): string | undefined {
  return readClaudeStatusBySocketPath(socketFor(taskId))?.sessionId;
}

/** The captain session the daemon's activity tracker holds for a project (#1178): identity + pid floor. */
export interface TrackedCaptain { sessionId: string | null; pid: number | null; procStart: string | null }

export interface CaptainSocketDeps {
  /** The tracker's captain session for the project, or undefined. */
  tracked: (project: string) => TrackedCaptain | undefined;
  /** Raw `~/.claude/sessions/*.json` entries (pid from the filename). */
  sessions?: () => Array<{ pid: number; sessionId?: string; procStart?: string; messagingSocketPath?: string }>;
  pidAlive?: (pid: number) => boolean;
  socksDir?: string;
}

const pidExists = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { /* harmless: an error is the answer: the process is gone */ return (e as NodeJS.ErrnoException).code === "EPERM"; }
};
const readSessions = () => {
  try {
    return parseRegistryDir(fs.readdirSync(CLAUDE_SESSIONS_DIR), (n) => fs.readFileSync(join(CLAUDE_SESSIONS_DIR, n), "utf8"));
  } catch { /* harmless: no folder: no Claude session was ever started here */ return []; }
};

/**
 * #1179 socket resolve: the peer socket to reach a project's captain.
 *
 * The derived path (`squadrant-captain-<project>.sock`, what `squadrant launch` passes) when a live
 * session claims it. A captain started another way (e.g. a background session re-attached with
 * `claude attach`) has its own socket, and every captain message fell back to the pane. Then: the
 * socket of the session the activity tracker holds for `captain:<project>` — only when its session
 * file names the same session id and the same process instance (pid + start time). #675 boundary:
 * the only socket ever returned besides the derived one is that tracked captain's; a socket some other
 * session on the machine advertises is never written to. Nothing proven ⇒ the derived path (the send
 * then reports gone and falls back to the pane, as before).
 */
export function resolveCaptainSocket(project: string, deps: CaptainSocketDeps): string {
  const derived = captainSocketPath(project, deps.socksDir);
  const sessions = (deps.sessions ?? readSessions)();
  const alive = deps.pidAlive ?? pidExists;
  if (sessions.some((s) => s.messagingSocketPath === derived && alive(s.pid))) return derived;
  const t = deps.tracked(project);
  if (!t?.sessionId || t.pid == null || !t.procStart) return derived;
  const own = sessions.find((s) => s.pid === t.pid);
  if (!own || own.sessionId !== t.sessionId || typeof own.procStart !== "string" || !own.messagingSocketPath) return derived;
  if (!sameProcessStart(own.procStart.trim().replace(/\s+/g, " "), t.procStart) || !alive(own.pid)) return derived;
  return own.messagingSocketPath;
}

export async function buildCaptainChannel(opts: { socketFor?: (project: string) => string } = {}): Promise<ClaudePeerChannel> {
  const receipts = await sharedReceiptListener();
  const socketFor = opts.socketFor ?? captainSocketPath;
  return new ClaudePeerChannel({
    // The port's taskId IS the project name for captains.
    socketPathFor: (taskId) => socketFor(taskId),
    sessionIdFor: (taskId) => captainSessionIdFor(taskId, socketFor),
    // Captains are identified in the registry by their cwd (the project path).
    // Resolve by the socket path squadrant chose at launch, NOT by cwd: a captain
    // in /tmp/x registers cwd "/private/tmp/x" on macOS, so cwd matching silently
    // missed and every captain ping reported accepted-unconfirmed.
    statusFor: (taskId) => readClaudeStatusBySocketPath(socketFor(taskId)),
    movedTo: movedSession,
    wire: (p, e) => writeLine(p, e, { connect: (path) => netConnect(path) }),
    receipts,
    newMsgId: () => randomUUID(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (m) => console.error(chalk.dim(m)),
  });
}

export interface CaptainChannelRetryOpts {
  build?: () => Promise<ClaudePeerChannel>;
  sleep?: (ms: number) => Promise<void>;
  log?: (m: string) => void;
  initialDelayMs?: number;
  maxDelayMs?: number;
  /** #1100: called after every failed attempt, before the backoff sleep. */
  onAttemptFailed?: () => void;
}

/** #786: one channel per agent that has one. `agentFor` lets the daemon choose. */
export async function buildCaptainChannels(opts: {
  stateRoot: string;
  configAgent?: string;
  /** #1179: resolve the claude captain's socket through the tracked session (see resolveCaptainSocket). */
  socketFor?: (project: string) => string;
}): Promise<{ channels: Record<string, ControlChannel>; agentFor: (project: string) => string | undefined }> {
  const claude = await buildCaptainChannel({ socketFor: opts.socketFor });
  const opencode = new OpencodeHttpChannel({
    portFor: (project) => readCaptainAddress(opts.stateRoot, project)?.port,
    sessionFor: (project) => readCaptainAddress(opts.stateRoot, project)?.sessionId,
  });
  return {
    channels: { claude, opencode },
    agentFor: (project) => resolveCaptainAgent(opts.stateRoot, project, opts.configAgent),
  };
}

/** #786: the record wins — `--agent` is a CLI flag that never reaches config. */
export function resolveCaptainAgent(
  stateRoot: string,
  project: string,
  configAgent: string | undefined,
): string | undefined {
  return readCaptainAddress(stateRoot, project)?.agent ?? configAgent;
}

/** #712: shared capped-exponential retry. Never gives up — giving up re-enters the
 *  permanent pane-only degradation this exists to remove. */
async function retryForever<T>(build: () => Promise<T>, opts: CaptainChannelRetryOpts = {}): Promise<T> {
  // unref: a pending backoff timer must not hold the daemon's event loop open on shutdown.
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); (t as { unref?: () => void }).unref?.(); }));
  const log = opts.log ?? ((m: string) => console.error(chalk.dim(m)));
  const initialDelayMs = opts.initialDelayMs ?? 1_000;
  const maxDelayMs = opts.maxDelayMs ?? 60_000;

  let delay = initialDelayMs;
  for (;;) {
    try {
      return await build();
    } catch (e) {
      opts.onAttemptFailed?.();
      log(`captain-channel init failed (retrying in ${delay}ms), pane delivery only for now: ${(e as Error).message}`);
      await sleep(delay);
      delay = Math.min(delay * 2, maxDelayMs);
    }
  }
}

/**
 * #712: a bind failure at daemon boot (e.g. a transient `listen EACCES` on the
 * shared socket directory) used to be logged once and never retried, latching
 * the daemon into pane-only delivery for its entire process lifetime even
 * though the very next attempt — a manual restart — bound fine.
 *
 * Retries with capped exponential backoff FOREVER rather than giving up after
 * N tries: there is no safe bound to stop at, since giving up re-enters the
 * exact permanent degradation this fix exists to remove.
 */
export function buildCaptainChannelWithRetry(opts: CaptainChannelRetryOpts = {}): Promise<ClaudePeerChannel> {
  return retryForever(opts.build ?? buildCaptainChannel, opts);
}

/** #786: the agent-aware variant — claude + opencode channels from the record,
 *  plus an agent resolver. Same #712 retry policy. */
export function buildCaptainChannelsWithRetry(
  opts: CaptainChannelRetryOpts & { stateRoot: string; configAgent?: string; socketFor?: (project: string) => string },
): Promise<{ channels: Record<string, ControlChannel>; agentFor: (project: string) => string | undefined }> {
  return retryForever(
    () => buildCaptainChannels({ stateRoot: opts.stateRoot, configAgent: opts.configAgent, socketFor: opts.socketFor }),
    opts,
  );
}

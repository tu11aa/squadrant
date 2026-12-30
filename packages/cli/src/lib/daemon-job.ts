// The daemon as a launchd job: which build it runs, how it does, and restarting it on another one. Patrol's run, the
// update and the take back share it. A test install names a label of its own by env, so none of it reaches the machine's daemon.
import { execFile, execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { forceKickstartAndVerify, LABEL, logRestartTrigger, readCaptainAddress, sendRequest } from "@squadrant/core";
import type { ComponentHealth } from "@squadrant/patrol";
import { readUpdateState, takeLock, takesBack, updateView, whyWait, type Installed, type Quiet, type UpdateView } from "@squadrant/patrol";
import { DAEMON_SOCK_PATH, isolatedConfigDir, loadConfig, logsRoot, patrolRoot, patrolUpdates, stateRoot } from "@squadrant/shared";
import { asOperator } from "./planner-client.js";
import { backChangesDaemon, isNpmInstall, previousFolder, takeBack, versionIn } from "./swap-install.js";

/** For a run that watches a daemon under another label: a test, never the machine's own. */
export const DAEMON_LABEL_ENV = "SQUADRANT_PATROL_DAEMON_LABEL";

export const jobTarget = (label: string) => `gui/${process.getuid?.() ?? 0}/${label}`;

export interface DaemonJob { registered: boolean; runs?: number; pid?: number; asked?: boolean; nodeBin?: string; script?: string }

/** `launchctl print` of a job: how often it has started, which process and program it runs, and whether its last end was asked for (SIGTERM) or a crash. */
export function readJob(text: string): DaemonJob {
  const n = (re: RegExp) => { const m = re.exec(text); return m ? Number(m[1]) : undefined; };
  const runs = n(/^\s*runs = (\d+)/m), pid = n(/^\s*pid = (\d+)/m);
  const asked = /^\s*last exit code = 0$|^\s*last terminating signal = Terminated/m.test(text);
  const [, nodeBin, script] = /^\s*arguments = \{\n\s*(.+)\n\s*(.+)\n/m.exec(text) ?? [];
  return { registered: true, ...(runs !== undefined ? { runs } : {}), ...(pid !== undefined ? { pid } : {}), ...(asked ? { asked } : {}), ...(nodeBin && script ? { nodeBin, script } : {}) };
}

export function launchdJob(label: string): DaemonJob {
  if (process.platform !== "darwin") return { registered: false };
  try {
    return readJob(execFileSync("launchctl", ["print", jobTarget(label)], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    // harmless: an error is the answer: it is not registered
    return { registered: false };
  }
}

/** The package the job runs its daemon from. */
export const packageOf = (job: DaemonJob | undefined): string | undefined => (job?.script ? dirname(dirname(job.script)) : undefined);

/**
 * The daemon job this process may look at and restart. An isolated (dev) state has its own daemon, outside launchd: it must
 * never reach the machine's, so without a label of its own there is none.
 */
export const daemonJobLabel = (env: NodeJS.ProcessEnv, isolated: boolean): string | undefined => env[DAEMON_LABEL_ENV] ?? (isolated ? undefined : LABEL);
export const ownDaemonJob = (env: NodeJS.ProcessEnv = process.env): string | undefined => daemonJobLabel(env, isolatedConfigDir() !== null);

export interface InstalledBuild extends Installed { pkgRoot: string; nodeBin: string; /** Another one after every install, also of the same version. */ build: string }

/** The build the daemon's job runs. This process can be another one: Patrol's own copy, or a checkout. */
export function installedBuild(job: DaemonJob | undefined): InstalledBuild | undefined {
  const pkgRoot = packageOf(job), version = pkgRoot && versionIn(pkgRoot);
  if (!job?.script || !job.nodeBin || !pkgRoot || !version) return undefined;
  let at = 0;
  try { at = Math.round(statSync(job.script).ctimeMs); } catch { /* harmless: a build without its daemon has no time, and is taken back soon */ }
  return { pkgRoot, nodeBin: job.nodeBin, version, npm: isNpmInstall(pkgRoot), build: `${version} ${at}` };
}

export function restartDaemonJob(label: string, why: string): void {
  logRestartTrigger("kickstart -k", why);
  if (!forceKickstartAndVerify(jobTarget(label)).restarted) throw new Error("launchd did not start another daemon");
}

/** Waits up to 15 s for an answer. */
export async function daemonAnswersSoon(ask: () => Promise<unknown> = () => sendRequest(DAEMON_SOCK_PATH, { kind: "patrol-ping" }, 3000)): Promise<boolean> {
  for (const until = Date.now() + 15_000; Date.now() < until; await new Promise((r) => setTimeout(r, 250))) {
    try { await ask(); return true; } catch { /* harmless: not up yet; asked again until the time is over */ }
  }
  return false;
}

/**
 * Crews that a restart of the daemon could interrupt. A claude crew that only waits for a review is not one: a restart was
 * tried under it, and it still got its next message. A codex one loses that message once it has waited 10 minutes (the
 * daemon no longer attaches its thread), and no other agent was tried. So those count however long they have been quiet;
 * one whose pane is gone is reaped by the daemon, and then no longer listed.
 */
export function liveCrewsFrom(health: ComponentHealth[] | null): string[] {
  const atRisk = (c: ComponentHealth): boolean => {
    // "undelivered (review)": the daemon never saw its first turn, as with every codex crew.
    const waits = c.detail === "review" || c.detail === "undelivered (review)";
    // A row without an agent comes from an older daemon.
    if (waits && c.provider && c.provider !== "claude") return true;
    return (c.state === "alive" || c.state === "stale") && !(c.detail === "review" && c.provider === "claude");
  };
  return (health ?? []).filter((c) => c.kind === "crew" && atRisk(c)).map((c) => `${c.project}/${c.ref}`);
}

/** What a restart of the daemon would cut off now; null when it does not answer. */
export async function daemonQuiet(): Promise<Quiet | null> {
  const health = await sendRequest(DAEMON_SOCK_PATH, { kind: "health" }).catch(() => /* harmless: null says that it does not answer, and that is shown */ null) as ComponentHealth[] | null;
  if (!health) return null;
  const { steps } = await sendRequest(DAEMON_SOCK_PATH, { kind: "patrol-quiet" }).catch(() => /* harmless: an older daemon does not know the question */ ({ steps: [] })) as { steps: string[] };
  return { crews: liveCrewsFrom(health), steps };
}

/** A notice that needs no daemon and no cmux. A dev run writes it down instead of showing it on the operator's screen. */
export function notice(text: string): Promise<void> {
  if (isolatedConfigDir()) {
    mkdirSync(patrolRoot(stateRoot()), { recursive: true });
    appendFileSync(join(patrolRoot(stateRoot()), "notices.log"), `${new Date().toISOString()} ${text}\n`);
    return Promise.resolve();
  }
  if (process.platform !== "darwin") { process.stderr.write(`patrol: ${text}\n`); return Promise.resolve(); }
  const script = `display notification ${JSON.stringify(text)} with title "squadrant Patrol"`;
  return new Promise((resolve) => execFile("osascript", ["-e", script], { timeout: 10_000 }, () => resolve()));
}

export const updatesOn = (): boolean => { try { return patrolUpdates(loadConfig()); } catch { /* harmless: a config that cannot be read is a fault of its own, and nothing is installed on a guess */ return false; } };

export interface SwapDeps {
  pkgRoot: string;
  stateRoot: string;
  /** What a restart of the daemon would cut off now; null when it does not answer. */
  quiet: () => Promise<Quiet | null>;
  restart: (why: string) => void;
  notify: (text: string) => void | Promise<void>;
  /** The setting "update by itself". */
  on: () => boolean;
}

/** What `update --develop` needs of this machine for an install by npm. */
export function swapHost(pkgRoot: string): SwapDeps {
  const label = ownDaemonJob(), job = label ? launchdJob(label) : undefined;
  const mine = job?.script && samePath(packageOf(job)!, pkgRoot);
  return {
    pkgRoot, stateRoot: stateRoot(), quiet: daemonQuiet, notify: notice, on: updatesOn,
    // Not registered, or another install is: the one place that registers it.
    restart: (why) => { if (label && mine) restartDaemonJob(label, why); else execFileSync(process.execPath, [join(pkgRoot, "dist", "index.js"), "heal", "daemon"], { stdio: "inherit" }); },
  };
}
const samePath = (a: string, b: string): boolean => { try { return realpathSync(a) === realpathSync(b); } catch { /* harmless: one of them is not there, so they are not the same */ return false; } };

/** The build this Mac runs, as the operator sees it. */
export function updateOf(on: boolean): UpdateView | undefined {
  const label = ownDaemonJob(), installed = label ? installedBuild(launchdJob(label)) : undefined;
  if (!installed) return undefined;
  const root = stateRoot(), before = versionIn(previousFolder(installed.pkgRoot));
  return updateView({
    installed, on, state: readUpdateState(root), ...(before ? { before } : {}),
    // A captain that was started since then has the new code.
    stale: (project, at) => { const c = readCaptainAddress(root, project); return !!c && Date.parse(c.launchedAt) < at; },
  });
}

const updateLock = () => join(stateRoot(), "_develop", "update.lock");
/** One update or take back at a time; nothing while another one is at work. */
export const lockUpdate = (): (() => void) | undefined => takeLock(updateLock(), 60 * 60_000);

export interface BackReply { ok: boolean; message: string; open?: string[] }
/** May the operator go back now? `pkgRoot` when they may. */
async function mayGoBack(confirm: boolean): Promise<BackReply & { pkgRoot?: string; label?: string }> {
  const label = ownDaemonJob(), pkgRoot = label && packageOf(launchdJob(label));
  if (!label || !pkgRoot || !takesBack(readUpdateState(stateRoot()), versionIn(pkgRoot), versionIn(previousFolder(pkgRoot)))) {
    return { ok: false, message: "There is no build to go back to: only the one before the last update of a develop build is kept. A release: squadrant update --to <version>." };
  }
  if (!confirm && backChangesDaemon(pkgRoot)) {
    const quiet = await daemonQuiet(), why = quiet && whyWait(quiet, Date.now());
    if (why) return { ok: false, open: [...quiet.crews, ...quiet.steps], message: `The daemon is restarted for it, and ${why}. Confirm to do it anyway.` };
  }
  return { ok: true, message: "", pkgRoot, label };
}

const AT_WORK: BackReply = { ok: false, message: "An update is at work right now. Try it again in a minute." };

export async function goBack(confirm: boolean): Promise<BackReply> {
  const { pkgRoot, label, ...may } = await mayGoBack(confirm);
  if (!pkgRoot || !label) return may;
  const free = lockUpdate();
  if (!free) return AT_WORK;
  try {
    const t = await takeBack("the operator went back", {}, { pkgRoot, now: Date.now, restart: (why) => restartDaemonJob(label, why), answers: daemonAnswersSoon });
    if (!t) return { ok: false, message: "There is no build to go back to." };
    return { ok: t.answers, message: t.answers ? `${t.back} runs again. Nothing is updated by itself until you say so.` : `${t.back} is installed again, and the daemon does not answer yet. Look at: squadrant doctor` };
  } finally { free(); }
}

const mayGoBackNow = async (confirm: boolean): Promise<BackReply> => { const { pkgRoot: _p, label: _l, ...reply } = await mayGoBack(confirm); return reply; };
/** From the dashboard, which ends with the daemon: the same in a process of its own. */
export async function startGoBack(cliBin: string, confirm: boolean, may = mayGoBackNow, start: typeof spawn = spawn): Promise<BackReply> {
  const reply = await may(confirm);
  if (!reply.ok) return reply;
  // Only asked here: the process below takes the lock itself, and this one ends with the daemon.
  const free = lockUpdate();
  if (!free) return AT_WORK;
  free();
  mkdirSync(logsRoot(), { recursive: true });
  const log = openSync(join(logsRoot(), "go-back.log"), "w");
  start(process.execPath, [cliBin, "patrol", "back", "--yes"], { detached: true, stdio: ["ignore", log, log], env: { ...asOperator(), SQUADRANT_DAEMON_SKIP: "1" } }).unref();
  return { ok: true, message: "Going back. The page is there again when the daemon answers." };
}

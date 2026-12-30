// The daemon as a launchd job: which build it runs, how it does, and restarting it on another one. Patrol's run, the
// update and the take back share it. A test install names a label of its own by env, so none of it reaches the machine's daemon.
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { forceKickstartAndVerify, LABEL, logRestartTrigger, sendRequest, type ComponentHealth } from "@squadrant/core";
import type { Installed, Quiet } from "@squadrant/patrol";
import { DAEMON_SOCK_PATH, isolatedConfigDir, loadConfig, patrolRoot, patrolUpdates, stateRoot } from "@squadrant/shared";
import { isNpmInstall, versionIn } from "./swap-install.js";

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

/** Crews that a restart of the daemon could interrupt. One that only waits for a review has nothing running: its record is on disk, and its messages wait in the mailbox. */
export function liveCrewsFrom(health: ComponentHealth[] | null): string[] {
  return (health ?? []).filter((c) => c.kind === "crew" && (c.state === "alive" || c.state === "stale") && c.detail !== "review").map((c) => `${c.project}/${c.ref}`);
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

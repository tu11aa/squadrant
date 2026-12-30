// What Patrol's run gets handed in: the daemon over its socket, launchd, the crew records and the captain's mailbox.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { availableParallelism, homedir, loadavg } from "node:os";
import { lookup } from "node:dns/promises";
import { dirname, join } from "node:path";
import {
  appendCaptainMessage, createStore, daemonLockPath, isSocketUnreachableError, sendRequest,
} from "@squadrant/core";
import { busyUnder, ownPatrolPath, probeDaemon, runPatrol, type Hanging, type PatrolFacts, type RunDeps, type RunResult } from "@squadrant/patrol";
import { daemonLogPath, DAEMON_SOCK_PATH, isolatedConfigDir, loadConfig, logsRoot, patrolEveryMinutes, patrolOn, stateRoot, TERMINAL_STATES, type TaskRecord } from "@squadrant/shared";
import { daemonAnswersSoon, daemonQuiet, installedBuild, jobTarget, launchdJob, notice, ownDaemonJob, packageOf, restartDaemonJob, updatesOn, type InstalledBuild } from "./daemon-job.js";
import { newestDevelop } from "./develop-build.js";
import { adoptPatrol } from "./own-patrol.js";
import { claudeWroteAt, lookForHanging, psText } from "./patrol-look.js";
import { takeBack } from "./swap-install.js";

const call = (msg: unknown, timeoutMs = 30_000) => sendRequest(DAEMON_SOCK_PATH, msg, timeoutMs);

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** By the program a process runs, never by words inside a shell line or an agent's prompt. */
function isUpdate(words: string[]): boolean {
  let [program = "", ...rest] = words;
  if (base(program) === "node") {
    while (rest[0]?.startsWith("-")) rest.shift();
    [program = "", ...rest] = rest;
  }
  // `update --develop` builds and installs below this one process, so all its phases are this.
  if (base(program) === "squadrant" || program.endsWith("/squadrant/dist/index.js")) return rest[0] === "update" || rest[0] === "heal";
  if (!/^(?:npm|pnpm|yarn)(?:-cli)?(?:\.c?js)?$/.test(base(program))) return false;
  return rest.some((a) => a === "-g" || a === "--global" || a === "global")
    && rest.some((a) => /^(?:i|install|add|update|upgrade|up)$/.test(a))
    && rest.some((a) => /^squadrant(?:@.*)?$/.test(a) || /(?:^|[/:])squadrant-\d[^/]*\.tgz$/.test(a));
}

/** An update or a restart of squadrant is running (one command line per line of `ps`): the daemon is meant to be away. */
export const updating = (ps: string): boolean => ps.split("\n").some((l) => isUpdate(l.trim().split(/\s+/)));

function underWay(): boolean {
  try {
    const pid = Number(readFileSync(daemonLockPath(), "utf-8"));
    if (pid > 0) { process.kill(pid, 0); return true; }
  } catch { /* harmless: nobody holds the lock */ }
  try { return updating(execFileSync("ps", ["-A", "-o", "command="], { encoding: "utf-8" })); } catch { /* harmless: without a list of processes no update is seen */ return false; }
}

/** For the live check of an overloaded machine; the machine's own Patrol never takes it. */
export const playedLoad = (env: NodeJS.ProcessEnv, isolated: boolean): number | undefined =>
  isolated && env.SQUADRANT_PATROL_LOAD ? Number(env.SQUADRANT_PATROL_LOAD) : undefined;

export const machineLoad = (env: NodeJS.ProcessEnv = process.env): { load: number; cores: number } =>
  ({ load: playedLoad(env, isolatedConfigDir() !== null) ?? loadavg()[0]!, cores: availableParallelism() });

/** One name looked up, 3 seconds at most: with no answer the agents reach nothing either. */
export const hasNetwork = (ask: () => Promise<unknown> = () => lookup("github.com")): Promise<boolean> =>
  Promise.race([ask().then(() => true, () => /* harmless: no answer means that there is no network */ false), new Promise<boolean>((ok) => { setTimeout(() => ok(false), 3000).unref(); })]);

/** The update in a process of its own: it outlives this run, and says what it did in a log. */
function startUpdate(i: InstalledBuild, env: NodeJS.ProcessEnv): void {
  mkdirSync(logsRoot(), { recursive: true });
  const log = openSync(join(logsRoot(), "update.log"), "w");
  spawn(i.nodeBin, [join(i.pkgRoot, "dist", "index.js"), "update", "--develop", "--auto"], { cwd: homedir(), detached: true, stdio: ["ignore", log, log], env: { ...env, SQUADRANT_DAEMON_SKIP: "1" } }).unref();
}

export function patrolDeps(o: { version?: string; env?: NodeJS.ProcessEnv } = {}): RunDeps {
  const env = o.env ?? process.env;
  const label = ownDaemonJob(env);
  let seen: { build: InstalledBuild | undefined } | undefined;
  /** The build that is installed, looked up once: a run ends when an update or a take back is through. */
  const installed = () => (seen ??= { build: label ? installedBuild(launchdJob(label)) : undefined }).build;
  const root = stateRoot();
  let ps = "";
  let pids = new Map<string, number>();
  return {
    stateRoot: root,
    daemonLog: daemonLogPath(),
    // What the evidence of a fault names is the build that is installed, not the copy that runs here.
    get version() { return installed()?.version ?? o.version; },
    now: () => Date.now(),
    log: (line) => process.stderr.write(`${new Date().toISOString()} ${line}\n`),
    on: () => { try { return patrolOn(loadConfig()); } catch { /* harmless: a config that cannot be read leaves Patrol on, and is a fault of its own */ return true; } },
    everyMs: () => { try { return patrolEveryMinutes(loadConfig()) * 60_000; } catch { /* harmless: a config that cannot be read is a fault of its own */ return 30 * 60_000; } },
    daemon: {
      job: () => (label ? launchdJob(label) : { registered: false }),
      answers: () => probeDaemon(async () => {
        try { await call({ kind: "patrol-ping" }, 10_000); return "answered"; }
        // Any answer at all, also "unknown request" from an older daemon, is a sign of life.
        catch (e) { /* harmless: no answer is what is asked for here */ return isSocketUnreachableError(e) ? "silent" : /timed? ?out/i.test((e as Error).message) ? "timeout" : "answered"; }
      }),
      load: () => machineLoad(env),
      busy: underWay,
      restart: () => { if (label) execFileSync("launchctl", ["kickstart", "-k", jobTarget(label)], { stdio: "ignore" }); },
      async takeBack(why) {
        // Also of a build that is too broken to say which one it is.
        const pkgRoot = label && packageOf(launchdJob(label));
        return label && pkgRoot ? takeBack(why, { always: true, recent: true }, { pkgRoot, stateRoot: root, now: Date.now, restart: (w) => restartDaemonJob(label, w), answers: daemonAnswersSoon }) : undefined;
      },
    },
    follow: {
      installed, on: updatesOn,
      newest: () => newestDevelop(),
      quiet: async () => (await daemonQuiet()) ?? { crews: [], steps: ["the daemon, which does not answer"] },
      start: () => { const i = installed(); if (i) startUpdate(i, env); },
    },
    own: {
      build: () => installed()?.build,
      adopt: async () => { const i = installed(); return i ? adoptPatrol({ from: join(i.pkgRoot, "dist", "patrol.js"), nodeBin: i.nodeBin, stateRoot: root }) : undefined; },
    },
    notify: notice,
    online: async () => !(isolatedConfigDir() && env.SQUADRANT_PATROL_OFFLINE) && await hasNetwork(),
    async look(since): Promise<Hanging[]> {
      const { projects, facts: known } = await call({ kind: "patrol-facts" }) as { projects: string[]; facts: PatrolFacts };
      if (!projects.length) return [];
      const facts = { ...known, awakeSince: Math.max(known.awakeSince ?? 0, since) };
      const found = await lookForHanging(projects, facts);
      return await call({ kind: "patrol-findings", findings: found.findings, facts: found.facts }) as Hanging[];
    },
    async crews(): Promise<TaskRecord[]> {
      // The process of each session, for "does anything under it still work". The daemon knows; without it, none.
      ps = await psText();
      const activity = await call({ kind: "activity" }).catch(() => /* harmless: a daemon that is down is seen by the look before this one */ []) as { paneKey: string; pid?: number }[];
      pids = new Map(activity.flatMap((a) => (a.pid ? [[a.paneKey.replace(/^crew:/, ""), a.pid] as const] : [])));
      const projects = loadConfig().projects;
      return createStore(root).listAll().filter((r) => projects[r.project] && !projects[r.project].commander && !TERMINAL_STATES.has(r.state));
    },
    crewFacts(r) {
      const pid = r.pid ?? pids.get(r.id);
      const at = r.provider === "claude" ? claudeWroteAt({ sessionId: r.sessionId, cwd: r.cwd, createdAt: r.createdAt }) : undefined;
      return { ...(pid && busyUnder(ps, pid) ? { working: true } : {}), ...(at ? { transcriptAt: at } : {}) };
    },
    async tellCaptain(project, text) {
      await appendCaptainMessage({ stateRoot: root, project, text, source: "daemon", from: "patrol" });
    },
  };
}

/** Look now, in this process: the CLI's and the MCP tool's "run". */
export const patrolRunNow = (): Promise<RunResult> => runPatrol(patrolDeps(), { now: true });

/** Start a run of its own, which looks at everything at once. A second one while it runs ends at its lock. */
export function startPatrolRun(cliBin: string): void {
  const own = ownPatrolPath(stateRoot());
  const script = existsSync(own) ? own : join(dirname(cliBin), "patrol.js");
  if (!existsSync(script)) throw new Error(`Patrol's script is missing: ${script}`);
  spawn(process.execPath, [script, "--now"], { detached: true, stdio: "ignore" }).unref();
}

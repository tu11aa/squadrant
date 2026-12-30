// squadrant update (#1150): detect the install manager, install squadrant@latest (or --to),
// verify the installed binary, heal the daemon onto the new code, list captains to relaunch.
// `--develop` (#1373) installs a build of the newest develop instead, and puts the build that ran before
// back when the new one does not work. An npm install is swapped as a whole folder, and its daemon is restarted only when
// the new build changes it; on a develop build Patrol starts that by itself (`--auto`). A release is never installed
// automatically. Pure planning is split from I/O so refusals are unit-tested.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, Option } from "commander";
import chalk from "chalk";
import {
  detectInstallManager,
  installArgvFor,
  fetchLatestRelease,
  isNewerVersion,
  isBelowMinSafe,
  reportFault,
  stateRoot,
  type InstallManager,
  type ReleaseInfo,
} from "@squadrant/shared";
import { isOnline } from "@squadrant/core";
import type { ComponentHealth } from "@squadrant/patrol";
import { queryHealth } from "../lib/query-health.js";
import { changeUpdateState, follows, readUpdateState, whyWait } from "@squadrant/patrol";
import { createDevelopBuilder, developRepo, shortCommit, type BuildExec, type DevelopBuilder } from "../lib/develop-build.js";
import { changesDaemon, isNpmInstall, stageFolder, stagedPackage, swapIn, takeBack } from "../lib/swap-install.js";
import { liveCrewsFrom, lockUpdate, swapHost, type SwapDeps } from "../lib/daemon-job.js";

/** A global registry install lives under node_modules/squadrant/; a dev, linked or git checkout does not. */
export function isGlobalInstall(modulePath: string): boolean {
  return /[\\/]node_modules[\\/]squadrant[\\/]/.test(modulePath);
}

export interface UpdatePlanInput {
  modulePath: string;
  manager: InstallManager;
  /** `--to` value, or undefined for @latest. */
  to?: string;
  liveCrews: string[];
  force: boolean;
}

export type UpdatePlan =
  | { ok: false; reason: string }
  | { ok: true; install: string[]; verify: string[]; heal: string[] };

export function planUpdate(i: UpdatePlanInput): UpdatePlan {
  if (!isGlobalInstall(i.modulePath)) {
    return { ok: false, reason: "this squadrant is a dev/linked/git checkout, not a registry install — update it with git pull + pnpm build." };
  }
  if (i.liveCrews.length > 0 && !i.force) {
    return { ok: false, reason: `${i.liveCrews.length} live crew(s) (${i.liveCrews.join(", ")}) — the daemon restart would interrupt them. Wait, or pass --force.` };
  }
  return {
    ok: true,
    install: installArgvFor(i.manager, i.to ?? "latest"),
    verify: ["squadrant", "--version"],
    heal: ["squadrant", "heal", "daemon"],
  };
}

export function liveCaptainsFrom(health: ComponentHealth[] | null): string[] {
  return (health ?? []).filter((c) => c.kind === "captain" && (c.state === "alive" || c.state === "stale")).map((c) => c.project);
}

export function formatCheck(current: string, rel: ReleaseInfo | null): string[] {
  if (!rel) return ["could not reach the npm registry"];
  const lines = [
    `current:  ${current}`,
    `latest:   ${rel.version}${isNewerVersion(rel.version, current) ? "" : " (up to date)"}`,
    `level:    ${rel.level}`,
  ];
  if (rel.reason) lines.push(`reason:   ${rel.reason}`);
  if (rel.minSafe) lines.push(`minSafe:  ${rel.minSafe}${isBelowMinSafe(current, rel.minSafe) ? "  ← you are BELOW this" : ""}`);
  return lines;
}

/** Version of the running install (dist/index.js sits next to ../package.json). */
export function installedVersion(modulePath: string = fileURLToPath(import.meta.url)): string {
  return JSON.parse(readFileSync(join(dirname(modulePath), "..", "package.json"), "utf-8")).version as string;
}

export interface UpdateDeps {
  modulePath: string;
  current: string;
  manager: InstallManager;
  fetchRelease: () => Promise<ReleaseInfo | null>;
  health: () => Promise<ComponentHealth[] | null>;
  /** Runs argv, returns stdout. Throws on non-zero exit. */
  exec: (argv: string[]) => string;
  develop: DevelopBuilder;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  out: (line: string) => void;
  err: (line: string) => void;
  /** An update that failed after it began. A refusal is none. `local`: it has nothing to do with a network. */
  failed?: (what: string, error?: unknown, local?: "local") => void;
  /** An install by npm, which `--develop` swaps as a folder. */
  swap?: SwapDeps;
}

export interface UpdateOpts { check?: boolean; dryRun?: boolean; force?: boolean; to?: string; develop?: boolean; /** Started by Patrol. */ auto?: boolean }

const NOT_INSTALLED = "the new version could not be installed";

type ReadyPlan = Extract<UpdatePlan, { ok: true }>;

/** Installs, checks the installed version, restarts the daemon. False (and the reason on `err`) at the first step that fails. */
function applyPlan(plan: ReadyPlan, expected: string, d: UpdateDeps): boolean {
  d.out(`installing squadrant ${expected}: ${plan.install.join(" ")}`);
  try { d.exec(plan.install); } catch (e) { d.err(`update: install failed: ${(e as Error).message}`); d.failed?.(NOT_INSTALLED, e); return false; }

  let installed = "";
  try { installed = d.exec(plan.verify).trim(); } catch (e) { d.err(`update: could not run the installed squadrant: ${(e as Error).message}`); d.failed?.("the installed version does not run", e); return false; }
  if (installed.split("\n")[0].trim() !== expected) {
    d.err(`update: installed binary reports "${installed}", expected ${expected} — daemon NOT restarted. Check which squadrant is first on PATH.`);
    d.failed?.("another squadrant is first on PATH after an update");
    return false;
  }
  d.out(`✔ installed ${installed}`);

  try { d.exec(plan.heal); } catch (e) { d.err(`update: heal daemon failed: ${(e as Error).message}`); d.failed?.("the daemon could not be put on the new version", e); return false; }
  d.out(`✔ daemon restarted on ${expected}`);
  return true;
}

function listCaptains(health: ComponentHealth[] | null, d: UpdateDeps, captains = liveCaptainsFrom(health)): void {
  if (captains.length === 0) return;
  d.out("captains still on the old code — relaunch each with /squadrant:restart (or squadrant captain restart <project>):");
  for (const p of captains) d.out(`  ${p}`);
}

/** True once the daemon answers a request, false after 15 s without an answer. */
async function daemonAnswers(d: UpdateDeps): Promise<boolean> {
  for (const until = d.now() + 15_000; d.now() < until; await d.sleep(250)) {
    if ((await d.health()) !== null) return true;
  }
  return false;
}

/**
 * The newest develop in an npm install. It is built and installed beside the live one; only then is it known whether the
 * daemon has to be restarted, and only then do live crews matter. Returns exit code.
 */
async function developBySwap(opts: UpdateOpts, d: UpdateDeps, w: SwapDeps, commit: string): Promise<number> {
  const short = shortCommit(commit), root = w.stateRoot;
  const state = (change: Parameters<typeof changeUpdateState>[1], says?: string) => changeUpdateState(root, change, says, d.now());
  if (opts.auto) {
    const s = readUpdateState(root), is = follows({ version: d.current, npm: true }, w.on(), s);
    if (is !== "yes" || s.bad === short) { d.out(`nothing to do: ${is === "yes" ? `develop ${short} was taken back` : is}`); return 0; }
  }
  if (opts.dryRun) {
    d.out(`dry run — would build develop ${short} (you have ${d.current}) and install it beside this one, then:`);
    d.out(`  swap it with ${w.pkgRoot}, and keep this one as the build before`);
    d.out("  restart the daemon if the new build changes it, once no crew is live and no step of a card runs (--force: at once)");
    return 0;
  }

  d.out(`building develop ${short} (you have ${d.current})`);
  let version: string, daemon: boolean;
  try {
    version = d.develop.build(commit);
    d.develop.stage(version);
    daemon = changesDaemon(w.pkgRoot, stagedPackage(w.pkgRoot));
  } catch (e) { d.err(`update: could not build develop ${short}: ${(e as Error).message} — nothing was installed`); d.failed?.("the newest develop could not be built", e); return 1; }

  if (daemon && !opts.force) {
    const quiet = await w.quiet();
    // By hand it is also the way to put a daemon right that does not answer.
    const why = quiet ? whyWait(quiet, d.now(), opts.auto ? readUpdateState(root).restartedAt : undefined) : opts.auto ? "the daemon does not answer" : undefined;
    if (why && opts.auto) {
      const first = !readUpdateState(root).waits;
      state((s) => { s.waits = { ...(s.waits ?? { since: d.now() }), commit, why }; s.newest = commit; delete s.tried; }, first ? `develop ${short} waits, as it changes the daemon: ${why}` : undefined);
      d.out(`develop ${short} waits: ${why}`);
      return 0;
    }
    if (why) { d.err(`update refused: develop ${short} changes the daemon, and ${why}. A restart would interrupt that. Wait, or pass --force.`); return 1; }
  }

  // Written before the swap, so that a build that breaks everything can be taken back whatever happens to this process.
  const health = await d.health(), was = readUpdateState(root);
  const captains = opts.auto && health === null ? was.last?.captains ?? [] : liveCaptainsFrom(health);
  state((s) => {
    s.last = { at: d.now(), from: d.current, to: version, daemon, captains };
    s.newest = commit;
    if (daemon) s.restartedAt = d.now();
    for (const k of ["waits", "tried", "stopped", "bad"] as const) delete s[k];
  });
  try { swapIn(w.pkgRoot); } catch (e) {
    changeUpdateState(root, (s) => { for (const k of ["last", "restartedAt", "waits", "stopped", "bad"] as const) Object.assign(s, { [k]: was[k] }); s.tried = was.tried; });
    d.err(`update: could not install develop ${short}: ${(e as Error).message} — ${d.current} is still installed`);
    d.failed?.(NOT_INSTALLED, e);
    return 1;
  }

  const bin = join(w.pkgRoot, "dist", "index.js");
  let wrong = "", kind = "it does not run";
  try {
    const says = d.exec([process.execPath, bin, "--version"]).trim().split("\n")[0].trim();
    if (says !== version) wrong = `it says that it is ${says || "nothing"}`;
  } catch (e) { wrong = `it does not run: ${(e as Error).message.split("\n")[0]}`; }
  if (!wrong) {
    d.out(`✔ installed ${version}`);
    if (daemon) {
      try { w.restart(`update to ${version}`); } catch (e) { kind = "the daemon could not be restarted"; wrong = `${kind}: ${(e as Error).message}`; }
      if (!wrong && !(await daemonAnswers(d))) { kind = "the daemon did not answer"; wrong = `${kind} within 15 s of the restart`; }
    }
  }
  if (!wrong) {
    state(() => {}, `develop ${short} was installed${daemon ? ", and the daemon restarted" : " without a restart"} (before: ${d.current}).`);
    d.out(daemon ? `✔ daemon restarted on ${version}` : "✔ the daemon is the same in both, so it was not restarted");
    d.out(`back to the build before: squadrant patrol back. To the release: squadrant update --to ${d.current.split("-")[0]}`);
    listCaptains(health, d, captains);
    return 0;
  }

  d.err(`update: ${version} does not work here (${wrong}) — putting ${d.current} back`);
  let back = false;
  try {
    const taken = await takeBack(wrong, { always: daemon }, { pkgRoot: w.pkgRoot, stateRoot: root, now: d.now, restart: w.restart, answers: () => daemonAnswers(d) });
    // A daemon that was not restarted, and may have been down before, says nothing about the folder.
    back = !!taken && (!daemon || taken.answers);
  } catch (e) { d.err(`update: ${(e as Error).message}`); }
  // By now the good build is the installed one, so the fault itself has to name both.
  d.failed?.(`an update was taken back: ${kind}`, new Error(`${wrong}. ${version} was installed, ${d.current} ${back ? "is back" : "could not be put back"}`), "local");
  if (back) d.out(`✔ back on ${d.current}`);
  else { d.err(`update: could not put ${d.current} back. Run: npm i -g squadrant@${d.current.split("-")[0]} && squadrant heal daemon`); d.failed?.("the version before could not be put back", undefined, "local"); }
  if (opts.auto) await w.notify(`squadrant ${version} does not work here: ${wrong}. ${back ? `${d.current} runs again` : "The build before could not be put back"}. See: squadrant patrol status`);
  return 1;
}

/** Returns exit code. */
async function runUpdateDevelop(opts: UpdateOpts, d: UpdateDeps): Promise<number> {
  if (opts.to || opts.check) {
    d.err(`update refused: --develop does not go with ${opts.to ? "--to" : "--check"}.`);
    return 1;
  }

  let commit: string;
  try { commit = d.develop.newest(); } catch (e) { d.err(`update: could not look up develop: ${(e as Error).message} — nothing was installed`); d.failed?.("the newest develop could not be looked up", e); return 1; }
  const short = shortCommit(commit);
  if (d.current.endsWith(`-dev.g${short}`)) { d.out(`already on develop ${short} (${d.current})`); return 0; }
  if (d.swap) return developBySwap(opts, d, d.swap, commit);

  let health = await d.health();
  const planFor = (tarball: string) =>
    planUpdate({ modulePath: d.modulePath, manager: d.manager, to: `file:${tarball}`, liveCrews: liveCrewsFrom(health), force: !!opts.force });
  const first = planFor(d.develop.tarball(`<version>-dev.g${short}`));
  if (!first.ok) { d.err(`update refused: ${first.reason}`); return 1; }

  if (opts.dryRun) {
    d.out(`dry run — would build develop ${short} (you have ${d.current}), then run:`);
    for (const c of [first.install, first.verify, first.heal]) d.out(`  ${c.join(" ")}`);
    return 0;
  }

  d.out(`building develop ${short} (you have ${d.current})`);
  let version: string, previous: string;
  try {
    version = d.develop.build(commit);
    previous = d.develop.packInstalled(d.current);
  } catch (e) { d.err(`update: could not build develop ${short}: ${(e as Error).message} — nothing was installed`); d.failed?.("the newest develop could not be built", e); return 1; }

  // Asked again: a crew can start while the build runs.
  health = await d.health();
  const plan = planFor(d.develop.tarball(version));
  if (!plan.ok) { d.err(`update refused: ${plan.reason}`); return 1; }

  if (applyPlan(plan, version, d)) {
    if (await daemonAnswers(d)) {
      d.out(`back to the release: squadrant update --to ${d.current.split("-")[0]}`);
      listCaptains(health, d);
      return 0;
    }
    d.err("update: the daemon did not answer within 15 s of the restart");
    d.failed?.("the daemon did not answer on the new version");
  }

  d.err(`update: ${version} does not work here — putting ${d.current} back`);
  const back: ReadyPlan = { ...plan, install: installArgvFor(d.manager, `file:${previous}`) };
  if (applyPlan(back, d.current, d) && (await daemonAnswers(d))) {
    d.out(`✔ back on ${d.current}`);
  } else {
    d.err(`update: could not put ${d.current} back. Run: ${back.install.join(" ")} && ${back.heal.join(" ")}`);
    d.failed?.("the version before could not be put back");
  }
  return 1;
}

/** Returns exit code. */
export async function runUpdate(opts: UpdateOpts, d: UpdateDeps): Promise<number> {
  if (opts.auto && (!opts.develop || !d.swap)) { d.err("update refused: --auto is Patrol's own, for a develop build installed by npm."); return 1; }
  if (opts.develop) return runUpdateDevelop(opts, d);

  if (opts.check) {
    const rel = await d.fetchRelease();
    for (const l of formatCheck(d.current, rel)) d.out(l);
    return rel ? 0 : 1;
  }

  // Resolve "nothing to install" first, so it never reads as a refusal.
  let expected = opts.to?.replace(/^v/, "");
  if (!expected) {
    const rel = await d.fetchRelease();
    if (!rel) { d.err("update: could not resolve the latest version from the npm registry"); return 1; }
    if (!isNewerVersion(rel.version, d.current)) { d.out(`already up to date (${d.current})`); return 0; }
    expected = rel.version;
  }

  const health = await d.health();
  const plan = planUpdate({ modulePath: d.modulePath, manager: d.manager, to: opts.to, liveCrews: liveCrewsFrom(health), force: !!opts.force });
  if (!plan.ok) {
    d.err(`update refused: ${plan.reason}`);
    return 1;
  }

  if (opts.dryRun) {
    d.out("dry run — would run:");
    for (const c of [plan.install, plan.verify, plan.heal]) d.out(`  ${c.join(" ")}`);
    return 0;
  }

  if (!applyPlan(plan, expected, d)) return 1;
  listCaptains(health, d);
  return 0;
}

/** The update, and what failed of it to Patrol. npm and git print why to the terminal, so the error itself does not say that there is no network. */
export async function updateAndTell(opts: UpdateOpts, d: UpdateDeps, online: () => Promise<boolean> = isOnline): Promise<number> {
  const failures: { what: string; error?: unknown; local?: "local" }[] = [];
  const code = await runUpdate(opts, { ...d, failed: (what, error, local) => failures.push({ what, error, ...(local ? { local } : {}) }) });
  // A version that somebody typed may not exist: npm says so in the terminal, and it is no fault.
  if (opts.to && failures[0]?.what === NOT_INSTALLED) return code;
  const there = failures.some((f) => !f.local) && (await online());
  for (const { local, ...f } of failures) if (local || there) reportFault({ area: "update", ...f, first: true, ...(local ? {} : { outside: true }) });
  return code;
}

export const updateCommand = new Command("update")
  .description("Install the latest squadrant, restart the daemon on it, list captains to relaunch (a release is never installed automatically)")
  .option("--check", "report current/latest/level/reason/minSafe only")
  .option("--dry-run", "print the commands without running them")
  .option("--to <version>", "install this version instead of latest")
  .option("--develop", "build and install the newest develop instead of a release (needs git and pnpm)")
  .option("--force", "update even while crews are live")
  .addOption(new Option("--auto", "Patrol keeps a develop build up to date").hideHelp())
  .action(async (opts: UpdateOpts) => {
    const modulePath = fileURLToPath(import.meta.url);
    const exec: BuildExec = (argv, o) => {
      try {
        return execFileSync(argv[0], argv.slice(1), {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "inherit"],
          maxBuffer: 64 * 1024 * 1024,
          cwd: o?.cwd,
          env: { ...process.env, ...o?.env },
        });
      } catch (e) {
        // A compiler prints its errors on stdout, which is captured here.
        const tail = String((e as { stdout?: string }).stdout ?? "").trim().split("\n").slice(-20).join("\n");
        throw new Error(`${(e as Error).message}${tail ? `\n${tail}\n` : ""}`);
      }
    };
    const pkgRoot = join(dirname(modulePath), "..");
    const free = opts.develop && !opts.dryRun ? lockUpdate() : () => {};
    if (!free) { console.error(chalk.red("update refused: an update is running already.")); process.exitCode = 1; return; }
    const code = await updateAndTell(opts, {
      ...(isNpmInstall(pkgRoot) ? { swap: swapHost(pkgRoot) } : {}),
      modulePath,
      current: installedVersion(modulePath),
      manager: detectInstallManager(modulePath),
      fetchRelease: async () => {
        // The registry transport is unref'd (so the passive notifier never delays exit);
        // here the result is the whole point, so hold the loop open until it settles.
        const keepAlive = setTimeout(() => {}, 6000);
        try { return await fetchLatestRelease(undefined, 5000); } finally { clearTimeout(keepAlive); }
      },
      health: () => queryHealth(),
      exec,
      develop: createDevelopBuilder({ root: join(stateRoot(), "_develop"), pkgRoot, exec, repo: developRepo() }),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: Date.now,
      out: (l) => console.log(l),
      err: (l) => console.error(chalk.red(l)),
    }).finally(() => {
      if (opts.develop && !opts.dryRun && isNpmInstall(pkgRoot)) rmSync(stageFolder(pkgRoot), { recursive: true, force: true });
      free();
    });
    process.exitCode = code;
  });

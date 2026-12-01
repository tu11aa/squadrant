// `squadrant autopilot`: the operator approved a plan and is going away. The run record makes the DAEMON track
// the run (crews, context, machine safety) and tell the captain only on a change, so the captain does not poll.
// The captain still drives the plan with the `squadrant:autopilot` skill. See docs/specs/2026-12-01-autopilot-design.md.
import { Command } from "commander";
import chalk from "chalk";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { loadConfig, stateRoot as defaultStateRoot } from "@squadrant/shared";
import { parseCrewAllowRules } from "../lib/per-crew-settings.js";
import {
  appendCaptainMessage, autopilotPreflight, newRun, readMachineSafety, readRun, writeRun,
  type AutopilotRun, type MachineSafety,
} from "@squadrant/core";

export interface AutopilotDeps {
  stateRoot: string;
  now: () => number;
  readMachine: () => Promise<MachineSafety>;
  fileExists: (p: string) => boolean;
  isRegistered: (project: string) => boolean;
  /** Creates the integration branch on origin from origin/<base>. Returns a one-line note, or null when the project has no origin. Throws on failure. */
  pushIntegration: (project: string, base: string, branch: string) => string | null;
  tellCaptain: (project: string, text: string) => Promise<unknown>;
}

const defaultDeps = (): AutopilotDeps => ({
  stateRoot: defaultStateRoot(),
  now: Date.now,
  readMachine: readMachineSafety,
  fileExists: existsSync,
  isRegistered: (p) => !!loadConfig().projects[p],
  pushIntegration: (project, base, branch) => pushIntegrationBranch(loadConfig().projects[project].path, base, branch),
  tellCaptain: (project, text) => appendCaptainMessage({ stateRoot: defaultStateRoot(), project, text, source: "cli" }),
});

/** Runs in the OPERATOR's shell (their credentials, their go-ahead): the captain never has to push this branch. */
export function pushIntegrationBranch(repo: string, base: string, branch: string): string | null {
  const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try { git("remote", "get-url", "origin"); } catch { return null; }
  if (git("ls-remote", "--heads", "origin", branch)) return `${branch} already on origin`;
  git("fetch", "origin", base);
  git("push", "origin", `refs/remotes/origin/${base}:refs/heads/${branch}`);
  return `created ${branch} on origin from origin/${base}`;
}

/** `--pr-flow`: what a crew needs to open, watch and merge its PR (git push is already in every crew's allowlist). */
export const PR_FLOW_RULES = ["gh pr create", "gh pr edit", "gh pr view", "gh pr checks", "gh pr merge"] as const;

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export const START_MESSAGE = (r: AutopilotRun, pushNote?: string | null): string =>
  `AUTOPILOT ON. The operator is away; nobody can answer questions. Run the squadrant:autopilot skill on this plan: ${r.plan}\n` +
  `Integration branch: ${r.integrationBranch}${pushNote ? ` (${pushNote}, done by the operator's own command)` : " (this project has no origin: work stays local)"}; crew PRs go into it; ONE draft PR from it into ${r.base}, never merged.\n` +
  `You take no outward action yourself (no push, no gh). ${r.crewAllow?.length ? `The operator already granted every crew of this run: ${r.crewAllow.map((x) => x.replace(/^Bash\((.*):\*\)$/, "$1")).join(", ")}. \`squadrant crew spawn\` applies that automatically: do NOT pass --allow (you cannot widen it).` : "No crew permissions were granted for this run, so crews cannot open PRs: keep everything local."} Crews push their branches and open PRs.\n` +
  `The daemon is tracking crews, context and the machine for you: do not poll. You will get an AUTOPILOT line only when something needs you (a crew blocked 10+ min, a crew too big to re-task, machine unsafe, every crew finished).\n` +
  `If the permission system blocks anything, do not wait: run \`squadrant notify "autopilot blocked: <one line>"\`, log it, and continue with whatever is not blocked.`;

export const STOP_MESSAGE = "AUTOPILOT OFF. The run is stopped: finish the step you are on, write the handoff and the report, and notify the operator. The daemon no longer tracks this run.";

export async function runAutopilotStart(
  project: string,
  opts: { plan: string; base?: string; branch?: string; machineCheck?: boolean; blockedAfterMin?: number; stallAfterMin?: number; crewAllow?: string[]; prFlow?: boolean },
  deps: AutopilotDeps = defaultDeps(),
): Promise<{ ok: true; run: AutopilotRun; pushNote: string | null } | { ok: false; problems: string[] }> {
  const plan = resolve(opts.plan);
  const skipMachine = opts.machineCheck === false;
  const parsedAllow = parseCrewAllowRules([...(opts.prFlow ? PR_FLOW_RULES : []), ...(opts.crewAllow ?? [])]);
  if (parsedAllow.problems.length) return { ok: false, problems: parsedAllow.problems.map((p) => `--crew-allow ${p}`) };
  const problems = autopilotPreflight({
    planExists: deps.fileExists(plan),
    projectRegistered: deps.isRegistered(project),
    existing: readRun(deps.stateRoot, project),
    machine: skipMachine ? { onAC: null, batteryPct: null, sleepDisabled: null } : await deps.readMachine(),
    skipMachine,
  });
  if (problems.length) return { ok: false, problems };
  const date = new Date(deps.now()).toISOString().slice(0, 10);
  const run = newRun({
    project, plan, base: opts.base ?? "develop", now: deps.now(),
    integrationBranch: opts.branch ?? `autopilot/${slug(project)}-${date}`,
    machineCheck: !skipMachine,
    blockedAfterMin: opts.blockedAfterMin,
    stallAfterMin: opts.stallAfterMin,
    crewAllow: parsedAllow.rules,
  });
  let pushNote: string | null;
  try { pushNote = deps.pushIntegration(project, run.base, run.integrationBranch); }
  catch (e) { return { ok: false, problems: [`could not create ${run.integrationBranch} on origin: ${(e as Error).message.split("\n")[0]}`] }; }
  writeRun(deps.stateRoot, run);
  await deps.tellCaptain(project, START_MESSAGE(run, pushNote));
  return { ok: true, run, pushNote };
}

export async function runAutopilotStop(project: string, deps: AutopilotDeps = defaultDeps()): Promise<AutopilotRun | null> {
  const run = readRun(deps.stateRoot, project);
  if (!run || run.status !== "active") return null;
  const stopped: AutopilotRun = { ...run, status: "stopped", stoppedAt: deps.now() };
  writeRun(deps.stateRoot, stopped);
  await deps.tellCaptain(project, STOP_MESSAGE);
  return stopped;
}

const fmt = (r: AutopilotRun): string => {
  const d = r.lastDigest;
  const crews = d ? Object.entries(d.counts).map(([s, n]) => `${n} ${s}`).join(", ") || "no crews yet" : "no digest yet";
  const m = d?.machine;
  const mach = m ? `AC ${m.onAC ?? "?"}, battery ${m.batteryPct ?? "?"}%, sleep disabled ${m.sleepDisabled ?? "?"}` : "unknown";
  return [
    `${r.project}: ${r.status}${r.status === "active" ? ` since ${new Date(r.startedAt).toISOString()}` : ` (stopped ${r.stoppedAt ? new Date(r.stoppedAt).toISOString() : "?"})`}`,
    `  plan: ${r.plan}`,
    `  integration: ${r.integrationBranch} -> ${r.base} (autopilot never merges into ${r.base})`,
    `  crews: ${crews}`,
    `  machine: ${mach}`,
  ].join("\n");
};

export const autopilotCommand = new Command("autopilot")
  .description("Hand an approved plan to the captain while you are away; the daemon tracks the run");

autopilotCommand
  .command("start <project>")
  .description("Start a run: checks the machine (charger, sleep disabled), records the run, tells the captain")
  .requiredOption("--plan <file>", "the approved plan the captain must ship")
  .option("--base <branch>", "branch the final PR targets (never merged by autopilot)", "develop")
  .option("--branch <name>", "integration branch (default autopilot/<project>-<date>)")
  .option("--no-machine-check", "skip the charger / disablesleep checks (a daytime run)")
  .option("--blocked-after-min <n>", "minutes a crew may stay blocked before the captain is reminded (default 10)")
  .option("--crew-allow <rule>", "Bash permission granted to EVERY crew of this run, e.g. 'gh pr create' (repeatable; validated like crew spawn --allow). The captain cannot widen it", (v: string, prev: string[] = []) => [...prev, v])
  .option("--pr-flow", "shorthand for --crew-allow gh pr create/edit/view/checks/merge (crews open, watch and merge their own PRs)")
  .option("--stall-after-min <n>", "minutes with nobody working before YOU are pinged that the run looks stuck (default 15)")
  .action(async (project: string, opts: { plan: string; base: string; branch?: string; machineCheck: boolean; blockedAfterMin?: string; stallAfterMin?: string; crewAllow?: string[]; prFlow?: boolean }) => {
    const num = (flag: string, v?: string): number | undefined => {
      if (v === undefined) return undefined;
      const n = Number(v);
      if (!(n > 0)) { console.error(chalk.red(`${flag} must be a positive number`)); process.exit(1); }
      return n;
    };
    const r = await runAutopilotStart(project, { ...opts, blockedAfterMin: num("--blocked-after-min", opts.blockedAfterMin), stallAfterMin: num("--stall-after-min", opts.stallAfterMin), crewAllow: opts.crewAllow, prFlow: opts.prFlow });
    if (!r.ok) {
      console.error(chalk.red("Autopilot not started:"));
      for (const p of r.problems) console.error(chalk.red(`  - ${p}`));
      process.exit(1);
    }
    console.log(chalk.green(`✔ Autopilot on for '${project}'`));
    console.log(fmt(r.run));
    console.log(r.pushNote ? chalk.green(`✔ ${r.pushNote}`) : chalk.yellow("No origin on this project: the run stays local."));
    console.log(chalk.cyan(`Start the captain on it: /squadrant:autopilot ${r.run.plan}  (type it in the captain tab; crews do the pushing and PRs)`));
    console.log(chalk.yellow("When you are back: sudo pmset -a disablesleep 0"));
  });

autopilotCommand
  .command("stop <project>")
  .description("Stop the run and tell the captain to wrap up")
  .action(async (project: string) => {
    const r = await runAutopilotStop(project);
    if (!r) { console.log("No active autopilot run for this project."); return; }
    console.log(chalk.green(`✔ Autopilot stopped for '${project}'`));
    console.log(chalk.yellow("If you disabled sleep: sudo pmset -a disablesleep 0"));
  });

autopilotCommand
  .command("status [project]")
  .description("Show the autopilot run (all projects when omitted)")
  .action((project?: string) => {
    const root = defaultStateRoot();
    const names = project ? [project] : Object.keys(loadConfig().projects);
    const runs = names.map((n) => readRun(root, n)).filter((r): r is AutopilotRun => !!r);
    if (!runs.length) { console.log("No autopilot runs."); return; }
    for (const r of runs) console.log(fmt(r));
  });

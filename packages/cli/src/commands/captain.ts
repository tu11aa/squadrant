// captain.ts — captain session controls.
//
// `squadrant captain compact <project> [--focus <text>]` (#1010) asks the daemon to
// /compact a Claude captain once its turn has ended and its input box is clear.
// Returns immediately; the daemon owns the wait and the pane typing (see
// core/daemon/captain-compact.ts).
//
// `squadrant captain restart <project> [--fresh]` (#1137, #1179) asks the daemon to
// restart the captain. Quick (default) relaunches only the agent inside its own
// surface; --fresh closes the whole captain workspace and runs `launch --fresh`.
// Returns immediately; the daemon owns the hold, the wait and the relaunch (see
// core/daemon/captain-restart.ts).
import { Command, Option } from "commander";
import chalk from "chalk";
import { loadConfig, slotRole } from "@squadrant/shared";
import type { RestartRequestResult } from "@squadrant/core";
import { squadrantdCall } from "./crew-control.js";

export async function runCaptainCompact(
  project: string,
  focus: string | undefined,
  call: (req: unknown) => Promise<unknown> = squadrantdCall,
): Promise<void> {
  if (!loadConfig().projects[project]) {
    throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);
  }
  await call({ kind: "captain-compact", project, focus });
}

/** What the session in the slot is called. */
const roleOf = (project: string) => slotRole(loadConfig().projects[project]);

export const compactQueuedLine = (project: string): string => `✔ Compact queued for '${project}' — it runs once the ${roleOf(project)}'s turn ends.`;

function parseTimeoutMs(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`--timeout-ms must be a positive integer, got '${v}'`);
  return n;
}

/** #1179: queue a captain restart on the daemon (quick by default, `fresh` = whole workspace). */
export async function runCaptainRestart(
  project: string,
  opts: { fresh?: boolean; timeoutMs?: string },
  call: (req: unknown) => Promise<unknown> = squadrantdCall,
): Promise<RestartRequestResult> {
  if (!loadConfig().projects[project]) {
    throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);
  }
  return (await call({
    kind: "captain-restart", project, fresh: !!opts.fresh, timeoutMs: parseTimeoutMs(opts.timeoutMs),
  })) as RestartRequestResult;
}

export function restartResultLine(project: string, r: RestartRequestResult): string {
  if (r.status === "pending") return `⏸ A ${r.mode} restart for '${project}' is already in progress (${r.phase}) — not queued again.`;
  const role = roleOf(project);
  const what = r.mode === "quick"
    ? `the daemon relaunches only the ${role} in its own tab once its turn ends; crews and other tabs keep running`
    : "the daemon closes the workspace and launches it fresh once its turn ends";
  return `✔ Restart (${r.mode}) queued for '${project}' — delivery to the ${role} is held; ${what}.${r.note ? ` (${r.note})` : ""}`;
}

export const captainCommand = new Command("captain").description("Captain session controls (#1010, #1137)");

captainCommand
  .command("compact <project>")
  .description("Queue a /compact for the project's Claude captain; typed by the daemon once the captain is idle (returns immediately)")
  .option("--focus <text>", "focus text passed to /compact")
  .action(async (project: string, opts: { focus?: string }) => {
    try {
      await runCaptainCompact(project, opts.focus);
      console.log(chalk.green(compactQueuedLine(project)));
    } catch (e) {
      console.error(chalk.red(`✖ ${(e as Error).message}`));
      process.exit(1);
    }
  });

captainCommand
  .command("restart <project>")
  .description("Restart the project's captain once its turn ends: quick (default) relaunches only the agent in its own tab; --fresh relaunches the whole workspace (returns immediately)")
  .option("--fresh", "close the whole workspace and launch it fresh (today's #1137 behaviour)")
  .addOption(new Option("--timeout-ms <ms>", "give up if the captain is not idle within this time (default 10 min)").hideHelp())
  .action(async (project: string, opts: { fresh?: boolean; timeoutMs?: string }) => {
    try {
      const r = await runCaptainRestart(project, opts);
      console.log(r.status === "queued" ? chalk.green(restartResultLine(project, r)) : chalk.yellow(restartResultLine(project, r)));
    } catch (e) {
      console.error(chalk.red(`✖ ${(e as Error).message}`));
      process.exit(1);
    }
  });

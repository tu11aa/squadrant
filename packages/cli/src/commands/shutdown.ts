import { Command } from "commander";
import chalk from "chalk";
import { loadConfig, workspaceTitle, workspaceTitles } from "@squadrant/shared";
import { createCmuxDriver, RuntimeRegistry } from "@squadrant/workspaces";
import type { RuntimeDriver } from "@squadrant/workspaces";
import { squadrantdCall } from "./crew-control.js";
import { notePlannerClosing } from "../lib/planner-client.js";
import type { TaskRecord } from "@squadrant/shared";
import { TERMINAL_STATES } from "@squadrant/shared";

// Project workspaces gained the leading "⚓ " prefix partway through squadrant's
// life. Workspaces created before that convention persist with the un-prefixed
// name and shutdown needs to match both shapes.
function nameVariants(name: string): string[] {
  const stripped = name.replace(/^⚓\s+/, "").trim();
  return stripped === name ? [name] : [name, stripped];
}

async function closeMatching(
  runtime: RuntimeDriver,
  variants: string[],
  label: string,
): Promise<{ closed: string[]; failed: string[] }> {
  const workspaces = await runtime.list();
  const matches = workspaces.filter((w) => variants.includes(w.name));
  const closed: string[] = [];
  const failed: string[] = [];
  if (matches.length === 0) {
    console.log(
      chalk.yellow(`  ⚠ Workspace '${label}' not found — already closed?`),
    );
    return { closed, failed };
  }
  for (const ws of matches) {
    try {
      await runtime.stop(ws.id);
      console.log(chalk.green(`  ✔ Closed: ${ws.name}`));
      closed.push(ws.name);
    } catch (e) {
      console.log(chalk.red(`  ✘ Failed to close: ${ws.name} — ${(e as Error).message}`));
      failed.push(ws.name);
    }
  }
  return { closed, failed };
}

export const shutdownCommand = new Command("shutdown")
  .description(
    "Shut down the command workspace and every project workspace (no args), or one project's workspace",
  )
  .argument("[project]", "Project whose workspace to shut down")
  .action(async (project: string | undefined) => {
    const config = loadConfig();
    const runtimes = new RuntimeRegistry({ cmux: createCmuxDriver() });

    if (!project) {
      const globalRuntime = runtimes.global(config);
      const workspaces = await globalRuntime.list();
      const captainVariants = Object.entries(config.projects).flatMap(([name, p]) =>
        workspaceTitles(name, p).flatMap(nameVariants),
      );
      const commandName = config.commandName || "command";
      const commandVariants = nameVariants(commandName);
      const allVariants = new Set([...captainVariants, ...commandVariants]);
      const squadrantWorkspaces = workspaces.filter((w) => allVariants.has(w.name));

      if (squadrantWorkspaces.length === 0) {
        console.log(chalk.yellow("\nNo squadrant workspaces found to close.\n"));
        return;
      }

      console.log(
        chalk.bold(
          `\nShutting down ${squadrantWorkspaces.length} workspace(s)...\n`,
        ),
      );
      // Terminalize all non-terminal crew tasks across every project before
      // closing workspaces — prevents ghost records from flooding on restart.
      for (const proj of Object.keys(config.projects)) {
        await notePlannerClosing(proj);
        try {
          const tasks = (await squadrantdCall({ kind: "list", project: proj })) as TaskRecord[];
          for (const task of tasks) {
            if (!TERMINAL_STATES.has(task.state)) {
              await squadrantdCall({ kind: "event", project: proj, event: { type: "task.cancelled", id: task.id, reason: "captain shutdown" } });
            }
          }
        } catch { /* harmless: best-effort — daemon miss must not block workspace close */ }
      }
      for (const ws of squadrantWorkspaces) {
        try {
          await globalRuntime.stop(ws.id);
          console.log(chalk.green(`  ✔ Closed: ${ws.name}`));
        } catch (e) {
          console.log(chalk.red(`  ✘ Failed to close: ${ws.name} — ${(e as Error).message}`));
        }
      }
      console.log("");
      return;
    }

    if (!config.projects[project]) {
      console.error(
        chalk.red(
          `\n  ✘ Project '${project}' not found. Run 'squadrant projects list' to see registered projects.\n`,
        ),
      );
      process.exit(1);
    }

    const proj = config.projects[project];
    const runtime = runtimes.forProject(project, config);
    console.log(
      chalk.bold(`\nShutting down the workspace of '${project}'...\n`),
    );

    // Terminalize non-terminal crew tasks for this project before closing the
    // workspace — prevents ghost records from flooding on restart (#225).
    await notePlannerClosing(project);
    try {
      const tasks = (await squadrantdCall({ kind: "list", project })) as TaskRecord[];
      for (const task of tasks) {
        if (!TERMINAL_STATES.has(task.state)) {
          await squadrantdCall({ kind: "event", project, event: { type: "task.cancelled", id: task.id, reason: "captain shutdown" } });
        }
      }
    } catch { /* harmless: best-effort — daemon miss must not block workspace close */ }

    const { failed } = await closeMatching(
      runtime,
      workspaceTitles(project, proj).flatMap(nameVariants),
      workspaceTitle(project, proj),
    );
    console.log("");
    if (failed.length > 0) process.exit(1);
  });

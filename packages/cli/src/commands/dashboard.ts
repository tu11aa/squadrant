import { Command } from "commander";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import chalk from "chalk";
import { loadConfig, type DashboardPanel } from "@squadrant/shared";
import { createCmuxDriver, RuntimeRegistry, currentWorkspaceRef } from "@squadrant/workspaces";
import type { PaneRef } from "@squadrant/workspaces";
import {
  readAllStatuses,
  renderDashboard,
  syncHub,
  startWebServer,
  createPlannerPanel,
  defaultProbeRunners,
} from "@squadrant/web";
import type { SyncHubResult } from "@squadrant/web";
import { createWorkspacePanel, documentAt, documentsBy, revealFile } from "@squadrant/workspace-catalog";
import { documentRoots } from "../lib/document-roots.js";
import { patrolPanel } from "../lib/patrol-panel.js";
import { sendRequest } from "@squadrant/core";
import { runWorkspaceReconcile } from "../lib/workspace-tick.js";
import { squadrantdCall } from "./crew-control.js";
import { DASHBOARD_DEFAULT_PORT, DASHBOARD_PORT_TAKEN_EXIT, DASHBOARD_SUPERVISED_ENV } from "../lib/dashboard-child.js";
import { DAEMON_SOCK_PATH } from "@squadrant/shared";

const SOCK = DAEMON_SOCK_PATH;
/** The built bin: this bundle's index.js, as the daemon finds it. */
const CLI = join(dirname(fileURLToPath(import.meta.url)), "index.js");

function detectCurrentWorkspace(): string {
  try {
    return currentWorkspaceRef();
  } catch {
    throw new Error("Could not detect current cmux workspace. Run `squadrant dashboard --pane` from inside a cmux workspace.");
  }
}

export interface DashboardOnceDeps {
  now?: () => string;
  write?: (s: string) => void;
}

export async function runDashboardOnce(deps: DashboardOnceDeps = {}): Promise<void> {
  const config = loadConfig();
  const now = (deps.now ?? (() => new Date().toISOString()))();
  const write = deps.write ?? ((s) => process.stdout.write(s));

  const statuses = await readAllStatuses({ config, call: squadrantdCall });
  const width = process.stdout.columns ?? 100;
  write(renderDashboard(statuses, { now, width }));
  write("\n");
}

export interface SyncHubCliDeps {
  writeFile?: (path: string, content: string) => void;
  mkdir?: (path: string) => void;
}

export async function runSyncHub(deps: SyncHubCliDeps = {}): Promise<SyncHubResult[]> {
  const config = loadConfig();
  const statuses = await readAllStatuses({ config, call: squadrantdCall });
  return syncHub({ config, statuses, writeFile: deps.writeFile, mkdir: deps.mkdir });
}

export interface DashboardPaneInput {
  direction?: "right" | "left" | "up" | "down";
  interval?: number;
}

export async function runDashboardPane(input: DashboardPaneInput): Promise<PaneRef> {
  const config = loadConfig();
  const runtime = new RuntimeRegistry({ cmux: createCmuxDriver() }).global(config);
  const workspaceId = detectCurrentWorkspace();

  const interval = input.interval ?? 10;
  const direction = input.direction ?? "right";
  const title = "📊 dashboard";

  // Portable refresh loop — no `watch` install dependency.
  // FORCE_COLOR=1 makes chalk emit ANSI even when run through the loop.
  const loop = `clear; while true; do clear; FORCE_COLOR=1 squadrant dashboard --once; sleep ${interval}; done`;

  const pane = await runtime.newPane({ workspaceId, direction, title });
  await runtime.sendToPane(pane, loop);
  return pane;
}

export interface DashboardWebInput {
  port: number;
  interval: number; // seconds
}

/** Module panels shown by `dashboard --web`, one tab each. */
const PANELS: DashboardPanel[] = [createWorkspacePanel(() => runWorkspaceReconcile(CLI), documentRoots), createPlannerPanel({ call: (req) => sendRequest(SOCK, req, req.kind === "planner-tab" ? 25_000 : undefined), documentsBy, documentAt, reveal: revealFile }), patrolPanel({ cliBin: CLI, reveal: revealFile })];

/**
 * Start the localhost-only observability web dashboard. Separate process from
 * the daemon (crash-isolated, read-only socket client; panel actions write through
 * the panel's module; the Planner's go through the daemon). Keeps running until the
 * process is killed; the HTTP server + tick loop hold the event loop open.
 */
export async function runDashboardWeb(input: DashboardWebInput): Promise<void> {
  // Started by the daemon (#1301): leave with it, even when it was killed.
  if (process.env[DASHBOARD_SUPERVISED_ENV]) process.stdin.on("end", () => process.exit(0)).resume();
  const handle = await startWebServer({
    port: input.port,
    intervalMs: input.interval * 1000,
    sockPath: SOCK,
    runners: defaultProbeRunners(),
    panels: PANELS,
  });
  console.log(chalk.green(`✔ Squadrant system dashboard → http://127.0.0.1:${handle.port}`));
  console.log(chalk.dim(`  polling the daemon every ${input.interval}s · localhost only · the Documents tab can change the catalog, the Planner tab the task records · Ctrl-C to stop`));
}

export const dashboardCommand = new Command("dashboard")
  .description("Live status grid of all projects (derived from daemon task state)")
  .option("--once", "Print one snapshot and exit (used by --pane's refresh loop)")
  .option("--pane", "Open a refreshing sidebar pane in the current cmux workspace")
  .option("--web", "Serve the live system-health web dashboard on 127.0.0.1 (HTTP + SSE)")
  .option("--port <port>", "Port for --web (default 7878)", (v) => parseInt(v, 10), DASHBOARD_DEFAULT_PORT)
  .option("--direction <dir>", "Pane split direction (right|left|up|down)", "right")
  .option("--interval <seconds>", "Daemon poll interval for --web (default 5); refresh interval for --pane (default 10)", (v) => parseInt(v, 10))
  .action(async (opts: { once?: boolean; pane?: boolean; web?: boolean; port: number; direction: "right" | "left" | "up" | "down"; interval?: number }) => {
    try {
      if (opts.web) {
        await runDashboardWeb({ port: opts.port, interval: opts.interval ?? 5 });
        return;
      }
      if (opts.pane) {
        const pane = await runDashboardPane({ direction: opts.direction, interval: opts.interval ?? 10 });
        console.log(chalk.green(`✔ Dashboard pane opened in ${pane.workspaceId} ${pane.surfaceId}`));
        return;
      }
      // Default behaviour: --once. (Bare `squadrant dashboard` prints once and exits.)
      await runDashboardOnce();
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
        console.error(chalk.dim("The daemon serves the dashboard itself; see `squadrant doctor` for its address, or pass --port."));
        process.exit(DASHBOARD_PORT_TAKEN_EXIT);
      }
      process.exit(1);
    }
  });

dashboardCommand
  .command("sync-hub")
  .description("Mirror each spoke status.md into {hubVault}/projects/<name>.md for Obsidian Dataview")
  .option("--json", "Emit results as JSON")
  .action(async (opts: { json?: boolean }) => {
    const results = await runSyncHub();
    if (opts.json) {
      console.log(JSON.stringify(results, null, 2));
      return;
    }
    if (results.length === 0) {
      console.log(chalk.dim("\n  No mirrors written (no projects with usable status.md, or hubVault unset).\n"));
      return;
    }
    console.log(chalk.bold("\n  📊 Hub mirror sync\n"));
    for (const r of results) {
      console.log(`  ${chalk.green("✔")} ${chalk.cyan(r.project.padEnd(16))} → ${chalk.dim(r.hubPath)}`);
    }
    console.log("");
  });

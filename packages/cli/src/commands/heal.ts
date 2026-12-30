// src/commands/heal.ts
//
// squadrant heal <component> — targeted, idempotent, machine-readable remediation
// surface for the detect → notify → remediate loop (#234).
//
// Subcommands:
//   heal status   — dry-run: print unhealthy components + the exact heal command
//   heal daemon   — restart squadrantd via the existing launchd kickstart path
//   heal captain  — #699 escape hatch: re-adopt a RUNNING captain the daemon
//                   can't classify. Resolves it from Claude's own session files +
//                   the process table (#1178: no cmux store) — the manual hand-hold
//                   for when the daemon's own discovery hasn't run yet.
//
// What each one does is in @squadrant/patrol (heal-command.ts); here are the
// options and what reaches out: launchd, the daemon's socket, Claude's sessions.
//
// DEFERRED: heal crew <id> — re-attach a stuck crew task (overlaps #100, more
// complex; explicitly out of MVP scope).
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Command } from "commander";
import { loadConfig, stateRoot as defaultStateRoot, isolatedConfigDir } from "@squadrant/shared";
import { queryHealth, SOCK } from "../lib/query-health.js";
import { runHealStatus, runHealDaemon, runHealCaptain } from "@squadrant/patrol";
import { reregisterDaemon, isDaemonSocketLive, defaultIsPidAlive, LivenessRegistry, LABEL, logRestartTrigger } from "@squadrant/core";
import { readClaudeLiveness } from "@squadrant/agents";

/** Real kickstart: write-then-`-k`, never `bootout` (loses the ~2s KeepAlive respawn race — #699). */
export function kickstartDaemonForHealCaptain(): void {
  const uid = process.getuid?.() ?? 0;
  logRestartTrigger("kickstart-k", "heal captain (reload liveness registry)");
  execFileSync("launchctl", ["kickstart", "-k", `gui/${uid}/${LABEL}`], { stdio: "ignore" });
}

// ── Commander command tree ────────────────────────────────────────────────────

export const healCommand = new Command("heal")
  .description("Targeted, idempotent remediation for squadrant components (daemon, health)")
  .addHelpText("after", "\nDeferred: 'squadrant heal crew <id>' (re-attach) — see issue #100.")
  // #1046: `daemon` and `captain` drive launchd, i.e. the production daemon. Under an
  // isolated SQUADRANT_CONFIG (a dev daemon) that is never what the operator meant.
  .hook("preAction", (_heal, action) => {
    if (isolatedConfigDir() && (action.name() === "daemon" || action.name() === "captain")) {
      process.stderr.write(`heal ${action.name()}: refusing under an isolated SQUADRANT_CONFIG — it would restart the production launchd daemon. Use 'squadrant dev down' + 'squadrant dev up' for the dev daemon.\n`);
      process.exit(1);
    }
  })
  .addCommand(
    new Command("status")
      .description("Dry-run: print unhealthy components and the exact heal command for each")
      .option("-p, --project <project>", "scope to one project")
      .option("--json", "output machine-readable JSON (exit 0=healthy, 1=error, 2=unhealthy)")
      .action(async (opts: { project?: string; json?: boolean }) => {
        const code = await runHealStatus({
          project: opts.project,
          json: opts.json ?? false,
          queryHealth,
          isDaemonAlive: () => isDaemonSocketLive(SOCK),
          stdout: process.stdout,
          stderr: process.stderr,
        });
        process.exit(code);
      }),
  )
  .addCommand(
    new Command("daemon")
      .description("Explicitly reconcile + restart squadrantd (#636 operator opt-in — reads current PATH/entry drift and applies it, regardless of role)")
      .action(async () => {
        const code = await runHealDaemon({
          ensureDaemon: () => reregisterDaemon(),
          stdout: process.stdout,
          stderr: process.stderr,
        });
        process.exit(code);
      }),
  )
  .addCommand(
    new Command("captain")
      .description(
        "#699 escape hatch: re-adopt a RUNNING captain the daemon can't classify " +
        "without relaunching it — resolves the live captain from its Claude session file + process table, corrects " +
        "the liveness registry, then reloads the daemon.",
      )
      .argument("[project]", "Project name to heal captain liveness for")
      .option("--all", "heal captain liveness for every project")
      .action(async (project: string | undefined, opts: { all?: boolean }) => {
        if (!opts.all && !project) {
          process.stderr.write("heal captain: specify a project name, or pass --all\n");
          process.exit(1);
        }
        const config = loadConfig();
        const projects = opts.all ? Object.keys(config.projects) : [project as string];
        const stateRoot = defaultStateRoot();
        const registry = new LivenessRegistry({ path: join(stateRoot, "liveness.json") });
        registry.load();
        const code = await runHealCaptain(projects, {
          liveness: async () => readClaudeLiveness(config.projects),
          isPidAlive: defaultIsPidAlive,
          now: () => Date.now(),
          getEntry: (p) => registry.get(p),
          applyEntry: (e) => registry.apply(e),
          kickstartDaemon: kickstartDaemonForHealCaptain,
          // Fresh disk read (not the in-memory instance's stale view) — this
          // is what actually detects the running daemon's own persist
          // clobbering our write in the race window before kickstart's kill
          // lands (#699 review).
          reloadEntry: (p) => { registry.load(); return registry.get(p); },
          stdout: process.stdout,
          stderr: process.stderr,
        });
        process.exit(code);
      }),
  );

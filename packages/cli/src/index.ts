#!/usr/bin/env node

import "./lib/suppress-sqlite-warning.js";
import { Command } from "commander";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { reportFault, ensureRuntimeSynced, linkEntrySkills, readConfigFileSync, writeConfigFileSync, isolatedConfigDir, runtimeDir } from "@squadrant/shared";
import { ensureDaemon, isOperatorInitiatedCommand, isReadOnlyCrewCommand, isReadOnlyTopLevelCommand, isHookInvocation } from "@squadrant/core";
import { syncShippedOpencodeSkills } from "@squadrant/agents";
import { cliFailure } from "./lib/cli-failure.js";
import { doctorCommand } from "./commands/doctor.js";
import { updateCommand } from "./commands/update.js";
import { initCommand } from "./commands/init.js";
import { projectsCommand } from "./commands/projects.js";
import { statusCommand } from "./commands/status.js";
import { commandCommand } from "./commands/command.js";
import { crewCommand } from "./commands/crew.js";
import { diffCommand } from "./commands/diff.js";
import { sideCommand } from "./commands/side.js";
import { threadCommand } from "./commands/thread.js";
import { addControlPlaneCrewCommands } from "./commands/crew-control.js";
import { dashboardCommand } from "./commands/dashboard.js";
import { launchCommand } from "./commands/launch.js";
import { shutdownCommand } from "./commands/shutdown.js";
import { feedbackCommand } from "./commands/feedback.js";
import { standupCommand } from "./commands/standup.js";
import { retroCommand } from "./commands/retro.js";
import { runtimeCommand } from "./commands/runtime.js";
import { workspaceCommand } from "./commands/workspace.js";
import { notifyCommand } from "./commands/notify.js";
import { projectionCommand } from "./commands/projection.js";
import { codexChatSmokeCommand } from "./commands/codex-chat-smoke.js";
import { configCommand } from "./commands/config.js";
import { healCommand } from "./commands/heal.js";
import { patrolCommand } from "./commands/patrol.js";
import { groupCommand } from "./commands/group.js";
import { pingCommand } from "./commands/ping.js";
import { dispatchCommand } from "./commands/dispatch.js";
import { cmuxCommand } from "./commands/cmux.js";
import { effortCommand } from "./commands/effort.js";
import { tokensCommand } from "./commands/tokens.js";
import { telegramCommand } from "./commands/telegram.js";
import { hooksCommand } from "./commands/hooks.js";
import { gateCommand } from "./commands/gate.js";
import { slotsCommand } from "./commands/slots.js";
import { verifyCommand } from "./commands/verify.js";
import { liveCheckCommand } from "./commands/live-check.js";
import { workCommand } from "./commands/work.js";
import { handoffCommand } from "./commands/handoff.js";
import { captainCommand } from "./commands/captain.js";
import { sessionsCommand } from "./commands/sessions.js";
import { whoamiCommand } from "./commands/whoami.js";
import { knowledgeCommand } from "./commands/knowledge.js";
import { migrateCommand } from "./commands/migrate.js";
import { rulesCommand } from "./commands/rules.js";
import { profileCommand } from "./commands/profile.js";
import { mcpCommand } from "./commands/mcp.js";
import { devCommand } from "./commands/dev.js";
import { commanderCommand, goalCommand, taskCommand } from "./commands/task.js";
import { detectDrift } from "@squadrant/shared";
import { needsCheck, withStamp } from "@squadrant/shared";
import { getDefaultConfig } from "@squadrant/shared";
import { notifyIfUpdateAvailable, cachedUpdateNotice } from "@squadrant/shared";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf-8"));

// #1046: under an isolated SQUADRANT_CONFIG (a dev daemon) the CLI must not
// write the operator's global state — the runtime copy, the opencode skills
// projection, the config stamp — or reconcile the launchd daemon. `dev` runs
// its own isolated daemon, so it is treated the same way.
const isolated = isolatedConfigDir() !== null || process.argv[2] === "dev";
// A hook runs on every tool call: no sync, no config writes, no daemon reconcile.
const hook = isHookInvocation(process.argv);

// Self-heal the runtime copy of source-managed dirs before any command runs,
// so source changes (skills, role templates, scripts) can never silently
// drift from ~/.config/squadrant. Never throws.
// #1245: sync everywhere except `dev` itself; under an isolated config this
// targets its own runtime dir so dev sessions load this build's plugin and templates.
if (process.argv[2] !== "dev" && !hook) {
  ensureRuntimeSynced({
    sourceRoot: join(__dirname, ".."),
    runtimeRoot: runtimeDir(),
  });
}

// #791: project squadrant's skills into opencode's global skills dir so opencode
// captains/crews/side sessions can load them by name (parity with claude's
// --plugin-dir). User-scope only, reconciled on every invocation so an install
// or update can't leave the projection stale. Never throws. Skipped under vitest
// so a test that spawns the built CLI never writes into the developer's real
// ~/.config/opencode.
if (!process.env.VITEST && !isolated && !hook) {
  try {
    syncShippedOpencodeSkills({ pkgRoot: join(__dirname, "..") });
  } catch (err) {
    process.stderr.write(
      `squadrant: opencode skills sync skipped: ${(err as Error).message}\n`,
    );
  }
  // #1317: the entry skills for every Claude session, under the same rules.
  try {
    linkEntrySkills({ runtimeRoot: runtimeDir(), skillsRoot: join(homedir(), ".claude", "skills") });
  } catch (err) {
    process.stderr.write(`squadrant: entry skills not linked: ${(err as Error).message}\n`);
  }
}

let versionNotice: string | null = null;

// Non-blocking config-drift banner. Suppressed during "squadrant config" —
// the config command already surfaces drift, making the banner redundant.
// Detect + print only — never mutates config and never throws.
if (process.argv[2] !== "config" && !isolated && !hook) {
  try {
    const cfgPath = join(homedir(), ".config", "squadrant", "config.json");
    if (existsSync(cfgPath)) {
      const cfg = JSON.parse(readConfigFileSync(cfgPath));
      if (needsCheck(cfg, pkg.version)) {
        const items = detectDrift(cfg, getDefaultConfig());
        if (items.length === 0) {
          writeConfigFileSync(cfgPath, JSON.stringify(withStamp(cfg, pkg.version), null, 2) + "\n");
        } else {
          const from = cfg._squadrantVersion ?? "an earlier version";
          process.stderr.write(
            `\n\u26A1 squadrant updated ${from} \u2192 ${pkg.version} \u2014 ${items.length} config change(s) detected.\n` +
            `   Run \`squadrant config check\` (or use the config-doctor skill) to reconcile.\n\n`,
          );
        }
      }

      // #536: best-effort update-available check. Not awaited so it never blocks command
      // logic; the unref'd node:https transport and bounded race inside notifyIfUpdateAvailable
      // (see update-check.ts) mean a pending check can't delay process exit either, and a
      // failed attempt is cached so an offline machine doesn't re-hit the registry every run.
      // #558: commander's --version exits synchronously, before the async check can print,
      // so that path reads the cache synchronously and prints it after the version line.
      if (process.argv[2] === "--version" || process.argv[2] === "-V") {
        versionNotice = cachedUpdateNotice({ config: cfg, currentVersion: pkg.version });
      } else {
        void notifyIfUpdateAvailable({ config: cfg, currentVersion: pkg.version });
      }
    }
  } catch (error) {
    // loadConfig tells of a config that is no JSON.
    if (!(error instanceof SyntaxError)) reportFault({ area: "config", what: "the config could not be checked against this version", error });
    // Drift banner is best-effort; never block the CLI.
  }
}

// Self-heal the control-plane daemon the same way we self-heal the runtime:
// best-effort, never throws; the CLI fails loud later if the socket is unreachable.
// ensureDaemon resolves its own entrypoint (see launchd.daemonEntryPath) — no
// path is passed here so no call site can get it wrong.
// SQUADRANT_DAEMON_SKIP short-circuits this for read-only / CI invocations that must
// not attempt to boot the daemon (e.g. config-check tests on Linux without launchctl).
// #636: `process.argv[2]` is the top-level subcommand the human actually typed
// (e.g. "launch", "init", "crew") — passed through isOperatorInitiatedCommand
// so ensureDaemon can authorize a first-run/cold-start self-heal for those two
// commands specifically, without weakening the fail-closed default for anything
// else (crew, side-session, dashboard, cron, or any other bare subcommand).
// #752: read-only `crew` subcommands (list/read/tasks) never need the daemon
// reconciled — skip ensureDaemon entirely so they can never print the
// #670/#752 foreign-install banner, even when run inside a captain session
// (SQUADRANT_ROLE=captain would otherwise authorize the mutating path here).
// #669: `sessions` / `whoami` are also pure file reads — same treatment, so
// they work with the daemon down and never boot it as a side effect.
if (
  !isolated &&
  !process.env.SQUADRANT_DAEMON_SKIP &&
  !hook &&
  !isReadOnlyCrewCommand(process.argv) &&
  !isReadOnlyTopLevelCommand(process.argv)
) {
  ensureDaemon(undefined, { operatorInitiated: isOperatorInitiatedCommand(process.argv[2]), caller: "cli startup" });
}

const program = new Command();

program
  .name("squadrant")
  .description("Multi-project orchestration for your coding agents (Claude, Codex, opencode, Gemini)")
  .version(pkg.version)
  .configureOutput({
    writeOut: (s) => {
      process.stdout.write(s);
      if (versionNotice) process.stderr.write(`\n${versionNotice}\n`);
    },
  });

program.addCommand(doctorCommand);
program.addCommand(updateCommand);
program.addCommand(initCommand);
program.addCommand(projectsCommand);
program.addCommand(statusCommand);
// Legacy crew verbs (spawn/send/read/close/list) stay intact for live captains;
// control-plane verbs (dispatch/status/tasks/reply) are attached onto the same
// `squadrant crew` command so PR #85 doesn't break the captain-ops playbook.
addControlPlaneCrewCommands(crewCommand);
program.addCommand(crewCommand);
program.addCommand(sideCommand);
program.addCommand(threadCommand);
program.addCommand(diffCommand);
program.addCommand(commandCommand);
program.addCommand(dashboardCommand);
program.addCommand(launchCommand);
program.addCommand(shutdownCommand);
program.addCommand(feedbackCommand);
program.addCommand(standupCommand);
program.addCommand(retroCommand);
program.addCommand(runtimeCommand);
program.addCommand(workspaceCommand);
program.addCommand(notifyCommand);
program.addCommand(projectionCommand);
program.addCommand(codexChatSmokeCommand);
program.addCommand(configCommand);
program.addCommand(healCommand);
program.addCommand(patrolCommand);
program.addCommand(groupCommand);
program.addCommand(pingCommand);
program.addCommand(dispatchCommand);
program.addCommand(cmuxCommand);
program.addCommand(effortCommand);
program.addCommand(tokensCommand);
program.addCommand(telegramCommand);
program.addCommand(hooksCommand());
program.addCommand(gateCommand());
program.addCommand(slotsCommand());
program.addCommand(verifyCommand());
program.addCommand(liveCheckCommand);
program.addCommand(workCommand);
program.addCommand(handoffCommand);
program.addCommand(captainCommand);
program.addCommand(sessionsCommand);
program.addCommand(knowledgeCommand);
program.addCommand(migrateCommand);
program.addCommand(rulesCommand);
program.addCommand(profileCommand);
program.addCommand(mcpCommand);
program.addCommand(whoamiCommand);
program.addCommand(devCommand);
program.addCommand(commanderCommand);
program.addCommand(taskCommand);
program.addCommand(goalCommand);

program.parseAsync().catch((e) => {
  process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(cliFailure(process.argv, e));
});

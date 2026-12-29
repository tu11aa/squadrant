// src/commands/launch.ts
//
// Thin wrapper: parse args → construct CLI-edge deps → call launchOneWorkspace → format.
// Workspace-boot orchestration lives in @squadrant/core (launch-workspace.ts, #367).

import { Command, Option } from "commander";
import { execSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import chalk from "chalk";
import { reportFault, loadConfig, isolatedConfigDir, runtimeDir, stateRoot as defaultStateRoot, sessionsPath, legacySessionsPath, resolveHome, ensureWorkspace, resolveCaptainChannelMode, captainSessionName, slotRole, slotTabTitles, workspaceTitle, workspaceTitles, type SlotRole, parseThinkingLevel, isBackendMode, THINKING_LEVELS } from "@squadrant/shared";
import type { BackendMode, ModelRoutingConfig, ThinkingLevel } from "@squadrant/shared";
import { ensureClaudeTrust, trustSpellings } from "../lib/claude-trust.js";
import {
  createClaudeDriver, createCodexDriver, createGeminiDriver, createOpencodeDriver,
  CapabilityRegistry, buildAgentCmd, hasClaudeSession, readClaudeStatusBySocketPath,
} from "@squadrant/agents";
import {
  RuntimeRegistry, createCmuxDriver,
  isInsideCmux, cmuxLocal, classifyStartupSurface, classifyOpencodeStartupSurface, getFreePort,
} from "@squadrant/workspaces";
import {
  launchOneWorkspace, captainLaunchLine, LAUNCH_LINE_MARKER, loadSessions, ensureSocksDir, captainSocketPath,
  readCaptainAddress, writeCaptainAddress, realpathOrSelf, resolveAndPersistOpencodeCaptain,
  discoverLiveOpencodeServer, prepareCaptainRoute, renderEnvAssignments, roleEnvPrefix,
  decideOpencodeGateWrap, buildOpencodeGateRunCommand, shellQuote,
  listSideRecords,
  type CaptainAddress, type CaptainRouteSetup, type LaunchOneOpts,
} from "@squadrant/core";
import { selectCaptainsInteractive } from "./launch-interactive.js";
import type { CaptainEntry } from "./launch-interactive.js";
import { resolveLaunchAgent, resolveLaunchBackend } from "../lib/launch-agent-resolve.js";
import { isBlockedFallback, anthropicRefusalMessage } from "../lib/model-guard.js";
import { readGlobalOpencodeModel, writePerCrewOpencodeConfig, writeRouterSettings } from "../lib/per-crew-settings.js";
import { fetchRouterCredentials } from "./crew.js";
import { runSideAutoResume } from "./side.js";
import { captainResumeSessionId, withClaudeResume } from "../lib/captain-context.js";
import { squadrantdCall } from "./crew-control.js";

// Re-export for test-import stability (launch.test.ts imports from ../launch.js).
export { deliverStartupPrompt } from "@squadrant/core";
export type { StartupDeliveryOptions } from "@squadrant/core";

const CMUX_APP = "/Applications/cmux.app";
const TEMPLATES_DIR = path.join(runtimeDir(), "templates");

// #697: an off-by-default feature must not alter the launch command or touch
// the filesystem. Only wire the captain messaging socket when captain
// delivery is actually enabled (shadow/on), not merely agentName==="claude".
// Exported for testing (see launch.test.ts).
export function shouldWireCaptainChannel(
  agentName: string,
  config: { defaults: Parameters<typeof resolveCaptainChannelMode>[0] },
): boolean {
  return agentName === "claude" && resolveCaptainChannelMode(config.defaults) !== "off";
}

// #706: the socket path must be built from launchOne's `projectName` param,
// not the command's `project` positional — `project` is undefined on the
// --all and interactive-parallel paths, which collapsed every captain onto
// the same /tmp/cc-socks/squadrant-captain-undefined.sock (first bind wins,
// the rest are refused by Claude Code's live-socket guard and never start).
// Delegates to @squadrant/core's captainSocketPath — the two formulas must
// stay byte-identical (see captain-channel.ts's header comment) — and fails
// loudly if no project name reached this call at all, since core's name-safety
// regex would otherwise happily accept the literal string "undefined".
// Exported for testing (see launch.test.ts).
export function resolveCaptainSocketPath(
  captainChannelEnabled: boolean,
  projectName: string | undefined,
  workspaceName: string,
): string | undefined {
  if (!captainChannelEnabled) return undefined;
  if (!projectName) {
    throw new Error(`launch: captain channel requires a project name, but none was provided for workspace '${workspaceName}'`);
  }
  return captainSocketPath(projectName);
}

// #708: only claude honours `-n` — gate on the agent, not the role, since
// launchOne is claude-only for captains today (agents without this
// capability just never see the flag). Purely cosmetic (unlike the socket
// path), so a missing project name yields no name rather than throwing.
export function resolveCaptainSessionName(agentName: string, projectName: string | undefined, role: SlotRole = "captain"): string | undefined {
  if (agentName !== "claude" || !projectName) return undefined;
  return captainSessionName(projectName, role);
}

/** #786: resume is explicit and agent-matched — never `-c` (spec §2 test 9).
 *  #797: `fresh` (CLI --fresh, or the auto-fresh new-day/template reasons) must
 *  suppress the resume id, otherwise `--fresh` still runs `opencode --session
 *  <old>` and reopens the session it was meant to replace. */
export function pickResumeSessionId(
  record: Pick<CaptainAddress, "agent" | "sessionId"> | null,
  agentName: string,
  fresh = false,
): string | undefined {
  if (fresh) return undefined;
  if (!record || record.agent !== agentName) return undefined;
  return record.sessionId;
}

/** #999: claude resumes with `-c` (newest conversation in the cwd), which exits
 *  "No conversation found to continue" when there is none. sessions.json can't
 *  tell: it is recorded before the agent boots, so a boot that never started
 *  claude still reads as today's session. Resume only when a transcript exists.
 *  Other agents keep their own resume rules (opencode: explicit id, #786). */
export function resolveAgentFresh(
  agentName: string,
  forceFresh: boolean,
  cwd: string,
  claudeProjectsRoot?: string,
): boolean {
  if (forceFresh || agentName !== "claude") return forceFresh;
  return !hasClaudeSession(realpathOrSelf(cwd), claudeProjectsRoot);
}

/** #786: opencode puts a commit-less directory in the shared `global` project
 *  (resume spike §T1), so such a directory is not a valid opencode captain home. */
export function isOpencodeCaptainDir(dir: string): boolean {
  try {
    execFileSync("git", ["-C", dir, "rev-parse", "--verify", "HEAD"], { stdio: "ignore" });
    return true;
  } catch {
    // harmless: no commit there yet, so opencode knows no project
    return false;
  }
}

// #627 item B, review follow-up: the guard itself (isBlockedFallback) takes no
// role argument, so it cannot special-case by role — it refuses for whatever
// role launchOne is called with. Today that's only "captain": launch.ts's three
// launchOne call sites all pass role="captain" literally, and `squadrant
// command` / `squadrant side spawn` boot agents through their own code paths
// (command.ts, side.ts) that never call launchOne or this guard at all. If
// launchOne is ever reused for those roles, the refusal applies unchanged —
// that's deliberate, not an oversight. Exported so launch.test.ts can pin
// role-agnosticism directly, instead of only the message text.
export function resolveAnthropicRefusal(
  role: string,
  workspaceName: string,
  agentName: string,
  model: string | undefined,
  readOpencodeModel: () => string | undefined = readGlobalOpencodeModel,
): string | null {
  const effectiveModel = model ?? (agentName === "opencode" ? readOpencodeModel() : undefined);
  if (!isBlockedFallback(agentName, effectiveModel)) return null;
  return anthropicRefusalMessage(role, workspaceName, agentName, effectiveModel!);
}

// #520: a non-interactive caller (the daemon's Telegram boot-if-down path)
// has no CMUX_WORKSPACE_ID and no terminal to run `open` from — headless=true
// bypasses the isInsideCmux() gate entirely so launchOneWorkspace can drive
// runtime.spawn directly, the same way crew-spawn already does from the daemon.
export function ensureCmuxReady(headless: boolean): void {
  if (headless || isInsideCmux()) return;

  console.log(chalk.yellow("\n  Not running inside cmux. Opening cmux app...\n"));
  execSync(`open "${CMUX_APP}"`, { stdio: "inherit" });
  console.log(chalk.bold("  Run `squadrant launch` from inside a cmux workspace.\n"));
  process.exit(0);
}

/** The commander only reads records and routes; `defaults.roles.commander` overrides this. */
const COMMANDER_MODEL = "sonnet";

const SIDE_RESUME_CAPTAIN_WAIT_MS = 60_000;

/** Poll until a claude session has registered on `socketPath` (its session is chosen), or the timeout passes. */
export async function waitForClaudeRegistration(socketPath: string, timeoutMs: number, statusOf: (p: string) => unknown = readClaudeStatusBySocketPath): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (statusOf(socketPath) !== undefined) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export const launchCommand = new Command("launch")
  .description(
    "Launch a project's workspace with its captain or commander (with project arg), or every project's (--all). Use `squadrant command` for one-shot Command tasks.",
  )
  .argument("[project]", "Project to launch")
  .option("--fresh", "Start a new session instead of resuming the last one")
  .option("--keep", "Resume the latest session even on a new day / after a template change")
  .option("--all", "Launch every project's workspace")
  .option("--headless", "Skip the interactive cmux-app requirement (used by the daemon to boot captains without a terminal)")
  .option("--agent <name>", "Override captain agent for this launch (claude|codex|gemini|opencode); takes precedence over defaults.roles.captain.agent")
  .option("--model <name>", "Override captain model for this launch; takes precedence over defaults.roles.captain.model")
  .option("--thinking <level>", `Override captain thinking level for this launch (${THINKING_LEVELS.join("|")}) → claude --effort; takes precedence over defaults.roles.captain.thinking`)
  .option("--backend <mode>", "Override captain backend for this launch (native|direct|proxy); takes precedence over defaults.roles.captain.backend")
  // #1179: `captain restart` (quick) types this line into the shell the old captain left behind.
  .addOption(new Option("--print-command", "Print the captain's launch line instead of spawning a workspace (claude captains; used by the daemon's captain restart)").hideHelp())
  .action(async (project: string | undefined, opts: { fresh?: boolean; keep?: boolean; all?: boolean; headless?: boolean; agent?: string; model?: string; thinking?: string; backend?: string; printCommand?: boolean }) => {
    if (opts.printCommand && (!project || opts.all)) {
      console.error(chalk.red("\n  ✘ --print-command needs exactly one project\n"));
      process.exit(1);
    }
    if (opts.fresh && opts.keep) {
      console.error(chalk.red("\n  ✘ --fresh and --keep are mutually exclusive\n"));
      process.exit(1);
    }

    // Fail fast on a typo rather than booting the wrong upstream.
    if (opts.backend !== undefined && !isBackendMode(opts.backend)) {
      console.error(chalk.red(`\n  ✘ Invalid --backend value '${opts.backend}'. Valid values: native, direct, proxy\n`));
      process.exit(1);
    }
    const backendOverride: BackendMode | undefined = opts.backend;

    // Fail fast on a typo rather than letting the claude CLI warn and fall
    // back to its default effort — a silently-ignored flag is worse than an error.
    let thinkingOverride: ThinkingLevel | undefined;
    try {
      thinkingOverride = opts.thinking ? parseThinkingLevel(opts.thinking) : undefined;
    } catch (err) {
      console.error(chalk.red(`\n  ✘ ${(err as Error).message}\n`));
      process.exit(1);
    }

    const config = loadConfig();
    let hadFailure = false;

    // Build agent driver registry
    const drivers = {
      claude: createClaudeDriver(),
      codex: createCodexDriver(),
      gemini: createGeminiDriver(),
      opencode: createOpencodeDriver(),
    };
    const registry = new CapabilityRegistry(drivers);

    // Build runtime driver registry
    const runtimes = new RuntimeRegistry({ cmux: createCmuxDriver() });

    async function launchOne(
      workspaceName: string,
      role: string,
      cwd: string,
      permissionMode: string,
      pinToTop = false,
      projectName?: string,
    ): Promise<void> {
      // #1298: the commander sits in the project's captain slot: same workspace, mailbox and restart, its own role file.
      const commander = role === "captain" && !!projectName && config.projects[projectName]?.commander === true;
      const roleFile = commander ? "commander" : role;
      const proj = projectName ? config.projects[projectName] : undefined;
      const roleConfig = config.defaults.roles?.[roleFile as keyof NonNullable<typeof config.defaults.roles>];
      const { agentName, model, thinking } = resolveLaunchAgent(
        { agent: opts.agent, model: opts.model, thinking: thinkingOverride },
        roleConfig,
        commander ? COMMANDER_MODEL : config.defaults.models?.[role as keyof ModelRoutingConfig],
      );
      if (commander && agentName !== "claude") {
        console.error(chalk.red(`\n  ✘ the commander runs on claude only for now ('${projectName}' asks for ${agentName}). Set defaults.roles.commander.agent to claude, or 'squadrant commander off ${projectName}'.\n`));
        hadFailure = true;
        return;
      }
      // #772 follow-up: resolve the launch backend the same way crew spawn does
      // (explicit --backend > roles.<role>.backend > native; role backend only
      // when the resolved agent is claude, since direct/proxy are claude-only).
      const backend = resolveLaunchBackend({ backendOverride, agentName, roleConfig });

      // #627 item B: refuse to boot a fallback agent that silently depends on
      // the provider it's meant to survive losing. For opencode, an omitted
      // --model doesn't mean "no model" — it falls through to opencode's own
      // global config, which defaults to an Anthropic model (ensureGlobalOpencodeConfig).
      // Refuse (not warn): the whole point of manual mode is surviving an
      // Anthropic outage, so a silent Anthropic dependency here is the exact
      // trap this command exists to close. See resolveAnthropicRefusal for why
      // this applies to whatever role launchOne is called with, not just captain.
      const refusal = resolveAnthropicRefusal(role, workspaceName, agentName, model);
      if (refusal) {
        console.error(chalk.red(`\n  ✘ ${refusal}\n`));
        hadFailure = true;
        return;
      }

      // --print-command spawns nothing, so it needs no cmux app either.
      ensureCmuxReady(!!opts.headless || !!opts.printCommand);
      if (opts.printCommand && (role !== "captain" || agentName !== "claude")) {
        console.error(chalk.red(`\n  ✘ --print-command supports claude captains only ('${workspaceName}' runs ${agentName})\n`));
        hadFailure = true;
        return;
      }

      let initialPrompt: string | undefined;
      if (commander) {
        initialPrompt = "Call planner_status and tell the operator in short where the project stands: what waits for them first, then what is in work and the open goals. Then wait.";
      } else if (role === "captain") {
        initialPrompt = "Run your startup checklist: use the squadrant:captain-startup skill, complete all startup steps, then report ready.";
      } else if (role === "command") {
        initialPrompt = "Run your startup checklist: use the squadrant:command-ops skill, complete your daily briefing, then report ready.";
      }
      // #1102: claude takes the startup prompt as its launch positional, like crews and side
      // sessions — a real first turn with nothing typed into the pane. Typing it raced Claude
      // Code's paste window: the Enter landed as a newline and the captain sat idle.
      const launchArgPrompt = agentName === "claude" ? initialPrompt : undefined;

      const runtime = projectName
        ? runtimes.forProject(projectName, config)
        : runtimes.global(config);

      const stateRoot = defaultStateRoot();
      const isOpencodeCaptain = role === "captain" && agentName === "opencode" && !!projectName;

      if (isOpencodeCaptain && !isOpencodeCaptainDir(cwd)) {
        console.error(chalk.red(`\n  ✘ '${projectName}' is not a git repo with a commit — an opencode captain needs a stable project identity. Run 'git commit' first.\n`));
        hadFailure = true;
        return;
      }

      // An opencode crew gets an allow-all per-task config + OPENCODE_CONFIG
      // prefix (crew-spawn.ts) so it never blocks on a tool approval. The
      // captain path goes through buildAgentCmd's interactive branch instead,
      // which ignores autoApprove and returns a bare `opencode …` command — so
      // the captain inherited only the global config (no `permission` block)
      // and prompted on every bash/edit. Mirror the crew mechanism at the CLI
      // edge: write an allow-all captain config and prefix the command. No
      // gateBash — the captain must stay fully autonomous, EXCEPT (#828) when
      // wrapped by auto-gate: then bash/edit are "ask" so the watcher decides
      // (an "ask" verdict stays open and surfaces to the operator).
      const gateDecision = isOpencodeCaptain ? decideOpencodeGateWrap({ config }) : undefined;
      let captainOpencodeConfigPath: string | undefined;
      if (isOpencodeCaptain && projectName) {
        captainOpencodeConfigPath = writePerCrewOpencodeConfig({
          stateRoot, project: projectName, taskId: "captain",
          ...(gateDecision?.wrap ? { gateBash: true, gateEdit: true } : {}),
        });
      }

      // #772 follow-up: a router-backed captain must run the U7 permission gate
      // instead of the built-in auto-mode classifier (hardcoded to Claude Sonnet
      // 5, fails CLOSED on a router that does not serve it → "bash denied by auto
      // mode"). prepareCaptainRoute picks permission_mode=default + SQUADRANT_GATE=on
      // and writes the per-spawn --settings file carrying the router env, and
      // fails LOUD if the credentials fetch or settings writer is missing rather
      // than launching a routed captain that silently bypasses the shim. Native
      // is byte-for-byte unchanged. Captains only — command/side have their own paths.
      let route: CaptainRouteSetup | undefined;
      if (role === "captain") {
        try {
          route = await prepareCaptainRoute({
            backend,
            agentName,
            configuredPermissionMode: permissionMode,
            project: projectName ?? "",
            model,
            stateRoot,
            config,
            deps: {
              routerCredentials: (o) => fetchRouterCredentials(o.project, o.backend, { call: squadrantdCall }),
              writeRouterSettings,
            },
            warn: (m) => console.error(chalk.yellow(`  ⚠ ${m}`)),
          });
        } catch (err) {
          console.error(chalk.red(`  ✘ ${(err as Error).message}`));
          hadFailure = true;
          return;
        }
      }

      const priorRecord = projectName ? readCaptainAddress(stateRoot, projectName) : null;
      const captainPort = isOpencodeCaptain ? await getFreePort() : undefined;
      // #797: the resume id is decided inside agentCmdFactory, where the RESOLVED
      // forceFresh (CLI --fresh AND the auto-fresh new-day/template reasons) is
      // known. Captured here so the persistence callbacks below persist the same
      // id — without this the callbacks would have to re-derive forceFresh.
      let opencodeResumeSessionId: string | undefined;
      // #789: the launch instant bounds opencode session resolution — a session
      // created before this is NOT the captain's own (the repo root holds the
      // developer's sessions too), and it is persisted verbatim so the record
      // reports when the captain was launched, not when it was resolved.
      const launchedAt = new Date().toISOString();

      // #1090: a dev daemon's throwaway project (under its root, never a real path) is pre-trusted right before the captain
      // boots (not only at `dev up` — ~/.claude.json is rewritten by every session).
      const devRoot = isolatedConfigDir();
      if (devRoot && (cwd === devRoot || cwd.startsWith(devRoot + "/"))) {
        try { ensureClaudeTrust(trustSpellings(cwd)); } catch (e) { console.error(chalk.yellow(`  ⚠ could not pre-trust ${cwd}: ${(e as Error).message}`)); }
      }

      // #1065: set when this launch (re)created the workspace — the moment unfinished side sessions auto-resume.
      let created = false;
      try {
        const captainChannelEnabled = shouldWireCaptainChannel(agentName, config);
        const captainSock = resolveCaptainSocketPath(captainChannelEnabled, projectName, workspaceName);
        const launchOpts: LaunchOneOpts = {
          workspaceName,
          ...(projectName ? {
            titles: { workspace: workspaceTitles(projectName, proj), tab: slotTabTitles(projectName, proj) },
            sessionKey: proj?.captainName,
          } : {}),
          role,
          ...(commander ? { roleFile } : {}),
          cwd,
          forceFreshOverride: opts.fresh,
          keepOverride: opts.keep,
          sessionsPath: sessionsPath(),
          legacySessionsPath: legacySessionsPath(),
          templatesDir: TEMPLATES_DIR,
          // #1104: a fresh start waits for the old captain to release this socket before spawning.
          messagingSocketPath: captainSock,
          paneKey: `captain:${projectName}`,
          agentCmdFactory: (forceFresh) => {
            if (captainChannelEnabled) {
              ensureSocksDir();
            }
            // #797: resume only when not fresh — `--fresh` must start a NEW
            // session, not reopen the one it replaced.
            const captainBoot = isOpencodeCaptain
              ? { port: captainPort, sessionId: pickResumeSessionId(priorRecord, "opencode", forceFresh) }
              : undefined;
            opencodeResumeSessionId = captainBoot?.sessionId;
            const agentFresh = resolveAgentFresh(agentName, forceFresh, cwd);
            if (agentFresh && !forceFresh) {
              console.log(chalk.cyan(`  ↻ no ${agentName} session to resume in ${cwd} — starting fresh`));
            }
            // #867: a claude captain resumes its own recorded session, never a side session's (`-c` only when none is recorded).
            const captainResumeId = !agentFresh && agentName === "claude" && role === "captain" && projectName
              ? captainResumeSessionId(projectName, new Set(listSideRecords(stateRoot, projectName).flatMap((r) => (r.sessionId ? [r.sessionId] : []))))
              : undefined;
            const agentCmd = buildAgentCmd(agentName, registry, roleFile, agentFresh || !!captainResumeId,
              route?.permissionMode ?? permissionMode,
              route?.model ?? model,
              TEMPLATES_DIR,
              captainSock,
              resolveCaptainSessionName(agentName, projectName, commander ? "commander" : "captain"),
              thinking,
              captainBoot,
              route?.settingsPath);
            // #1298: a resumed claude keeps its first system prompt unless told not to.
            const baseCmd = (captainResumeId ? withClaudeResume(agentCmd, captainResumeId) + (commander ? " --system-prompt-snapshot off" : "") : agentCmd) + (launchArgPrompt ? ` ${shellQuote(launchArgPrompt)}` : "");
            // #828 P6-C phase 2: gate on + engine=auto-gate + credential present
            // ⇒ launch the opencode captain through the package's opencode
            // adapter instead of the bare command above (decision computed
            // above, where the captain's opencode config is written).
            if (gateDecision?.warn) {
              console.error(chalk.yellow(`  ⚠ gate: ${gateDecision.reason} — launching opencode captain directly (P6-C safety fallback)`));
            }
            const effectiveCmd = gateDecision?.wrap && captainBoot?.port
              ? buildOpencodeGateRunCommand({ port: captainBoot.port, sessionId: captainBoot.sessionId })
              : baseCmd;
            // Routed ⇒ prepend the router env + SQUADRANT_GATE=on so the gate owns
            // PermissionRequest. Empty for native ⇒ command byte-for-byte unchanged.
            const gatePrefix = route && Object.keys(route.env).length > 0
              ? `${renderEnvAssignments(route.env)} `
              : "";
            const cmd = `${roleEnvPrefix(roleConfig?.env)}${gatePrefix}${effectiveCmd}`;
            return captainOpencodeConfigPath
              ? `OPENCODE_CONFIG=${captainOpencodeConfigPath} ${cmd}`
              : cmd;
          },
          initialPrompt: launchArgPrompt ? undefined : initialPrompt,
          runtime,
          pinToTop,
          classifyScreen: agentName === "opencode" ? classifyOpencodeStartupSurface : classifyStartupSurface,
          onFreshReason: (reason) => console.log(chalk.cyan(`  ↻ ${reason}`)),
          onStoppingStale: (name) => console.log(chalk.yellow(`  Closing stale workspace '${name}' for fresh start`)),
          onAlreadyExists: (name) => {
            console.log(chalk.yellow(`  Workspace '${name}' is already open — the session in it was not restarted`));
            if (!projectName || !isOpencodeCaptain) return;
            // #797: an existing workspace is NOT respawned, so the port we
            // allocated above was never bound. Refresh the record from the LIVE
            // server for this captain's directory (matched by its own session id
            // first) — otherwise a stale port survives the relaunch forever.
            const live = discoverLiveOpencodeServer({
              directory: realpathOrSelf(cwd),
              sessionId: priorRecord?.sessionId,
            });
            if (!live) return;
            // #861: `live` can be matched by directory cwd alone, with no
            // sessionId of its own. Falling back to `priorRecord.sessionId`
            // unconditionally pairs a NEW port with the OLD session id —
            // exactly the stale-pairing bug. Safe only when the port is
            // UNCHANGED (nothing suggests the session moved); a changed port
            // with no live sessionId must write NO sessionId at all, leaving
            // it to the daemon's failure-branch heal to resolve.
            const sessionId = live.sessionId ?? (live.port === priorRecord?.port ? priorRecord?.sessionId : undefined);
            // Nothing changed ⇒ leave the record (and its original launchedAt) be.
            if (priorRecord && priorRecord.port === live.port && priorRecord.sessionId === sessionId) return;
            writeCaptainAddress(stateRoot, projectName, {
              agent: "opencode", port: live.port,
              ...(sessionId ? { sessionId } : {}),
              directory: realpathOrSelf(cwd), launchedAt,
            });
          },
          onCreated: (name) => {
            created = true;
            console.log(chalk.green(`  ✔ Workspace '${name}' created`));
            if (!projectName) return;
            if (isOpencodeCaptain && captainPort) {
              // #861: clear any PREVIOUS launch's session id SYNCHRONOUSLY,
              // before the (possibly 60s) resolve below starts. Without this,
              // a cold-start poll that times out left the prior launch's
              // captain.json — old port AND old session id — completely
              // untouched, so deliveries kept silently reaching a session the
              // operator no longer had open. No session id here reads
              // downstream as "not deliverable" until it's resolved, which is
              // the honest outcome — never a silent misroute to the old one.
              writeCaptainAddress(stateRoot, projectName, {
                agent: "opencode", port: captainPort, directory: realpathOrSelf(cwd), launchedAt,
              });
              // #786/#789: the session does not exist until the startup prompt starts
              // a turn (spec §2 test 8), so on a COLD start this waits for it — and
              // only accepts a session CREATED at/after `launchedAt`, so a
              // pre-existing session in the directory is never mistaken for the
              // captain's (the silent misroute). Timeout ⇒ no record ⇒ the daemon
              // reports "not deliverable", never a silent no-box.
              // #797: on a RESUME the session id is already known, so it is
              // persisted immediately (the created-after gate must not reject it).
              void resolveAndPersistOpencodeCaptain({
                stateRoot, project: projectName, port: captainPort, directory: realpathOrSelf(cwd), launchedAt,
                sessionId: opencodeResumeSessionId,
                log: (m) => console.error(chalk.yellow(`  ⚠ ${m}`)),
              }).catch((error) => reportFault({ area: "captains", what: "where an opencode captain listens was not saved, so messages do not reach it", error, project: projectName, first: true }));
            } else if (role === "captain") {
              // Claude (and any other agent): mark the launch so the daemon knows
              // the captain was squadrant-launched.
              writeCaptainAddress(stateRoot, projectName, {
                agent: agentName, directory: realpathOrSelf(cwd), launchedAt,
              });
            }
          },
        };
        if (opts.printCommand) {
          // #1179: the same command, typed by the daemon into the captain's own shell. Mark the launch the
          // way onCreated does for a spawned claude captain.
          const line = captainLaunchLine(launchOpts);
          if (projectName) writeCaptainAddress(stateRoot, projectName, { agent: agentName, directory: realpathOrSelf(cwd), launchedAt });
          console.log(`${LAUNCH_LINE_MARKER}${line}`);
        } else {
          await launchOneWorkspace(launchOpts);
          if (created && role === "captain" && projectName) {
            // #867: a claude captain resumes with `-c` (newest session in its cwd), which research side sessions share.
            // Let the captain register its own session before any side session is reopened in that cwd.
            if (captainSock) await waitForClaudeRegistration(captainSock, SIDE_RESUME_CAPTAIN_WAIT_MS);
            await runSideAutoResume(projectName, (l) => console.log(chalk.cyan(`  ${l}`)));
          }
        }
      } catch (err) {
        console.error(chalk.red(`  ✘ Failed: ${(err as Error).message}`));
        hadFailure = true;
      }
    }

    if (opts.all) {
      // Launch all captains. Command is no longer auto-launched (#42).
      console.log(chalk.bold("\nLaunching all project workspaces\n"));

      for (const [name, proj] of Object.entries(config.projects)) {
        const projPath = resolveHome(proj.path);
        ensureWorkspace(name); // #983: exchange dir; no Obsidian spoke scaffold
        console.log(chalk.bold(`\n  Workspace: ${workspaceTitle(name, proj)} (${name}, ${slotRole(proj)})`));
        await launchOne(workspaceTitle(name, proj), "captain", projPath, config.defaults.permissions?.captain || "auto", true, name);
      }
      console.log("");
    } else if (!project) {
      // No args: interactive multi-select when TTY, error otherwise.
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        console.error(
          chalk.red(
            "\n  ✘ Specify a project name, or pass --all to launch every captain.\n" +
              "    For one-shot Command tasks, use `squadrant command --task <briefing|learnings-review|wiki-aggregate>`.\n",
          ),
        );
        process.exit(1);
      }

      // Interactive: pick captains, then launch in parallel.
      ensureCmuxReady(!!opts.headless);

      const sessions = loadSessions(sessionsPath(), legacySessionsPath());
      const entries: CaptainEntry[] = Object.entries(config.projects).map(([name, proj]) => ({
        projectName: name,
        captainName: workspaceTitle(name, proj),
        lastLaunched: sessions.workspaces[proj.captainName]?.lastLaunched ?? null,
      }));

      const selected = await selectCaptainsInteractive(entries);

      if (selected.length === 0) {
        console.log(chalk.yellow("\n  No captains selected.\n"));
        return;
      }

      console.log(chalk.bold(`\nLaunching ${selected.length} workspace(s) in parallel\n`));

      // Create workspace dirs + launch in parallel (different directories, safe).
      await Promise.all(selected.map(async (name) => {
        const proj = config.projects[name];
        const projPath = resolveHome(proj.path);

        ensureWorkspace(name); // #983: exchange dir; no Obsidian spoke scaffold

        console.log(chalk.bold(`\n  Workspace: ${workspaceTitle(name, proj)} (${name}, ${slotRole(proj)})`));
        await launchOne(workspaceTitle(name, proj), "captain", projPath, config.defaults.permissions?.captain || "auto", true, name);
      }));

      console.log("");
    } else {
      // Launch the workspace of a project
      if (!config.projects[project]) {
        console.error(
          chalk.red(
            `\n  ✘ Project '${project}' not found. Run 'squadrant projects list' to see registered projects.\n`,
          ),
        );
        process.exit(1);
      }

      const proj = config.projects[project];
      const projPath = resolveHome(proj.path);

      ensureWorkspace(project); // #983: exchange dir; no Obsidian spoke scaffold

      console.log(
        chalk.bold(
          `\nLaunching the workspace of '${project}' (${workspaceTitle(project, proj)}) with its ${slotRole(proj)}\n`,
        ),
      );
      await launchOne(workspaceTitle(project, proj), "captain", projPath, config.defaults.permissions?.captain || "auto", true, project);
    }

    // #520: surface a real launch failure (e.g. cmux spawn error) as a non-zero
    // exit so the daemon's execFile-based caller can tell launch didn't work,
    // instead of silently exiting 0 while ensureCaptainAlive polls to a timeout.
    if (hadFailure) process.exitCode = 1;
  });

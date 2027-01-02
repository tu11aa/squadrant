import { Command } from "commander";
import fs from "node:fs";
import path from "node:path";
import chalk from "chalk";
import { loadConfig, runtimeDir, stateRoot, taskCaptainSessionName, type SquadrantConfig } from "@squadrant/shared";
import { createCmuxDriver, RuntimeRegistry } from "@squadrant/workspaces";
import type { PaneRef, PanePlacement } from "@squadrant/workspaces";
import {
  createClaudeDriver,
  createCodexDriver,
  createGeminiDriver,
  createOpencodeDriver,
  CapabilityRegistry,
} from "@squadrant/agents";
import { resolveCaptainWorkspace, sendFirstTurnWhenReady } from "@squadrant/workspaces";
import { resolveTextInput } from "@squadrant/shared";
import { captainRunsOn, type RunsOn } from "../lib/captain-model.js";
import { claudeSessionRuns } from "../lib/planner-host.js";
import { watchClaudeSideBoot } from "../lib/first-turn-peer.js";
import { withSessionDelivery } from "../lib/session-delivery-factory.js";
import {
  buildSideFirstTurn,
  spawnedText,
  runSideSpawn as coreRunSideSpawn,
  runSideSend as coreRunSideSend,
  runSideList as coreRunSideList,
  runSideClose as coreRunSideClose,
  runSideResume as coreRunSideResume,
  runSideDone as coreRunSideDone,
  isOpenCaptain,
  readSideRecord,
  listSideRecords,
  sideListRows,
  openCaptainName,
  sidesToResume,
  markSideAutoResumed,
  type SideRecord,
  type SideSessionLaunch,
  type SideSpawnDeps,
  type SideSpawnInput,
  type SessionDelivery,
} from "@squadrant/core";

export { buildSideFirstTurn, type SideSpawnInput };

const TEMPLATES_DIR = path.join(runtimeDir(), "templates");

/**
 * CLI-edge deps for one side session — shared by spawn and resume so a resume launches exactly like a spawn (#1065).
 * `withoutTask` (#1317): a captain that holds no task has a role text of its own. `runsOn` (t73): the model of the
 * operator's own session, in place of the configured one. `model`: what it is launched on.
 */
export function sideDeps(project: string, agentName: string, role: string, topic: string, name?: string, o: { withoutTask?: boolean; runsOn?: RunsOn } = {}): { config: SquadrantConfig; deps: SideSpawnDeps; model?: string } {
  const config = loadConfig();
  if (!config.projects[project]) {
    throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);
  }
  const runtime = new RuntimeRegistry({ cmux: createCmuxDriver() }).forProject(project, config);
  const agents = new CapabilityRegistry({
    claude: createClaudeDriver(),
    codex: createCodexDriver(),
    gemini: createGeminiDriver(),
    opencode: createOpencodeDriver(),
  });
  const agent = agents.get(agentName);
  if (!agent) {
    throw new Error(`Unknown agent '${agentName}'. Known: claude, codex, gemini, opencode.`);
  }

  // #1298: a captain runs as what it is, with that role's own model.
  const captain = role === "captain";
  const sideRole = config.defaults.roles?.[captain ? "captain" : "side"];
  const sideModel = o.runsOn?.model ?? sideRole?.model ?? (captain ? config.defaults.models?.captain : undefined);
  const sideThinking = o.runsOn?.thinking ?? sideRole?.thinking;
  const promptFile = path.join(
    TEMPLATES_DIR,
    `${captain && !o.withoutTask ? "task-captain" : `side.${role}`}.${agent.templateSuffix}.md`,
  );

  const agentCmdFactory = (spawnCwd: string, init?: { initPromptFile: string }, messagingSocketPath?: string, session?: SideSessionLaunch) =>
    agent.buildCommand({
      prompt: topic,
      workdir: spawnCwd,
      role: captain ? "captain" : "side",
      ...(captain ? { freshSystemPrompt: true } : {}),
      ...(captain && name ? { sessionName: taskCaptainSessionName(project, name) } : {}),
      promptFile: fs.existsSync(promptFile) ? promptFile : undefined,
      interactive: true,
      ...(init ? { initPromptFile: init.initPromptFile } : {}),
      ...(messagingSocketPath ? { messagingSocketPath } : {}),
      ...(session ? (session.kind === "resume" ? { resumeSessionId: session.id } : { sessionId: session.id }) : {}),
      permissionMode: (captain ? config.defaults.permissions?.captain : config.defaults.permissions?.crew) || "auto",
      ...(sideModel ? { model: sideModel } : {}),
      ...(sideThinking ? { thinking: sideThinking } : {}),
    });

  const sendFirstTurn = (pane: PaneRef, firstTurn: string, preLaunchScreen: string) =>
    sendFirstTurnWhenReady(runtime, pane, firstTurn, preLaunchScreen);

  // Claude takes the first turn as a launch-time init prompt; other agents keep the pane path.
  const watchBoot = agentName === "claude" ? (pane: PaneRef) => watchClaudeSideBoot(runtime, pane) : undefined;

  return { config, ...(sideModel ? { model: sideModel } : {}), deps: { runtime, agentCmdFactory, sendFirstTurn, agentRuns: claudeSessionRuns, ...(watchBoot ? { watchBoot } : {}) } };
}

export async function runSideSpawn(input: SideSpawnInput): Promise<PaneRef & { warning?: string }> {
  const cfg = loadConfig();
  const agentName = input.agent ?? cfg.defaults.roles?.side?.agent ?? "claude";
  const { config, deps } = sideDeps(input.project, agentName, input.role, input.topic);
  return coreRunSideSpawn({ ...input, agent: agentName }, config, deps);
}

/** #1317: a new tab with a captain that holds no task; `brief` is what it starts from. */
export async function runCaptainOpen(project: string, brief: string | undefined, name?: string): Promise<PaneRef & { warning?: string }> {
  const agent = loadConfig().defaults.roles?.captain?.agent ?? "claude";
  if (agent !== "claude") throw new Error(`a captain without a task needs an agent whose session can be reopened; '${agent}' cannot (set defaults.roles.captain.agent to claude)`);
  const called = openCaptainName(stateRoot(), project, name);
  const topic = brief?.trim() || "The operator opened you without a topic. Say in one line that you are ready, and wait for them.";
  const { config, deps } = sideDeps(project, agent, "captain", topic, called, { withoutTask: true });
  return coreRunSideSpawn({ project, topic, role: "captain", name: called, agent, withoutTask: true }, config, deps);
}

/** `side resume` (#1065): reopen an unfinished side session with its recorded agent session. */
export async function runSideResume(project: string, name: string): Promise<PaneRef> {
  const rec = readSideRecord(stateRoot(), project, name);
  // No record: core refuses with the right message; the deps only need a valid agent.
  const runsOn = rec?.joined && captainRunsOn(rec.sessionId, rec.cwd);
  const { config, deps } = sideDeps(project, rec?.agent ?? "claude", rec?.role ?? "research", rec?.topic ?? "", name, { withoutTask: isOpenCaptain(rec), ...(runsOn ? { runsOn } : {}) });
  return coreRunSideResume({ project, name }, config, deps);
}

/** `side done` (#1065): mark finished without a handoff, so it never auto-resumes. */
export function runSideDone(project: string, name: string): SideRecord {
  return coreRunSideDone(project, name);
}

/**
 * #1065: `squadrant launch <project>` (re)created the captain workspace — resume every
 * unfinished side session whose agent is not running, once: not again until the operator
 * has typed in it. Opt out with `defaults.sideAutoResume: false`. One failure never stops the others.
 */
export async function runSideAutoResume(project: string, log: (line: string) => void): Promise<void> {
  if (loadConfig().defaults.sideAutoResume === false) return;
  // #1298: a session that holds a task is reopened from its task, not here.
  const records = listSideRecords(stateRoot(), project).filter((r) => !r.plannerTask);
  const open = records.filter((r) => r.state === "open");
  if (open.length === 0) return;
  const tabs = new Set((await runSideList(project).catch(() => /* harmless: no runtime, so no tab is known */ [])).map((s) => s.name));
  const running = new Set(open.filter((r) => r.sessionId && claudeSessionRuns(r.sessionId)).map((r) => r.name));
  for (const r of open.filter((x) => !tabs.has(x.name) && !x.sessionId)) {
    log(`side '${r.name}' is unfinished but its agent '${r.agent}' cannot be resumed — 'squadrant side done ${project} ${r.name}' to drop it`);
  }
  for (const r of sidesToResume(records, running)) {
    if (r.autoResumedAt) {
      log(`side '${r.name}' is unfinished and was already resumed once — 'squadrant side resume ${project} ${r.name}' to reopen it, or 'squadrant side done ${project} ${r.name}' to finish it`);
      continue;
    }
    try {
      const pane = await runSideResume(project, r.name);
      markSideAutoResumed(stateRoot(), project, r.name);
      log(`✔ resumed side session '${pane.title}' (${r.role})`);
    } catch (e) {
      log(`✘ side '${r.name}' not resumed: ${(e as Error).message}`);
    }
  }
}

/** `side list` lines: live tabs and unfinished sessions; `all` adds finished ones. */
export async function sideListLines(project: string, all = false): Promise<string[]> {
  // No live captain workspace ⇒ no live tabs, but the records still list (that is when they matter).
  const live = await runSideList(project).catch(() => /* harmless: no runtime, so no tab is known */ []);
  return sideListRows(listSideRecords(stateRoot(), project).filter((r) => !r.plannerTask), live, all).map((r) => {
    const where = r.live ? `live (${r.surfaceId})` : "no tab";
    const state = r.state === "finished" ? `finished (${r.record?.finishedBy ?? "done"})` : r.state;
    const meta = r.record ? `  ${r.record.role} · ${r.record.agent}${r.record.sessionId ? ` · session ${r.record.sessionId.slice(0, 8)}` : ""}` : "";
    return `  ${r.name.padEnd(16)} ${state.padEnd(18)} ${where}${meta}`;
  });
}

export async function runSideSend(
  project: string,
  name: string,
  message: string,
): Promise<SessionDelivery> {
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  // #1246: only a claude side session has the in-session module.
  const plugin = readSideRecord(stateRoot(), project, name)?.agent === "claude"
    ? { target: { role: "side" as const, project, name }, label: `side ${project}/${name}` }
    : undefined;
  return withSessionDelivery(runtime, (delivery) => coreRunSideSend(runtime, workspaceId, project, name, message, delivery), plugin);
}

export async function runSideList(
  project: string,
): Promise<Array<{ name: string; surfaceId: string }>> {
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  return coreRunSideList(runtime, workspaceId, project);
}

export async function runSideClose(project: string, name: string): Promise<void> {
  const config = loadConfig();
  const proj = config.projects[project];
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  await coreRunSideClose(
    runtime,
    workspaceId,
    project,
    name,
    proj?.path,
    config.defaults.worktreeDir ?? ".worktrees",
  );
}

export const sideCommand = new Command("side").description(
  "Spawn and manage side-sessions (research/debug) — fresh-context tabs off the daemon lifecycle",
);

sideCommand
  .command("spawn")
  .description(
    "Spawn a fresh-context side-session tab for research or debug (--role required)",
  )
  .argument("<project>", "Project name (must be registered)")
  .argument("[topic]", "Topic or question for the session (omit with --topic-file)")
  .requiredOption("--role <role>", "Session role: research | debug")
  .option("--name <name>", "Session name (default: auto-generated side-N)")
  .option(
    "--direction <dir>",
    "Placement: tab (default) or split direction (right|left|up|down)",
    "tab",
  )
  .option("--agent <name>", "Agent CLI to use (claude|opencode)", "claude")
  .option("--topic-file <path>", "Read topic from file instead of positional arg ('-' for stdin)")
  .action(
    async (
      project: string,
      topic: string | undefined,
      opts: { role: string; name?: string; direction: PanePlacement; agent: string; topicFile?: string },
    ) => {
      try {
        const resolvedTopic = await resolveTextInput({
          positional: topic,
          filePath: opts.topicFile,
          label: "topic",
        });
        const pane = await runSideSpawn({
          project,
          topic: resolvedTopic,
          role: opts.role,
          name: opts.name,
          direction: opts.direction,
          agent: opts.agent,
        });
        console.log(chalk.green(spawnedText("Side session", pane)));
      } catch (err) {
        console.error(chalk.red((err as Error).message));
        process.exit(1);
      }
    },
  );

sideCommand
  .command("list")
  .description("List side-sessions: live tabs and unfinished (open) sessions; --all adds finished ones")
  .argument("<project>", "Project name")
  .option("--all", "Include finished side-sessions")
  .action(async (project: string, opts: { all?: boolean }) => {
    try {
      const lines = await sideListLines(project, opts.all);
      if (lines.length === 0) {
        console.log(chalk.yellow(`No ${opts.all ? "" : "live or unfinished "}side-sessions for ${project}.`));
        return;
      }
      for (const l of lines) console.log(l);
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

sideCommand
  .command("send")
  .description("Send a follow-up message to an existing side-session")
  .argument("<project>", "Project name")
  .argument("<name>", "Session name (e.g. side-1)")
  .argument("[message]", "Message to send (omit with --message-file)")
  .option("--message-file <path>", "Read message from file ('-' for stdin)")
  .action(
    async (
      project: string,
      name: string,
      message: string | undefined,
      opts: { messageFile?: string },
    ) => {
      try {
        const resolvedMessage = await resolveTextInput({
          positional: message,
          filePath: opts.messageFile,
          label: "message",
        });
        const r = await runSideSend(project, name, resolvedMessage);
        console.log(chalk.green(`✔ Sent to ${project}:${name} (${r.detail})`));
      } catch (err) {
        console.error(chalk.red((err as Error).message));
        process.exit(1);
      }
    },
  );

sideCommand
  .command("resume")
  .description("Reopen an unfinished side-session in a new tab with its recorded session (claude --resume)")
  .argument("<project>", "Project name")
  .argument("<name>", "Session name")
  .action(async (project: string, name: string) => {
    try {
      const pane = await runSideResume(project, name);
      console.log(chalk.green(`✔ Side session '${pane.title}' resumed (${pane.surfaceId})`));
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

sideCommand
  .command("done")
  .description("Mark a side-session finished without a handoff, so it is never auto-resumed (its tab, if any, stays)")
  .argument("<project>", "Project name")
  .argument("<name>", "Session name")
  .action((project: string, name: string) => {
    try {
      const rec = runSideDone(project, name);
      console.log(chalk.green(`✔ Side session '${name}' finished (${rec.finishedBy})`));
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

sideCommand
  .command("close")
  .description("Close a side-session (closes its tab and marks it finished)")
  .argument("<project>", "Project name")
  .argument("<name>", "Session name")
  .action(async (project: string, name: string) => {
    try {
      await runSideClose(project, name);
      console.log(chalk.green(`✔ Closed ${project}:${name}`));
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

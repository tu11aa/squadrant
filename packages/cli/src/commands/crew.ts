import { Command } from "commander";
import chalk from "chalk";
import { loadConfig, loadProjectOverride, resolveContextBudget, resolveTextInput, stateRoot, resolveControlChannelMode, parseThinkingLevel, THINKING_LEVELS, isBackendMode, moduleGuard, toolMarksDir } from "@squadrant/shared";
import type { PanePlacement, BackendMode, PaneRef } from "@squadrant/shared";
import { createCmuxDriver, RuntimeRegistry, resolveCaptainWorkspace, sendFirstTurnWhenReady, confirmedSendToPane, paneHasOpenModal, readModalOptions, getFreePort, globalClaudeHooksInstalled, globalReadHookSignals } from "@squadrant/workspaces";
import { CapabilityRegistry, createClaudeDriver, createCodexDriver, createGeminiDriver, createOpencodeDriver, OpencodeHttpChannel, ClaudePeerChannel, movedSession, readClaudeStatus, writeLine, ensureClaudeApiKeyApproved, type EnsureApprovedResult } from "@squadrant/agents";
import { connect as netConnect } from "node:net";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  runCrewSpawn as coreRunCrewSpawn,
  runCrewResume as coreRunCrewResume,
  runCrewSend as coreRunCrewSend,
  crewSendLine,
  spawnedText,
  type SendDelivery,
  runCrewRead as coreRunCrewRead,
  runCrewClose as coreRunCrewClose,
  runCrewList as coreRunCrewList,
  formatContext,
  meterTask,
  runCrewAnswer as coreRunCrewAnswer,
  buildRouterCredentialsRequest,
  FIRST_TURN_PLUGIN_WAIT_MS,
  readMailboxEntry,
  fullEntryText,
  findCrewTask,
  sessionName,
  taskTitle,
  keepHookEntry,
  type CrewSpawnInput,
  type ResolvedAgent,
  type CrewAnswerResult,
  type RouterCredentials,
} from "@squadrant/core";
import type { PlannerTask, TaskRecord } from "@squadrant/shared";
import { buildDispatchRequest, buildStatusRequest, squadrantdCall, sendCodexFirstTurn, resolveApproveTarget } from "./crew-control.js";
import { sendClaudeFirstTurnViaPeer, watchClaudeCrewBoot } from "../lib/first-turn-peer.js";
import { ensureStateRootTrust } from "../lib/claude-trust.js";
import { createCliReceiptListener } from "../lib/captain-channel-factory.js";
import { pluginSubmitOrType, pluginSubmitViaDaemon } from "../lib/plugin-submit.js";
import { tailLines } from "./crew-output.js";
import { checkCrewSend, crewTokens } from "../lib/crew-context-hint.js";
import { requestCrewCompact, cancelCrewCompact, crewCompactCancelLine, waitForCrewCompact } from "../lib/crew-compact.js";
import { writePerCrewSettingsLocal, writePerCrewOpencodeConfig, writeRouterSettings, readGlobalOpencodeModel } from "../lib/per-crew-settings.js";
import { crewHookCmd } from "../lib/hook-command.js";
import { isBlockedFallback, anthropicFallbackMessage } from "../lib/model-guard.js";
import { commandExists } from "./doctor.js";
import { claudeSessionRuns } from "../lib/planner-host.js";
import { commanderOn, plannerActor, plannerBrief, notePlannerClosing, waitForPlannerClosing, PLANNER_INTERNAL_ENV } from "../lib/planner-client.js";

export type { CrewSpawnInput };

// ─── thin wrappers ────────────────────────────────────────────────────────────
// Each function constructs CLI-edge deps (concrete drivers, daemon closures,
// settings writers) and delegates the orchestration algorithm to @squadrant/core.

/** U3 CLI edge: fetch router credentials from the daemon that owns the shim,
 *  and — for `direct` (where the real upstream key rides in ANTHROPIC_API_KEY) —
 *  reconcile it into `~/.claude.json`'s approved list first (#775 precondition 3).
 *  A `proxy` spawn carries only the daemon-minted token, so there is no key to
 *  pre-approve. */
export async function fetchRouterCredentials(
  project: string,
  backend: "direct" | "proxy",
  deps: {
    call: (req: unknown) => Promise<unknown>;
    approveKey?: (key: string, opts: { log: (m: string) => void }) => EnsureApprovedResult;
    log?: (m: string) => void;
    warn?: (m: string) => void;
  },
): Promise<RouterCredentials> {
  const log = deps.log ?? ((m: string) => console.log(chalk.dim(m)));
  const warn = deps.warn ?? ((m: string) => console.error(chalk.yellow(m)));
  const creds = (await deps.call(buildRouterCredentialsRequest(project, backend))) as RouterCredentials;
  if (creds.backend === "direct" && creds.apiKey) {
    const approve = deps.approveKey ?? ensureClaudeApiKeyApproved;
    const result = approve(creds.apiKey, { log });
    if (!result.changed && result.reason) {
      // Precondition 3 requires a VISIBLE surface, not a silent skip: an
      // unapproved key makes claude report "Not logged in" (or prompt).
      warn(
        `claude: routed key pre-approval skipped — ${result.reason}. If claude reports "Not logged in", approve the key in ~/.claude.json`,
      );
    }
  }
  return creds;
}

/** #1298: a task's crew carries the task id in its name, so its tab and its session say which task it is. */
export const crewNameFor = (t: Pick<PlannerTask, "id" | "title">, given?: string): string =>
  !given ? sessionName(t.id, t.title) : given === t.id || given.startsWith(`${t.id}-`) ? given : `${t.id}-${given}`;

/** The hooks of a claude crew in its working folder. */
export function writeCrewHooks(cwd: string): string {
  const globalHooks = globalClaudeHooksInstalled();
  return writePerCrewSettingsLocal({ projectCwd: cwd, hookCmd: crewHookCmd(), globalHooks, globalReadSignals: globalHooks && globalReadHookSignals(), moduleGuard: moduleGuard(toolMarksDir()) });
}

/** `opts.originProject` (#1195): a cross-project dispatch records the crew's task
 *  under the origin so its outcome reports back there; the result carries that record. */
export async function runCrewSpawn(
  input: CrewSpawnInput,
  opts: { originProject?: string; plannerTask?: string; step?: string; title?: string } = {},
): Promise<{ title?: string; surfaceId: string; workspaceId: string; task?: TaskRecord; warning?: string }> {
  if (!commanderOn(input.project)) {
    if (opts.plannerTask || opts.step) throw new Error(`task records need the commander; it is off for ${input.project}`);
    return spawnCrew(input, opts);
  }
  // #1298: the task is on record before anything is opened; a crew that a captain starts is a child of its task.
  const by = plannerActor("cli");
  const parent = by.role === "captain" ? by.task : undefined;
  const internal = !!process.env[PLANNER_INTERNAL_ENV];
  const t = (await squadrantdCall({
    kind: "planner-crew-starting", project: input.project, by, text: input.task, internal,
    // A brief seldom starts with a title; the name the captain gave says more.
    title: opts.title ?? (input.name && !/^crew-\d+$/.test(input.name) ? input.name.replace(/[-_]+/g, " ") : taskTitle(input.task)),
    ...(opts.plannerTask ? { task: opts.plannerTask } : {}), ...(parent && !opts.plannerTask ? { parent } : {}), ...(opts.step ? { step: opts.step } : {}),
  })) as PlannerTask;
  // The daemon passes the whole brief; a crew started by hand gets its goal line here.
  const { brief, base } = await plannerBrief(input.project, t.id);
  try {
    const pane = await spawnCrew({ ...input, ...(base ? { base } : {}), name: crewNameFor(t, input.name), task: internal ? input.task : brief, taskFile: undefined, ...(internal ? { reuseWorktree: true } : {}) }, { ...opts, plannerTask: t.id });
    // A crew without its task is a failed start: the card says so at once.
    if (!internal) await squadrantdCall(pane.warning
      ? { kind: "planner-start-failed", project: input.project, task: t.id, reason: pane.warning }
      : { kind: "planner-start-ok", project: input.project, task: t.id });
    return pane;
  } catch (e) {
    if (!internal) await squadrantdCall({ kind: "planner-start-failed", project: input.project, task: t.id, reason: (e as Error).message }).catch(() => { /* harmless: the failure itself is thrown below */ });
    throw e;
  }
}

async function spawnCrew(
  input: CrewSpawnInput,
  opts: { originProject?: string; plannerTask?: string },
): Promise<{ title?: string; surfaceId: string; workspaceId: string; task?: TaskRecord; warning?: string }> {
  // #1138: claude would open on a folder-trust dialog for the per-task --add-dir brief folder.
  try { ensureStateRootTrust(); } catch (e) { console.error(chalk.yellow(`claude: could not pre-trust the squadrant state dir — ${(e as Error).message}`)); }
  const config = loadConfig();
  const runtime = new RuntimeRegistry({ cmux: createCmuxDriver() }).forProject(input.project, config);
  const agents = new CapabilityRegistry({
    claude: createClaudeDriver(),
    codex: createCodexDriver(),
    gemini: createGeminiDriver(),
    opencode: createOpencodeDriver(),
  });
  let dispatched: TaskRecord | undefined;
  const spawned = coreRunCrewSpawn(input, config, {
    runtime,
    // AgentDriver satisfies ResolvedAgent structurally; `role: any` in ResolvedAgent
    // bridges the Role vs string gap — only "crew" is ever passed at call sites.
    resolveAgent: (name) => (agents.get(name) as unknown as ResolvedAgent) ?? null,
    routerCredentials: (o) => fetchRouterCredentials(o.project, o.backend, { call: squadrantdCall }),
    dispatchCrew: async (o) => {
      const req = buildDispatchRequest({ ...o, ...(opts.originProject ? { originProject: opts.originProject } : {}), ...(opts.plannerTask ? { plannerTask: opts.plannerTask } : {}) });
      dispatched = (await squadrantdCall(req)) as TaskRecord;
      return dispatched;
    },
    writeSettingsLocal: writeCrewHooks,
    writeOpencodeConfig: writePerCrewOpencodeConfig,
    writeRouterSettings,
    sendFirstTurn: (pane, firstTurn, preLaunchScreen, opts) =>
      sendFirstTurnWhenReady(runtime, pane, firstTurn, preLaunchScreen, opts),
    // #917: claude crews get their first turn over the peer socket when the
    // claude control channel is `on`; anything else keeps the pane path.
    ...(resolveControlChannelMode(config.defaults.controlChannel, "claude") === "on"
      ? {
          sendFirstTurnPeer: (o: { pane: PaneRef; taskId: string; project: string; messagingSocketPath: string; message: string }) =>
            sendClaudeFirstTurnViaPeer(runtime, o, async () =>
              (await squadrantdCall(buildStatusRequest(o.project, o.taskId)).catch(() => /* harmless: asked again until the time is up */ undefined)) as TaskRecord | undefined),
        }
      : {}),
    // #1246: before the pane, the crew's in-session module (waits for it to say hello).
    sendFirstTurnPlugin: (o: { taskId: string; project: string; name: string; message: string }) =>
      pluginSubmitViaDaemon(squadrantdCall, { role: "crew", taskId: o.taskId }, o.message, `${o.project}:${o.name}`, FIRST_TURN_PLUGIN_WAIT_MS),
    watchClaudeBoot: (o) => watchClaudeCrewBoot(runtime, o),
    getFreePort,
    sendCodexFirstTurn,
    // #466: wire delivery confirmation so the daemon stamps firstTurnConfirmedAt.
    emitEvent: async (p, event) => { await squadrantdCall({ kind: "event", project: p, event }); },
    // #745: check the daemon's hook-confirmed state before reporting a false
    // "first turn not delivered" — swallow errors (offline/unreachable daemon)
    // so this optional check never itself breaks the spawn.
    getTaskRecord: async (p, id) =>
      (await squadrantdCall(buildStatusRequest(p, id)).catch(() => /* harmless: asked again until the time is up */ undefined)) as TaskRecord | undefined,
    isAgentInstalled: (name) => commandExists(name),
    onRouteSkipped: (route, fallback) =>
      console.log(
        chalk.dim(`routed: tier=${route.tier} → ${route.agent} (not installed) → ${fallback}`),
      ),
    onRouted: (route) =>
      console.log(
        chalk.dim(
          `routed: tier=${route.tier} → ${route.agent}${route.model ? `/${route.model}` : ""} (rule: "${route.matchedRule}")`,
        ),
      ),
    onBaseResolved: (base) => console.log(chalk.dim(`base: ${base}`)),
    // #627 item B: warn (don't block) when a fallback crew silently resolves to
    // an Anthropic model — less catastrophic than a captain on the same path,
    // and more often intentional, so it just needs to be visible.
    onBackendResolved: ({ backend }) => {
      if (backend !== "native") console.log(chalk.dim(`backend: ${backend}`));
    },
    onModelResolved: ({ agentName, model }) => {
      const effectiveModel = model ?? (agentName === "opencode" ? readGlobalOpencodeModel() : undefined);
      if (isBlockedFallback(agentName, effectiveModel)) {
        console.error(
          chalk.yellow(
            `  ⚠ ${anthropicFallbackMessage(agentName, effectiveModel!)} (crew — not blocked; pass --model to pin a different provider)`,
          ),
        );
      }
    },
  });
  const pane = await spawned.catch(async (e: Error) => {
    // #1298: a crew that never opened must not read as one that is starting, or its task could never be retried.
    if (opts.plannerTask && dispatched) await squadrantdCall({ kind: "event", project: input.project, event: { type: "task.failed", id: dispatched.id, error: e.message } }).catch(() => { /* harmless: the failure itself is thrown below */ });
    throw e;
  });
  return { ...pane, ...(dispatched ? { task: dispatched } : {}) };
}

/** `crew resume` (#1064): reopen a closed crew (same task, same claude session) in a new tab. */
export async function runCrewResume(
  project: string,
  target: string,
  opts: { message?: string } = {},
): Promise<{ title: string; surfaceId: string; task: TaskRecord; state: "awaiting-input" | "working" }> {
  // #1138: the resumed session keeps the per-task --add-dir brief folder, like spawn.
  try { ensureStateRootTrust(); } catch (e) { console.error(chalk.yellow(`claude: could not pre-trust the squadrant state dir — ${(e as Error).message}`)); }
  const config = loadConfig();
  const runtime = new RuntimeRegistry({ cmux: createCmuxDriver() }).forProject(project, config);
  const agents = new CapabilityRegistry({ claude: createClaudeDriver() });
  const { pane, task, state } = await coreRunCrewResume({ project, target, ...(opts.message ? { message: opts.message } : {}) }, config, {
    runtime,
    resolveAgent: (name) => (agents.get(name) as unknown as ResolvedAgent) ?? null,
    listTasks: async (p) => (await squadrantdCall({ kind: "list", project: p })) as TaskRecord[],
    emitEvent: async (p, event) => {
      await squadrantdCall({ kind: "event", project: p, event });
      // Before the launch: stopped after it, a crew would be at work while its card still says done.
      if (opts.message && event.type === "task.reopened") await noteCaptainSent(p, event.id, opts.message);
    },
    writeSettingsLocal: writeCrewHooks,
    writeRouterSettings,
    routerCredentials: (o) => fetchRouterCredentials(o.project, o.backend, { call: squadrantdCall }),
    watchClaudeBoot: (o) => watchClaudeCrewBoot(runtime, o),
    agentRuns: claudeSessionRuns,
    waitForClosing: (taskId) => waitForPlannerClosing(project, taskId),
  });
  return { title: pane.title, surfaceId: pane.surfaceId, task, state };
}

export const crewResumedLine = (r: { title: string; surfaceId: string; task: TaskRecord; state: string }): string =>
  `✔ Crew '${r.title}' resumed (${r.surfaceId}) — task ${r.task.id.slice(0, 8)} reopened to ${r.state}`;

/** t120: a request about a codex crew. An older daemon has none of them: reduce.ts's exact text. */
async function codexCall(req: { kind: "codex-asks" | "codex-say"; taskId: string; text?: string }, opts?: { timeoutMs: number }): Promise<unknown> {
  return squadrantdCall(req, opts).catch((e: Error) => {
    throw e.message === "unhandled request kind" ? new Error("the daemon that runs is older and cannot pass a message to codex; restart it with 'squadrant heal daemon'") : e;
  });
}

export async function runCrewSend(project: string, name: string, message: string, opts?: { force?: boolean }): Promise<{ reopened: boolean; stateWarning?: string; delivery?: SendDelivery }> {
  // #1051: a compact queued/running on this crew goes first; the message lands after it.
  await waitForCrewCompact(project, name, { call: squadrantdCall, log: (m) => console.error(chalk.dim(m)) });
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  const cfg = loadConfig();
  // #667 slice 2: the channel needs the crew's opencode port, which the daemon
  // already persists on the TaskRecord (rec.serverPort). Resolved lazily so the
  // off path does no work at all.
  let tasks: TaskRecord[] = [];

  const receipts = createCliReceiptListener();
  await receipts.start();

  const controlChannels = [
    new OpencodeHttpChannel({
      portFor: (taskId) => tasks.find((t) => t.id === taskId)?.serverPort,
      // #787: scope resolution to the crew's own worktree (TaskRecord.cwd).
      // opencode's GET /session is project-scoped, so without this the channel
      // can target a newer sibling crew's / the captain's session.
      directoryFor: (taskId) => tasks.find((t) => t.id === taskId)?.cwd,
      // #789: opencode creates sessions lazily, so a reused worktree dir can hold
      // a prior crew's session. Gate on the crew's createdAt so a stale session
      // the live TUI is not showing is never selected.
      createdAfterFor: (taskId) => tasks.find((t) => t.id === taskId)?.createdAt,
      log: (m) => console.error(chalk.dim(m)),
    }),
    new ClaudePeerChannel({
      socketPathFor: (taskId) => tasks.find((t) => t.id === taskId)?.messagingSocketPath,
      sessionIdFor: (taskId) => tasks.find((t) => t.id === taskId)?.sessionId,
      statusFor: (taskId) => readClaudeStatus(tasks.find((t) => t.id === taskId)),
      movedTo: movedSession,
      wire: (p, e) => writeLine(p, e, { connect: (path) => netConnect(path) }),
      receipts,
      newMsgId: () => randomUUID(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (m) => console.error(chalk.dim(m)),
    }),
  ];

  try {
    const sentAt = Date.now();
    const sent = await coreRunCrewSend(project, name, message, runtime, workspaceId, {
      listTasks: async (p) => {
        tasks = (await squadrantdCall({ kind: "list", project: p })) as TaskRecord[];
        return tasks;
      },
      emitEvent: async (p, event) => { await squadrantdCall({ kind: "event", project: p, event }); },
      sendToPane: (pane, msg) => confirmedSendToPane(runtime, pane, msg),
      isBlockedByModal: (pane) => paneHasOpenModal(runtime, pane),
      controlChannels,
      controlChannelMode: (agent) => resolveControlChannelMode(cfg.defaults.controlChannel, agent),
      onChannelLog: (m) => console.error(chalk.dim(m)),
      pluginSubmit: (target, text, label) => pluginSubmitOrType(squadrantdCall, target, text, label),
      codex: {
        asks: async (taskId) => ((await codexCall({ kind: "codex-asks", taskId })) as { asks: boolean }).asks,
        // Codex may have to start and attach the crew's thread first.
        say: async (taskId, text) => { await codexCall({ kind: "codex-say", taskId, text }, { timeoutMs: 30_000 }); },
      },
    }, opts);
    await noteCaptainSent(project, name, message, sentAt);
    return sent;
  } finally {
    receipts.stop();
  }
}

/** The crew's task record must not take the answer that is about to be typed into its dialog for the operator's. */
async function noteCrewAnswer(project: string, name: string): Promise<void> {
  if (!commanderOn(project)) return;
  const tasks = (await squadrantdCall({ kind: "list", project }).catch(() => /* harmless: without the daemon the tabs are all that is known */ [])) as TaskRecord[];
  const task = tasks.find((t) => t.id === name) ?? findCrewTask(tasks, name);
  if (!task) return;
  keepHookEntry(stateRoot(), { project, crewTaskId: task.id, kind: "carried", at: Date.now() });
  await squadrantdCall({ kind: "planner-inbox" }).catch(() => { /* harmless: the entry is on disk, and the daemon looks by itself */ });
}

/** #1298: the crew's task record learns that its captain answered (or sent work back). Kept on disk first: a daemon that is down gets it later. */
export async function noteCaptainSent(project: string, nameOrId: string, text: string, sentAt = Date.now(), call: (req: unknown) => Promise<unknown> = squadrantdCall): Promise<void> {
  if (process.env[PLANNER_INTERNAL_ENV] || !commanderOn(project)) return;
  const tasks = (await call({ kind: "list", project }).catch(() => /* harmless: undefined is told to the captain below */ undefined)) as TaskRecord[] | undefined;
  const task = tasks && (tasks.find((t) => t.id === nameOrId) ?? findCrewTask(tasks, nameOrId));
  if (tasks && !task) return;
  keepHookEntry(stateRoot(), { project, ...(task ? { crewTaskId: task.id } : { crew: nameOrId }), kind: "sent", text, by: plannerActor("cli"), at: sentAt });
  await call({ kind: "planner-inbox" }).catch(() => console.error(chalk.yellow("⚠ the daemon does not answer; the task record is updated when it is back")));
}

export async function runCrewRead(project: string, name: string): Promise<string> {
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  return coreRunCrewRead(project, name, runtime, workspaceId);
}

export async function runCrewClose(project: string, name: string, opts?: { force?: boolean; keepWorktree?: boolean }): Promise<void> {
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  if (commanderOn(project)) {
    const tasks = (await squadrantdCall({ kind: "list", project }).catch(() => /* harmless: without the daemon the tabs are all that is known */ [])) as TaskRecord[];
    const task = tasks.find((t) => t.id === name) ?? findCrewTask(tasks, name);
    if (task) await notePlannerClosing(project, task.id);
  }
  return coreRunCrewClose(project, name, runtime, workspaceId, {
    listTasks: async (p) => (await squadrantdCall({ kind: "list", project: p })) as TaskRecord[],
    emitEvent: async (p, event) => { await squadrantdCall({ kind: "event", project: p, event }); },
    closeCodexThread: async (taskId) => { await squadrantdCall({ kind: "codex-close", taskId }); },
  }, opts);
}

export async function runCrewList(project: string): Promise<Array<{ name: string; surfaceId: string }>> {
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  return coreRunCrewList(project, runtime, workspaceId);
}

export async function runCrewAnswer(
  project: string,
  name: string,
  option: string,
  opts?: { expect?: string; text?: string; confirm?: () => Promise<void> },
): Promise<CrewAnswerResult> {
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  await noteCrewAnswer(project, name);
  const answered = await coreRunCrewAnswer(
    project,
    name,
    option,
    runtime,
    workspaceId,
    {
      readModalOptions: (pane) => readModalOptions(runtime, pane),
      // #918: only claude has a structured answer path; others keep keystrokes.
      dialogMatch: async () => {
        const tasks = (await squadrantdCall({ kind: "list", project }).catch(() => /* harmless: without the daemon the tabs are all that is known */ [])) as TaskRecord[];
        const t = resolveApproveTarget(tasks, name);
        if (!t || t.provider !== "claude" || !(t.sessionId || t.cwd)) return undefined;
        return { agentSessionId: t.sessionId, cwd: t.cwd };
      },
      log: (m) => console.log(chalk.dim(m)),
      ...(opts?.confirm ? { confirm: opts.confirm } : {}),
    },
    opts,
  );
  await noteCaptainSent(project, name, opts?.text ?? option);
  return answered;
}

/** CLI-flag shape of `crew spawn`, shared with the MCP `crew_spawn` tool. */
export interface CrewSpawnOpts {
  name?: string; direction?: PanePlacement; agent?: string; approval?: boolean; shared?: boolean;
  taskFile?: string; model?: string; thinking?: string; backend?: string;
}

/** Validate the spawn flags and resolve the task text into a `CrewSpawnInput` (what `crew spawn` and `crew_spawn` both run). */
export async function buildCrewSpawnInput(
  project: string,
  task: string | undefined,
  opts: CrewSpawnOpts,
  agentExplicit: boolean,
): Promise<CrewSpawnInput> {
  // Fail fast on a typo rather than letting the claude CLI warn and
  // silently fall back to its default effort.
  const thinking = opts.thinking ? parseThinkingLevel(opts.thinking) : undefined;
  const rawBackend = opts.backend;
  if (rawBackend !== undefined && !isBackendMode(rawBackend)) {
    throw new Error(`Invalid --backend '${rawBackend}'. Valid values: native, direct, proxy`);
  }
  const resolvedTask = await resolveTextInput({ positional: task, filePath: opts.taskFile, label: "task" });
  return {
    project,
    task: resolvedTask,
    name: opts.name,
    direction: opts.direction ?? "tab",
    agent: opts.agent ?? "claude",
    agentExplicit,
    // --approval is provider-agnostic: codex consumes approvalPolicy,
    // opencode consumes the `approval` flag (→ bash:"ask" per-crew config).
    ...(opts.approval ? { approvalPolicy: "untrusted", approval: true } : {}),
    ...(opts.shared ? { shared: true } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    ...(thinking ? { thinking } : {}),
    backend: rawBackend as BackendMode | undefined,
    // #458: pass the raw file path (not stdin) so runCrewSpawn can copy it
    // into the isolated worktree root for relative-path access.
    ...(opts.taskFile && opts.taskFile !== "-" ? { taskFile: opts.taskFile } : {}),
  };
}

/** The `crew list` output, one string per line; empty when the project has no live crew. */
export async function crewListLines(project: string): Promise<string[]> {
  const crews = await runCrewList(project);
  if (crews.length === 0) return [];
  const tasks = await squadrantdCall({ kind: "list", project }).catch(() => /* harmless: without the daemon the tabs are all that is known */ []) as TaskRecord[];
  const active: any[] = [];
  const held: any[] = [];
  for (const c of crews) {
    const task = tasks.find(t => t.name === c.name); // pickMostRecent?
    const t = task ? resolveApproveTarget(tasks, c.name) : undefined;
    if (t?.operatorHold) {
      held.push({ c, t });
    } else {
      active.push({ c, t });
    }
  }
  const out: string[] = [];
  if (active.length > 0) {
    out.push(`active (${active.length}):`);
    for (const { c, t } of active) {
      // #1015: live context ("unknown" where the agent has no meter).
      const ctx = t ? `  ctx ${formatContext(meterTask(t))}` : "";
      out.push(`  ${c.name.padEnd(10)} ${t ? t.state : "unknown"}${ctx}  (${c.surfaceId})`);
    }
  }
  if (held.length > 0) {
    out.push(`HELD BY OPERATOR (${held.length}) — not counted toward maxCrew:`);
    for (const { c, t } of held) {
      const m = Math.round((Date.now() - t.operatorHold.since) / 60000);
      const hm = m >= 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m}m`;
      const note = t.operatorHold.note ? ` · "${t.operatorHold.note}"` : "";
      out.push(`  ${c.name.padEnd(10)} ${t.state} · ctx ${formatContext(meterTask(t))} · held ${hm}${note}  (${c.surfaceId})`);
    }
  }
  return out;
}

/** #1126: tasks whose one-time context warning was already shown (a marker file per task id; `crew send` is a fresh process each time). */
const warnedMarker = (taskId: string): string => path.join(stateRoot(), "ctx-warned", taskId);

/**
 * #1015/#1126: runs before a `crew send`. Returns the one-time context warning (undefined when none) and THROWS to
 * refuse a send that would reopen a finished crew above the gate, unless `noCompact`. Never compacts. A failed
 * lookup is best-effort silence, never a refusal.
 */
export async function crewSendGuard(project: string, name: string, opts?: { noCompact?: boolean }): Promise<string | undefined> {
  let check: ReturnType<typeof checkCrewSend>;
  try {
    const budget = resolveContextBudget(loadConfig().defaults.contextBudget, loadProjectOverride(project));
    const task = resolveApproveTarget((await squadrantdCall({ kind: "list", project })) as TaskRecord[], name);
    if (!task) return undefined;
    check = checkCrewSend(project, name, task, crewTokens(task), budget, { noCompact: opts?.noCompact, alreadyWarned: fs.existsSync(warnedMarker(task.id)) });
  } catch {
    // harmless: only a guard against a full session; the send itself goes on
    return undefined;
  }
  if (check.refuse) throw new Error(check.refuse);
  if (check.warned) {
    try { fs.mkdirSync(path.dirname(warnedMarker(check.warned)), { recursive: true }); fs.writeFileSync(warnedMarker(check.warned), ""); } catch { /* harmless: only a mark that the warning was given; it comes once more */ }
  }
  return check.hint;
}

/** `crew msg`: one mailbox entry in full. `agentNote` is the provenance line the CLI prints to stderr (the agent stays out of the delivery header, #1029). */
export async function readCrewMsg(project: string, seq: string | number): Promise<{ agentNote?: string; text: string }> {
  const n = Number(seq);
  if (!Number.isInteger(n) || n < 1) throw new Error(`invalid seq '${seq}'`);
  const entry = await readMailboxEntry(stateRoot(), project, n);
  if (!entry) throw new Error(`no mailbox entry ${n} for project '${project}' (rotated out or wrong project)`);
  return {
    ...(entry.provider ? { agentNote: `# ${entry.kind} · agent: ${entry.provider}${entry.name ? ` · crew: ${entry.name}` : ""}` } : {}),
    text: fullEntryText(entry),
  };
}

// ─── CLI command definitions ──────────────────────────────────────────────────

export const crewCommand = new Command("crew").description(
  "Spawn and manage interactive crew sessions next to the project's captain",
);

crewCommand
  .command("spawn")
  .description(
    "Spawn an interactive crew session as a tab in the captain's workspace (use --direction to split into a pane instead)",
  )
  .argument("<project>", "Project name (must be registered)")
  .argument("[task]", "Initial task prompt for the crew session (omit with --task-file)")
  .option("--name <name>", "Crew name (default: auto-generated crew-N)")
  .option("--direction <dir>", "Placement: tab (default) or split direction (right|left|up|down)", "tab")
  .option("--agent <name>", "Agent CLI to use (claude|codex|opencode)", "claude")
  .option("--approval", "gate risky tools so the captain approves them (codex: approvalPolicy='untrusted'; opencode: bash:'ask')", false)
  .option("--shared", "run the crew in the root checkout instead of an isolated worktree (for small/one-off tasks)", false)
  .option("--task-file <path>", "Read task prompt from file instead of positional arg ('-' for stdin)")
  .option("--model <alias>", "Override crew model for this spawn (e.g. sonnet, opus); takes precedence over config defaults.roles.crew.model")
  .option("--thinking <level>", `Override crew thinking level for this spawn (${THINKING_LEVELS.join("|")}) → claude --effort; takes precedence over config defaults.roles.crew.thinking`)
  .option("--backend <mode>", "Backend seam for this spawn: native|direct|proxy (claude only); takes precedence over rule/role")
  .option("--step <n>", "with the commander on: the step of your plan this crew does, e.g. 2.1 (2.1 and 2.2 run side by side)")
  .option("--title <text>", "with the commander on: a short title for the task record")
  .option("--task-id <id>", "with the commander on: an existing child task for this crew (default: a new one)")
  .action(
    async (
      project: string,
      task: string | undefined,
      opts: CrewSpawnOpts & { step?: string; taskId?: string; title?: string },
      cmd: Command,
    ) => {
      try {
        const agentExplicit = cmd.getOptionValueSource("agent") === "cli";
        const pane = await runCrewSpawn(await buildCrewSpawnInput(project, task, opts, agentExplicit), { step: opts.step, plannerTask: opts.taskId, title: opts.title });
        console.log(chalk.green(spawnedText("Crew", pane)));
      } catch (err) {
        console.error(chalk.red((err as Error).message));
        process.exit(1);
      }
    },
  );

crewCommand
  .command("resume")
  .description("Reopen a closed crew in a new tab with its recorded claude session (same task, worktree and branch)")
  .argument("<project>", "Project name")
  .argument("<target>", "Crew name (most recent task with that name) or task id (8+ char prefix)")
  .option("--message <text>", "Next turn for the resumed crew (default: none — it opens idle, awaiting input)")
  .option("--message-file <path>", "Read the next turn from file ('-' for stdin)")
  .action(async (project: string, target: string, opts: { message?: string; messageFile?: string }) => {
    try {
      const message = opts.message !== undefined || opts.messageFile
        ? await resolveTextInput({ positional: opts.message, filePath: opts.messageFile, label: "message" })
        : undefined;
      console.log(chalk.green(crewResumedLine(await runCrewResume(project, target, { message }))));
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

crewCommand
  .command("list")
  .description("List live crew sessions for a project")
  .argument("<project>", "Project name")
  .action(async (project: string) => {
    try {
      const lines = await crewListLines(project);
      if (lines.length === 0) {
        console.log(chalk.yellow(`No live crew sessions for ${project}.`));
        return;
      }
      for (const l of lines) console.log(l);
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

crewCommand
  .command("send")
  .description("Send a follow-up message to an existing crew session")
  .argument("<project>", "Project name")
  .argument("<name>", "Crew name (e.g. crew-1)")
  .argument("[message]", "Message to send (omit with --message-file)")
  .option("--message-file <path>", "Read message from file instead of positional arg ('-' for stdin)")
  .option("--force", "override an operator takeover (only when the operator told you to)", false)
  .option("--no-compact", "send even when the crew is over the context gate and this reopens a finished task (default: refused until compacted)")
  .action(async (project: string, name: string, message: string | undefined, opts: { messageFile?: string; force?: boolean; compact?: boolean }) => {
    try {
      const resolvedMessage = await resolveTextInput({ positional: message, filePath: opts.messageFile, label: "message" });
      const hint = await crewSendGuard(project, name, { noCompact: opts.compact === false });
      if (hint) console.log(chalk.yellow(`⚠ ${hint}`));
      const { reopened, stateWarning, delivery } = await runCrewSend(project, name, resolvedMessage, opts);
      // #595: make the reopen outcome visible instead of a bare "✔ Sent" that
      // gave the captain no way to tell a stale terminal record was revived.
      if (reopened) console.log(chalk.cyan(`↻ Task was terminal — reopened to working`));
      if (stateWarning) {
        console.error(chalk.yellow(`⚠ Sent to ${project}:${name}, but ${stateWarning}`));
        process.exit(1);
      }
      console.log(chalk.green(crewSendLine(project, name, delivery)));
    } catch (e) {
      console.error(chalk.red((e as Error).message));
      process.exit(1);
    }
  });

export const crewCompactQueuedLine = (project: string, name: string, agent: string, joined = false): string =>
  `✔ Compact ${joined ? "already queued (this request joined it)" : "queued"} for ${project}:${name} (${agent}) — it runs once the crew's turn ends (the daemon tells the captain when it finishes, or gives up after 10 min); a send to it waits once the compact is about to run (crew idle) until it is done; while the crew is busy, sends go through and the compact stays queued. Drop it with 'squadrant crew compact ${project} ${name} --cancel'.`;

crewCommand
  .command("compact")
  .description("Queue a /compact for a crew (claude/opencode); typed by the daemon once the crew is idle. Sends to that crew wait until it finishes (returns immediately)")
  .argument("<project>", "Project name")
  .argument("<name>", "Crew name (e.g. crew-1)")
  .option("--keep <text>", "what the summary should keep, passed to /compact")
  .option("--cancel", "drop a queued compact and release the hold it puts on `crew send` (no-op if none is queued)")
  .action(async (project: string, name: string, opts: { keep?: string; cancel?: boolean }) => {
    try {
      if (opts.cancel) {
        const r = await cancelCrewCompact(project, name, squadrantdCall);
        const line = crewCompactCancelLine(project, name, r);
        console.log(r.cancelled ? chalk.green(`✔ ${line}`) : chalk.dim(line));
        return;
      }
      const { agent, joined } = await requestCrewCompact(project, name, opts.keep, squadrantdCall);
      console.log(chalk.green(crewCompactQueuedLine(project, name, agent, joined)));
    } catch (e) {
      console.error(chalk.red(`✖ ${(e as Error).message}`));
      process.exit(1);
    }
  });

crewCommand
  .command("answer")
  .description(
    "Deliberately answer a crew's open AskUserQuestion/permission prompt (#592) — never an implicit default",
  )
  .argument("<project>", "Project name")
  .argument("<name>", "Crew name")
  .argument("<option>", "1-based option index, or an exact/prefix match of the option's text")
  .option("--expect <text>", "Refuse unless the resolved option's label contains this text (guards against option order shifting)")
  .option("--text <answer>", "Free-text answer: on the 'Type something.' row it is typed into the field and submitted; on any other row it is sent after the row is selected")
  .action(async (project: string, name: string, option: string, opts: { expect?: string; text?: string }) => {
    try {
      const { selected, closed } = await runCrewAnswer(project, name, option, opts);
      if (closed) {
        console.log(chalk.green(`✔ Answered ${project}:${name} with ${selected.index}. "${selected.label}" — prompt closed`));
      } else {
        console.error(chalk.yellow(`⚠ Sent ${selected.index}. "${selected.label}" to ${project}:${name}, but the prompt still appears open — read it again with 'squadrant crew read ${project} ${name}'`));
        process.exit(1);
      }
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

crewCommand
  .command("read")
  .description("Read the current screen of a crew session (tail by default; use --full for the entire scrollback)")
  .argument("<project>", "Project name")
  .argument("<name>", "Crew name")
  .option("--lines <N>", "Number of trailing lines to show", "40")
  .option("--full", "Show the entire scrollback (overrides --lines)")
  .action(async (project: string, name: string, opts: { lines?: string; full?: boolean }) => {
    try {
      const screen = await runCrewRead(project, name);
      const out = opts.full ? screen : tailLines(screen, Number(opts.lines ?? 40));
      console.log(out);
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

crewCommand
  .command("msg")
  .description("Print one mailbox entry in full (the crew's whole reply or question; relayed messages end with this command)")
  .argument("<project>", "Project name")
  .argument("<seq>", "Mailbox seq")
  .action(async (project: string, seq: string) => {
    try {
      const { agentNote, text } = await readCrewMsg(project, seq);
      if (agentNote) console.error(chalk.dim(agentNote));
      console.log(text);
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

crewCommand
  .command("close")
  .description("Shutdown a crew session (closes its tab)")
  .argument("<project>", "Project name")
  .argument("<name>", "Crew name")
  .option("--force", "override an operator takeover (only when the operator told you to)", false)
  .action(async (project: string, name: string, opts: { force?: boolean }) => {
    try {
      await runCrewClose(project, name, opts);
      console.log(chalk.green(`✔ Closed ${project}:${name}`));
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

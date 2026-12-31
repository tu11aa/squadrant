// Crew spawn and session orchestration — driver-agnostic algorithm (#367 command-thinning).
// CLI-edge concerns (concrete driver construction, daemon calls, settings writers,
// agent commands) are injected as closures; core only imports from @squadrant/shared
// and core-internal modules. The algorithm is IDENTICAL to the prior crew.ts
// implementation — zero behavior change.

import { reportDamaged, reportFault } from "@squadrant/shared";
import { fallsBackToPane, describeOutcome } from "./control-channel.js";
import type { ControlChannel, ControlChannelMode } from "./control-channel.js";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type SquadrantConfig,
  loadConfig,
  type TaskRecord,
  type Provider,
  type PaneRef,
  type PanePlacement,
  type RuntimeDriver,
  type ControlEvent,
  addWorktree,
  resolveWorktreeBase,
  removeWorktree,
  restoreWorktree,
  worktreeBranch,
  crewBranch,
  worktreeDirtyFiles,
  removeGeneratedWorktreeFiles,
  TERMINAL_STATES,
  crewSessionName,
  workspaceTitle,
  workspaceTitles,
  resolveRouterModel,
  type ThinkingLevel,
  type BackendMode,
  stateRoot,
  isolatedSessionEnvPrefix,
  runtimeDir,
} from "@squadrant/shared";
import { resolveBackend, assertBackendUsable, claudeEnvShadowsRouter } from "./router-resolution.js";
import { buildRouterEnv, mergeClaudeEnvRouterSettings, renderEnvAssignments, roleEnvPrefix } from "./router/env.js";
import type { RouterCredentials } from "./router/service.js";
import { randomUUID } from "node:crypto";
import { resolveCrewRoute, type CrewRouteResult } from "./crew-routing.js";
import { decideOpencodeGateWrap, buildOpencodeGateRunCommand } from "./auto-gate.js";

// Re-exported for test-import stability (crew-spawn.test.ts imports it here).
export { claudeEnvShadowsRouter };

/**
 * Where claude sessions' UDS inboxes live. Squadrant's own receipt listener MUST
 * bind inside this same directory — the receiver refuses to send a receipt to a
 * `from` address outside its own socket namespace (verified 2026-08-08).
 *
 * That makes this directory a trust boundary. Hardening its permissions is #675,
 * which is live today and NOT addressed by this slice.
 */
export const CC_SOCKS_DIR = "/tmp/cc-socks";

/**
 * Create the socket directory as 0700, or tighten it if it already exists.
 *
 * Claude Code ≥ 2.1.259 refuses `--messaging-socket-path` outright when the
 * directory is not mode 0700 ("directory /tmp/cc-socks is not private (mode
 * 755)", live 2026-09-03), so every claude captain/crew launch dies at boot. A
 * plain `mkdirSync({ recursive: true })` yields 755 under the default umask —
 * `mode` is masked by umask, hence the explicit chmod. This is also layer 1 of
 * #675 (b): the directory is the trust boundary for the captain inbox.
 *
 * Every site that creates or binds into CC_SOCKS_DIR must go through here.
 */
export function ensureSocksDir(dir: string = CC_SOCKS_DIR): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if ((fs.statSync(dir).mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
}

export { FIRST_TURN_INLINE_MAX_BYTES } from "./first-turn-spill.js";
import { spillOversizedFirstTurn } from "./first-turn-spill.js";
import { writeInitPrompt, taskStateDir, briefDir } from "./first-turn-init.js";
import { readTaskBrief } from "./task-brief.js";
import { claimResume, clearForReopen } from "./session-alive.js";
import type { PeerFirstTurnResult } from "./peer-first-turn.js";

import {
  buildCompletionProtocol,
  shellQuote,
  niceCrewCommand,
  titleFor,
  isCrewTitle,
  nameFromTitle,
  nextAutoName,
  type TurnAcceptanceConfig,
} from "./crew-protocol.js";
import { reapCrewChildren } from "./crew-lifecycle.js";
import { boundedLaunchLine } from "./launch-line.js";
import { isDeliveryUnknownError } from "./protocol.js";
import { frameMessage, frameFirstTurn } from "./squadrant-message.js";

const TEMPLATES_DIR = path.join(runtimeDir(), "templates");

// ─── ResolvedAgent ────────────────────────────────────────────────────────────

/** Minimal agent shape needed by spawn orchestration. CLI constructs from AgentDriver.
 *
 *  Note on `buildCommand` typing: AgentDriver (from @squadrant/agents) declares
 *  role as Role (a union); this interface uses `string` to avoid importing from
 *  agents in core. The only value ever passed at the call sites is "crew", which
 *  satisfies Role at runtime. CLI callers use `as unknown as ResolvedAgent` to
 *  bridge the type gap safely. */
export interface ResolvedAgent {
  name: string;
  templateSuffix: string;
  buildCommand(opts: {
    prompt: string;
    workdir: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    role: any;
    promptFile: string;
    interactive: boolean;
    permissionMode?: string;
    model?: string;
    thinking?: ThinkingLevel;
    port?: number;
    messagingSocketPath?: string;
    sessionName?: string;
    /** #772: per-spawn `--settings` file whose `env` block outranks the user's
     *  `~/.claude/settings.json` (used to carry the router env for a routed
     *  spawn so `defaults.claudeEnv` cannot shadow it). */
    settingsPath?: string;
    /** claude: pre-generated `--session-id`. */
    sessionId?: string;
    /** claude: reopen this recorded session (`--resume`) instead (#1064). */
    resumeSessionId?: string;
    /** claude: launch-time init prompt file (positional arg) and dirs it may read (`--add-dir`). */
    initPromptFile?: string;
    addDirs?: string[];
  }): string;
}

// ─── CrewSpawnInput ───────────────────────────────────────────────────────────

export interface CrewSpawnInput {
  project: string;
  task: string;
  name?: string;
  direction?: PanePlacement;
  agent?: string;
  approvalPolicy?: string;
  /** Opt-out (#296): run this crew in the root checkout instead of an isolated
   *  worktree. Pass true for small/one-off tasks that don't need branch isolation.
   *  Default (undefined/false) = isolated worktree — parallel-safe. */
  shared?: boolean;
  /** CP3 opt-in: gate risky tools (bash) so the captain approves them.
   *  codex maps this to approvalPolicy='untrusted'; opencode maps it to a
   *  bash:"ask" per-crew config. Default (false) = fully autonomous. */
  approval?: boolean;
  /** Per-spawn model override — takes precedence over defaults.roles.crew.model. */
  model?: string;
  /** U2 backend override for this spawn — takes precedence over rule/role. */
  backend?: BackendMode;
  /** Per-spawn thinking level override — takes precedence over
   *  defaults.roles.crew.thinking. Claude-only (→ `--effort <level>`). */
  thinking?: ThinkingLevel;
  /** True when --agent was explicitly passed by the caller; suppresses crew routing. */
  agentExplicit?: boolean;
  /** Path to the task file when --task-file was used (not '-' for stdin). Set by
   *  the CLI so runCrewSpawn can copy the file into the isolated worktree root,
   *  enabling the crew to `Read ./<basename>` without hunting the main checkout (#458).
   *  Ignored for --shared spawns and when absent. */
  taskFile?: string;
  /** #1298: go on in this crew name's worktree when a first try left one. */
  reuseWorktree?: boolean;
  /** t94: its worktree starts from this branch, of the card below it in a stack; else from the project's base. */
  base?: string;
}

// ─── CrewSpawnDeps ───────────────────────────────────────────────────────────

export interface CrewSpawnDeps {
  runtime: RuntimeDriver;
  /**
   * CLI-edge: look up a resolved agent by name. Returns null if unknown.
   * Wraps CapabilityRegistry.get() from @squadrant/agents.
   */
  resolveAgent(name: string): ResolvedAgent | null;
  /**
   * CLI-edge: dispatch a crew task via the daemon.
   * Wraps buildDispatchRequest + squadrantdCall from crew-control.ts.
   */
  dispatchCrew(opts: {
    provider: Provider;
    mode: "interactive";
    project: string;
    cwd: string;
    task: string;
    name: string;
    budgetMs?: number;
    serverPort?: number;
    messagingSocketPath?: string;
    /** claude: pre-generated session id, passed as `--session-id` at launch. */
    sessionId?: string;
    approvalPolicy?: string;
    roleInstructions?: string;
  }): Promise<TaskRecord>;
  /** CLI-edge: write squadrant hooks to <cwd>/.claude/settings.local.json (#134). */
  writeSettingsLocal(projectCwd: string): void;
  /** CLI-edge: write opencode permission config for an interactive crew. */
  writeOpencodeConfig(opts: { stateRoot: string; project: string; taskId: string; gateBash?: boolean; gateEdit?: boolean }): string;
  /** #772: CLI-edge — write a per-spawn `--settings` file carrying the router
   *  `env` block. Required for a routed claude spawn: a settings-file `env`
   *  outranks the inherited process env, and command-line `--settings` outranks
   *  `~/.claude/settings.json`, so this is the only mechanism that keeps a routed
   *  session pointed at the shim when `defaults.claudeEnv` sets ANTHROPIC_*.
   *  Absent on a routed spawn ⇒ the spawn fails loud (never silently bypasses). */
  writeRouterSettings?(opts: { stateRoot: string; project: string; taskId: string; env: Record<string, string> }): string;
  /** CLI-edge: deliver the first turn once the agent pane is ready. Returns
   *  { delivered: true } when positively confirmed, { delivered: false } when
   *  all retry paths exhausted without confirmation (#466). */
  sendFirstTurn(pane: PaneRef, firstTurn: string, preLaunchScreen: string, opts?: TurnAcceptanceConfig): Promise<{ delivered: boolean; agentNotStarted?: boolean }>;
  /** #1246: submit the first turn through the crew's in-session module. `typed-ok` ⇒ use the pane send;
   *  `unknown` (no answer after the request was sent) ⇒ never paste: the daemon's #466 resend covers a real miss. */
  sendFirstTurnPlugin?(o: { taskId: string; project: string; name: string; message: string }): Promise<"sent" | "typed-ok" | "unknown">;
  /** #917: CLI-edge — deliver a claude crew's first turn over the peer channel,
   *  gated on registry idle. Absent (or controlChannel not `on`) ⇒ the pane path
   *  below is used unchanged. `fallback` ⇒ nothing was sent, use the pane path;
   *  `unconfirmed` ⇒ bytes were accepted, never paste a duplicate. */
  sendFirstTurnPeer?(o: { pane: PaneRef; taskId: string; project: string; messagingSocketPath: string; message: string }): Promise<PeerFirstTurnResult>;
  /** CLI-edge — a claude crew launched with its init prompt as a launch arg:
   *  answer the folder-trust panel until claude registers (it then submits the
   *  queued prompt itself). False when claude never registered in time. */
  watchClaudeBoot?(o: { pane: PaneRef; messagingSocketPath: string }): Promise<{ booted: boolean; agentNotStarted?: boolean }>;
  /** #892: CLI-edge — is this agent's binary on PATH (same resolution as `doctor`)?
   *  Absent ⇒ assume installed (no preflight). */
  isAgentInstalled?(name: string): boolean;
  /** #892: called when a routing rule picked an uninstalled agent and the spawn
   *  falls back to `fallbackAgent`. */
  onRouteSkipped?(route: CrewRouteResult, fallbackAgent: string): void;
  /** CLI-edge: reserve an ephemeral TCP port for opencode's embedded HTTP server. */
  getFreePort(): Promise<number>;
  /** CLI-edge: deliver the task to a freshly-dispatched codex thread. */
  sendCodexFirstTurn(taskId: string, task: string): Promise<void>;
  /** Optional: called after routing to log the selected route (e.g. chalk.dim(...)). */
  onRouted?(route: CrewRouteResult): void;
  /** #627 item B: called once agent/model resolution is final for a non-claude
   *  spawn, before the agent CLI command is built. Lets the CLI edge warn when
   *  a fallback agent silently resolves to an Anthropic model — `model` is
   *  undefined when nothing resolved one (e.g. opencode falling through to its
   *  own global config default), not just when an explicit flag was anthropic. */
  onModelResolved?(o: { agentName: string; model: string | undefined }): void;
  /** Optional: called once the effective backend is resolved (before spawn). */
  onBackendResolved?(o: { backend: BackendMode }): void;
  /** U3: CLI-edge — resolve router credentials for a routed claude spawn over
   *  the daemon socket (the shim's port and minted token are daemon-internal).
   *  Absent ⇒ a routed spawn fails loud instead of launching unauthenticated. */
  routerCredentials?(o: { project: string; backend: "direct" | "proxy" }): Promise<RouterCredentials>;
  /** #466: optional — when provided, called with task.first-turn.confirmed after
   *  positively confirmed delivery so the daemon can stamp firstTurnConfirmedAt. */
  emitEvent?(project: string, event: ControlEvent): Promise<void>;
  /** Optional: called when worktree base is resolved. */
  onBaseResolved?(base: string): void;
  /** #745: optional — reads the daemon's current TaskRecord for a task. Used to
   *  check firstTurnConfirmedAt before reporting non-delivery: a claude crew's
   *  UserPromptSubmit hook confirms delivery independently of (and can outrace)
   *  this process's own screen-scrape confirmation, so a scrape timeout is not
   *  by itself proof the turn never landed. Absent ⇒ no such check is possible
   *  (pure unit tests, non-daemon deployments) — behavior is unchanged. */
  getTaskRecord?(project: string, id: string): Promise<TaskRecord | undefined>;
  /** #828 P6-C: env consulted for the opencode auto-gate wrap decision.
   *  Absent ⇒ process.env (real deployments); tests inject a fixed object so
   *  the decision never depends on the daemon's actual environment. */
  env?: NodeJS.ProcessEnv;
  /** #828 P6-C: injectable so tests can control auto-gate credential presence
   *  without touching the real ~/.auto-gate-key file. Absent ⇒ the real
   *  hasAutoGateCredential (reads TYPESAFE_API_KEY / ~/.auto-gate-key). */
  hasAutoGateCredential?(env: NodeJS.ProcessEnv): boolean;
}

// ─── Private helpers ──────────────────────────────────────────────────────────

// #745: for a claude crew with hooks installed, the UserPromptSubmit hook's
// daemon-side confirmation (firstTurnConfirmedAt) is the PRIMARY signal — it
// fires from inside the crew's own process the instant claude actually
// processes the submitted prompt, independently of (and not bounded by) this
// process's own screen-scrape confirmation (sendFirstTurn). The scrape still
// SENDS the keystrokes — nothing else does — and a fast scrape success is a
// useful early-exit hint, but a scrape FAILURE alone must never produce the
// false-negative warning: the hook is watched for the same window the scrape
// itself is allowed to run in, and only when NEITHER signal confirms by the
// end of that window is the first turn genuinely considered undelivered.
//
// The window CANNOT be a fixed budget anchored at spawn start. The scrape is
// what actually SENDS the keystrokes, so the hook can only fire once the scrape
// has managed to submit — i.e. the confirmation is downstream of the scrape's
// own runtime, not concurrent with it. crew-pane.ts spends up to 90s waiting for
// the TUI to become ready (SEND_FIRST_TURN_TIMEOUT_MS), then ~16s of submit
// retries, then a confirmedSendToPane fallback; under a cold claude-mem boot
// that routinely lands the first prompt past 100s (#745 live: 108.7s), which the
// old fixed window had already given up on — the exact false negative it was
// added to prevent. So: poll for as long as the scrape is still running, plus a
// grace period after it settles for the hook round-trip, under an absolute cap.
/** #1246: how long the spawn waits for a new crew's module to say hello before the pane send. */
export const FIRST_TURN_PLUGIN_WAIT_MS = 60_000;
const FIRST_TURN_HOOK_CONFIRM_GRACE_MS = 15_000;
const FIRST_TURN_HOOK_CONFIRM_MAX_MS = 180_000;
const FIRST_TURN_HOOK_POLL_INTERVAL_MS = 2_000;

/** Polls the daemon for firstTurnConfirmedAt until it appears, the scrape has
 *  settled and the post-settle grace has elapsed, or the absolute cap is hit.
 *  `cancel` lets the caller stop the loop once the combined verdict is already
 *  decided so the CLI process isn't held open by a pending poll. */
async function pollFirstTurnConfirmedAt(
  getTaskRecord: NonNullable<CrewSpawnDeps["getTaskRecord"]>,
  project: string,
  id: string,
  scrapeSettled: Promise<unknown>,
  cancel: { stopped: boolean },
): Promise<boolean> {
  let scrapeSettledAt: number | undefined;
  const markSettled = () => { scrapeSettledAt ??= Date.now(); };
  scrapeSettled.then(markSettled, /* harmless: both mean that the reading of the screen has ended */ markSettled);
  const hardDeadline = Date.now() + FIRST_TURN_HOOK_CONFIRM_MAX_MS;
  for (;;) {
    if (cancel.stopped) return false;
    const rec = await getTaskRecord(project, id).catch(() => /* harmless: asked again until the time is up */ undefined);
    if (rec?.firstTurnConfirmedAt) return true;
    const deadline = scrapeSettledAt !== undefined
      ? Math.min(hardDeadline, scrapeSettledAt + FIRST_TURN_HOOK_CONFIRM_GRACE_MS)
      : hardDeadline;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, FIRST_TURN_HOOK_POLL_INTERVAL_MS));
  }
}

/** Resolves `true` the instant EITHER promise reports true (early-exit hint),
 *  `false` once BOTH have settled false — or the overall `deadlineMs` elapses.
 *  A fast false from one side never short-circuits the result — the other side
 *  is always given its full run, but #798: a side that never settles at all (the
 *  screen-scrape hanging against an idle claude tab) can no longer hold the
 *  await open forever. On expiry the caller falls through to the non-delivery
 *  warning instead of hanging. */
function firstTrueOrBothFalse(a: Promise<boolean>, b: Promise<boolean>, deadlineMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), deadlineMs);
    let settledFalseCount = 0;
    const onSettle = (ok: boolean) => {
      if (done) return;
      if (ok) { finish(true); return; }
      settledFalseCount++;
      if (settledFalseCount === 2) finish(false);
    };
    a.then(onSettle, () => /* harmless: a check that fails has not seen it */ onSettle(false));
    b.then(onSettle, () => /* harmless: a check that fails has not seen it */ onSettle(false));
  });
}

async function listCrewPanes(runtime: RuntimeDriver, workspaceId: string, project: string): Promise<PaneRef[]> {
  const surfaces = await runtime.listSurfaces(workspaceId);
  return surfaces.filter((s) => s.title && isCrewTitle(project, s.title));
}

export async function findCrewPane(
  runtime: RuntimeDriver,
  workspaceId: string,
  project: string,
  name: string,
): Promise<PaneRef | null> {
  const want = titleFor(project, name);
  const surfaces = await runtime.listSurfaces(workspaceId);
  return surfaces.find((s) => s.title === want) ?? null;
}

// ─── Codex interactive spawn (private) ───────────────────────────────────────

async function runCodexInteractiveSpawn(o: {
  project: string;
  task: string;
  /** Override for first-turn delivery to the model. When set (e.g. "Read ./file.md
   *  to get your task brief"), used instead of `task` for sendCodexFirstTurn so large
   *  file contents aren't sent verbatim. The daemon dispatch always uses `task`. */
  firstTurn?: string;
  cwd: string;
  runtime: RuntimeDriver;
  workspaceId: string;
  name: string;
  direction: PanePlacement;
  approvalPolicy?: string;
  roleInstructions?: string;
  dispatchCrew: CrewSpawnDeps["dispatchCrew"];
  sendCodexFirstTurn: CrewSpawnDeps["sendCodexFirstTurn"];
}): Promise<SpawnedPane> {
  const rec = await o.dispatchCrew({
    provider: "codex",
    mode: "interactive",
    project: o.project,
    cwd: o.cwd,
    task: o.task,
    name: o.name,
    ...(o.approvalPolicy ? { approvalPolicy: o.approvalPolicy } : {}),
    ...(o.roleInstructions ? { roleInstructions: o.roleInstructions } : {}),
  });
  const title = titleFor(o.project, o.name);
  const pane = await o.runtime.newPane({
    workspaceId: o.workspaceId,
    direction: o.direction,
    title,
  });
  // Under a dev daemon the tab's shell has neither its config nor its build (t123).
  await o.runtime.sendToPane(pane, boundedLaunchLine(`${isolatedSessionEnvPrefix()}squadrant crew attach ${rec.id}`));
  // Match the claude UX where the task arg becomes the first turn. The codex
  // dispatch only opens the thread; the task text never reaches the model
  // unless we send it. The renderer in the tab picks up
  // streamed deltas once it attaches.
  // #1100: awaited — the CLI exits right after the spawn, which used to drop both
  // the send and its failure notice; a miss is now reported like the other agents' (#466).
  const firstTurnText = o.firstTurn ?? o.task;
  let warning: string | undefined;
  if (firstTurnText && firstTurnText !== "(interactive)") {
    await o.sendCodexFirstTurn(rec.id, frameFirstTurn(firstTurnText, { project: o.project, taskId: rec.id })).catch((e: unknown) => {
      warning = crewNotDelivered(o.project, o.name, (e as Error).message);
    });
  }
  return { ...pane, title, ...(warning ? { warning } : {}) };
}

/** #892: the agent pane never reached a TUI (e.g. the launch command failed and
 *  left a bare shell) — terminalize the task and fail the spawn rather than
 *  report ✔. The brief was never sent (sendFirstTurn refused). */
async function failAgentNotStarted(deps: Pick<CrewSpawnDeps, "emitEvent">, project: string, id: string, name: string, agent: string): Promise<never> {
  const error = `agent '${agent}' did not start in the crew pane; first turn was not sent`;
  reportFault({ area: "crews", what: "a crew did not start: its agent never came up in the pane", project, task: id, first: true });
  await deps.emitEvent?.(project, { type: "task.failed", id, error }).catch(() => { /* harmless: the failure itself is told above, and the caller throws it */ });
  throw new Error(`Crew '${name}': ${error}. Check that '${agent}' launches, then re-spawn.`);
}

// ─── claude launch (shared by spawn and resume, #1064) ────────────────────────

/** Launch params a resume must reproduce exactly, persisted next to the task (`<task dir>/resume.json`). */
export interface CrewResumeInfo {
  model?: string;
  thinking?: ThinkingLevel;
  backend?: BackendMode;
  /** Branch checked out in the crew's worktree when `crew close` pruned it (crews often switch off crew/<name>). */
  branch?: string;
}

function crewResumeInfoPath(project: string, taskId: string): string {
  return path.join(taskStateDir(stateRoot(), project, taskId), "resume.json");
}

export function readCrewResumeInfo(project: string, taskId: string): CrewResumeInfo | undefined {
  try {
    return JSON.parse(fs.readFileSync(crewResumeInfoPath(project, taskId), "utf-8")) as CrewResumeInfo;
  } catch (e) {
    reportDamaged("crews", crewResumeInfoPath(project, taskId), e, { project });
    return undefined;
  }
}

/** Merge into resume.json (best-effort: a crew without one resumes on config defaults). */
export function writeCrewResumeInfo(project: string, taskId: string, patch: CrewResumeInfo): void {
  try {
    const dest = crewResumeInfoPath(project, taskId);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    const next = { ...readCrewResumeInfo(project, taskId), ...JSON.parse(JSON.stringify(patch)) };
    fs.writeFileSync(dest, JSON.stringify(next, null, 2), { mode: 0o600 });
  } catch (e) {
    process.stderr.write(`(crew resume info not written: ${(e as Error).message})\n`);
  }
}

/**
 * U3: a routed spawn must carry the router env in its PROCESS environment at
 * launch — a settings.json `env` block only reaches claude's child processes
 * and does not satisfy the interactive auth gate (#775 precondition 1).
 * #772: the process env alone is NOT sufficient. A settings-file `env` block
 * is applied after process start and OVERRIDES the inherited value, so an
 * operator's defaults.claudeEnv ANTHROPIC_* in ~/.claude/settings.json
 * silently shadows the shim and bypasses routing. A per-spawn `--settings`
 * file (written by launchClaudeCrewPane, once the task id exists) sits above every
 * file-based settings source, so it is what actually wins. `native` injects nothing.
 */
async function resolveClaudeRouterEnv(
  backend: BackendMode,
  project: string,
  crewModel: string | undefined,
  config: SquadrantConfig,
  deps: Pick<CrewSpawnDeps, "writeRouterSettings" | "routerCredentials">,
): Promise<Record<string, string>> {
  if (backend === "native") return {};
  // #772: never silently bypass the shim. Without a per-spawn settings writer
  // there is no way to outrank defaults.claudeEnv, so fail loud rather than
  // launch a routed session that quietly talks to the wrong upstream.
  if (!deps.writeRouterSettings) {
    throw new Error(
      `backend '${backend}' requires a per-spawn --settings writer to outrank defaults.claudeEnv, but the spawn path has none — refusing to launch a routed session that would silently bypass the router shim`,
    );
  }
  if (!deps.routerCredentials) {
    throw new Error(
      `backend '${backend}' requires router credentials, but the spawn path has no daemon credentials provider`,
    );
  }
  const routerEnv = buildRouterEnv(await deps.routerCredentials({ project, backend }), crewModel);
  // #772: surface the conflict explicitly — the operator should know their
  // claudeEnv would have shadowed the shim and that we are overriding it.
  const shadowed = claudeEnvShadowsRouter(config.defaults.claudeEnv);
  if (shadowed.length > 0) {
    process.stderr.write(
      `⚠️  backend '${backend}' selected but defaults.claudeEnv sets ${shadowed.join(", ")} — these would shadow the router shim. Overriding via a per-spawn --settings env block (outranks ~/.claude/settings.json).\n`,
    );
  }
  return routerEnv;
}

interface ClaudeCrewLaunch {
  config: SquadrantConfig;
  deps: Pick<CrewSpawnDeps, "runtime" | "writeSettingsLocal" | "writeRouterSettings">;
  agent: ResolvedAgent;
  project: string;
  name: string;
  taskId: string;
  cwd: string;
  workspaceId: string;
  direction: PanePlacement;
  promptFile: string;
  /** Passed through to the driver (claude ignores it in interactive mode). */
  prompt?: string;
  messagingSocketPath: string;
  /** The only launch difference between spawn and resume: `--session-id` vs `--resume`. */
  session: { kind: "new" | "resume"; id: string };
  backend: BackendMode;
  routerEnv: Record<string, string>;
  crewModel?: string;
  crewThinking?: ThinkingLevel;
  /** Launch-time positional prompt (spawn: the brief; resume: `--message`, else none). */
  initPromptFile?: string;
  addDirs?: string[];
}

/**
 * The one claude crew launch (#1064: resume must behave exactly like spawn):
 * router settings, hooks, agent command, tab, env, launch line. Spawn and resume
 * differ only in `session` and `initPromptFile`.
 */
async function launchClaudeCrewPane(o: ClaudeCrewLaunch): Promise<{ pane: PaneRef; title: string; hooksInstalled: boolean; preLaunchScreen: string }> {
  const { config, deps, backend, routerEnv } = o;
  // #772: carry the router env in a per-spawn `--settings` file that outranks
  // the user's ~/.claude/settings.json env. Written after dispatch so it is
  // keyed by the real task id. Empty for `native` ⇒ no flag, byte-for-byte
  // unchanged. The dep is guaranteed present for a routed spawn (checked in resolveClaudeRouterEnv).
  // #772 D1: the per-spawn --settings env block replaces ~/.claude/settings.json's
  // env wholesale, so fold in the operator's non-ANTHROPIC claudeEnv keys —
  // ANTHROPIC_* still comes from the router env so the shim wins.
  const routerSettingsPath = Object.keys(routerEnv).length > 0
    ? deps.writeRouterSettings!({
        stateRoot: stateRoot(),
        project: o.project,
        taskId: o.taskId,
        env: mergeClaudeEnvRouterSettings(routerEnv, config.defaults.claudeEnv),
      })
    : undefined;
  // Write squadrant hooks to <cwd>/.claude/settings.local.json so they are
  // auto-loaded as a project-local settings source. Merges with any existing
  // hooks — does not clobber the user's own personal hooks (#134).
  // #472: capture whether hook installation succeeded — when it does, the
  // UserPromptSubmit hook is the SOLE first-turn confirmation source for
  // claude crews. If the write fails (rare OS error), fall back to scrape.
  let hooksInstalled = false;
  try {
    deps.writeSettingsLocal(o.cwd);
    hooksInstalled = true;
  } catch (error) {
    reportFault({ area: "hooks", what: "the hooks of a crew could not be written, so it does not report by itself", error, project: o.project, first: true });
    // Hook file write failed — scrape confirmation remains as fallback.
  }
  const cliCommand = o.agent.buildCommand({
    prompt: o.prompt ?? "",
    workdir: o.cwd,
    role: "crew",
    promptFile: o.promptFile,
    interactive: true,
    messagingSocketPath: o.messagingSocketPath,
    // Permission mode is config-driven so squadrant can default crews to 'auto'
    // or keep the semi-automatic 'acceptEdits' gate. Falls back to 'acceptEdits'.
    // #772: a router-backed crew MUST use 'default' — 'auto' makes the built-in
    // Sonnet-5 classifier own PermissionRequest and the gate yields, which is
    // exactly the fail-closed dead end U7 exists to fix. The rubric owns the
    // permission mode for a routed spawn; the operator's config cannot override
    // it back into the broken path.
    permissionMode: backend !== "native" ? "default" : (config.defaults.permissions?.crew ?? "acceptEdits"),
    // #708: self-describing name so ListAgents/the registry can tell this
    // crew apart from an unrelated session instead of an auto-derived cwd
    // basename (only the claude driver reads this — other agents ignore it).
    sessionName: crewSessionName(o.project, o.name),
    ...(o.session.kind === "resume" ? { resumeSessionId: o.session.id } : { sessionId: o.session.id }),
    ...(o.initPromptFile ? { initPromptFile: o.initPromptFile } : {}),
    ...(o.addDirs?.length ? { addDirs: o.addDirs } : {}),
    ...(o.crewModel ? { model: o.crewModel } : {}),
    ...(o.crewThinking ? { thinking: o.crewThinking } : {}),
    ...(routerSettingsPath ? { settingsPath: routerSettingsPath } : {}),
  });
  const title = titleFor(o.project, o.name);
  const pane = await deps.runtime.newPane({ workspaceId: o.workspaceId, direction: o.direction, title });
  // Prefix the CLI command with env so the hook bridge + signal verb running
  // inside the crew's cmux tab can identify their task.
  // #772: a router-backed crew injects SQUADRANT_GATE=on so the U7 gate owns
  // PermissionRequest instead of yielding to the built-in classifier.
  const gateEnv = backend !== "native" ? " SQUADRANT_GATE=on" : "";
  // #1046: an isolated config also carries SQUADRANT_CONFIG so the crew reaches its own daemon.
  const envPrefix = `${roleEnvPrefix(config.defaults.roles?.crew?.env)}${isolatedSessionEnvPrefix()}SQUADRANT_CREW_TASK_ID=${o.taskId} SQUADRANT_CREW_PROJECT=${o.project}${gateEnv}`;
  // Render the router env OUTSIDE `nice`: the shell must process the
  // assignments before exec, and `nice -n 10 FOO=bar cmd` is invalid (nice
  // would try to exec the literal `FOO=bar`). Empty for `native`, so a native
  // spawn's command line is byte-for-byte unchanged.
  const routerPrefix =
    Object.keys(routerEnv).length > 0 ? ` ${renderEnvAssignments(routerEnv)}` : "";
  await deps.runtime.sendToPane(pane, boundedLaunchLine(`cd ${shellQuote(o.cwd)} && ${envPrefix}${routerPrefix} ${niceCrewCommand(cliCommand)}`));
  const preLaunchScreen = (await deps.runtime.readPaneScreen(pane)) ?? "";
  return { pane, title, hooksInstalled, preLaunchScreen };
}

/** Agents with a dedicated launch branch in runCrewSpawn. */
const CREW_LAUNCHER_AGENTS = ["claude", "codex", "opencode"];

// ─── runCrewSpawn ─────────────────────────────────────────────────────────────

export async function runCrewSpawn(
  input: CrewSpawnInput,
  config: SquadrantConfig,
  deps: CrewSpawnDeps,
): Promise<SpawnedPane> {
  const claims: (() => void)[] = [];
  try {
    return await spawnCrew(input, config, deps, claims);
  } finally {
    claims.forEach((release) => release());
  }
}

async function spawnCrew(
  input: CrewSpawnInput,
  config: SquadrantConfig,
  deps: CrewSpawnDeps,
  claims: (() => void)[],
): Promise<SpawnedPane> {
  const proj = config.projects[input.project];
  if (!proj) {
    throw new Error(`Project '${input.project}' not found. Run 'squadrant projects list'.`);
  }

  const captain = await deps.runtime.status(workspaceTitles(input.project, proj));
  if (!captain) {
    throw new Error(
      `Workspace '${workspaceTitle(input.project, proj)}' is not running. Run 'squadrant launch ${input.project}' first.`,
    );
  }

  const existing = await listCrewPanes(deps.runtime, captain.id, input.project);
  const existingTitles = existing.map((s) => s.title!);
  if (input.name) {
    const wantTitle = titleFor(input.project, input.name);
    if (existingTitles.includes(wantTitle)) {
      throw new Error(
        `Crew '${input.name}' already exists for ${input.project}. Use 'squadrant crew send ${input.project} ${input.name}' to send a follow-up ('squadrant crew resume ${input.project} ${input.name}' if its agent has ended), or pick a different --name.`,
      );
    }
  }
  const name = input.name ?? nextAutoName(existingTitles, input.project);

  // #275 leveled crew routing: consult routing rules when agent/model were not
  // explicitly provided by the caller. Explicit --agent or --model always win.
  // #892: resolved before the worktree/pane exist so an uninstalled agent fails
  // (explicit) or is skipped (routed) without leaving any side effects behind.
  let route = !input.agentExplicit && !input.model
    ? resolveCrewRoute(input.task, config)
    : null;
  if (route && deps.isAgentInstalled && !deps.isAgentInstalled(route.agent)) {
    deps.onRouteSkipped?.(route, input.agent ?? "claude");
    route = null;
  } else if (route) {
    deps.onRouted?.(route);
  }
  const requestedAgent = route?.agent ?? input.agent ?? "claude";
  if (deps.isAgentInstalled && !deps.isAgentInstalled(requestedAgent)) {
    throw new Error(
      `Agent '${requestedAgent}' is not installed (binary not found on PATH). Install it or pick another with --agent.`,
    );
  }

  // Fail closed, before any worktree or tab exists: an agent without a launcher below would run outside its
  // worktree with no task record.
  if (!deps.resolveAgent(requestedAgent)) {
    throw new Error(`Unknown agent '${requestedAgent}'. Known: claude, codex, gemini, opencode.`);
  }
  if (!CREW_LAUNCHER_AGENTS.includes(requestedAgent)) {
    throw new Error(`Agent '${requestedAgent}' has no crew launcher. Crews run on ${CREW_LAUNCHER_AGENTS.join(", ")}; pick one with --agent.`);
  }

  // Crews run in an isolated worktree+branch by default so multiple parallel
  // crews never collide on a shared HEAD (#296). Pass shared:true (CLI: --shared)
  // for small/one-off tasks that should run on the root checkout.
  let base = "";
  if (!input.shared) {
    base = input.base ?? resolveWorktreeBase(proj.path);
    deps.onBaseResolved?.(base);
  }

  const spawnCwd = !input.shared
    ? addWorktree({
        repoRoot: proj.path,
        worktreeDir: config.defaults.worktreeDir ?? ".worktrees",
        project: input.project,
        name,
        base,
        ...(input.reuseWorktree ? { reuse: true } : {}), ...(input.base ? { stacked: true } : {}),
      })
    : proj.path;

  // #458: For isolated-worktree spawns with a task file, copy the file into the
  // worktree root so the crew can find it via `Read ./<basename>` without having
  // to discover the main checkout path. Use a short first-turn message referencing
  // the local path to avoid large-paste issues on big task files.
  // Guards: skip for --shared (file is in the main checkout, already reachable),
  // skip for stdin ('-') since there is no file to copy.
  // Claude crews skip the copy: their brief is stored with the task (brief.md
  // in the per-task state dir), never as an untracked file in the worktree.
  let firstTurnTask = input.task;
  if (input.taskFile && input.taskFile !== "-" && !input.shared && requestedAgent !== "claude") {
    const absTaskFile = path.resolve(input.taskFile);
    const basename = path.basename(absTaskFile);
    fs.copyFileSync(absTaskFile, path.join(spawnCwd, basename));
    firstTurnTask = `Read ./${basename} to get your task brief, then execute it.`;
  }

  const agentName = requestedAgent;
  const agent = deps.resolveAgent(agentName)!;

  const crewRoleCfg = config.defaults.roles?.crew;
  const roleBackend = crewRoleCfg && crewRoleCfg.agent === agent.name ? crewRoleCfg.backend : undefined;
  const backend = resolveBackend(input.backend, route?.backend, roleBackend);
  assertBackendUsable({ backend, agent: agent.name, router: config.defaults.router });
  deps.onBackendResolved?.({ backend });

  // Codex: route through the interactive control-plane daemon (PR #98) instead
  // of the print-mode CLI path. The dispatched task is driven via the
  // crew-attach renderer running in the captain tab, so 'crew send' / 'crew
  // read' / 'crew close' work identically to the Claude crew UX.
  if (agentName === "codex") {
    const codexRoleFile = path.join(TEMPLATES_DIR, `crew.${agent.templateSuffix}.md`);
    const roleInstructions = fs.existsSync(codexRoleFile)
      ? fs.readFileSync(codexRoleFile, "utf8")
      : undefined;
    return runCodexInteractiveSpawn({
      project: input.project,
      task: input.task,
      firstTurn: firstTurnTask !== input.task ? firstTurnTask : undefined,
      cwd: spawnCwd,
      runtime: deps.runtime,
      workspaceId: captain.id,
      name,
      direction: input.direction ?? "tab",
      approvalPolicy: input.approvalPolicy,
      roleInstructions,
      dispatchCrew: deps.dispatchCrew,
      sendCodexFirstTurn: deps.sendCodexFirstTurn,
    });
  }

  const promptFile = path.join(TEMPLATES_DIR, `crew.${agent.templateSuffix}.md`);
  // Honor configured model routing only when the spawn agent matches the
  // configured role agent — model names are agent-specific. Cross-agent crews
  // fall back to the agent's own default to avoid passing an invalid model arg.
  const crewRole = config.defaults.roles?.crew;
  const configModel = crewRole && crewRole.agent === agent.name ? crewRole.model : undefined;
  const crewModel = resolveRouterModel(
    input.model ?? route?.model ?? configModel,
    agent.name,
    config.defaults.router,
  );
  // Thinking level is claude-only, so — unlike model — it has no routing-rule
  // source; explicit flag beats defaults.roles.crew.thinking, else omitted.
  const crewThinking = input.thinking ?? config.defaults.roles?.crew?.thinking;

  if (agentName !== "claude") {
    deps.onModelResolved?.({ agentName, model: crewModel });
  }

  // Claude crews route through the control-plane daemon (PR #85) so the captain
  // learns terminal state via `squadrant crew status`. The cmux tab still does
  // the actual CLI launch — the daemon doesn't own Claude's PID. Hook bridge
  // (per-crew settings.json → Stop/SubagentStop/SessionEnd → squadrant crew _hook)
  // keeps the daemon's heartbeat fresh; `squadrant crew signal done` emits
  // terminal state.
  if (agentName === "claude") {
    const routerEnv = await resolveClaudeRouterEnv(backend, input.project, crewModel, config, deps);
    ensureSocksDir();
    // Same directory as the crews' own sockets — receipts are only delivered
    // within one socket namespace, so our listener must live there too.
    const messagingSocketPath = path.join(CC_SOCKS_DIR, `squadrant-${randomUUID()}.sock`);
    // Pre-generated so the TaskRecord knows the session (and its transcript)
    // from dispatch; passed as --session-id at launch.
    const sessionId = randomUUID();
    // #1311: until claude is up its tab holds only a shell, which a resume would close as a dead one.
    claims.push(claimResume(sessionId, `Crew '${name}'`, "started"));

    const rec = await deps.dispatchCrew({
      provider: "claude",
      mode: "interactive",
      project: input.project,
      cwd: spawnCwd,
      task: input.task,
      name,
      messagingSocketPath,
      sessionId,
    });
    // The first turn is a launch-time init prompt (a real user turn, not a
    // peer message): brief.md + init.md in the per-task state dir, init.md
    // expanded into claude's positional arg by the pane's shell. If the files
    // can't be written, the peer → pane first-turn send below is the fallback.
    let initPrompt: ReturnType<typeof writeInitPrompt> | undefined;
    try {
      initPrompt = writeInitPrompt({
        stateRoot: stateRoot(),
        project: input.project,
        taskId: rec.id,
        brief: input.task,
        fromFile: !!input.taskFile,
        completionProtocol: buildCompletionProtocol(rec.id, input.project, "claude"),
      });
    } catch (e) {
      process.stderr.write(`(init prompt not written, falling back to a first-turn send: ${(e as Error).message})\n`);
    }
    // #1064: what a later `crew resume` needs to relaunch this crew exactly like this spawn.
    writeCrewResumeInfo(input.project, rec.id, { model: crewModel, thinking: crewThinking, backend });
    const { pane, title, hooksInstalled, preLaunchScreen } = await launchClaudeCrewPane({
      config, deps, agent, project: input.project, name, taskId: rec.id, cwd: spawnCwd, workspaceId: captain.id, prompt: input.task,
      direction: input.direction ?? "tab", promptFile, messagingSocketPath, session: { kind: "new", id: sessionId },
      backend, routerEnv, crewModel, crewThinking,
      ...(initPrompt ? { initPromptFile: initPrompt.initPath, addDirs: [initPrompt.briefDir] } : {}),
    });
    let sendPromise: Promise<{ delivered: boolean; agentNotStarted?: boolean }>;
    if (initPrompt) {
      // Nothing to send: claude submits the queued init prompt itself as soon as
      // it registers (past the folder-trust panel), so "booted" stands in for the
      // spawn-side delivery hint. The UserPromptSubmit hook still stamps the real
      // firstTurnConfirmedAt, and the daemon's #466 self-heal resends init.md if
      // that never lands.
      sendPromise = (deps.watchClaudeBoot
        ? deps.watchClaudeBoot({ pane, messagingSocketPath }).catch(() => /* harmless: not booted is the answer, and the next way is tried */ ({ booted: false }))
        : Promise.resolve({ booted: true })
      ).then((b: { booted: boolean; agentNotStarted?: boolean }) => ({ delivered: b.booted, agentNotStarted: b.agentNotStarted }));
    } else {
      // #730: spill an oversized first-turn to a temp file rather than risking a
      // truncated paste — see FIRST_TURN_INLINE_MAX_BYTES above.
      const claudeFirstTurn = spillOversizedFirstTurn(firstTurnTask, rec.id);
      // #917: peer channel first — the brief goes in whole (no spill, no
      // single-line flattening). Only a `fallback` result reaches the pane path.
      const peerBrief = frameFirstTurn(`${firstTurnTask}\n\n${buildCompletionProtocol(rec.id, input.project, "claude")}`, { project: input.project, taskId: rec.id });
      const peerResult = deps.sendFirstTurnPeer
        ? await deps.sendFirstTurnPeer({ pane, taskId: rec.id, project: input.project, messagingSocketPath, message: peerBrief }).catch((): PeerFirstTurnResult => /* harmless: the next way is tried */ ({ kind: "fallback" }))
        : ({ kind: "fallback" } as PeerFirstTurnResult);
      // #1246: before the pane, try the in-session module with the same whole brief.
      const viaPlugin = peerResult.kind === "fallback" && deps.sendFirstTurnPlugin
        ? await deps.sendFirstTurnPlugin({ taskId: rec.id, project: input.project, name, message: peerBrief }).catch(() => /* harmless: typed into the pane, as without the module */ "typed-ok" as const)
        : "typed-ok";
      if (viaPlugin === "unknown") {
        process.stderr.write(`(first turn for crew '${name}': the in-session module may have it, delivery unconfirmed — not pasting; the daemon resends it if it never lands)\n`);
      }
      sendPromise = viaPlugin === "sent"
        ? Promise.resolve({ delivered: true })
        : viaPlugin === "unknown"
        ? Promise.resolve({ delivered: false })
        : peerResult.kind === "fallback"
        ? deps.sendFirstTurn(pane, frameFirstTurn(`${claudeFirstTurn}\n\n${buildCompletionProtocol(rec.id, input.project, "claude")}`, { project: input.project, taskId: rec.id }), preLaunchScreen)
        : Promise.resolve({ delivered: peerResult.kind === "delivered" });
    }
    let agentNotStarted = false;
    const scrapeDelivered = sendPromise.then((r) => { agentNotStarted = !!r.agentNotStarted; return r.delivered; }).catch(() => /* harmless: not delivered is the answer, and it is looked at below */ false);
    // #466/#745: surface non-delivery explicitly instead of silently returning
    // success — but when hooks are installed, the hook's daemon-side
    // confirmation is PRIMARY (see pollFirstTurnConfirmedAt above): the scrape
    // is raced against it rather than trusted on its own, so a scrape failure
    // alone can never produce the false-negative warning.
    const cancelHookPoll = { stopped: false };
    const delivered = hooksInstalled && deps.getTaskRecord
      ? await firstTrueOrBothFalse(
          scrapeDelivered,
          pollFirstTurnConfirmedAt(deps.getTaskRecord, input.project, rec.id, scrapeDelivered, cancelHookPoll),
          FIRST_TURN_HOOK_CONFIRM_MAX_MS,
        )
      : await scrapeDelivered;
    cancelHookPoll.stopped = true;
    if (agentNotStarted) await failAgentNotStarted(deps, input.project, rec.id, name, agent.name);
    if (delivered && !hooksInstalled) {
      // #472: hooks unavailable — scrape is the only confirmation source for this crew.
      await deps.emitEvent?.(input.project, { type: "task.first-turn.confirmed", id: rec.id });
    }
    // When hooksInstalled=true: UserPromptSubmit hook stamps firstTurnConfirmedAt.
    return { ...pane, title, ...(delivered ? {} : { warning: crewNotDelivered(input.project, name) }) };
  }

  // Opencode crews route through the control-plane daemon so the captain learns
  // terminal state via `squadrant crew status`. No hook bridge (opencode has no
  // hooks); the crew template instructs explicit `squadrant crew signal done|blocked|failed`.
  if (agentName === "opencode") {
    // Bind the crew's embedded opencode HTTP server on a known port so the
    // daemon's SSE bridge can subscribe to /event for turn-end detection.
    const serverPort = await deps.getFreePort();
    const rec = await deps.dispatchCrew({
      provider: "opencode",
      mode: "interactive",
      project: input.project,
      cwd: spawnCwd,
      task: input.task,
      name,
      // opencode has no heartbeat hook, so a normal budget would false-stall
      // every crew after 5min; use a 24h budget to effectively disable stall
      // detection. The SSE bridge (serverPort) provides turn-end liveness.
      budgetMs: 86400000,
      serverPort,
    });
    // #828 P6-C phase 2: gate on + engine=auto-gate + credential present ⇒
    // launch through the package's opencode adapter instead of bare `opencode`.
    // Sole owner of permission-answering in that case — CP3's own --approval
    // gate must not also race it for the same permission.asked event, so it is
    // suppressed (with a note) rather than left to answer the same prompt twice.
    const gateDecision = decideOpencodeGateWrap({
      config,
      env: deps.env,
      hasCredential: deps.hasAutoGateCredential,
    });
    if (gateDecision.warn) {
      process.stderr.write(`⚠️  gate: ${gateDecision.reason} — launching opencode crew '${name}' directly (P6-C safety fallback)\n`);
    }
    if (input.approval && gateDecision.wrap) {
      process.stderr.write(`ℹ️  gate: auto-gate owns permission answering for crew '${name}' — the --approval flag is a no-op while the gate is on\n`);
    }
    // #828: a wrapped crew must actually ASK for bash/edit, else opencode never
    // emits permission.asked and the auto-gate watcher has nothing to decide.
    // An "ask" verdict from auto-gate leaves the prompt open → SSE bridge
    // surfaces it as task.approval.requested → blocked to the captain.
    const opencodeConfigPath = deps.writeOpencodeConfig({
      stateRoot: stateRoot(),
      project: input.project,
      taskId: rec.id,
      // CP3 opt-in: --approval gates bash so the captain approves shell commands.
      ...(gateDecision.wrap
        ? { gateBash: true, gateEdit: true }
        : input.approval ? { gateBash: true } : {}),
    });
    const cliCommand = gateDecision.wrap
      ? buildOpencodeGateRunCommand({ port: serverPort })
      : agent.buildCommand({
          prompt: input.task,
          workdir: spawnCwd,
          role: "crew",
          promptFile,
          interactive: true,
          model: crewModel,
          port: serverPort,
        });
    const direction: PanePlacement = input.direction ?? "tab";
    const title = titleFor(input.project, name);
    const pane = await deps.runtime.newPane({ workspaceId: captain.id, direction, title });
    const envPrefix = `${roleEnvPrefix(config.defaults.roles?.crew?.env)}${isolatedSessionEnvPrefix()}SQUADRANT_CREW_TASK_ID=${rec.id} SQUADRANT_CREW_PROJECT=${input.project}`;
    await deps.runtime.sendToPane(pane, boundedLaunchLine(`cd ${shellQuote(spawnCwd)} && ${envPrefix} OPENCODE_CONFIG=${opencodeConfigPath} ${niceCrewCommand(cliCommand)}`));
    const preLaunchScreen = (await deps.runtime.readPaneScreen(pane)) ?? "";
    const opencodeResult = await deps.sendFirstTurn(pane, frameFirstTurn(`${firstTurnTask}\n\n${buildCompletionProtocol(rec.id, input.project, "opencode")}`, { project: input.project, taskId: rec.id }), preLaunchScreen, {
      // #235: confirm-on-delivery — sendFirstTurnWhenReady polls until the idle
      // splash leaves the screen, re-sending every ~3s to cover slow boots
      // without duplicating the task. See crew-pane.ts SPLASH_MAX_CHECKS/EVERY_N.
      // #499: match a stable substring ("ask anything", case/whitespace/ellipsis
      // -insensitive via screenHasSplashMarker) rather than the exact wording —
      // opencode's real placeholder rotates through example prompts and uses
      // three ASCII dots ("Ask anything...") or a longer command hint ("Ask
      // anything, / for commands, @ for context..."), never the literal
      // "Ask anything…" (U+2026) this used to hardcode, which never matched.
      splashMarker: "Ask anything",
    } satisfies TurnAcceptanceConfig);
    if (opencodeResult.agentNotStarted) await failAgentNotStarted(deps, input.project, rec.id, name, agent.name);
    // #466: surface non-delivery; emit confirmed event on success.
    if (opencodeResult.delivered) await deps.emitEvent?.(input.project, { type: "task.first-turn.confirmed", id: rec.id });
    return { ...pane, title, ...(opencodeResult.delivered ? {} : { warning: crewNotDelivered(input.project, name) }) };
  }

  // Unreachable: every agent in CREW_LAUNCHER_AGENTS returned above.
  throw new Error(`Agent '${agentName}' has no crew launcher.`);
}

// ─── runCrewResume (#1064) ────────────────────────────────────────────────────

export interface CrewResumeInput {
  project: string;
  /** Crew name, or its task id (full, or a prefix of 8+ characters). */
  target: string;
  /** Delivered as the resumed session's next turn (a launch-time prompt). Absent ⇒ no new turn. */
  message?: string;
  direction?: PanePlacement;
}

export interface CrewResumeDeps extends Pick<CrewSpawnDeps, "runtime" | "resolveAgent" | "writeSettingsLocal" | "writeRouterSettings" | "routerCredentials" | "watchClaudeBoot"> {
  /** #1306: does an agent process run this session id right now? */
  agentRuns?(sessionId: string): boolean;
  /** Resolves once nothing is closing this crew: a closing that runs now removes the worktree it would open in. */
  waitForClosing?(taskId: string): Promise<void>;
  listTasks(project: string): Promise<TaskRecord[]>;
  emitEvent(project: string, event: ControlEvent): Promise<void>;
}

/** The crew's task: by id / id prefix, else the most recent task with that name. */
export function findCrewTask(tasks: TaskRecord[], target: string): TaskRecord | undefined {
  const byId = tasks.filter((t) => t.id === target || (target.length >= 8 && t.id.startsWith(target)));
  if (byId.length === 1) return byId[0];
  const byName = tasks.filter((t) => t.name === target);
  return byName.length > 0 ? pickMostRecentTask(byName) : undefined;
}

/**
 * `crew resume` (#1064): reopen a closed crew in a new tab with its recorded
 * claude session, through the same launch as spawn (`launchClaudeCrewPane`): same
 * env, flags, settings/hooks, socket and task, `--resume <sessionId>` instead of
 * `--session-id`, and no new first turn unless `message` is given. The SAME
 * TaskRecord is reopened (awaiting-input, or working with a message); its
 * messaging socket path is reused, so `crew send`, receipts and lifecycle
 * events route to the resumed session unchanged.
 */
export async function runCrewResume(
  input: CrewResumeInput,
  config: SquadrantConfig,
  deps: CrewResumeDeps,
): Promise<{ pane: PaneRef & { title: string }; task: TaskRecord; state: "awaiting-input" | "working" }> {
  const claims: (() => void)[] = [];
  try {
    return await resumeCrew(input, config, deps, claims);
  } finally {
    claims.forEach((release) => release());
  }
}

async function resumeCrew(
  input: CrewResumeInput,
  config: SquadrantConfig,
  deps: CrewResumeDeps,
  claims: (() => void)[],
): Promise<{ pane: PaneRef & { title: string }; task: TaskRecord; state: "awaiting-input" | "working" }> {
  const proj = config.projects[input.project];
  if (!proj) throw new Error(`Project '${input.project}' not found. Run 'squadrant projects list'.`);
  const captain = await deps.runtime.status(workspaceTitles(input.project, proj));
  if (!captain) {
    throw new Error(`Workspace '${workspaceTitle(input.project, proj)}' is not running. Run 'squadrant launch ${input.project}' first.`);
  }
  const tasks = await deps.listTasks(input.project);
  const task = findCrewTask(tasks, input.target);
  if (!task) throw new Error(`No crew task '${input.target}' in ${input.project}. Run 'squadrant crew tasks ${input.project}'.`);
  const name = task.name;
  if (!name) throw new Error(`Task ${task.id.slice(0, 8)} has no crew name (recorded before names existed), so it cannot be reopened as a crew tab.`);
  if (task.provider !== "claude") {
    throw new Error(`Crew '${name}' runs ${task.provider}; squadrant can resume only claude crews (a recorded session to reopen) today. Spawn a new crew instead.`);
  }
  if (!task.sessionId || !task.messagingSocketPath) {
    throw new Error(`Crew '${name}' has no recorded ${task.sessionId ? "messaging socket" : "session id"} (spawned before v0.32), so it cannot be resumed. Spawn a new crew instead.`);
  }
  claims.push(claimResume(task.sessionId, `Crew '${name}'`));
  await deps.waitForClosing?.(task.id);
  const tab = await findCrewPane(deps.runtime, captain.id, input.project, name);
  await clearForReopen(deps, { what: `Crew '${name}'`, sessionId: task.sessionId, tab: tab ?? undefined });
  // maxCrew counts live crew tabs; operator-held crews are not counted (same rule as `crew list`).
  const held = new Set(tasks.filter((t) => t.operatorHold && t.name).map((t) => t.name!));
  const live = (await listCrewPanes(deps.runtime, captain.id, input.project)).filter((p) => !held.has(nameFromTitle(input.project, p.title!)));
  if (live.length >= config.defaults.maxCrew) {
    throw new Error(`maxCrew reached (${live.length}/${config.defaults.maxCrew} live crews). Close one before resuming '${name}'.`);
  }
  const agent = deps.resolveAgent("claude");
  if (!agent) throw new Error("Unknown agent 'claude'.");

  // A worktree crew whose worktree was pruned (crew close removes it; the branch stays).
  const cwd = task.cwd ?? proj.path;
  const info = readCrewResumeInfo(input.project, task.id);
  if (cwd !== proj.path && !fs.existsSync(cwd)) {
    restoreWorktree(proj.path, cwd, info?.branch ?? crewBranch(path.basename(cwd).slice(input.project.length + 1)));
  }

  // Same model/effort/backend as the spawn (resume.json); a crew spawned before it gets today's config.
  const crewRole = config.defaults.roles?.crew;
  const crewModel = info ? info.model : resolveRouterModel(crewRole?.agent === "claude" ? crewRole.model : undefined, "claude", config.defaults.router);
  const crewThinking = info ? info.thinking : crewRole?.thinking;
  const backend: BackendMode = info?.backend ?? "native";
  assertBackendUsable({ backend, agent: "claude", router: config.defaults.router });
  const routerEnv = await resolveClaudeRouterEnv(backend, input.project, crewModel, config, deps);

  let initPromptFile: string | undefined;
  if (input.message) {
    const file = path.join(taskStateDir(stateRoot(), input.project, task.id), "resume.md");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, frameMessage({ from: `captain:${input.project}`, project: input.project, kind: "crew.send", task: task.id.slice(0, 8) }, input.message), { mode: 0o600 });
    initPromptFile = file;
  }
  const bDir = briefDir(stateRoot(), input.project, task.id);

  // Reopen BEFORE launching: hooks from the resumed session must land on a live task, not be absorbed by a terminal one.
  const state = input.message ? "working" : "awaiting-input";
  await deps.emitEvent(input.project, { type: "task.reopened", id: task.id, ...(input.message ? {} : { awaitingInput: true as const }) });

  ensureSocksDir();
  fs.rmSync(task.messagingSocketPath, { force: true });
  // The record is open again by now: a launch that fails must not leave it looking so.
  const failed = async (e: unknown): Promise<never> => {
    await deps.emitEvent(input.project, { type: "task.failed", id: task.id, error: `resume failed: ${(e as Error).message}` }).catch(() => { /* harmless: the failure itself is thrown below */ });
    throw e;
  };
  const { pane, title } = await launchClaudeCrewPane({
    config, deps, agent, project: input.project, name, taskId: task.id, cwd, workspaceId: captain.id,
    direction: input.direction ?? "tab", promptFile: path.join(TEMPLATES_DIR, `crew.${agent.templateSuffix}.md`),
    prompt: (await readTaskBrief(stateRoot(), task)).text,
    messagingSocketPath: task.messagingSocketPath, session: { kind: "resume", id: task.sessionId },
    backend, routerEnv, crewModel, crewThinking,
    ...(initPromptFile ? { initPromptFile } : {}),
    ...(fs.existsSync(bDir) ? { addDirs: [bDir] } : {}),
  }).catch(failed);
  const boot = deps.watchClaudeBoot
    ? await deps.watchClaudeBoot({ pane, messagingSocketPath: task.messagingSocketPath }).catch(() => /* harmless: not booted is the answer, and it is looked at below */ ({ booted: false, agentNotStarted: false }))
    : { booted: true };
  if (boot.agentNotStarted) await failAgentNotStarted(deps, input.project, task.id, name, "claude");
  if (!boot.booted) {
    // Same rule as a side resume. The task is not failed: a claude that comes up late goes on in it.
    if (!deps.agentRuns?.(task.sessionId)) {
      throw new Error(`claude did not come up in the tab '${title}'; look at that tab for its own message. The crew task stays ${state}, so a claude that comes up late goes on there.`);
    }
    process.stderr.write(`⚠️  Crew '${name}' resumed but claude has not registered yet — check 'squadrant crew read ${input.project} ${name}'.\n`);
  }
  return { pane: { ...pane, title }, task, state };
}

// ─── crew session operations ──────────────────────────────────────────────────

// #574: the single record-selection rule for "which task record is THE record
// for this crew name" when duplicates exist (e.g. an orphaned record left by a
// close/respawn race, #513). Every call site that resolves a crew name to a
// task record MUST go through this helper — runCrewSend and runCrewClose used
// to each inline their own pick (first-match vs most-recent), and disagreed on
// live vs. stale duplicates, causing the two sides of a crew's lifecycle to
// silently track different ids.
function pickMostRecentTask(tasks: TaskRecord[]): TaskRecord {
  return tasks.reduce((a, b) => ((b.createdAt ?? 0) > (a.createdAt ?? 0) ? b : a));
}

/** A session that was opened; `warning` says it is open without what it was started for. */
export type SpawnedPane = PaneRef & { warning?: string };

/** The success reply of `crew spawn` / `side spawn` and their MCP tools. */
export const spawnedText = (what: "Crew" | "Side session" | "Captain", p: { title?: string; surfaceId: string; warning?: string }): string =>
  [`✔ ${what} '${p.title}' spawned (${p.surfaceId})`, ...(p.warning ? [`⚠️  ${p.warning}`] : [])].join("\n");

const crewNotDelivered = (project: string, name: string, why?: string): string =>
  `First turn not delivered to crew '${name}'${why ? ` (${why})` : ""}: it is open but does not have its task. Send it with: squadrant crew send ${project} ${name} "<the task>"`;

/** #1073: how far a `crew send` got. Absent = delivered and confirmed. */
export type SendDelivery = "queued" | "unconfirmed";

/** The success line for `crew send` / `crew_send`; the wording names the delivery state honestly. */
export function crewSendLine(project: string, name: string, delivery?: SendDelivery): string {
  if (delivery === "queued") return `✔ Queued for ${project}:${name} — the crew is mid-turn; it handles the message when its turn ends`;
  if (delivery === "unconfirmed") return `✔ Accepted by ${project}:${name} — receipt not confirmed (no turn observed yet)`;
  return `✔ Sent to ${project}:${name}`;
}

export async function runCrewSend(
  project: string,
  name: string,
  message: string,
  runtime: RuntimeDriver,
  workspaceId: string,
  deps: {
    listTasks(project: string): Promise<TaskRecord[]>;
    emitEvent(project: string, event: ControlEvent): Promise<void>;
    // Optional confirmed-submit override (#448). When provided, used instead of
    // runtime.sendToPane so the caller can inject paste-settle-Enter hardening.
    // Falls back to runtime.sendToPane when absent (preserves existing behaviour
    // for callers that don't inject it, e.g. unit tests).
    sendToPane?: (pane: PaneRef, message: string) => Promise<{ delivered: boolean; blockedByModal?: boolean; reason?: "no-agent" }>;
    // #516: optional side-effect-free precheck for an open AskUserQuestion/
    // permission modal. Checked BEFORE the daemon-state emit block below so a
    // modal-blocked send is a true no-op on daemon state, not just on the pane.
    // Deliberately separate from sendToPane: that closure only reports
    // blockedByModal AFTER attempting delivery, which is too late here — the
    // emit block must never run for a message that never reached the crew.
    isBlockedByModal?: (pane: PaneRef) => Promise<boolean>;
    /**
     * #667: one channel per agent with a native control API. Selected by the
     * crew's own provider — slice 2 shipped a single channel because opencode was
     * the only implementation; slice 3 adds claude, so selection is explicit.
     */
    controlChannels?: ControlChannel[];
    /** Per-agent rollout position. Absent ⇒ always "off". */
    controlChannelMode?: (agent: string) => ControlChannelMode;
    /** Where channel decisions and disagreements are recorded. */
    onChannelLog?: (msg: string) => void;
    /** #1246: offer the framed text to the crew's in-session module; true when it took it. Tried for claude tasks before the pane. */
    pluginSubmit?: (target: { role: "crew"; taskId: string }, text: string, label: string) => Promise<boolean>;
    /**
     * t120: a codex crew runs in the daemon, and its pane (`crew attach`) only shows it. `say` resolves once codex
     * accepted the text; `asks`: codex waits for an answer, and would read the text only after it.
     */
    codex?: { say(taskId: string, text: string): Promise<void>; asks(taskId: string): Promise<boolean> };
  },
  opts?: { force?: boolean }
): Promise<{ reopened: boolean; stateWarning?: string; delivery?: SendDelivery }> {
  const crew = await findCrewPane(runtime, workspaceId, project, name);
  if (!crew) {
    throw new Error(`Crew '${name}' not found for ${project}. Run 'squadrant crew list ${project}'.`);
  }
  // #592: the old "wait for the prompt to close" advice was unactionable — it
  // only closes when answered, and answering is exactly what this refusal
  // blocks. Point at the deliberate escape hatch instead.
  const blockedByModalMessage = () =>
    `Crew '${name}' has an interactive prompt open (AskUserQuestion/permission) — message NOT delivered, to avoid confirming its default option. To answer it deliberately: squadrant crew read ${project} ${name} to see the options, then squadrant crew answer ${project} ${name} <n>.`;
  // #1098: the pane holds no agent (it exited), so nothing was typed; relaunching is the fix.
  const noAgentMessage = () =>
    `Message to crew '${name}' NOT delivered: no agent input box is visible in that pane (nothing was typed). Check 'squadrant crew read ${project} ${name}'; if the agent exited, close and respawn it.`;

  let task: TaskRecord | undefined;
  let lookupError: string | undefined;
  try {
    const matches = (await deps.listTasks(project)).filter((t) => t.name === name);
    task = matches.length > 0 ? pickMostRecentTask(matches) : undefined;
  } catch (e) {
    // Crews without a daemon or offline daemon still receive the sent message,
    // but the caller is told (#1124: it used to report a plain success).
    lookupError = (e as Error).message;
  }

  const codex = task?.provider === "codex" ? deps.codex : undefined;
  // What a codex crew's pane shows is output, never a dialog.
  if (!codex && deps.isBlockedByModal && (await deps.isBlockedByModal(crew))) {
    throw new Error(blockedByModalMessage());
  }

  if (task && task.operatorHold && !opts?.force) {
    const heldForMin = Math.round((Date.now() - task.operatorHold.since) / 60000);
    throw new Error(
      `Crew '${name}' is under operator takeover (held ${heldForMin}m` +
        `${task.operatorHold.note ? `: ${task.operatorHold.note}` : ""}). ` +
        `The operator is working in that tab — sending a message disrupts their conversation. ` +
        `Ask them to run 'squadrant crew handback ${project} ${name}', or pass --force if they told you to.`,
    );
  }

  // #745: a spawn-side delivery-confirmation false negative used to send the
  // captain a "First turn not delivered — re-send" warning even when the task
  // genuinely landed (confirmed independently by the crew's own hook). Following
  // that guidance re-sends the identical task text, running it twice. Once the
  // daemon has confirmed the first turn landed (firstTurnConfirmedAt), re-sending
  // the exact same task text can only be that stale remediation advice — refuse
  // it instead of silently duplicating the task. Any other message (a genuine
  // follow-up) is unaffected. Excludes blocked/awaiting-input/review so this
  // never touches the task.blocked reopen path below.
  const isAttentionState = task?.state === "blocked" || task?.state === "awaiting-input" || task?.state === "review";
  // The record holds a title; the brief it was sent from is brief.md / the dispatch entry.
  if (task && !isAttentionState && task.firstTurnConfirmedAt && (await readTaskBrief(stateRoot(), task)).text === message) {
    throw new Error(
      `Crew '${name}' already confirmed receipt of this task — its first turn was delivered and is not being re-sent to avoid running it twice. ` +
        `If you have new instructions, send different text.`,
    );
  }

  // Before the task's state changes: codex would hold the message, and the record would no longer show the block.
  if (codex && task) {
    const asks = await codex.asks(task.id).catch((e: Error) => {
      throw new Error(`Message to crew '${name}' NOT delivered: the daemon could not be asked about it (${e.message}).`);
    });
    if (asks) {
      throw new Error(
        `Crew '${name}' waits for an answer (an approval or a question of codex) — message NOT delivered, because codex would read it only after that. ` +
          `Answer it in the crew's tab first; 'squadrant crew read ${project} ${name}' shows it.`,
      );
    }
  }

  // Best-effort attention-state handling before delivering the captain's answer.
  // Terminal task (done/failed): reopen so the next signal done fires CREW DONE (#148).
  // Blocked task: emit task.started to clear blocked→working so a subsequent real
  // permission prompt re-fires CREW BLOCKED (#182).
  // #595: `reopened` is reported back to the caller (CLI output) so it can
  // truthfully confirm a reopen happened instead of a bare "✔ Sent" that gave
  // no signal either way — the guard message that tells a blocked crew to
  // "ask the captain to run crew send to reopen it" is only actually true if
  // that outcome is visible, not silently swallowed with everything else.
  let reopened = false;
  let stateWarning: string | undefined = lookupError
    ? `task lookup failed (${lookupError}) — the daemon never saw this send, so the crew's next signal may be ignored`
    : undefined;
  try {
    if (task) {
      if (TERMINAL_STATES.has(task.state)) {
        await deps.emitEvent(project, { type: "task.reopened", id: task.id });
        reopened = true;
      } else {
        // #599: feedback on a 'review' task is the reject path — clear it back
        // to working the same way an answer clears 'blocked'.
        // #1032: every other live state (working/stalled/awaiting-input) gets it too,
        // so the daemon marks the crew's next turn-end as the reply to this send.
        await deps.emitEvent(project, { type: "task.started", id: task.id });
      }
    }
  } catch (e) {
    // The message is still delivered (crews without a daemon or offline daemon keep working), but a failed
    // reopen/started must never be reported as a success (#595, #1069): the caller gets `stateWarning`.
    stateWarning = `task state not updated (${(e as Error).message}) — the daemon never saw this send, so the crew's next signal may be ignored`;
  }
  // Sender frame (#1029): the crew's harness shows socket input as an anonymous peer, so the
  // body names the captain. Framed after the #745 duplicate-task check, which compares raw text.
  const framed = frameMessage(
    { from: `captain:${project}`, project, kind: "crew.send", task: task?.id.slice(0, 8) },
    message,
  );
  if (codex && task) {
    try {
      await codex.say(task.id, framed);
    } catch (e) {
      const why = (e as Error).message;
      throw new Error(
        isDeliveryUnknownError(e)
          ? `Codex did not confirm the message to crew '${name}' (${why}). It may have arrived: look with 'squadrant crew read ${project} ${name}' before you send it again.`
          : `Message to crew '${name}' NOT delivered: ${why}`,
      );
    }
    return { reopened, ...(stateWarning ? { stateWarning } : {}) };
  }
  const deliver: (pane: PaneRef, msg: string) => Promise<{ delivered: boolean; blockedByModal?: boolean; reason?: "no-agent" }> =
    deps.sendToPane ?? ((pane, msg) => runtime.sendToPane(pane, msg).then(() => ({ delivered: true })));

  // ── #667 slice 2: control channel ────────────────────────────────────────
  // Three positions, resolved per send from the crew's own provider:
  //   off     the block below is not entered at all
  //   shadow  the pane still sends and still decides; the channel runs a
  //           NON-MUTATING probe and any disagreement is logged. Deliberately
  //           NOT a real channel send — that would deliver the message twice.
  //   on      the channel leads; the pane becomes the fallback
  const agent = task?.provider;
  const channel = agent ? deps.controlChannels?.find((c) => c.agent === agent) : undefined;
  // No channel for this provider (gemini, …) ⇒ off, regardless of config.
  // The flag cannot opt an agent in that has no implementation.
  const mode: ControlChannelMode =
    channel && agent && deps.controlChannelMode ? deps.controlChannelMode(agent) : "off";
  const channelLog = deps.onChannelLog ?? (() => {});
  // #1124: without a task record there is no channel to try; say so rather than switch paths silently.
  if (!task && deps.controlChannels?.length) {
    channelLog(`crew send ${name}: no task record${lookupError ? ` (${lookupError})` : ""} — control channel skipped, delivering by pane`);
  }

  if (mode === "on" && channel && task) {
    let outcome;
    try {
      outcome = await channel.send(task.id, framed);
      channelLog(`crew send ${name}: ${describeOutcome(outcome)}`);
    } catch (e) {
      channelLog(`crew send ${name}: threw, falling back to pane — ${(e as Error).message}`);
      outcome = { status: "gone" as const };
    }
    if (outcome.status === "held") {
      // Never retried, never fallen back — the operator must act. Retrying a
      // held message is how duplicates are manufactured.
      throw new Error(
        `Message to crew '${name}' is held: ${outcome.reason}. ` +
          `Resolve it in the crew's session, then re-send.`,
      );
    }
    if (!fallsBackToPane(outcome)) {
      // accepted / queued: it reached the agent. Done — do NOT also use the pane.
      // #1073: say which — a queued or unconfirmed message is not a confirmed one.
      const delivery: SendDelivery | undefined =
        outcome.status === "queued" ? "queued" : outcome.status === "accepted" && outcome.confirmed === false ? "unconfirmed" : undefined;
      return { reopened, ...(stateWarning ? { stateWarning } : {}), ...(delivery ? { delivery } : {}) };
    }
    // gone / unsupported: fall back to the pane ONCE, already logged above.
  }

  // #1246: the module is next after the channel (or first when the channel is off); never in shadow mode.
  if (mode !== "shadow" && task && task.provider === "claude" && deps.pluginSubmit) {
    if (await deps.pluginSubmit({ role: "crew", taskId: task.id }, framed, `${project}:${name}`)) {
      return { reopened, ...(stateWarning ? { stateWarning } : {}) };
    }
  }

  if (mode === "shadow" && channel && task) {
    // Probe FIRST so the comparison reflects the session's state at send time,
    // and so a slow probe cannot delay a message that already went out.
    let probe;
    try {
      probe = await channel.probe(task.id);
    } catch (e) {
      channelLog(`crew send ${name}: threw, falling back to pane — ${(e as Error).message}`);
      probe = { status: "gone" as const };
    }
    const { delivered: paneOk, blockedByModal: paneModal, reason: paneReason } = await deliver(crew, framed);
    const channelWouldSay = probe.status === "reachable" ? "deliverable" : probe.status;
    if (paneOk !== (probe.status === "reachable")) {
      // The measurement this mode exists for: countable evidence for #514/#657.
      channelLog(
        `crew send ${name}: DISAGREEMENT — pane=${paneOk ? "delivered" : "not delivered"}, ` +
          `channel=${channelWouldSay}`,
      );
    } else {
      channelLog(`crew send ${name}: agree (pane=${paneOk}, channel=${channelWouldSay})`);
    }
    if (paneModal) throw new Error(blockedByModalMessage());
    if (paneReason === "no-agent") throw new Error(noAgentMessage());
    if (!paneOk) {
      throw new Error(`Message not delivered to crew '${name}' — the paste/submit could not be confirmed. Re-send with 'squadrant crew send ${project} ${name}'.`);
    }
    return { reopened, ...(stateWarning ? { stateWarning } : {}) };
  }

  const { delivered, blockedByModal, reason } = await deliver(crew, framed);
  // #516 backstop: covers the TOCTOU window between the precheck above and this
  // delivery attempt, and callers that don't inject isBlockedByModal at all.
  if (blockedByModal) {
    throw new Error(blockedByModalMessage());
  }
  if (reason === "no-agent") throw new Error(noAgentMessage());
  if (!delivered) {
    // #566: a follow-up send has no self-heal sweep behind it — a stderr-only
    // warning let the CLI print "✔ Sent" and exit 0 for a message that was never
    // submitted. Throw so the caller fails loudly instead.
    throw new Error(`Message not delivered to crew '${name}' — the paste/submit could not be confirmed. Re-send with 'squadrant crew send ${project} ${name}'.`);
  }
  return { reopened, ...(stateWarning ? { stateWarning } : {}) };
}

export async function runCrewRead(
  project: string,
  name: string,
  runtime: RuntimeDriver,
  workspaceId: string,
): Promise<string> {
  const crew = await findCrewPane(runtime, workspaceId, project, name);
  if (!crew) {
    throw new Error(`Crew '${name}' not found for ${project}. Run 'squadrant crew list ${project}'.`);
  }
  return runtime.readPaneScreen(crew);
}

// #513: close's listTasks() lookup can race a same-name crew's own dispatch —
// closing immediately after spawn may snapshot the daemon before the task
// record is registered. A few short retries close that window without adding
// meaningful latency to the common (already-registered) case.
const CLOSE_LOOKUP_RETRIES = 3;
const CLOSE_LOOKUP_RETRY_DELAY_MS = 150;

function buildRecoveryHint(sessId: string | undefined, provider: string | undefined, worktreeCwd: string | undefined, project: string, name: string): string {
  if (!sessId || !worktreeCwd) return "";
  // opencode keeps sessions in a sqlite db so there is no transcript file path to print.
  if (provider === "claude") {
    const escaped = worktreeCwd.replace(/[^a-zA-Z0-9]/g, "-");
    const transcriptPath = path.join(os.homedir(), ".claude", "projects", escaped, `${sessId}.jsonl`);
    return `\ntranscript: ${transcriptPath}\nresume:     squadrant crew resume ${project} ${name}\n`;
  }
  return "";
}

export async function runCrewClose(
  project: string,
  name: string,
  runtime: RuntimeDriver,
  workspaceId: string,
  deps: {
    listTasks(project: string): Promise<TaskRecord[]>;
    emitEvent(project: string, event: ControlEvent): Promise<void>;
    closeCodexThread(taskId: string): Promise<void>;
    /** Injectable for tests; defaults to a real delay. */
    sleep?: (ms: number) => Promise<void>;
  },
  /** `keepWorktree`: only the session ends; what is in its worktree is no reason to refuse. */
  opts?: { force?: boolean; keepWorktree?: boolean }
): Promise<void> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // resolveCaptainWorkspace already validated the project exists; reload for its
  // root path so we can tell a worktree crew (cwd != root) from a root crew.
  const projRoot = loadConfig().projects[project]?.path;

  let matches: TaskRecord[] = [];
  try {
    matches = (await deps.listTasks(project)).filter((t) => t.name === name);
    // #513: the record may not be registered yet (close raced spawn's own
    // dispatch). Retry briefly before concluding this crew has no daemon task.
    for (let attempt = 0; attempt < CLOSE_LOOKUP_RETRIES && matches.length === 0; attempt++) {
      await sleep(CLOSE_LOOKUP_RETRY_DELAY_MS);
      matches = (await deps.listTasks(project)).filter((t) => t.name === name);
    }
  } catch {
    // harmless: swallow daemon errors — a crew without a daemon must still close.
  }

  let taskId: string | undefined;
  let worktreeCwd: string | undefined;
  let sessId: string | undefined;
  let provider: string | undefined;

  if (matches.length > 0) {
    // #513: a name can match more than one record (e.g. an orphaned record
    // left by a prior close that raced dispatch, followed by a same-name
    // respawn). Terminalize every non-terminal match so none linger to fire
    // a phantom stall/IDLE later. Reap/worktree cleanup below anchors
    // on the most-recently-dispatched match — the one the live pane belongs to.
    const primary = pickMostRecentTask(matches);
    taskId = primary.id;
    sessId = primary.sessionId;
    provider = primary.provider;
    if (primary.cwd && projRoot && primary.cwd !== projRoot) {
      worktreeCwd = primary.cwd;
    }

    if (primary.operatorHold && !opts?.force) {
      const heldForMin = Math.round((Date.now() - primary.operatorHold.since) / 60000);
      throw new Error(
        `Crew '${name}' is under operator takeover (held ${heldForMin}m` +
          `${primary.operatorHold.note ? `: ${primary.operatorHold.note}` : ""}). ` +
          `The operator is working in that tab — closing it kills their session and prunes the worktree. ` +
          `Ask them to run 'squadrant crew handback ${project} ${name}', or pass --force if they told you to.`,
      );
    }
  }

  // Pre-check dirty worktree before ANY mutation (#649)
  if (worktreeCwd && projRoot && !opts?.keepWorktree) {
    const dirty = worktreeDirtyFiles(worktreeCwd);
    if (dirty.length > 0 && !opts?.force) {
      const transcriptStr = buildRecoveryHint(sessId, provider, worktreeCwd, project, name);
      throw new Error(
        `Worktree '${worktreeCwd}' has uncommitted files:\n${dirty.map(f => `  ${f}`).join("\n")}\n` +
        `Why are they uncommitted? Commit them, or pass --force to destroy them.\n${transcriptStr}`
      );
    }
  }

  // Terminalize the daemon task FIRST — before (and independent of) finding the
  // cmux pane (#184, hardened for #139). Without this, non-terminal tasks
  // (blocked/working/awaiting-input) linger in the daemon ledger and keep firing
  // phantom CREW BLOCKED/IDLE/STALLED pushes. A DEAD crew's pane is already gone,
  // so gating terminalization on findCrew (the old order) left zombie records
  // dangling forever. 'cancelled' is terminal but NOT in ATTENTION_STATES, so
  // firePush stays silent — captain initiated the close.
  if (matches.length > 0) {
    try {
      for (const task of matches) {
        if (!TERMINAL_STATES.has(task.state)) {
          await deps.emitEvent(project, { type: "task.cancelled", id: task.id, reason: "closed by captain" });
        }
        // Codex teardown: the pane only hosts the `crew attach` renderer; the thread
        // (and its per-thread MCP servers) live on the shared app-server, so closing
        // the pane alone leaks them. Tell the daemon to archive the thread.
        if (task.provider === "codex") {
          await deps.closeCodexThread(task.id);
        }
      }
    } catch {
      // harmless: swallow daemon errors — a crew without a daemon must still close.
    }
  }

  // Close the cmux pane if it still exists. A dead crew's pane is already gone —
  // that is not an error (the record is terminalized above); proceed to reap
  // children / clean the worktree. Only a genuine miss (no pane AND no daemon
  // task) is a typo → surface the not-found error.
  const crew = await findCrewPane(runtime, workspaceId, project, name);
  let tabLeft: Error | undefined;
  if (crew) {
    try {
      await runtime.closePane(crew);
    } catch (e) {
      tabLeft = e as Error;
      process.stderr.write(`(pane close failed: ${(e as Error).message})\n`);
    }
  } else if (taskId === undefined) {
    throw new Error(`Crew '${name}' not found for ${project}. Run 'squadrant crew list ${project}'.`);
  }

  // Reap any surviving child processes (vitest workers, node subprocs, etc.)
  // that the cmux pane-close cascade may have missed.
  if (taskId !== undefined) {
    await reapCrewChildren(taskId);
  }

  // Auto-clean the crew's worktree AFTER its processes are gone, so we don't
  // yank a dir out from under a live shell. Best-effort: a failed removal must
  // not break close (the branch is preserved regardless).
  if (worktreeCwd && projRoot && !opts?.keepWorktree) {
    // #1064: the branch the crew left checked out, so `crew resume` recreates the worktree on it.
    const branch = worktreeBranch(worktreeCwd);
    if (branch && taskId) writeCrewResumeInfo(project, taskId, { branch });
    try {
      removeGeneratedWorktreeFiles(worktreeCwd);
      removeWorktree(projRoot, worktreeCwd, opts);
    } catch (e) {
      process.stderr.write(`(worktree remove failed: ${(e as Error).message})\n`);
    }
  }

  const hint = buildRecoveryHint(sessId, provider, worktreeCwd, project, name);
  if (hint) {
    process.stdout.write(hint);
  }
  // The cleanup above is done either way; a tab that is still there is not a close that worked.
  if (tabLeft) throw new Error(`Crew '${name}' was closed on the record, but its tab could not be closed: ${tabLeft.message}`);
}

export async function runCrewList(
  project: string,
  runtime: RuntimeDriver,
  workspaceId: string,
): Promise<Array<{ name: string; surfaceId: string }>> {
  const crews = await listCrewPanes(runtime, workspaceId, project);
  return crews.map((c) => ({
    name: nameFromTitle(project, c.title!),
    surfaceId: c.surfaceId,
  }));
}

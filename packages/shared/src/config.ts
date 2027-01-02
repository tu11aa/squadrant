// src/config.ts
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import chalk from "chalk";
import { readConfigFileSync, writeConfigFileSync, migrateConfigPermsSync } from "./lib/config-io.js";
import { reportFault } from "./patrol.js";
import type { KnowledgeKbConfig } from "./knowledge.js";
import type { HeavyConfig } from "./lib/heavy-slots.js";

export interface ProjectConfig {
  path: string;
  /** The workspace's title. Read it through `workspaceTitle` (lib/workspace-names.ts): the old default still stands in existing configs. */
  captainName: string;
  /** @deprecated #983: exchange moved to workspacePath(project); still read for dual-read, migrate and learnings/wiki until phase 4b. */
  spokeVault: string;
  host: string;
  group?: string;
  groupRole?: string;
  runtime?: string;
  workspace?: string;
  /** #246: when false, `squadrant group dispatch` rejects delegations to this
   *  project. Defaults to true when absent. */
  acceptDelegations?: boolean;
  /** #936: extra knowledge bases this project subscribes to, on top of its group's KB (KB spec §3). */
  knowledge?: string[];
  /** #936: where this project's own KB items live: `kb:<name>` or `repo:docs` (KB spec §3). Default: the group's KB. */
  knowledgeHome?: string;
  /** #896 Rules KB: KB rule ids switched off for this project. */
  rulesDisabled?: string[];
  /** #1298: true ⇒ the project's captain slot runs the commander, with one captain per hard task. Absent ⇒ off. */
  commander?: boolean;
}

export interface PermissionConfig {
  command: string;   // permission mode for the command session
  captain: string;   // permission mode for captain sessions
  crew?: string;     // permission mode for crew sessions (default: acceptEdits)
  // Flexible role->mode map so future roles don't need a type change.
  [role: string]: string | undefined;
}

export type ModelAlias = "opus" | "sonnet" | "haiku";

/** U1 backend seam. `native` is the global default; routing is opt-in. */
export type BackendMode = "native" | "direct" | "proxy";

export function isBackendMode(v: string): v is BackendMode {
  return v === "native" || v === "direct" || v === "proxy";
}

/** Recognized upstream shapes; drives auth/isAnthropic defaults + validation. */
export type RouterKind = "opencode-go" | "openrouter" | "ccr" | "litellm" | "custom";

export const ROUTER_KINDS: readonly RouterKind[] = ["opencode-go", "openrouter", "ccr", "litellm", "custom"];

export function isRouterKind(v: string): v is RouterKind {
  return (ROUTER_KINDS as readonly string[]).includes(v);
}

/** A squadrant model alias, expanded per harness at spawn time. */
export interface RouterModelAlias {
  /** Id the configured upstream expects (e.g. "deepseek-v4.1-flash"). */
  upstream: string;
  /** Per-harness override (e.g. { opencode: "opencode-go/deepseek-v4.1-flash" }). */
  agents?: Record<string, string>;
}

export interface RouterConfig {
  kind: RouterKind;
  /** Origin + base path, WITH NO VERSION SEGMENT — the client appends "/v1/messages"
   *  automatically; never include "/v1". */
  baseUrl: string;
  /** Inline credential. Mutually exclusive with apiKeyEnv. */
  apiKey?: string;
  /** Env var holding the credential. */
  apiKeyEnv?: string;
  /** Credential header. "Authorization" (Bearer, default) | "x-api-key". */
  authHeader?: string;
  /** Static headers merged into every upstream request (e.g. x-opencode-session). */
  extraHeaders?: Record<string, string>;
  /** Loopback bind port; 0 (default) = ephemeral. */
  port?: number;
  /** true for a real-Anthropic upstream (disables U1 stripping). */
  isAnthropic?: boolean;
  /** Optional alias table consumed by resolveRouterModel. */
  models?: Record<string, RouterModelAlias>;
}

export interface CrewRoutingRule {
  tier: string;
  match: string;
  agent: string;
  model?: string;
  /** U2 backend seam. Unset ⇒ falls through to the role default. */
  backend?: BackendMode;
}

/** U7 permission-gate mode. `on` = classify with the configured router model;
 *  `off` = never touch the prompt; `auto` = yield to Claude's built-in
 *  Sonnet-5 classifier. Unset ⇒ `auto` (zero behavior change). */
export type GateMode = "on" | "off" | "auto";

export const GATE_MODES: readonly GateMode[] = ["on", "off", "auto"];

export function isGateMode(v: string): v is GateMode {
  return (GATE_MODES as readonly string[]).includes(v);
}

/** How the gate treats a Tier-2 classifier `deny` verdict.
 *  `deny-dangerous` (default) honors it; `ask-on-doubt` escalates it to a prompt. */
export type GatePolicy = "deny-dangerous" | "ask-on-doubt";

export const GATE_POLICIES: readonly GatePolicy[] = ["deny-dangerous", "ask-on-doubt"];

export function isGatePolicy(v: string): v is GatePolicy {
  return (GATE_POLICIES as readonly string[]).includes(v);
}

/** Which engine owns the `PermissionRequest` decision when mode is `on`.
 *  `router` (default) = the U7 in-repo router classifier; `auto-gate` = the
 *  standalone `@squadrant-ai/auto-gate` package (P6 part C, #828). */
export type GateEngine = "router" | "auto-gate";

export const GATE_ENGINES: readonly GateEngine[] = ["router", "auto-gate"];

export function isGateEngine(v: string): v is GateEngine {
  return (GATE_ENGINES as readonly string[]).includes(v);
}

/** U7 hook-based permission gate (#782). Configures the custom `PermissionRequest`
 *  classifier used on router backends where Claude's built-in auto mode fails
 *  closed. Absent block ⇒ the gate is disabled (mode `auto`). Env vars
 *  (`SQUADRANT_GATE*`) override every field at runtime. */
export interface GateConfig {
  /** Unset ⇒ "auto" (no-op). */
  mode?: GateMode;
  /** Which engine decides when mode is `on`. Unset ⇒ "router" (the U7 path). */
  engine?: GateEngine;
  /** Router model alias or literal upstream id. Unset ⇒ crew role model. */
  model?: string;
  /** Unset ⇒ "deny-dangerous". */
  policy?: GatePolicy;
  /** Tool names the gate inspects. Unset ⇒ Bash,Write,Edit,MultiEdit,NotebookEdit. */
  tools?: string[];
  /** Enable the decision cache. Unset ⇒ true. */
  cache?: boolean;
  /** Tier-1 static deny regexes. When present, REPLACES the built-in set. */
  deny?: string[];
}

/** #1136: what `crew signal done|review` does when green verify evidence for HEAD is absent. */
export type VerifyGatePolicy = "off" | "warn" | "refuse";

export interface CrewRoutingConfig {
  rules: CrewRoutingRule[];
}

export interface TelegramConfig {
  botToken?: string;       // falls back to env TELEGRAM_BOT_TOKEN at read time
  supergroupId: number;    // forum supergroup hosting per-project topics
  chats: number[];         // chat_id allowlist (inbound honored only from these)
  users?: number[];        // user-id allowlist for CONTROL actions (#321); empty ⇒ control disabled
  remoteControl?: boolean; // opt-in master switch for auto-launch + general commands (default false)
  pollMs?: number;         // getUpdates long-poll cadence (default 1000)
  /** Global notification defaults (per-project override lives in projects/<name>.json). */
  notify?: { active?: boolean; cap?: boolean; crew?: "all" | "alert_only" | "done_only" | "none" };
}

export interface ModelRoutingConfig {
  command: ModelAlias;
  captain: ModelAlias;
  crew: ModelAlias;
  exploration: ModelAlias;
  review: ModelAlias;
}

export interface AgentEntry {
  cli: string;
  driver: string;
}

/** Claude's `--effort` levels. Distinct from `defaults.effort` (the crew
 *  tokenomics dial in effort.ts) — this pins how hard the model thinks within
 *  one session. Closed set: the CLI enumerates it and warns on anything else. */
export type ThinkingLevel = "low" | "medium" | "high" | "xhigh" | "max";

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["low", "medium", "high", "xhigh", "max"];

export function isThinkingLevel(v: string): v is ThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(v);
}

/** Validate a CLI-supplied `--thinking` value. Fail fast rather than passing a
 *  typo through for the claude CLI to warn about and silently ignore. */
export function parseThinkingLevel(v: string): ThinkingLevel {
  if (!isThinkingLevel(v)) {
    throw new Error(`Invalid --thinking value '${v}'. Valid values: ${THINKING_LEVELS.join(", ")}`);
  }
  return v;
}

export interface RoleAssignment {
  agent: string;
  model?: string;
  /** U2 backend seam. Unset ⇒ "native". `direct`/`proxy` are claude-only. */
  backend?: BackendMode;
  /** Per-role thinking level → claude `--effort <level>`. Unset ⇒ flag omitted. */
  thinking?: ThinkingLevel;
  /** #1143: extra env vars for this role's agent process at launch. Absent ⇒ none. SQUADRANT_* keys are ignored. */
  env?: Record<string, string>;
}

const ROLE_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why a `roles.<role>.env` entry is unusable, or null when it is fine. SQUADRANT_* is squadrant-owned. */
export function roleEnvProblem(name: string, value: unknown): string | null {
  if (!ROLE_ENV_NAME.test(name)) return `'${name}' is not a valid env var name`;
  if (typeof value !== "string") return `'${name}' must be a string value`;
  if (name.startsWith("SQUADRANT_")) return `'${name}' is squadrant-owned and ignored`;
  return null;
}

/** The usable entries of a role's `env`, safe to render into a launch line. */
export function resolveRoleEnv(env: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env ?? {})) if (roleEnvProblem(k, v) === null) out[k] = v as string;
  return out;
}

export type RoleConfig = Partial<Record<"command" | "commander" | "captain" | "crew" | "exploration" | "side" | "reviewer", RoleAssignment>>;

export type ControlChannelConfig = Partial<Record<string, ControlChannelMode>>;

const CONTROL_CHANNEL_MODES: ReadonlySet<string> = new Set(["off", "shadow", "on"]);

/** Resolve one agent's rollout position. Unset, unknown agent, or an invalid
 * value all mean "off" — a config typo must never silently take the delivery
 * path with it.
 */
export function resolveControlChannelMode(
  cfg: ControlChannelConfig | undefined,
  agent: string,
): ControlChannelMode {
  const v = cfg?.[agent];
  return v && CONTROL_CHANNEL_MODES.has(v) ? v : "off";
}

/** Resolve captain-delivery rollout. Unset or invalid ⇒ "on" (#887). */
export function resolveCaptainChannelMode(
  defaults: { captainChannel?: string } | undefined,
): ControlChannelMode {
  const v = defaults?.captainChannel;
  return v && CONTROL_CHANNEL_MODES.has(v) ? (v as ControlChannelMode) : "on";
}

/** #1245 Claude plugin control switch. Unset or invalid ⇒ "on"; read per offer. */
export type PluginControlMode = "off" | "on";

export function resolvePluginControlMode(
  defaults: { pluginControl?: string } | undefined,
): PluginControlMode {
  return defaults?.pluginControl === "off" ? "off" : "on";
}

/** #667 per-agent control-channel rollout position. Unset ⇒ "off". */
export type ControlChannelMode = "off" | "shadow" | "on";

/** #1112: machine/session status observer (see docs/specs/2026-11-10-status-observer-design.md). */
export interface StatusConfig {
  /** false turns off the observer, awake-time budgets and the post-wake pause (the CREW TIMEOUT delivery fix stays on). Default true. */
  enabled?: boolean;
  /** A tick gap larger than the tick interval plus this is a suspension candidate. Default 30000. */
  tickGapMs?: number;
  /** Timer-based actions stay paused this long after a suspension ends. Default 120000. */
  postWakeGraceMs?: number;
  /** The machine incident closes after this long with no new suspension. Default 300000. */
  stableAwakeMs?: number;
}

export interface SquadrantConfig {
  /** Package version that last reconciled this config. Absent on legacy/fresh configs. */
  _squadrantVersion?: string;
  commandName: string;
  /** @deprecated #983: the Obsidian hub is retired (`squadrant migrate kb` archives it); kept as an alias for one version. */
  hubVault: string;
  projects: Record<string, ProjectConfig>;
  agents?: Record<string, AgentEntry>;
  runtime?: string;
  workspace?: string;
  notifier?: string;
  /** Optional Telegram bridge config. Absent ⇒ the bridge is never constructed
   *  (zero behavior change). See docs/superpowers/specs/2026-06-22-telegram-integration-v1-design.md. */
  telegram?: TelegramConfig;
  /** #1112 status observer. Absent ⇒ enabled with the defaults below. */
  status?: StatusConfig;
  /** Legacy (superseded by `reactor`): GitHub reactor: poll open PRs per open project and tell the captain about merge / conflict / new comments. Absent or enabled≠true ⇒ off. Read every tick, so toggling needs no restart. */
  githubReactor?: { enabled?: boolean; intervalMs?: number };
  /** Reactor subscriptions: shared event pool with per-project delivery. Supersedes `githubReactor`, which is still read as a legacy fallback. */
  reactor?: { enabled?: boolean; intervalMs?: number };
  projection?: {
    targets?: string[];
  };
  /** #936: per-KB settings, keyed by KB name. Absent ⇒ no KB configured. */
  knowledgeBases?: Record<string, KnowledgeKbConfig>;
  /** @deprecated #936: renamed to `knowledgeBases`; still read as an alias (see kbConfigs). */
  knowledge?: Record<string, KnowledgeKbConfig>;
  /** #936: group → KB mapping; projects in a group inherit the group's KB. */
  groups?: Record<string, { kb?: string }>;
  delivery?: {
    /** Defer count at which a stuck delivery is flagged on the dashboard (B1). Does NOT
     *  force delivery on its own — probing an actively-changing draft is unsafe (#484); only
     *  content stability (stableProbePolls) escalates to a probe. Default: 300 (~5min). */
    maxDeferDeliveries?: number;
    /** Consecutive stable-content polls before probing early to avoid a stall (#302). Default: 3 (~3s). */
    stableProbePolls?: number;
    /** #1177: re-offer a handed-but-unacked captain message after this many ms. Default: 90000. */
    reofferAfterMs?: number;
    /** #1177/#1218: a captain busy mark not refreshed for this many ms reads idle (an open prompt never does). Default: 600000. */
    busyCapMs?: number;
  };
  defaults: {
    maxCrew: number;
    /** #1016: cap on OPEN captain discussion threads (parked ones are free). Default: 3. */
    maxThreads?: number;
    /** #1065: `squadrant launch` resumes unfinished side sessions when it (re)creates the captain workspace. Default: true. */
    sideAutoResume?: boolean;
    worktreeDir: string;
    teammateMode: string;
    permissions: PermissionConfig;
    models?: ModelRoutingConfig;
    roles?: RoleConfig;
    /** #1298: local times ("HH:MM") of the commander's morning message and daily log. Default 08:30 and 21:00. */
    planner?: {
      morningAt?: string; eveningAt?: string;
      /** t35: at most this many sessions at work on this machine before automatic mode starts another (3), and whether it keeps the machine awake (true). */
      /** `waitMinutes`: how long a proposed plan of a goal waits for the operator's go before the safer one runs (15). */
      automatic?: { sessions?: number; keepAwake?: boolean; waitMinutes?: number };
      /** t35: how often a patrol looks for hanging work (30), and how long one may take before it is killed (120). */
      patrol?: { everyMinutes?: number; limitSeconds?: number };
    };
    /** Patrol, one switch for the machine: collects squadrant's own faults and keeps it running. Unset ⇒ "on". */
    patrol?: "off" | "on";
    /** Minutes between two looks for hanging work (30). The older planner.patrol.everyMinutes is still read. */
    patrolEveryMinutes?: number;
    /** Healers at work at once (1, at most 3), and started on one day (5, at most 20; 0: none). */
    patrolHealers?: number;
    patrolHealsPerDay?: number;
    /** "off": no new healer starts, those at work finish, and the limits above are kept. Unset ⇒ "on". */
    patrolAutoFix?: "off" | "on";
    /** A develop build installed by npm updates itself to the newest develop ("on"). Read only on such a build. */
    patrolUpdates?: "off" | "on";
    /** #225 hard crew task-timeout ceiling (ms). Default: 8h. */
    taskTimeoutMs?: number;
    /** #649: notify the captain when a crew has been held by the operator longer than this. Default: 6h. */
    takeoverNudgeHours?: number;
    /** #1136: crew `signal done|review` evidence gate — off | warn | refuse. Default: warn. Per-project override in projects/<name>.json. */
    verifyGate?: VerifyGatePolicy;
    /** #275 rule-based crew routing: keyword rules map task text to {agent, model}. Optional — absent = fall through to defaults.roles.crew. */
    crewRouting?: CrewRoutingConfig;
    /** B1: consume cmux's native event stream for crew turn-end (idle) detection
     *  alongside the scrape fallback. Default true; set false for scrape-only. */
    cmuxEventsBridge?: boolean;
    /**
     * Audit C2 — agent hibernation (reclaim idle-crew RAM). INTENTIONALLY OFF and
     * INERT: cmux 0.64.16's `cmux agent-hibernation <on|off>` is GLOBAL (app-wide,
     * no per-session/per-workspace scope), so enabling it would also hibernate the
     * CAPTAIN — which must stay responsive for daemon-direct delivery —
     * breaking orchestration. We do NOT call `agent-hibernation on`
     * anywhere; this flag is a documented decision record + a forward hook for when
     * cmux gains crew-only scoping. Until then leave false.
     * See docs/research/2026-06-16-cmux-events-stream.md (C2 finding).
     */
    cmuxAgentHibernation?: boolean;
    /** #317 global crew tokenomics dial. Absent ⇒ "balance" (today's behavior).
     *  Biases the captain toward stronger ("max") or cheaper ("low") crew models. */
    effort?: "max" | "balance" | "low";
    /** Test slots: heavy commands of all sessions wait for one of a few slots. Absent ⇒ on, 2 slots, all projects equal. Read by shims/slot.mjs too. */
    heavy?: HeavyConfig;
    /** U7 hook-based permission gate (#782). Absent ⇒ disabled (mode "auto"). */
    gate?: GateConfig;
    /** U2: optional router upstream. Absent ⇒ the shim is never constructed and
     *  every backend resolves to `native` (zero behavior change). */
    router?: RouterConfig;
    /** #536 startup npm-registry update check. Default true (absent ⇒ enabled);
     *  set false to opt out. NO_UPDATE_NOTIFIER env var also opts out. */
    updateCheck?: boolean;
    /** #615 opt-in: env vars deep-merged into ~/.claude/settings.json's 'env' block by
     *  installClaudeHooks, non-clobbering (a key the user already set is never overwritten).
     *  Absent ⇒ nothing written. e.g. { CLAUDE_AFK_TIMEOUT_MS: "240000" } for Claude's AFK mode. */
    claudeEnv?: Record<string, string>;
    /** #667 slice 4 captain-delivery rollout position. Unset ⇒ "off".
     *  Deliberately SEPARATE from `controlChannel` (which is per-agent, for
     *  crews): a captain merges PRs and spawns crews, so an operator may want
     *  crew delivery on while captain delivery is still off. */
    captainChannel?: ControlChannelMode;
    /** #1245 in-session Claude control module (compact). Unset or invalid ⇒ "on".
     *  Read per offer, so flipping it needs no daemon restart. */
    pluginControl?: PluginControlMode;
    /** #1268: "off" stops the note a session gets when a document it wrote could not be sorted. Unset ⇒ "on". Read per write. */
    documentSuggestions?: "off" | "on";
    /** #1268: "off" stops the one question at a turn end about new documents that have no place. Unset ⇒ "on". Read per turn. */
    documentTurnCheck?: "off" | "on";
    /** #1301: "off" stops the daemon from serving the web dashboard. Unset ⇒ "on". Read every few seconds. */
    dashboard?: "off" | "on";
    /** #1301: the port the daemon serves the dashboard on. Unset ⇒ 7878. */
    dashboardPort?: number;
    /** #667 per-agent control-channel rollout. Absent ⇒ every agent "off".
     *  Read per send, so flipping a position needs no daemon restart.
     *    off     unchanged behaviour — the channel code path is not entered
     *    shadow  pane still sends and still decides; the channel runs a
     *            NON-MUTATING probe and squadrant logs any disagreement
     *    on      channel leads; the pane becomes the fallback
     *  Per-project override via projects/<name>.json (existing deep merge). */
    controlChannel?: ControlChannelConfig;
    /** #1015 context meter + boundary rollover suggestions. Suggest/warn only —
     *  squadrant never compacts a session on its own. Absent ⇒ built-in defaults.
     *  Per-project override via projects/<name>.json (resolveContextBudget). */
    contextBudget?: Partial<ContextBudget>;
  };
  metrics: {
    enabled: boolean;
    path: string;
  };
}

/** #1015 thresholds, in tokens of live context. */
export interface ContextBudget {
  /** Master switch for suggestions/warnings (the meter itself always reads). */
  enabled: boolean;
  /** Captain context at/above which a boundary yields a rollover suggestion. */
  captainSoft: number;
  /** Captain context at/above which a louder warning fires (no boundary needed). */
  captainHard: number;
  /** Crew context at/above which `crew send` hints at a fresh crew. */
  crewSoft: number;
  /** #1126: a `crew send` that reopens a finished crew at/above this context is refused until compacted (or --no-compact). */
  crewGate: number;
  /** #1126 warm-compact nudge: one captain line when an idle crew's prompt cache is about to expire. */
  warmNudge: boolean;
  /** Minutes idle before the nudge (cache TTL assumed 60). */
  warmNudgeIdleMin: number;
  /** Crew context tokens at/above which the nudge fires. */
  warmNudgeCtx: number;
}

export const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  enabled: true,
  captainSoft: 150_000,
  captainHard: 350_000,
  crewSoft: 150_000,
  crewGate: 250_000,
  warmNudge: true,
  warmNudgeIdleMin: 50,
  warmNudgeCtx: 100_000,
};

export const DEFAULT_CONFIG_PATH = process.env.SQUADRANT_CONFIG || path.join(os.homedir(), ".config", "squadrant", "config.json");
export const CONFIG_DIR = path.dirname(DEFAULT_CONFIG_PATH);
export const DAEMON_SOCK_PATH = path.join(CONFIG_DIR, "squadrant.sock");

/** #826: the shipped default crew-routing rules. Exported so the provider
 *  presets reuse the same match strings for preset A instead of duplicating
 *  them. Treat as immutable — callers clone before mutating. */
export const DEFAULT_CREW_ROUTING_RULES: readonly CrewRoutingRule[] = [
  { tier: "extreme", match: "redesign|architect|rewrite|from scratch|deep reasoning", agent: "claude", model: "opus" },
  { tier: "hard", match: "refactor|migrate|implement|feature|daemon|control-plane", agent: "claude", model: "sonnet" },
  { tier: "mobile", match: "mobile|ios|swift|android|kotlin|react native", agent: "codex" },
  { tier: "daily", match: "typo|rename|bump|docs|comment|lint|format", agent: "opencode" },
];

export function getDefaultConfig(): SquadrantConfig {
  return {
    commandName: "\u{1F3DB}\u{FE0F} command",
    hubVault: path.join(os.homedir(), "squadrant-hub"),
    projects: {},
    agents: {
      claude: { cli: "claude", driver: "claude" },
    },
    defaults: {
      maxCrew: 5,
      worktreeDir: ".worktrees",
      teammateMode: "in-process",
      permissions: {
        command: "auto",
        captain: "auto",
        crew: "auto",
      },
      // #874: no `models` here — it's deprecated (superseded by `roles`), so a
      // fresh init wrote a key the drift check immediately flagged.
      roles: {
        command: { agent: "claude", model: "opus" },
        captain: { agent: "claude", model: "opus" },
        crew: { agent: "claude", model: "sonnet" },
        exploration: { agent: "claude", model: "haiku" },
        side: { agent: "claude", model: "opus" },
      },
      taskTimeoutMs: 8 * 60 * 60 * 1000,
      cmuxEventsBridge: true,
      // Audit C2: OFF by design — cmux hibernation is global-only and would
      // hibernate the captain. See the field doc above.
      cmuxAgentHibernation: false,
      // #667: fresh installs ship native delivery for both proven agents.
      // Existing configs without the block still resolve to "off" (the
      // resolver fallback is the safety net).
      controlChannel: { claude: "on", opencode: "on" },
      crewRouting: {
        rules: DEFAULT_CREW_ROUTING_RULES.map((r) => ({ ...r })),
      },
    },
    metrics: {
      enabled: true,
      path: path.join(CONFIG_DIR, "metrics.json"),
    },
  };
}

/** The config file exists but cannot be read or parsed. Never treat it as "no projects". */
export class ConfigUnreadableError extends Error {
  constructor(readonly configPath: string, cause: unknown) {
    super(`config ${configPath} cannot be read or parsed: ${(cause as Error).message}. Fix or move the file; it was left untouched.`, { cause });
    this.name = "ConfigUnreadableError";
  }
}

const isEntry = (x: unknown): boolean => typeof x === "object" && x !== null && !Array.isArray(x);

/** The config is handed in: reading it again would come back to this place. */
function tell(what: string, configPath: string, config: () => SquadrantConfig, error?: unknown): void {
  reportFault({ area: "config", what, ...(error ? { error } : {}), first: true, once: `${configPath}|${what}` }, { config });
}

/** Returns the defaults only when the file does not exist; otherwise throws ConfigUnreadableError. */
export function loadConfig(configPath = DEFAULT_CONFIG_PATH): SquadrantConfig {
  migrateConfigPermsSync();
  try {
    const raw = readConfigFileSync(configPath);
    const config = JSON.parse(raw) as SquadrantConfig;

    // A hand-written config may hold only "projects": fill what code reads unguarded, in memory only.
    const fallback = getDefaultConfig();
    config.commandName ??= fallback.commandName;
    config.hubVault ??= fallback.hubVault;
    config.projects ??= {};
    // One entry that is no project must not take the daemon and every command with it. It stays in the file (saveConfig).
    for (const [name, entry] of Object.entries(config.projects)) {
      if (isEntry(entry)) continue;
      delete config.projects[name];
      tell(`the entry '${name}' under projects in config.json is no project and is left out`, configPath, () => config);
    }
    config.defaults ??= fallback.defaults;

    // Backward compat: migrate models → roles if roles not set
    if (config.defaults.models && !config.defaults.roles) {
      const m = config.defaults.models;
      config.defaults.roles = {
        command: { agent: "claude", model: m.command },
        captain: { agent: "claude", model: m.captain },
        crew: { agent: "claude", model: m.crew },
        exploration: { agent: "claude", model: m.exploration },
      };
    }

    // Ensure agents has at least claude
    if (!config.agents) {
      config.agents = { claude: { cli: "claude", driver: "claude" } };
    }

    // #286: backfill crewRouting for configs written before routing existed
    if (!config.defaults.crewRouting) {
      config.defaults.crewRouting = getDefaultConfig().defaults.crewRouting;
      try {
        saveConfig(config, configPath);
        console.error(
          chalk.cyan(
            "⬆ squadrant upgrade: added default crew routing rules to your config (leveled routing now active). " +
            "Edit defaults.crewRouting in ~/.config/squadrant/config.json or use the squadrant:add-pick-crew-rule skill.",
          ),
        );
      } catch { /* harmless: a read-only config still loads, and the backfill stays in memory */ }
    }

    return config;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return getDefaultConfig();
    tell("config.json cannot be read or parsed", configPath, () => { throw e; }, e);
    throw new ConfigUnreadableError(configPath, e);
  }
}

export function saveConfig(
  config: SquadrantConfig,
  configPath = DEFAULT_CONFIG_PATH,
): void {
  // Never write over a file we could not parse (it may hold the operator's only copy of their projects).
  let before: Record<string, unknown> = {};
  try {
    before = (JSON.parse(readConfigFileSync(configPath)) as { projects?: Record<string, unknown> } | null)?.projects ?? {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new ConfigUnreadableError(configPath, e);
  }
  // What loadConfig left out is the operator's to repair.
  const leftOut = Object.entries(before).filter(([name, entry]) => !isEntry(entry) && !(name in config.projects));
  const all = leftOut.length ? { ...config, projects: { ...config.projects, ...Object.fromEntries(leftOut) } } : config;
  try {
    writeConfigFileSync(configPath, JSON.stringify(all, null, 2) + "\n");
  } catch (e) {
    tell("config.json could not be saved", configPath, () => config, e);
    throw e;
  }
}

export function resolveHome(p: string): string {
  return p.startsWith("~") ? p.replace("~", os.homedir()) : p;
}

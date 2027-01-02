// What the permission gate does when claude asks (dist/hook.js and `squadrant gate claude`). Apart from
// commands/gate.ts so that a hook loads it only when a prompt is there.
import { sendRequest } from "@squadrant/core";
import { reportPermissionWaiting } from "./captain-receipts.js";
import { speaksForParent } from "./captain-own-session.js";
import {
  GateDecisionCache,
  createSquadrantAutoGate,
  isGateSession,
  evaluatePermissionRequest,
  formatPermissionDecision,
  readUserIntent,
  resolveGateEngine,
  resolveGateMode,
  type DecisionCacheLike,
  type GateEvaluation,
  type SquadrantAutoGate,
  type SquadrantAutoGateDeps,
} from "@squadrant/core";
import { reportLostSignal } from "./cli-failure.js";
import { DAEMON_SOCK_PATH, getDefaultConfig, loadConfig, reportFault, type SquadrantConfig } from "@squadrant/shared";
import type { ControlEvent } from "@squadrant/shared";
import { deriveTranscriptPath, mapClaudeHookToEvent } from "@squadrant/agents";

const SOCK = DAEMON_SOCK_PATH;
const DEFAULT_EVENT = "permission-request";

/** Never throws: the activity report must not block or fail the hook. */
async function reportWaiting(deps: GateHookDeps): Promise<void> {
  try { await deps.reportWaiting?.(); } catch (error) { reportLostSignal({ area: "gate", what: "that a session waits for a permission was not told", error }); }
}

export interface GateHookDeps {
  payload: unknown;
  /** The RAW hook JSON string. The auto-gate engine parses it itself; U7 only
   *  needs the parsed object. Optional so existing callers/tests stay valid. */
  rawPayload?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  config?: SquadrantConfig;
  cache?: DecisionCacheLike;
  fetchImpl?: typeof fetch;
  /** Writes the hook's permission decision (or nothing). */
  stdout?: (s: string) => void;
  /** Diagnostics — stderr, never stdout (Claude parses stdout JSON). */
  log?: (m: string) => void;
  /** Emits the #560 task.blocked event on the ask/yield path. */
  sendEvent?: (project: string, event: ControlEvent) => Promise<void>;
  /** #1178: reports the session as `waiting` (a permission prompt) when the dialog stays up (ask/yield). */
  reportWaiting?: () => Promise<void>;
  loadConfigFn?: () => SquadrantConfig;
  readIntent?: (transcriptPath: string | undefined) => string | null;
  /** Injectable for tests; defaults to the squadrant auto-gate host (P6-C). */
  createAutoGate?: (deps: SquadrantAutoGateDeps) => SquadrantAutoGate;
}

/**
 * P6-C (#828): dispatch a claude `PermissionRequest` to the standalone
 * `@squadrant-ai/auto-gate` engine. The package owns the decision; we only
 * serialize its output and let it map an `ask` to the existing #560
 * `task.blocked` (via the injected blocked-signal).
 */
async function runAutoGateClaudeHook(o: {
  deps: GateHookDeps;
  env: NodeJS.ProcessEnv;
  config: SquadrantConfig;
  project: string | undefined;
  stdout: (s: string) => void;
  log: (m: string) => void;
}): Promise<GateEvaluation> {
  const make = o.deps.createAutoGate ?? createSquadrantAutoGate;
  const autoGate = make({
    config: o.config,
    env: o.env,
    ...(o.project ? { project: o.project } : {}),
    ...(o.deps.sendEvent ? { sendBlocked: o.deps.sendEvent } : {}),
    log: o.log,
  });
  const out = await autoGate.decideClaudeHookPayload(o.deps.rawPayload ?? "");
  if (out === undefined) {
    // ask/yield: emit nothing to Claude so the normal dialog appears; the
    // package already fired exactly one task.blocked for a crew.
    o.log("gate auto-gate: ask/yield — normal dialog");
    return { decision: "ask", tier: 2, reason: "auto-gate: ask/yield" };
  }
  o.stdout(out);
  let decision: "allow" | "deny" = "allow";
  try {
    const parsed = JSON.parse(out) as { hookSpecificOutput?: { decision?: { behavior?: unknown } } };
    if (parsed?.hookSpecificOutput?.decision?.behavior === "deny") decision = "deny";
  } catch {
    // harmless: only for the log line; what Claude gets is written already
  }
  o.log(`gate auto-gate ${decision}`);
  return { decision, tier: 2, reason: "auto-gate" };
}

/**
 * Evaluate one PermissionRequest and emit the right hook output. Returns the
 * evaluation so callers/tests can assert the decision.
 */
export async function runGatePermissionRequest(deps: GateHookDeps): Promise<GateEvaluation> {
  const env = deps.env ?? process.env;
  const payload = (deps.payload ?? {}) as Record<string, unknown>;
  const p = payload as {
    tool_name?: unknown;
    tool_input?: unknown;
    permission_mode?: unknown;
    cwd?: unknown;
    transcript_path?: unknown;
    session_id?: unknown;
  };

  const taskId = env.SQUADRANT_CREW_TASK_ID;
  const project = env.SQUADRANT_CREW_PROJECT;

  // Not a squadrant crew/side/captain session (an operator's own claude): never
  // touch it. Single source of truth is isGateSession — the same predicate
  // evaluatePermissionRequest uses, so the two can never disagree (#772).
  if (!isGateSession(env)) {
    return { decision: "yield", reason: "not a squadrant crew/side/captain session" };
  }

  const stdout = deps.stdout ?? (() => {});
  const log = deps.log ?? ((m: string) => process.stderr.write(`[squadrant] ${m}\n`));
  let config: SquadrantConfig;
  try {
    config = deps.config ?? (deps.loadConfigFn ?? loadConfig)();
  } catch (e) {
    // A broken config must not crash the hook or lose the crew's blocked signal; the defaults are read-only here.
    log((e as Error).message);
    config = getDefaultConfig();
  }

  // P6-C (#828): `mode=on + engine=auto-gate` hands the prompt to the standalone
  // package. The default (`router`) keeps the U7 path below byte-for-byte.
  const gate = config.defaults.gate;
  if (resolveGateMode(env, gate) === "on" && resolveGateEngine(env, gate) === "auto-gate") {
    const res = await runAutoGateClaudeHook({ deps, env, config, project, stdout, log });
    if (res.decision === "ask") await reportWaiting(deps);
    return res;
  }

  const cwd =
    deps.cwd ??
    (typeof p.cwd === "string" && p.cwd ? p.cwd : env.SQUADRANT_CREW_CWD ?? process.cwd());
  const transcriptPath =
    typeof p.transcript_path === "string" && p.transcript_path
      ? p.transcript_path
      : deriveTranscriptPath(
          typeof p.session_id === "string" ? p.session_id : "",
          cwd,
        ) ?? undefined;

  const evaluation = await evaluatePermissionRequest({
    toolName: typeof p.tool_name === "string" ? p.tool_name : "",
    toolInput: p.tool_input,
    permissionMode: typeof p.permission_mode === "string" ? p.permission_mode : undefined,
    cwd,
    env,
    config,
    userIntent: (deps.readIntent ?? readUserIntent)(transcriptPath),
    cache: deps.cache ?? new GateDecisionCache(),
    fetchImpl: deps.fetchImpl,
    log,
  });

  if (evaluation.decision === "allow" || evaluation.decision === "deny") {
    log(
      `gate ${evaluation.decision}` +
        ` (tier ${evaluation.tier ?? "?"}${evaluation.cached ? ", cached" : ""}): ${evaluation.reason}`,
    );
    stdout(
      formatPermissionDecision(
        evaluation.decision,
        evaluation.decision === "deny"
          ? `Blocked by the squadrant permission gate: ${evaluation.reason}`
          : undefined,
      ),
    );
    return evaluation;
  }

  // ask / yield: leave the normal dialog intact and preserve #560 signalling.
  await reportWaiting(deps);
  if (taskId && project && deps.sendEvent) {
    const ev = mapClaudeHookToEvent("PermissionRequest", payload, taskId);
    if (ev) {
      try {
        await deps.sendEvent(project, ev);
      } catch (error) {
        // Daemon down: do NOT block claude. Hook contract requires exit 0.
        reportLostSignal({ area: "gate", what: "a permission signal was lost", error, project, task: taskId, first: true });
      }
    }
  }
  return evaluation;
}

/** `gate claude <event>`: what the CLI command and dist/hook.js both run. Always exits 0. */
export async function runGateHook(event: string): Promise<void> {
  // Drain stdin FIRST (Claude's hook JSON), then exit 0 unconditionally —
  // a non-zero exit would block the conversation.
  let stdin = "";
  try {
    for await (const chunk of process.stdin) stdin += chunk as string;
  } catch {
    /* harmless: the input was closed, and what came before is read */
  }
  let payload: unknown = undefined;
  if (stdin.trim()) {
    try {
      payload = JSON.parse(stdin);
    } catch (error) {
      reportFault({ area: "gate", what: "Claude gave a hook an input that cannot be read", error, first: false });
    }
  }

  if (event !== DEFAULT_EVENT) {
    process.exit(0);
  }

  await runGatePermissionRequest({
    payload,
    rawPayload: stdin,
    env: process.env,
    stdout: (s) => process.stdout.write(s),
    sendEvent: async (project, ev) => {
      if (!speaksForParent(false)) await sendRequest(SOCK, { kind: "event", project, event: ev });
    },
    reportWaiting: () => reportPermissionWaiting(payload),
  });
  process.exit(0);
}

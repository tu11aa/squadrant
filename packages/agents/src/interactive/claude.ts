import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { InteractiveHookAdapter } from "./types.js";
import { TOOL_MATCHERS, type ControlEvent } from "@squadrant/shared";
import { PERMISSION_ECHO_REASON } from "@squadrant/core";

// PostToolUse fires after EVERY tool call mid-turn — it is the only liveness
// signal that refreshes the heartbeat while a crew is still working.
// Stop fires at turn completion and maps to task.turn.completed so the task
// transitions to awaiting-input (immune to stall detection) — without this,
// a captain AFK for >heartbeatBudgetMs would get a false stall.
// SubagentStop is liveness-only and can also arrive after the turn's end (the
// reducer then ignores it, t114). SessionEnd is NOT liveness: it
// signals the session is gone (crash / Ctrl-C / /exit), so it terminalizes the
// record (→ task.session.ended) rather than resuming 'working' (#139).
// UserPromptSubmit fires before Claude processes each prompt submission, including
// the first interactive turn — used as the authoritative first-turn confirmation
// signal (#470), replacing the screen-scrape {delivered} heuristic.
// PermissionRequest fires while a tool-use permission dialog is open — earlier
// (~6s) and richer (tool_name + tool_input) than the matching Notification (#760).
// StopFailure fires when the turn ends on an API error (529/overload/etc) —
// today squadrant has no source for this at all; without it the watchdog
// eventually reports a plain stall, which is the wrong story (#763).
const EVENTS = ["Stop", "SubagentStop", "SessionEnd", "PostToolUse", "Notification", "UserPromptSubmit", "PermissionRequest", "StopFailure", "PostToolUseFailure"] as const;

// #560: matcher-scoped hook entries beyond the broad EVENTS list above — fires
// only for the named tool, not every tool call. AskUserQuestion is CC's native
// interactive-prompt tool: PreToolUse fires the instant it opens (and blocks
// the turn awaiting a human selection), so this is the earliest possible signal
// that a crew is blocked on a question. Scoped to this one tool so it doesn't
// double the per-tool-call hook overhead PostToolUse already covers.
const MATCHED_EVENTS: ReadonlyArray<readonly [event: string, matcher: string]> = [
  ["PreToolUse", "AskUserQuestion"],
];

// #560/#760: neither Claude's PreToolUse (AskUserQuestion) nor Notification
// hook payload carries a native per-tool-call/per-notification id (documented
// shapes are session_id/cwd/tool_name/tool_input, and
// session_id/message/notification_type respectively — no tool_use_id), so
// there is no "real" requestId to forward for either. Seeded from Date.now()
// and incremented per call (this module runs fresh per hook invocation, so in
// practice each call gets Date.now() at that moment) so schedulePromotion's
// `${taskId}#${requestId}` dedup key never collides across successive prompts
// for the same crew, unlike a hardcoded 0 would. Shared by both call sites
// below (AskUserQuestion PreToolUse and Notification agent_needs_input).
let nextHookRequestId = Date.now();

/**
 * Probe whether the local Claude CLI supports `--settings <path>`. The
 * daemon-supervised crew path needs per-invocation settings to inject the
 * squadrant Stop hook without polluting the user's global `~/.claude/settings.json`
 * (the scrapped PR #71 mistake). Returns "flag" when --settings is available
 * (the happy path), "project-dir" when the fallback (write `.claude/settings.json`
 * under the project dir + cd) is needed.
 */
export function probeClaudeSettingsFlag(): "flag" | "project-dir" {
  try {
    const help = execSync("claude --help", { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
    return help.includes("--settings ") ? "flag" : "project-dir";
  } catch {
    // harmless: the way that every version knows is taken
    return "project-dir";
  }
}

/**
 * Pure: returns true when a Notification hook message indicates Claude is waiting
 * for the user to grant a tool-use permission. Idle notifications ("Waiting for
 * your input", "Claude is thinking") return false — only permission/approval
 * language triggers the fast-path task.blocked path.
 */
export function isPermissionNotification(message: string): boolean {
  if (!message || !message.trim()) return false;
  const lower = message.toLowerCase();
  return lower.includes("permission") || lower.includes("approve");
}

// Keyed on (event, matcher) — NOT command alone. An event can carry both a
// bare entry (matcher "", from EVENTS) and a matcher-scoped entry (from
// MATCHED_EVENTS) with the identical command string (only the matcher
// differs; Claude dispatches on matcher, not on the command text). Scanning
// ALL entries for the event regardless of matcher would make the
// matcher-scoped install look "already done" the moment a bare entry for the
// same event+command exists, and silently skip installing it — the same
// silent-drop failure mode this hook set exists to close (#560).
function installHookEntry(hooks: Record<string, unknown>, event: string, matcher: string, command: string): void {
  if (!Array.isArray(hooks[event])) hooks[event] = [];
  const entries = hooks[event] as unknown[];
  const already = entries.some(
    (m) => (m as any)?.matcher === matcher &&
      Array.isArray((m as any)?.hooks) &&
      (m as any).hooks.some((h: any) => typeof h?.command === "string" && h.command.includes(command)),
  );
  if (!already) {
    entries.push({ matcher, hooks: [{ type: "command", command, timeout: 10 }] });
  }
}

// The global set (~/.claude/settings.json) owns every lifecycle event except these: it has no SubagentStop, and
// its PostToolUse entry is for Read only.
const CREW_ONLY_EVENTS: readonly string[] = ["PostToolUse", "SubagentStop"];
/** Every tool but Read. */
const NOT_READ = "^(?!Read$)";

/**
 * A crew hook as squadrant writes it or wrote it: `squadrant crew _hook <event>`, node and the CLI (with or without
 * dist/hook.js), or `[ -e <hook.js> ] && exec …; squadrant crew _hook <event>`.
 */
const CREW_HOOK_COMMAND = /(?:^(?:squadrant|cockpit)|dist\/index\.js'?|^\[ -e .*dist\/index\.js'? crew _hook \S+; squadrant|^K=.* && exit 0; .*squadrant) crew _hook (\S+)$/;

/** The event a crew hook of ours is for; undefined for every other command. */
export function crewHookEvent(command: unknown): string | undefined {
  return typeof command === "string" ? CREW_HOOK_COMMAND.exec(command)?.[1] : undefined;
}

/**
 * Takes every handler that `drop` says out of `hooks`. Entries and events that this empties go with it.
 * Returns how many handlers went.
 */
export function removeHookHandlers(hooks: Record<string, unknown>, drop: (command: unknown, event: string) => boolean): number {
  let removed = 0;
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    const before = removed;
    const kept = entries.flatMap((m: any) => {
      if (!Array.isArray(m?.hooks)) return [m];
      const rest = m.hooks.filter((h: any) => !drop(h?.command, event));
      removed += m.hooks.length - rest.length;
      if (rest.length === m.hooks.length) return [m];
      return rest.length ? [{ ...m, hooks: rest }] : [];
    });
    if (removed === before) continue;
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  return removed;
}

/** What a crew hook runs: the start of the command (the event goes after it), or the whole command for an event. */
export type CrewHookCmd = string | ((event: string) => string);

/**
 * Pure, idempotent merge of squadrant hooks into a Claude settings object. With `globalHooks` the global set is
 * installed, so only the events it lacks are written; without it this is the crew's whole lifecycle bridge.
 * `globalReadSignals`: the global Read hook sends the alive signal, so the crew's PostToolUse leaves out Read.
 * `moduleGuard`: shell that leaves when squadrant's module in the session reports its tools; the end of those tools gets
 * an entry with it, and the end of every other one an entry without.
 * What an earlier spawn wrote, in any form of the command, is replaced.
 */
export function mergeClaudeHooks(settings: any, hookCmd: CrewHookCmd, opts: { globalHooks?: boolean; globalReadSignals?: boolean; moduleGuard?: string } = {}): any {
  const commandFor = typeof hookCmd === "string" ? (event: string) => `${hookCmd} ${event}` : hookCmd;
  const next = structuredClone(settings ?? {});
  next.hooks ??= {};
  // Gone: the global set's events, the other form of the command, and PostToolUse, whose matcher may change.
  removeHookHandlers(next.hooks, (command, event) => {
    const wanted = command === commandFor(event);
    if (!wanted && crewHookEvent(command) !== event) return false;
    return !wanted || event === "PostToolUse" || (opts.globalHooks === true && !CREW_ONLY_EVENTS.includes(event));
  });
  if (opts.globalHooks) {
    for (const ev of CREW_ONLY_EVENTS) {
      if (ev === "PostToolUse" && opts.globalReadSignals && opts.moduleGuard) {
        installHookEntry(next.hooks, ev, TOOL_MATCHERS.moduleButRead, opts.moduleGuard + commandFor(ev));
        installHookEntry(next.hooks, ev, TOOL_MATCHERS.notModule, commandFor(ev));
        continue;
      }
      const matcher = ev === "PostToolUse" && opts.globalReadSignals ? NOT_READ : "";
      installHookEntry(next.hooks, ev, matcher, commandFor(ev));
    }
    return next;
  }
  for (const ev of EVENTS) {
    installHookEntry(next.hooks, ev, "", commandFor(ev));
  }
  for (const [ev, matcher] of MATCHED_EVENTS) {
    installHookEntry(next.hooks, ev, matcher, commandFor(ev));
  }
  return next;
}

/**
 * Pure, conservative detector for a trailing question that needs captain input.
 * Returns the question text when the LAST non-empty line of the message (outside
 * any fenced code block) ends with "?", else null. Intentionally narrow to avoid
 * false-blocked: rhetorical mid-text questions and questions inside ```fences```
 * are ignored because only the final visible line counts. When unsure → null.
 */
export function detectTrailingQuestion(text: string): string | null {
  if (!text) return null;
  let inFence = false;
  let lastLine: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("```")) { inFence = !inFence; continue; }
    if (inFence || line === "") continue;
    lastLine = line;
  }
  if (lastLine && lastLine.endsWith("?")) return lastLine;
  return null;
}

/**
 * Pure: derive the Claude transcript JSONL path for a session. Claude stores
 * transcripts at ~/.claude/projects/<escaped-cwd>/<session_id>.jsonl, where the
 * cwd is escaped by replacing every non-alphanumeric char with "-" (verified
 * against the live ~/.claude/projects layout — e.g. /Users/q3labsadmin/.claude-mem
 * -> -Users-q3labsadmin--claude-mem). Returns null if sessionId or cwd is missing.
 * This is the layered fallback for #174 when the Stop payload omits transcript_path.
 */
export function deriveTranscriptPath(sessionId: string, cwd: string): string | null {
  if (!sessionId || !cwd) return null;
  const escaped = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  return join(homedir(), ".claude", "projects", escaped, `${sessionId}.jsonl`);
}

/**
 * The conversation file of a session, or null when it has none. Claude keeps it under the folder in which the
 * conversation began, also after a resume in another worktree of the repo (#1317), so the id decides, not the folder.
 */
export function findTranscript(sessionId: string, cwd: string, root = join(homedir(), ".claude", "projects")): string | null {
  const derived = deriveTranscriptPath(sessionId, cwd);
  if (derived && existsSync(derived)) return derived;
  if (!/^[\w-]+$/.test(sessionId)) return null;
  let dirs: string[];
  try { dirs = readdirSync(root); } catch { /* harmless: no folder: there is no transcript yet */ return null; }
  return dirs.map((d) => join(root, d, `${sessionId}.jsonl`)).find((f) => existsSync(f)) ?? null;
}

/**
 * The model and thinking level a session runs on: what its last own answer was asked with, so a `/model` typed in
 * between counts, and a fallback of Claude to another model does not. Neither a hook nor the process says it (t73).
 */
export function sessionModel(transcriptPath: string): { model: string; effort?: string } | null {
  let lines: string[];
  try { lines = readFileSync(transcriptPath, "utf-8").split("\n"); } catch { /* harmless: no conversation file: nobody knows its model */ return null; }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue;
    let e: { type?: string; isSidechain?: boolean; requestedModel?: unknown; effort?: unknown; message?: { model?: unknown } };
    try { e = JSON.parse(lines[i]); } catch { /* harmless: the last line may be half written */ continue; }
    if (e.type !== "assistant" || e.isSidechain || e.message?.model === "<synthetic>") continue;
    const model = e.requestedModel ?? e.message?.model;
    if (typeof model === "string" && model) return { model, ...(typeof e.effort === "string" ? { effort: e.effort } : {}) };
  }
  return null;
}

/**
 * I/O: read the LAST assistant message text from a Claude transcript JSONL file.
 * Kept separate from the pure detector so the detector stays trivially testable.
 * Never throws — returns null on any read/parse failure (the hook must exit 0).
 */
function readLastAssistantText(transcriptPath: string): string | null {
  try {
    const raw = readFileSync(transcriptPath, "utf-8");
    const lines = raw.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let entry: any;
      try { entry = JSON.parse(line); } catch { /* harmless: the last line may be half written */ continue; }
      const isAssistant = entry?.type === "assistant" || entry?.message?.role === "assistant";
      if (!isAssistant) continue;
      const content = entry?.message?.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        const txt = content
          .filter((b: any) => b?.type === "text" && typeof b.text === "string")
          .map((b: any) => b.text)
          .join("\n")
          .trim();
        return txt || null;
      }
      return null;
    }
    return null;
  } catch {
    // harmless: without a transcript there is no last text, and the caller goes on without it
    return null;
  }
}

/**
 * I/O: obtain the last-assistant text from a LAYERED source, first hit wins:
 *   0. payload.last_assistant_message — the field Claude puts the final assistant
 *      text in DIRECTLY on the Stop payload (verified against claude-cli 2.1.156:
 *      carries the full final message, including a trailing question, no I/O). This
 *      is the primary source and the real #174 delivery fix — earlier diagnoses
 *      chased transcript_path (which can be absent), but the message is right here.
 *   1. else payload.transcript_path (documented field, when present + readable);
 *   2. else the path derived from payload.session_id + cwd (defensive fallback for
 *      older clients that omit both of the above).
 * cwd preference: payload.cwd (Claude hook contract) → SQUADRANT_CREW_CWD → cwd().
 * Best-effort: a null/miss from one source falls through to the next; never throws.
 */
function resolveLastAssistantText(payload: unknown): string | null {
  const p = payload as any;
  const direct = p?.last_assistant_message;
  if (typeof direct === "string" && direct.trim()) return direct;
  const candidates: string[] = [];
  const tp = p?.transcript_path;
  if (typeof tp === "string" && tp) candidates.push(tp);
  const cwd = (typeof p?.cwd === "string" && p.cwd) ? p.cwd : (process.env.SQUADRANT_CREW_CWD || process.cwd());
  const derived = deriveTranscriptPath(p?.session_id, cwd);
  if (derived) candidates.push(derived);
  for (const path of candidates) {
    const text = readLastAssistantText(path);
    if (text != null) return text;
  }
  return null;
}

/**
 * Pure: render an AskUserQuestion tool call's `tool_input` (the raw arguments
 * Claude passes to the tool — `{ questions: [{ question, header, options,
 * multiSelect }] }`) into a human-readable prompt for CREW BLOCKED, carrying
 * both the question text AND its options (#560's proposal explicitly asks for
 * both — an option-less "awaiting input" placeholder can't be answered by
 * #562's answer channel or checked for staleness by #563).
 * Never throws; returns null when the shape doesn't match (caller must still
 * surface SOME text — see mapClaudeHookToEvent's PreToolUse case).
 */
export function formatAskUserQuestionPrompt(toolInput: unknown): string | null {
  const questions = (toolInput as { questions?: unknown } | null | undefined)?.questions;
  if (!Array.isArray(questions) || questions.length === 0) return null;
  const parts: string[] = [];
  for (const q of questions) {
    if (!q || typeof q !== "object") continue;
    const text = (q as any).question;
    if (typeof text !== "string" || !text.trim()) continue;
    const options = Array.isArray((q as any).options) ? (q as any).options : [];
    const labels = options
      .map((o: any) => (o && typeof o.label === "string" ? o.label.trim() : null))
      .filter((l: string | null): l is string => !!l);
    parts.push(labels.length > 0 ? `${text.trim()} (options: ${labels.join(", ")})` : text.trim());
  }
  return parts.length > 0 ? parts.join(" | ") : null;
}

/** Pure result of the captain-memory write guard (#556). */
export interface MemoryWriteGuardResult {
  decision: "deny" | "allow";
  reason?: string;
}

// #556: a crew wrote a materially wrong memory into its captain's long-term
// memory (~/.claude/projects/<encoded-cwd>/memory/{MEMORY.md,*.md}) and nothing
// flagged it — memory is loaded into every future session, so a wrong entry
// teaches the same mistake forever. Rule: crews REPORT, captains DECIDE what's
// durable. Path-shaped, not content-shaped — matches on the memory directory
// regardless of which file inside it a crew targets, or which tool it goes
// through (best-effort for Bash, since a shell command's target path is just
// text, not a resolvable field).
const CAPTAIN_MEMORY_PATH_RE = /\.claude\/projects\/.*\/memory\//;

const DENY_REASON =
  "Crews do not write captain memory. Put the finding in your done/blocked message; the captain decides what is durable (#556).";

// #982: the operator profile (_user KB) follows the same rule — crews propose
// through `squadrant profile add` (which lands in _proposed/), never write it.
const PROFILE_DENY_REASON =
  "Crews do not write the operator profile. Propose it with `squadrant profile add --kind <k> --file -` (lands in _proposed/) and mention it in your done message (#556, #982).";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Bash text that names `<userKb>` in its absolute, `~/`, `$HOME/` or `${HOME}/` form. */
function bashReferencesDir(command: string, dir: string, home: string): boolean {
  const forms = [dir];
  if (dir.startsWith(home + "/")) {
    const rel = dir.slice(home.length + 1);
    forms.push(`~/${rel}`, `$HOME/${rel}`, `\${HOME}/${rel}`);
  }
  return forms.some((f) => new RegExp(`${escapeRe(f)}(?:/|$|[\\s"'\`;|&)])`).test(command));
}

// Tool → tool_input field that carries the target file path. MultiEdit shares
// Edit's file_path; NotebookEdit uses its own notebook_path.
const FILE_PATH_FIELD_BY_TOOL: Readonly<Record<string, string>> = {
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};

/**
 * Pure: decide whether a crew's tool call must be denied for targeting a
 * captain's long-term memory directory. Takes exactly what a PreToolUse hook
 * payload + process env provide — no I/O — so the rule is unit-testable
 * without spawning claude. Only applies inside a crew session
 * (`SQUADRANT_CREW_TASK_ID` set); captain/command sessions write their own
 * memory freely.
 *
 * Write/Edit/MultiEdit/NotebookEdit are checked against their resolved target
 * path (must live under `homeDir`). Bash is checked with a best-effort string
 * match against its raw command text — a crew piping `cat >>` or `echo` into
 * a memory file never touches a structured file-path field.
 */
export function decideCaptainMemoryWrite(
  toolName: string,
  toolInput: unknown,
  env: NodeJS.ProcessEnv,
  homeDir: string,
  /** #982: the `_user` KB root (userKbDir()); crews may not write under it either. */
  userKbDir?: string,
): MemoryWriteGuardResult {
  if (!env.SQUADRANT_CREW_TASK_ID) return { decision: "allow" };
  const home = homeDir.endsWith("/") ? homeDir.slice(0, -1) : homeDir;
  const ukb = userKbDir?.replace(/\/+$/, "");

  if (toolName === "Bash") {
    const command = (toolInput as { command?: unknown } | null | undefined)?.command;
    if (typeof command === "string" && CAPTAIN_MEMORY_PATH_RE.test(command)) {
      return { decision: "deny", reason: DENY_REASON };
    }
    if (typeof command === "string" && ukb && bashReferencesDir(command, ukb, home)) {
      return { decision: "deny", reason: PROFILE_DENY_REASON };
    }
    return { decision: "allow" };
  }

  const field = FILE_PATH_FIELD_BY_TOOL[toolName];
  if (!field) return { decision: "allow" };
  const filePath = (toolInput as Record<string, unknown> | null | undefined)?.[field];
  if (typeof filePath !== "string" || !filePath) return { decision: "allow" };
  if (ukb && (filePath === ukb || filePath.startsWith(ukb + "/"))) return { decision: "deny", reason: PROFILE_DENY_REASON };
  if (!filePath.startsWith(home)) return { decision: "allow" };
  if (!CAPTAIN_MEMORY_PATH_RE.test(filePath)) return { decision: "allow" };
  return { decision: "deny", reason: DENY_REASON };
}

// #1068: an Agent-tool subagent runs inside the crew's process, inheriting
// SQUADRANT_CREW_TASK_ID and the MCP connection, so its crew_signal call would
// change the whole crew's task state. Claude Code marks PreToolUse payloads
// from inside a subagent with `agent_id` / `agent_type` (absent in the main
// session; verified live on 2.1.311).
const CREW_SIGNAL_TOOL_RE = /^mcp__squadrant__crew_signal_/;
const CREW_SIGNAL_BASH_RE = /\bsquadrant\s+crew\s+signal\b/;

/**
 * Pure: deny `crew_signal_*` MCP calls and `squadrant crew signal` Bash
 * commands made from inside a subagent. Fails open when the payload carries no
 * subagent marker, so the main session is unaffected.
 */
export function decideSubagentCrewSignal(payload: unknown): MemoryWriteGuardResult {
  const p = payload as { tool_name?: unknown; tool_input?: unknown; agent_id?: unknown } | null | undefined;
  if (typeof p?.agent_id !== "string" || !p.agent_id) return { decision: "allow" };
  const command = (p.tool_input as { command?: unknown } | null | undefined)?.command;
  const isSignal =
    (typeof p.tool_name === "string" && CREW_SIGNAL_TOOL_RE.test(p.tool_name)) ||
    (p.tool_name === "Bash" && typeof command === "string" && CREW_SIGNAL_BASH_RE.test(command));
  if (!isSignal) return { decision: "allow" };
  return {
    decision: "deny",
    reason: "Subagents don't signal task state; return your result to the parent session, which signals (#1068).",
  };
}

// #1007: Claude Code's `attribution` setting only stops the HARNESS adding a
// co-author trailer; the model also hand-writes one into `git commit -m` text.
// When the operator disabled attribution, deny such a command so the agent
// retries without it.
const ATTRIBUTION_COMMAND_RE = /\bgit\b[^\n|;&]*?\s(?:commit|merge|rebase)\b|\bgh\s+pr\s+(?:create|edit|merge)\b/;
// A trailer is only "written" where one can start: line start, right after the
// opening quote of an -m/--message/--body/--subject value, or after a literal
// \n escape. A pattern inside sed/grep/awk (preceded by `/`, `-v '`, `^`, ...)
// is the operator REMOVING the trailer and must pass.
const TRAILER_START = String.raw`(?:^|\\n|(?:-m|--message|--body|--subject)[=\s]*["'])[ \t]*`;
const AI_CO_AUTHOR_RE = new RegExp(`${TRAILER_START}(co-authored-by:.*(?:claude|anthropic|noreply@anthropic\\.com|codex|openai|gemini|opencode).*)$`, "im");
const GENERATED_WITH_RE = new RegExp(`${TRAILER_START}(?:[^\\w\\s]+[ \\t]*)?(generated with.*claude code.*)$`, "im");

/**
 * Pure: deny a Bash command that commits / opens a PR carrying an AI co-author
 * or "Generated with Claude Code" line, when `attributionDisabled`. Human
 * `Co-Authored-By:` lines are allowed.
 */
export function decideAttributionTrailer(
  toolName: string,
  toolInput: unknown,
  attributionDisabled: boolean,
): MemoryWriteGuardResult {
  if (!attributionDisabled || toolName !== "Bash") return { decision: "allow" };
  const command = (toolInput as { command?: unknown } | null | undefined)?.command;
  if (typeof command !== "string" || !ATTRIBUTION_COMMAND_RE.test(command)) return { decision: "allow" };
  const hit = AI_CO_AUTHOR_RE.exec(command) ?? GENERATED_WITH_RE.exec(command);
  if (!hit) return { decision: "allow" };
  const line = hit[1].trim().replace(/^["'\s]+|["'\s]+$/g, "");
  return {
    decision: "deny",
    reason: `The operator disabled commit/PR attribution. Remove this line from the commit/PR text and retry: "${line}" (#1007).`,
  };
}

/**
 * True when ~/.claude/settings.json disables attribution:
 * `attribution.commit === ""` or legacy `includeCoAuthoredBy === false`.
 * Fails open (false) on a missing/unreadable/malformed file.
 */
export function readAttributionDisabled(homeDir: string): boolean {
  try {
    const s = JSON.parse(readFileSync(join(homeDir, ".claude", "settings.json"), "utf8")) as {
      attribution?: { commit?: unknown };
      includeCoAuthoredBy?: unknown;
    };
    return s.attribution?.commit === "" || s.includeCoAuthoredBy === false;
  } catch {
    // harmless: the installer of the hooks tells of settings that cannot be read
    return false;
  }
}

/**
 * Pure: resolve the real per-turn correlation id. Stop/PermissionRequest/
 * Notification payloads all carry prompt_id (a UUID that matches across
 * events of the same turn — verified live, 2026-09-04 compat study §8.3).
 * Falls back to the pre-#761 constant when absent (older Claude clients).
 */
export function resolveTurnId(payload: unknown): string {
  const id = (payload as { prompt_id?: unknown } | null | undefined)?.prompt_id;
  return typeof id === "string" && id.trim() ? id : "hook-stop";
}

// #761: log-only observability for a crew that silently switched permission
// mode mid-session (cmux #8070 persists this as lastPermissionMode). No
// behaviour change — this never affects the emitted ControlEvent.
function logStopPermissionMode(payload: unknown, taskId: string): void {
  const mode = (payload as { permission_mode?: unknown } | null | undefined)?.permission_mode;
  if (typeof mode === "string" && mode) {
    console.error(`[squadrant] hook: Stop permission_mode=${mode} task=${taskId}`);
  }
}

/**
 * Pure: classify a Notification hook using the structured notification_type
 * field — REQUIRED (not optional) on current Claude clients, a 14-value enum
 * (verified live, 2026-09-04 compat study §8.1). The Notification hook is
 * matcher-scopable on this exact field, the same mechanism squadrant already
 * uses to scope PreToolUse to AskUserQuestion (#560) — this removes English
 * substring matching entirely for any client that sends it. Falls back to the
 * pre-#760 substring test (isPermissionNotification) ONLY when
 * notification_type is absent (older clients) — never for a recognized-but-
 * unmapped value on a current client.
 */
export function classifyNotification(
  payload: unknown,
): { kind: "blocked" | "input-requested" | "progress" | "idle" | "ignore"; question?: string } {
  const p = payload as { message?: unknown; notification_type?: unknown } | null | undefined;
  const msg = typeof p?.message === "string" ? p.message : "";
  const notificationType = typeof p?.notification_type === "string" ? p.notification_type : null;

  if (notificationType === "permission_prompt" || notificationType === "worker_permission_prompt") {
    return { kind: "blocked", question: msg || "crew awaiting permission" };
  }
  if (notificationType === "agent_needs_input") {
    return { kind: "input-requested", question: msg || "crew needs input" };
  }
  if (notificationType === "idle_prompt") {
    // #1226: the input box has been idle ~60s with nothing pending — the only turn-end signal a
    // denied or Esc-cancelled tool call produces (neither fires PostToolUse nor Stop). Mapped to a
    // turn-end (never task.progress: #1173), see the Notification case below.
    return { kind: "idle" };
  }
  if (notificationType != null) {
    // quota_auto_resume_*, auth_success, agent_completed,
    // elicitation_*, push_notification, computer_use_* — not a permission or
    // input request, so no event (#1173). Mapping these to task.progress made
    // the reducer resume an idle (awaiting-input) crew to working ~60s after
    // its turn ended (idle_prompt), which stalled `crew compact`. Liveness
    // is carried by the tool/turn hooks; an idle notification adds none.
    return { kind: "ignore" };
  }
  if (msg && isPermissionNotification(msg)) {
    return { kind: "blocked", question: msg };
  }
  return { kind: "progress" };
}

// Tool → tool_input field carrying a short, human-meaningful hint of WHAT is
// being asked (reuses the file-path map already defined for the captain-
// memory write guard, plus Bash's command). Never used to dump the full
// tool_input — only this one field, truncated — so a PermissionRequest
// question can never leak large file contents (hard rule, #760).
const TOOL_INPUT_HINT_LEN = 80;
export function summarizeToolInput(toolName: unknown, toolInput: unknown): string {
  if (typeof toolName !== "string" || !toolName) return "a tool call";
  const input = toolInput as Record<string, unknown> | null | undefined;
  if (!input || typeof input !== "object") return toolName;
  const hintField = FILE_PATH_FIELD_BY_TOOL[toolName] ?? (toolName === "Bash" ? "command" : undefined);
  const raw = hintField ? input[hintField] : undefined;
  if (typeof raw === "string" && raw) {
    const short = raw.length > TOOL_INPUT_HINT_LEN ? `${raw.slice(0, TOOL_INPUT_HINT_LEN)}…` : raw;
    return `${toolName}(${short})`;
  }
  return toolName;
}

/**
 * Pure: build a task.blocked question for a PermissionRequest hook. Never
 * serializes the full tool_input (#760 hard rule) — only a short, tool-
 * specific hint via summarizeToolInput.
 */
export function formatPermissionRequestQuestion(payload: unknown): string {
  const p = payload as { tool_name?: unknown; tool_input?: unknown } | null | undefined;
  return `crew needs permission to run ${summarizeToolInput(p?.tool_name, p?.tool_input)}`;
}

/**
 * Pure: #762. A Stop payload's background_tasks/session_crons are a
 * structural, agent-reported veto on turn-completion — stronger than the
 * #492 pendingTool veto because it also covers Claude's own background
 * tasks and session crons, which pendingTool cannot see. Both fields are
 * .optional() on the wire; absence must mean false (matches cmux's own
 * hasActiveClaudeBackgroundWork handling).
 */
export function hasActiveBackgroundWork(payload: unknown): boolean {
  const p = payload as { background_tasks?: unknown; session_crons?: unknown } | null | undefined;
  const tasks = p?.background_tasks;
  if (Array.isArray(tasks) && tasks.length > 0) return true;
  const crons = p?.session_crons;
  if (Array.isArray(crons) && crons.length > 0) return true;
  return false;
}

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /sk-ant-[A-Za-z0-9_-]{10,}/g,      // Anthropic API key
  /gh[pousr]_[A-Za-z0-9]{10,}/g,     // GitHub token
  /\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g,  // Telegram bot token shape
];
const MAX_API_ERROR_LEN = 300;

/**
 * Pure: #763. A StopFailure error string is captain-facing (CREW notify
 * text, possibly a filed issue later) — apply the same redaction discipline
 * as CLAUDE.md's bug-report rules (strip API keys / GitHub tokens / Telegram
 * bot tokens) and cap length so a verbose provider error never floods a
 * notify.
 */
export function redactApiError(error: unknown): string {
  if (typeof error !== "string" || !error.trim()) return "unknown API error";
  let scrubbed = error.trim();
  for (const re of SECRET_PATTERNS) scrubbed = scrubbed.replace(re, "[redacted]");
  return scrubbed.length > MAX_API_ERROR_LEN ? `${scrubbed.slice(0, MAX_API_ERROR_LEN)}…` : scrubbed;
}

/**
 * Map a Claude hook event name to a squadrant ControlEvent. Codifies the anti-#2576
 * invariant: NO Claude hook ever maps to `task.done`/`task.failed`.
 * PostToolUse/SubagentStop = liveness only (task.progress). SessionEnd is
 * the lone terminalizing hook: the session is gone, so it maps to
 * task.session.ended → cancelled (#139) — silent, never done/failed.
 * Terminal `done`/`failed` come exclusively from explicit `squadrant crew signal`.
 *
 * Stop = turn boundary. It normally maps to task.turn.completed → awaiting-input
 * (stall-immune) so a captain reviewing output never trips a false stall
 * (fixes #131). NARROW EXCEPTION #1 (#174): when the crew's last assistant message
 * ENDS with a direct question, Stop maps to task.blocked instead, surfacing the
 * question to the captain as CREW BLOCKED. The last-assistant text is obtained from
 * a LAYERED source (last_assistant_message on the payload → transcript_path →
 * derived path from session_id+cwd); the payload field is the primary, I/O-free
 * source. All transcript I/O is best-effort and never throws (hook must exit 0).
 * NARROW EXCEPTION #2 (#762): when neither of the above applies but
 * hasActiveBackgroundWork(payload) is true, Stop maps to task.progress instead
 * of task.turn.completed — the turn ended but background_tasks/session_crons
 * are still running, so it is not a genuine turn boundary (same class as the
 * #492 pendingTool veto, but agent-reported rather than inferred).
 *
 * Notification = Claude needs user attention. Classified via classifyNotification
 * (#760): notification_type in {permission_prompt, worker_permission_prompt} maps
 * to task.blocked instantly — bypassing the ~20-30s relay poll — and
 * agent_needs_input maps to task.input.requested. The relay poll remains as a
 * fallback for opencode crews and as a safety net; both may fire task.blocked for
 * the same prompt, but the state-machine idempotency (already-blocked → no-op,
 * from #176) deduplicates. All other notification_type values (idle_prompt,
 * quota_auto_resume_*, etc.) → null, no event (#1173: task.progress would
 * resume an idle crew to working). idle_prompt (#1226) maps to a task.turn.completed
 * with idlePrompt:true — the turn-end for a denied/Esc-cancelled tool call, which
 * fires neither PostToolUse nor Stop — never to task.progress. Payloads missing notification_type entirely
 * (older clients, falls back to the isPermissionNotification substring test) →
 * task.progress. Missing/non-string message → task.progress (never throws, hook
 * must exit 0).
 *
 * PermissionRequest = a dedicated, earlier (~6s before Notification), richer
 * permission signal (#760): tool_name + tool_input are present directly on the
 * payload, so the task.blocked question can say WHAT is being asked instead of
 * the generic Notification text. Always maps to task.blocked — dedup against a
 * same-prompt Notification is handled for free by the existing already-blocked
 * no-op in state-machine.ts. tool_input is NEVER serialized in full — only a
 * short, tool-specific hint (file path / Bash command, truncated).
 *
 * StopFailure = the turn died on an API error (#763) — today squadrant has NO
 * source for this at all; without it the watchdog eventually reports a plain
 * stall, which is the wrong story. Maps to task.turn.failed, NOT task.failed
 * (anti-#2576: no hook may terminalize a task) — structurally identical to
 * task.turn.completed (same turn-boundary transition in state-machine.ts), so
 * the record leaves 'working' for 'awaiting-input' the instant the hook
 * fires and the watchdog's stall path is never independently triggered for
 * the same turn. Carries the resolved turnId (same resolver as Stop) and a
 * redacted error string (redactApiError — never the raw provider error).
 *
 * PreToolUse = matcher-scoped to AskUserQuestion only (#560): the crew's own
 * hook set registers this ONLY for that tool (see MATCHED_EVENTS above), so in
 * practice tool_name is always "AskUserQuestion" here. Still checked
 * defensively — a config regression to a bare/unmatched PreToolUse must not
 * silently start reporting task.input.requested for every tool call. When it
 * IS AskUserQuestion, this maps to task.input.requested (NOT task.blocked —
 * task.blocked has no requestId field, and requestId is what
 * ctx.schedulePromotion in squadrantd.ts keys its answer-routing timer on;
 * task.input.requested already drives state-machine.ts → state 'blocked',
 * the CREW BLOCKED notification, and Telegram formatting) UNCONDITIONALLY —
 * even a malformed/unreadable tool_input still produces a generic fallback
 * question rather than falling through to null, because a detection path
 * that can silently fail to fire is the exact defect #560 exists to close.
 */
export function mapClaudeHookToEvent(
  event: string,
  payload: unknown,
  taskId: string,
): ControlEvent | null {
  switch (event) {
    case "PreToolUse": {
      const toolName = (payload as any)?.tool_name;
      if (toolName !== "AskUserQuestion") return null;
      const question = formatAskUserQuestionPrompt((payload as any)?.tool_input)
        ?? "crew opened an AskUserQuestion prompt (options unavailable)";
      return { type: "task.input.requested", id: taskId, requestId: nextHookRequestId++, question };
    }
    case "Stop": {
      const text = resolveLastAssistantText(payload);
      const question = text ? detectTrailingQuestion(text) : null;
      if (question) {
        // #1017: carry the crew's whole message (full; bounded only at render, #1030), not just the last line,
        // so the captain needs no `crew read` to understand the question.
        return { type: "task.blocked", id: taskId, reason: "crew asked a question (auto-detected)", question: text!.trim() };
      }
      if (hasActiveBackgroundWork(payload)) {
        // #762: the turn ended but background_tasks/session_crons are still
        // running — not a genuine turn boundary. Liveness only, same class as
        // the #492 pendingTool veto.
        return { type: "task.progress", id: taskId, note: "stop-background-work" };
      }
      logStopPermissionMode(payload, taskId);
      // #1017: ship the final message (full) so core can classify it — a report
      // addressed to the captain is delivered word for word, a plain end stays silent.
      return { type: "task.turn.completed", id: taskId, turnId: resolveTurnId(payload), ...(text ? { lastMessage: text.trim() } : {}) };
    }
    case "StopFailure":
      // #763: the turn died on an API error (529/overload/etc) — today
      // squadrant has NO source for this; the watchdog eventually reports a
      // stall, which is the wrong story. Distinct from Stop: never treated
      // as a genuine turn.completed AND never task.failed (anti-#2576 — no
      // hook terminalizes).
      return {
        type: "task.turn.failed",
        id: taskId,
        turnId: resolveTurnId(payload),
        error: redactApiError((payload as { error?: unknown } | null | undefined)?.error),
      };
    case "Notification": {
      const cls = classifyNotification(payload);
      if (cls.kind === "blocked") {
        return { type: "task.blocked", id: taskId, reason: PERMISSION_ECHO_REASON, question: cls.question!, permission: true };
      }
      if (cls.kind === "idle") {
        // Background tasks/crons still running (#762): the crew is waiting on them, not idle.
        if (hasActiveBackgroundWork(payload)) return null;
        return { type: "task.turn.completed", id: taskId, turnId: "idle-prompt", idlePrompt: true };
      }
      if (cls.kind === "input-requested") {
        return { type: "task.input.requested", id: taskId, requestId: nextHookRequestId++, question: cls.question! };
      }
      if (cls.kind === "ignore") return null;
      return { type: "task.progress", id: taskId, note: "notification" };
    }
    case "PermissionRequest":
      // #760: fires ~6s before the matching Notification, with the tool name
      // and a rich (never fully dumped) input summary — a strictly better
      // task.blocked source. Re-blocking an already-blocked task is a no-op
      // in the reducer (task.blocked idempotency, #174), so this naturally
      // dedups against a Notification for the same prompt_id without extra
      // state here.
      return {
        type: "task.blocked",
        id: taskId,
        reason: "crew awaiting permission (permission-request hook)",
        question: formatPermissionRequestQuestion(payload),
        permission: true,
      };
    case "SessionEnd":
      // #139: the session is GONE. NOT liveness — mapping this to task.progress
      // resumed a dead crew to 'working' (awaiting-input → working), where
      // nothing heartbeats and the watchdog false-stalled it ~budget later.
      // Terminalize the record instead (reducer: task.session.ended → cancelled).
      return { type: "task.session.ended", id: taskId };
    case "SubagentStop":
    case "PostToolUse":
    case "PostToolUseFailure": // #1157: a failed tool call closes the tool window like a successful one
      // Liveness hooks: PostToolUse fires after every tool call mid-turn. SubagentStop can also follow the
      // turn's Stop, so the reducer does not let it resume an awaiting-input crew (t114).
      // #1286: the end of an AskUserQuestion call is the answer to its prompt (QUESTION_ANSWERED_NOTE in core).
      if (event === "PostToolUse" && (payload as any)?.tool_name === "AskUserQuestion") {
        return { type: "task.progress", id: taskId, note: "question-answered" };
      }
      return { type: "task.progress", id: taskId, note: event.toLowerCase() };
    case "UserPromptSubmit":
      // #470: fires before Claude processes each prompt, including the first.
      // The reducer stamps firstTurnConfirmedAt only on the first occurrence;
      // subsequent submits (captain crew send follow-ups) are treated as liveness.
      return { type: "task.first-turn.confirmed", id: taskId };
    default:
      return null;
  }
}

export const claudeInteractive: InteractiveHookAdapter = {
  provider: "claude",
  tier: "strong",
  injectHook(launchSpec) {
    // Claude reads merged ~/.config settings; nothing to add to argv here.
    // The settings merge is performed by the launcher (Task 18) before spawn.
    return launchSpec;
  },
};

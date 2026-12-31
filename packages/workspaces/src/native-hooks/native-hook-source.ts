// native-hook-source.ts — LifecycleSource C: squadrant-owned claude hooks
//
// PRIMARY LifecycleSource (#333 Phase 1, D1). Installs namespaced hooks into
// claude's native config and receives hook events pushed by the daemon.
//
// NOT wired into the live daemon in Phase 1 (additive per D3/D7).
// The sibling wiring crew adds 'squadrant hooks claude <sub>' to the CLI,
// reads SQUADRANT_CREW_TASK_ID from the hook process env, and calls handleHook().

import { join } from "node:path";
import { homedir } from "node:os";
import { mkdirSync, readFileSync } from "node:fs";
import type { LifecycleSource, LifecycleSourceDeps, LifecycleSnapshot, LifecycleState } from "@squadrant/core";
import { isolatedClaudeSettingsPath, moduleGuard, ROLE_GUARD, TOOL_MATCHERS, writeFileAtomicSync } from "@squadrant/shared";

// ── Hook event matrix ─────────────────────────────────────────────────────────

// Claude hook event name → sub-command alias → optional tool matcher (blueprint §9).
// Other non-lifecycle hooks (SubagentStop) are intentionally excluded; they feed the existing
// crew._hook bridge and are not part of the 4-state model. PostToolUse(Read) is installed only
// for rules injection (#899), PostToolUse(Write) only for the workspace catalog (#1268) and PostToolUse(AskUserQuestion)
// only for task records. None changes the lifecycle state; the Read one also sends a crew's alive signal.
//
// Third element (matcher) is passed as the hook entry's "matcher" field. Fourth: what the shell looks at before it starts
// anything. "module": nothing to do when squadrant's module in the session reports its tools (t104). "tool": the same,
// and nothing to do outside a crew or captain. The checks that may refuse a call have neither: they always run.
// AskUserQuestion is a TOOL, not an event — hook it via PreToolUse with a tool matcher.
const CLAUDE_HOOK_EVENTS: ReadonlyArray<readonly [event: string, sub: string, matcher?: string, guard?: "module" | "tool"]> = [
  ["SessionStart",     "session-start"],
  // #982: the operator profile block — its own command, so its own additionalContext string; never a lifecycle event.
  ["SessionStart",     "profile-session-start"],
  // #1109: the captain-ops core after a compact — its own command, so its own additionalContext string (Claude caps one at ~10k).
  ["SessionStart",     "captain-core"],
  // #1268: how to save a document, the kinds and the project's features — its own command and string too.
  ["SessionStart",     "workspace-session-start"],
  ["UserPromptSubmit", "prompt-submit"],
  ["PreToolUse",       "pre-tool-use", TOOL_MATCHERS.always],
  // The other tools: only a sign of life, and the module's to give when it is there.
  ["PreToolUse",       "tool-start", TOOL_MATCHERS.notAlways, "tool"],
  ["Stop",             "stop"],
  // #1268: may keep the session going once to sort a new document. Apart from "stop", which reports every turn end; never a lifecycle event.
  ["Stop",             "workspace-turn-end"],
  ["Notification",     "notification"],
  ["PreToolUse",       "ask-question", "AskUserQuestion"],
  ["SessionEnd",       "session-end"],
  // #760: fires ~6s before the matching Notification, carrying tool_name +
  // tool_input directly — a strictly better task.blocked source.
  ["PermissionRequest", "permission-request"],
  // #763: the turn died on an API error — today squadrant has no source for
  // this at all; without it the watchdog reports a plain stall (wrong story).
  ["StopFailure", "stop-failure"],
  // #1089: a /compact starts no UserPromptSubmit; PreCompact (trigger=manual|auto) is the only
  // signal that tells a typed compact from an auto-compact inside a live turn.
  ["PreCompact", "pre-compact"],
  // #899: rules whose globs/anchors match the file just read are injected as context.
  ["PostToolUse", "post-tool-use", "Read", "module"],
  // #1268: a file written under the workspace goes into the catalog; never a lifecycle event.
  ["PostToolUse", "workspace-record", "Write"],
  // What a person picked or typed in a question dialog is their word to a task record; typed prompts alone miss it.
  ["PostToolUse", "dialog-answered", "AskUserQuestion"],
  // #1157: a failed tool call fires PostToolUseFailure, never PostToolUse — closes the pendingTool window PreToolUse opened.
  ["PostToolUseFailure", "post-tool-failure", TOOL_MATCHERS.notModule],
  ["PostToolUseFailure", "tool-failed", TOOL_MATCHERS.module, "tool"],
];

/** Bare-name CLI prefix — resolved via PATH by the /bin/sh Claude runs hooks in. */
const DEFAULT_CLI_CMD = "squadrant";

/**
 * #782: the PermissionRequest event is owned by the U7 permission gate — a
 * first-class CLI path that classifies with the configured router model (no
 * Anthropic credential). It is installed as its own command so the gate — not
 * the lifecycle hook bridge — is what Claude invokes at the prompt. The legacy
 * `squadrant hooks claude permission-request` entry is migrated out (see
 * installClaudeHooks) so a prompt is never processed twice.
 */
/** The managed command for one event. PermissionRequest is gate-owned (#782). */
function hookCommandFor(eventName: string, sub: string, hookCmd: string, gateCmd: string): string {
  return eventName === "PermissionRequest"
    ? `${gateCmd} claude ${sub}`
    : `${hookCmd} claude ${sub}`;
}

/** What the shell does first. A hook with a matcher that older builds did not give it says so in its command, so that one of those puts its own entry back. */
function shellBefore(sub: string, guard: "module" | "tool" | undefined, marks: string | undefined): string {
  if (sub === "pre-tool-use" || sub === "post-tool-failure") return ": some tools; ";
  return (guard === "tool" ? ROLE_GUARD : "") + (guard && marks ? moduleGuard(marks) : "");
}

/**
 * #872: true for a command squadrant itself installed for `sub` — the bare
 * `squadrant hooks|gate claude <sub>` form, or an absolute
 * `<node> …/squadrant/dist/index.js hooks|gate claude <sub>` form from an
 * earlier install (e.g. a Node version since removed).
 */
function isSquadrantOwnedCommand(command: unknown, sub: string): boolean {
  if (typeof command !== "string") return false;
  const m = command.match(/^(.*) (?:hooks|gate) claude (\S+)$/);
  if (!m || m[2] !== sub) return false;
  const prefix = m[1];
  return /(?:^|; )squadrant$/.test(prefix) || /squadrant\/dist\/index\.js'?$/.test(prefix);
}

/** Remove squadrant-owned handlers for `sub` other than `keep`. Returns true if any were removed. */
function removeStaleOwnedHandlers(entries: unknown[], sub: string, keep: string): boolean {
  let removed = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { hooks?: unknown[] };
    if (!Array.isArray(entry?.hooks)) continue;
    const before = entry.hooks.length;
    entry.hooks = entry.hooks.filter((h) => {
      const cmd = (h as { command?: unknown })?.command;
      return cmd === keep || !isSquadrantOwnedCommand(cmd, sub);
    });
    if (entry.hooks.length !== before) removed = true;
    if (entry.hooks.length === 0) entries.splice(i, 1);
  }
  return removed;
}

/** #1141: drop repeat copies of the exact squadrant command `keep`, leaving the first. Returns how many were removed. */
function dedupeOwnedHandlers(entries: unknown[], keep: string): number {
  let seen = false;
  let dropped = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as { hooks?: unknown[] };
    if (!Array.isArray(entry?.hooks)) continue;
    entry.hooks = entry.hooks.filter((h) => {
      if ((h as { command?: unknown })?.command !== keep) return true;
      if (!seen) { seen = true; return true; }
      dropped++;
      return false;
    });
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const hooks = (entries[i] as { hooks?: unknown[] })?.hooks;
    if (Array.isArray(hooks) && hooks.length === 0) entries.splice(i, 1);
  }
  return dropped;
}

/**
 * Remove every handler whose `command` exactly matches `command` from a hook
 * event's entry list. Drops entries left with no handlers. Returns true if
 * anything was removed. Used to migrate the pre-#782 PermissionRequest command.
 */
function removeCommandHandlers(entries: unknown[], command: string): boolean {
  let removed = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { hooks?: unknown[] };
    if (!Array.isArray(entry?.hooks)) continue;
    const before = entry.hooks.length;
    entry.hooks = entry.hooks.filter(
      (h) => (h as { command?: unknown })?.command !== command,
    );
    if (entry.hooks.length !== before) removed = true;
    if (entry.hooks.length === 0) entries.splice(i, 1);
  }
  return removed;
}

/**
 * #P6 (§15#5): the standalone `auto-gate` package appends this marker to its
 * PermissionRequest hook command. Detection matches the marker OR a parsed argv
 * basename of `auto-gate`, so `auto-gate decide …` and `node …/auto-gate …`
 * forms are recognized even without the marker (mirrors the package's own
 * `isOurCommand`).
 */
const FOREIGN_AUTO_GATE_MARKER = "auto-gate-managed";

function isForeignAutoGateCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  if (command.includes(FOREIGN_AUTO_GATE_MARKER)) return true;
  const first = command.trim().split(/\s+/)[0] ?? "";
  return /(^|[/\\])auto-gate$/.test(first);
}

/** Commands of any foreign `auto-gate` handlers in a hook event's entry list. */
function findForeignGateHandlers(entries: unknown[]): string[] {
  const found: string[] = [];
  for (const entry of entries) {
    const hooks = (entry as { hooks?: unknown[] })?.hooks;
    if (!Array.isArray(hooks)) continue;
    for (const h of hooks) {
      const cmd = (h as { command?: unknown })?.command;
      if (isForeignAutoGateCommand(cmd)) found.push(cmd as string);
    }
  }
  return found;
}

/** Remove foreign `auto-gate` handlers; returns the removed commands. */
function removeForeignGateHandlers(entries: unknown[]): string[] {
  const removed: string[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { hooks?: unknown[] };
    if (!Array.isArray(entry?.hooks)) continue;
    entry.hooks = entry.hooks.filter((h) => {
      const cmd = (h as { command?: unknown })?.command;
      if (isForeignAutoGateCommand(cmd)) {
        removed.push(cmd as string);
        return false;
      }
      return true;
    });
    if (entry.hooks.length === 0) entries.splice(i, 1);
  }
  return removed;
}

// ── Hook installer ────────────────────────────────────────────────────────────

export interface ClaudeHooksInstallOpts {
  /** Path to ~/.claude/settings.json. Injectable for tests. */
  settingsPath?: string;
  /**
   * #872: shell prefix that invokes the squadrant CLI, e.g.
   * `'/abs/bin/node' '/abs/squadrant/dist/index.js'`. Claude runs hooks via
   * /bin/sh with its own PATH, which often lacks a version-managed Node's
   * global bin (fnm/nvm), so the daemon passes absolute paths. Hook commands
   * pointing elsewhere are replaced. Default: 'squadrant' (PATH lookup).
   */
  cliCmd?: string;
  /**
   * Base hook command — final command is '<hookCmd> claude <sub>'.
   * Default: '<cliCmd> hooks' (the CLI subcommand wired by the daemon crew).
   */
  hookCmd?: string;
  /** The daemon's folder of tool marks (toolMarksDir). Without it no hook leaves its work to the module. */
  toolMarks?: string;
  /** Injectable: read file content, undefined on any read error. */
  readFile?: (path: string) => string | undefined;
  /** Injectable: write file (caller responsible for creating parent dirs). */
  writeFile?: (path: string, content: string) => void;
  log?: (msg: string) => void;
  /**
   * #615 opt-in: deep-merged into settings.json's 'env' block, non-clobbering —
   * a key already present in the user's settings is never overwritten (logged
   * instead). Absent or empty ⇒ nothing written to env. Sourced from
   * squadrant config's defaults.claudeEnv.
   */
  claudeEnv?: Record<string, string>;
  /**
   * #P6 (§15#5): squadrant's own gate mode. A foreign `auto-gate`
   * PermissionRequest handler is removed ONLY when this is "on" — `auto`/absent
   * is squadrant's documented no-op, so there is no conflict and the foreign
   * handler is left untouched (warned + recorded either way).
   */
  gateMode?: "on" | "off" | "auto";
  /** #P6: records a gate-ownership action (the daemon log is the warn). */
  recordGateAction?: (entry: { action: "removed-foreign-gate" | "left-foreign-gate"; command: string }) => void;
}

// Wider than isSquadrantOwnedCommand (which decides what may be deleted): the installer's cliCmd is whatever
// build runs the daemon, and a dev or checkout build's directory need not be named squadrant.
const isInstalledHookCommand = (command: unknown, sub: string): boolean =>
  typeof command === "string" && new RegExp(`((?:^|; )squadrant|dist/index\\.js'?) (hooks|gate) claude ${sub}$`).test(command);

// The lifecycle subs a crew depends on (the rest are context injection and compaction).
const LIFECYCLE_SUBS = new Set(["prompt-submit", "stop", "notification", "ask-question", "permission-request", "session-end", "stop-failure", "post-tool-failure"]);

/**
 * True when the global install has every lifecycle hook a crew needs, so the crew must not install its own copy.
 * False on anything doubtful (no file, unreadable, hooks disabled): the crew then keeps its full set.
 */
export function globalClaudeHooksInstalled(settingsPath = isolatedClaudeSettingsPath() ?? join(homedir(), ".claude", "settings.json")): boolean {
  try {
    const settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as { disableAllHooks?: boolean; hooks?: Record<string, unknown> };
    if (settings.disableAllHooks) return false;
    return CLAUDE_HOOK_EVENTS.filter(([, sub]) => LIFECYCLE_SUBS.has(sub)).every(([eventName, sub, matcher]) => {
      const entries = settings.hooks?.[eventName];
      return Array.isArray(entries) && entries.some((m: { matcher?: string; hooks?: Array<{ command?: unknown }> }) =>
        ["", matcher ?? ""].includes(m?.matcher ?? "") && Array.isArray(m?.hooks) && m.hooks.some((h) => isInstalledHookCommand(h?.command, sub)));
    });
  } catch {
    // harmless: the installer says in the log that it cannot be read, and the crew gets its own hooks
    return false;
  }
}

/** Does the installed Read hook run through dist/hook.js, which also sends a crew's alive signal? */
export function globalReadHookSignals(settingsPath = isolatedClaudeSettingsPath() ?? join(homedir(), ".claude", "settings.json")): boolean {
  try {
    const settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as { hooks?: { PostToolUse?: Array<{ matcher?: string; hooks?: Array<{ command?: unknown }> }> } };
    return (settings.hooks?.PostToolUse ?? []).some((m) => m?.matcher === "Read" && (m.hooks ?? []).some((h) =>
      typeof h?.command === "string" && /(?:^|; )H='.*dist\/hook\.js'; .*dist\/index\.js'? hooks claude post-tool-use$/.test(h.command)));
  } catch {
    // harmless: then the crew's own hook also runs after a Read
    return false;
  }
}

/**
 * Idempotent, non-clobbering installer for squadrant-owned hooks in ~/.claude/settings.json.
 *
 * Installs one hook entry per lifecycle-relevant Claude hook event (D4: namespaced,
 * re-run-safe). Hooks from cmux, the user, or other tools with different commands
 * are left untouched. A second call with the same hookCmd is a complete no-op.
 * Returns the path to the settings file (which may or may not have been written).
 */
export function installClaudeHooks(opts: ClaudeHooksInstallOpts = {}): string {
  const globalPath = join(homedir(), ".claude", "settings.json");
  // #1046: an isolated SQUADRANT_CONFIG gets its own settings file; the global
  // one belongs to the production daemon and is only ever read here (as the seed).
  const isolatedPath = opts.settingsPath === undefined ? isolatedClaudeSettingsPath() : null;
  const settingsPath = opts.settingsPath ?? isolatedPath ?? globalPath;
  const cliCmd = opts.cliCmd ?? DEFAULT_CLI_CMD;
  const hookCmd = opts.hookCmd ?? `${cliCmd} hooks`;
  const gateCmd = `${cliCmd} gate`;
  const readFile = opts.readFile ?? defaultReadFile;
  const writeFile = opts.writeFile ?? defaultWriteFile;
  const log = opts.log ?? (() => {});

  // Parse existing settings (start fresh only if absent). A file we cannot read or parse is never written over.
  let settings: Record<string, unknown> = {};
  let hadExistingSettings = false;
  let seeding = false;
  let source = settingsPath;
  try {
    let raw = readFile(source);
    hadExistingSettings = raw !== undefined;
    // #1046: seed a fresh isolated file from the user's settings so its sessions
    // keep plugins/permissions/env; always written, even if no hook changes.
    seeding = isolatedPath !== null && raw === undefined;
    if (seeding) raw = readFile((source = globalPath));
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not a JSON object");
      settings = parsed as Record<string, unknown>;
    }
  } catch (e) {
    log(`native-hook: cannot read or parse ${source} — left untouched, hooks NOT verified (${(e as Error).message})`);
    return settingsPath;
  }

  // Ensure hooks is a plain object.
  if (typeof settings.hooks !== "object" || settings.hooks === null || Array.isArray(settings.hooks)) {
    settings.hooks = {};
  }
  const hooks = settings.hooks as Record<string, unknown>;

  let changed = seeding;
  const repaired: string[] = [];
  const migrated: string[] = [];
  const repointed: string[] = [];
  let collapsed = 0;
  for (const [eventName, sub, matcher, guard] of CLAUDE_HOOK_EVENTS) {
    if (!Array.isArray(hooks[eventName])) {
      hooks[eventName] = [];
    }
    const entries = hooks[eventName] as unknown[];
    const command = shellBefore(sub, guard, opts.toolMarks) + hookCommandFor(eventName, sub, hookCmd, gateCmd);
    const hookMatcher = matcher ?? "";

    // #782: migrate the legacy PermissionRequest handler (which the gate now
    // supersedes) out of the settings file. Only when it differs from the
    // desired command, so a hookCmd that already IS the gate is a no-op.
    if (eventName === "PermissionRequest") {
      const legacy = `${hookCmd} claude ${sub}`;
      if (legacy !== command && removeCommandHandlers(entries, legacy)) {
        changed = true;
        migrated.push(`${eventName}/${sub}`);
      }

      // #P6 (§15#5): squadrant wins the PermissionRequest event when its own
      // gate is ON — remove a foreign standalone `auto-gate` handler so a prompt
      // is never processed by two owners. When the gate is `auto`/`off` there is
      // no conflict, so the foreign handler is left untouched. Warn + record
      // either way.
      const foreign = findForeignGateHandlers(entries);
      if (foreign.length > 0) {
        if (opts.gateMode === "on") {
          const removed = removeForeignGateHandlers(entries);
          if (removed.length > 0) changed = true;
          for (const command of removed) {
            log(
              `native-hook: removed foreign auto-gate PermissionRequest handler in ${settingsPath} [#P6 §15#5]: ${command}`,
            );
            opts.recordGateAction?.({ action: "removed-foreign-gate", command });
          }
        } else {
          for (const command of foreign) {
            log(
              `native-hook: foreign auto-gate PermissionRequest handler present in ${settingsPath} but squadrant's gate is '${opts.gateMode ?? "auto"}' (not 'on') — foreign entry left untouched [#P6 §15#5]: ${command}`,
            );
            opts.recordGateAction?.({ action: "left-foreign-gate", command });
          }
        }
      }
    }

    // #872: drop squadrant's own handlers that invoke the CLI some other way
    // (bare name, or a stale absolute path) so the event isn't handled twice.
    const wasRepointed = removeStaleOwnedHandlers(entries, sub, command);
    if (wasRepointed) changed = true;
    const dupes = dedupeOwnedHandlers(entries, command);
    if (dupes > 0) {
      changed = true;
      collapsed += dupes;
    }

    // Idempotency check: skip if our exact command is already registered.
    const alreadyPresent = entries.some(
      (m) =>
        Array.isArray((m as Record<string, unknown>).hooks) &&
        ((m as Record<string, unknown>).hooks as unknown[]).some(
          (h) =>
            typeof (h as Record<string, unknown>).command === "string" &&
            (h as Record<string, unknown>).command === command,
        ),
    );
    if (!alreadyPresent) {
      entries.push({ matcher: hookMatcher, hooks: [{ type: "command", command, timeout: 10 }] });
      changed = true;
      (wasRepointed ? repointed : repaired).push(`${eventName}/${sub}`);
    }
  }

  // #615: a hook missing from an already-existing settings file is drift (e.g. the
  // file was hand-edited or clobbered) — surface it, since a missing AskUserQuestion
  // hook silently kills crew-blocked signalling (#560). A fresh install where nothing
  // existed yet is not drift, so it stays quiet.
  if (repaired.length > 0 && hadExistingSettings) {
    log(
      `native-hook: repaired ${repaired.length} missing squadrant hook(s) in ${settingsPath} [${repaired.join(", ")}] — WARNING: blocked-signalling or lifecycle tracking may have been broken until this run`,
    );
  }

  // #782: one-line note when the legacy PermissionRequest hook was replaced by
  // the permission gate. Informational — the migration itself is safe.
  if (migrated.length > 0) {
    log(
      `native-hook: migrated ${migrated.length} PermissionRequest hook(s) to the U7 permission gate in ${settingsPath} [${migrated.join(", ")}]`,
    );
  }

  if (collapsed > 0) {
    log(`native-hook: collapsed ${collapsed} duplicate squadrant hook handler(s) in ${settingsPath} [#1141]`);
  }

  // #872: hooks that invoked the CLI another way now use cliCmd.
  if (repointed.length > 0) {
    log(
      `native-hook: repointed ${repointed.length} squadrant hook(s) to ${cliCmd} in ${settingsPath} [${repointed.join(", ")}]`,
    );
  }

  // #615 opt-in: deep-merge defaults.claudeEnv into settings.json 'env', non-clobbering.
  if (opts.claudeEnv && Object.keys(opts.claudeEnv).length > 0) {
    if (typeof settings.env !== "object" || settings.env === null || Array.isArray(settings.env)) {
      settings.env = {};
    }
    const env = settings.env as Record<string, unknown>;
    for (const [key, value] of Object.entries(opts.claudeEnv)) {
      if (key in env) {
        if (env[key] !== value) {
          log(
            `native-hook: claudeEnv key '${key}' already set to '${String(env[key])}' in ${settingsPath} — not overwriting with '${value}'`,
          );
        }
        continue;
      }
      env[key] = value;
      changed = true;
    }
  }

  // Claude's subagent + small/fast slots must name the custom upstream's model
  // too (see reconcileSubagentModels). Runs AFTER the claudeEnv overlay so a base
  // URL/model supplied only by defaults.claudeEnv is honored.
  if (typeof settings.env === "object" && settings.env !== null && !Array.isArray(settings.env)) {
    if (reconcileSubagentModels(settings.env as Record<string, unknown>, log)) changed = true;
  }

  if (changed) {
    writeFile(settingsPath, JSON.stringify(settings, null, 2));
  }
  return settingsPath;
}

// ── Subagent/small-fast model reconcile ────────────────────────────────────────

/** Claude Code's separate model slots for subagent + small/fast requests. */
const SUBAGENT_MODEL_KEY = "CLAUDE_CODE_SUBAGENT_MODEL";
const SMALL_FAST_MODEL_KEY = "ANTHROPIC_SMALL_FAST_MODEL";

/** True when `baseUrl` points anywhere other than Anthropic's own API. An absent
 *  or unparseable URL is treated as non-custom (do nothing). */
function isCustomUpstream(baseUrl: unknown): boolean {
  if (typeof baseUrl !== "string" || baseUrl.length === 0) return false;
  try {
    return new URL(baseUrl).hostname.toLowerCase() !== "api.anthropic.com";
  } catch {
    // harmless: not a URL, which the config check shows
    return false;
  }
}

/** True when `value` names an Anthropic model — a bare alias or a `claude-…` id. */
function isAnthropicModelId(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const v = value.trim().toLowerCase();
  return v === "sonnet" || v === "opus" || v === "haiku" || v.startsWith("claude-");
}

/**
 * A custom/router upstream (e.g. opencode-go) only serves the routed model, so
 * Claude's subagent + small/fast slots must name it too. Left at an Anthropic
 * alias (`sonnet`) or a `claude-…` id, every subagent/small request 400s with
 * "Model is unavailable". Align both slots to `ANTHROPIC_MODEL` when the
 * settings file targets a custom upstream; leave a custom id the operator chose
 * untouched. Mutates `env` in place, returns true when anything changed.
 *
 * No-op when the base URL is absent/official or no `ANTHROPIC_MODEL` is set.
 * Idempotent — a second run writes nothing.
 */
function reconcileSubagentModels(
  env: Record<string, unknown>,
  log: (msg: string) => void,
): boolean {
  if (!isCustomUpstream(env.ANTHROPIC_BASE_URL)) return false;
  const model = env.ANTHROPIC_MODEL;
  if (typeof model !== "string" || model.length === 0) return false;

  let changed = false;
  for (const key of [SUBAGENT_MODEL_KEY, SMALL_FAST_MODEL_KEY]) {
    const current = env[key];
    if (current === undefined) {
      env[key] = model;
      changed = true;
      log(`native-hook: set ${key}='${model}' to match ANTHROPIC_MODEL on a custom upstream`);
    } else if (isAnthropicModelId(current)) {
      if (current !== model) {
        env[key] = model;
        changed = true;
        log(`native-hook: aligned ${key} '${String(current)}' → '${model}' for a custom upstream`);
      }
    } else {
      log(`native-hook: ${key} '${String(current)}' is a custom model id — left untouched`);
    }
  }
  return changed;
}

// ── Sub-event → lifecycle state mapping ──────────────────────────────────────

/**
 * Pure: map a sub-event alias to its LifecycleState.
 * Returns "session-end" for the teardown alias (not a LifecycleState value — the
 * caller emits alive:false + state:"unknown" and the daemon wiring translates to
 * task.session.ended). Returns null for unknown subs (caller no-ops).
 */
export function mapSubToLifecycle(sub: string): LifecycleState | "session-end" | null {
  switch (sub) {
    case "session-start":  return "running";
    case "prompt-submit":  return "running";
    case "pre-tool-use":   return "running";
    case "stop":           return "idle";
    case "notification":   return "needsInput";
    case "ask-question":   return "needsInput";
    case "permission-request": return "needsInput";
    case "stop-failure":  return "idle";
    case "session-end":    return "session-end";
    default:               return null;
  }
}

// ── NativeHookSource ─────────────────────────────────────────────────────────

export interface NativeHookSourceOpts {
  /** Options forwarded to installClaudeHooks(). Useful for testing. */
  hookInstall?: ClaudeHooksInstallOpts;
  log?: (msg: string) => void;
}

/**
 * LifecycleSource C — primary, driver-agnostic (#333 D1).
 *
 * Two seams:
 *   1. install() — writes squadrant-owned hooks into ~/.claude/settings.json
 *      (idempotent, namespaced, non-clobbering per D4).
 *   2. handleHook(sub, taskId, pid?, payload?) — called by the daemon when a
 *      claude hook fires; maps the sub-event to a LifecycleSnapshot and feeds
 *      it into deps.report().
 *
 * Unlike a file-watcher source, NativeHookSource is purely push-driven:
 * every snapshot arrives via handleHook() from the daemon's 'squadrant hooks'
 * CLI subcommand. The snapshot() method serves the liveness floor from the cache.
 *
 * DEFERRED (2026-08-29): the LifecycleSource half of this class is INERT.
 * handleHook() — the only method that populates `cache` and calls deps.report()
 * — has no caller in shipped code; every reference is in this package's own
 * tests. snapshot() therefore always returns undefined and this source
 * contributes zero lifecycle signals. install() is real and load-bearing (#615).
 * The live claude hook path is: `squadrant hooks claude <sub>` → mapHookSub()
 * → socket → applyEvent. Kept as-is by operator decision; do not delete or
 * wire up without revisiting docs/specs/2026-08-29-event-architecture-design.md.
 */
export class NativeHookSource implements LifecycleSource {
  readonly name = "native-hook";

  private readonly hookInstall: ClaudeHooksInstallOpts;
  private readonly log: (msg: string) => void;

  private deps?: LifecycleSourceDeps;
  /** taskId → last-reported snapshot, for snapshot() liveness floor. */
  private cache = new Map<string, LifecycleSnapshot>();
  private active = false;

  constructor(opts: NativeHookSourceOpts = {}) {
    this.log = opts.log ?? (() => {});
    // Forward the source-level log into installClaudeHooks by default so #615
    // repair/non-clobber warnings surface — an explicit hookInstall.log still wins.
    this.hookInstall = { log: this.log, ...opts.hookInstall };
  }

  start(deps: LifecycleSourceDeps): void {
    this.deps = deps;
    this.active = true;
  }

  stop(): void {
    this.deps = undefined;
    this.cache.clear();
    this.active = false;
  }

  /** Returns the last-reported snapshot for a known crew (liveness floor poll). */
  snapshot(taskId: string): LifecycleSnapshot | undefined {
    return this.cache.get(taskId);
  }

  /** Read-only source health (B4). Purely push-driven — never errors on its own. */
  health(): { active: boolean; error: string | null } {
    return { active: this.active, error: null };
  }

  /**
   * Install squadrant-owned hooks into ~/.claude/settings.json.
   * Idempotent — safe to call on every project init or crew spawn.
   * Returns the path to the settings file.
   */
  install(): string {
    return installClaudeHooks(this.hookInstall);
  }

  /**
   * Receive a lifecycle hook event from the daemon and report a LifecycleSnapshot.
   *
   * The daemon's 'squadrant hooks claude <sub>' CLI subcommand calls this after
   * reading SQUADRANT_CREW_TASK_ID from the hook's process environment — the only
   * collision-proof correlation key (blueprint §2.2 priority 1).
   *
   * @param sub     Sub-event alias: "session-start" | "prompt-submit" | "stop" | …
   * @param taskId  SQUADRANT_CREW_TASK_ID extracted from the hook process env.
   * @param pid     Optional: OS pid from the hook's process env or argv.
   * @param payload Optional: parsed JSON payload from hook stdin (best-effort detail).
   */
  handleHook(sub: string, taskId: string, pid?: number, payload?: unknown): void {
    if (!this.deps) return;

    const mapped = mapSubToLifecycle(sub);
    if (mapped === null) {
      this.log(`native-hook: unknown sub '${sub}' for task ${taskId} — ignored`);
      return;
    }

    // session-end signals teardown: alive:false lets the daemon wiring emit
    // task.session.ended (anti-#2576: never task.done from a lifecycle hook).
    const isSessionEnd = mapped === "session-end";
    const state: LifecycleState = isSessionEnd ? "unknown" : mapped;

    const detail = extractDetail(sub, payload);
    const snap: LifecycleSnapshot = {
      taskId,
      state,
      alive: !isSessionEnd,
      origin: "agent",
      at: Date.now(),
      ...(pid !== undefined ? { pid } : {}),
      ...(detail ? { detail } : {}),
    };

    this.cache.set(taskId, snap);
    this.deps.report(snap);
  }
}

// ── Private helpers ───────────────────────────────────────────────────────────

function extractDetail(sub: string, payload: unknown): LifecycleSnapshot["detail"] | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const p = payload as Record<string, unknown>;
  if (sub === "notification") {
    const note = typeof p.message === "string" ? p.message : undefined;
    return note ? { note } : undefined;
  }
  if (sub === "pre-tool-use") {
    const tool = typeof p.tool_name === "string" ? p.tool_name : undefined;
    return tool ? { tool } : undefined;
  }
  return undefined;
}

function defaultReadFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

function defaultWriteFile(path: string, content: string): void {
  mkdirSync(path.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileAtomicSync(path, content);
}

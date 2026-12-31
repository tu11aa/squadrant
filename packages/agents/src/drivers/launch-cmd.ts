// buildAgentCmd — build the CLI command string used to launch a captain/command
// session. Extracted from packages/cli/src/commands/launch.ts so it can be
// unit-tested without spawning real processes.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ThinkingLevel } from "@squadrant/shared";
import { styledPromptFile } from "@squadrant/core";
import { isolatedClaudeFlags } from "@squadrant/shared";
import type { Role } from "./types.js";
import type { CapabilityRegistry } from "./registry.js";

/**
 * #999: whether `claude -c` has a conversation to continue in `cwd`. Claude keeps
 * transcripts at <projectsRoot>/<cwd, every non-alphanumeric → "-">/<id>.jsonl
 * (same encoding as deriveTranscriptPath); `-c` exits "No conversation found to
 * continue" when that directory holds none.
 */
export function hasClaudeSession(
  cwd: string,
  projectsRoot = path.join(os.homedir(), ".claude", "projects"),
): boolean {
  try {
    return fs.readdirSync(path.join(projectsRoot, cwd.replace(/[^a-zA-Z0-9]/g, "-")))
      .some((f) => f.endsWith(".jsonl"));
  } catch {
    // harmless: no folder: Claude never ran in this directory
    return false;
  }
}

/**
 * Build the shell command string that launches an agent session for a given
 * role. For Claude, handles fresh/continue, permission-mode flags, role
 * template file, and plugin-dir. For all other agents, delegates to the
 * driver's own buildCommand.
 *
 * @param agentName     - e.g. "claude", "opencode", "codex"
 * @param registry      - populated CapabilityRegistry
 * @param role          - "captain" | "command" | "crew" | …
 * @param fresh         - true → new session; false → continue last session
 * @param permissionMode - "acceptEdits" | "auto" | "bypassPermissions" | "default"
 * @param model         - optional model override
 * @param templatesDir  - resolved path to ~/.config/squadrant/templates
 * @param thinking      - optional thinking level → claude `--effort`
 */
export function buildAgentCmd(
  agentName: string,
  registry: CapabilityRegistry,
  role: string,
  fresh: boolean,
  permissionMode: string,
  model?: string,
  templatesDir?: string,
  /** #667 slice 3: claude UDS inbox path. Captains must be addressable for the
   *  ping/chat surface (slice 4) to reach them over the control channel. Last
   *  parameter so every existing call site is unaffected. */
  messagingSocketPath?: string,
  /** #708: claude's `-n, --name` flag, so captains are self-describing in
   *  ListAgents instead of an auto-derived cwd basename. Absent ⇒ flag
   *  omitted ⇒ today's behaviour. */
  sessionName?: string,
  /** Per-role thinking level → claude `--effort <level>`. Claude-only; the
   *  non-claude delegate path never forwards it. Absent ⇒ flag omitted. */
  thinking?: ThinkingLevel,
  /** #786: interactive boot for the captain role on agents that support it
   *  (opencode). Absent ⇒ today's headless delegate behaviour, unchanged. */
  captainBoot?: { port?: number; sessionId?: string },
  /** #772: per-spawn `--settings` file carrying the router env for a routed
   *  captain. Native captains pass nothing ⇒ no flag, byte-for-byte unchanged. */
  settingsPath?: string,
): string {
  const driver = registry.getDriver(agentName);

  if (driver.name === "claude") {
    let cmd = fresh ? "claude" : "claude -c";

    if (sessionName) {
      cmd += ` -n ${sessionName}`;
    }

    if (permissionMode === "acceptEdits") {
      cmd += " --permission-mode acceptEdits";
    } else if (permissionMode === "auto") {
      cmd += " --permission-mode auto";
    } else if (permissionMode === "bypassPermissions") {
      cmd += " --dangerously-skip-permissions";
    } else if (permissionMode === "default") {
      // #772 D2: a routed captain selects "default" so the U7 gate owns
      // PermissionRequest. Emitting no flag here would let
      // ~/.claude/settings.json's permissions.defaultMode=auto win and the gate
      // would yield (fail-closed). Native configs default to "auto", so this
      // branch is routed-only in practice.
      cmd += " --permission-mode default";
    }

    if (model) {
      cmd += ` --model ${model}`;
    }

    if (thinking) {
      cmd += ` --effort ${thinking}`;
    }

    // #772: command-line --settings outranks every file-based settings source,
    // so this is what keeps a routed captain pointed at the shim when
    // defaults.claudeEnv sets ANTHROPIC_*. Absent for native ⇒ no flag.
    // #1046: see drivers/claude.ts — isolated config ⇒ that daemon's settings file.
    const isolatedFlags = isolatedClaudeFlags();
    if (isolatedFlags && settingsPath) {
      throw new Error("routed backends are not supported under an isolated SQUADRANT_CONFIG (#1046)");
    }
    cmd += isolatedFlags;

    if (settingsPath) {
      cmd += ` --settings ${settingsPath}`;
    }

    if (templatesDir) {
      const roleFile = path.join(templatesDir, `${role}.claude.md`);
      const legacyRoleFile = path.join(templatesDir, `${role}.CLAUDE.md`);
      const actualRoleFile = fs.existsSync(roleFile)
        ? roleFile
        : fs.existsSync(legacyRoleFile) ? legacyRoleFile : null;
      if (actualRoleFile) {
        // #1129: the operator style section, when set, is appended via a generated copy; else the same path.
        // The operator's style for a captain is the commander's too (#1298).
        cmd += ` --append-system-prompt-file ${styledPromptFile(actualRoleFile, role === "commander" ? "captain" : role)}`;
      }

      const pluginDir = path.join(templatesDir, "..", "plugin");
      if (fs.existsSync(pluginDir)) {
        cmd += ` --plugin-dir ${pluginDir}`;
      }
    }

    // #697: must come AFTER --append-system-prompt-file and --plugin-dir —
    // cmux <=0.64.18 truncated launchCommand.arguments at --messaging-socket-path
    // when storing it in claude-hook-sessions.json. Fixed upstream in cmux 0.64.19+
    // (#8070), but this flag-ordering workaround is kept for backward compat with
    // min: "0.64.0" and retires only when min is bumped >= 0.64.19.
    // Match the crew path (drivers/claude.ts).
    if (messagingSocketPath) {
      cmd += ` --messaging-socket-path ${messagingSocketPath}`;
    }

    return cmd;
  }

  // Non-Claude agents: delegate to driver.buildCommand.
  const roleFile = templatesDir
    ? path.join(templatesDir, `${role}.${driver.templateSuffix}.md`)
    : undefined;
  return driver.buildCommand({
    prompt: `You are a squadrant ${role}. Read your instructions from ${roleFile ?? role} and begin.`,
    workdir: process.cwd(),
    role: role as Role,
    model,
    autoApprove: true,
    promptFile: roleFile && fs.existsSync(roleFile) ? roleFile : undefined,
    ...(captainBoot && role === "captain"
      ? { interactive: true, ...(captainBoot.port ? { port: captainBoot.port } : {}),
          ...(captainBoot.sessionId ? { sessionId: captainBoot.sessionId } : {}) }
      : {}),
  });
}

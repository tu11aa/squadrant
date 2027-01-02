import { execSync } from "node:child_process";
import { posixQuote } from "./posix-quote.js";
import type { AgentDriver, AgentProbeResult, AgentSession, SpawnOptions, AgentResult } from "./types.js";
import { listClaudeSessions } from "../sessions/claude-sessions.js";
import { isolatedClaudeFlags, runtimeDir } from "@squadrant/shared";
import { styledPromptFile } from "@squadrant/core";

export function createClaudeDriver(): AgentDriver {
  return {
    name: "claude",
    templateSuffix: "claude",

    async probe(): Promise<AgentProbeResult> {
      try {
        const version = execSync("claude --version", { encoding: "utf-8" }).trim();
        return {
          installed: true,
          version,
          capabilities: [
            "teams",
            "json_output",
            "model_routing",
            "skills",
            "auto_approve",
            "streaming",
            "prompt_file",
          ],
        };
      } catch {
        // harmless: not installed is an answer of the probe
        return { installed: false, version: "", capabilities: [] };
      }
    },

    buildCommand(opts: SpawnOptions): string {
      let cmd = "claude";

      if (opts.sessionName) {
        cmd += ` -n ${opts.sessionName}`;
      }

      // A pre-generated id: squadrant knows the transcript path from dispatch,
      // and cmux's wrapper skips injecting its own when one is explicit.
      // #1064/#1065: a resume reopens that recorded session instead.
      if (opts.resumeSessionId) {
        cmd += ` --resume ${opts.resumeSessionId}${opts.freshSystemPrompt ? " --system-prompt-snapshot off" : ""}`;
      } else if (opts.sessionId) {
        cmd += ` --session-id ${opts.sessionId}`;
      }

      if (opts.model) {
        // `opus[1m]` is a file pattern to the shell.
        cmd += ` --model ${/^[\w.:/-]+$/.test(opts.model) ? opts.model : posixQuote(opts.model)}`;
      }

      if (opts.thinking) {
        cmd += ` --effort ${opts.thinking}`;
      }

      if (opts.autoApprove) {
        cmd += " --dangerously-skip-permissions";
      } else if (opts.permissionMode) {
        cmd += ` --permission-mode ${opts.permissionMode}`;
      }

      if (opts.promptFile) {
        // #1129: operator style add-on; unchanged path when no style section applies.
        cmd += ` --append-system-prompt-file ${styledPromptFile(opts.promptFile, opts.role)}`;
      }

      // #1046: under an isolated config the session loads that daemon's settings
      // file in place of ~/.claude/settings.json. A routed spawn needs --settings
      // for the router env, so the two are refused together rather than merged.
      const isolatedFlags = isolatedClaudeFlags();
      if (isolatedFlags && opts.settingsPath) {
        throw new Error("routed backends are not supported under an isolated SQUADRANT_CONFIG (#1046)");
      }
      cmd += isolatedFlags;

      if (opts.settingsPath) {
        cmd += ` --settings ${opts.settingsPath}`;
      }

      // Load squadrant plugin for skills. Crews get a subset plugin dir
      // (crew.generic.md/crew.claude.md only ever reference karpathy-principles)
      // synced by ensureRuntimeSynced — the harness lists only skills that
      // role actually needs, instead of all 16 squadrant ships.
      const pluginSubdir = opts.role === "crew" ? "plugin-crew" : "plugin";
      const pluginDir = `${runtimeDir()}/${pluginSubdir}`;
      cmd += ` --plugin-dir ${pluginDir}`;

      // `--add-dir <dir>` is variadic and would swallow a following positional
      // prompt as another directory; the `=` form takes exactly one value.
      for (const dir of opts.addDirs ?? []) {
        cmd += ` --add-dir=${posixQuote(dir)}`;
      }

      // #697/#759: must come AFTER --plugin-dir (and be the last flag for
      // interactive sessions) — cmux <=0.64.18 truncated launchCommand.arguments
      // at --messaging-socket-path when storing it, so anything after it
      // (including --plugin-dir) was lost and role classification broke.
      // Fixed upstream in cmux 0.64.19+ (#8070), but kept for backward compat
      // with min: "0.64.0" (retires only when min >= 0.64.19).
      // Match the captain/command path (launch-cmd.ts).
      if (opts.messagingSocketPath) {
        cmd += ` --messaging-socket-path ${opts.messagingSocketPath}`;
      }

      // The init prompt is the last arg: the pane's shell reads the file, so the
      // typed command stays short and the text arrives byte-for-byte (no paste,
      // no newline flattening) as a real user turn.
      if (opts.interactive && opts.initPromptFile) {
        cmd += ` "$(cat ${posixQuote(opts.initPromptFile)})"`;
      }

      if (!opts.interactive) {
        cmd += ` -p ${posixQuote(opts.prompt)}`;
      }
      return cmd;
    },

    parseOutput(raw: string): AgentResult {
      const lines = raw.trim().split("\n").filter((l) => l.startsWith("{"));
      if (lines.length === 0) {
        return { status: "success", output: raw.trim() };
      }
      try {
        const last = JSON.parse(lines[lines.length - 1]);
        return { status: "success", output: last.result || last.content || raw.trim() };
      } catch {
        // harmless: plain words are an answer too
        return { status: "success", output: raw.trim() };
      }
    },

    async stop(pid: number): Promise<void> {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // harmless: process may already be gone
      }
    },

    // #669: registry-backed session introspection (read-only).
    async listSessions(): Promise<AgentSession[]> {
      return listClaudeSessions();
    },
  };
}

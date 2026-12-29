import { execSync } from "node:child_process";
import { posixQuote } from "./posix-quote.js";
import type { AgentDriver, AgentProbeResult, SpawnOptions, AgentResult } from "./types.js";

export function createGeminiDriver(): AgentDriver {
  return {
    name: "gemini",
    templateSuffix: "generic",

    async probe(): Promise<AgentProbeResult> {
      try {
        const version = execSync("gemini --version", { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }).trim();
        return {
          installed: true,
          version,
          capabilities: ["auto_approve", "json_output", "streaming"],
        };
      } catch {
        // harmless: not installed is an answer of the probe
        return { installed: false, version: "", capabilities: [] };
      }
    },

    buildCommand(opts: SpawnOptions): string {
      let cmd = `gemini -p ${posixQuote(opts.prompt)}`;
      if (opts.autoApprove) cmd += " --yolo";
      if (opts.jsonOutput) cmd += " --output-format json";
      return cmd;
    },

    parseOutput(raw: string): AgentResult {
      try {
        const parsed = JSON.parse(raw.trim());
        return { status: "success", output: parsed.response || raw.trim() };
      } catch {
        // harmless: plain words are an answer too
        return { status: "success", output: raw.trim() };
      }
    },

    async stop(pid: number): Promise<void> {
      try { process.kill(pid, "SIGTERM"); } catch { /* harmless: the process is gone already */ }
    },
  };
}

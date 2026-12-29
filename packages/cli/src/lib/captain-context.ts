// captain-context.ts — #1015: which Claude transcript is the project's captain,
// and how big is its context. Ground truth from the session registry (#651,
// written by the captain's SessionStart hook), never an mtime guess.
import fs from "node:fs";
import { loadConfig } from "@squadrant/shared";
import { readClaudeContext } from "@squadrant/core";
import type { ContextMeter } from "@squadrant/core";
import { captainSessionDirs, readCaptainSessionRegistry } from "./captain-session-registry.js";
import type { CaptainSessionRecord } from "./handoff-facts.js";
import { reportPart } from "./cli-failure.js";

/** Newest registered claude captain session for `project` whose transcript exists, else null. */
export function captainSession(project: string): CaptainSessionRecord | null {
  try {
    const proj = loadConfig().projects[project];
    const newest = readCaptainSessionRegistry(...captainSessionDirs(project, proj?.spokeVault))
      .filter((r) => r.agent === "claude" && r.transcriptPath && fs.existsSync(r.transcriptPath))
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
    return newest ?? null;
  } catch (error) {
    reportPart("captains", "the session of a captain could not be looked up", error, { project });
    return null;
  }
}

/**
 * #867: the session a claude captain launch resumes — its own newest registered session whose transcript exists,
 * never one a side session owns. `claude -c` (newest session in the cwd) resumed a research side session sharing
 * the captain's cwd instead (reproduced live 2026-12-07); a side session that a mix-up once ran as the captain is
 * recorded in the registry too, hence the exclusion. Undefined ⇒ the caller keeps `-c`.
 */
export function captainResumeSessionId(project: string, sideSessionIds: ReadonlySet<string>): string | undefined {
  try {
    const proj = loadConfig().projects[project];
    return readCaptainSessionRegistry(...captainSessionDirs(project, proj?.spokeVault))
      .filter((r) => r.agent === "claude" && !sideSessionIds.has(r.sessionId) && r.transcriptPath && fs.existsSync(r.transcriptPath))
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]?.sessionId;
  } catch (error) {
    reportPart("captains", "the session of a captain could not be looked up, so it starts a new one", error, { project });
    return undefined;
  }
}

/** A fresh claude command (`claude …`) turned into a resume of `sessionId`. */
export function withClaudeResume(freshCmd: string, sessionId: string): string {
  if (!freshCmd.startsWith("claude")) throw new Error(`not a claude command: ${freshCmd.slice(0, 40)}`);
  return `claude --resume ${sessionId}${freshCmd.slice("claude".length)}`;
}

export function captainTranscriptPath(project: string): string | null {
  return captainSession(project)?.transcriptPath ?? null;
}

export function captainContext(project: string): ContextMeter {
  const p = captainTranscriptPath(project);
  return p ? readClaudeContext(p) : "unknown";
}

// captain-session-registry.ts — #651: ground-truth session attribution,
// recorded at the source instead of inferred after the fact. mtime-picking
// and content-sniffing for a role marker were both tried and both rejected:
// mtime-picking can select ANY session in the same project dir (including a
// human's plain, non-captain Claude session), and grepping transcript
// content for a marker is inference over a possibly-incomplete read, not
// ground truth. This file is the append-only registry itself; the hook that
// writes to it lives in commands/hooks.ts (SessionStart, captain role only).
import fs from "node:fs";
import path from "node:path";
import { reportDamaged, isolatedConfigDir, stateRoot, workspacePath } from "@squadrant/shared";
import type { CaptainSessionRecord } from "./handoff-facts.js";
import { SESSION_WINDOW_MS } from "./handoff-facts.js";

export { SESSION_WINDOW_MS };
export const CAPTAIN_SESSION_REGISTRY_FILE = "captain-sessions.jsonl";

/** Where a project's registry is written: it is system state, not a document (#1295, #1338). */
export const captainSessionDir = (project: string): string => path.join(stateRoot(), project);

/** Every place a project's registry is read from: the state root, then the documents folders it lived in before. */
export const captainSessionDirs = (project: string, spokeVault?: string): string[] =>
  [captainSessionDir(project), workspacePath(project), ...(spokeVault ? [spokeVault] : [])];

/** Moves a registry still in the documents folder into the state root. */
export function adoptWorkspaceRegistry(project: string): void {
  // A dev daemon has its own state root beside the real documents folder: it must not take the live registry.
  if ((process.env.SQUADRANT_STATE_DIR || isolatedConfigDir()) && !process.env.SQUADRANT_WORKSPACE_DIR) return;
  const legacy = path.join(workspacePath(project), CAPTAIN_SESSION_REGISTRY_FILE), claimed = legacy + ".tmp";
  try {
    fs.renameSync(legacy, claimed); // claimed first, so two sessions starting at once do not both copy it
  } catch {
    // harmless: there is no old list, or another session took it over
    return;
  }
  const dir = captainSessionDir(project), text = fs.readFileSync(claimed, "utf-8");
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, CAPTAIN_SESSION_REGISTRY_FILE), !text || text.endsWith("\n") ? text : text + "\n");
  fs.unlinkSync(claimed);
}

/** Append one session record. Creates the dir if needed. Never overwrites — the registry is a log, not a snapshot. */
export function appendCaptainSession(spokeVault: string, record: CaptainSessionRecord): void {
  fs.mkdirSync(spokeVault, { recursive: true });
  const file = path.join(spokeVault, CAPTAIN_SESSION_REGISTRY_FILE);
  fs.appendFileSync(file, JSON.stringify(record) + "\n");
}

/** SessionEnd hook: append an end marker for a session. Folded onto its start record by `readCaptainSessionRegistry`. */
export function appendCaptainSessionEnd(spokeVault: string, sessionId: string, endedAt: string): void {
  fs.mkdirSync(spokeVault, { recursive: true });
  fs.appendFileSync(path.join(spokeVault, CAPTAIN_SESSION_REGISTRY_FILE), JSON.stringify({ event: "end", sessionId, endedAt }) + "\n");
}

/** Read every recorded session in these dirs; an end marker in one closes a start in another. A corrupt line is skipped, not fatal. */
export function readCaptainSessionRegistry(...dirs: string[]): CaptainSessionRecord[] {
  const records: CaptainSessionRecord[] = [];
  const ends = new Map<string, string>();
  for (const file of dirs.map((d) => path.join(d, CAPTAIN_SESSION_REGISTRY_FILE))) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as CaptainSessionRecord & { event?: string; endedAt?: string };
        if (rec.event === "end") {
          // the latest end wins (resumed sessions end again)
          if (rec.endedAt && !(ends.get(rec.sessionId)! > rec.endedAt)) ends.set(rec.sessionId, rec.endedAt);
        } else records.push(rec);
      } catch (e) {
        reportDamaged("captains", file, e, { torn: true }); // skip the line
      }
    }
  }
  return records.map((r) => (ends.has(r.sessionId) ? { ...r, endedAt: ends.get(r.sessionId) } : r));
}

export interface GapSessionSelection {
  /** Sessions not covered by the checkpoint (or, with no checkpoint, within the fallback window), newest first. */
  gapSessions: CaptainSessionRecord[];
  /** True when there was no checkpoint at all and selection fell back to a bounded recency window. */
  usedFallbackWindow: boolean;
}

/**
 * The gap: prior captain sessions not yet covered by any archived handoff.
 * Excludes the running session by id (ground truth, not "newest file").
 *
 * With a checkpoint (the newest archived handoff — see handoff-archive.ts),
 * a session is in the gap iff it started strictly after the checkpoint's
 * timestamp — the checkpoint already covers everything before it, so
 * there's no reason to re-read those sessions' transcripts. No window bound
 * applies here: an old checkpoint still fully anchors the boundary.
 *
 * With NO checkpoint at all (nothing has ever been archived), there's no
 * boundary to anchor on, so this falls back to a bounded recency window —
 * otherwise a cold-start project would try to read its entire history.
 */
export function selectGapSessions(
  records: CaptainSessionRecord[],
  currentSessionId: string,
  checkpoint: { ageMs: number } | null,
  now: number,
  fallbackWindowMs: number = SESSION_WINDOW_MS,
): GapSessionSelection {
  const excludingCurrent = records.filter((r) => r.sessionId !== currentSessionId);

  const filtered = checkpoint
    ? excludingCurrent.filter((r) => Date.parse(r.startedAt) > now - checkpoint.ageMs)
    : excludingCurrent.filter((r) => now - Date.parse(r.startedAt) <= fallbackWindowMs);

  return {
    gapSessions: filtered.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)),
    usedFallbackWindow: !checkpoint,
  };
}

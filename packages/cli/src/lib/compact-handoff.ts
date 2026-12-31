// #1010: after a Claude captain's context is compacted, hand it its own handoff
// back. Pure of daemon/IPC — reads the project's handoff files only.
import fs from "node:fs";
import path from "node:path";
import { workspacePath, CONFIG_DIR } from "@squadrant/shared";
import { readNewestArchivedHandoff } from "./handoff-archive.js";
import { reportPart } from "./cli-failure.js";

export const COMPACT_NOTE = "Context was just compacted. This is your handoff; continue from nextSteps.";

/**
 * The text to inject on SessionStart(source=compact) for a captain, or "" when
 * nothing applies. Prefers the live `handoff.json` (the rollover skill just wrote
 * it and nothing has archived it yet), else the newest archived one — the same
 * selection `squadrant handoff facts` uses for its checkpoint.
 */
/** #1015: SessionStart(source=compact) for a captain session (not a crew). */
export function isCaptainCompactStart(payload: unknown, env: NodeJS.ProcessEnv, project: string | null | undefined): boolean {
  return (payload as { source?: unknown } | null)?.source === "compact"
    && env.SQUADRANT_ROLE === "captain" && !env.SQUADRANT_CREW_TASK_ID && !!project;
}

export function compactHandoffContext(
  payload: unknown,
  env: NodeJS.ProcessEnv,
  project: string | null | undefined,
  workspaceDir: (project: string) => string = workspacePath,
  budget: number = HANDOFF_BUDGET,
): string {
  // #1298: the commander writes no handoff; the task records are where it goes on from.
  if (!isCaptainCompactStart(payload, env, project) || !project || env.SQUADRANT_COMMANDER === "1") return "";
  const dir = workspaceDir(project);
  let handoff: string | null = null;
  let file = path.join(dir, "handoff.json");
  try {
    handoff = fs.readFileSync(file, "utf-8");
  } catch {
    // harmless: there is none, and the newest archived one is given instead
    const archived = readNewestArchivedHandoff(dir, Date.now(), false);
    if (archived) {
      handoff = JSON.stringify(archived.content, null, 2);
      file = archived.path;
    }
  }
  if (!handoff) return "";
  const full = `${COMPACT_NOTE}\n\n<handoff project="${project}">\n${handoff.trim()}\n</handoff>`;
  return full.length <= budget ? full : boundedHandoff(handoff, project, file, budget);
}

/**
 * #1207: Claude Code replaces an additionalContext string over ~10k chars with a ~2 KB
 * <persisted-output> preview (measured on 2.1.337: 9,000 chars arrive whole, 11,000 do not).
 * The handoff shares its string with the rules block and the crew ledger, so it gets 6k.
 */
export const HANDOFF_BUDGET = 6000;
const STATE_CAP = 1500;
const STEP_CAP = 400;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const asText = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v ?? ""));

/** Over budget: currentState + as many nextSteps as fit + the file path to read for the rest. */
function boundedHandoff(raw: string, project: string, file: string, budget: number): string {
  let session: Record<string, unknown> = {};
  try {
    const o = JSON.parse(raw);
    session = (o?.session ?? o) as Record<string, unknown>;
  } catch { /* harmless: unparsable: path only */ }
  const steps = Array.isArray(session.nextSteps) ? session.nextSteps.map(asText) : [];
  const head = `Context was just compacted. Your handoff (${raw.length} chars) is over the ${budget}-char injection budget, so only currentState and the first nextSteps are below. Read ${file} for the rest (decisions, openBranches, blockedItems, remaining nextSteps) before acting on them; continue from nextSteps.\n\n<handoff project="${project}" path="${file}" partial="true">\ncurrentState: ${clip(asText(session.currentState), STATE_CAP)}\nnextSteps:`;
  const tail = (left: number) => (left ? `\n(${left} more nextSteps in the file)` : "") + "\n</handoff>";
  let body = head;
  let shown = 0;
  for (const step of steps) {
    const line = `\n- ${clip(step, STEP_CAP)}`;
    if ((body + line + tail(steps.length - shown - 1)).length > budget) break;
    body += line;
    shown++;
  }
  return body + tail(steps.length - shown);
}

/**
 * #1109: skill text does not survive a compact, so a compacted captain gets the captain-ops core
 * (trigger table + core-only rules) back. Read at runtime from the synced plugin skill, the one source.
 * Fail-open: "" when the file is unreadable or this is not a captain compact start.
 */
export function compactCoreContext(
  payload: unknown,
  env: NodeJS.ProcessEnv,
  project: string | null | undefined,
  skillFile: string = path.join(CONFIG_DIR, "plugin", "skills", "captain-ops", "SKILL.md"),
): string {
  if (!isCaptainCompactStart(payload, env, project) || env.SQUADRANT_COMMANDER === "1") return "";
  try {
    const body = fs.readFileSync(skillFile, "utf-8").replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
    return body ? `${CORE_NOTE}\n\n<captain-ops>\n${body}\n</captain-ops>` : "";
  } catch (error) {
    reportPart("captains", "the playbook of a captain cannot be read", error);
    return "";
  }
}

export const CORE_NOTE = "Context was just compacted. This is your captain-ops core: read the reference file its trigger table names before each action.";

/** Fold extra context into a hook-output JSON string (or create one) so stdout stays a single JSON document. */
export function appendAdditionalContext(out: string, extra: string, hookEventName = "SessionStart"): string {
  if (!extra) return out;
  if (!out) return JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: extra } });
  try {
    const o = JSON.parse(out);
    const prev = o?.hookSpecificOutput?.additionalContext;
    o.hookSpecificOutput = { ...o.hookSpecificOutput, additionalContext: prev ? `${prev}\n\n${extra}` : extra };
    return JSON.stringify(o);
  } catch (error) {
    reportPart("hooks", "a part of what a hook says was lost", error);
    return out;
  }
}

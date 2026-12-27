// t35: what the Settings tab reads and changes besides the mode: the numbers in config.json and the project's done.yaml.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomicSync, type PlannerSettings, type PlannerSettingsView, type SquadrantConfig } from "@squadrant/shared";
import { parseWorkflow, workflowPath, type Workflow } from "./workflow.js";

export const PLANNER_DEFAULTS: PlannerSettings = { sessions: 3, waitMinutes: 15, keepAwake: true, patrolMinutes: 30 };
const RANGE = { sessions: [1, 12], waitMinutes: [1, 240], patrolMinutes: [5, 240] } as const;

export function plannerSettings(config: SquadrantConfig): PlannerSettings {
  const { automatic: a, patrol: p } = config.defaults.planner ?? {};
  // Written by hand it may be anything, also a part of a minute; what makes no sense counts as not written.
  const given = (k: keyof typeof RANGE, v: unknown) => (typeof v === "number" && v > 0 ? v : PLANNER_DEFAULTS[k]);
  return { sessions: Math.max(1, Math.floor(given("sessions", a?.sessions))), waitMinutes: given("waitMinutes", a?.waitMinutes), keepAwake: a?.keepAwake ?? PLANNER_DEFAULTS.keepAwake, patrolMinutes: given("patrolMinutes", p?.everyMinutes) };
}

/** The config with these settings in it; every other field stays as it is. Throws for a number out of range. */
export function withSettings(config: SquadrantConfig, s: Partial<PlannerSettings>): SquadrantConfig {
  for (const [k, [min, max]] of Object.entries(RANGE) as [keyof typeof RANGE, readonly [number, number]][]) {
    const v = s[k];
    if (v !== undefined && (!Number.isInteger(v) || v < min || v > max)) throw new Error(`'${k}' must be a whole number from ${min} to ${max}`);
  }
  const out = structuredClone(config);
  const planner = (out.defaults.planner ??= {});
  const { patrolMinutes, ...auto } = s;
  const given = Object.fromEntries(Object.entries(auto).filter(([, v]) => v !== undefined));
  if (Object.keys(given).length) planner.automatic = { ...planner.automatic, ...given };
  if (patrolMinutes !== undefined) planner.patrol = { ...planner.patrol, everyMinutes: patrolMinutes };
  return out;
}

const count = (n: number, what: string) => `${n} step${n === 1 ? "" : "s"} ${what}`;
const hasReview = (w: Workflow) => !!w.pre?.some((s) => s.review);
export const saysWorkflow = (w: Workflow) => `${count(w.pre?.length ?? 0, "before review")}, ${count(w.steps.length, "of Done")}`;

/** Would this text be taken? One sentence about it; throws the reason when not. */
export function checkWorkflowText(text: string): string {
  const w = parseWorkflow(text, "done.yaml");
  return `The file can be used: ${saysWorkflow(w)}.${hasReview(w) ? "" : " It has no review step, so Automatic would go back to Patrol."}`;
}

const readText = (file: string): string => { try { return readFileSync(file, "utf-8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return ""; throw e; } };

/** `was`: the text it was edited from. The file is the operator's: one that changed meanwhile is not written over. */
export function saveWorkflowText(docsRoot: string, project: string, text: string, was: string): Workflow {
  const w = parseWorkflow(text, "done.yaml");
  const file = workflowPath(docsRoot, project);
  const now = readText(file);
  if (now !== was) throw new Error("done.yaml changed on disk since you opened it, so nothing was saved. Copy your text, take the saved file back, and put your change in again");
  mkdirSync(dirname(file), { recursive: true });
  if (now) writeFileAtomicSync(`${file}.bak`, now);
  writeFileAtomicSync(file, text.endsWith("\n") ? text : `${text}\n`);
  return w;
}

export function workflowView(docsRoot: string, project: string): PlannerSettingsView["file"] {
  const path = workflowPath(docsRoot, project);
  let text = "";
  const steps = (l: Workflow["steps"] = []) => l.map((s) => ({ name: s.name, ...(s.session ? { session: true as const } : {}), ...(s.review ? { review: true as const } : {}) }));
  try {
    text = readText(path);
    const w = text.trim() ? parseWorkflow(text, "done.yaml") : { steps: [] };
    return { path, text, pre: steps(w.pre), done: steps(w.steps) };
  } catch (e) { return { path, text, pre: [], done: [], error: (e as Error).message }; }
}

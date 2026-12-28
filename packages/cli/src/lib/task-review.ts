// t35: `squadrant task review`, the step before review: a fresh agent without a tab reads the card and the diff.
// t57: the same agent reads a plan before automatic mode accepts it.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runHeadless } from "@squadrant/agents";
import { answerText, notMade, planReviewPrompt, planReviewResult, readCrewResumeInfo, type PlanReviewResult, reviewedBy, reviewerFor, reviewPrompt, reviewResult, type TaskReviewResult } from "@squadrant/core";
import { loadConfig, resolveRoleEnv, type PlannerCard, type RoleAssignment, type SquadrantConfig } from "@squadrant/shared";
import { plannerBoard } from "./planner-client.js";

/** Under the step's 20 minutes, so that the step says why it stopped. */
const AGENT_MS = 18 * 60_000;

export interface ReviewDeps {
  env: NodeJS.ProcessEnv;
  cwd: string;
  card(project: string, id: string): Promise<PlannerCard | undefined>;
  /** The words of the card's goal. */
  goal(project: string, id: string): Promise<string | undefined>;
  defaults(): SquadrantConfig["defaults"];
  /** What a crew was started with, as far as it was recorded. */
  crewStart(project: string, crewTaskId: string): Pick<RoleAssignment, "model" | "backend"> | undefined;
  timeoutMs?: number;
}
const real = (): ReviewDeps => ({ env: process.env, cwd: process.cwd(), card: async (p, id) => (await plannerBoard([p])).tasks.find((t) => t.id === id), goal: async (p, id) => (await plannerBoard([p])).goals.find((g) => g.id === id)?.text, defaults: () => loadConfig().defaults, crewStart: (p, id) => readCrewResumeInfo(p, id) });

/** The agent and model of the session that holds the card, as far as squadrant knows them. */
function builderOf(t: PlannerCard, project: string, d: ReviewDeps): RoleAssignment | undefined {
  const h = t.holder;
  if (!h) return undefined;
  const { roles, models } = d.defaults();
  const configured = h.role === "captain" ? roles?.captain : h.role === "crew" ? roles?.crew : undefined;
  const role = configured?.agent === h.agent ? configured : undefined;
  const crew = h.crewTaskId ? d.crewStart(project, h.crewTaskId) : undefined;
  // Only a captain is sure to run its role's model: a crew can be given another, and not every one records it.
  const model = crew?.model ?? h.model ?? (h.role === "captain" ? role?.model ?? models?.captain : undefined);
  const backend = crew?.backend ?? role?.backend;
  return { agent: h.agent, ...(model ? { model } : {}), ...(backend ? { backend } : {}), ...(role?.env ? { env: role.env } : {}) };
}

function diffOf(cwd: string, base: string, sha: string): string {
  const git = (...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  // The base as the remote has it, when there is one.
  let ref = base;
  try { git("rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`); ref = `origin/${base}`; } catch { /* no remote */ }
  return git("diff", `${ref}...${sha}`);
}

/** The plan note and the file it names. */
function planOf(t: PlannerCard): string | undefined {
  if (!t.plan) return undefined;
  let file = "";
  // A plan that cannot be read is reviewed without.
  if (t.plan.path) try { file = readFileSync(resolve(t.holder?.cwd ?? "/", t.plan.path), "utf-8"); } catch { /* gone */ }
  return [t.plan.note, file].filter(Boolean).join("\n\n") || undefined;
}

async function ask(prompt: string, role: RoleAssignment, d: ReviewDeps): Promise<string> {
  // The reviewer is nobody in squadrant: no task, no crew, no role.
  const env = { ...Object.fromEntries(Object.entries(d.env).filter(([k]) => !k.startsWith("SQUADRANT_"))), ...resolveRoleEnv(role.env) };
  let answer: string | undefined, failed: string | undefined;
  const run = runHeadless({
    provider: role.agent, task: prompt, id: "review", cwd: d.cwd, options: { readOnly: true, ...(role.model ? { model: role.model } : {}) },
    spawn: ((cmd: string, args: string[], o: object) => spawn(cmd, args, { ...o, env })) as typeof spawn,
    emit: (e) => { if (e.type === "task.failed") failed = e.error; },
    writeResult: (_id, payload) => { answer = payload; return ""; },
  });
  let late = false;
  const timer = setTimeout(() => { late = true; run.kill(); }, d.timeoutMs ?? AGENT_MS);
  try { await run.result; } finally { clearTimeout(timer); }
  if (late) throw new Error(`${role.agent} did not answer in ${Math.round((d.timeoutMs ?? AGENT_MS) / 60_000)} minutes`);
  if (failed !== undefined || answer === undefined) throw new Error(`${role.agent} did not answer: ${(failed ?? "no output").slice(-200)}`);
  return answer;
}

const cardOf = (t: PlannerCard) => ({ id: t.id, title: t.title, text: t.text, doneWhen: t.doneWhen, unsure: t.unsure, decided: t.decided });
async function review(prompt: string, t: PlannerCard, project: string, d: ReviewDeps): Promise<{ answer: string; by: string }> {
  const builder = builderOf(t, project, d);
  const role = reviewerFor(d.defaults().roles, builder);
  return { answer: answerText(await ask(prompt, role, d)), by: reviewedBy(role, builder) };
}

/** The plan that waits on a card, read by a fresh agent in the folder its session works in. */
export async function planReview(project: string, id: string, d: ReviewDeps = real()): Promise<PlanReviewResult> {
  const t = await d.card(project, id);
  if (!t?.plan) throw new Error(`${id} has no plan that waits`);
  const goal = t.goalId ? await d.goal(project, t.goalId) : undefined;
  const plan = [planOf(t), t.plan.handoff && `Handoff to the building: ${t.plan.handoff}`].filter(Boolean).join("\n\n");
  const { answer, by } = await review(planReviewPrompt({ card: { ...cardOf(t), plan }, ...(goal ? { goal } : {}), ...(t.planReview?.findings ? { before: t.planReview.findings } : {}), tag: randomBytes(6).toString("hex") }), t, project, d);
  return planReviewResult(answer, by);
}

export async function taskReview(d: ReviewDeps = real()): Promise<TaskReviewResult> {
  const { SQUADRANT_PROJECT: project, SQUADRANT_TASK: id, SQUADRANT_BASE: base, SQUADRANT_SHA: sha } = d.env;
  if (!project || !id || !base || !sha) return notMade("this command is a step under 'pre-done:' of done.yaml; it reads SQUADRANT_PROJECT, SQUADRANT_TASK, SQUADRANT_BASE and SQUADRANT_SHA");
  try {
    const t = await d.card(project, id);
    if (!t) return notMade(`there is no task ${id} in ${project}`);
    const diff = diffOf(d.cwd, base, sha);
    const plan = planOf(t);
    const { answer, by } = await review(reviewPrompt({ card: { ...cardOf(t), plan }, diff, base, tag: randomBytes(6).toString("hex") }), t, project, d);
    return reviewResult(answer, by);
  } catch (e) {
    return notMade((e as Error).message);
  }
}

// t35: `squadrant task review`, the step before review: a fresh agent without a tab reads the card and the diff.
// t57: the same agent reads a plan before automatic mode accepts it.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runHeadless } from "@squadrant/agents";
import { answerText, blockersOf, cardDigest, doubtPrompt, notMade, openOf, planReviewPrompt, planReviewResult, readCrewResumeInfo, type PlanReviewResult, readReview, reviewedBy, reviewerFor, type ReviewBefore, reviewPrompt, reviewResult, roundsOf, splitDiff, stillPassed, takeDoubts, type TaskReviewResult } from "@squadrant/core";
import { loadConfig, resolveRoleEnv, type PlannerCard, type RoleAssignment, type SquadrantConfig } from "@squadrant/shared";
import { plannerBoard } from "./planner-client.js";

/** Under the step's 20 minutes, so that the step says why it stopped. */
const AGENT_MS = 18 * 60_000;
/** With less than this left the second agent is not asked. */
const DOUBT_MS = 2 * 60_000;
/** That many agents read one large diff at the same time; a larger one is not reviewed. */
const MAX_PARTS = 8;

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

/**
 * What the review reads. The whole work; or, when an earlier review read it up to a commit that is still in the branch,
 * only the files of this work that changed since (t65). After a rebase that commit is gone, and everything is read again,
 * as for `whole`. What the reviews before found goes along either way (t86).
 */
function diffOf(cwd: string, base: string, sha: string, t: PlannerCard, card: string, whole: boolean): { diff: string; before?: ReviewBefore } {
  const run = (dir: string, a: string[]) => execFileSync("git", ["-C", dir, "-c", "core.quotepath=off", "--literal-pathspecs", ...a], { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const root = run(cwd, ["rev-parse", "--show-toplevel"]).trim(); // paths are named from here
  const git = (...a: string[]) => run(root, a);
  const diff = (range: string, files: string[] = []) => git("diff", "--src-prefix=a/", "--dst-prefix=b/", range, ...(files.length ? ["--", ...files] : []));
  const names = (range: string) => git("diff", "--name-only", "--no-renames", "-z", range).split("\0").filter(Boolean);
  // The base as the remote has it, when there is one.
  let ref = base;
  try { git("rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`); ref = `origin/${base}`; } catch { /* harmless: no such branch on the remote; the local one is used */ }
  const last = t.lastReview;
  if (!last) return { diff: diff(`${ref}...${sha}`) };
  try { git("merge-base", "--is-ancestor", last.sha, sha); } catch { /* harmless: the last review was of other commits, so all is read */ whole = true; }
  const rounds = roundsOf(t);
  const before = {
    sha: last.sha, notes: last.notes, cardChanged: last.card !== card, open: openOf(rounds),
    // The fixed ones too: another old place of one is named as a case of it.
    settled: rounds.findings.filter((f) => f.state !== "open"),
  };
  if (whole) return { diff: diff(`${ref}...${sha}`), before: { ...before, gone: [], whole } };
  const own = new Set(names(`${ref}...${sha}`));
  const files = names(`${last.sha}..${sha}`).filter((f) => own.has(f));
  return {
    diff: files.length ? diff(`${last.sha}..${sha}`, files) : "",
    before: { ...before, gone: names(`${ref}...${last.sha}`).filter((f) => !own.has(f)) },
  };
}

/** The plan note and the file it names. */
function planOf(t: PlannerCard): string | undefined {
  if (!t.plan) return undefined;
  let file = "";
  // A plan that cannot be read is reviewed without.
  if (t.plan.path) try { file = readFileSync(resolve(t.holder?.cwd ?? "/", t.plan.path), "utf-8"); } catch { /* harmless: the plan is gone, and the review reads the card alone */ }
  return [t.plan.note, file].filter(Boolean).join("\n\n") || undefined;
}

async function ask(prompt: string, role: RoleAssignment, d: ReviewDeps, stop?: AbortSignal): Promise<string> {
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
  const end = () => { run.kill(); };
  stop?.addEventListener("abort", end, { once: true });
  try { await run.result; } finally { clearTimeout(timer); stop?.removeEventListener("abort", end); }
  if (late) throw new Error(`${role.agent} did not answer in ${Math.round((d.timeoutMs ?? AGENT_MS) / 60_000)} minutes`);
  if (failed !== undefined || answer === undefined) throw new Error(`${role.agent} did not answer: ${(failed ?? "no output").slice(-200)}`);
  return answer;
}

const cardOf = (t: PlannerCard) => ({ id: t.id, title: t.title, text: t.text, doneWhen: t.doneWhen, unsure: t.unsure, decided: t.decided, ...(t.fault ? { fault: true } : {}) });
/** One fresh agent per prompt, at the same time. When one gives no answer, the others are ended too. */
async function review(prompts: string[], t: PlannerCard, project: string, d: ReviewDeps): Promise<{ answers: string[]; by: string }> {
  const builder = builderOf(t, project, d);
  const role = reviewerFor(d.defaults().roles, builder);
  const stop = new AbortController();
  try {
    return { answers: await Promise.all(prompts.map(async (p) => answerText(await ask(p, role, d, stop.signal)))), by: reviewedBy(role, builder) };
  } finally { stop.abort(); }
}

/** The plan that waits on a card, read by a fresh agent in the folder its session works in. */
export async function planReview(project: string, id: string, d: ReviewDeps = real()): Promise<PlanReviewResult> {
  const t = await d.card(project, id);
  if (!t?.plan) throw new Error(`${id} has no plan that waits`);
  const goal = t.goalId ? await d.goal(project, t.goalId) : undefined;
  const plan = [planOf(t), t.plan.handoff && `Handoff to the building: ${t.plan.handoff}`].filter(Boolean).join("\n\n");
  const { answers, by } = await review([planReviewPrompt({ card: { ...cardOf(t), plan }, ...(goal ? { goal } : {}), ...(t.planReview?.findings ? { before: t.planReview.findings } : {}), tag: randomBytes(6).toString("hex") })], t, project, d);
  return planReviewResult(answers[0], by);
}

export async function taskReview(d: ReviewDeps = real()): Promise<TaskReviewResult> {
  const { SQUADRANT_PROJECT: project, SQUADRANT_TASK: id, SQUADRANT_BASE: base, SQUADRANT_SHA: sha } = d.env;
  if (!project || !id || !base || !sha) return notMade("this command is a step under 'pre-done:' of done.yaml; it reads SQUADRANT_PROJECT, SQUADRANT_TASK, SQUADRANT_BASE and SQUADRANT_SHA");
  try {
    const t = await d.card(project, id);
    if (!t) return notMade(`there is no task ${id} in ${project}`);
    const digest = cardDigest(t), until = Date.now() + (d.timeoutMs ?? AGENT_MS);
    // Whether a fix of Patrol's is safe is a question about all of it, so all of it is read each time.
    const { diff, before } = diffOf(d.cwd, base, sha, t, digest, !!t.fault);
    if (before && !before.whole && !diff && !before.gone.length && !before.open.length && !before.cardChanged) return stillPassed(before, digest);
    const parts = splitDiff(diff);
    if (parts.length > MAX_PARTS) return notMade(`the diff is too large, ${diff.length} characters in ${parts.length} parts, and at most ${MAX_PARTS} are read. Split the work, or ask the operator`);
    const card = { ...cardOf(t), plan: planOf(t) };
    const prompts = parts.map((p, i) => reviewPrompt({
      card, diff: p.diff, base, tag: randomBytes(6).toString("hex"), ...(before ? { before } : {}),
      ...(parts.length > 1 ? { part: { n: i + 1, of: parts.length, others: parts.flatMap((o) => (o === p ? [] : o.files)) } } : {}),
    }));
    const { answers, by } = await review(prompts, t, project, d);
    const open = before?.open ?? [];
    const said = readReview(answers, by, digest, { fault: !!t.fault, open });
    if ("code" in said) return said;
    if (before && !before.whole) said.since = before.sha;
    // t86: a blocker can stop the card, so a second fresh agent tries to disprove it. Without an answer it stands.
    const blockers = blockersOf(said, open), left = until - Date.now();
    if (blockers.length && left >= Math.min(DOUBT_MS, d.timeoutMs ?? DOUBT_MS)) {
      try {
        const second = await review([doubtPrompt({ card, base, tag: randomBytes(6).toString("hex"), blockers })], t, project, { ...d, timeoutMs: left });
        takeDoubts(second.answers[0], blockers);
      } catch (e) {
        console.error(`The second agent, which looks at the blockers again, gave no answer, so they stand: ${(e as Error).message}`);
      }
    }
    return reviewResult(said, open);
  } catch (e) {
    return notMade((e as Error).message);
  }
}

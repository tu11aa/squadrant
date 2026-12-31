// t35: what automatic mode decides, by rule and without a side effect. runtime.ts carries it out through the door.
import type { PlannerGoal, PlannerTask, PlannerWaiting } from "@squadrant/shared";
import { hasEnded, inSetup, phaseOf } from "./board.js";
import type { TaskView } from "./engine.js";
import { planInReview, planStep } from "./plan-review.js";
import { startable } from "./stack.js";

/** How often it answers one card before the operator has to look: a session that goes on asking does not get further. */
export const MAX_ANSWERS = 3;
export const AUTO_ANSWER = "Take the option you recommend, and go on.";
/** t35: built on the planner's reading and finished: only the operator says if that is what they meant. */
export const waitsForThem = (t: PlannerTask) => !!t.unsure && !!t.finished && !t.finishing && !t.more;

export interface AutoInput {
  now: number;
  /** The goals of one scope that may go, in the order of the run. */
  goals: PlannerGoal[];
  /** Every task of the scope. */
  tasks: PlannerTask[];
  view(t: PlannerTask): TaskView;
  automatic(project: string): boolean;
  /** t94: does this project start a phase before the pull requests of the one before it are merged? */
  stacks?(project: string): boolean;
}
export type AutoStep = { project: string; task: string } & ({ do: "review" | "accept" | "answer" | "done" | "start" } | { do: "park"; reason: string });
export interface AutoPlan {
  /** The first goal in which something can still move without the operator. Only its cards are started. */
  active?: PlannerGoal;
  steps: AutoStep[];
}

export function autoPlan(i: AutoInput): AutoPlan {
  const steps: AutoStep[] = [];
  let active: PlannerGoal | undefined;
  for (const g of i.goals) {
    const cards = i.tasks.filter((t) => t.goal === g.id && !t.parent && t.stage !== "dropped");
    const free = cards.filter((t) => !hasEnded(t) && !t.parked && !t.fault && i.automatic(t.project));
    const parks = new Set<PlannerTask>();
    for (const t of free) {
      const step = decide(t, i);
      if (step) steps.push({ project: t.project, task: t.id, ...step });
      if (step?.do === "park") parks.add(t);
    }
    if (active) continue;
    // Done, not finished, lets the next phase start: its worktrees are cut from a base that has the work. An unsure
    // card waits for the operator, so for the unsure cards after it "finished" is enough (t35, D13).
    const ready = (t: PlannerTask) => cards.every((c) => hasEnded(c) || (phaseOf(c) ?? Infinity) >= phaseOf(t)! || (!!t.unsure && waitsForThem(c)));
    const can = free.filter((t) => phaseOf(t) && !parks.has(t) && !waitsForThem(t) && ready(t));
    // t94: one that has no single branch to build on does not move, and its goal does not hold the ones behind it.
    const { blocked } = startable(can.filter((t) => t.stage === "backlog" && !inSetup(t)), i.tasks, i.stacks ?? (() => false));
    const moves = can.filter((t) => !blocked.has(t));
    if (!moves.length) continue;
    active = g;
    let starts = moves.filter((t) => t.stage === "backlog" && !inSetup(t) && !t.stopping); // also when nobody judged it in time
    // Nobody said go: one card of the goal at a time, the sure ones first.
    if (g.run?.saferSince) {
      const atWork = free.some((t) => !parks.has(t) && !waitsForThem(t) && (t.setup ? !t.setup.steps.some((s) => s.state === "failed") : t.stage !== "backlog"));
      starts = atWork ? [] : starts.sort((a, b) => Number(!!a.unsure) - Number(!!b.unsure) || phaseOf(a)! - phaseOf(b)!).slice(0, 1);
    }
    for (const t of starts) steps.push({ project: t.project, task: t.id, do: "start" });
  }
  return { ...(active ? { active } : {}), steps };
}

type Decision = { do: "review" | "accept" | "answer" | "done" } | { do: "park"; reason: string };
/** What a card that was started needs from the operator now, decided for them. What only a patrol can solve is not here. */
function decide(t: PlannerTask, i: AutoInput): Decision | undefined {
  if (t.stage === "backlog" || inSetup(t)) return undefined;
  const w = i.view(t).waiting;
  // Its review runs or is tried again: the card waits for nobody then.
  if (!w && planInReview(t)) return planStep(t, i.now);
  const park = (reason: string): Decision => ({ do: "park", reason });
  // Its captain passed the question on and was told to do so only for what must wait.
  const kid = i.tasks.find((c) => c.project === t.project && c.parent === t.id && !hasEnded(c) && c.question?.for === "operator"
    && (t.operatorPrompt?.at ?? 0) <= (c.question.passedUpAt ?? c.question.askedAt));
  if (kid) return park(`its crew ${kid.id} "${kid.title}" asks: ${kid.question!.text}`);
  const rules: Partial<Record<PlannerWaiting["kind"], () => Decision | undefined>> = {
    question: () => (t.question!.mustWait ? park(t.question!.text)
      : (t.autoAnswers ?? 0) >= MAX_ANSWERS ? park(`it asked again after ${MAX_ANSWERS} automatic answers: ${t.question!.text}`) : { do: "answer" }),
    plan: () => planStep(t, i.now),
    finished: () => ({ do: "done" }),
    "gave-up": () => park(`its session gave up: ${w!.text}`),
    workflow: () => park(w!.text),
  };
  return w && !(w.kind === "finished" && t.unsure) ? rules[w.kind]?.() : undefined;
}

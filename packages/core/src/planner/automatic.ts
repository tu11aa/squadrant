// t35: what automatic mode decides, by rule and without a side effect. runtime.ts carries it out through the door.
import type { PlannerGoal, PlannerTask, PlannerWaiting } from "@squadrant/shared";
import { hasEnded, inSetup, phaseOf } from "./board.js";
import type { TaskView } from "./engine.js";

/** How often it answers one card before the operator has to look: a session that goes on asking does not get further. */
export const MAX_ANSWERS = 3;
export const AUTO_ANSWER = "Take the option you recommend, and go on.";

export interface AutoInput {
  /** The goals of one scope that may go, in the order of the run. */
  goals: PlannerGoal[];
  /** Every task of the scope. */
  tasks: PlannerTask[];
  view(t: PlannerTask): TaskView;
  automatic(project: string): boolean;
}
export type AutoStep = { project: string; task: string } & ({ do: "accept" | "answer" | "done" | "start" } | { do: "park"; reason: string });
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
    const free = cards.filter((t) => !hasEnded(t) && !t.parked && i.automatic(t.project));
    const parks = new Set<PlannerTask>();
    for (const t of free) {
      const step = decide(t, i);
      if (step) steps.push({ project: t.project, task: t.id, ...step });
      if (step?.do === "park") parks.add(t);
    }
    if (active) continue;
    // Done, not finished, lets the next phase start: its worktrees are cut from a base that has the work.
    const now = Math.min(...cards.filter((t) => !hasEnded(t)).map((t) => phaseOf(t) ?? Infinity));
    const moves = free.filter((t) => phaseOf(t) === now && !parks.has(t));
    if (!moves.length) continue;
    active = g;
    for (const t of moves) if (t.stage === "backlog" && !t.setup && !t.stopping) steps.push({ project: t.project, task: t.id, do: "start" });
  }
  return { ...(active ? { active } : {}), steps };
}

type Decision = { do: "accept" | "answer" | "done" } | { do: "park"; reason: string };
/** What a card that was started needs from the operator now, decided for them. What only a patrol can solve is not here. */
function decide(t: PlannerTask, i: AutoInput): Decision | undefined {
  if (t.stage === "backlog" || inSetup(t)) return undefined;
  const w = i.view(t).waiting;
  const park = (reason: string): Decision => ({ do: "park", reason });
  // Its captain passed the question on and was told to do so only for what must wait.
  const kid = i.tasks.find((c) => c.project === t.project && c.parent === t.id && !hasEnded(c) && c.question?.for === "operator"
    && (t.operatorPrompt?.at ?? 0) <= (c.question.passedUpAt ?? c.question.askedAt));
  if (kid) return park(`its crew ${kid.id} "${kid.title}" asks: ${kid.question!.text}`);
  const rules: Partial<Record<PlannerWaiting["kind"], () => Decision>> = {
    question: () => (t.question!.mustWait ? park(t.question!.text)
      : (t.autoAnswers ?? 0) >= MAX_ANSWERS ? park(`it asked again after ${MAX_ANSWERS} automatic answers: ${t.question!.text}`) : { do: "answer" }),
    plan: () => ({ do: "accept" }),
    finished: () => ({ do: "done" }),
    "gave-up": () => park(`its session gave up: ${w!.text}`),
    workflow: () => park(w!.text),
  };
  return w && rules[w.kind]?.();
}

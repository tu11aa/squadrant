// #1298: the one line a task's session is told about its goal. Rebuilt from the records every time.
import { resolve } from "node:path";
import type { Day, PlannerGoal, PlannerGoalView, PlannerStage, PlannerTask } from "@squadrant/shared";
import { daysBetween, sayDay, sayDaysLeft } from "./days.js";

const PERIOD = { day: "today", week: "this week", month: "this month" } as const;

const CLOSED = { reached: "was marked reached", "let-go": "was let go", deleted: "was deleted" } as const;
const ANYWAY = "unless you are told otherwise.";

/** What a session at work hears when what it was told about its goal no longer holds (#1307). */
export function goalNews(goal: PlannerGoal | undefined, was: string | undefined, now: string | undefined): string | undefined {
  if (!goal) return "This task no longer has a goal.";
  // Never told of it: that a goal is closed is no news.
  if (goal.state !== "open") return was ? `The goal "${goal.text}" ${CLOSED[goal.state]}. Go on with your task ${ANYWAY}` : undefined;
  const closed = was ? (JSON.parse(was) as unknown[]) : [];
  return closed.length === 2 && closed[1] === goal.id ? `The goal "${goal.text}" is open again. ${now}` : now;
}

/** What a finished card left for the ones after it. */
function left(t: PlannerTask): string {
  if (t.pr) return `PR ${t.pr.url}, ${t.pr.state === "merged" ? "merged" : t.pr.state === "closed" ? "closed" : "not merged"}`;
  const { check, report } = t.finished ?? {};
  return check?.branch ? `branch ${check.branch}, no PR yet` : report ? `report ${report}` : "";
}
const AT: Record<PlannerStage, string> = { backlog: "in the backlog", planning: "in planning", progress: "in progress", done: "done", dropped: "dropped" };
const prLine = (t: PlannerTask) => t.pr && `PR ${t.pr.url}`;

/** What a session hears about a card that is related to its own: whatever of these exists. */
export function relatedLine(t: PlannerTask): string {
  // Another session reads it, from another folder.
  const file = (p: string) => resolve(t.holder?.cwd ?? "/", p);
  const at = t.finished && (t.stage === "planning" || t.stage === "progress") ? "reported finished" : AT[t.stage];
  const has = [at, t.pr && `${prLine(t)} (${t.pr.state})`, t.plan?.path && `plan ${file(t.plan.path)}`, t.plan?.proto && `prototype ${file(t.plan.proto)}`];
  return `Related card ${t.id} "${t.title}": ${has.filter(Boolean).join(", ")}`;
}
export const relatedDone = (t: PlannerTask): string => `Related card ${t.id} "${t.title}" is done${t.pr ? ` (${prLine(t)}, ${t.pr.state === "merged" ? "merged" : t.pr.state === "closed" ? "closed" : "not merged"})` : ""}.`;

/** #1342: the phase of this card and what the phase before it left. Not part of `toldFacts`: it moves on its own. */
export function phaseSays(task: PlannerTask, goal: PlannerGoalView, tasks: PlannerTask[]): string | undefined {
  const phases = goal.phases ?? [];
  const i = phases.findIndex((p) => p.cards.some((c) => c.project === task.project && c.id === task.id));
  if (i < 0) return undefined;
  const before = (phases[i - 1]?.cards ?? []).map((c) => {
    const what = c.through ? left(tasks.find((t) => t.project === c.project && t.id === c.id)!) : "not finished yet";
    return `${c.project === task.project ? "" : `${c.project} `}${c.id} "${c.title}"${what ? ` (${what})` : ""}`;
  });
  return `This task is in phase ${phases[i].n} of ${phases.at(-1)!.n} of the goal's plan.${before.length ? ` Phase ${phases[i - 1].n} left: ${before.join(", ")}.` : ""}`;
}

/** Undefined without an open or a reached goal: such a task gets no line. */
export function toldLine(task: PlannerTask, goal: PlannerGoal | undefined, linked: { total: number; done: number }, today: Day, phase?: string): string | undefined {
  if (!goal || (goal.state !== "open" && goal.state !== "reached")) return undefined;
  const due = task.due ? ` This task is due ${sayDay(task.due, today)}.` : "";
  if (goal.state === "reached") return `Goal: "${goal.text}" ${CLOSED.reached}.${due} Go on with this task ${ANYWAY}`;
  return `Goal: "${goal.text}" (${PERIOD[goal.horizon]}, by ${sayDay(goal.deadline, today)}, ${sayDaysLeft(daysBetween(today, goal.deadline))}; ${linked.done} of ${linked.total} linked tasks done).${due}${phase ? ` ${phase}` : ""} Fit the scope to the time, and ask before adding what the goal does not need.`;
}

/** The facts whose change is worth a message. Counts and days left move on their own and are not. */
export function toldFacts(task: PlannerTask, goal: PlannerGoal | undefined): string | undefined {
  if (!goal) return undefined;
  return JSON.stringify(goal.state === "open" ? [goal.text, goal.horizon, goal.deadline, task.due ?? null] : [goal.state, goal.id]);
}

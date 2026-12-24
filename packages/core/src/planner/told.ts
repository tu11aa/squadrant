// #1298: the one line a task's session is told about its goal. Rebuilt from the records every time.
import type { Day, PlannerGoal, PlannerTask } from "@squadrant/shared";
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

/** Undefined without an open or a reached goal: such a task gets no line. */
export function toldLine(task: PlannerTask, goal: PlannerGoal | undefined, linked: { total: number; done: number }, today: Day): string | undefined {
  if (!goal || (goal.state !== "open" && goal.state !== "reached")) return undefined;
  const due = task.due ? ` This task is due ${sayDay(task.due, today)}.` : "";
  if (goal.state === "reached") return `Goal: "${goal.text}" ${CLOSED.reached}.${due} Go on with this task ${ANYWAY}`;
  return `Goal: "${goal.text}" (${PERIOD[goal.horizon]}, by ${sayDay(goal.deadline, today)}, ${sayDaysLeft(daysBetween(today, goal.deadline))}; ${linked.done} of ${linked.total} linked tasks done).${due} Fit the scope to the time, and ask before adding what the goal does not need.`;
}

/** The facts whose change is worth a message. Counts and days left move on their own and are not. */
export function toldFacts(task: PlannerTask, goal: PlannerGoal | undefined): string | undefined {
  if (!goal) return undefined;
  return JSON.stringify(goal.state === "open" ? [goal.text, goal.horizon, goal.deadline, task.due ?? null] : [goal.state, goal.id]);
}

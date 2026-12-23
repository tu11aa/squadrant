// #1298: the one line a task's session is told about its goal. Rebuilt from the records every time.
import type { Day, PlannerGoal, PlannerTask } from "@squadrant/shared";
import { daysBetween, sayDay, sayDaysLeft } from "./days.js";

const PERIOD = { day: "today", week: "this week", month: "this month" } as const;

/** Undefined without an open goal: such a task gets no line. */
export function toldLine(task: PlannerTask, goal: PlannerGoal | undefined, linked: { total: number; done: number }, today: Day): string | undefined {
  if (!goal || goal.state !== "open") return undefined;
  const due = task.due ? ` This task is due ${sayDay(task.due, today)}.` : "";
  return `Goal: "${goal.text}" (${PERIOD[goal.horizon]}, by ${sayDay(goal.deadline, today)}, ${sayDaysLeft(daysBetween(today, goal.deadline))}; ${linked.done} of ${linked.total} linked tasks done).${due} Fit the scope to the time, and ask before adding what the goal does not need.`;
}

/** The facts whose change is worth a message. Counts and days left move on their own and are not. */
export function toldFacts(task: PlannerTask, goal: PlannerGoal | undefined): string | undefined {
  return goal?.state === "open" ? JSON.stringify([goal.id, goal.text, goal.horizon, goal.deadline, task.due ?? null]) : undefined;
}

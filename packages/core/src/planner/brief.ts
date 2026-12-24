// #1298: what a new session is told about its task. How to report is in its role file; this is only the task.
import type { PlannerTask } from "@squadrant/shared";

export function taskBrief(t: PlannerTask, o: { tells?: string; parent?: PlannerTask } = {}): string {
  return [
    `Task ${t.id}: ${t.title}`,
    ...(o.parent ? [`${t.step ? `Step ${t.step} of` : "Part of"} ${o.parent.id}: ${o.parent.title}`] : []),
    ...(o.tells ? [o.tells] : []),
    ...(t.text.trim() !== t.title ? ["", t.text.trim()] : []),
    "", `Made something for this task (a ticket, a pull request, a page)? Put it on its card: squadrant task attach ${t.id} <url>`,
    ...(t.plan?.acceptedAt && t.plan.note ? ["", `Accepted plan: ${t.plan.note}${t.plan.path ? ` (${t.plan.path})` : ""}`] : []),
  ].join("\n");
}

// #1298: what a new session is told about its task. How to report is in its role file; this is only the task.
import type { PlannerTask } from "@squadrant/shared";

export function taskBrief(t: PlannerTask, o: { tells?: string; parent?: PlannerTask; related?: string[] } = {}): string {
  return [
    `Task ${t.id}: ${t.title}`,
    ...(o.parent ? [`${t.step ? `Step ${t.step} of` : "Part of"} ${o.parent.id}: ${o.parent.title}`] : []),
    ...(o.tells ? [o.tells] : []),
    ...(o.related ?? []),
    ...(t.text.trim() !== t.title ? ["", t.text.trim()] : []),
    "", `Made something for this task (a ticket, a pull request, a page)? Put it on its card: squadrant task attach ${t.id} <url, card or path>`,
    ...(planLines(t).length ? ["", ...planLines(t)] : []),
  ].join("\n");
}

/** The accepted plan and what its captain handed over with it (#1320). */
export function planLines(t: PlannerTask): string[] {
  const p = t.plan;
  return [
    ...(p?.acceptedAt && p.note ? [`Accepted plan: ${p.note}${p.path ? ` (${p.path})` : ""}${p.proto ? `, prototype ${p.proto}` : ""}`] : []),
    ...(p?.handoff ? [`Handoff from planning: ${p.handoff}`] : []),
  ];
}

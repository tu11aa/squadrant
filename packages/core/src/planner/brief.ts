// #1298: what a new session is told about its task. How to report is in its role file; this is only the task.
import type { PlannerTask, PlannerUnsure } from "@squadrant/shared";
import { ticketsIn, ticketsOf } from "./tickets.js";

/** t35: `local`: automatic mode builds it on a reading, so the work must not leave the machine. */
export const unsureSays = (u: PlannerUnsure, local = false): string =>
  `The planner was not sure what is wanted here: ${u.why.replace(/\.+$/, "")}. Build this reading of it, and say in your report that it is a reading and not the operator's words: ${u.reading}${local ? "\nKeep the work local: do not push and open no pull request. The operator looks at it first." : ""}`;

/** The tickets its text does not name already. */
const ticketLines = (t: PlannerTask): string[] => ticketsOf(t).slice(ticketsIn(`${t.title}\n${t.text}`).length).map((k) => `Ticket ${k.key}${k.title ? ` "${k.title}"` : ""}: ${k.url}`);

export function taskBrief(t: PlannerTask, o: { tells?: string; parent?: PlannerTask; related?: string[]; local?: boolean } = {}): string {
  return [
    `Task ${t.id}: ${t.title}`,
    ...(o.parent ? [`${t.step ? `Step ${t.step} of` : "Part of"} ${o.parent.id}: ${o.parent.title}`] : []),
    ...(o.tells ? [o.tells] : []),
    ...(o.related ?? []),
    ...ticketLines(t),
    ...(t.text.trim() !== t.title ? ["", t.text.trim()] : []),
    ...(t.doneWhen ? ["", `Done when: ${t.doneWhen}`] : []),
    ...(t.unsure ? ["", unsureSays(t.unsure, o.local)] : []),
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

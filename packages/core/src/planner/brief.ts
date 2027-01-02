// #1298: what a new session is told about its task. How to report is in its role file; this is only the task.
import type { PlannerTask, PlannerUnsure } from "@squadrant/shared";
import { ticketsIn, ticketsOf } from "./tickets.js";

/** t35: `local`: automatic mode builds it on a reading, so the work must not leave the machine. */
export const unsureSays = (u: PlannerUnsure, local = false): string =>
  `The planner was not sure what is wanted here: ${u.why.replace(/\.+$/, "")}. Build this reading of it, and say in your report that it is a reading and not the operator's words: ${u.reading}${local ? "\nKeep the work local: do not push and open no pull request. The operator looks at it first." : ""}`;

/** The tickets its text does not name already. */
const ticketLines = (t: PlannerTask): string[] => ticketsOf(t).slice(ticketsIn(`${t.title}\n${t.text}`).length).map((k) => `Ticket ${k.key}${k.title ? ` "${k.title}"` : ""}: ${k.url}`);

/** #1405: what the gate (`finish-check.ts`) wants of a crew without a captain. The call in its first message does not name it. */
const signalLine = (prText: boolean, checksGoal?: boolean): string =>
  `This card has no captain: your done signal goes to the operator. Pass with the first one, or it is refused: \`live_check\` (the folder of the live check${checksGoal ? ", with `live_result`: holds, partly or does not hold" : ""}) or \`no_live_check\` (why there was none)${prText ? ", and `pr_text` (a file outside the worktree, the pull request's title in the first line, its body below) when there is no pull request yet" : ""}.`;

/** `alone`: a crew without a captain opens it; `prText`: its project's steps need the text of a pull request. */
export function taskBrief(t: PlannerTask, o: { tells?: string; parent?: PlannerTask; /** t94: the branch it starts from, when that is not the base. */ stack?: string[]; related?: string[]; local?: boolean; alone?: { prText: boolean } } = {}): string {
  return [
    `Task ${t.id}: ${t.title}`,
    ...(o.parent ? [`${t.step ? `Step ${t.step} of` : "Part of"} ${o.parent.id}: ${o.parent.title}`] : []),
    ...(o.tells ? [o.tells] : []),
    ...(o.stack ?? []),
    ...(o.related ?? []),
    ...ticketLines(t),
    ...(t.text.trim() !== t.title ? ["", t.text.trim()] : []),
    ...(t.doneWhen ? ["", `Done when: ${t.doneWhen}`] : []),
    ...(t.unsure ? ["", unsureSays(t.unsure, o.local)] : []),
    ...(o.alone ? ["", signalLine(o.alone.prText, t.checksGoal)] : []),
    "", `Made something for this task (a ticket, a pull request, a page)? Put it on its card: squadrant task attach ${t.id} <url, card or path>`,
    ...(planLines(t).length ? ["", ...planLines(t)] : []),
  ].join("\n");
}

/** The accepted plan and what its captain handed over with it (#1320). */
export function planLines(t: PlannerTask): string[] {
  const p = t.plan;
  return [
    ...(p?.acceptedAt && p.note ? [`Accepted plan: ${p.note}${p.path ? ` (${p.path})` : ""}${p.proto ? `, prototype ${p.proto}` : ""}`] : []),
    ...(p?.skipped ? [`You build it without a plan, as you reported: ${p.skipped}`] : []),
    ...(p?.handoff ? [`Handoff from planning: ${p.handoff}`] : []),
  ];
}

// t87: what the work of a goal left open: a bug that a review could not get fixed, or a defect that the live check of
// the whole goal filed. It is computed from the card it came from, never kept as a list, and holds nothing up: only the
// operator leaves it, moves it into the goal or drops it.
import { hasEnded, type PlannerFollowUp, type PlannerGoal, type PlannerRounds, type PlannerTask } from "@squadrant/shared";

const find = (tasks: PlannerTask[], t: PlannerTask, id: string | undefined) => (id ? tasks.find((x) => x.project === t.project && x.id === id) : undefined);

/** The card it came from, and the goal that card belongs to; undefined for any other card. `tasks`: at least its project's. */
export function followUpOf(t: PlannerTask, tasks: PlannerTask[]): { of: string; goal?: string; live?: true } | undefined {
  if (t.parent) return undefined;
  const by = t.followUp?.of ?? t.createdBy.task;
  if (!by) return undefined;
  const from = find(tasks, t, by), top = find(tasks, t, from?.parent) ?? from;
  if (!t.followUp && !top?.checksGoal) return undefined;
  return { of: by, ...(top?.goal ? { goal: top.goal } : {}), ...(top?.checksGoal ? { live: true as const } : {}) };
}

/** The follow-ups of a goal that the operator has not decided about: neither ended nor in a goal. */
export function openFollowUps(g: PlannerGoal, tasks: PlannerTask[]): PlannerFollowUp[] {
  return tasks.flatMap((t) => {
    if (hasEnded(t) || t.goal) return [];
    const f = followUpOf(t, tasks);
    return f?.goal === g.id ? [{ project: t.project, id: t.id, title: t.title, says: f.live ? `found by the live check ${f.of}` : `left open by the review of ${f.of}` }] : [];
  }).sort((a, b) => a.project.localeCompare(b.project) || a.id.localeCompare(b.id, "en", { numeric: true }));
}

const count = (n: number) => `${n} follow-up${n === 1 ? "" : "s"}`;
export const followUpRef = (f: Pick<PlannerFollowUp, "project" | "id" | "title">, project: string) => `${f.project === project ? "" : `${f.project}/`}${f.id} "${f.title}"`;
/** `1 follow-up stays open: t3 "The list jumps"`; empty when there is none. */
export const staysOpen = (list: PlannerFollowUp[] | undefined, project: string): string => (list?.length ? `${count(list.length)} ${list.length === 1 ? "stays" : "stay"} open: ${list.map((f) => followUpRef(f, project)).join(", ")}` : "");
export const countOpen = (list: PlannerFollowUp[] | undefined): string => (list?.length ? `${count(list.length)} open` : "");
export const listed = (list: PlannerFollowUp[], project: string): string => `${count(list.length)}: ${list.map((f) => followUpRef(f, project)).join(", ")}`;

/** For the text of a pull request, which strangers read: place and words of what its reviews left, no card and no home folder. */
export function knownOpen(r: PlannerRounds | undefined): string {
  const left = (r?.findings ?? []).filter((f) => f.state === "follow-up");
  const plain = (s: string) => s.replace(/\/(?:Users|home)\/[^/\s]+/g, "~").replace(/\s+/g, " ").trim();
  return left.length ? ["## Known and left open", "", "The review found these, and they are not fixed here:", "", ...left.map((f) => `- ${f.where ? `${plain(f.where)}: ` : ""}${plain(f.what)}`)].join("\n") : "";
}

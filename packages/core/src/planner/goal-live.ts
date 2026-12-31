// t67: what the live check of a whole goal found, as its session said it. Older reports have no such word: then nothing
// is guessed from their text.
import { hasEnded, type PlannerGoal, type PlannerGoalView, type PlannerLiveFound, type PlannerLiveResult, type PlannerTask } from "@squadrant/shared";

export const LIVE_RESULTS: Record<PlannerLiveResult, string> = {
  holds: "every line holds",
  partly: "some lines do not hold, or could not be tried",
  "does not hold": "none of them does, or what the goal is for does not work",
};
export const isLiveResult = (s: string | undefined): s is PlannerLiveResult => s !== undefined && Object.hasOwn(LIVE_RESULTS, s);

/** The work of a goal; the card that checks it live as a whole is not part of it. */
export const workOf = (g: PlannerGoal, tasks: PlannerTask[]) => tasks.filter((t) => t.goal === g.id && !t.parent && t.stage !== "dropped" && !t.checksGoal);

/** Nothing while it did not report, and for a report from before there was a result. */
export const foundBy = (t: PlannerTask): PlannerLiveFound | undefined => (t.finished?.check?.noLiveCheck ? "not made" : t.finished?.check?.liveResult);

/** The newest live check of the goal, once it reported. */
export function goalLive(g: PlannerGoal, tasks: PlannerTask[]): PlannerGoalView["live"] {
  const t = tasks.filter((x) => x.goal === g.id && x.checksGoal && x.stage !== "dropped").sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!t?.finished) return undefined;
  const result = foundBy(t), old = workOf(g, tasks).some((w) => !hasEnded(w) || (w.endedAt ?? 0) > t.createdAt);
  return { project: t.project, id: t.id, ...(result ? { result } : {}), ...(old ? { old } : {}) };
}

/** `partly`, `holds, made before its last cards` */
export const saysLive = (l: NonNullable<PlannerGoalView["live"]>): string => `${l.result ?? "no result given"}${l.old ? ", made before its last cards" : ""}`;

// t94: what a card of a goal builds on while the pull requests of the cards before it wait for a merge. Only in a project
// whose done.yaml has the step marked `stack: true`. Rules on records, without a side effect: a stack is one line.
import { hasEnded, type PlannerTask } from "@squadrant/shared";

/** The phase of a goal's own card: the first number of its step. */
export const phaseOf = (t: PlannerTask): number | undefined => (t.goal && !t.parent && parseInt(t.step ?? "", 10)) || undefined;
/** Finished is enough: the next phase builds on the work, not on the operator's "done". */
export const isThrough = (t: PlannerTask) => t.stage === "done" || (!!t.finished && t.finishing?.phase !== "pre" && !t.more);

/** Is its work in the branch it goes into? `landed`: without a pull request that says so. */
export const isMerged = (t: PlannerTask) => t.pr?.state === "merged" || !!t.finished?.check?.landed;
const named = (t: PlannerTask) => `${t.id} "${t.title}"`;
const list = (cards: PlannerTask[]) => (cards.length < 2 ? cards.map(named).join("") : `${cards.slice(0, -1).map(named).join(", ")} and ${named(cards.at(-1)!)}`);

/** `on`: the card whose branch it starts from; none: the base. `also`: only for the live check of a goal, which takes these in itself. `blocked`: why it cannot start now. */
export interface BuildsOn { on?: PlannerTask; also?: PlannerTask[]; blocked?: string }

/** What this card starts from now. `tasks`: at least those of its project. */
export function buildsOn(t: PlannerTask, tasks: PlannerTask[]): BuildsOn {
  const phase = phaseOf(t);
  if (!phase) return {};
  const others = tasks.filter((c) => c.project === t.project && c.goal === t.goal && c.id !== t.id && !c.parent && !c.checksGoal && c.stage !== "dropped" && !isMerged(c) && phaseOf(c));
  const code = (c: PlannerTask) => !!c.finished?.check?.code && !!c.finished.check.branch;
  // In the stack: built and not merged, or at work on top of one that is.
  const before = others.filter((c) => phaseOf(c)! < phase && isThrough(c) && code(c));
  const stacked = others.filter((c) => c.stack && (!isThrough(c) || code(c)));
  if (!before.length && !stacked.some((c) => phaseOf(c)! <= phase)) return {};
  const all = [...new Set([...before, ...stacked])];
  const tops = all.filter((c) => !all.some((x) => x.stack?.on === c.id));
  const closed = tops.find((c) => c.pr?.state === "closed");
  if (closed) return { blocked: `The pull request of ${named(closed)} was closed and not merged. Open it again, or take that card out of the plan` };
  const busy = tops.find((c) => !isThrough(c));
  if (busy) return { blocked: `${named(busy)} is at work on top of the same stack. This card builds on it when it is finished` };
  if (t.checksGoal) return { on: tops[0], ...(tops.length > 1 ? { also: tops.slice(1) } : {}) };
  if (tops.length > 1) return { blocked: `It needs ${list(tops)}, which are not merged and stand side by side. It can start when ${tops.length > 2 ? "all but one of them are" : "one of them is"} merged` };
  return { on: tops[0] };
}

/** Which of these can start when they are started in this order, and why the others cannot. */
export function startable(cards: PlannerTask[], tasks: PlannerTask[], stacks: (project: string) => boolean): { go: PlannerTask[]; blocked: Map<PlannerTask, string> } {
  const go: PlannerTask[] = [], blocked = new Map<PlannerTask, string>();
  let now = tasks;
  for (const t of cards) {
    const b = needsAnswer(t) && stacks(t.project) ? buildsOn(t, now) : {};
    if (b.blocked) { blocked.set(t, b.blocked); continue; }
    go.push(t);
    const { on } = b;
    if (on && !t.checksGoal) now = now.map((c) => (c === t ? { ...t, stage: "progress" as const, stack: { on: on.id, branch: "" } } : c));
  }
  return { go, blocked };
}
/** One that was started before goes on in its own branch. */
export const needsAnswer = (t: PlannerTask) => !t.holder;

/** The card below it while that is not merged; a crew stands where its captain does. */
export function below(t: PlannerTask, tasks: PlannerTask[]): { card: PlannerTask; branch: string } | undefined {
  const own = t.stack ? t : tasks.find((c) => c.project === t.project && c.id === t.parent);
  const card = own?.stack && tasks.find((c) => c.project === t.project && c.id === own.stack!.on);
  return card && !own.stack!.squash && !isMerged(card) ? { card, branch: card.finished?.check?.branch ?? own.stack!.branch } : undefined;
}
/** The cards that stand directly on it and are not merged. */
export const above = (t: PlannerTask, tasks: PlannerTask[]) => tasks.filter((c) => c.project === t.project && c.stack?.on === t.id && !c.stack.squash && c.stage !== "dropped" && !isMerged(c));
/** The lowest card of its line that is not merged: only that one takes the base in. */
export function bottomOf(t: PlannerTask, tasks: PlannerTask[]): PlannerTask {
  let c = t;
  for (let n = 0; n < tasks.length; n++) { const b = below(c, tasks); if (!b) break; c = b.card; }
  return c;
}

/** Said when a plan is written: cards that start side by side hold a later one until only one of them is not merged. */
export function sideBySide(plan: PlannerTask[][], stacks: (project: string) => boolean): string[] {
  return [...new Set(plan.flat().map((t) => t.project))].filter(stacks).flatMap((p) => {
    const mine = plan.map((cards, i) => ({ n: i + 1, cards: cards.filter((t) => t.project === p && !isMerged(t) && !t.stack && !(hasEnded(t) && !t.finished?.check?.code)) })).filter((x) => x.cards.length);
    // Those after the first ones run in a line by themselves.
    const [first, ...later] = mine;
    return first?.cards.length > 1 && later.length
      ? [`${list(first.cards)} stand side by side in phase ${first.n}, so ${later[0].cards.map(named).join(", ")} cannot start before ${first.cards.length > 2 ? "all but one of them are" : "one of them is"} merged. To let the goal go on without a merge, put them one after the other.`]
      : [];
  });
}

/** What the session of a stacked card, and the crews of a captain, are told about it. */
export function stackSays(t: PlannerTask, tasks: PlannerTask[]): string[] {
  const s = t.stack, b = below(t, tasks);
  if (!b) return s?.squash ? [takeInSquash(s.squash)] : [];
  const { card, branch } = b, pr = card.pr ? ` (${card.pr.url})` : "";
  const into = s?.into ?? card.finished?.check?.base ?? "the base branch";
  if (t.checksGoal) {
    const also = (s?.also ?? []).flatMap((id) => { const c = tasks.find((x) => x.project === t.project && x.id === id); return c && !isMerged(c) ? [`${named(c)}: branch ${c.finished?.check?.branch}`] : []; });
    return [`The work of this goal is not merged yet. Your worktree starts from ${branch}, the branch of ${named(card)}, with what that one builds on.${also.length ? ` Merge these in locally: ${also.join("; ")}. Push nothing.` : ""}`];
  }
  if (t.parent) return [`Your branch starts from ${branch}, the branch of ${named(card)}, which is not merged yet, and not from ${into}. Compare your work with that branch.`];
  return [`Your branch starts from ${branch}, the branch of ${named(card)}${pr}, which is not merged yet. Your pull request stands on that one, in one stack, and goes into ${into} after it. While that one is open, do not merge ${into} into your branch: it comes through ${branch}. Never rebase and never force a push. When ${card.id} changes, you are told to merge it in.`];
}

/** The way to take in a card below that was merged as another commit than the ones this branch has. No commit is written anew. */
export const takeInSquash = (commit: string): string => {
  const c = commit.slice(0, 12);
  return `The card below was merged as a new commit (${c}: a squash or a rebase), and your branch has its commits as they were. Take it in with two merges, then your pull request shows only your own changes again:\ngit fetch origin\ngit merge ${c}^        # the base just before it; solve conflicts here\ngit merge -s ours ${c}  # its content is in your branch already`;
};


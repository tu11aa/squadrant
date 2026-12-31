// #1298: the one read. Everything here is computed from records, crew states and session activity; nothing is stored.
import {
  captainTabTitle,
  type Day, type PlannerBoard, type PlannerCard, type PlannerFact, type PlannerGoal, type PlannerGoalView, type PlannerLooseSession,
  type PlannerColumn, type PlannerHolder, type PlannerMessage, type PlannerModeView, type PlannerPhase, type PlannerTask, type PlannerWaiting, type SessionLight, type TaskRecord,
  PLANNER_STAYS, hasEnded, inSetup, sessionStep,
} from "@squadrant/shared";
export { hasEnded, inSetup, phaseOf, sessionStep };
import { titleFor } from "../crew-protocol.js";
import { sideTitleFor } from "../side-session.js";
import type { SessionActivity } from "../session-activity.js";
import { dayOf, daysBetween } from "./days.js";
import { whyNotAccept, whyNotDone } from "./fault-card.js";
import { followUpOf, openFollowUps } from "./follow-ups.js";
import { goalLive } from "./goal-live.js";
import { planInReview } from "./plan-review.js";
import { isThrough, phaseOf, startable } from "./stack.js";
import { ticketsOf } from "./tickets.js";
import { phaseSays, toldLine } from "./told.js";

export interface SessionFacts { crew?: TaskRecord; activity?: SessionActivity }

function activityLight(a: SessionActivity | undefined): SessionLight {
  switch (a?.activity) {
    case "starting": return "starting";
    case "busy": return "working";
    case "waiting": return "needs";
    // `unknown` lasts seconds after a daemon restart, until the session file or the pid floor speaks.
    case "idle": case "unknown": return "idle";
    default: return "closed";
  }
}

/** The one light of a task, from the two status sets that exist (crew states, session activity). */
export function lightOf(t: PlannerTask, f: SessionFacts): SessionLight {
  const step = t.setup?.steps.find((s) => s.state === "running" || s.state === "failed");
  if (step?.state === "failed") return "failed";
  if (step && step.key !== "judge") return "starting";
  if (!t.holder) return "none";
  if (!t.holder.crewTaskId) return activityLight(f.activity);
  const c = f.crew;
  if (!c) return "closed";
  // #1306: its agent has exited, whatever the record still says.
  const a = f.activity?.activity;
  if ((a === "ended" || a === "gone") && c.state !== "submitted" && c.state !== "failed") return "closed";
  switch (c.state) {
    case "submitted": return "starting";
    case "failed": return "failed";
    case "stalled": return "stalled";
    // An answered question leaves the record blocked until the crew's next turn; only a dialog still needs someone.
    case "blocked": return t.question || c.blockedOnPermission || f.activity?.activity === "waiting" ? "needs" : "idle";
    case "cancelled": return "closed";
    // Finished on paper; its tab may still be open.
    case "done": return activityLight(f.activity) === "closed" ? "closed" : "idle";
    case "review": case "awaiting-input": return f.activity?.activity === "waiting" ? "needs" : "idle";
    // The crew's record can lag behind its session.
    case "working": return f.activity?.activity === "waiting" ? "needs" : f.activity?.activity === "idle" ? "idle" : "working";
  }
}

export function tabOf(t: PlannerTask): string | undefined {
  if (!t.holder) return undefined;
  return t.holder.role === "captain" ? captainTabTitle(t.project, t.holder.name)
    // A session that took a task itself runs in a side tab, not in a crew tab.
    : t.holder.role === "crew" ? (t.holder.side ? sideTitleFor : titleFor)(t.project, t.holder.name) : t.holder.name;
}

/**
 * Is it squadrant's to close? A crew, or a side session: also one the operator opened that took a task and was
 * restarted into its role, in the same tab (t70). A session that only holds a card stays the operator's own.
 */
export const isOurs = (h: PlannerHolder): boolean => !!h.crewTaskId || !!h.side;
/** How long a session may take to end its turn after its task ended before the card says that it is still open. */
const CLOSING_MS = 60_000;

/** A step of a Done that is not carried out any more: nobody may get it now. */
export const oldStep = (t: PlannerTask, m: PlannerMessage): boolean => m.kind === "step" && m.at < (sessionStep(t)?.at ?? Infinity);

/** A step that failed goes back to the task's session; after this many failures in a row the operator decides (t65). */
export const FIX_TRIES = 3;
const nth = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
/** The step that stopped because its session has had its tries, or a review that a blocker stopped: why, and what the operator can say. */
export function overLimit(t: Pick<PlannerTask, "finishing" | "fixing">): { failure: string; choices: string } | undefined {
  const s = t.finishing?.steps.find((x) => x.state === "failed");
  if (s?.blockers) return { failure: `${s.blockers.join(", ")} ${s.blockers.length > 1 ? "are blockers" : "is a blocker"} that the work must not be merged with`, choices: `fix it, let ${s.blockers.length > 1 ? "these findings" : "this finding"} pass, or stop` };
  if (!s || !t.fixing || t.fixing.n <= FIX_TRIES) return undefined;
  return { failure: `${nth(t.fixing.n)} failure in a row`, choices: `fix it, ${s.review ? "let this finding pass" : "try the step again"}, or stop` };
}

/** Does it wait for the operator with a finished report, a plan, or steps that stopped or run before review? */
const waitsWith = (t: PlannerTask): boolean => !!t.finished || !!t.finishing || (t.stage === "planning" && !!t.plan && !t.plan.acceptedAt);
/** #1318: the operator gave its session more meanwhile: the card is at work, and what it waited with is kept until that turn is over. */
export const moreWork = (t: PlannerTask): boolean => !!t.more && waitsWith(t);

/** On a card of Patrol's own: why it waits for the operator and does not go on by itself. */
const patrolSays = (t: PlannerTask, note: string, why: string | undefined): string => (t.fault && !t.fault.yours && why ? `${note.replace(/[.\s]+$/, "")}. Waits for you: ${why}` : note);

/** Why the operator must act, or undefined. The operator never puts a task here; reports and facts do. */
export function waitingOf(t: PlannerTask, light: SessionLight, f: SessionFacts, itsParent?: PlannerTask): PlannerWaiting | undefined {
  if (t.stage !== "planning" && t.stage !== "progress") return undefined;
  // A parent that is over has no captain any more.
  const parent = itsParent && !hasEnded(itsParent) ? itsParent : undefined;
  const where = tabOf(t);
  const at = (kind: PlannerWaiting["kind"], text: string, since: number): PlannerWaiting => ({ kind, text, since, ...(where ? { where } : {}) });
  if (t.question?.for === "operator") {
    const w = at("question", t.question.text, t.question.passedUpAt ?? t.question.askedAt);
    const captain = parent && tabOf(parent);
    return captain ? { ...w, where: `${captain} or ${where}` } : w;
  }
  if (t.gaveUp?.for === "operator") return at("gave-up", t.gaveUp.reason, t.gaveUp.at);
  const more = moreWork(t);
  const stuck = t.finishing?.steps.find((s) => s.state === "failed");
  if (stuck && !more) return at("workflow", `${stuck.name}: ${stuck.reason ?? "failed"}`, stuck.at ?? t.updatedAt);
  // While Done is being carried out only a step that was given to the session can need its session, or the operator.
  if (t.finishing && !sessionStep(t) && !more) return undefined;
  if (t.finished?.for === "operator" && !t.finishing && !more) return at("finished", t.unsure ? `${t.finished.note.replace(/\.+$/, "")}. Built on a reading${t.preLeft ? ", local only" : ""}. Unclear: ${t.unsure.why}. Reading: ${t.unsure.reading}` : patrolSays(t, t.finished.note, whyNotDone(t)), t.finished.at);
  if (t.plan && !t.plan.acceptedAt && t.stage === "planning" && !more) return planInReview(t) ? undefined : at("plan", patrolSays(t, t.plan.note, whyNotAccept(t)), t.plan.at);
  if (t.parked) return at("parked", t.parked.reason, t.parked.at);
  // A dialog in the tab. A question a crew asked its captain is not one.
  // The crew's record has the words of the dialog; the session's own status only says that there is one.
  if (light === "needs" && !t.question) return at("dialog", (f.crew?.state === "blocked" && f.crew.question) || f.activity?.waitingFor || "an open dialog", f.activity?.at ?? f.crew?.lastHeartbeat ?? t.updatedAt);
  // A crew that stays silent is its captain's business, who was told.
  if (t.nudge?.silentAt && light === "idle" && !parent && !t.question && !t.finished && !t.gaveUp) return at("silent", t.nudge.cut ? `its turn was cut off and nothing was said since${t.nudge.asks ? `; its crew on ${t.nudge.asks} waits for an answer` : ""}` : "ended its turn without a report", t.nudge.silentAt);
  // squadrant is reopening it for a step, or to solve one that failed.
  if ((t.finishing || t.fixing) && t.op?.what === "reopen" && !t.op.failed) return undefined;
  // A child's lost session is its captain's business.
  if (!parent && t.holder && !t.stopping && (light === "closed" || light === "failed") && !t.setup) {
    return at("lost", light === "closed" ? "its session is closed and can be resumed" : (f.crew?.error ?? "its session failed"), f.activity?.at ?? f.crew?.lastHeartbeat ?? t.updatedAt);
  }
  return undefined;
}

/** Where the card stands. The one rule; the board applies the same table to a parent that stands for its children. */
export function columnOf(t: PlannerTask, waiting: PlannerWaiting | undefined): PlannerColumn {
  const more = moreWork(t);
  // Finished work that goes on is work, also when it was reported before its plan was accepted.
  const stage = more && t.finished ? "progress" : t.stage;
  if (waiting && (t.parked || !PLANNER_STAYS[stage]?.includes(waiting.kind))) return "waiting";
  // A card that is moving stands in the column it moves to: before review that is "Waiting for you", though it does not wait yet.
  return t.finishing && !more ? (t.finishing.phase === "pre" ? "waiting" : "done") : stage;
}

export interface BoardInput {
  now: number;
  projects: { name: string; scope: string; commander?: SessionActivity; workflow?: string[]; pre?: string[]; workflowError?: string; mode?: PlannerModeView }[];
  tasks: PlannerTask[];
  goals: PlannerGoal[];
  factsOf(t: PlannerTask): SessionFacts;
  loose: PlannerLooseSession[];
  isWorktree(dir: string): boolean;
  /** t94: does this project stack the pull requests of a goal? */
  stacks?(project: string): boolean;
}

const linkedTo = (g: PlannerGoal, tasks: PlannerTask[]) => tasks.filter((t) => t.goal === g.id && !t.parent && t.stage !== "dropped");

/** The work of a goal that has not ended: its tasks, and their children. */
export function openWork(g: PlannerGoal, tasks: PlannerTask[]): PlannerTask[] {
  const linked = linkedTo(g, tasks);
  return tasks.filter((t) => !hasEnded(t) && linked.some((l) => l.project === t.project && (l.id === t.id || l.id === t.parent)));
}

/** #1342: the plan of a goal, from the steps of its own cards. `stacks` (t94): does this project start a phase before the merge of the one before it? */
export function phasesOf(g: PlannerGoal, tasks: PlannerTask[], stacks: (project: string) => boolean = () => false): PlannerPhase[] {
  const by = new Map<number, PlannerTask[]>();
  for (const t of linkedTo(g, tasks)) { const n = phaseOf(t); if (n) by.set(n, [...(by.get(n) ?? []), t]); }
  let open = false; // a phase before this one is not through
  return [...by].sort(([a], [b]) => a - b).map(([n, list]) => {
    const idle = list.filter((t) => t.stage === "backlog" && !inSetup(t));
    // Of a phase whose turn has not come nothing is said yet.
    const { blocked } = open ? { blocked: new Map<PlannerTask, string>() } : startable(idle, tasks, stacks);
    const cards = list.map((t) => ({ project: t.project, id: t.id, title: t.title, through: isThrough(t), startable: idle.includes(t) && !blocked.has(t) }));
    const state = cards.every((c) => c.through) ? "through" : open ? "waits" : cards.some((c) => c.startable) ? "ready" : list.some((t) => !isThrough(t) && !idle.includes(t)) ? "running" : "waits";
    open ||= state !== "through";
    const [held] = blocked;
    return { n, state, cards, ...(held ? { held: `${held[0].id}: ${held[1]}.` } : {}) };
  });
}

export function goalView(g: PlannerGoal, tasks: PlannerTask[], today: Day, stacks?: (project: string) => boolean): PlannerGoalView {
  const linked = linkedTo(g, tasks);
  const daysLeft = daysBetween(today, g.deadline);
  const phases = phasesOf(g, tasks, stacks), followUps = openFollowUps(g, tasks), live = goalLive(g, tasks);
  return { ...g, allDone: linked.length > 0 && !openWork(g, tasks).length, linked: linked.length, done: linked.filter((t) => t.stage === "done").length, daysLeft, leftOver: g.state === "open" && daysLeft < 0, ...(phases.length ? { phases } : {}), ...(followUps.length ? { followUps } : {}), ...(live ? { live } : {}) };
}

export function buildBoard(i: BoardInput): PlannerBoard {
  const today = dayOf(i.now);
  const scopeOf = new Map(i.projects.map((p) => [p.name, p.scope]));
  const byKey = new Map(i.tasks.map((t) => [`${t.project}/${t.id}`, t]));
  const inScope = (scope: string | undefined) => i.tasks.filter((t) => scopeOf.get(t.project) === scope);
  const goals = i.goals.map((g) => goalView(g, inScope(g.scope), today, i.stacks));
  const cards = i.tasks.map((t): PlannerCard => {
    const parent = t.parent ? byKey.get(`${t.project}/${t.parent}`) : undefined;
    const f = i.factsOf(t);
    const light = lightOf(t, f);
    const waiting = waitingOf(t, light, f, parent);
    const open = t.stage === "planning" || t.stage === "progress";
    const goalId = (parent ?? t).goal;
    const goal = goals.find((g) => g.id === goalId && g.scope === scopeOf.get(t.project));
    const tells = open ? toldLine(t, goal, { total: goal?.linked ?? 0, done: goal?.done ?? 0 }, today, goal && phaseSays(t, goal, inScope(goal.scope))) : undefined;
    const cwd = t.holder?.cwd;
    const worktree = !t.pr && cwd && i.isWorktree(cwd) ? cwd : undefined;
    const tickets = ticketsOf(t);
    const facts: PlannerFact[] = [];
    if (t.setup?.steps.some((s) => s.state === "failed")) facts.push("setup-failed");
    else if (open && light === "stalled") facts.push("stalled");
    else if (open && light === "failed") facts.push("failed");
    else if (open && light === "closed") facts.push("session-closed");
    if (open && t.pr?.state === "merged" && !t.finished) facts.push("pr-merged-unreported");
    if (t.due && t.due < today && t.stage !== "done" && t.stage !== "dropped") facts.push("overdue");
    // A lost message already has its own fact.
    if (t.op?.failed && t.op.what !== "message") facts.push("action-failed");
    if (t.stopping) facts.push("stopping");
    if (!hasEnded(t) && t.messages.filter((m) => !m.takenBack).at(-1)?.state === "not-delivered") facts.push("not-delivered");
    const due = t.sessionKept || (t.closing && (t.closing.failed || i.now - t.closing.at > CLOSING_MS));
    if (hasEnded(t) && due && !["none", "closed", "failed"].includes(light)) facts.push("session-open");
    const kids = i.tasks.filter((k) => k.project === t.project && k.parent === t.id && k.stage !== "dropped");
    const left = followUpOf(t, i.tasks);
    const last = Math.max(f.activity?.at ?? 0, f.crew?.lastHeartbeat ?? 0);
    return {
      ...t, column: columnOf(t, waiting), light, facts,
      ...(waiting ? { waiting } : {}), ...(goalId ? { goalId } : {}), ...(left ? { followUp: { of: left.of, ...(left.goal ? { goal: left.goal } : {}) } } : {}), ...(tells ? { tells } : {}),
      ...(kids.length ? { children: {
        total: kids.length, done: kids.filter((k) => k.stage === "done").length,
        finished: kids.filter((k) => k.stage !== "done" && k.finished).length, blocked: kids.filter((k) => k.question).length,
      } } : {}),
      ...(last ? { lastActivityAt: last } : {}), ...(worktree ? { worktree } : {}), ...(tickets.length ? { tickets } : {}),
    };
  });
  // What a card shows of a related one is known only when every card is.
  const made = new Map(cards.map((c) => [`${c.project}/${c.id}`, c]));
  for (const c of cards) {
    const related = (c.related ?? []).flatMap((id) => {
      const o = made.get(`${c.project}/${id}`);
      if (!o || o.mergedInto) return [];
      const { title, stage, column, light, waiting, setup, finishing, op } = o;
      return [{ id, title, stage, column, light, ...(waiting ? { waiting } : {}), ...(setup ? { setup } : {}), ...(finishing ? { finishing } : {}), ...(op ? { op } : {}) }];
    });
    if (related.length) c.relatedCards = related;
  }
  return {
    at: i.now, today,
    projects: i.projects.map((p) => ({ name: p.name, scope: p.scope, commander: activityLight(p.commander), ...(p.workflow?.length ? { workflow: p.workflow } : {}), ...(p.pre?.length ? { pre: p.pre } : {}), ...(i.stacks?.(p.name) ? { stacks: true as const } : {}), ...(p.workflowError ? { workflowError: p.workflowError } : {}), ...(p.mode ? { mode: p.mode } : {}) })),
    tasks: cards, goals, loose: i.loose,
  };
}

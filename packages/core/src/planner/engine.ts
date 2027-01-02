// #1298: the one door. An action and who asked for it go in; saved records and events come out.
//
// Everything is saved and logged before any session is touched: this file never starts, stops or messages a
// session. It returns effects, and leaves messages `pending` on the task; the runtime (runtime.ts) does the rest.
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  captainTabTitle, PLANNER_MOVES,
  type Day, type PlannerAction, type PlannerActor, type PlannerColumn, type PlannerEventKind, type PlannerGoal, type PlannerGoalView, type PlannerHolder, type PlannerFinding, type PlannerFollowUp,
  type PlannerLooseSession, type PlannerMessage, type PlannerReply, type PlannerTask, type PlannerWaiting,
  type SessionLight, type SetupStepKey, type TaskRecord, type ControlEvent, type PlannerOp, type PlannerCheck, type PlannerPhase, type PlannerRun, type PlannerRunStep, type PlannerWorkflowStep, type PlannerMode, type PlannerSettings,
  PLANNER_MODES, type PlannerPatrolCause, type PlannerWhere, type FaultCause,
} from "@squadrant/shared";
import { declinesOnly } from "@squadrant/patrol";
import { addDays, dayOf, daysBetween, periodEnd, sayDay } from "./days.js";
import { titleFor } from "../crew-protocol.js";
import { planLines, unsureSays } from "./brief.js";
import { MAX_PLAN_REVIEWS, reviewOf, type PlanReviewResult } from "./plan-review.js";
import { whyNotAccept, whyNotDone } from "./fault-card.js";
import type { Happened } from "./refused.js";
import { followUpOf, listed, openFollowUps } from "./follow-ups.js";
import { againFrom, afterSays, FINDING_TRIES, filesOf, followUpText, followUpTitle, listSays, MAX_ROUNDS, openOf, openSays, playRound, rootOf, roundSays, roundsOf, roundText, type Round, type RoundSaid } from "./rounds.js";
import type { PlannerStore } from "./store.js";
import { above, below, buildsOn, needsAnswer, sideBySide, stackSays, takeInSquash } from "./stack.js";
import { ticketsIn, ticketsOf, whoHas } from "./tickets.js";
import { goalNews, phaseSays, relatedDone, relatedLine, standing, toldFacts, toldLine } from "./told.js";
import { FIX_TRIES, goalView, hasEnded, isOurs, inSetup, moreWork, oldStep, openWork, overLimit, phaseOf, phasesOf, sessionStep } from "./board.js";

export type PlannerEffect =
  | { kind: "judge" | "start" | "close" | "resume" | "bind" | "compact"; project: string; task: string }
  | { kind: "pick"; project: string; task: string; option: string; prompt?: string }
  | { kind: "into-role"; project: string; task: string }
  | { kind: "chat"; project: string; text: string }
  | { kind: "patrol"; project: string }
  /** t35: a notice for the operator; the report of the run is to be written again. */
  | { kind: "notice"; project: string; text: string }
  | { kind: "report"; project: string; goal: string };

/** `background`: its session is idle and something it started still runs. */
export interface TaskView { light: SessionLight; column: PlannerColumn; waiting?: PlannerWaiting; background?: boolean }

export interface EngineDeps {
  store: PlannerStore;
  now(): number;
  scopeOf(project: string): string;
  /** Projects that share a goal scope. */
  projectsOf(scope: string): string[];
  view(t: PlannerTask): TaskView;
  loose(project: string): PlannerLooseSession[];
  /** #1320: is the context of this task's captain large enough to be compacted before it builds? */
  rolls?(t: PlannerTask): boolean;
  /** What Done runs in this project; throws a sentence when the operator's file cannot be used. */
  /** The project's own steps: `pre` before the operator is asked, `steps` when they said done. Throws for a file that cannot be used. */
  workflow?(project: string): { pre?: PlannerWorkflowStep[]; steps: PlannerWorkflowStep[] } | undefined;
  /** Write the settings of the machine; throws for one that is out of range. */
  saveSettings?(patch: Partial<PlannerSettings>): void;
  /** Is Patrol switched on for this machine? Absent: on. */
  patrolOn?(): boolean;
  /** Check and write the project's done.yaml; `review`: it has a review step. */
  saveWorkflow?(project: string, text: string, was: string): { says: string; review: boolean };
  /** At most this many sessions at work before automatic mode starts another; its captains are told. */
  cap?(): number;
  /** t35: how long a proposed plan waits for the operator's go before the safer one runs. */
  waitMinutes?(): number;
  /** t35: put the standard review step into the project's done.yaml; says what it did. */
  addReview?(project: string): string;
  /** Keep the text for the pull request with the task; gives the path of the copy. */
  keepText?(t: PlannerTask, path: string): string;
  /** Keep the task's own copy of what concerns it. Best effort. */
  copy?(t: PlannerTask, what: "brief" | "result" | "message", entry?: { from: string; text: string }): void;
  /** t86: write a round of the review into a file of the card; gives its path. */
  keepRound?(t: PlannerTask, n: number, text: string): string | undefined;
  /** Something squadrant was doing failed and is on the record: tell whoever asked. Once per failure. */
  failed?(t: PlannerTask, what: string, reason: string, by?: PlannerActor): void;
}

export type PlannerApplied = PlannerReply & { effects: PlannerEffect[] };

const COLUMN_NAME: Record<PlannerColumn, string> = { backlog: "Backlog", planning: "Planning", progress: "In progress", waiting: "Waiting for you", done: "Done", dropped: "Dropped" };
const PERIOD_NAME = { day: "today", week: "this week", month: "this month" } as const;
/** Settled messages kept on a record; the task's message copy keeps all of them. */
const KEEP_MESSAGES = 30;
/** How much of what the operator typed is kept as their word. */
const MAX_WORD = 500;
/** How long an announced `crew answer` covers the dialog answer that follows it. */
const CARRIED_FOR_MS = 5 * 60_000;

/** The operator's decisions: a session never takes them, and the commander must quote the operator. */
const OPERATOR_WORD: ReadonlySet<PlannerAction["type"]> = new Set([
  "task.done", "task.redo", "task.drop", "task.undo-drop", "task.accept-plan", "task.revise-plan",
  "task.merge", "goal.carry", "goal.let-go", "goal.reach", "goal.delete", "goal.reopen", "goal.include", "goal.go", "settings.set", "workflow.save", "workflow.add-review",
]);

const MODE_NAME: Record<PlannerMode, string> = { manual: "Manual", automatic: "Automatic" };
const SETTING_NAME: Record<keyof PlannerSettings, string> = { sessions: "sessions at work at once", waitMinutes: "minutes to wait for a go", keepAwake: "keep the machine awake", patrolMinutes: "minutes between patrols" };
const isUp = (to: PlannerMode, from: PlannerMode) => PLANNER_MODES.indexOf(to) > PLANNER_MODES.indexOf(from);
/** What takes a parked card up again, done by the operator or the commander: it moves the work, where the others only change a field. */
const TAKES_UP: ReadonlySet<PlannerAction["type"]> = new Set([
  "task.start", "task.retry", "task.accept-plan", "task.revise-plan", "task.answer", "task.pick", "task.redo", "task.undo-drop", "task.resume", "task.move",
]);
/** On a card that Patrol made these are the operator's decisions about the fix: from then on it is theirs to end. */
const TAKES_OVER: ReadonlySet<PlannerAction["type"]> = new Set([
  "task.accept-plan", "task.revise-plan", "task.redo", "task.undo-drop", "task.reopen", "task.move", "task.edit", "task.merge", "task.tell",
]);
/** What Patrol may do to any card, and to the ones it made for a fault. */
const PATROL_ANY: ReadonlySet<PlannerAction["type"]> = new Set(["task.retry", "task.resume", "task.park"]);
const PATROL_OWN: ReadonlySet<PlannerAction["type"]> = new Set(["task.redo", "task.drop", "task.attach"]);
/** How a crew says that only the operator may answer: its signal has no field for it. */
const MUST_WAIT = /^\s*must[ -]wait\s*:\s*/i;
export const DEFAULT_CAP = 3;

/** A `!` command runs with the environment of the agent's own commands: the daemon cannot tell them apart (#1313). */
const WHAT_WORKS = "They say it in this tab in their own words, use the board or the commander, or type the command in a terminal of their own; a command typed here with '!' counts as this session's";

/** What a captain may do to its own card and its children without the operator's word (#1304). "Done" and plans are not here. */
const CAPTAIN_MOVES: ReadonlySet<PlannerAction["type"]> = new Set([
  "task.start", "task.retry", "task.resume", "task.move", "task.redo", "task.drop", "task.reopen", "task.close-session",
]);

/** A session moving its own card gets no message about it. */
const itself = (t: PlannerTask, by: PlannerActor) => by.role === "captain" && by.task === t.id;
/** The daemon decided, as the project's mode says; never told as the operator's word. */
const byMode = (by: PlannerActor) => by.via === "automatic";
const whoDid = (by: PlannerActor) => (by.role === "captain" ? "Your captain" : byMode(by) ? "Automatic mode" : by.via === "patrol" ? "Patrol" : "The operator");
const sender = (by: PlannerActor) => (by.role === "captain" ? "captain" : by.via === "tab" || by.role === "daemon" ? "daemon" : "operator");

/** The history lines that say whether a card was at work, or had finished or ended. */
const SETTLES: ReadonlySet<PlannerEventKind> = new Set(["report.finished", "report.gave-up", "task.done", "task.dropped"]);
const STARTS_AGAIN: ReadonlySet<PlannerEventKind> = new Set(["task.redo", "task.reopened", "task.moved", "report.taken-back"]);

export const sessionName = (id: string, title: string): string => {
  const words = title.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").split(/[^a-z0-9]+/).filter(Boolean);
  let slug = words[0]?.slice(0, 24) ?? "";
  for (const w of words.slice(1)) { if (slug.length + 1 + w.length > 24) break; slug += `-${w}`; }
  return slug ? `${id}-${slug}` : id;
};

const tabFor = (t: PlannerTask, as: "captain" | "crew") => {
  const name = t.holder?.name ?? sessionName(t.id, t.title);
  return as === "captain" ? captainTabTitle(t.project, name) : titleFor(t.project, name);
};
const holderSays = (t: PlannerTask) => `${t.holder?.role ?? "session"} "${t.holder?.name ?? t.id}"`;
const DAEMON: PlannerActor = { role: "daemon", via: "daemon" };
const PATROL: PlannerActor = { role: "daemon", via: "patrol" };
/** These say that the card moved on: what patrols tried before is forgotten. */
const PROGRESS: ReadonlySet<PlannerEventKind> = new Set(["plan.ready", "plan.accepted", "plan.skipped", "question.asked", "question.answered", "report.decided", "report.finished", "report.gave-up", "fault.cause"]);
const ABOUT_PLAN: ReadonlySet<PlannerEventKind> = new Set(["plan.ready", "plan.accepted", "plan.skipped", "plan.revise"]);
/** A question between a crew and its captain moves the captain on as well. */
const ABOUT_QUESTION: ReadonlySet<PlannerEventKind> = new Set(["question.asked", "question.answered", "question.passed-up"]);
const ASK_AGAIN = (id: string) => `A patrol found your turn ended with nothing reported on ${id}. Report now: report.ask (you need the operator), report.plan-ready (a plan waits for a yes), report.finished or report.gave-up, with planner_do or your crew signal. If you are not done, go on with the task.`;
const MERGED = "The pull request of your task is merged and nothing was reported. Check the work and report now with report.finished, or say what is left with report.ask or report.gave-up.";
const AUTOMATIC: PlannerActor = { role: "daemon", via: "automatic" };
export const DEFAULT_WAIT_MINUTES = 15;
const compacting = (t: PlannerTask) => t.op?.what === "compact" && !t.op.failed;
/** #1320: what a captain is told after the accepted plan. It claims a compact only when there was one. */
const buildNow = (t: PlannerTask, compacted: boolean, by?: PlannerActor) =>
  [compacted ? "The plan is accepted and your context was compacted. Build now." : `${by ? whoDid(by) : "The operator"} accepted the plan. Build now.`, ...planLines(t)].join("\n");

export const OP_NAME: Record<PlannerOp["what"], string> = { reopen: "reopening", close: "closing", answer: "answering the dialog of", message: "sending a message to", compact: "compacting" };
const opLine = (t: PlannerTask, what: PlannerOp["what"]) => `${OP_NAME[what]} ${holderSays(t)}`;
/** #1327: an agent that files a card says what it found. */
const LOOK_FIRST = `say which ticket this is for, or that there is none. Look first: planner_find with a few words of it (in the terminal 'squadrant task find <words>') lists cards and GitHub issues that could be the same work. Then pass 'ticket' with its address, or null when there is none (in the terminal --ticket <address|none>)`;
const FIRST_EDIT = "first bring its title and text up to the new scope (planner_do task.edit, in the terminal 'squadrant task edit'; keep what still holds)";
/** #1318: what a session is told when the operator gives it something while its card waits for them. */
export function moreSays(t: PlannerTask): string {
  const captain = t.holder?.role === "captain";
  if (!t.finished && !t.finishing) return `The plan of ${t.id} waits for the operator, and they wrote this meanwhile. If it is a yes, pass it on (task.accept-plan). If it changes the plan, change it and report the plan ready again; when the scope changed, ${FIRST_EDIT}. If it is a question, answer it and end your turn: the plan then waits again.`;
  return `${t.id} was finished and waited for the operator, and they wrote this meanwhile. The card is at work again. If this is more work: ${FIRST_EDIT}, then do it, then report finished again; the report is not taken before that edit. ${captain ? 'If it is a "done", pass it on (task.done).' : 'If it is a "done", tell them to say it on the board or to the commander.'} If it is a question, answer it and end your turn: the card then waits again with the same report.`;
}

/** These go on in the background after the reply. */
const BACKGROUND: ReadonlySet<PlannerEffect["kind"]> = new Set(["judge", "start", "resume", "close", "pick", "into-role"]);

export function createPlannerEngine(deps: EngineDeps) {
  const { store } = deps;

  const need = (project: string, id: string): PlannerTask => {
    const t = store.get(project, id);
    if (!t) throw new Error(`no task '${id}' in ${project}`);
    return t;
  };
  const parentOf = (t: PlannerTask) => (t.parent ? store.get(t.project, t.parent) : undefined);
  const childrenOf = (t: PlannerTask) => store.list(t.project).filter((c) => c.parent === t.id);
  /** The parent, while its captain is there to answer. */
  const captainOf = (t: PlannerTask) => { const p = parentOf(t); return p && !hasEnded(p) ? p : undefined; };
  const reportsTo = (t: PlannerTask): "captain" | "operator" => (captainOf(t) ? "captain" : "operator");

  const log = (t: PlannerTask, kind: PlannerEventKind, text: string, by: PlannerActor, at = deps.now(), happened?: Happened) =>
    store.append({ at, project: t.project, task: t.id, kind, text, by, ...happened });
  function save(t: PlannerTask, kind: PlannerEventKind, text: string, by: PlannerActor, at?: number, happened?: Happened): void {
    t.updatedAt = deps.now();
    if (PROGRESS.has(kind)) delete t.repairs;
    store.put(t);
    // Its captain is asked anew about each question, whatever a patrol tried on it before.
    const captain = ABOUT_QUESTION.has(kind) ? captainOf(t) : undefined;
    if (captain?.repairs?.["no-report"] || captain?.repairs?.silent) { delete captain.repairs["no-report"]; delete captain.repairs.silent; store.put(captain); }
    log(t, kind, text, by, at, happened);
  }

  // ── goals ──────────────────────────────────────────────────────────────────

  const scopeTasks = (scope: string) => deps.projectsOf(scope).flatMap((p) => store.list(p));
  const goalsFor = (project: string) => store.goals(deps.scopeOf(project));
  function openGoal(project: string, id: string): PlannerGoal {
    const g = goalsFor(project).find((x) => x.id === id);
    if (!g) throw new Error(`no goal '${id}' for ${project}`);
    if (g.state !== "open") throw new Error(`goal ${id} is ${g.state}`);
    return g;
  }
  const goalOf = (t: PlannerTask): PlannerGoal | undefined => {
    const id = (parentOf(t) ?? t).goal;
    return id ? goalsFor(t.project).find((g) => g.id === id) : undefined;
  };
  function saveGoal(project: string, g: PlannerGoal, kind: PlannerEventKind, text: string, by: PlannerActor): void {
    g.history.push({ at: deps.now(), by, text });
    store.putGoal(g);
    store.append({ at: deps.now(), project, goal: g.id, kind, text: `${text}: ${g.text}`, by });
  }
  /** #1307: a reached goal is open again as soon as one of its tasks is. Let-go and deleted ones stay closed. */
  function goalBack(t: PlannerTask, by: PlannerActor): void {
    const g = goalOf(t);
    if (g?.state === "reached") openAgain(t.project, g, `${t.id} "${t.title}" was reopened`, by);
  }
  function openAgain(project: string, g: PlannerGoal, why: string, by: PlannerActor): void {
    g.state = "open";
    delete g.run;
    delete g.allDoneAt; // the task done again is news
    saveGoal(project, g, "goal.reopened", `Goal reopened, as ${why}`, by);
  }
  /** t87: is this card what the work of that goal left open? */
  const isFollowUp = (t: PlannerTask, g: PlannerGoal): boolean => followUpOf(t, store.list(t.project))?.goal === g.id;
  /** A follow-up becomes work of its goal: what was found out about the goal before does not hold any more. */
  const checkAgain = (g: PlannerGoal): void => { delete g.run?.check; delete g.run?.checkAsked; };
  /** Its phase: the last one while that is open and has only follow-ups, else a new one after it. */
  function phaseForFollowUp(g: PlannerGoal): number {
    const last = phases(g).at(-1);
    if (!last) return 1;
    const joins = last.state !== "through" && last.cards.every((c) => isFollowUp(need(c.project, c.id), g));
    return joins ? last.n : last.n + 1;
  }
  /** t94: does this project start a phase before the pull requests of the one before it are merged? */
  const stacks = (project: string): boolean => {
    try { return !!deps.workflow?.(project)?.pre?.some((s) => s.stack); } catch { /* harmless: the board says that done.yaml cannot be read */ return false; }
  };
  const phases = (g: PlannerGoal) => phasesOf(g, scopeTasks(g.scope), stacks);
  /**
   * Before a card gets its first session: what its branch starts from. Also before one goes on from the backlog, when the
   * stack went on without it: it goes on top of that. Throws when there is no single branch for it yet.
   */
  function standOn(t: PlannerTask): void {
    const cards = store.list(t.project), again = !!t.holder;
    if (!needsAnswer(t, cards) || (again && !stacks(t.project))) return;
    if (!again) delete t.stack;
    if (!stacks(t.project)) return;
    const { on, also, blocked } = buildsOn(t, cards);
    if (blocked) throw new Error(`${t.id} "${t.title}" cannot start yet. ${blocked}`);
    const c = on?.finished?.check;
    if (on) t.stack = { on: on.id, branch: c!.branch!, ...(c!.base ? { into: c!.base } : {}), ...(also ? { also: also.map((x) => x.id) } : {}) };
    if (on && again) message(t, "note", "daemon", `While ${t.id} was in the backlog, the stack went on without it. Your card builds on ${on.id} "${on.title}" now: merge that into your branch before you go on (git merge ${c!.sha?.slice(0, 12) ?? c!.branch}, which is ${c!.branch} as it passed). Never rebase and never force a push.`);
  }
  const modeOf = (project: string): PlannerMode => store.meta(project).mode?.is ?? "manual";
  /** Does automatic mode decide for the cards of this goal, as far as their projects say so? */
  const goes = (g: PlannerGoal | undefined): boolean => g?.state === "open" && !!g.run?.goAt;
  /** Does it decide for this card? A child card stays its captain's. */
  const isAuto = (t: PlannerTask, mode = modeOf(t.project)): boolean => mode === "automatic" && !t.parent && !t.fault && goes(goalOf(t));
  const awayLine = (t: PlannerTask) => standing(t.id, deps.cap?.() ?? DEFAULT_CAP);
  function tells(t: PlannerTask): string | undefined {
    const g = goalOf(t);
    if (!g) return undefined;
    const tasks = scopeTasks(g.scope);
    const v = goalView(g, tasks, dayOf(deps.now()), stacks);
    return toldLine(t, g, { total: v.linked, done: v.done }, dayOf(deps.now()), phaseSays(t, v, tasks), isAuto(t) ? awayLine(t) : undefined);
  }
  /** One message to every session whose goal, deadline or due date is no longer what it was told. */
  function refreshTold(project: string): void {
    for (const p of deps.projectsOf(deps.scopeOf(project))) {
      const mode = modeOf(p);
      for (const t of store.list(p)) {
        // Finished work has no scope left to fit; it is told if it is sent back.
        if (!t.holder || t.finished || (t.stage !== "planning" && t.stage !== "progress")) continue;
        const goal = goalOf(t);
        const facts = toldFacts(t, goal, isAuto(t, mode));
        const was = t.told;
        if (facts === was) continue;
        t.told = facts;
        t.messages = t.messages.filter((m) => !(m.kind === "goal" && m.state === "pending"));
        const news = goalNews(goal, was, tells(t), isAuto(t, mode));
        if (news) message(t, "goal", "daemon", news);
        store.put(t);
      }
    }
  }

  // ── related cards ──────────────────────────────────────────────────────────

  /** One line per card that is related to this one, as its session is told. */
  const relatedLines = (t: PlannerTask): string[] => (t.related ?? []).flatMap((id) => { const o = store.get(t.project, id); return o ? [relatedLine(o)] : []; });
  /** Is its session there, with work to take the line into? */
  const atWork = (t: PlannerTask) => (t.stage === "planning" || t.stage === "progress") && live(t);

  // ── messages and setup steps (callers save) ────────────────────────────────

  /** News from outside: its session may be asked for its report again. That its turn was cut off stays said until its next turn (t49). */
  function unasked(t: PlannerTask): void { if (!t.nudge?.cut) delete t.nudge; }
  /** The turn that began is over, or its session is: with it goes what was said of its being cut off. */
  function turnOver(t: PlannerTask): void { delete t.began; if (t.nudge?.cut) delete t.nudge; }
  function message(t: PlannerTask, kind: PlannerMessage["kind"], from: string, text: string, by?: PlannerActor): void {
    const n = Math.max(0, ...t.messages.map((m) => Number(m.id.slice(1)))) + 1;
    t.messages.push({ id: `m${n}`, kind, from, text, at: deps.now(), state: "pending", ...(by ? { by } : {}) });
    if (kind !== "nudge") unasked(t);
    const settled = t.messages.filter((m) => m.state !== "pending");
    if (settled.length > KEEP_MESSAGES) t.messages = t.messages.filter((m) => m.state === "pending" || settled.indexOf(m) >= settled.length - KEEP_MESSAGES);
    deps.copy?.(t, "message", { from, text });
  }
  /** What was still on its way when the task or its session changed is no longer for anyone. */
  function withdraw(t: PlannerTask, reason: string, kind?: PlannerMessage["kind"]): void {
    for (const m of t.messages) if (m.state === "pending" && (!kind || m.kind === kind)) Object.assign(m, { state: "not-delivered", reason, settledAt: deps.now() });
  }
  /** What Done was carrying out is off: a step the session has not got yet must not reach it any more. */
  function endRun(t: PlannerTask, reason: string): void {
    delete t.finishing;
    stepOff(t, reason);
  }
  function stepOff(t: PlannerTask, reason: string): void {
    for (const m of t.messages) if (m.kind === "step" && m.state === "pending") Object.assign(m, { state: "not-delivered", reason, settledAt: deps.now() });
  }
  const failedStep = (t: PlannerTask) => t.finishing?.steps.find((s) => s.state === "failed");
  /** The operator decides anew: nothing is being fixed for them, and no "done" of theirs waits. */
  function settled(t: PlannerTask): void { delete t.fixing; roundsAgain(t); delete t.doneWord; delete t.gate; delete t.preLeft; delete t.more; }
  /** t86: its session is compacted before anything else reaches it. Not while the operator is in it, nor when that is on already. */
  function compactFirst(t: PlannerTask, why: NonNullable<PlannerOp["for"]>): void {
    t.op = { what: "compact", by: DAEMON, at: deps.now(), for: why };
    log(t, "session.asked", `Asked to compact ${holderSays(t)} ${why === "findings" ? "before it works on what the review found" : "at work, as its context is over the limit"}`, DAEMON);
  }
  /** t86: the findings stay; their tries and the reviews are counted from the start. */
  function roundsAgain(t: PlannerTask): void { if (t.rounds) t.rounds = againFrom(t.rounds); }
  /** #1318: the operator gave its session something at `at`. A card that waited for them is at work again; true when this began it. */
  function givenMore(t: PlannerTask, words: string, at: number, by: PlannerActor, says = "the operator wrote: "): boolean {
    const failed = failedStep(t);
    // Done is being carried out, or a step before review waits for its session: these words are about that.
    if (!failed && t.finishing && (t.finishing.phase !== "pre" || sessionStep(t))) return false;
    const since = failed?.at ?? t.finished?.at ?? (t.stage === "planning" && t.plan && !t.plan.acceptedAt ? t.plan.at : undefined);
    if (since === undefined || since >= at || !t.holder) return false;
    const began = !t.more;
    t.more = { ...t.more, at, words: words.replace(/\s+/g, " ").trim().slice(0, MAX_WORD) };
    // An answer to its own question asks for no second edit.
    if (t.more.edited && t.question) t.more.edited = at;
    if (began) log(t, "task.more", `At work again, ${says}${t.more.words}`, by, at);
    return began;
  }
  /** Why the finished report is not taken yet, when the card does not say what the operator added. Only a Claude session can be held to it: another agent has no way to say which card it holds. */
  const notEdited = (t: PlannerTask): string | undefined => (t.more && (t.more.edited ?? 0) < t.more.at && t.holder?.agent === "claude"
    ? `The operator gave you more after your last report: "${t.more.words}". The card does not say so yet. Bring its title and text up to what the task is now (planner_do task.edit, in the terminal 'squadrant task edit ${t.id}'); when they still fit, send the same title.` : undefined);
  const step = (t: PlannerTask, key: SetupStepKey) => t.setup?.steps.find((s) => s.key === key);
  const live = (t: PlannerTask) => !!t.holder && !["none", "closed", "failed"].includes(deps.view(t).light);

  /** Record the steps from "saved" to "picked up" and put the task in its column; the effect starts the first one. */
  function beginSetup(t: PlannerTask, as: "captain" | "crew" | undefined, by: PlannerActor): PlannerEffect {
    const at = deps.now();
    t.setup = {
      by,
      ...(as ? { as } : {}),
      steps: [
        { key: "saved", who: by.role === "operator" ? "operator" : by.role, state: "ok", at },
        ...(as ? [] : [{ key: "judge" as const, who: "commander" as const, state: "running" as const, at }]),
        { key: "start", who: "daemon", state: as ? "running" : "waiting", ...(as ? { at } : {}) },
        { key: "pickup", who: as ?? "crew", state: "waiting" },
      ],
    };
    if (as) place(t, as, by);
    return { kind: as ? "start" : "judge", project: t.project, task: t.id };
  }
  /** t73: that a plan was not needed was the word of one captain; whoever comes next makes one. */
  function planAgain(t: PlannerTask): void { if (t.plan?.skipped) delete t.plan; }
  function place(t: PlannerTask, as: "captain" | "crew", by: PlannerActor): void {
    // Without a plan only its own captain builds, and never for automatic mode (t73).
    if (isAuto(t) || (t.holder && t.holder.role !== as)) planAgain(t);
    // An accepted plan stays accepted: a captain that comes back goes on building.
    t.stage = as === "captain" && !t.plan?.acceptedAt ? "planning" : "progress";
    // A different role is a new session; the same one is reopened.
    if (t.holder && t.holder.role !== as) { withdraw(t, "it was for the session before"); delete t.holder; delete t.told; }
    else if (t.holder) {
      if (t.stopping) withdraw(t, "the task was started again");
      const kids = childrenOf(t).filter((c) => c.asideWith === t.id);
      for (const c of kids) { delete c.asideWith; store.put(c); }
      const left = kids.filter((c) => c.stage === "backlog").map((c) => `${c.id} "${c.title}"`);
      if (!itself(t, by)) message(t, "note", sender(by), `${whoDid(by)} started this task again. Go on from where you stopped.${left.length ? ` These went to the backlog with it: ${left.join(", ")}. Start the ones you still need again (task.start).` : ""}`);
    }
    endRun(t, "the task was started again");
    settled(t);
    delete t.finished; delete t.gaveUp; delete t.question; delete t.stopping; delete t.closing; delete t.endedAt; delete t.parked; delete t.repairs; delete t.droppedWith; delete t.sessionKept; delete t.asideWith;
  }

  const goOn = (t: PlannerTask, from: string) => message(t, "note", from, "The drop was undone: the task goes on. Go on from where you stopped.");

  // ── who may do what ────────────────────────────────────────────────────────

  /** The actor to record, or a refusal. Decided here, in the daemon, never only in a prompt. */
  function identify(project: string, by: PlannerActor): { who: PlannerActor; held?: PlannerTask } {
    // A session id that holds a task speaks for that task, whatever role it claims.
    const held = by.sessionId ? store.list(project).find((t) => t.holder?.sessionId === by.sessionId && t.stage !== "done" && t.stage !== "dropped") : undefined;
    return held && by.role !== "commander" ? { who: { ...by, role: held.holder!.role, task: held.id }, held } : { who: by };
  }

  function authorize(a: PlannerAction, by: PlannerActor, project: string): PlannerActor {
    // t57: whatever is found about a goal, a person marks it reached.
    if (by.role === "daemon" && a.type === "goal.reach") throw new Error("refused: only the operator marks a goal reached");
    if (by.role === "daemon" && "id" in a && a.id && !a.type.startsWith("goal.")) {
      const t = need(project, a.id);
      if (byMode(by) && t.fault) throw new Error(`refused: Patrol made ${t.id}; automatic mode leaves it alone`);
      if (by.via === "patrol" && !PATROL_ANY.has(a.type)) {
        const why = a.type === "task.accept-plan" ? whyNotAccept(t) : a.type === "task.done" ? whyNotDone(t) : !t.fault ? "Patrol decides only for cards it made for a fault" : PATROL_OWN.has(a.type) ? undefined : `Patrol does not do ${a.type}`;
        if (why) throw new Error(`refused: ${why}`);
      }
    }
    if (by.role === "daemon") return by;
    const { who, held } = identify(project, by);
    const no = (why: string): never => { throw new Error(`refused: ${why}`); };
    if (a.type === "goal.check" && who.role !== "commander") no("the goal check is the commander's to report");
    if ((a.type === "task.create" || a.type === "task.edit") && (a.doneWhen !== undefined || a.unsure !== undefined) && who.role !== "operator" && who.role !== "commander") no("'done when' and 'unsure' are set by the operator or the commander");

    if (who.role === "operator") {
      if (a.type.startsWith("report.")) no("a report comes from the session that holds the task");
      if (a.type === "session.take") no("a session takes a task itself; run it inside that session");
      if (a.type === "chat.reply") no("the commander answers in the chat");
      return who;
    }
    if (who.role === "commander") {
      // t35: a dialog that a patrol sent it may be turned down, never granted.
      const patrolled = a.type === "task.pick" && !!store.meta(project).patrol?.sent?.cards.some((c) => c.task === a.id && c.cause === "dialog");
      if (a.type === "task.pick" && patrolled && !declinesOnly(a.option)) no("the commander picks only an option that declines, written out in words; anything that grants is the operator's");
      if (a.type === "task.answer" || (a.type === "task.pick" && !patrolled)) no("the commander does not carry answers; the operator answers in the session's tab");
      if (a.type.startsWith("report.") || a.type === "session.take") no("the commander holds no task");
      if (a.type === "chat.ask") no("only the operator asks in the chat");
      // Going on with a Done that stopped pushes or merges: as much the operator's as the Done itself.
      const more = a.type === "mode.set" && isUp(a.mode, modeOf(project));
      // Without the mark automatic mode takes the reading for what the operator wants.
      const sure = a.type === "task.edit" && a.unsure === null && !!need(project, a.id).unsure;
      if (!OPERATOR_WORD.has(a.type) && !more && !sure && !(a.type === "task.retry" && failedStep(need(project, a.id)))) return who;
      if (!who.word?.trim()) no(`${a.type} is the operator's decision; pass the operator's own words as 'word'`);
      return { role: "operator", via: "commander", word: who.word!.trim() };
    }
    if (a.type === "session.take") { if (held) no(`this session already holds ${held.id}`); return who; }
    if (a.type === "task.create") {
      if (a.start) no("a session files a task in the backlog; the operator or the commander starts it");
      if (a.goal) no("only the operator links a task to a goal");
      if (a.parent && a.parent !== who.task) no("a session adds child tasks to its own task only");
      if (a.parent && who.role !== "captain") no("only a captain has child tasks");
      return who;
    }
    if ("id" in a && a.id && !a.type.startsWith("goal.")) {
      const t = need(project, a.id);
      const own = t.id === who.task;
      const child = who.role === "captain" && t.parent === who.task;
      if (a.type === "task.merge" && child && need(project, a.into).parent === who.task) return who;
      if (a.type === "task.edit" && a.step !== undefined && !t.parent) no("the phase of a card in its goal is the operator's or the commander's to set");
      if (a.type === "report.pass-up") { if (!child) no("only the captain of a crew passes its question up"); return who; }
      if (a.type.startsWith("report.")) { if (!own) no(`${a.type} is only for the session that holds ${t.id}`); return who; }
      if (a.type === "task.attach" && a.card !== undefined && !(own && who.role === "captain")) no("cards are linked by the operator, the commander, or a captain for its own card");
      if ((a.type === "task.edit" || a.type === "task.attach") && (own || child)) return who;
      if (a.type === "task.due" && child) return who;
      if (a.type === "task.accept-plan" && own && who.role === "captain") {
        if (!t.plan) no("no plan was reported ready");
        if ((t.operatorPrompt?.at ?? 0) <= t.plan!.at) no("the operator has not answered in this tab since the plan was ready");
        return { role: "operator", via: "tab", word: t.operatorPrompt!.text };
      }
      const stuck = failedStep(t);
      if (who.role === "captain" && own && stuck && (a.type === "task.retry" || a.type === "task.done")) {
        if ((t.operatorPrompt?.at ?? 0) <= stuck.at!) no(`going on with Done needs the operator's word, and the operator has not typed in this tab since "${stuck.name}" failed`);
        return { role: "operator", via: "tab", word: t.operatorPrompt!.text };
      }
      if (who.role === "captain" && (own || child) && CAPTAIN_MOVES.has(a.type)) return who;
      // "Done" is the operator's: their captain passes it on for its own card, after its report and their answer to it.
      if (a.type === "task.done" && who.role === "captain") {
        if (!own) no("task.done needs the operator's word; you pass it on for your own card only");
        if (!t.finished) no(`task.done needs the operator's word, and you have not reported it finished. ${WHAT_WORKS}`);
        if ((t.operatorPrompt?.at ?? 0) <= t.finished!.at) no(`task.done needs the operator's word, and the operator has not typed in this tab since you reported finished. ${WHAT_WORKS}`);
        return { role: "operator", via: "tab", word: t.operatorPrompt!.text };
      }
    }
    return no(`${a.type} needs the operator's word; tell the operator what you need. ${WHAT_WORKS}`);
  }

  // ── the actions ────────────────────────────────────────────────────────────

  /** The check that belongs to the finished report that is being applied. */
  let given: PlannerCheck | undefined;

  /** Would this report be taken from this session? Asked before its work is looked at. */
  function mayReport(project: string, action: Extract<PlannerAction, { type: "report.finished" }>, asked: PlannerActor): void {
    authorize(action, asked, project);
    const t = need(project, action.id);
    if (t.stage !== "planning" && t.stage !== "progress") throw new Error(`${t.id} is in ${COLUMN_NAME[t.stage]}`);
    if (busyRun(t)) runs(t);
  }
  /**
   * t94: the card that it would start on, when that has to be found, for one who may start it: a running session that takes the card, or a
   * crew by hand. Undefined: no branch to look at. Throws like the request itself would.
   */
  function startsFrom(project: string, id: string, how: "take" | "crew", asked: PlannerActor): PlannerTask | undefined {
    if (how !== "crew") authorize({ type: "session.take", id } as PlannerAction, asked, project);
    const t = how === "crew" ? crewable(project, id, asked) : takeable(project, id);
    const cards = store.list(project);
    return t.checksGoal || !stacks(project) || !needsAnswer(t, cards) ? undefined : buildsOn(t, cards).on;
  }
  /** The project's steps run, and nothing the operator said meanwhile makes the report they are for an old one. */
  const busyRun = (t: PlannerTask) => !!t.finishing && !failedStep(t) && !t.more;
  const runs = (t: PlannerTask): never => { throw new Error(`the ${t.finishing?.phase === "pre" ? "steps before review" : "Done workflow"} of ${t.id} run${t.finishing?.phase === "pre" ? "" : "s"}. ${sessionStep(t) ? "Report the step you were given with report.step-done or report.step-failed" : "There is nothing to report now"}`); };

  function apply(project: string, action: PlannerAction, asked: PlannerActor, check?: PlannerCheck): PlannerApplied {
    given = check;
    const by = authorize(action, asked, project);
    const effects: PlannerEffect[] = [];
    const reply = run(project, action, by, effects);
    refreshTold(project);
    const task = reply.task && store.get(project, reply.task.id);
    // Someone else changed the record; a session's own changes must not have the daemon ask it again.
    if (task?.nudge && !((by.role === "captain" || by.role === "crew") && by.task === task.id)) { unasked(task); store.put(task); }
    if (task && TAKES_UP.has(action.type) && (task.stage !== "backlog" || action.type === "task.retry") && (by.role === "operator" || by.role === "commander")) takeUp(task, by);
    if (task && TAKES_OVER.has(action.type) && (by.role === "operator" || by.role === "commander")) theirs(task);
    const waits = effects.find((e) => e.kind !== "chat" && BACKGROUND.has(e.kind));
    const message = waits && "task" in waits
      ? `Requested, not done yet: ${reply.message} A failure shows on the card and in 'squadrant task ${reply.goal ? "status" : `show ${waits.task}`} --project ${project}', and you are told.`
      : reply.message;
    return { ...reply, message, ...(task ? { task } : {}), effects };
  }

  /** The operator did something with the card, or with a child of it: automatic mode goes on with it. */
  function takeUp(t: PlannerTask, by: PlannerActor): void {
    for (const c of [t, captainOf(t)]) {
      if (!c || (!c.parked && !c.autoAnswers && !c.repairs && !c.planReview)) continue;
      const was = c.parked;
      delete c.parked; delete c.autoAnswers; delete c.repairs; delete c.planReview; // a patrol tries again from the start
      if (was) save(c, "task.unparked", "Not parked any more", by); else store.put(c);
    }
  }

  /** The operator decided something about a fix of Patrol's. */
  function theirs(t: PlannerTask): void {
    if (!t.fault || t.fault.yours) return;
    t.fault.yours = deps.now();
    store.put(t);
  }

  function setMode(project: string, to: PlannerMode, by: PlannerActor): PlannerReply {
    const from = modeOf(project);
    if (to === from) return { message: `The mode of ${project} is ${MODE_NAME[to]} already.` };
    if (to === "automatic") {
      if (deps.patrolOn?.() === false) throw new Error("Automatic needs Patrol on, and Patrol is off. Switch it on first (squadrant patrol on, or the Patrol tab)");
      let pre: PlannerWorkflowStep[] | undefined;
      try { pre = deps.workflow?.(project)?.pre; } catch (e) { throw new Error(`Automatic needs the project's done.yaml, and it cannot be used: ${(e as Error).message}`); }
      if (!pre?.some((s) => s.review)) throw new Error(`Automatic says "done" for the operator, so the work has to be reviewed first, and the done.yaml of ${project} has no review step. Add the standard one with 'squadrant commander add-review --project ${project}' (action workflow.add-review, the operator's word), or write your own under 'pre-done:' and mark it with 'review: true'`);
    }
    store.patchMeta(project, { mode: to === "manual" ? undefined : { is: to, at: deps.now(), by } });
    store.append({ at: deps.now(), project, kind: "mode.changed", text: `Mode: ${MODE_NAME[to]} (it was ${MODE_NAME[from]})`, by });
    const goals = inRun(project).filter(goes).length;
    const says = {
      manual: "The operator decides everything. What is at work goes on, and a Done that was started is finished.",
      automatic: goals ? `It decides for ${goals} goal${goals === 1 ? "" : "s"} of the run.` : "No goal of the run may go yet: include one (goal.include with go: true).",
    }[to];
    const none = to === "automatic" && !deps.workflow?.(project)?.steps.length;
    return { message: `${project} is on ${MODE_NAME[to]}. ${says}${none ? " Done runs no steps in this project, so finished work is merged nowhere: it stays on its branch, and the next phase is told to build on that." : ""}` };
  }

  function run(project: string, a: PlannerAction, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    switch (a.type) {
      case "task.create": return create(project, a, by, effects);
      case "session.take": return take(project, a, by, effects);
      case "session.adopt": {
        const s = looseSession(project, a.sessionId);
        const t = blank(project, a.title ?? s.name, a.title ?? `Made from the session ${s.name}.`, by);
        t.stage = "progress";
        t.holder = { role: "session", name: s.name, agent: s.agent, sessionId: s.sessionId, cwd: s.cwd, startedBy: by, startedAt: deps.now() };
        save(t, "task.created", `Made from the session ${s.name}`, by);
        deps.copy?.(t, "brief");
        effects.push({ kind: "bind", project, task: t.id });
        return { message: `${t.id} made; the session ${s.name} holds it.`, task: t };
      }
      case "session.dismiss": {
        const s = looseSession(project, a.sessionId);
        store.patchMeta(project, { dismissed: [...new Set([...store.meta(project).dismissed, s.sessionId])] });
        store.append({ at: deps.now(), project, kind: "session.dismissed", text: `Ignored the session ${s.name} (${s.sessionId.slice(0, 8)})`, by });
        return { message: "Ignored. The session keeps running without a task." };
      }
      case "goal.propose": case "goal.check":
      case "goal.create": case "goal.edit": case "goal.carry": case "goal.let-go": case "goal.reach": case "goal.delete": case "goal.reopen": case "goal.order": case "goal.start": case "goal.include": case "goal.go": case "goal.exclude":
        return goalAction(project, a, by, effects);
      case "mode.set": return setMode(project, a.mode, by);
      case "settings.set": {
        const { type: _t, ...patch } = a;
        const says = Object.entries(patch).map(([k, v]) => `${SETTING_NAME[k as keyof PlannerSettings]}: ${v === true ? "on" : v === false ? "off" : String(v)}`).join(", ");
        if (!says) throw new Error("say which setting to change");
        deps.saveSettings!(patch);
        store.append({ at: deps.now(), project, kind: "settings.changed", text: `Settings changed: ${says}`, by });
        return { message: `Saved. ${says}.` };
      }
      case "workflow.save": {
        const { says, review } = deps.saveWorkflow!(project, a.text, a.was);
        store.append({ at: deps.now(), project, kind: "workflow.saved", text: `done.yaml changed: ${says}`, by });
        if (review || modeOf(project) !== "automatic") return { message: `Saved. ${says}.` };
        setMode(project, "manual", by);
        return { message: `Saved. ${says}. No review step is left, so the mode went back to Manual.` };
      }
      case "patrol.run":
        if (deps.patrolOn?.() === false) throw new Error("Patrol is off. Switch it on first (squadrant patrol on, or the Patrol tab)");
        effects.push({ kind: "patrol", project });
        return { message: "A patrol starts. What it finds shows on the board." };
      case "workflow.add-review": {
        if (!deps.addReview) throw new Error("this daemon cannot change done.yaml");
        const message = deps.addReview(project);
        store.append({ at: deps.now(), project, kind: "workflow.review-added", text: message, by });
        return { message };
      }
      case "chat.ask":
        store.append({ at: deps.now(), project, kind: "chat.asked", text: a.text, by });
        effects.push({ kind: "chat", project, text: a.text });
        return { message: "Sent to the commander." };
      case "chat.reply":
        store.append({ at: deps.now(), project, kind: "chat.answered", text: a.text, by });
        return { message: "Shown on the board." };
      default: return taskAction(need(project, a.id), a, by, effects);
    }
  }

  /** By its whole id, or the first characters the status shows. */
  function looseSession(project: string, id: string): PlannerLooseSession {
    const hits = deps.loose(project).filter((x) => x.sessionId === id || (id.length >= 6 && x.sessionId.startsWith(id)));
    if (hits.length !== 1) throw new Error(hits.length ? `'${id}' names more than one session` : `no session '${id}' without a task in ${project}`);
    return hits[0];
  }

  function blank(project: string, title: string, text: string, by: PlannerActor): PlannerTask {
    const at = deps.now();
    return { id: store.newTaskId(project), project, title: title.trim(), text, stage: "backlog", createdAt: at, createdBy: by, updatedAt: at, rollovers: 0, messages: [] };
  }

  /** The step of a card without a parent is its phase (#1342). */
  function checkPhase(step: string, goal: string | undefined): void {
    if (!goal) throw new Error("a step belongs to a child card, or is a phase in the plan of a goal; this card has no parent and no goal");
    if (!/^[1-9]\d?$/.test(step)) throw new Error("the phase ('step') of a card in its goal is a whole number: 1, 2, 3");
  }

  function checkParent(project: string, id: string): PlannerTask {
    const p = need(project, id);
    if (p.parent) throw new Error(`${id} is a child task itself; two levels only`);
    return p;
  }

  function create(project: string, a: Extract<PlannerAction, { type: "task.create" }>, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    if (a.parent) checkParent(project, a.parent);
    if (a.goal && a.parent) throw new Error("only a parent task has a goal; its child tasks take it");
    const goal = a.goal ? openGoal(project, a.goal) : undefined;
    if (a.step && !a.parent) checkPhase(a.step, a.goal);
    if (by.role === "commander" && a.start && !(a.difficulty && a.why)) throw new Error("say if it is hard or easy, and why in one line");
    const text = a.text ?? a.title;
    const mine = by.role === "operator" || by.role === "daemon";
    if (a.ticket && !/^https?:\/\/\S+$/.test(a.ticket)) throw new Error("task.create: 'ticket' must be a web address (https://…), or null");
    const named = ticketsIn(`${a.title}\n${text}`);
    if (!mine && !a.parent && a.ticket === undefined && !named.length) throw new Error(`refused: ${LOOK_FIRST}`);
    // "There is none" makes an address in the text a mention, not the ticket of this card.
    const has = a.parent || a.ticket === null ? undefined : onAnother(project, (a.ticket ? ticketsIn(a.ticket) : named).map((k) => k.url));
    if (has && !mine && !a.split) throw new Error(`refused: ${has} Go on with that card (task.edit, task.attach, or tell the operator), or pass split: true when this ticket is really done in more than one card (in the terminal --split)`);
    const t = blank(project, a.title, text, by);
    if (a.ticket && !named.some((k) => k.url === a.ticket)) t.links = [{ url: a.ticket, at: deps.now() }];
    if (a.due) t.due = a.due;
    if (a.difficulty) t.difficulty = a.difficulty;
    if (a.why) t.difficultyWhy = a.why;
    if (a.goal) t.goal = a.goal;
    if (a.parent) t.parent = a.parent;
    if (a.step) t.step = a.step;
    if (a.doneWhen) t.doneWhen = a.doneWhen;
    if (a.unsure) t.unsure = a.unsure;
    save(t, "task.created", `Created: ${t.title}${a.ticket === null ? " (no ticket was found)" : ""}`, by);
    if (goal) saveGoal(project, goal, "goal.edited", `Task created with it (${t.id} ${t.title})`, by);
    deps.copy?.(t, "brief");
    const also = has ? ` ${has}` : "";
    if (!a.start) return { message: `${t.id} is in the backlog.${also}`, task: t };
    const r = start(t, undefined, by, effects);
    return { ...r, message: r.message + also };
  }
  /** Which other open card has one of these tickets, as a sentence. A family shares its tickets. */
  function onAnother(project: string, urls: string[], but?: PlannerTask): string | undefined {
    const hit = whoHas(urls, store.list(project).filter((c) => !hasEnded(c) && !c.parent && c.id !== but?.id && c.id !== but?.parent));
    return hit && `Ticket ${hit.ticket.key} is on ${hit.card.id} "${hit.card.title}" already (${COLUMN_NAME[deps.view(hit.card).column]}).`;
  }

  /** The role a task starts with when nobody names one; none: the commander judges first. */
  function usualRole(t: PlannerTask): "captain" | "crew" | undefined {
    // A child task runs on a crew, however hard it is.
    if (t.parent) return "crew";
    // Who held it comes back, with its conversation; the difficulty only decides for a task no captain or crew held.
    if (t.holder && t.holder.role !== "session") return t.holder.role;
    return t.difficulty && (t.difficulty === "hard" ? "captain" : "crew");
  }

  function start(t: PlannerTask, as: "captain" | "crew" | undefined, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    const role = as ?? usualRole(t);
    if (role === "captain" && t.parent) throw new Error("a child task runs on a crew; two levels only");
    standOn(t);
    // A captain starting its own card is the session: nothing to open and nothing to wait for.
    if (itself(t, by)) {
      place(t, "captain", by);
      delete t.setup;
      save(t, "task.moved", `Moved to ${COLUMN_NAME[t.stage]}`, by);
      return { message: `${t.id} is in ${COLUMN_NAME[t.stage]}. You hold it; go on.`, task: t };
    }
    effects.push(beginSetup(t, role, by));
    if (!role) {
      save(t, "setup.step", "Waiting for the commander to judge how hard it is", by);
      return { message: `${t.id} is saved. The commander judges how hard it is, then the daemon starts a session.`, task: t };
    }
    save(t, "task.moved", `Moved to ${COLUMN_NAME[t.stage]}; starting a ${role}`, by);
    return { message: `${t.id} is saved. The daemon starts a ${role} for it, in the tab ${tabFor(t, role)}.`, task: t };
  }

  /** The card a running session asks for, to be its captain. Throws why it cannot have it. */
  function takeable(project: string, id: string): PlannerTask {
    const t = need(project, id);
    if (t.stage === "done" || t.stage === "dropped") throw new Error(`${t.id} is ${t.stage}; reopen it first`);
    const parent = t.parent && need(project, t.parent);
    if (parent) throw new Error(`${t.id} is a step of ${parent.id} "${parent.title}"; a step is built by a crew of that card's captain. Take ${parent.id}, or have ${t.id} started by its captain.`);
    if (inSetup(t)) throw new Error(`${t.id} is being started`);
    if (live(t)) throw new Error(`${t.id} is held by ${holderSays(t)}`);
    return t;
  }
  /** The card a crew is started on by hand. Throws why it cannot be. */
  function crewable(project: string, id: string, asked: PlannerActor): PlannerTask {
    const { who } = identify(project, asked), t = need(project, id);
    // Starting a crew on a task that exists is starting that task: the same people, the same state.
    if (who.role !== "operator" && who.role !== "commander" && !(who.role === "captain" && t.parent === who.task)) throw new Error(`refused: ${t.id} is not a child task of yours`);
    const failed = t.setup?.steps.some((s) => s.state === "failed");
    if (t.setup && !failed) throw new Error(`${t.id} is being started`);
    if (t.stage !== "backlog" && !failed) throw new Error(`${t.id} is in ${COLUMN_NAME[t.stage]}, not in the backlog`);
    if (live({ ...t, setup: undefined })) throw new Error(`${t.id} is held by ${holderSays(t)}; start it with 'squadrant task start ${t.id}'`);
    return t;
  }

  function take(project: string, a: Extract<PlannerAction, { type: "session.take" }>, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    let t: PlannerTask;
    if (a.id) {
      t = takeable(project, a.id);
      standOn(t);
      delete t.holder; planAgain(t);
    } else {
      if (!a.title) throw new Error("say which task (id) or give a title for a new one");
      t = blank(project, a.title, a.text ?? a.title, by);
      store.put(t);
      log(t, "task.created", `Created from a session: ${t.title}`, by);
      deps.copy?.(t, "brief");
    }
    beginSetup(t, "captain", by);
    const { sessionId, agent, cwd, socket, workspaceId, surfaceId } = a;
    t.holder = {
      role: "captain", name: sessionName(t.id, t.title), agent, sessionId, cwd, startedBy: by, startedAt: deps.now(),
      ...(socket ? { socket } : {}), ...(workspaceId && surfaceId ? { pane: { workspaceId, surfaceId } } : {}),
    };
    t.told = toldFacts(t, goalOf(t), isAuto(t));
    save(t, "session.taken", "A running session took it as its captain", by);
    effects.push({ kind: "into-role", project, task: t.id });
    return { message: `You hold ${t.id} as its captain. End your turn now: this session restarts in place, with the same conversation, into the captain role.`, task: t };
  }

  function taskAction(t: PlannerTask, a: Exclude<PlannerAction, { type: "task.create" | "session.take" | "session.adopt" | "session.dismiss" | "mode.set" | "settings.set" | "workflow.save" | "patrol.run" | "workflow.add-review" } | { type: `goal.${string}` } | { type: `chat.${string}` }>, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    const ended = t.stage === "done" || t.stage === "dropped";
    /** Queue the background work; for one outside setup and closing, the record says it is on. */
    const reopening = () => t.op?.what === "reopen" && !t.op.failed;
    const effect = (kind: "judge" | "start" | "close" | "resume") => {
      // One is under way: a message queued now goes to the session it brings up, and `before` stays the first one's.
      if (kind === "resume" && (reopening() || compacting(t))) return;
      if (kind === "resume") t.op = { what: "reopen", by, at: deps.now(), ...(t.holder ? { before: { ...t.holder } } : {}) };
      if (kind === "close") t.op = { what: "close", by, at: deps.now() };
      effects.push({ kind, project: t.project, task: t.id });
    };
    /** Hand the session a message; a closed one is reopened with it. */
    const tell = (kind: PlannerMessage["kind"], text: string) => {
      if (!t.holder || itself(t, by)) return;
      message(t, kind, sender(by), text, by);
      if (["closed", "failed"].includes(deps.view(t).light)) effect("resume");
    };
    const mustRun = () => { if (t.stage !== "planning" && t.stage !== "progress") throw new Error(`${t.id} is in ${COLUMN_NAME[t.stage]}`); };

    // A compact that failed is on the card until the captain reports again, or is seen at work (t112).
    if (a.type.startsWith("report.") && a.type !== "report.pass-up" && t.op?.what === "compact" && t.op.failed) delete t.op;

    switch (a.type) {
      case "task.edit": {
        if (a.step && !t.parent) checkPhase(a.step, t.goal);
        if (a.title) t.title = a.title;
        if (a.text) t.text = a.text;
        if (a.difficulty) t.difficulty = a.difficulty;
        if (a.step) t.step = a.step; else if (a.step === null) delete t.step;
        if (a.text && live(t) && by.task !== t.id) message(t, "note", by.role, `The task text changed. It now reads:\n\n${a.text}`);
        if (a.doneWhen !== undefined && a.doneWhen !== (t.doneWhen ?? null)) {
          if (a.doneWhen) t.doneWhen = a.doneWhen; else delete t.doneWhen;
          if (live(t)) message(t, "note", by.role, a.doneWhen ? `When this task is done changed. It now reads:\n\nDone when: ${a.doneWhen}` : "This task has no 'done when' line any more.");
        }
        if (a.unsure !== undefined) {
          if (a.unsure) t.unsure = a.unsure; else delete t.unsure;
          if (live(t)) message(t, "note", by.role, a.unsure ? unsureSays(a.unsure, isAuto(t)) : "What the planner was not sure about is settled: go on as the task says.");
        }
        // The text by anyone; a title alone only from its session, for which it says "I looked". The operator may be fixing a typo.
        if (t.more && (a.text || (a.title && by.task === t.id))) t.more.edited = deps.now();
        save(t, "task.edited", "Edited", by);
        if (a.text || a.doneWhen !== undefined || a.unsure !== undefined) deps.copy?.(t, "brief");
        return { message: `${t.id} changed.`, task: t };
      }
      case "task.attach": {
        if ([a.url, a.card, a.path].filter((x) => x !== undefined).length !== 1) throw new Error("task.attach: give exactly one of 'url', 'card' or 'path'");
        if (a.card !== undefined) return relate(t, need(t.project, a.card), by);
        if (a.path !== undefined) return attachFile(t, a.path, by, a.title);
        if (!/^https?:\/\/\S+$/.test(a.url!)) throw new Error("task.attach: 'url' must be a web address (https://…)");
        if (!attach(t, a.url!, by, a.title)) return { message: `${t.id} already has ${a.url}.`, task: t };
        const also = onAnother(t.project, ticketsIn(a.url!).map((k) => k.url), t);
        return { message: `Attached to ${t.id}: ${a.url}${also ? `. ${also}` : ""}`, task: t };
      }
      case "task.merge": return merge(t, need(t.project, a.into), by);
      case "task.judge": {
        t.difficulty = a.difficulty;
        t.difficultyWhy = a.why;
        const judge = step(t, "judge");
        if (!judge || judge.state === "ok") { save(t, "task.judged", `Judged ${a.difficulty}: ${a.why}`, by); return { message: `${t.id} is ${a.difficulty}.`, task: t }; }
        const as = a.difficulty === "hard" && !t.parent ? "captain" : "crew";
        Object.assign(judge, { state: "ok", at: deps.now() });
        delete judge.reason;
        Object.assign(step(t, "start")!, { state: "running", at: deps.now() });
        step(t, "pickup")!.who = as;
        t.setup!.as = as;
        place(t, as, by);
        save(t, "task.judged", `Judged ${a.difficulty}: ${a.why.replace(/\.+$/, "")}. Starting a ${as}`, by);
        effect("start");
        return { message: `${t.id} is ${a.difficulty}; the daemon starts a ${as} in the tab ${tabFor(t, as)}.`, task: t };
      }
      case "task.start": {
        if (t.stage !== "backlog") throw new Error(`${t.id} is in ${COLUMN_NAME[t.stage]}, not in the backlog`);
        if (inSetup(t)) throw new Error(`${t.id} is being started`);
        return start(t, a.as, by, effects);
      }
      case "task.retry": {
        const failed = t.setup?.steps.find((s) => s.state === "failed");
        if (t.parked && !failed && !t.op?.failed && !failedStep(t)) return { message: `${t.id} is not parked any more: automatic mode goes on with it.`, task: t };
        if (!failed && !t.op?.failed && t.finishing) return again(t, by);
        if (!failed && t.op?.failed) {
          const { what } = t.op;
          if (what === "compact") throw new Error(`a compact that failed is not tried again; the captain of ${t.id} builds with its full context`);
          if (what === "answer") throw new Error(`pick again in the dialog on the card of ${t.id}`);
          if (what === "message") {
            const m = t.messages.filter((x) => x.state === "not-delivered").at(-1);
            if (m) { Object.assign(m, { state: "pending", at: deps.now(), by }); delete m.reason; delete m.settledAt; }
          } else effect(what === "close" ? "close" : "resume");
          save(t, "session.asked", `Trying again: ${opLine(t, what)}`, by);
          if (what === "message") { delete t.op; store.put(t); return { message: `Requested, not done yet: the message to ${holderSays(t)} is queued again.`, task: t }; }
          return { message: `${t.id}: trying again, ${opLine(t, what)}.`, task: t };
        }
        if (!failed) throw new Error(`no step of ${t.id} failed`);
        // A session that never picked the task up is started again; the host reuses one that is there.
        // t94: another card may have taken its place in the stack since.
        if (!t.holder) standOn(t);
        const key: SetupStepKey = failed.key === "pickup" ? "start" : failed.key;
        for (const s of t.setup!.steps) if (s.state === "failed" || s.key === key) { s.state = s.key === key ? "running" : "waiting"; s.at = deps.now(); delete s.reason; }
        t.setup!.by = by;
        // A session that is there may never have seen its brief, or may be well into it.
        if (t.holder && (failed.key === "pickup" || live({ ...t, setup: undefined }))) message(t, "brief", "daemon", `Your task (${t.id}): ${t.title}\n\n${t.text}\n\nIf you have this task already, go on where you are.`);
        save(t, "setup.retried", `Trying again: ${STEP_NAME[key]}`, by);
        effect(key === "judge" ? "judge" : "start");
        return { message: `${t.id}: trying again (${STEP_NAME[key]}).`, task: t };
      }
      case "task.move": return move(t, a.to, by, effects);
      case "task.accept-plan": {
        if (t.stage !== "planning") throw new Error(`${t.id} is in ${COLUMN_NAME[t.stage]}, not in Planning`);
        if (t.setup) throw new Error(`${t.id} is being started`);
        if (byMode(by) && reviewOf(t)?.state !== "passed") throw new Error("its plan was not reviewed");
        t.stage = "progress";
        t.plan = { note: "", at: deps.now(), ...t.plan, acceptedAt: deps.now(), ...(by.via === "patrol" ? { acceptedBy: "patrol" as const } : {}) };
        delete t.question; delete t.more;
        // #1320: a large captain is compacted first; the message waits on the record until that is over.
        const roll = t.holder?.role === "captain" && !reopening() && !!deps.rolls?.(t);
        if (roll) {
          message(t, "plan-accepted", sender(by), buildNow(t, false, by), by);
          t.op = { what: "compact", by, at: deps.now() };
          effects.push({ kind: "compact", project: t.project, task: t.id });
        } else if (by.via !== "tab") tell("plan-accepted", byMode(by) ? `Automatic mode accepted the plan. Start building. ${awayLine(t)}` : `${whoDid(by)} accepted the plan. Start building.`);
        delete t.autoAnswers;
        save(t, "plan.accepted", "Plan accepted", by);
        if (!roll) return { message: `Plan of ${t.id} accepted.`, task: t };
        log(t, "session.asked", `Asked to compact ${holderSays(t)} before it builds`, by);
        const next = by.via === "tab"
          ? "End your turn now: squadrant compacts this session, then tells you to build."
          : "Its captain is compacted first, then told to build.";
        return { message: `Plan of ${t.id} accepted. ${next}`, task: t };
      }
      case "task.revise-plan": {
        if (t.stage !== "planning" || !t.plan) throw new Error(`${t.id} has no plan waiting`);
        delete t.plan; delete t.more;
        tell("plan-revise", `${whoDid(by)} wants the plan changed:\n\n${a.comment}${byMode(by) ? "\n\nChange the plan, or say in it why a finding is wrong, and report it ready again." : ""}`);
        save(t, "plan.revise", `Plan sent back: ${a.comment}`, by);
        return { message: `Plan of ${t.id} sent back.`, task: t };
      }
      case "task.answer": {
        if (!t.question) throw new Error(`${t.id} has no open question`);
        if (a.askedAt !== undefined && a.askedAt !== t.question.askedAt) throw new Error(`${t.id} asks something else by now; read it again`);
        if (byMode(by)) t.autoAnswers = (t.autoAnswers ?? 0) + 1;
        tell("answer", byMode(by) ? `Automatic mode answers for the operator, who is away.\n\nQuestion: ${t.question.text}\n\nAnswer: ${a.text}\n\n${awayLine(t)}`
          : `The operator answered your question.\n\nQuestion: ${t.question.text}\n\nAnswer: ${a.text}`);
        answered(t, a.text, by);
        return { message: `Answer to ${t.id} is on its way.`, task: t };
      }
      case "task.pick": {
        if (!t.holder?.crewTaskId) throw new Error(`only a crew's dialog can be answered from here; use the tab of ${holderSays(t)}`);
        const w = deps.view(t).waiting;
        const open = w?.kind === "dialog" ? w : undefined;
        if ((a.since !== undefined && open?.since !== a.since) || (a.prompt !== undefined && !open?.text.includes(a.prompt))) {
          throw new Error(`that dialog of ${t.id} is no longer the open one${open ? `; open now: "${open.text}"` : ""}. Look at the card again`);
        }
        // The words go along: another dialog can open before the option is typed.
        effects.push({ kind: "pick", project: t.project, task: t.id, option: a.option, ...(open ? { prompt: open.text } : {}) });
        t.op = { what: "answer", by, at: deps.now(), option: a.option };
        save(t, "session.asked", `Asked to pick "${a.option}" in the dialog of ${holderSays(t)}`, by);
        return { message: `Picking "${a.option}"${open ? ` for "${open.text}"` : ""} in the tab of ${holderSays(t)}.`, task: t };
      }
      case "task.done": {
        if (ended) throw new Error(`${t.id} is already ${t.stage}`);
        // t35: the operator has seen it: what was not sure is settled, and what was left out before review runs now.
        if (!byMode(by)) delete t.unsure;
        delete t.more;
        if (t.preLeft && t.finished && !t.finishing && !a.noWorkflow) {
          t.doneWord = { at: deps.now(), by, ...(a.keepSessions ? { keepSessions: true } : {}) };
          through(t);
          store.put(t);
          const now = store.get(t.project, t.id)!;
          if (now.stage === "done") return { message: `${t.id} is done.`, task: now };
          return { message: `Not done yet: ${now.finishing?.only === "left" ? `the steps before review that were left out run first (${now.finishing.steps.map((s) => s.name).join(", ")})` : "the Done workflow runs"}, then Done goes on by itself. It is done when that is through; a step that fails shows on the card.`, task: now };
        }
        // Automatic mode says done only for work that was looked at: one reported before the project had a review gets it now.
        if (byMode(by) && !t.finishing && t.finished?.check?.code !== false && !t.finished?.reviewed) {
          if (!t.finished?.check) throw new Error("its work was reported finished without a check by squadrant");
          t.doneWord = { at: deps.now(), by };
          if (!startPre(t)) { delete t.doneWord; throw new Error("the project's steps before review could not be started"); }
          return { message: `Not done yet: the steps before review of ${t.id} run first, with the review.`, task: t };
        }
        // Done once more on a card whose workflow stopped: go on with it.
        if (t.finishing?.phase === "pre" && !a.noWorkflow) {
          const stuck = failedStep(t);
          if (stuck) throw new Error(`the steps before review of ${t.id} did not pass ("${stuck.name}"). Try them again (task.retry), send it back, or mark it done without the workflow (noWorkflow: true; in the terminal --no-workflow)`);
          // Said early: it is kept, and Done starts when these steps are through. Not a second time (t94).
          t.doneWord = { at: deps.now(), by, ...(t.doneWord?.ran ? { ran: true as const } : {}), ...(a.keepSessions ? { keepSessions: true } : {}) };
          save(t, "workflow.step", "Marked done; Done runs when the steps before review are through", by);
          return { message: `Not done yet: the steps before review of ${t.id} still run. Done goes on by itself when they are through.`, task: t };
        }
        if (t.finishing && !a.noWorkflow) return again(t, by);
        const steps = a.noWorkflow || t.parent || !t.holder || t.finished?.check?.code === false ? undefined : deps.workflow?.(t.project)?.steps;
        if (by.via === "patrol" && !steps?.length) throw new Error("refused: Done merges nothing in this project");
        if (steps?.length) {
          if (!t.finished?.check) throw new Error(`${t.id} ${t.finished ? "was reported finished without a check of its work" : "is not reported finished"}, so its Done workflow does not run. ${t.finished ? "Send it back, so that its session reports finished again" : "Wait for that report"}, or mark it done without the workflow (noWorkflow: true; in the terminal --no-workflow).`);
          t.finishing = { at: deps.now(), by, ...(a.keepSessions ? { keepSessions: true } : {}), steps: steps.map((s) => ({ ...s, state: "waiting" as const })) };
          delete t.question; delete t.gaveUp;
          save(t, "workflow.started", `Marked done; first its workflow runs: ${steps.map((s) => s.name).join(", ")}`, by);
          return { message: `Not done yet: the Done workflow of ${t.id} runs (${steps.map((s) => s.name).join(", ")}). It is done when that is through; a step that fails shows on the card.${openKids(t)}`, task: t };
        }
        const open = endAsDone(t, by, a.keepSessions);
        const tickets = ticketsOf(t).filter((k) => k.state === "open");
        return { message: [`${t.id} is done.`, open.length ? `Still open: ${open.map((c) => `${c.id} ${c.title}`).join(", ")}.` : "", tickets.length ? `Its ticket${tickets.length > 1 ? "s are" : " is"} still open: ${tickets.map((k) => k.url).join(", ")}.` : "", t.pr?.state === "open" ? `Its PR is still open: ${t.pr.url}` : ""].filter(Boolean).join(" "), task: t };
      }
      case "task.drop": {
        if (ended) throw new Error(`${t.id} is already ${t.stage}`);
        const kids = childrenOf(t).filter((k) => !hasEnded(k));
        finish(t, "dropped", by, a.keepSessions, { ended: kids, open: [] });
        for (const c of kids) { c.droppedWith = t.id; finish(c, "dropped", by, a.keepSessions); }
        const on = above(t, store.list(t.project));
        return { message: `${t.id} is dropped. Its branch, its PR and its record stay.${on.length ? ` ${on.map((c) => `${c.id} "${c.title}"`).join(", ")} build${on.length === 1 ? "s" : ""} on its branch and keep${on.length === 1 ? "s" : ""} that work: decide what becomes of ${on.length === 1 ? "it" : "them"}.` : ""}`, task: t };
      }
      case "task.redo": {
        mustRun();
        if (!t.finished && !t.gaveUp && !t.fixing) throw new Error(`${t.id} is not finished`);
        const had = sessionStep(t) ? " The step you were given is off." : t.doneWord ? " Done does not go on by itself any more: the operator looks at it again." : "";
        endRun(t, "the work was sent back");
        settled(t);
        delete t.finished; delete t.gaveUp; delete t.setup;
        t.stage = "progress";
        tell("redo", `${whoDid(by)} looked at the result and wants it done again.${had}${a.comment ? `\n\n${a.comment}` : ""}\n\nWhen this changes what the task is, ${FIRST_EDIT}. Report finished again when it is done.`);
        save(t, "task.redo", a.comment ? `Sent back: ${a.comment}` : "Sent back", by);
        redone(t, "sent back", by, a.comment, true);
        return { message: `${t.id} is sent back.`, task: t };
      }
      case "task.reopen": {
        if (!ended) throw new Error(`${t.id} is not done or dropped`);
        const back = (x: PlannerTask, text: string) => {
          x.stage = "backlog";
          withdraw(x, "the task was reopened");
          delete x.endedAt; delete x.finished; delete x.gaveUp; delete x.closing; delete x.droppedWith; delete x.sessionKept; delete x.beforeDrop; delete x.mergedInto;
          closeAside(x, by);
          if (isAuto(x)) x.parked = { at: deps.now(), reason: "it was reopened by hand", by };
          save(x, "task.reopened", text, by);
        };
        const along = childrenOf(t).filter((c) => c.stage === "dropped" && c.droppedWith === t.id);
        const kept = keepsIt(t);
        back(t, "Reopened in the backlog");
        for (const c of along) back(c, `Reopened in the backlog with ${t.id}`);
        goalBack(t, by);
        redone(t, "reopened", by);
        return { message: `${along.length ? `${t.id} is back in the backlog, and with it ${along.map((c) => c.id).join(", ")}.` : `${t.id} is back in the backlog.`}${kept}`, task: t };
      }
      case "task.undo-drop": {
        if (t.stage !== "dropped" || !t.beforeDrop) throw new Error(`${t.id} has no drop to undo`);
        if (t.droppedWith) throw new Error(`${t.id} was dropped with ${t.droppedWith}; undo that drop`);
        const parent = parentOf(t);
        if (parent?.stage === "dropped") throw new Error(`${parent.id}, the parent of ${t.id}, is dropped; bring that back first`);
        const along = childrenOf(t).filter((c) => c.stage === "dropped" && c.droppedWith === t.id && c.beforeDrop);
        const kept = keepsIt(t);
        for (const c of [t, ...along]) undrop(c, by, effects);
        goalBack(t, by);
        const closed = t.holder && !live(t) ? " Its session is closed; you can resume it." : "";
        return { message: `${t.id} is back in ${COLUMN_NAME[t.stage]}${along.length ? `, and with it ${along.map((c) => c.id).join(", ")}` : ""}.${closed}${kept}`, task: t };
      }
      case "task.resume": {
        if (!t.holder) throw new Error(`${t.id} has no session to resume`);
        // #1311: the light says closed until the session is up, so the running work has to be asked.
        if (compacting(t)) throw new Error(`${t.id} is being compacted before it builds; wait for it. The card shows when it failed.`);
        if (reopening()) throw new Error(`${t.id} is already being resumed, asked ${Math.round((deps.now() - t.op!.at) / 1000)} s ago; wait for it. The card shows when it failed.`);
        if (step(t, "start")?.state === "running") throw new Error(`${t.id} is being started; wait for it`);
        const v = deps.view(t).light;
        if (!["closed", "failed", "stalled"].includes(v)) throw new Error(`the session of ${t.id} is ${v === "none" ? "not started" : "open"}${v === "none" ? "" : ` (${v})`}`);
        if (t.stage === "backlog") standOn(t);
        if (a.message && !itself(t, by)) {
          const began = (by.role === "operator" || by.role === "commander") && givenMore(t, a.message, deps.now(), by);
          message(t, "note", by.role, began ? `${a.message}\n\n${moreSays(t)}` : a.message);
          if (began) t.more!.told = true;
        }
        // Resuming a task that was put aside starts it again.
        if (t.stage === "backlog") { const as = t.holder.role === "session" ? "crew" : t.holder.role; const role = t.holder.role; if (role === "session") t.stage = "progress"; else place(t, as, by); }
        else if (ended) throw new Error(`${t.id} is ${t.stage}; reopen it first`);
        delete t.gaveUp; delete t.setup;
        effect("resume");
        save(t, "session.asked", `Asked to reopen ${holderSays(t)}`, by);
        return { message: `Reopening ${holderSays(t)} with its conversation.`, task: t };
      }
      case "task.close-session": {
        if (!t.holder) throw new Error(`${t.id} has no session`);
        if (ended) {
          if (!isOurs(t.holder)) throw new Error("that session is your own; close it in its tab");
          t.closing = { at: deps.now(), now: true, by };
          store.put(t);
          return { message: `Closing ${holderSays(t)}. It can be reopened.`, task: t };
        }
        effect("close");
        // Its session would be missed, and opened again.
        if (isAuto(t) || t.fault) t.parked = { at: deps.now(), reason: "its session was closed by hand", by };
        save(t, "session.asked", `Asked to close ${holderSays(t)}`, by);
        return { message: `Closing ${holderSays(t)}. It can be resumed.`, task: t };
      }
      case "task.link": {
        // #1310: what was done counts for the goal it was done for.
        if (t.stage === "done") throw new Error(`${t.id} is done and keeps its goal; reopen it first`);
        if (t.parent) throw new Error(`${t.id} is a child task; link its parent ${t.parent}`);
        const was = goalOf(t);
        if (a.goal === (t.goal ?? null)) return { message: was ? `${t.id} already belongs to the goal "${was.text}".` : `${t.id} has no goal.`, task: t };
        const own = a.goal === null ? undefined : goalsFor(t.project).find((x) => x.id === a.goal && isFollowUp(t, x));
        const again = own?.state === "reached";
        const back = own && unmergedOrigin(t);
        if (back) return ontoItsPr(t, back, own, by, effects);
        if (again) openAgain(t.project, own!, `the follow-up ${t.id} "${t.title}" was moved into it`, by);
        const g = a.goal === null ? undefined : openGoal(t.project, a.goal);
        const phase = own && phaseForFollowUp(own);
        const line = (goal: PlannerGoal, what: string) => saveGoal(t.project, goal, "goal.edited", `Task ${what} (${t.id} ${t.title})`, by);
        if (g) t.goal = g.id; else delete t.goal;
        delete t.step; // its phase was one of the goal before
        if (phase) { t.step = String(phase); checkAgain(g!); }
        save(t, "task.linked", g ? `Linked to the goal: ${g.text}` : "Taken off its goal", by);
        if (was) line(was, g ? `moved to ${g.id}` : "taken off");
        if (g) line(g, was ? `moved here from ${was.id}` : "linked");
        return { message: g ? `${t.id} belongs to the goal "${g.text}"${phase ? `, in phase ${phase}` : ""}.${again ? " The goal is open again." : ""}` : `${t.id} has no goal now.`, task: t };
      }
      case "task.due": {
        if (a.due === null) { delete t.due; save(t, "task.due", "Due date removed", by); return { message: `${t.id} has no due date now.`, task: t }; }
        t.due = a.due;
        save(t, "task.due", `Due ${a.due}`, by);
        return { message: `${t.id} is due ${sayDay(a.due, dayOf(deps.now()))}.`, task: t };
      }
      case "task.park": {
        if (ended) throw new Error(`${t.id} is ${t.stage}`);
        t.parked = { at: deps.now(), reason: a.reason, by };
        const stopped = t.finishing?.steps.find((s) => s.state === "failed");
        save(t, "task.parked", `Parked: ${a.reason}`, by, undefined, stopped && { step: stopped.name });
        return { message: `${t.id} is parked: automatic mode leaves it alone until the operator does something with it.`, task: t };
      }
      case "task.tell": {
        if (!t.holder || !live(t)) throw new Error(`the session of ${t.id} is not open; resume it with the message instead (task.resume)`);
        const began = givenMore(t, a.text, deps.now(), by);
        message(t, "note", by.role === "commander" ? "commander" : "operator", began ? `${a.text}\n\n${moreSays(t)}` : a.text, by);
        if (began) t.more!.told = true;
        save(t, "session.asked", `Told ${holderSays(t)}: ${a.text}`, by);
        return { message: `${t.id}: the message is on its way to ${holderSays(t)}.`, task: t };
      }
      case "report.decided": {
        (t.decided ??= []).push({ at: deps.now(), choice: a.choice, picked: a.picked, why: a.why, ...(a.undo ? { undo: a.undo } : {}) });
        save(t, "report.decided", `Decided for the operator: ${a.choice.replace(/[.?!]+$/, "")}. Picked: ${a.picked}`, by);
        return { message: "Recorded. The operator sees it on the card and in the report. Go on.", task: t };
      }
      case "report.plan-ready": {
        mustRun();
        if (t.finishing) throw new Error(`${t.id} ${t.finishing.phase === "pre" ? "was reported finished and its steps before review are" : "was marked done and its Done workflow is"} not through; a plan comes after it is sent back`);
        if (!t.fault && (a.safe || a.danger)) throw new Error("'safe' and 'danger' are only for a card that Patrol made for a fault");
        if (t.fault) causeFirst(t);
        if (t.fault && !a.safe === !a.danger) throw new Error("say if the fix is safe: pass exactly one of 'safe' or 'danger', with the reason. One hit on the dangerous list is enough for 'danger'; it is in the text of your card");
        t.stage = "planning";
        t.plan = { note: a.note, ...(a.safe ? { safe: a.safe } : {}), ...(a.danger ? { danger: a.danger } : {}), ...(a.path ? { path: a.path } : {}), ...(a.proto ? { proto: a.proto } : {}), ...(a.handoff ? { handoff: a.handoff } : {}), at: deps.now() };
        delete t.question; delete t.more; // the plan is what it wants from the operator now
        if (t.fault && a.danger) t.fault.called ??= `dangerous, ${a.danger}`;
        save(t, "plan.ready", `Plan ready: ${a.note}`, by);
        if (t.fault && !t.fault.yours && a.safe) return { message: "Recorded. Patrol accepts a safe plan by itself; end your turn, you are told to build.", task: t };
        return { message: "Recorded. The operator sees that the plan waits; go on when the operator accepts it in this tab.", task: t };
      }
      case "report.no-plan": {
        const no = (why: string): never => { throw new Error(`refused: ${why}. Report a plan instead (report.plan-ready)`); };
        if (t.holder?.role !== "captain" || t.holder.startedBy.role !== "session") no(`only the captain of a session the operator opened builds ${t.id} without a plan`);
        if (t.fault) no(`Patrol made ${t.id}, and its plan carries the verdict`);
        if (isAuto(t)) no(`automatic mode decides for ${t.id}, and it needs a plan`);
        if (t.stage !== "planning") throw new Error(`${t.id} is in ${COLUMN_NAME[t.stage]}, not in Planning`);
        if (t.plan) throw new Error(`a plan of ${t.id} waits for the operator; their answer counts`);
        if (store.events(t.project, { task: t.id }).filter((e) => ABOUT_PLAN.has(e.kind)).at(-1)?.kind === "plan.revise") no(`the operator sent the plan of ${t.id} back and waits for a changed one`);
        t.stage = "progress";
        t.plan = { note: "", skipped: a.why, at: deps.now(), acceptedAt: deps.now() };
        save(t, "plan.skipped", `Builds without a plan: ${a.why}`, by);
        return { message: "Recorded. The operator sees on the card that there is no plan, and why. Build it now. If it turns out to be more than one clear change, stop and report a plan (report.plan-ready).", task: t };
      }
      case "report.ask": {
        mustRun();
        t.question = { text: a.question, askedAt: deps.now(), for: reportsTo(t), ...(a.mustWait ? { mustWait: true as const } : {}) };
        save(t, "question.asked", `Asks: ${a.question}`, by);
        deps.copy?.(t, "message", { from: holderSays(t), text: `Question: ${a.question}` });
        return { message: "Recorded. The operator answers in this tab.", task: t };
      }
      case "report.pass-up": {
        if (!t.question) throw new Error(`${t.id} has no open question`);
        Object.assign(t.question, { for: "operator", passedUpAt: deps.now(), ...(a.note ? { note: a.note } : {}) });
        save(t, "question.passed-up", `Passed up to the operator: ${t.question.text}`, by);
        return { message: "The operator sees the question now. Ask it in your tab too; when the operator answers you, send the answer to the crew.", task: t };
      }
      case "report.finished": {
        mustRun();
        if (busyRun(t)) runs(t);
        if (t.fault) causeFirst(t);
        if (t.fault && given?.code && !t.plan?.acceptedAt) throw new Error(`nothing is built for a fault before its plan is accepted: report the plan of ${t.id} ready first (report.plan-ready with 'safe' or 'danger')`);
        if (given) t.checked = given;
        finished(t, a.note, by, a.report, a.pr);
        const c = t.finished?.check;
        if (t.finishing?.phase === "pre") return { message: `Recorded. The work passed the local gate; now the project's steps before review run (${t.finishing.steps.map((s) => s.name).join(", ")}). The operator is asked when they are through. If one fails you are told, and you solve it.`, task: t };
        if (t.finishing || t.stage === "done") return { message: "Recorded. Done goes on, as the operator said before.", task: t };
        return { message: `Recorded. The operator decides if it is done.${c && !c.code ? ` No commits of its own were found in ${c.cwd}, so it counts as work without code. If there is code in another worktree, report again with 'worktree'.${c.left ? ` The card shows what lies there (${c.left.says}) and what you said about it.` : ""}` : ""}`, task: t };
      }
      case "report.step-done": case "report.step-failed": {
        const s = sessionStep(t);
        if (!s) throw new Error(`${t.id} has no step of a Done workflow that waits for its session`);
        delete t.question;
        if (a.type === "report.step-done") { stepReported(t, s, a.note, by); return { message: "Recorded. squadrant checks the result and goes on with Done.", task: t }; }
        stepFailed(t, s, a.reason, by, { stay: true });
        return { message: "Recorded. The operator decides what happens next.", task: t };
      }
      case "report.gave-up": {
        mustRun();
        endRun(t, "its session gave up");
        settled(t);
        t.gaveUp = { reason: a.reason, at: deps.now(), for: reportsTo(t) };
        delete t.question;
        save(t, "report.gave-up", `Gave up: ${a.reason}`, by);
        return { message: "Recorded. The operator decides what happens next.", task: t };
      }
    }
  }

  const causeFirst = (t: PlannerTask): void => {
    if (!t.fault!.cause) throw new Error(`report the cause first: squadrant patrol cause ${t.fault!.id} --is <found|not-found|not-ours|no-fault|fixed-already> --title "<one line>" --file <text>`);
  };

  /** Done, with the children that are finished; the ones that are not are returned. */
  function endAsDone(t: PlannerTask, by: PlannerActor, keep?: boolean): PlannerTask[] {
    const kids = childrenOf(t).filter((c) => !hasEnded(c));
    const open = kids.filter((k) => !k.finished);
    finish(t, "done", by, keep, { ended: kids.filter((k) => k.finished), open });
    for (const c of kids.filter((k) => k.finished)) finish(c, "done", by, keep);
    for (const c of open) orphan(c);
    return open;
  }

  // ── what Done runs ─────────────────────────────────────────────────────────

  /** " Still open: …" for the reply; those children stay when the parent is done. */
  const openKids = (t: PlannerTask) => { const l = childrenOf(t).filter((c) => !hasEnded(c) && !c.finished); return l.length ? ` Still open: ${l.map((c) => `${c.id} ${c.title}`).join(", ")}.` : ""; };

  function again(t: PlannerTask, by: PlannerActor): PlannerReply {
    const run = t.finishing!;
    const i = run.steps.findIndex((x) => x.state === "failed");
    if (i < 0) throw new Error(`the Done workflow of ${t.id} runs already`);
    // The operator may have corrected the file: what is not done yet is read again, when what is done is still its beginning.
    // Never a step the file does not have any more.
    const pre = run.phase === "pre";
    const now = (pre ? preSteps(t.project, run.only) : deps.workflow?.(t.project)?.steps) ?? [];
    const plain = "mark it done without the workflow (noWorkflow: true; in the terminal --no-workflow), or send it back";
    if (!now.length) throw new Error(`the project has no ${pre ? "steps before review" : "Done steps"} any more. To end this one, ${plain}`);
    if (!run.steps.slice(0, i).every((x, n) => x.name === now[n]?.name)) throw new Error(`the steps that are done (${run.steps.slice(0, i).map((x) => x.name).join(", ")}) are not the first ones in done.yaml any more, so it is not clear where to go on. Put them back, ${plain}`);
    const { name, reason } = run.steps[i];
    delete t.more;
    run.steps = [...run.steps.slice(0, i), ...now.slice(i).map((x) => ({ ...x, state: "waiting" as const, ...(x.name === name && reason ? { reason } : {}) }))];
    const s = run.steps[i];
    if (!s) { save(t, "workflow.step", `${name} was taken out of done.yaml; nothing is left to run`, by); return { message: `${t.id}: no step is left; ${pre ? "it is through" : "it is done now"}.`, task: t }; }
    // The reason stays for a session that gets the step again.
    s.state = "waiting"; delete s.reported;
    save(t, "workflow.step", `Trying again: ${s.name}`, by);
    return { message: `${t.id}: trying again, "${s.name}".`, task: t };
  }
  function stepReported(t: PlannerTask, s: PlannerRunStep, note: string, by: PlannerActor): void {
    s.reported = true;
    save(t, "workflow.step", `${s.name}: ${note}`, by);
  }
  /**
   * A step did not pass. Its session is told and solves it, the card is at work again; the operator hears of it only
   * when the session said so itself, when there is nobody to tell, or after FIX_TRIES failures in a row. Then its
   * session is told to explain it to them and to change nothing (t65).
   */
  function stepFailed(t: PlannerTask, s: PlannerRunStep, reason: string, by: PlannerActor, o: { stay?: boolean; files?: string[]; log?: string; happened?: Happened } = {}): void {
    const n = (t.fixing?.n ?? 0) + 1;
    if (!o.stay && t.holder && n <= FIX_TRIES) { sendBack(t, t.finishing!.phase ?? "done", s.name, reason, o); return; }
    Object.assign(s, { state: "failed", reason, at: deps.now() });
    delete s.proc;
    if (t.fixing && !o.stay) t.fixing.n = n;
    stops(t, s, reason, o);
    save(t, "workflow.failed", `${s.name} failed: ${reason}`, by, undefined, { step: s.name, ...o.happened });
  }
  /** The step stays failed. Past the limit its session explains it to the operator. `whole`: the reason as it gets it. */
  function stops(t: PlannerTask, s: PlannerRunStep, whole: string, o: { stay?: boolean; log?: string } = {}): void {
    stepOff(t, "the step failed");
    // Patrol sends the first attempt at a fault back itself.
    const over = o.stay || (t.fault && !t.fault.yours && t.fault.attempt < 2 && t.finishing?.phase === "pre") ? undefined : overLimit(t);
    if (over && t.holder) message(t, "redo", "daemon", [
      `A step for ${t.id} failed: "${s.name}". ${s.blockers ? over.failure : `This is the ${over.failure}`}. It needs the operator's check.`,
      whole,
      ...(o.log ? [`All it printed: ${o.log}`] : []),
      `Change no code now. Explain to the operator in this tab what failed and why it keeps failing, say what you recommend, and name the choices: ${over.choices}. Then end your turn and wait for the answer.`,
      `When they have answered here, write their decision on the card (task.edit: title and text${s.review ? "; for \"let this finding pass\" write which finding stays and that they decided it, as the next review follows the card" : ""}), do what they said and report finished again. The count then starts again.`,
    ].join("\n\n"));
  }
  const PHASE_SAYS = { pre: "Before review", done: "Done", review: "While it waited for you" } as const;
  function sendBack(t: PlannerTask, phase: NonNullable<PlannerTask["fixing"]>["phase"], step: string, reason: string, o: { files?: string[]; log?: string; happened?: Happened; /** What a review found: it counts for itself. */ round?: { r: Round; file?: string; also?: string }; /** t94: nothing failed: what it builds on changed. `done`: it was done already. */ below?: { done: boolean } } = {}): void {
    const run = t.finishing;
    const n = (t.fixing?.n ?? 0) + (o.round || o.below ? 0 : 1);
    // The operator's word stays: they are not asked again for what they already said.
    // Patrol's does not: it looks at the changed work again.
    if (run && !run.phase && run.by.via !== "patrol") t.doneWord = { at: run.at, by: run.by, ...(run.keepSessions ? { keepSessions: true } : {}) };
    t.fixing = { phase, step, reason, at: deps.now(), n, ...(o.files?.length ? { files: o.files } : {}), ...(o.round ? { review: true as const } : {}), ...(o.below ? { below: true as const } : {}) };
    endRun(t, o.below ? "what it builds on changed" : "a step failed");
    delete t.finished;
    t.stage = "progress";
    const goesOn = t.doneWord ? ` The ${byMode(t.doneWord.by) ? "" : "operator's "}"done" stands: when the steps passed, ${t.doneWord.ran ? "it is done again by itself, and the steps of Done do not run a second time" : "Done goes on by itself"}. Do not ask for it again.` : "";
    if (o.round) {
      const { r, file, also } = o.round;
      message(t, "redo", "daemon", [
        `Your work on ${t.id} passed the local gate. Then the review that runs before the operator is asked found something to solve ("${step}").`,
        listSays(r.back),
        ...(also ? [also] : []),
        ...(file ? [`All that this review said, also what needs nothing from you: ${file}`] : []),
        `Solve these in your worktree, in every place they name, then report finished again: the work is checked again and the steps run from the start. The next review checks each of them. One that is wrong or should stay: change nothing for it and write the reason on the card (task.edit); the next review reads it. A blocker passes that way only when the operator said something on this card. If you cannot solve it, ask (report.ask) or give up (report.gave-up) with the reason.${goesOn}`,
        `This was review ${r.rounds.loop} of at most ${MAX_ROUNDS}. You get ${FINDING_TRIES} tries for each finding; after that a bug becomes a card of its own, and a blocker waits for the operator.`,
      ].join("\n\n"));
      save(t, "workflow.sent-back", `${roundSays(r)}. ${holderSays(t)} was told`, DAEMON, undefined, o.happened);
      if (!t.more && !(t.op && !t.op.failed) && deps.rolls?.(t)) { compactFirst(t, "findings"); store.put(t); }
      return;
    }
    if (o.below) {
      message(t, "redo", "daemon", [
        `${t.id} ${o.below.done ? "was done" : "was waiting for the operator"}, and ${step}.`, reason,
        `Do it in your worktree, run verify again, and report finished again: the work is checked again and the steps run from the start. The review reads only what changed. When what you take in changes nothing you tested, say so in the report. If you cannot solve it, ask (report.ask) or give up (report.gave-up) with the reason.${goesOn}`,
      ].join("\n\n"));
      save(t, "workflow.sent-back", `Back at work: ${step}. ${holderSays(t)} was told`, DAEMON);
      return;
    }
    message(t, "redo", "daemon", [
      { pre: `Your work on ${t.id} passed the local gate. Then a step that runs before the operator is asked failed: "${step}".`,
        done: `${whoDid(t.doneWord?.by ?? run?.by ?? DAEMON)} marked ${t.id} done, and a step of its Done workflow failed: "${step}".`,
        review: `${t.id} was waiting for the operator, and then: ${step}.` }[phase],
      reason,
      ...(o.log ? [`All it printed: ${o.log}`] : []),
      `Solve it in your worktree, then report finished again: the work is checked again and the steps run from the start. If nothing has to change on your side (an outage, for example), just report again. If you cannot solve it, ask (report.ask) or give up (report.gave-up) with the reason.${goesOn}`,
      `This is failure ${n} in a row. You solve up to ${FIX_TRIES}; after that the operator decides.`,
    ].join("\n\n"));
    save(t, "workflow.sent-back", `${PHASE_SAYS[phase]}: ${step} failed: ${reason.replace(/\.+$/, "")}. ${holderSays(t)} was told (failure ${n} of ${FIX_TRIES})`, DAEMON, undefined, o.happened);
  }
  /**
   * t86: what the work went on without gets a card in the backlog, for the operator to judge. A finding and its other
   * places have one cause, so they share one, as long as nobody started it. It is not linked to the goal: that would
   * keep the goal open.
   */
  function fileFollowUps(t: PlannerTask, r: Round, file?: string): void {
    const { findings } = r.rounds;
    for (const f of r.follow) {
      const cause = rootOf(r.rounds, f).id;
      const had = findings.filter((x) => x !== f && x.card && rootOf(r.rounds, x).id === cause).map((x) => store.get(t.project, x.card!)).filter((c) => c?.stage === "backlog" && !c.setup).at(-1);
      const text = `${followUpText(r.rounds, f)}${file ? `\n\nThe whole review: ${file}` : ""}`;
      if (had) {
        f.card = had.id;
        had.text += `\n\n---\n\n${text}`;
        save(had, "task.edited", `One more place, from review ${r.rounds.n} of ${t.id}`, DAEMON);
        deps.copy?.(had, "brief");
        continue;
      }
      const goal = goalOf(t), files = filesOf(f);
      // Whether two cards mean the same is for a person: named, never merged.
      const like = store.list(t.project).filter((c) => c.id !== t.id && !hasEnded(c) && files.some((p) => `${c.title}\n${c.text}`.includes(p))).slice(0, 5);
      const c = blank(t.project, followUpTitle(t.id, f), [
        `The reviews of ${t.id} "${t.title}" left this open, and that work went on without it.`, text,
        ...(goal ? [`${t.id} belonged to the goal ${goal.id} "${goal.text}" then. This card is a follow-up of it: it holds nothing up and never starts by itself. The operator leaves it, moves it into the goal or drops it.`] : []),
        ...(like.length ? [`Look first: these open cards name the same file and could be the same work.\n${like.map((x) => `- ${x.id} "${x.title}"`).join("\n")}`] : []),
      ].join("\n\n"), DAEMON);
      f.card = c.id;
      c.followUp = { of: t.id, ...(goal ? { goal: goal.id } : {}) };
      c.related = [t.id];
      (t.related ??= []).push(c.id);
      save(c, "task.created", `Created: ${c.title} (left open by review ${r.rounds.n} of ${t.id})`, DAEMON);
      deps.copy?.(c, "brief");
    }
  }
  /** When the operator last said or did something on this card. */
  const operatorAt = (t: PlannerTask): number => Math.max(t.operatorPrompt?.at ?? 0, ...store.events(t.project, { task: t.id }).filter((e) => e.by.role === "operator").map((e) => e.at));
  const waitingSteps = (steps: PlannerWorkflowStep[]) => steps.map((s) => ({ ...s, state: "waiting" as const }));
  /** t35: all steps before review; for an unsure card only the review, and later the ones that were left out. */
  const preSteps = (project: string, only?: PlannerRun["only"]) => deps.workflow?.(project)?.pre?.filter((s) => !only || !!s.review === (only === "review"));
  /** The operator said done on an unsure card: what was left out runs before Done. False: nothing was. */
  function startLeft(t: PlannerTask): boolean {
    delete t.preLeft;
    let pre: PlannerWorkflowStep[] | undefined;
    try { pre = preSteps(t.project, "left"); } catch { /* harmless: the board says that done.yaml cannot be read */ return false; }
    if (!pre?.length || !t.holder) return false;
    t.finishing = { at: deps.now(), by: DAEMON, phase: "pre", only: "left", steps: waitingSteps(pre) };
    save(t, "workflow.started", `Before Done, what was left out before review: ${pre.map((s) => s.name).join(", ")}`, DAEMON);
    return true;
  }
  /** The work passed the local gate: the project's steps before review start. False: there are none for this work. */
  function startPre(t: PlannerTask): boolean {
    const f = t.finished!;
    // Not for a captain's crew, whose work goes to its captain, and not for work without code.
    if (f.for !== "operator" || !f.check?.code || !t.holder) return false;
    let pre: PlannerWorkflowStep[] | undefined, all: PlannerWorkflowStep[] | undefined;
    const only = localOnly(t) ? "review" as const : undefined;
    // A file that cannot be read stops Done, not the report; the board says why.
    try { all = deps.workflow?.(t.project)?.pre; pre = preSteps(t.project, only); } catch { /* harmless: the board says that done.yaml cannot be read */ return false; }
    // t35: an unsure card stays on the machine; the other steps wait for the operator's word.
    if (only && (all?.length ?? 0) > (pre?.length ?? 0)) t.preLeft = true; else delete t.preLeft;
    if (!pre?.length) return false;
    t.finishing = { at: deps.now(), by: DAEMON, phase: "pre", ...(only ? { only } : {}), steps: waitingSteps(pre) };
    save(t, "workflow.started", `Before review: ${pre.map((s) => s.name).join(", ")}`, DAEMON);
    return true;
  }
  /** Nothing is left to run before review: the operator is asked now, or the "done" they already said goes on. */
  function through(t: PlannerTask): void {
    const word = t.doneWord;
    roundsAgain(t);
    if (word && t.preLeft && startLeft(t)) return;
    delete t.doneWord;
    // Patrol says done again after each time its Done failed: those failures are in a row, or it would go round for ever.
    if (!word) { if (!(t.fault && t.fixing?.phase === "done")) delete t.fixing; return; }
    // t94: what Done does was done; only its branch had to take something in.
    if (word.ran) { endAsDone(t, word.by, word.keepSessions); return; }
    let steps: PlannerWorkflowStep[] = [];
    // With a file that cannot be used any more the operator is asked again.
    try { steps = deps.workflow?.(t.project)?.steps ?? []; } catch { /* harmless: the board says that done.yaml cannot be read */ delete t.fixing; return; }
    if (!steps.length) { endAsDone(t, word.by, word.keepSessions); return; }
    t.finishing = { at: deps.now(), by: word.by, ...(word.keepSessions ? { keepSessions: true } : {}), steps: waitingSteps(steps) };
    save(t, "workflow.started", `Done goes on, as it was said before: ${steps.map((s) => s.name).join(", ")}`, word.by);
  }

  function finished(t: PlannerTask, note: string, by: PlannerActor, report?: string, pr?: string, at = deps.now()): void {
    delete t.setup; // it is clearly up, whatever a step said
    // t65: the operator answered at the stop, so its session gets its tries again.
    if (t.more && overLimit(t)) { delete t.fixing; roundsAgain(t); }
    delete t.gate; delete t.more;
    endRun(t, "the work was reported finished again");
    t.finished = { note, ...(report ? { report } : {}), at, for: reportsTo(t), ...(t.checked ? { check: t.checked } : {}) };
    if (t.fault) t.fault.fix ??= note;
    const c = t.finished.check;
    if (c?.prText) c.prText = deps.keepText?.(t, c.prText) ?? c.prText;
    delete t.checked;
    if (pr) setPr(t, pr);
    delete t.question; delete t.gaveUp; delete t.autoAnswers;
    save(t, "report.finished", `Finished: ${note}`, by, at);
    liveAgain(t);
    deps.copy?.(t, "result");
    if (!startPre(t)) { through(t); store.put(t); }
  }
  /** t67: the live check of a goal reported again: a goal check that was asked before it does not know the new result. */
  function liveAgain(t: PlannerTask): void {
    const g = t.checksGoal ? goalsFor(t.project).find((x) => x.id === t.goal) : undefined;
    if (!g?.run || (!g.run.checkAsked && !g.run.check)) return;
    checkAgain(g);
    saveGoal(t.project, g, "goal.live-check", `${t.id} checked it live again: the goal check is asked again`, AUTOMATIC);
  }
  function setPr(t: PlannerTask, url: string): void {
    if (t.pr?.url === url) return;
    const n = /\/pull\/(\d+)/.exec(url)?.[1];
    t.pr = { url, ...(n ? { number: Number(n) } : {}), state: "open", at: deps.now() };
  }

  /** Put a link on the card; false when it is there already. The first pull request is the card's PR. */
  function attach(t: PlannerTask, url: string, by: PlannerActor, title?: string): boolean {
    if (t.pr?.url === url || t.links?.some((l) => l.url === url)) return false;
    if (!t.pr && /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(url)) {
      setPr(t, url);
      save(t, "pr.open", `PR open: ${url}`, by);
      return true;
    }
    (t.links ??= []).push({ url, ...(title ? { title } : {}), at: deps.now() });
    save(t, "task.attached", `Attached ${title ? `${title}: ` : ""}${url}`, by);
    return true;
  }

  /** A file or folder on this machine; false message when it is there already. */
  function attachFile(t: PlannerTask, given: string, by: PlannerActor, title?: string): PlannerReply {
    if (!isAbsolute(given)) throw new Error("task.attach: 'path' must be absolute");
    const path = resolve(given);
    if (!existsSync(path)) throw new Error(`task.attach: ${path} is not there`);
    if (t.files?.some((f) => f.path === path)) return { message: `${t.id} already has ${path}.`, task: t };
    (t.files ??= []).push({ path, ...(title ? { title } : {}), at: deps.now() });
    save(t, "task.attached", `Attached ${title ? `${title}: ` : ""}${path}`, by);
    return { message: `Attached to ${t.id}: ${path}`, task: t };
  }

  /** Both records hold the link; the sessions at work on both hear of the other card. */
  function relate(t: PlannerTask, other: PlannerTask, by: PlannerActor): PlannerReply {
    if (other.id === t.id) throw new Error(`task.attach: ${t.id} cannot be related to itself`);
    if (t.related?.includes(other.id)) return { message: `${t.id} and ${other.id} are related already.`, task: t };
    for (const [a, b] of [[t, other], [other, t]]) (a.related ??= []).push(b.id);
    for (const [a, b] of [[t, other], [other, t]]) {
      if (atWork(a) && !itself(a, by)) message(a, "note", "daemon", relatedLine(b));
      save(a, "task.attached", `Related to ${b.id} "${b.title}"`, by);
    }
    return { message: `${t.id} and ${other.id} are related now. ${relatedLine(other)}`, task: t };
  }

  /** t94: the card that a follow-up came from, while its pull request is not merged: the fix belongs there. A defect that the live check of the goal found belongs to no single one. */
  function unmergedOrigin(t: PlannerTask): PlannerTask | undefined {
    const f = followUpOf(t, store.list(t.project)), of = f && !f.live && stacks(t.project) ? store.get(t.project, f.of) : undefined;
    return of && !of.parent && of.stage !== "dropped" && of.holder && of.pr?.state === "open" ? of : undefined;
  }
  /** t94: "Move in" of such a follow-up: its card goes back to work with it, and those above it take the fix in when it passed. */
  function ontoItsPr(t: PlannerTask, of: PlannerTask, g: PlannerGoal, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    if (of.finishing && !failedStep(of)) throw new Error(`the ${of.finishing.phase === "pre" ? "steps before review" : "Done workflow"} of ${of.id} run, and the fix goes on its pull request; try again when they are through`);
    if (inSetup(t) || t.stage !== "backlog") throw new Error(`${t.id} was started already; put it back in the backlog first`);
    if ((of.closing && !of.closing.failed) || (of.op?.what === "close" && !of.op.failed)) throw new Error(`the session of ${of.id} is being closed; try again in a moment`);
    // A plan that waits for the operator goes on waiting, with the follow-up in the text.
    const plans = of.stage === "planning" && !of.finished && !of.gaveUp;
    // Every refusal comes before the first change.
    const { finished: _f, finishing: _r, ...work } = of;
    mergeable(t, { ...work, stage: hasEnded(of) ? "progress" : of.stage }, by);
    if (g.state === "reached") openAgain(t.project, g, `the follow-up ${t.id} "${t.title}" was moved into it`, by);
    checkAgain(g);
    store.putGoal(g);
    if (of.stage !== "backlog" && !plans) {
      const was = hasEnded(of) ? "done" : "finished";
      endRun(of, "it got a follow-up");
      settled(of);
      delete of.finished; delete of.gaveUp; delete of.endedAt; delete of.closing; delete of.sessionKept;
      of.stage = "progress";
      save(of, was === "done" ? "task.reopened" : "task.redo", `Back at work for its follow-up ${t.id} "${t.title}"`, by);
    }
    merge(t, of, by, { quiet: true });
    const now = need(of.project, of.id);
    if (now.stage !== "backlog") {
      message(now, "redo", sender(by), `${whoDid(by)} moved the follow-up ${t.id} "${t.title}" into the goal. The pull request of your card ${of.id} is not merged yet, so the fix goes there: it is in the text of your card now.\n\n${t.text}\n\nDo it on the same branch and report finished again.`, by);
      if (["closed", "failed"].includes(deps.view(now).light) && !(now.op && !now.op.failed)) {
        now.op = { what: "reopen", by, at: deps.now(), before: { ...now.holder! } };
        effects.push({ kind: "resume", project: now.project, task: now.id });
      }
      store.put(now);
    }
    const on = above(now, store.list(now.project));
    return { message: `${t.id} goes onto the pull request it belongs to: it is merged into ${of.id} "${of.title}", which is ${now.stage === "backlog" ? "in the backlog" : plans ? "in Planning" : "at work again"}.${on.length ? ` ${on.map((c) => c.id).join(", ")} above it take${on.length === 1 ? "s" : ""} the fix in after that.` : ""}`, task: now };
  }

  /** A card that comes back from a merge leaves what it gave. */
  const keepsIt = (t: PlannerTask) => (t.mergedInto ? ` ${t.mergedInto} keeps what it got from it.` : "");
  /** Throws why two cards cannot become one now. */
  function mergeable(from: PlannerTask, into: PlannerTask, by: PlannerActor): void {
    const no = (why: string): never => { throw new Error(`task.merge: ${why}`); };
    if (from.id === into.id) no(`${from.id} cannot be merged with itself`);
    if (from.parent !== into.parent) no(`${from.id} and ${into.id} are not on the same level: both have to be cards without a parent, or children of the same one`);
    const over = [from, into].find(hasEnded);
    if (over) no(`${over.id} is ${over.stage}; reopen it first`);
    const busy = [from, into].find(inSetup);
    if (busy) no(`${busy.id} is being started; try again when it is up`);
    if (from.stage !== "backlog") no(`${from.id} was started. Merge the other way round (${into.id} into ${from.id}), or put ${from.id} back in the backlog first`);
    const kids = childrenOf(from).filter((c) => !hasEnded(c));
    if (kids.length) no(`${from.id} has open child tasks: ${kids.map((c) => `${c.id} "${c.title}"`).join(", ")}. Merge the other way round, or end them first`);
    if (into.finishing && !failedStep(into)) no(`the ${into.finishing.phase === "pre" ? "steps before review" : "Done workflow"} of ${into.id} run; try again when they are through, or send it back first`);
    if (into.finished && by.role === "captain") no(`${into.id} is finished; send it back first (task.redo)`);
  }
  /** #1327: two cards about the same work become one. `from` is dropped as it is; everything it had is on `into` after this. */
  function merge(from: PlannerTask, into: PlannerTask, by: PlannerActor, o: { /** The caller tells the session. */ quiet?: boolean } = {}): PlannerReply {
    mergeable(from, into, by);

    const at = deps.now();
    const joined = (a: string | undefined, b: string | undefined) => (a && b && a.trim() !== b.trim() ? `${a}\n\nFrom ${from.id}: ${b}` : a ?? b);
    const added = `Merged from ${from.id} "${from.title}" (${dayOf(at)}):\n\n${from.text}`;
    into.text = `${into.text}\n\n${added}`;
    const link = (url: string, title?: string, when = at) => { if (into.pr?.url !== url && !into.links?.some((l) => l.url === url)) (into.links ??= []).push({ url, ...(title ? { title } : {}), at: when }); };
    const file = (path: string, title?: string, when = at) => { if (!into.files?.some((f) => f.path === path)) (into.files ??= []).push({ path, ...(title ? { title } : {}), at: when }); };
    for (const l of from.links ?? []) link(l.url, l.title, l.at);
    for (const f of from.files ?? []) file(f.path, f.title, f.at);
    // Not its own: they say what the other card came to.
    if (from.pr) link(from.pr.url, `PR of ${from.id}`);
    for (const [what, p] of [["Plan", from.plan?.path], ["Prototype", from.plan?.proto]] as const) {
      if (p && /^https?:/.test(p)) link(p, `${what} of ${from.id}`); else if (p) file(resolve(from.holder?.cwd ?? "/", p), `${what} of ${from.id}`);
    }
    if (from.ticketState) into.ticketState = { ...from.ticketState, ...into.ticketState };
    for (const id of from.related ?? []) {
      const o = store.get(from.project, id);
      if (!o || id === into.id || into.related?.includes(id)) continue;
      (into.related ??= []).push(id);
      (o.related ??= []).push(into.id);
      store.put(o);
    }
    const doneWhen = joined(into.doneWhen, from.doneWhen);
    if (doneWhen) into.doneWhen = doneWhen;
    const unsure = from.unsure;
    if (unsure) into.unsure = into.unsure ? { why: joined(into.unsure.why, unsure.why)!, reading: joined(into.unsure.reading, unsure.reading)! } : unsure;
    if (from.due && (!into.due || from.due < into.due)) into.due = from.due;
    if (from.difficulty === "hard" && into.difficulty !== "hard") { into.difficulty = "hard"; if (from.difficultyWhy) into.difficultyWhy = from.difficultyWhy; }
    const goal = goalOf(from);
    const other = !into.parent && goal && into.goal && into.goal !== goal.id ? ` It keeps its own goal; ${from.id} belonged to "${goal.text}".` : "";
    const joins = !into.parent && !into.goal && goal?.state === "open" ? goal : undefined;
    if (joins) { into.goal = joins.id; if (from.step) into.step = from.step; }
    // t87: it takes the place of the follow-up; one with a goal of its own is decided, and the card it came from is none of itself.
    const cards = store.list(from.project);
    const left = !into.goal && !from.goal && !followUpOf(into, cards) ? followUpOf(from, cards) : undefined;
    if (left && left.of !== into.id) into.followUp = { of: left.of, ...(left.goal ? { goal: left.goal } : {}) };

    let told = "";
    if (o.quiet) { /* said by the caller */ } else if (atWork(into) && !itself(into, by)) {
      const says = [`${from.id} "${from.title}" was merged into your task ${into.id}: what follows belongs to it now, and is in its text already. Its links and files are on your card.`, added, ...(from.doneWhen ? [`Done when: ${from.doneWhen}`] : []), ...(unsure ? [unsureSays(unsure, isAuto(into))] : [])].join("\n\n");
      const began = by.role !== "captain" && givenMore(into, `${from.id} "${from.title}" was merged into it`, at, by, "");
      if (into.more) into.more.edited = at; // the merge brought its text up to date
      message(into, "note", sender(by), began ? `${says}\n\n${moreSays(into)}` : says);
      if (began) into.more!.told = true;
      told = " Its session gets the added text.";
    } else if (into.stage !== "backlog" && !itself(into, by)) told = " Its session is not open and has not heard of it: resume it, or send the work back.";
    save(into, "task.merged", `${from.id} "${from.title}" was merged into it`, by);
    if (joins) saveGoal(into.project, joins, "goal.edited", `Task linked (${into.id} ${into.title})`, by);
    deps.copy?.(into, "brief");
    from.mergedInto = into.id;
    finish(from, "dropped", by);
    return { message: `${from.id} is merged into ${into.id} "${into.title}": its text, links and files are there.${other}${told} ${from.id} is dropped and its record stays as it is; reopen it to bring it back.`, task: into };
  }

  /** The operator ended the task. A session that is still at work is told once; one squadrant opened is closed after its turn. */
  function finish(t: PlannerTask, stage: "done" | "dropped", by: PlannerActor, keep?: boolean, kids?: { ended: PlannerTask[]; open: PlannerTask[] }): void {
    endRun(t, `the task was ${stage === "done" ? "marked done" : "dropped"}`);
    const { preLeft } = t;
    settled(t);
    // A captain hears it also when idle: its crews and its plan hang on it (#1305). A crew only while at work.
    const hears = t.holder?.role === "captain" ? live(t) : ["working", "needs", "starting"].includes(deps.view(t).light);
    if (stage === "dropped") {
      const { stage: was, finished, gaveUp, question, setup, stopping, op, messages } = t;
      // Work on the session that is still running ends by itself; only a failure stays to be shown.
      t.beforeDrop = structuredClone({ stage: was, finished, gaveUp, question, setup, stopping, op: op?.failed ? op : undefined, ...(preLeft ? { preLeft } : {}), withdrawn: messages.filter((m) => m.state === "pending").map((m) => m.id) });
    } else delete t.beforeDrop;
    t.stage = stage;
    t.endedAt = deps.now();
    delete t.question; delete t.gaveUp; delete t.setup; delete t.stopping; delete t.parked; delete t.autoAnswers;
    withdraw(t, `the task was ${stage === "done" ? "marked done" : "dropped"}`);
    const own = !!t.holder && isOurs(t.holder);
    const closes = own && !keep, kept = own && !!keep;
    delete t.op;
    if (closes) t.closing = { at: deps.now(), by };
    if (kept) t.sessionKept = true;
    // "Done" passed on from its own tab: that captain made the call, and gets no message about it.
    const passedOn = by.via === "tab" && t.holder?.role === "captain";
    if (t.holder && hears && !itself(t, by) && !passedOn) {
      const list = (head: string, of: PlannerTask[] = []) => (of.length ? [`${head}: ${of.map((c) => `${c.id} "${c.title}"`).join(", ")}.`] : []);
      const did = `${whoDid(by)} ${stage === "done" ? "marked this task done" : t.mergedInto ? `merged this task into ${t.mergedInto}` : "dropped this task"}.`;
      const after = closes ? " This session is closed after that; it can be reopened." : kept ? " This session stays open." : "";
      message(t, "stop", sender(by), t.holder.role === "captain" ? [
        did, ...list("Ended with it", kids?.ended), ...list("Still open", kids?.open),
        `There is nothing left to do here: leave your work committed or saved, delete nothing, start nothing new, and end your turn.${after}`,
      ].join("\n") : `${did} Stop at the next safe point: leave the work committed or saved, delete nothing, then end your turn.${after}`);
    }
    save(t, stage === "done" ? "task.done" : "task.dropped", (stage === "done" ? "Done" : t.mergedInto ? `Merged into ${t.mergedInto}` : "Dropped") + (kept ? ". Its session is kept open" : ""), by);
    if (stage !== "done") return;
    for (const id of t.related ?? []) {
      const o = store.get(t.project, id);
      if (o && atWork(o)) { message(o, "note", "daemon", relatedDone(t)); store.put(o); }
    }
  }
  /** The card as the drop found it. A stop not delivered and a close not run are taken back. */
  function undrop(t: PlannerTask, by: PlannerActor, effects: PlannerEffect[]): void {
    const { withdrawn, ...was } = t.beforeDrop!;
    const stops = t.messages.filter((m) => m.kind === "stop" && m.at >= t.endedAt!);
    for (const m of stops) if (m.state === "pending") Object.assign(m, { state: "not-delivered", reason: "the drop was undone", takenBack: true, settledAt: deps.now() });
    for (const m of t.messages) if (withdrawn.includes(m.id)) { Object.assign(m, { state: "pending", at: deps.now() }); delete m.reason; delete m.settledAt; }
    Object.assign(t, was);
    delete t.beforeDrop; delete t.endedAt; delete t.droppedWith; delete t.closing; delete t.sessionKept; delete t.mergedInto;
    if (stops.some((m) => m.state === "delivered")) goOn(t, sender(by));
    // A start the drop cut short is nobody's any more: the daemon takes it up again.
    const cut = t.setup?.steps.find((s) => s.state === "running");
    if (cut) {
      cut.at = deps.now();
      if (cut.key === "judge" || cut.key === "start") effects.push({ kind: cut.key, project: t.project, task: t.id });
    }
    save(t, "task.reopened", "Drop undone", by);
  }
  /** Its parent is over and its captain's session closes: what it still wants comes to the operator. */
  function orphan(t: PlannerTask): void {
    if (t.question?.for !== "captain" && t.gaveUp?.for !== "captain") return;
    if (t.question) Object.assign(t.question, { for: "operator", passedUpAt: deps.now() });
    if (t.gaveUp) t.gaveUp.for = "operator";
    store.put(t);
  }

  function answered(t: PlannerTask, text: string, by: PlannerActor, at?: number): void {
    const q = t.question!;
    delete t.question;
    deps.copy?.(t, "message", { from: by.role, text: `Answer: ${text}` });
    save(t, "question.answered", `Answered by ${byMode(by) ? "automatic mode" : `the ${by.role}`}: ${text}`, by, at);
    // The other one is shown the answer, so nobody answers twice.
    const parent = captainOf(t);
    if (parent && by.role === "operator") {
      message(parent, "note", "operator", `The operator answered ${holderSays(t)} directly. Do not answer it again.\n\nQuestion: ${q.text}\n\nAnswer: ${text}`);
      store.put(parent);
    }
  }

  /** A step that is done again can leave the steps after it resting on the old result; the captain decides. */
  function redone(t: PlannerTask, what: string, by: PlannerActor, comment?: string, told?: boolean): void {
    const parent = parentOf(t);
    if (!parent?.holder || parent.stage === "done" || parent.stage === "dropped" || by.role !== "operator") return;
    const named = (c: PlannerTask) => `${c.id}${c.step ? ` (step ${c.step})` : ""} "${c.title}"`;
    // 2.1 and 2.2 run side by side: only a higher first number is later.
    const at = parseInt(t.step ?? "", 10);
    const later = childrenOf(parent)
      .filter((c) => parseInt(c.step ?? "", 10) > at)
      .sort((a, b) => a.step!.localeCompare(b.step!, "en", { numeric: true }))
      .map((c) => `- ${named(c)}: ${COLUMN_NAME[c.stage]}${c.finished && c.stage === "progress" ? ", reported finished" : ""}`);
    message(parent, "note", "operator", [
      `The operator ${what} ${named(t)}.${told && t.holder ? ` ${holderSays(t)} already has this; do not send it again.` : ""}`,
      ...(comment ? [`Comment: ${comment}`] : []),
      ...(later.length ? [`Later steps:\n${later.join("\n")}`] : []),
    ].join("\n\n"));
    store.put(parent);
  }

  function move(t: PlannerTask, to: PlannerColumn, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    const v = deps.view(t);
    const go = (a: PlannerAction): PlannerReply => {
      // The move carries the same authority as the verb it stands for.
      return taskAction(t, a as never, authorize(a, by.via === "commander" ? { ...by, role: "commander" } : by, t.project), effects);
    };
    if (to === "waiting") throw new Error("a task gets to Waiting for you by itself: when its session asks, finishes or is lost");
    // A task whose judging failed never left the backlog; there the move only clears the failure.
    if (to === "backlog" && v.column === "backlog" && t.setup?.steps.some((s) => s.state === "failed")) return putAside(t, by);
    if (!PLANNER_MOVES[v.column].includes(to)) throw new Error(`that move is not defined. From ${COLUMN_NAME[v.column]} a task can go to: ${PLANNER_MOVES[v.column].map((c) => COLUMN_NAME[c]).join(", ")}`);
    if (to === "done") return go({ type: "task.done", id: t.id });
    // Its card stands in Done already, the task does not: taking it out stops the workflow.
    if (t.finishing && to === "backlog") return putAside(t, by);
    if (v.column === "done" || v.column === "dropped") return go({ type: "task.reopen", id: t.id });
    if (to === "backlog") return putAside(t, by);
    if (v.column === "backlog") {
      if (inSetup(t)) throw new Error(`${t.id} is being started`);
      // Planning is a captain's: a crew has no plan step.
      const as = to === "planning" && !t.parent ? "captain" : usualRole(t) ?? "captain";
      // Past planning without a plan step is the operator's decision, like accepting a plan.
      // A captain accepts no plan: its own card passes planning only on an earlier acceptance, and a child has none.
      if (to === "progress" && by.role === "captain") {
        if (!t.parent && !t.plan?.acceptedAt) throw new Error(`refused: the plan of ${t.id} is not accepted; move it to Planning`);
      } else if (to === "progress") {
        authorize({ type: "task.accept-plan", id: t.id }, by, t.project);
        // A crew plans nothing: an acceptance left here would let a later captain skip its plan.
        if (as === "captain") { t.plan = { note: "", at: deps.now(), ...t.plan, acceptedAt: deps.now() }; delete t.plan.skipped; }
      }
      return start(t, as, by, effects);
    }
    if (v.column === "planning") return go({ type: "task.accept-plan", id: t.id });
    // Its steps before review run: taking it back to work stops them.
    if (t.finishing?.phase === "pre" && !v.waiting) return go({ type: "task.redo", id: t.id });
    switch (v.waiting?.kind) {
      case "plan": return go({ type: "task.accept-plan", id: t.id });
      case "lost": return go({ type: "task.resume", id: t.id });
      case "finished": case "gave-up": case "workflow": return go({ type: "task.redo", id: t.id });
      case "parked":
        if (itself(t, by)) throw new Error(`${t.id} is parked: it waits for the operator`);
        return { message: `${t.id} is not parked any more: automatic mode goes on with it.`, task: t };
      default: throw new Error("answer the question first, or the session stays stopped");
    }
  }

  /**
   * #1318: nothing runs for a card in the backlog. Its session is closed as soon as its turn is over, with its
   * worktree and conversation kept: a start opens it again. A session that is not squadrant's (isOurs) stays open. One at work is
   * asked to stop first. Undefined: there is no session.
   */
  function closeAside(t: PlannerTask, by: PlannerActor): "stops" | "closes" | "own-turn" | "stays" | undefined {
    const { light, background } = deps.view(t);
    if (!t.holder || light === "none" || light === "closed") return undefined;
    const own = isOurs(t.holder);
    if (own) t.closing = { at: deps.now(), by };
    if (itself(t, by)) return own ? "own-turn" : undefined;
    // Nobody answers the dialog of a card in the backlog: there is no turn end to wait for.
    if (own && light === "needs") { t.closing!.now = true; return "closes"; }
    if (own && !background && (light === "idle" || light === "failed")) return "closes";
    t.stopping = { at: deps.now() };
    message(t, "stop", sender(by), `${whoDid(by)} pulled this task back. Stop at the next safe point: leave the work committed or saved, say in one or two lines where you are, then end your turn. Delete nothing.${own ? " This session is closed after that; it is opened again when the task is started again." : ""}`);
    return own ? "stops" : "stays";
  }

  function putAside(t: PlannerTask, by: PlannerActor): PlannerReply {
    // A captain's crews go along: nobody would be there to take their reports.
    const kids = childrenOf(t).filter((c) => (c.stage === "planning" || c.stage === "progress") && !c.finished);
    const starting = [t, ...kids].find(inSetup);
    if (starting) throw new Error(`${starting.id} is being started`);
    // The next tick would start it again.
    if (isAuto(t)) t.parked = { at: deps.now(), reason: "it was put in the backlog by hand", by };
    endRun(t, "the task went back to the backlog");
    settled(t);
    delete t.setup; delete t.question; delete t.finished; delete t.gaveUp;
    if (!t.holder) delete t.stack; // it has no branch yet
    // #1320: a build message that still waits for its compact must not follow the card here.
    withdraw(t, "the task was pulled back", "plan-accepted");
    t.stage = "backlog";
    const how = closeAside(t, by);
    const asked = how === "stops" || how === "stays";
    save(t, asked ? "task.stop-asked" : "task.moved", asked ? `Back in the backlog; asked ${holderSays(t)} to stop at a safe point` : "Back in the backlog", by);
    for (const c of kids) { c.asideWith = t.id; putAside(c, by); }
    const says = {
      stops: `Asked ${holderSays(t)} to stop at a safe point; its session is closed after that. Nothing is deleted.`,
      stays: `Asked ${holderSays(t)} to stop at a safe point. Its tab is the operator's own and stays open. Nothing is deleted.`,
      closes: `${t.id} is back in the backlog and its session is being closed. Its worktree and conversation stay; starting it again opens both.`,
      "own-turn": `${t.id} is back in the backlog. End your turn: this session is closed after it, and opened again when the task is started again.`,
      none: `${t.id} is back in the backlog. Nothing is running for it.`,
    }[how ?? "none"];
    return { message: `${says}${kids.length ? ` With it went ${kids.map((c) => c.id).join(", ")}.` : ""}`, task: t };
  }

  function goalAction(project: string, a: Extract<PlannerAction, { type: `goal.${string}` }>, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    const today = dayOf(deps.now());
    const given = a.type === "goal.create" || a.type === "goal.edit" ? a.deadline : undefined;
    if (given && given < today) throw new Error(`${given} is in the past; a goal ends today or later`);
    const outside = (h: PlannerGoal["horizon"]) => (given && given > periodEnd(h, today) ? ` That is after the end of ${PERIOD_NAME[h]}.` : "");
    if (a.type === "goal.create") {
      const g: PlannerGoal = { id: store.newGoalId(), scope: deps.scopeOf(project), text: a.text.trim(), horizon: a.horizon, deadline: a.deadline ?? periodEnd(a.horizon, today), state: "open", createdAt: deps.now(), carried: 0, history: [] };
      saveGoal(project, g, "goal.created", `Goal for ${PERIOD_NAME[g.horizon]} created`, by);
      return { message: `${g.id}: a goal for ${PERIOD_NAME[g.horizon]}, by ${sayDay(g.deadline, today)}.${outside(g.horizon)}`, goal: g };
    }
    if (a.type === "goal.reopen") {
      const g = goalsFor(project).find((x) => x.id === a.id);
      if (!g) throw new Error(`no goal '${a.id}' for ${project}`);
      if (g.state === "open") throw new Error(`goal ${g.id} is open already`);
      g.state = "open";
      delete g.run;
      saveGoal(project, g, "goal.reopened", "Goal reopened", by);
      return { message: `Goal open again, by ${sayDay(g.deadline, today)}.`, goal: g };
    }
    const g = openGoal(project, a.id);
    const close = (state: PlannerGoal["state"], kind: PlannerEventKind, text: string) => {
      g.state = state;
      const n = scopeTasks(g.scope).filter((t) => t.goal === g.id).length;
      saveGoal(project, g, kind, text, by);
      return { message: `${text}.${n && state !== "reached" ? ` Its ${n} task${n === 1 ? " stays" : "s stay"}.` : ""}`, goal: g };
    };
    switch (a.type) {
      case "goal.edit": {
        const moved = a.horizon && a.horizon !== g.horizon;
        if (a.text) g.text = a.text.trim();
        if (a.horizon) g.horizon = a.horizon;
        if (a.deadline) g.deadline = a.deadline; else if (moved) g.deadline = periodEnd(g.horizon, today);
        saveGoal(project, g, moved ? "goal.moved" : "goal.edited", moved ? `Goal moved to ${PERIOD_NAME[g.horizon]}` : "Goal edited", by);
        return { message: `${g.id}: "${g.text}", ${PERIOD_NAME[g.horizon]}, by ${sayDay(g.deadline, today)}. Its sessions are told.${outside(g.horizon)}`, goal: g };
      }
      case "goal.carry": {
        const was = g.deadline;
        if (was >= today) throw new Error(`goal ${g.id} is not late: its last day is ${sayDay(was, today)}`);
        g.deadline = periodEnd(g.horizon, today);
        g.carried++;
        saveGoal(project, g, "goal.carried", `Goal carried over to ${PERIOD_NAME[g.horizon]}`, by);
        // #1309: a date of its open work moves along, as far from the last day as it was; never into the past.
        let moved = 0;
        for (const t of openWork(g, scopeTasks(g.scope))) {
          if (!t.due || t.due > was) continue;
          const due = addDays(g.deadline, -daysBetween(t.due, was));
          t.due = due < today ? today : due;
          save(t, "task.due", `Due ${t.due}, moved with the goal`, by);
          moved++;
        }
        const dates = moved ? ` ${moved} due date${moved === 1 ? "" : "s"} moved with it.` : "";
        return { message: `Carried over to ${PERIOD_NAME[g.horizon]}, by ${sayDay(g.deadline, today)}.${dates}`, goal: g };
      }
      case "goal.let-go": return close("let-go", "goal.let-go", "Goal let go");
      case "goal.reach": {
        const open = openWork(g, scopeTasks(g.scope)).map((t) => `${t.project === project ? "" : `${t.project} `}${t.id} "${t.title}"`);
        // The commander passes on the operator's word; the yes to this list has to be theirs too.
        const anyway = by.via === "commander" ? "Name them to the operator and ask; only after their yes to that, send goal.reach with withOpen: true." : "To mark it reached anyway, send goal.reach with withOpen: true (in the terminal: --with-open).";
        const left = openFollowUps(g, scopeTasks(g.scope)), names = left.length ? listed(left, project) : "";
        if (open.length && !a.withOpen) return { message: `Not marked reached, still open: ${open.join(", ")}.${names ? ` Its work also left open: ${names}.` : ""} ${anyway}`, goal: g, open };
        return close("reached", "goal.reached", `Goal reached${open.length ? ` with work still open: ${open.join(", ")}` : ""}${names ? `. Left open: ${names}` : ""}`);
      }
      case "goal.delete": return close("deleted", "goal.deleted", "Goal deleted");
      case "goal.include": {
        const others = inRun(project).filter((x) => x.id !== g.id);
        const i = a.before === undefined ? others.length : others.findIndex((x) => x.id === a.before);
        if (i < 0) throw new Error(`goal ${a.before} is not in the run`);
        if (a.go) mayGo(g);
        const news = !g.run;
        g.run = { at: deps.now(), by, ...g.run, place: i, ...(a.go && !g.run?.goAt ? { goAt: deps.now() } : {}) };
        if (a.go) seen(g, by);
        others.splice(i, 0, g);
        others.forEach((x, n) => { if (x.run!.place !== n && x !== g) { x.run!.place = n; store.putGoal(x); } });
        saveGoal(project, g, a.go ? "goal.go" : "goal.included", `${news ? "In" : "Moved in"} the run, place ${i + 1} of ${others.length}${a.go ? "; it may go" : ""}`, by);
        return { message: `${g.id} "${g.text}" is number ${i + 1} of ${others.length} in the run.${g.run.goAt ? "" : " It waits for the operator's go."}${offLine(project)}`, goal: g };
      }
      case "goal.go": {
        if (!g.run) throw new Error(`goal ${g.id} is not in the run; include it first (goal.include)`);
        if (g.run.goAt && !g.run.saferSince) return { message: `${g.id} may go already.${offLine(project)}`, goal: g };
        if (g.run.goAt) {
          seen(g, by);
          saveGoal(project, g, "goal.go", "The operator said go: the unsure cards run like the others", by);
          return { message: `${g.id} "${g.text}" goes on like any goal of the run. Its plan stays the safer one; change it with goal.order.${offLine(project)}`, goal: g };
        }
        mayGo(g);
        g.run.goAt = deps.now();
        seen(g, by);
        saveGoal(project, g, "goal.go", "The run may go on with it", by);
        return { message: `${g.id} "${g.text}" may go.${offLine(project)}`, goal: g };
      }
      case "goal.exclude": {
        if (!g.run) throw new Error(`goal ${g.id} is not in the run`);
        delete g.run;
        saveGoal(project, g, "goal.excluded", "Taken out of the run", by);
        return { message: `${g.id} "${g.text}" is out of the run. What is at work goes on, and the operator decides about it.`, goal: g };
      }
      case "goal.order": return order(project, g, a.order, by);
      case "goal.propose": return propose(project, g, a, by, effects);
      case "goal.check": {
        if (!g.run) throw new Error(`goal ${g.id} is not in the run`);
        g.run.check = { verdict: a.verdict, text: a.text, at: deps.now() };
        saveGoal(project, g, "goal.checked", `Goal check: ${a.verdict}. ${a.text}`, by);
        effects.push({ kind: "report", project, goal: g.id });
        return { message: "Recorded. It is in the report of the run. The goal is not marked reached: that is the operator's.", goal: g };
      }
      case "goal.start": {
        const plan = phases(g);
        if (!plan.length) throw new Error(`goal ${g.id} has no plan; write one with goal.order`);
        const at = plan.find((p) => p.state !== "through");
        if (!at) throw new Error(`nothing to start: every phase of ${g.id} is through`);
        const cards = at.cards.filter((c) => c.startable);
        if (!cards.length && at.held) throw new Error(`nothing to start: ${at.held}`);
        if (!cards.length) throw new Error(`nothing to start: phase ${at.n} is not through yet: ${at.cards.filter((c) => !c.through).map(namedIn(project)).join(", ")}`);
        for (const c of cards) start(need(c.project, c.id), undefined, by, effects);
        saveGoal(project, g, "goal.edited", `Phase ${at.n} started (${cards.map(refIn(project)).join(", ")})`, by);
        return { message: `Phase ${at.n} of "${g.text}" is being started: ${cards.map(namedIn(project)).join(", ")}.${at.held ? ` Not yet: ${at.held}` : ""}`, goal: g };
      }
    }
  }

  // ── the run of automatic mode (t35) ────────────────────────────────────────

  /** The open goals of the run, in their order. */
  const inRun = (project: string) => goalsFor(project).filter((g) => g.state === "open" && g.run).sort((x, y) => x.run!.place - y.run!.place);
  function mayGo(g: PlannerGoal): void {
    if (!phases(g).length) throw new Error(`goal ${g.id} has no plan, so it cannot run by itself; write one with goal.order`);
  }
  const offLine = (project: string) => (modeOf(project) === "automatic" ? "" : ` The mode of ${project} is ${MODE_NAME[modeOf(project)]}: nothing starts by itself until it is on Automatic.`);

  // ── the plan of a goal (#1342) ─────────────────────────────────────────────

  type Ref = { project: string; id: string; title: string };
  const refIn = (project: string) => (c: Ref) => (c.project === project ? c.id : `${c.project}/${c.id}`);
  const namedIn = (project: string) => (c: Ref) => `${refIn(project)(c)} "${c.title}"`;
  /** Where the plan is: the first phase that is not through, or one past the last. */
  const phaseNow = (phases: PlannerPhase[]) => phases.find((p) => p.state !== "through")?.n ?? phases.at(-1)!.n + 1;

  /** The cards of a plan in the form of goal.order, checked; nothing is changed. */
  function planOf(project: string, g: PlannerGoal, text: string): PlannerTask[][] {
    const plan = text.trim() === "none" ? [] : text.split(">").map((p) => p.split(/[\s,]+/).filter(Boolean));
    const to = new Map<string, number>();
    return plan.map((refs, i) => {
      if (!refs.length) throw new Error(`phase ${i + 1} is empty; write the plan like 't1 t2 > t3'`);
      return refs.map((ref) => {
        const [id, p = project] = ref.split("/").reverse();
        if (!deps.projectsOf(g.scope).includes(p)) throw new Error(`${p} does not share this goal`);
        const t = need(p, id);
        const key = `${p}/${id}`;
        if (to.has(key)) throw new Error(`${ref} is named twice`);
        if (t.parent) throw new Error(`${ref} is a child task; its parent ${t.parent} goes in the plan`);
        if (t.stage === "dropped") throw new Error(`${ref} is dropped; reopen it first`);
        const other = t.goal !== g.id && goalOf(t);
        if (other) throw new Error(`${ref} belongs to the goal "${other.text}" [${other.id}]; link it to ${g.id} first`);
        if (t.goal !== g.id && t.stage === "done") throw new Error(`${ref} is done and has no goal; reopen it first`);
        to.set(key, i + 1);
        return t;
      });
    });
  }

  /** The whole plan at once. Everything is checked before the first card changes. */
  function order(project: string, g: PlannerGoal, text: string, by: PlannerActor): PlannerReply {
    return writePlan(project, g, planOf(project, g, text), by);
  }
  function writePlan(project: string, g: PlannerGoal, cards: PlannerTask[][], by: PlannerActor): PlannerReply {
    const to = new Map(cards.flatMap((phase, i) => phase.map((t) => [`${t.project}/${t.id}`, i + 1] as const)));
    for (const t of cards.flat()) {
      if (t.goal === g.id) continue;
      if (isFollowUp(t, g)) checkAgain(g);
      t.goal = g.id;
      save(t, "task.linked", `Linked to the goal: ${g.text}`, by);
    }
    const aside: PlannerTask[] = [];
    for (const t of scopeTasks(g.scope)) {
      if (t.goal !== g.id || t.parent) continue;
      const n = to.get(`${t.project}/${t.id}`);
      if (!n && t.stage !== "dropped") aside.push(t);
      if (n === phaseOf(t)) continue;
      if (n) t.step = String(n); else delete t.step;
      save(t, "task.edited", n ? `In phase ${n} of its goal` : "Taken out of the plan of its goal", by);
    }
    const now = phases(g);
    // Whoever wrote the plan reads here where it stands: only what changes later is news.
    if (now.length) g.phaseAt = phaseNow(now); else delete g.phaseAt;
    delete g.phaseHeld;
    const ref = refIn(project);
    saveGoal(project, g, "goal.edited", cards.length ? `Plan: ${cards.map((c) => c.map(ref).join(" ")).join(" > ")}` : "Plan removed", by);
    if (!now.length) return { message: `The plan of ${g.id} is removed; its tasks stay linked.`, goal: g };
    const ready = now.find((p) => p.state === "ready");
    return { message: [
      `${g.id} has a plan of ${now.length} phase${now.length === 1 ? "" : "s"}: ${now.map((p) => p.cards.map(ref).join(" ")).join(" > ")}.`,
      ...(aside.length ? [`Not in the plan: ${aside.map(ref).join(", ")}.`] : []), ...(ready ? [`Phase ${ready.n} can start.`] : []), ...sideBySide(cards, stacks),
      ...(g.run?.safer && !g.run.goAt ? ["It waits for the operator's go; without one, the safer plan proposed earlier runs."] : []),
    ].join(" "), goal: g };
  }

  // ── the plan the planning agent proposed (t35) ─────────────────────────────

  function propose(project: string, g: PlannerGoal, a: Extract<PlannerAction, { type: "goal.propose" }>, by: PlannerActor, effects: PlannerEffect[]): PlannerReply {
    if (!g.run) throw new Error(`goal ${g.id} is not in the run; include it first (goal.include)`);
    if (g.run.goAt) throw new Error(`goal ${g.id} may go already; change its plan with goal.order`);
    const plan = planOf(project, g, a.order);
    const names = (p: PlannerTask[][]) => p.flat().map((t) => `${t.project}/${t.id}`).sort().join(" ");
    if (!plan.length) throw new Error("a proposal needs a plan");
    if (names(planOf(project, g, a.safer)) !== names(plan)) throw new Error("the safer plan names the same cards as the plan");
    writePlan(project, g, plan, by);
    g.run.safer = { order: a.safer.trim(), at: deps.now() };
    delete g.run.noPlanAt;
    saveGoal(project, g, "goal.proposed", `Proposed, with the safer plan ${g.run.safer.order}`, by);
    const ref = refIn(project);
    const unsure = plan.flat().filter((t) => t.unsure);
    const auto = modeOf(project) === "automatic";
    effects.push({ kind: "notice", project, text: [
      `Goal "${g.text}" [${g.id}] is planned and waits for your go.`,
      ...plan.map((p, i) => `phase ${i + 1}: ${p.map((t) => `${ref(t)} "${t.title}"`).join(", ")}`),
      ...unsure.map((t) => `Not sure: ${ref(t)} "${t.title}": ${t.unsure!.why.replace(/\.+$/, "")}. It would build: ${t.unsure!.reading}`),
      `Say go to the commander, or type: squadrant goal go ${g.id}.`,
      auto ? `Without an answer a safer plan runs in ${deps.waitMinutes?.() ?? DEFAULT_WAIT_MINUTES} minutes.` : `Nothing starts by itself: the mode is ${MODE_NAME[modeOf(project)]}.`,
    ].join("\n") });
    return { message: `${g.id} is proposed and waits for the operator's go. Show it in a few lines and end your turn; do not decide for them.${sideBySide(plan, stacks).map((x) => ` ${x}`).join("")}`, goal: g };
  }

  /** "Go": the operator saw the unsure cards too, so they run like the others. */
  function seen(g: PlannerGoal, by: PlannerActor): void {
    delete g.run!.saferSince;
    for (const t of scopeTasks(g.scope)) {
      if (t.goal !== g.id || !t.unsure || hasEnded(t)) continue;
      delete t.unsure;
      if (live(t) && !itself(t, by)) message(t, "note", "operator", "The operator has seen what was not sure and said go: the reading stands. Work and report as usual.");
      save(t, "task.edited", "The go settles what was not sure", by);
      deps.copy?.(t, "brief");
    }
  }

  /** The safer plan as it applies now: cards that left the plan are not in it, cards added since come last. */
  function saferCards(project: string, g: PlannerGoal): PlannerTask[][] {
    const inPlan = new Map(scopeTasks(g.scope).filter((t) => t.goal === g.id && !t.parent && t.stage !== "dropped" && phaseOf(t)).map((t) => [`${t.project}/${t.id}`, t]));
    const take = (key: string) => { const t = inPlan.get(key); inPlan.delete(key); return t ? [t] : []; };
    const planned = g.run!.safer!.order.split(">").map((p) => p.split(/[\s,]+/).filter(Boolean).flatMap((r) => { const [id, p2 = project] = r.split("/").reverse(); return take(`${p2}/${id}`); }));
    const added = [...new Set([...inPlan.values()].map((t) => phaseOf(t)!))].sort((a, b) => a - b).map((n) => [...inPlan.values()].filter((t) => phaseOf(t) === n));
    return [...planned, ...added].filter((p) => p.length);
  }

  // ── what the daemon itself records (never reachable from the door) ─────────

  const change = (project: string, id: string, f: (t: PlannerTask) => void): PlannerTask | undefined => {
    const t = store.get(project, id);
    if (t) f(t);
    return t;
  };

  const internal = {
    /** t35: a patrol's own try at a finding. Counted before it is made, so a refusal counts too. */
    repair(project: string, id: string, cause: PlannerPatrolCause): PlannerEffect[] {
      const t = need(project, id);
      const effects: PlannerEffect[] = [];
      (t.repairs ??= {})[cause] = { ...t.repairs[cause], n: (t.repairs[cause]?.n ?? 0) + 1, at: deps.now() };
      const closed = !!t.holder && ["closed", "failed", "stalled"].includes(deps.view(t).light);
      const resume = (message: string) => { taskAction(t, { type: "task.resume", id, message }, PATROL, effects); };
      const did = (what: string) => save(t, "patrol.repaired", `Patrol: ${what}`, PATROL);
      if (cause === "no-report" || cause === "silent") {
        const asked = childrenOf(t).filter((c) => !hasEnded(c) && c.question?.for === "captain");
        const open = asked.map((c) => `Your crew on ${c.id} "${c.title}" waits for your answer: ${c.question!.text}\nAnswer it with crew_send, or pass it to the operator with report.pass-up.\n`);
        message(t, "nudge", "patrol", open.join("") + ASK_AGAIN(id));
        t.nudge = { at: deps.now() };
        did("asked its session for the missing report");
      } else if (cause === "session-gone") {
        did(`reopens ${holderSays(t)}`);
        resume("Your session had stopped. Go on from where you were, and report when you are done or need something.");
      } else if (cause === "merged-unreported") {
        did("told its session to report the merged pull request");
        if (closed) resume(MERGED); else { message(t, "note", "patrol", MERGED); store.put(t); }
      } else if (cause === "not-delivered" && closed) {
        did(`reopens ${holderSays(t)} to send what did not arrive`);
        delete t.op;
        resume("A message to you did not arrive. It is above; go on.");
      } else {
        did(cause === "not-delivered" ? "sends the message again" : "tries the failed action again");
        taskAction(t, { type: "task.retry", id }, PATROL, effects);
      }
      return effects;
    },
    /** A fault gets its card and its healer in one go: a captain, whatever the mode. */
    heal(project: string, c: { fault: string; title: string; text: string; doneWhen: string }): { task: PlannerTask; effects: PlannerEffect[] } {
      const effects: PlannerEffect[] = [];
      const t = blank(project, c.title, c.text, PATROL);
      Object.assign(t, { fault: { id: c.fault, attempt: 1 }, doneWhen: c.doneWhen, difficulty: "hard", difficultyWhy: "the cause is not known yet" });
      save(t, "task.created", `Created for the fault ${c.fault}`, PATROL);
      deps.copy?.(t, "brief");
      start(t, "captain", PATROL, effects);
      return { task: store.get(project, t.id)!, effects };
    },
    /** What the healer found out about the cause, once it is published. Without a cause to fix, the operator decides. */
    causeKnown(project: string, id: string, is: FaultCause, title: string): void {
      change(project, id, (t) => {
        t.fault!.cause = is;
        const says = { found: "Cause found", "not-found": "Cause not found", "not-ours": "The cause is not in squadrant", "no-fault": "No fault", "fixed-already": "Fixed already" }[is];
        save(t, "fault.cause", `${says}: ${title}`, PATROL);
        if (is !== "not-found" && is !== "not-ours") return;
        t.fault!.called ??= `${says.charAt(0).toLowerCase()}${says.slice(1)}`;
        t.parked = { at: deps.now(), reason: `${says}: ${title}`, by: PATROL };
        save(t, "task.parked", `Parked: ${t.parked.reason}`, PATROL);
      });
    },
    /** The first attempt at a fault did not work: once more, another way. */
    secondAttempt(project: string, id: string, reason: string): PlannerEffect[] {
      const t = need(project, id), effects: PlannerEffect[] = [];
      t.fault!.attempt = 2;
      delete t.fault!.fix;
      // t86: the session was not told of a blocker that stopped it, and the reason is short.
      const stopped = t.finishing?.steps.find((s) => s.blockers)?.blockers, r = roundsOf(t);
      if (stopped) reason = `a review stopped it (${t.files?.find((f) => f.path.endsWith(`/${t.id}/review-${r.n}.md`))?.path ?? `review ${r.n}`}):\n\n${listSays(openOf(r))}`;
      taskAction(t, { type: "task.redo", id, comment: `The first attempt did not work: ${reason.replace(/\.+$/, "")}.\n\nThis is the second and last attempt. Take another way. When that changes the plan, report the new plan ready first, with its verdict.` }, PATROL, effects);
      return effects;
    },
    /** It was fixed and merged, and the fault happened again with the fix in place: no third try, the operator decides. */
    faultBack(project: string, id: string, says: string): void {
      const t = need(project, id);
      if (t.stage !== "done") return;
      taskAction(t, { type: "task.reopen", id }, PATROL, []);
      t.stage = "progress";
      t.fault!.yours = deps.now();
      delete t.fault!.fix;
      t.parked = { at: deps.now(), reason: `The fault is back although its fix runs here: ${says}`, by: PATROL };
      save(t, "task.parked", `Parked: ${t.parked.reason}`, PATROL);
    },
    /** Patrol was switched off past the door (by hand in the config): Automatic cannot stay. */
    patrolOff(project: string): void {
      if (modeOf(project) === "automatic") setMode(project, "manual", { role: "daemon", via: "daemon" });
    },
    /** The commander got this one: it is not sent again until the card makes progress. */
    patrolTold(project: string, id: string, cause: PlannerPatrolCause): void {
      change(project, id, (t) => {
        (t.repairs ??= {})[cause] = { n: 0, at: deps.now(), ...t.repairs[cause], told: deps.now() };
        store.put(t);
      });
    },
    /** t35: nobody said go in time. The goal runs by the safer plan, or by the plan it has, one card at a time. */
    saferRuns(project: string, goalId: string): PlannerGoal | undefined {
      const g = goalsFor(project).find((x) => x.id === goalId);
      if (g?.state !== "open" || !g.run || g.run.goAt) return undefined;
      if (g.run.safer) writePlan(project, g, saferCards(project, g), AUTOMATIC);
      g.run.goAt = g.run.saferSince = deps.now();
      saveGoal(project, g, "goal.safer", `No go in time: it runs by the ${g.run.safer ? "safer plan" : "plan it has"}, one card at a time`, AUTOMATIC);
      refreshTold(project);
      return g;
    },
    /** t57: a fresh agent reads the plan that waits. */
    planReviewing(project: string, id: string): void {
      change(project, id, (t) => {
        const was = t.planReview;
        t.planReview = { plan: t.plan!.at, state: "running", at: deps.now(), failed: was?.failed ?? 0, missed: reviewOf(t)?.missed ?? 0, ...(was?.state === "failed" ? { findings: was.findings } : {}) };
        store.put(t);
      });
    },
    /** What the reviewer said about the plan of `plan`; one that is not waited for any more is dropped. */
    planReviewed(project: string, id: string, plan: number, r: PlanReviewResult): PlannerEffect[] {
      const t = need(project, id), now = reviewOf(t), effects: PlannerEffect[] = [];
      if (now?.state !== "running" || now.plan !== plan) return effects;
      const by = r.by ? ` by ${r.by}` : "", says = r.findings?.join("\n- ") ?? "";
      const next = { plan, state: r.state, at: deps.now(), failed: now.failed + (r.state === "failed" ? 1 : 0), missed: now.missed + (r.state === "missed" ? 1 : 0), ...(r.by ? { by: r.by } : {}), ...(r.findings ? { findings: r.findings } : {}) };
      t.planReview = r.state === "passed" ? { ...next, failed: 0, missed: 0 } : next;
      if (r.state === "failed" && next.failed < MAX_PLAN_REVIEWS) {
        taskAction(t, { type: "task.revise-plan", id, comment: `A fresh agent${by ? ` (${r.by})` : ""} reviewed it before it is accepted, and found:\n- ${says}` }, AUTOMATIC, effects);
        return effects;
      }
      const words = { passed: "passed", failed: `turned down ${next.failed} times. Last: ${says}`, operator: `only the operator may accept it: ${says}`, missed: `no answer (try ${next.missed} of ${MAX_PLAN_REVIEWS}): ${says}` }[r.state];
      save(t, "plan.reviewed", `Plan reviewed${by}: ${words}`, AUTOMATIC);
      return effects;
    },
    /** Automatic mode does not decide for this card any more: its plan waits for the operator like any other. */
    planReviewOff(project: string, id: string): void {
      change(project, id, (t) => { delete t.planReview; store.put(t); });
    },
    /** t57: all work of the goal is done: a card for one live check of it as a whole. */
    checkGoalLive(project: string, goalId: string, c: { title: string; text: string; doneWhen: string; step: string }): void {
      const g = goalsFor(project).find((x) => x.id === goalId);
      if (!g?.run) return;
      const t = blank(project, c.title, c.text, AUTOMATIC);
      Object.assign(t, { goal: goalId, checksGoal: true, step: c.step, doneWhen: c.doneWhen, difficulty: "easy", difficultyWhy: "it only looks" });
      save(t, "task.created", `Created: ${t.title}`, AUTOMATIC);
      deps.copy?.(t, "brief");
      // The goal check reads what this one finds.
      delete g.run.checkAsked; delete g.run.check;
      saveGoal(project, g, "goal.live-check", `Its cards are done: ${t.id} checks it live as a whole`, AUTOMATIC);
    },
    /** t57: where the work of a goal is, as just looked up. True when that is news. */
    whereIs(project: string, goalId: string, where: PlannerWhere): boolean {
      const g = goalsFor(project).find((x) => x.id === goalId);
      if (g?.state !== "open" || !g.run) return false;
      const news = JSON.stringify(g.run.where?.rows) !== JSON.stringify(where.rows);
      g.run.where = where;
      store.putGoal(g);
      return news;
    },
    /** The wait is over and there is nothing to run: said once. */
    noPlan(project: string, goalId: string): void {
      const g = goalsFor(project).find((x) => x.id === goalId);
      if (!g?.run || g.run.goAt || g.run.noPlanAt) return;
      g.run.noPlanAt = deps.now();
      saveGoal(project, g, "goal.no-plan", "No plan was made: it waits", AUTOMATIC);
    },
    checkAsked(project: string, goalId: string): void {
      const g = goalsFor(project).find((x) => x.id === goalId);
      if (!g?.run) return;
      g.run.checkAsked = deps.now();
      saveGoal(project, g, "goal.check-asked", "Asked the commander for a goal check", AUTOMATIC);
    },
    /** A crew is being started by a session or the CLI: its task exists before it does. */
    crewStarting(o: { project: string; task?: string; parent?: string; title: string; text: string; step?: string; by: PlannerActor; internal?: boolean }): PlannerTask {
      let t: PlannerTask;
      const { who } = identify(o.project, o.by);
      if (o.task) {
        t = need(o.project, o.task);
        if (o.internal) { // the daemon's own start of this task
          if (step(t, "start")?.state !== "running") throw new Error(`${t.id} is not being started`);
          return t;
        }
        t = crewable(o.project, o.task, o.by);
        standOn(t);
        delete t.holder;
        if (o.step) t.step = o.step;
      } else {
        if (who.role === "crew") throw new Error("refused: a crew starts no crews");
        if (o.parent && who.role === "captain" && o.parent !== who.task) throw new Error("refused: a captain starts crews for its own task only");
        if (o.parent) checkParent(o.project, o.parent);
        t = blank(o.project, o.title, o.text, o.by);
        t.difficulty = "easy";
        if (o.parent) t.parent = o.parent;
        if (o.step) t.step = o.step;
        store.put(t);
        log(t, "task.created", `Created for a crew: ${t.title}`, o.by);
        deps.copy?.(t, "brief");
      }
      beginSetup(t, "crew", o.by);
      save(t, "setup.step", "Starting a crew", o.by);
      return t;
    },
    /** The session is about to be launched: who it is, and what its brief says about the goal. */
    holder(project: string, id: string, h: PlannerHolder, inPlace = false): PlannerTask {
      const t = need(project, id);
      if (t.stage === "done" || t.stage === "dropped") throw new Error(`${t.id} was ${t.stage === "done" ? "marked done" : "dropped"} meanwhile; no session is opened`);
      // Once squadrant launches it, it listens on the socket of its side record; it leaves the operator's own tab
      // unless it is restarted right there.
      const pane = inPlace ? t.holder?.pane : undefined;
      // Another conversation than the one that wanted no plan (t73).
      if (t.plan?.skipped && t.holder?.sessionId !== h.sessionId) { planAgain(t); if (h.role === "captain") t.stage = "planning"; }
      t.holder = { ...h, ...(pane ? { pane } : {}) };
      delete t.end; delete t.closedAt; turnOver(t); // what its captain was told of its last turn still holds
      t.told = toldFacts(t, goalOf(t), isAuto(t));
      t.messages = t.messages.filter((m) => !(m.kind === "goal" && m.state === "pending"));
      // Not started yet: this is written before the launch.
      save(t, "setup.step", `Starting ${holderSays(t)}`, DAEMON);
      return t;
    },
    stepOk(project: string, id: string, key: "start" | "pickup"): void {
      change(project, id, (t) => {
        if (!t.setup) return;
        const at = deps.now();
        for (const s of t.setup.steps) {
          if (s.state === "ok") continue;
          if (key === "pickup" || s.key !== "pickup") { s.state = "ok"; s.at = at; delete s.reason; }
          else { s.state = "running"; s.at = at; delete s.reason; }
        }
        if (key === "pickup") delete t.setup;
        delete t.op;
        if (key === "start") save(t, "session.started", `Started ${holderSays(t)}; waiting for it to pick the task up`, DAEMON);
        else save(t, "setup.step", `${holderSays(t)} picked it up`, DAEMON);
      });
    },
    /** `before`: the holder as it was, put back. `quiet`: whoever asked has the reason already. */
    stepFailed(project: string, id: string, key: SetupStepKey, reason: string, o: { before?: PlannerHolder; quiet?: boolean } = {}): void {
      change(project, id, (t) => {
        const s = step(t, key);
        if (!s || s.state === "ok" || (s.state === "failed" && s.reason === reason)) return;
        Object.assign(s, { state: "failed", reason, at: deps.now() });
        if (o.before) t.holder = o.before;
        save(t, "setup.failed", `${STEP_NAME[key]} failed: ${reason}`, DAEMON);
        if (!o.quiet) deps.failed?.(t, STEP_NAME[key], reason, t.setup!.by);
      });
    },
    /** A reopen, close, pick or message did not work. */
    opFailed(project: string, id: string, what: PlannerOp["what"], reason: string, by?: PlannerActor): void {
      change(project, id, (t) => {
        const was = t.op?.what === what ? t.op : undefined;
        if (was?.failed === reason) return;
        const who = was?.by ?? by ?? DAEMON;
        if (was?.before) t.holder = was.before;
        t.op = { ...(was ?? { what, by: who, at: deps.now() }), failed: reason };
        const line = opLine(t, what);
        save(t, "session.failed", `${line[0].toUpperCase()}${line.slice(1)} failed: ${reason}`, DAEMON);
        deps.failed?.(t, line, reason, who);
      });
    },
    /** It worked: the record drops it, and only now the history says so. */
    opDone(project: string, id: string, what: PlannerOp["what"]): void {
      change(project, id, (t) => {
        if (t.op?.what !== what) return;
        const { option } = t.op;
        delete t.op;
        if (what === "close") t.closedAt = deps.now();
        if (what === "reopen") save(t, "session.resumed", `Reopened ${holderSays(t)}`, DAEMON);
        else if (what === "close") save(t, "session.closed", `Closed ${holderSays(t)}`, DAEMON);
        else if (what === "compact") save(t, "session.compacted", `Compacted ${holderSays(t)}`, DAEMON);
        else if (what === "answer") save(t, "question.answered", `Picked "${option}" in the dialog of ${holderSays(t)}`, DAEMON);
        else store.put(t);
      });
    },
    /**
     * t86: squadrant compacts a session by itself, at a turn boundary: a crew before the findings of a review, or a
     * session that grew over its limit at work (`tokens`). True when it is on the record; then the caller carries it out.
     */
    compactAsked(project: string, id: string, why: NonNullable<PlannerOp["for"]>, tokens?: number): boolean {
      const t = store.get(project, id);
      if (!t?.holder || (t.op && !t.op.failed)) return false;
      if (tokens !== undefined) t.trim = { ...t.trim, tokens };
      compactFirst(t, why);
      store.put(t);
      return true;
    },
    /** t86: it is over its limit and in the middle of a turn, which nobody can compact from outside: it picks the safe point. */
    trimAsked(project: string, id: string, tokens: number): void {
      change(project, id, (t) => {
        t.trim = { tokens, asked: true };
        message(t, "note", "daemon", `Your context is at ${Math.round(tokens / 1000)}k tokens. At the next safe point: commit what you have, write down in one or two lines where you are and what comes next, and end your turn. Report nothing. squadrant then compacts this session and tells you to go on.`);
        save(t, "session.asked", `At ${Math.round(tokens / 1000)}k tokens: asked ${holderSays(t)} to end its turn at a safe point, to be compacted`, DAEMON);
      });
    },
    /** t86: it did something else meanwhile (it asked, reported or was closed), so nobody has to tell it to go on; or it is small again. It is measured from the start. */
    trimOff(project: string, id: string): void { change(project, id, (t) => { if (t.trim) { delete t.trim; store.put(t); } }); },
    /** t112: the session went on working after a compact that failed. The card drops the notice; the history has the line. */
    compactPassed(project: string, id: string): void { change(project, id, (t) => { if (t.op?.what === "compact" && t.op.failed) { delete t.op; store.put(t); } }); },
    /** #1320: the compact is over. Only now what waited for it may arrive. */
    compactOver(project: string, id: string, failed?: string): void {
      change(project, id, (t) => {
        if (!compacting(t)) return;
        const { for: why } = t.op!;
        // t86: the session goes on either way. One that squadrant wanted for itself and that failed is in the history, not a fault of the card.
        if (why) {
          for (const m of t.messages) if (m.state === "pending") {
            m.at = deps.now();
            if (failed === undefined && why === "findings" && m.kind === "redo") m.text = `Your context was compacted before this message.\n\n${m.text}`;
          }
          if (why === "work" && t.trim?.asked) message(t, "note", "daemon", `${failed === undefined ? "Your context was compacted." : `The compact did not run (${failed.replace(/\.+$/, "")}); you are asked again only when your context has grown a lot more.`} Go on with ${t.id} from where you stopped.`);
          if (t.trim) { if (failed === undefined) delete t.trim; else delete t.trim.asked; }
          delete t.op;
          save(t, failed === undefined ? "session.compacted" : "session.failed", failed === undefined ? `Compacted ${holderSays(t)}` : `${opLine(t, "compact")[0].toUpperCase()}${opLine(t, "compact").slice(1)} failed: ${failed}. It goes on with its full context`, DAEMON);
          return;
        }
        // Its time to arrive counts from here, and a turn that ended before it says nothing.
        for (const m of t.messages) if (m.state === "pending") {
          m.at = deps.now();
          if (failed === undefined && m.kind === "plan-accepted") m.text = buildNow(t, true);
        }
        store.put(t);
        if (failed === undefined && t.trim) { delete t.trim; store.put(t); }
        if (failed === undefined) internal.opDone(project, id, "compact");
        else internal.opFailed(project, id, "compact", failed);
      });
    },
    /** A chat message that never reached the commander shows where it was written. */
    chatFailed(project: string, reason: string): void {
      store.append({ at: deps.now(), project, kind: "chat.failed", text: `Not delivered to the commander: ${reason}`, by: DAEMON });
    },
    /** The operator typed in the task's tab, at `at`: it can be recorded later than it was typed. */
    operatorTyped(project: string, id: string, text: string, at = deps.now()): void {
      change(project, id, (t) => {
        const word = text.trim().slice(0, MAX_WORD);
        const last = t.operatorPrompt;
        if (last && (last.at > at || (last.at === at && last.text === word))) return; // recorded already
        t.operatorPrompt = { at, text: word };
        delete t.nudge;
        delete t.repairs;
        if (t.gaveUp && t.gaveUp.at < at) delete t.gaveUp;
        const by: PlannerActor = { role: "operator", via: "tab", word };
        givenMore(t, text, at, by);
        // Whatever they type to a healer that asked nothing is about the fix: from here on they end it.
        if (t.fault && !(t.question && t.question.askedAt < at)) t.fault.yours ??= deps.now();
        if (t.question && t.question.askedAt < at) answered(t, text, by, at);
        else store.put(t);
        takeUp(t, by);
      });
    },
    /** #1318: what the session has to hear about the words that just came, once. */
    moreTold(project: string, id: string): string | undefined {
      const t = store.get(project, id);
      if (!t || !moreWork(t) || t.more!.told) return undefined;
      t.more!.told = true;
      store.put(t);
      return moreSays(t);
    },
    /** #1318: the turn on the operator's words (those of `at`) is over. Nothing changed: it waits again as before. Else its report is old. */
    moreOver(project: string, id: string, at: number, changed: boolean): void {
      change(project, id, (t) => {
        if (!moreWork(t) || t.more!.at !== at) return;
        const { more } = t;
        if (!changed || !(t.finished || t.finishing)) {
          delete t.more; delete t.nudge;
          save(t, "task.waits-again", changed ? "The operator's words were taken up; the plan waits again" : "Nothing changed: it waits for the operator again, as before", DAEMON);
          return;
        }
        endRun(t, "the work went on");
        settled(t);
        delete t.finished;
        t.more = more;
        t.stage = "progress";
        // Its session is asked like after any other turn that ended without a report.
        save(t, "report.taken-back", "The work went on: its finished report does not count any more", DAEMON);
      });
    },
    /** Something reached the session: its last turn end says nothing any more, and a turn begins. */
    turnStarted(project: string, id: string, at: number): void {
      change(project, id, (t) => {
        const asks = t.holder?.role !== "session";
        if (!asks && !t.turn) return;
        delete t.turn; delete t.turnTold; turnOver(t);
        if (asks) t.began = at;
        store.put(t);
      });
    },
    turnReported(project: string, id: string, at: number, waits: boolean): void {
      change(project, id, (t) => { t.turn = { at, ...(waits ? { waits } : {}) }; turnOver(t); store.put(t); });
    },
    /** Its turn died on an API error: that is told already, and nobody cut it off. */
    turnFailed(project: string, id: string): void {
      change(project, id, (t) => { if (t.began !== undefined) { turnOver(t); store.put(t); } });
    },
    /** How its turn ended was sent to the captain of this crew. */
    turnTold(project: string, id: string): void {
      change(project, id, (t) => { t.turnTold = deps.now(); store.put(t); });
    },
    /** Its turn is over, the record says it is at work and nothing explains why: ask once. */
    askForReport(project: string, id: string): void {
      change(project, id, (t) => {
        t.nudge = { at: deps.now() };
        message(t, "nudge", "daemon", `Your turn ended and the record of ${t.id} says you are still at work. Report now with planner_do${t.holder?.crewTaskId ? " or your crew signal" : ""}: report.ask (you need the operator), report.plan-ready (a plan waits for a yes), report.finished, or report.gave-up. If none fits because you are not done, go on with the task. You are asked this once.`);
        save(t, "report.asked-for", "Ended its turn without a report; asked for it", DAEMON);
      });
    },
    /** It was asked and is silent again, or its turn was `cut` off (then nobody asked it). The captain of a crew is told; else the card waits. `asks`: its crew that waits for an answer. */
    silent(project: string, id: string, cut = false, asks?: string): void {
      change(project, id, (t) => {
        if (t.nudge?.silentAt || (!t.nudge && !cut)) return;
        const now = deps.now();
        t.nudge = { at: t.nudge?.at ?? now, silentAt: now, ...(cut ? { cut } : {}), ...(asks ? { asks } : {}) };
        save(t, "report.missing", cut ? "Its turn was cut off, and nothing was said since" : "Ended its turn without a report again", DAEMON);
        const captain = captainOf(t);
        if (!captain) return;
        const its = `${t.id} "${t.title}"${t.step ? ` (step ${t.step})` : ""}: the turn of your crew "${t.holder?.name}"`;
        message(captain, "crew-report", "daemon", cut
          ? `${its} was cut off by a person (Esc, or a permission that was denied), and nothing was said since. It was not asked to go on. Look with crew_read what it was doing. Send it on with crew_send only when you know why it was stopped; else ask the operator with report.ask.`
          : `${its} ended without a signal. It was asked once for its report and is silent again. Look with crew_read what it did, then tell it with crew_send how to go on. The operator is not told of this.`);
        store.put(captain);
      });
    },
    /** It waits for something after all. */
    notSilent(project: string, id: string): void {
      change(project, id, (t) => {
        if (!t.nudge?.silentAt) return;
        delete t.nudge.silentAt;
        store.put(t);
      });
    },
    closingByUs(project: string, id: string, at: number): void {
      change(project, id, (t) => { t.closedAt = at; store.put(t); });
    },
    /** The session ended at `at`; whether that is worth a line is decided once squadrant's own closing had its say. */
    sessionGone(project: string, id: string, at: number): void {
      change(project, id, (t) => {
        const over = t.began !== undefined && t.began <= at; // a turn that ended with its session was not cut off
        if (over) turnOver(t);
        if (!t.end) t.end = { at }; else if (!over) return;
        store.put(t);
      });
    },
    sessionBack(project: string, id: string): void {
      change(project, id, (t) => { delete t.end; store.put(t); });
    },
    /** `text`: the line for the history; without one, squadrant ended it itself. */
    endSeen(project: string, id: string, text?: string): void {
      change(project, id, (t) => {
        if (!t.end) return;
        t.end.told = true;
        if (text) save(t, "session.ended", text, DAEMON, t.end.at); else store.put(t);
      });
    },
    /** `squadrant crew answer` is about to answer its dialog. */
    answerCarried(project: string, id: string, at: number): void {
      change(project, id, (t) => { t.carried = { at }; store.put(t); });
    },
    /** True once, for the dialog answer that `crew answer` gave. */
    takeCarried(project: string, id: string, at: number): boolean {
      const t = store.get(project, id);
      if (!t?.carried) return false;
      const its = at >= t.carried.at && at - t.carried.at < CARRIED_FOR_MS;
      delete t.carried;
      store.put(t);
      return its;
    },
    /** The session scheduled a prompt for itself. */
    scheduled(project: string, id: string, text: string): void {
      change(project, id, (t) => { t.ownPrompts = [...new Set([...(t.ownPrompts ?? []), text.trim()])].slice(-10); store.put(t); });
    },
    turnEnded(project: string, id: string): void {
      change(project, id, (t) => {
        // The stop message must have reached the session: an earlier turn may still have been running.
        if (!t.stopping || t.messages.some((m) => m.kind === "stop" && m.state === "pending")) return;
        delete t.stopping;
        save(t, "task.stopped", `${holderSays(t)} stopped at a safe point`, DAEMON);
      });
    },
    /** The crew of an ended card was resumed: the closing that was due is off. */
    resumed(project: string, id: string): void {
      change(project, id, (t) => {
        if (!t.closing) return;
        delete t.closing;
        if (hasEnded(t)) t.sessionKept = true;
        save(t, "session.resumed", `Its session is not closed: ${holderSays(t)} was resumed`, DAEMON);
      });
    },
    /** #1318: a card in the backlog whose session's turn is over: the close begins. `gone`: there is nothing to close any more. */
    asideCloses(project: string, id: string, gone: boolean): void {
      change(project, id, (t) => {
        const by = t.closing?.by ?? DAEMON;
        delete t.closing; delete t.stopping;
        if (gone) { store.put(t); return; }
        t.op = { what: "close", by, at: deps.now() };
        save(t, "session.asked", `Closing ${holderSays(t)}, as its task went back to the backlog`, DAEMON);
      });
    },
    /** The session of a task that ended is closed (`text` says what became of its worktree), or could not be. */
    sessionEnded(project: string, id: string, text: string): void {
      change(project, id, (t) => { delete t.closing; delete t.sessionKept; t.closedAt = deps.now(); save(t, "session.closed", text, DAEMON); });
    },
    closeFailed(project: string, id: string, reason: string): void {
      change(project, id, (t) => {
        const again = t.closing?.failed === reason;
        if (t.closing) t.closing.failed = reason;
        if (again) return;
        save(t, "session.close-failed", `Its session could not be closed: ${reason}`, DAEMON);
        deps.failed?.(t, `closing ${holderSays(t)}`, reason, t.closing?.by);
      });
    },
    /** A captain sent its crew a message: an answer, or work sent back. It has arrived; the card follows the crew. */
    captainSent(project: string, id: string, text: string, by: PlannerActor, sentAt = deps.now()): void {
      change(project, id, (t) => {
        const { who } = identify(project, by);
        if (who.role !== "captain" || who.task !== t.parent) return;
        const q = t.question;
        const parent = parentOf(t);
        if (t.nudge) { unasked(t); store.put(t); }
        deps.copy?.(t, "message", { from: "captain", text });
        // The crew can answer before the send has returned: that report is about this message, and stays.
        const answeredIt = (t.finished?.at ?? t.gaveUp?.at ?? 0) > sentAt;
        // Then only the history knows whether the card had finished before, or was simply at work.
        const last = answeredIt ? store.events(project, { task: id, until: sentAt }).filter((e) => SETTLES.has(e.kind) || STARTS_AGAIN.has(e.kind)).at(-1) : undefined;
        const ended = hasEnded(t);
        const again = ended || (answeredIt ? !!last && SETTLES.has(last.kind) : !!t.finished || !!t.gaveUp);
        if (again || t.stage === "backlog") {
          for (const m of t.messages) if (m.kind === "stop" && m.state === "pending") Object.assign(m, { state: "not-delivered", reason: "the captain sent it more work", settledAt: deps.now() });
          if (!answeredIt) { delete t.finished; delete t.gaveUp; }
          delete t.setup; delete t.stopping; delete t.closing; delete t.endedAt; delete t.droppedWith; delete t.sessionKept; delete t.beforeDrop;
          t.stage = "progress";
          const line = text.replace(/\s+/g, " ").trim();
          save(t, again ? "task.reopened" : "task.moved", `${again ? "Reopened" : "Started"} by the captain: ${line.length > 80 ? `${line.slice(0, 79)}…` : line}`, who, sentAt);
          if (ended) { goalBack(t, who); refreshTold(project); }
        }
        if (!q || q.askedAt > sentAt) return;
        if (q.for === "captain") { answered(t, text, who); return; }
        // Passed up: only the operator's own words close it, and those came to the captain's tab.
        if (parent?.operatorPrompt && parent.operatorPrompt.at > (q.passedUpAt ?? q.askedAt)) {
          delete t.question;
          save(t, "question.answered", `Answered by the operator in the captain's tab: ${text}`, { role: "operator", via: "tab", word: parent.operatorPrompt.text });
        }
      });
    },
    /** A crew's own lifecycle event, already applied to its `TaskRecord`. */
    crewEvent(rec: TaskRecord, ev: ControlEvent, at?: number): void {
      const t = store.list(rec.project).find((x) => x.holder?.crewTaskId === rec.id);
      if (!t) return;
      const by: PlannerActor = { role: "crew", via: "daemon", task: t.id };
      const open = t.stage === "planning" || t.stage === "progress";
      const hooks = t.holder!.agent === "claude"; // they report its turns, and whether something of its own still runs
      switch (ev.type) {
        case "task.started": case "task.turn.started": if (!hooks) internal.turnStarted(t.project, t.id, at ?? deps.now()); return;
        case "task.turn.failed": internal.turnFailed(t.project, t.id); return;
        case "task.first-turn.confirmed": if (t.setup) internal.stepOk(t.project, t.id, "pickup"); return;
        case "task.turn.completed":
          internal.turnEnded(t.project, t.id);
          if (!hooks) internal.turnReported(t.project, t.id, at ?? deps.now(), false);
          return;
        case "task.blocked":
          { const text = ev.question.replace(MUST_WAIT, "") || ev.question;
            if (!open || ev.permission || rec.state !== "blocked" || t.question?.text === text) return;
            delete t.setup;
            t.question = { text, askedAt: deps.now(), for: reportsTo(t), ...(MUST_WAIT.test(ev.question) ? { mustWait: true as const } : {}) };
            save(t, "question.asked", `Asks: ${text}`, by);
            deps.copy?.(t, "message", { from: holderSays(t), text: `Question: ${text}` }); }
          return;
        case "task.review": case "task.done":
          if (rec.state !== (ev.type === "task.done" ? "done" : "review")) return;
          if (ev.type === "task.done" && ev.pr) { setPr(t, ev.pr.url); store.put(t); log(t, "pr.open", `PR open: ${ev.pr.url}`, by); }
          if (t.finished && ev.type === "task.done" && ev.source === "approve") return;
          { const s = sessionStep(t); if (s) { stepReported(t, s, ev.message ?? "done", by); return; } }
          if (busyRun(t)) return;
          if (hasEnded(t)) { log(t, "report.finished", `Finished after the task was ${t.stage === "done" ? "marked done" : "dropped"}: ${ev.message ?? "finished"}`, by); return; }
          finished(t, ev.message ?? (ev.type === "task.review" ? "ready for review" : "finished"), by, undefined, /https:\/\/github\.com\/[^\s]+\/pull\/\d+/.exec(ev.message ?? "")?.[0], at); // `at`: its own time, for a report that waited for the daemon
          return;
        case "task.failed":
          if (rec.state !== "failed") return;
          if (hasEnded(t)) { log(t, "report.gave-up", `Gave up after the task was ${t.stage === "done" ? "marked done" : "dropped"}: ${ev.error}`, by); return; }
          endRun(t, "its session gave up");
          settled(t);
          t.gaveUp = { reason: ev.error, at: deps.now(), for: reportsTo(t) };
          delete t.question;
          // The card says that it gave up; one notice for that is enough.
          if (t.setup) internal.stepFailed(t.project, t.id, "start", ev.error, { quiet: true });
          save({ ...need(t.project, t.id), gaveUp: t.gaveUp, question: undefined, finishing: undefined, fixing: undefined, doneWord: undefined, messages: t.messages }, "report.gave-up", `Gave up: ${ev.error}`, by);
          return;
      }
    },
    /** What the session created, read from its transcript. What it made before it took this task is not this task's. */
    made(project: string, id: string, links: { url: string; at: number }[]): void {
      change(project, id, (t) => { for (const l of links) if (l.at >= (t.holder?.startedAt ?? Infinity)) attach(t, l.url, DAEMON); });
    },
    /** The work was looked at; it counts for the finished report that follows. */
    checked(project: string, id: string, check: PlannerCheck): void {
      change(project, id, (t) => { t.checked = check; store.put(t); });
    },
    // `run` is the time Done was said: news of a run that was stopped meanwhile changes nothing.
    workflowStep(project: string, id: string, run: number, name: string, state: "running" | "ok"): void {
      change(project, id, (t) => {
        const s = t.finishing?.at === run ? t.finishing.steps.find((x) => x.state !== "ok") : undefined;
        if (s?.name !== name) return;
        if (state === "running") t.finishing!.begun = true;
        const before = s.reason;
        Object.assign(s, { state, at: deps.now() });
        delete s.reason; delete s.proc;
        if (state === "running" && s.session) message(t, "step", "daemon", `${t.finishing!.phase === "pre" ? `Your work on ${t.id} passed the local gate. Before the operator is asked, there is` : `${whoDid(t.finishing!.by)} marked ${t.id} done. Its Done workflow has`} a step for you, "${name}":\n\n${s.session}${before ? `\n\nIt was tried before and failed: ${before}` : ""}\n\nDo only this. When it is done, report it with planner_do: report.step-done with a short note. If it cannot be done: report.step-failed with the reason. If you need the operator: report.ask, and ask in this tab too.`);
        if (state === "ok" && s.review && t.finished) t.finished.reviewed = true;
        if (state === "ok") save(t, "workflow.step", `${t.finishing!.phase === "pre" ? "Before review" : "Done workflow"}: ${name}, ok`, DAEMON); else store.put(t);
      });
    },
    /**
     * A review was completed: the next one starts from here (t65), and what it found is counted and decided (t86).
     * `ok`: nothing has to go back, and the step passed whatever its command said. Undefined: that run is over.
     * `conflict`: the work conflicts with its base besides.
     */
    reviewed(project: string, id: string, run: number, name: string, sha: string, said: RoundSaid, conflict?: { says: string; files: string[] }): Round["end"] | undefined {
      const t = store.get(project, id);
      const s = t?.finishing?.at === run ? t.finishing.steps.find((x) => x.name === name && x.state === "running") : undefined;
      if (!t || !s) return undefined;
      const at = deps.now(), was = roundsOf(t);
      t.lastReview = { sha, at, card: said.card, notes: said.notes, ...(said.safe === undefined ? {} : { safe: said.safe }), ...(said.unsafe ? { unsafe: said.unsafe } : {}) };
      if (said.same) { store.put(t); return "ok"; }
      const r = playRound(was, said, { at, ...(said.earlier.some((e) => e.state === "allowed") ? { operatorAt: operatorAt(t) } : {}) });
      const write = () => deps.keepRound?.(t, r.rounds.n, roundText({ task: t, round: r, said, sha, at }));
      const file = r.follow.length ? write() : undefined; // the new cards name it
      fileFollowUps(t, r, file);
      t.rounds = r.rounds;
      const path = write(); // now it can name the cards too
      if (path && !t.files?.some((f) => f.path === path)) (t.files ??= []).push({ path, title: `Review ${r.rounds.n}`, at });
      // That a review finds something is no refusal worth a look by Patrol; only a conflict is said.
      const happened: Happened = { step: name, ...(conflict ? { said: [conflict.says.split(/[.\n]/)[0]] } : {}) };
      if (r.end === "back" && t.holder) {
        sendBack(t, t.finishing!.phase ?? "done", name, openSays(r), { happened, round: { r, ...(path ? { file: path } : {}), ...(conflict ? { also: conflict.says } : {}) }, ...(conflict ? { files: conflict.files } : {}) });
      } else if (r.end !== "ok") {
        const reason = openSays(r);
        Object.assign(s, { state: "failed", reason, at, ...(r.end === "stop" ? { blockers: r.blockers.map((f: PlannerFinding) => f.id) } : {}) });
        delete s.proc;
        const others = t.rounds.findings.filter((f) => f.state === "open" && !r.blockers.includes(f));
        stops(t, s, [`Still open ${afterSays(r)}:`, listSays(r.blockers), ...(others.length ? ["Open besides, to be solved after that:", listSays(others)] : []), ...(path ? [`All that this review said: ${path}`] : [])].join("\n\n"));
        save(t, "workflow.failed", `${roundSays(r)}. It waits for the operator`, DAEMON, undefined, { ...happened, decision: true });
      } else save(t, "workflow.step", roundSays(r), DAEMON);
      return r.end;
    },
    workflowProc(project: string, id: string, run: number, name: string, proc: { pid: number; start: string }): void {
      change(project, id, (t) => {
        const s = t.finishing?.at === run ? t.finishing.steps.find((x) => x.state === "running") : undefined;
        if (s?.name === name) { s.proc = proc; store.put(t); }
      });
    },
    /** The pull request of the branch, when the card shows another one: an earlier one of this task, or one somebody attached. */
    workflowPr(project: string, id: string, url: string, state: "open" | "merged" | "closed", draft?: boolean): void {
      change(project, id, (t) => {
        if (t.pr?.url === url) return;
        setPr(t, url);
        save(t, "pr.open", `PR open: ${url}`, DAEMON);
      });
      internal.prState(project, id, state, draft);
    },
    /** The local gate refused a finished report: the card says what is missing, where the operator would look for it. */
    refused(project: string, id: string, text: string, happened?: Happened): void {
      change(project, id, (t) => {
        if (hasEnded(t) || t.gate?.text === text) return;
        t.gate = { text, at: deps.now() };
        save(t, "report.refused", `The local gate refused the report: ${text.replace(/\s+/g, " ")}`, DAEMON, undefined, happened);
      });
    },
    /** Its pull request, with exactly the checked commit, is in already: nothing is left to run. */
    workflowSkip(project: string, id: string, run: number, why: string): void {
      change(project, id, (t) => {
        if (t.finishing?.at !== run) return;
        for (const s of t.finishing.steps) s.state = "ok";
        save(t, "workflow.step", `${t.finishing.phase === "pre" ? "Before review" : "Done workflow"}: nothing to run, ${why}`, DAEMON);
      });
    },
    /** `stay`: its session cannot solve this one; `files`: what conflicts with the base; `log`: all the step printed; `happened`: did it say no, or break. */
    workflowFailed(project: string, id: string, run: number, name: string, reason: string, o: { stay?: boolean; files?: string[]; log?: string; happened?: Happened } = {}): void {
      change(project, id, (t) => {
        const s = t.finishing?.at === run ? t.finishing.steps.find((x) => x.name === name && x.state !== "ok") : undefined;
        if (s && s.state !== "failed") stepFailed(t, s, reason, DAEMON, o);
      });
    },
    /**
     * Every step is through. Of Done: now the task is done, by the one who said so. Of the steps before review:
     * the operator is asked now, or their earlier "done" goes on. Undefined when the run is not there any more.
     */
    workflowDone(project: string, id: string, run: number): "done" | "pre" | undefined {
      const t = store.get(project, id);
      if (t?.finishing?.at !== run) return undefined;
      if (t.finishing.phase === "pre") {
        const steps = t.finishing.steps.map((s) => s.name).join(", ");
        delete t.finishing;
        save(t, "workflow.step", "Before review: every step is through", DAEMON);
        const said = !!t.doneWord;
        through(t);
        // t99: the session hears of it too. The words say only that, as who decides next differs by card and mode. Not after
        // an earlier "done", which goes on by itself, nor while its session is on the operator's words. A closed one is not opened.
        if (!said && !t.more && live(t)) message(t, "note", "daemon", `The steps before review of ${t.id} are through, all green: ${steps}${t.pr ? ` (${t.pr.url})` : ""}. Say so in this tab, in one or two lines, with where the result can be seen. Change nothing and report nothing.`);
        store.put(t);
        refreshTold(project);
        return "pre";
      }
      endAsDone(t, t.finishing.by, t.finishing.keepSessions);
      refreshTold(project);
      return "done";
    },
    /** The base moved under work that waits for the operator: its session merges it in before anybody says done. */
    conflicted(project: string, id: string, base: string, reason: string, files: string[], happened?: Happened): boolean {
      const t = store.get(project, id);
      if (!t || hasEnded(t) || !t.finished || t.finishing || t.more || !t.holder || (t.fixing?.n ?? 0) >= FIX_TRIES) return false;
      sendBack(t, "review", `it conflicts with ${base} now`, reason, { files, ...(happened ? { happened } : {}) });
      return true;
    },
    /**
     * t94: what the card builds on changed, or was merged as another commit: its session takes that in. A card that is
     * done comes back for it, and is done again when the steps before review passed. False: not now.
     */
    takesIn(project: string, id: string, what: string, how: string): boolean {
      const t = store.get(project, id);
      if (!t?.finished || t.stage === "dropped" || t.finishing || t.more || !t.holder || (t.op && !t.op.failed) || (t.closing && !t.closing.failed)) return false;
      const done = t.stage === "done";
      if (done) {
        const by = store.events(project, { task: id }).filter((e) => e.kind === "task.done").at(-1)?.by ?? DAEMON;
        t.doneWord = { at: deps.now(), by, ran: true, ...(t.sessionKept ? { keepSessions: true } : {}) };
        delete t.endedAt; delete t.closing; delete t.sessionKept;
      }
      sendBack(t, "review", what, how, { below: { done } });
      if (done) { goalBack(t, DAEMON); refreshTold(project); }
      return true;
    },
    /** t94: a card that was to start on `lower` has to wait: that branch does not have all it needs. It goes back to the backlog. */
    startsLater(project: string, id: string, why: string): void {
      change(project, id, (t) => {
        delete t.setup; delete t.stack;
        t.stage = "backlog";
        save(t, "task.moved", `Back in the backlog: ${why}`, DAEMON);
      });
    },
    /**
     * t94: the card below was merged. Its branch has those very commits: it stands on the base from now on. `squash`: they
     * went in as this other commit, which has to be taken in first; `tip`: after what the card below had more than this one.
     */
    stackMerged(project: string, id: string, squash?: string, tip?: string): void {
      change(project, id, (t) => {
        if (!t.stack) return;
        const { on, into = "its base" } = t.stack, lower = store.get(project, on);
        if (squash) Object.assign(t.stack, { squash, ...(tip ? { tip } : {}) }); else delete t.stack;
        const says = `${on}${lower ? ` "${lower.title}"` : ""} is merged`;
        // One at work hears it now; the others only when there is something to do.
        if (atWork(t) && !t.finished) message(t, "note", "daemon", squash ? `${says}, so your pull request goes into ${into} next. ${takeInSquash(squash, tip)}` : `${says}, so your branch stands on ${into} now and your pull request goes there. From here on ${into} is the branch you compare with and merge in.`);
        save(t, "task.stacked", squash ? `${says} as a new commit; this branch has to take it in` : `${says}: this one goes into ${into} now`, DAEMON);
      });
    },
    /** t94: the merge commit of the card below is in its branch: nothing is left to take in. */
    stackOver(project: string, id: string): void { change(project, id, (t) => { if (t.stack) { delete t.stack; store.put(t); } }); },
    /** t94: the base has its commit, though no pull request says so. */
    landed(project: string, id: string): void { change(project, id, (t) => { if (t.finished?.check) { t.finished.check.landed = true; store.put(t); } }); },
    /** A message waits for a session that is closed: the runtime reopens it. */
    reopenFor(project: string, id: string): void {
      change(project, id, (t) => {
        if (!t.holder || t.op) return;
        t.op = { what: "reopen", by: DAEMON, at: deps.now(), before: { ...t.holder } };
        save(t, "session.asked", `Asked to reopen ${holderSays(t)}`, DAEMON);
      });
    },
    prFound(project: string, id: string, url: string, state: "open" | "merged" | "closed", draft?: boolean): void {
      change(project, id, (t) => {
        if (t.pr) return;
        setPr(t, url);
        save(t, "pr.open", `PR open: ${url}`, DAEMON);
      });
      internal.prState(project, id, state, draft);
    },
    /** `draft`: undefined when the one who asked could not tell; then what the card says stays. */
    prState(project: string, id: string, state: "open" | "merged" | "closed", draft?: boolean): void {
      change(project, id, (t) => {
        if (!t.pr) return;
        const is = state === "open" && (draft ?? !!t.pr.draft);
        if (!!t.pr.draft !== is) { if (is) t.pr.draft = true; else delete t.pr.draft; store.put(t); }
        if (t.pr.state === state) return;
        t.pr = { ...t.pr, state, at: deps.now() };
        save(t, `pr.${state}`, `PR ${state}: ${t.pr.url}`, DAEMON);
      });
    },
    /** #1327: what GitHub says about a ticket of the card. */
    ticketRead(project: string, id: string, url: string, is: { title: string; state: "open" | "closed" }): void {
      change(project, id, (t) => {
        const was = t.ticketState?.[url];
        if (was?.state === is.state && was.title === is.title) return;
        t.ticketState = { ...t.ticketState, [url]: is };
        // That an open ticket is open is no news.
        if ((was?.state ?? "open") === is.state) store.put(t);
        else save(t, "task.ticket", `Ticket ${ticketsIn(url)[0]?.key ?? url} ${is.state === "closed" ? "closed" : "opened again"}`, DAEMON);
      });
    },
    settle(project: string, id: string, messageId: string, state: "delivered" | "not-delivered", reason?: string): void {
      change(project, id, (t) => {
        const m = t.messages.find((x) => x.id === messageId);
        if (!m || m.state === state || m.state === "delivered") return;
        // A stop that "Undo" took back can have been on its way already.
        const late = state === "delivered" && m.takenBack;
        if (late) { delete m.reason; delete m.takenBack; }
        Object.assign(m, { state, settledAt: deps.now(), ...(reason ? { reason } : {}) });
        if (state === "delivered" && t.turn && t.turn.at <= m.at) delete t.turn; // it has something to take up
        if (state === "delivered" && t.op?.what === "message") delete t.op;
        if (state === "delivered" && m.kind === "stop" && late) goOn(t, "daemon");
        save(t, `message.${state}`, `Message (${m.kind}) ${state === "delivered" ? "delivered" : `not delivered: ${reason ?? "unknown"}`}`, DAEMON);
      });
    },
    /** The session is there after all: what it missed (`why`: only for this reason) goes out like any other message. */
    requeue(project: string, id: string, why?: string): void {
      change(project, id, (t) => {
        const last = t.messages.map((m) => m.state).lastIndexOf("delivered");
        for (const m of t.messages.slice(last + 1)) if (m.state === "not-delivered" && (!why || m.reason === why) && m.kind !== "stop" && m.kind !== "nudge" && !oldStep(t, m)) { m.state = "pending"; m.at = deps.now(); delete m.reason; delete m.settledAt; }
        store.put(t);
      });
    },
    /** A message from the daemon to a task's session (a crew's report to its captain). */
    post(project: string, id: string, kind: PlannerMessage["kind"], from: string, text: string, o: Pick<PlannerMessage, "opens"> = {}): void {
      change(project, id, (t) => { message(t, kind, from, text); Object.assign(t.messages.at(-1)!, o); store.put(t); });
    },
    /** Boot: a start that was running when the daemon stopped cannot be trusted; it is offered again. */
    recover(project: string): void {
      for (const t of store.list(project)) {
        if (t.setup && t.finished) { delete t.setup; store.put(t); }
        else if (step(t, "start")?.state === "running") internal.stepFailed(project, t.id, "start", "the daemon stopped while the session was being started");
        const stopped = "the daemon stopped while this was running";
        // Its reviewer went with the daemon: asked again at once, and not counted.
        if (t.planReview?.state === "running") { t.planReview = { ...t.planReview, state: "missed", at: 0, findings: [stopped] }; store.put(t); }
        if (compacting(t)) internal.compactOver(project, t.id, stopped);
        else if (t.op && !t.op.failed) internal.opFailed(project, t.id, t.op.what, stopped);
        const s = t.finishing?.steps.find((x) => x.state === "running" && !x.session);
        // Before review nobody has to decide: the step is run again. A step of Done may have merged; the operator looks.
        if (s && t.finishing!.phase === "pre") { s.state = "waiting"; delete s.proc; store.put(t); }
        else if (s) internal.workflowFailed(project, t.id, t.finishing!.at, s.name, "the daemon stopped while it ran", { stay: true });
      }
    },
    /**
     * The project joined, left or changed its group. Its goals go with it: its own ones move into the new scope with
     * their ids; of a group that others still use, it takes its own copy of each goal its tasks are linked to.
     * Written to the new place before it leaves the old one, so a stop in between loses nothing.
     */
    syncScope(project: string): void {
      const now = deps.scopeOf(project);
      const was = store.meta(project).scope;
      if (was === now) return;
      if (was) {
        const shared = was.startsWith("group:") && deps.projectsOf(was).some((p) => p !== project);
        const where = now.startsWith("group:") ? `the group ${now.slice(6)}` : project;
        const linked = store.list(project).filter((t) => t.goal);
        for (const g of store.goals(was)) {
          if (!shared) {
            const moved = { ...g, scope: now };
            if (g.state === "open") saveGoal(project, moved, "goal.moved", `Goal went with ${project} to ${where}`, DAEMON); else store.putGoal(moved);
            store.removeGoal(was, g.id);
            continue;
          }
          const mine = linked.filter((t) => t.goal === g.id);
          if (!mine.length) continue;
          const copy = { ...g, id: store.newGoalId(), scope: now, history: [...g.history] };
          saveGoal(project, copy, "goal.created", `${project} left ${was.slice(6)} and keeps its own copy of ${g.id}`, DAEMON);
          for (const t of mine) { t.goal = copy.id; save(t, "task.linked", `Linked to the copy ${copy.id} of ${g.id}: ${g.text}`, DAEMON); }
        }
      }
      store.patchMeta(project, { scope: now });
      refreshTold(project);
    },
    /** The open goals whose tasks have all become done since the last look, each with the task done last. */
    goalsAllDone(project: string): (Pick<PlannerGoalView, "followUps" | "live"> & { goal: PlannerGoal; task: PlannerTask })[] {
      const scope = deps.scopeOf(project);
      const tasks = deps.projectsOf(scope).flatMap((p) => store.list(p));
      const news: ReturnType<typeof internal.goalsAllDone> = [];
      for (const g of store.goals(scope)) {
        if (g.state !== "open") continue;
        const { allDone, followUps, live } = goalView(g, tasks, dayOf(deps.now()));
        if (allDone === !!g.allDoneAt) continue;
        if (!allDone) { delete g.allDoneAt; store.putGoal(g); continue; }
        g.allDoneAt = deps.now();
        store.putGoal(g);
        const task = tasks.filter((t) => t.goal === g.id && t.stage === "done").sort((a, b) => b.endedAt! - a.endedAt!)[0];
        store.append({ at: deps.now(), project: task.project, goal: g.id, kind: "goal.all-done", text: `All tasks are done: ${g.text}`, by: DAEMON });
        news.push({ goal: g, task, ...(followUps ? { followUps } : {}), ...(live ? { live } : {}) });
      }
      return news;
    },
    /** #1342: the open goals whose plan has come to its next phase since the last look, when that has cards to start. */
    phasesReady(project: string): { goal: PlannerGoal; phase: PlannerPhase; project: string }[] {
      const scope = deps.scopeOf(project);
      const tasks = scopeTasks(scope);
      const news: { goal: PlannerGoal; phase: PlannerPhase; project: string }[] = [];
      for (const g of store.goals(scope)) {
        if (g.state !== "open") continue;
        const phases = phasesOf(g, tasks, stacks);
        const at = phases.length ? phaseNow(phases) : undefined;
        const was = g.phaseAt ?? 1;
        // t94: a card of the phase it is in had no branch to build on, and now one can start.
        const cur = phases.find((p) => p.n === at), held = cur?.held && cur.state !== "ready" ? at : undefined;
        const freed = !!at && g.phaseHeld === at && cur?.state === "ready";
        if (g.phaseHeld !== held) { if (held) g.phaseHeld = held; else delete g.phaseHeld; store.putGoal(g); }
        if ((at ?? 1) === was && !freed) continue;
        // t94: its turn has come, and it cannot start yet: it is told when it can.
        if (at && at > was && cur?.state === "waits") continue;
        if (at) g.phaseAt = at; else delete g.phaseAt;
        store.putGoal(g);
        const phase = cur;
        if (!at || at < was || phase?.state !== "ready") continue;
        const { project: of } = phase.cards.find((c) => c.startable)!;
        store.append({ at: deps.now(), project: of, goal: g.id, kind: "goal.phase-ready", text: `Phase ${at} can start: ${g.text}`, by: DAEMON });
        news.push({ goal: g, phase, project: of });
      }
      return news;
    },
    /** A due date passed while the task was open. */
    roll(project: string, today: Day): void {
      for (const t of store.list(project)) {
        if (!t.due || t.due >= today || t.rolledFor === t.due || t.stage === "done" || t.stage === "dropped") continue;
        t.rollovers++;
        t.rolledFor = t.due;
        save(t, "task.rolled", `Its due date ${t.due} passed`, DAEMON);
      }
    },
  };

  /** t35: is this card built on a reading that the operator has not seen yet? */
  const localOnly = (t: PlannerTask) => !!t.unsure && isAuto(t);

  /** The card this session holds, by its own id or by what squadrant started it with. */
  const heldBy = (project: string, by: PlannerActor): PlannerTask | undefined => {
    const { who, held } = identify(project, by);
    return held ?? ((who.role === "captain" || who.role === "crew") && who.task ? store.get(project, who.task) : undefined);
  };

  /** t94: what its session is told about the branch it starts from. */
  const stackLines = (t: PlannerTask): string[] => stackSays(t, store.list(t.project));

  return { apply, mayReport, startsFrom, heldBy, notEdited, tells, relatedLines, stackLines, localOnly, internal };
}

const STEP_NAME: Record<SetupStepKey, string> = { saved: "saving", judge: "judging how hard it is", start: "starting the session", pickup: "picking the task up" };

export type PlannerEngine = ReturnType<typeof createPlannerEngine>;

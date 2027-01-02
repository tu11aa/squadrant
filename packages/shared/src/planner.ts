// src/planner.ts — #1298: task records, goals, and the one read / one door of the commander way of working.
//
// The daemon is the only writer. Everything else reads `PlannerBoard` (request `planner-board`) and changes
// things by sending one `PlannerAction` (request `planner-do`). The commander, the CLI and the MCP tools use
// exactly these two; the dashboard board (#1269) is meant to use them unchanged.
import path from "node:path";
import type { FaultCause } from "./patrol.js";
import { isolatedConfigDir } from "./lib/state-paths.js";
import { workspaceRoot } from "./workspace.js";

/** Local calendar day, `YYYY-MM-DD`. */
export type Day = string;

/** Where a task is. "Waiting for the operator" is never stored: see `PlannerCard.waiting`. */
export type PlannerStage = "backlog" | "planning" | "progress" | "done" | "dropped";
export type PlannerColumn = PlannerStage | "waiting";
export type PlannerDifficulty = "hard" | "easy";
export type PlannerHorizon = "day" | "week" | "month";
export type PlannerGoalState = "open" | "reached" | "let-go" | "deleted";

/** Who made a change. `session` is an agent session squadrant knows nothing about. */
export type PlannerRole = "operator" | "commander" | "captain" | "crew" | "session" | "daemon";
/**
 * Through what. `commander` = the commander passed on the operator's word. `automatic` and `patrol` are the daemon's
 * own decisions and repairs while the project's mode says so (t35): never the operator's word.
 */
export type PlannerVia = "cli" | "mcp" | "commander" | "tab" | "board" | "daemon" | "automatic" | "patrol";

/**
 * t35, per project. `manual`: the operator decides everything. `automatic`: the daemon decides for the goals of the
 * run. Absent on the record means manual. Hanging work is Patrol's, a switch of its own, in both.
 */
export type PlannerMode = "manual" | "automatic";
export const PLANNER_MODES: readonly PlannerMode[] = ["manual", "automatic"];

export interface PlannerActor {
  role: PlannerRole;
  via: PlannerVia;
  /** The task the acting captain or crew holds. */
  task?: string;
  sessionId?: string;
  /** The operator's own words, when a session passes them on. */
  word?: string;
}

/** The session that holds a task. */
export interface PlannerHolder {
  role: "captain" | "crew" | "session";
  /** Session name: the tab is `⚓ <project>:<name>` for a captain, `🔧 <project>:<name>` for a crew. */
  name: string;
  agent: string;
  model?: string;
  sessionId?: string;
  /** Set when the holder is a control-plane crew: its `TaskRecord` id. */
  crewTaskId?: string;
  /** Set when the holder runs on a side-session record (captains, promoted sessions). */
  side?: string;
  cwd?: string;
  /** A session the operator opened: its own peer socket and the tab it runs in. */
  socket?: string;
  pane?: { workspaceId: string; surfaceId: string };
  startedBy: PlannerActor;
  startedAt: number;
}

export interface PlannerQuestion {
  text: string;
  askedAt: number;
  /** `captain`: the crew's captain answers it. `operator`: only the operator can. */
  for: "captain" | "operator";
  passedUpAt?: number;
  /** What the captain added when it passed the question up. */
  note?: string;
  /** Automatic mode must not answer it: it cannot be undone, or lies outside the task. */
  mustWait?: true;
}

/** A choice that is normally the operator's, made by the task's session while automatic mode was on. */
export interface PlannerDecision { at: number; choice: string; picked: string; why: string; undo?: string }

/** t35: the planner could not tell what is wanted: why, and the reading it would build. The operator's go clears it. */
export interface PlannerUnsure { why: string; reading: string }

export type SetupStepKey = "saved" | "judge" | "start" | "pickup";
export interface PlannerSetupStep {
  key: SetupStepKey;
  who: "operator" | "commander" | "daemon" | "captain" | "crew" | "session";
  state: "waiting" | "running" | "ok" | "failed";
  at?: number;
  reason?: string;
}
/** The recorded steps between "the task is saved" and "a session works on it". */
export interface PlannerSetup {
  as?: "captain" | "crew";
  /** Who asked, told when a step fails. */
  by?: PlannerActor;
  steps: PlannerSetupStep[];
}

/** A message for the task's session. The record is the truth; the session gets one ordinary message. */
export interface PlannerMessage {
  id: string;
  kind: "brief" | "goal" | "redo" | "stop" | "plan-accepted" | "plan-revise" | "answer" | "crew-report" | "crew-question" | "note" | "nudge" | "step";
  from: string;
  text: string;
  at: number;
  state: "pending" | "delivered" | "not-delivered";
  reason?: string;
  settledAt?: number;
  /** Who asked, told when it does not arrive. */
  by?: PlannerActor;
  /** A stop taken back by "Undo": it is not what the card says about the session. */
  takenBack?: true;
  /** A session that is closed is opened for it. */
  opens?: true;
}

/** `draft`: open, and not yet marked ready for review. */
export interface PlannerPr { url: string; number?: number; state: "open" | "merged" | "closed"; at: number; draft?: true }

/**
 * What squadrant does to the task's session outside its setup (start) and its closing (end): who asked, since
 * when, and why it failed. Gone once it worked.
 */
export interface PlannerOp {
  what: "reopen" | "close" | "answer" | "message" | "compact";
  by: PlannerActor;
  at: number;
  failed?: string;
  /** reopen: the holder as it was, put back when it fails. */
  before?: PlannerHolder;
  /** answer: the picked row of the dialog. */
  option?: string;
  /** compact (t86): before it works on what a review found, or in the middle of its work. Absent: before it builds its accepted plan. */
  for?: "findings" | "work";
}

/** What squadrant itself found in the task's worktree when its session reported finished. */
export interface PlannerCheck {
  at: number;
  /** Has the branch commits of its own? Without them nothing else is checked and Done runs no workflow. */
  code: boolean;
  cwd: string;
  branch?: string;
  /** The commit that was checked; Done uses exactly this one. */
  sha?: string;
  base?: string;
  /** `none`: the repo declares no verify steps, or the gate is off. */
  evidence?: "green" | "none";
  liveCheck?: string;
  /** Commits came after the live check. */
  liveCheckOlder?: true;
  /** Why there was no live check. */
  noLiveCheck?: string;
  /** Only of the live check of a whole goal (t67). Absent in reports from before. */
  liveResult?: PlannerLiveResult;
  /** `none`: no pull request yet, or a repo without checks. */
  ci?: "green" | "none";
  /** The file with the pull request's title (first line) and body. */
  prText?: string;
  /** Only on a card that Patrol made: what of its dangerous list the changed files are. Empty: looked, and nothing. */
  dangers?: string[];
  /** t51, work without code in the project's own checkout: what lay there, and what its session said about it. */
  left?: { says: string; why: string };
  /** t51: that checkout as it was then, to see work that is done there later: its commit, and a mark of the files that were not committed. */
  lay?: { sha: string; files: string };
  /** t94: the base has this commit, though no pull request says so. Looked up only in a project that stacks. */
  landed?: true;
}

/**
 * t94: the card starts from the branch of another card of its goal, whose pull request is not merged yet. Gone when its
 * branch stands on the base again.
 */
export interface PlannerStack {
  /** The card below, of the same project, and its branch when this one started. */
  on: string;
  branch: string;
  /** The branch the whole stack goes into. */
  into?: string;
  /** Only for the live check of a goal: more cards that are not merged, which it takes in locally. */
  also?: string[];
  /** The card below was merged as this commit, which is not made of the commits this branch has: it has to be taken in. */
  squash?: string;
  /** With `squash`: the last commit of the card below as it was merged, when it has work that this branch did not have then. */
  tip?: string;
}

/** One step of a project's Done workflow: a command the daemon runs, or an instruction for the task's session. */
export interface PlannerWorkflowStep {
  name: string;
  run?: string;
  session?: string;
  /** session: the command that proves the result. */
  check?: string;
  timeoutMs: number;
  /** The review by a fresh agent, without which automatic mode does not switch on. */
  review?: true;
  /** t94: puts the pull request in the stack. A project with this step starts the next phase before the merge. */
  stack?: true;
}
export interface PlannerRunStep extends PlannerWorkflowStep {
  state: "waiting" | "running" | "ok" | "failed";
  at?: number;
  reason?: string;
  /** session: it reported the step done; the check is what is left. */
  reported?: true;
  /** The command that runs now: its process group and when that started, so that a daemon that comes back can end it. */
  proc?: { pid: number; start: string };
  /** t86: a review that stopped the card: the blockers that are still open after their tries. */
  blockers?: string[];
}
/**
 * Steps of the project's own that are being carried out for a task. `phase: "pre"`: the work passed the local gate,
 * and these run before the operator is asked to look at it. Without a phase: the operator said "done", and these run
 * before the task is. Gone once they are through, or were stopped.
 */
export interface PlannerRun {
  at: number;
  by: PlannerActor;
  phase?: "pre";
  /** t35: of the steps before review only the review (an unsure card), or the ones that were left out then. */
  only?: "review" | "left";
  keepSessions?: boolean;
  /** Its first step was started: from here on a merged pull request may be its own doing. */
  begun?: true;
  steps: PlannerRunStep[];
}

/** The session of an open task that ended: `told` once the history has it, or squadrant's own closing explains it. */
export interface PlannerSessionEnd { at: number; told?: boolean }

/** t35: why a patrol looked at a card. */
export const PATROL_CAUSES = ["no-report", "silent", "session-gone", "action-failed", "not-delivered", "merged-unreported", "dialog", "no-life"] as const;
export type PlannerPatrolCause = (typeof PATROL_CAUSES)[number];
/** How often a patrol repaired a cause since the card last made progress; `told`: the commander got it. */
export interface PlannerRepair { n: number; at: number; told?: number }

/** One finding of the last patrol that the scripts could not solve. */
export interface PlannerPatrolLeft { task: string; cause: PlannerPatrolCause; says: string }
/** t35: the patrol of one project. */
export interface PlannerPatrolView {
  at?: number;
  next?: number;
  last?: { found: number; repaired: number; left: PlannerPatrolLeft[] };
}

/**
 * t57: a fresh agent reads a plan before automatic mode accepts it. `plan`: the `at` of the plan it read. `failed` and
 * `missed` count over the plans of the card, until one is accepted or the operator does something with it.
 */
export interface PlannerPlanReview {
  plan: number;
  /** `missed`: the reviewer gave no answer; it is asked again. `operator`: only they may accept this one. */
  state: "running" | "passed" | "failed" | "missed" | "operator";
  at: number;
  failed: number;
  missed: number;
  /** Which agent and model. */
  by?: string;
  findings?: string[];
}

/**
 * t65: what the last review of the work that was completed left for the next one, which reads only what changed since
 * `sha`. `card`: digest of the card's text it was held against; `notes`: what it read and found in order.
 */
export interface PlannerLastReview {
  sha: string; at: number; card: string; notes: string;
  /** Only on cards reviewed before t86; since then the findings are in `PlannerTask.rounds`. */
  findings?: string[];
  /** Only for a card that Patrol made: does the reviewer call the fix safe? `unsafe`: why not. Absent: it did not say. */
  safe?: boolean; unsafe?: string;
}

/** t86: `blocker` keeps the card from merging, `bug` can wait for a card of its own, `minor` is only written down. */
export const FINDING_LEVELS = ["blocker", "bug", "minor"] as const;
export type PlannerFindingLevel = (typeof FINDING_LEVELS)[number];
/**
 * One finding of a review, from the round it was made in until it is settled. `open`: the next review looks at it again.
 * `follow-up`: it has a card of its own (`card`). `disproved`: a second agent showed that it is wrong. `noted`: minor.
 */
export interface PlannerFinding {
  /** `F<n>`, over all rounds of the card. */
  id: string;
  level: PlannerFindingLevel;
  /** Every place of it that the review named; empty when it named none. */
  where: string;
  what: string;
  /** How to see that it is solved. */
  check?: string;
  /** The round that found it, and when. */
  round: number;
  at: number;
  /** How many times its session was told to solve it. */
  tries: number;
  state: "open" | "fixed" | "follow-up" | "allowed" | "disproved" | "noted";
  /** Another old place of this earlier finding. */
  caseOf?: string;
  /** The card that takes it over. */
  card?: string;
  /** The last word on it: what is still wrong, or why it is settled. */
  says?: string;
}
/** t86: the reviews of a card. `n`: rounds so far, as their files are numbered; `loop`: rounds since the count began again. */
export interface PlannerRounds { n: number; loop: number; findings: PlannerFinding[] }

/**
 * Patrol made this card for a fault of squadrant and started a healer for it. Patrol accepts a safe plan and says done
 * for a safe fix by itself (`via: "patrol"`), on Manual too; anything else on it waits for the operator like any card.
 */
export interface PlannerFault {
  id: string;
  /** What the healer said about the cause; without it no plan is taken. */
  cause?: FaultCause;
  /** 1 or 2: after the second one the operator decides. */
  attempt: number;
  /** Its healer said that the operator is needed (no cause, dangerous): it cannot take that back itself. */
  called?: string;
  /** The operator decided something about this fix: from then on it is theirs, and Patrol accepts and ends nothing here. */
  yours?: number;
  /** The note of the first finished report of this attempt: a later one may only say why it is sent again. */
  fix?: string;
}

export interface PlannerTask {
  /** `t<n>`, unique in its project. */
  id: string;
  project: string;
  title: string;
  /** The whole task as given; the brief of its session. */
  text: string;
  stage: PlannerStage;
  createdAt: number;
  createdBy: PlannerActor;
  updatedAt: number;
  difficulty?: PlannerDifficulty;
  /** One line: why the commander judged it so. */
  difficultyWhy?: string;
  parent?: string;
  /** Step number of the parent's plan: "1", "2.1", "2.2" (2.1 and 2.2 run in parallel). On a goal's own card: its phase in the goal's plan (#1342). */
  step?: string;
  /** Goal id. Only a parent task stores one; a child takes its parent's (`PlannerCard.goalId`). */
  goal?: string;
  due?: Day;
  /** How many times the task's own due date passed while it was open. */
  rollovers: number;
  rolledFor?: Day;
  holder?: PlannerHolder;
  setup?: PlannerSetup;
  question?: PlannerQuestion;
  /** `proto`: a page, or a folder with an index.html. */
  plan?: { note: string; /** t73: there is no plan, and why: its captain built one clear change at once. */ skipped?: string; path?: string; proto?: string; handoff?: string; at: number; acceptedAt?: number; /** The verdict of a healer's plan: exactly one of them, with the reason. */ safe?: string; danger?: string; /** Patrol accepted it, not the operator. */ acceptedBy?: "patrol" };
  planReview?: PlannerPlanReview;
  finished?: { note: string; report?: string; at: number; for: "captain" | "operator"; check?: PlannerCheck; /** Its steps before review had one marked as the review by a fresh agent, and it passed. */ reviewed?: true };
  /** A crew's work was checked; kept until its signal arrives. */
  checked?: PlannerCheck;
  finishing?: PlannerRun;
  /** The local gate refused its last finished report: what is missing. Gone with the next report that is taken. */
  gate?: { text: string; at: number };
  /**
   * A step failed (`pre`: before review, `done`: of Done), or the base moved under work that waited for the operator
   * (`review`): the task's session was told and solves it. `n`: failures in a row; after 3 the operator decides, and the failed step stays in `finishing`. Gone
   * when the steps are through. `review`: the findings of a review were sent, which count for themselves (`rounds`)
   * and leave `n` as it was. `below` (t94): nothing failed; the card it builds on changed, and it takes that in.
   */
  fixing?: { phase: "pre" | "done" | "review"; step: string; reason: string; at: number; n: number; files?: string[]; review?: true; below?: true };
  lastReview?: PlannerLastReview;
  rounds?: PlannerRounds;
  /**
   * t86: the daemon made this card for what the reviews of `of` could not get solved, while that card belonged to `goal`,
   * or such a card was merged into it. On a `PlannerCard` it is computed (t87): also for what the live check `of` a goal
   * found, and `goal` is the one that `of` belongs to now.
   */
  followUp?: { of: string; goal?: string };
  /** The operator said "done" and it could not be carried out yet: Done goes on by itself when the steps before review are through. Taken back by a redo, a drop or a move. `ran` (t94): it was done already and came back for a change below it, so the steps of Done do not run again. */
  doneWord?: { at: number; by: PlannerActor; keepSessions?: boolean; ran?: true };
  gaveUp?: { reason: string; at: number; for: "captain" | "operator" };
  decided?: PlannerDecision[];
  /** Automatic mode leaves the card alone until the operator does something with it. */
  parked?: { at: number; reason: string; by: PlannerActor };
  /** Questions automatic mode answered since the operator, an accepted plan or a finished report. */
  autoAnswers?: number;
  /** t35: what patrols tried; gone when the card makes progress. */
  repairs?: Partial<Record<PlannerPatrolCause, PlannerRepair>>;
  /** t35: when the work is finished, in the operator's words. */
  doneWhen?: string;
  unsure?: PlannerUnsure;
  fault?: PlannerFault;
  /** t57: this card is the live check of its whole goal, made by automatic mode when the other cards were done. */
  checksGoal?: true;
  stack?: PlannerStack;
  /** Steps before review that were left out because the card is unsure; they run when the operator says done. */
  preLeft?: true;
  /**
   * #1318: the operator gave its session something while the card waited for them (finished, a plan, a stopped step).
   * What it waits with is kept, and the card is at work until the daemon has seen if anything changed. `words`: the
   * last ones, at `at`; `edited`: when the session last brought title and text up to them; `told`: the hook said so.
   * After the report was taken back it stays until the next one, which needs the edit.
   */
  more?: { at: number; words: string; edited?: number; told?: true };
  /** Asked to stop at a safe point; cleared when its session's turn ends. */
  stopping?: { at: number };
  /** The task ended, or went back to the backlog: its session is closed when its turn is over. `now`: the operator said not to wait. `failed`: it could not be closed. */
  closing?: { at: number; now?: boolean; failed?: string; by?: PlannerActor };
  op?: PlannerOp;
  pr?: PlannerPr;
  /** What its session made for it and where it is: tickets, further pull requests, pages. */
  links?: { url: string; title?: string; at: number }[];
  /** Files and folders on this machine that were put on the card (absolute paths). */
  files?: { path: string; title?: string; at: number }[];
  /** Ids of cards of the same project that are related to this one. Both records hold the link; it orders and blocks nothing. */
  related?: string[];
  /** #1327: title and state of its GitHub issues as last read, by address. */
  ticketState?: Record<string, { title: string; state: "open" | "closed" }>;
  /** #1327: this card was dropped because its work went into that one. */
  mergedInto?: string;
  messages: PlannerMessage[];
  /** t86: how large its context was when squadrant last set out to compact it at work; `asked`: it was told to end its turn for that. */
  trim?: { tokens: number; asked?: true };
  /** The last thing the operator typed in this task's session (cut to a sane length). */
  operatorPrompt?: { at: number; text: string };
  /** Prompts the session scheduled for itself (a wakeup, a loop): nobody typed them when they arrive. */
  ownPrompts?: string[];
  /** The last turn end of its captain or crew, until something reaches the session again. `waits`: a background task or a wakeup of its own is running. */
  turn?: { at: number; waits?: boolean };
  /** t49: a turn of its captain or crew began then and has not reported its end. Idle with this set: somebody cut it off (Esc, a denied permission). */
  began?: number;
  /** t49: the last words of this crew went to its captain then; it is the captain's turn. */
  turnTold?: number;
  /** It was asked once for its missing report; `silentAt`: it ended a turn without one again. `cut`: nobody asked it, its turn was cut off (t49); `asks`: the crew that waited for its answer then. Cleared by any news from outside, one of a `cut` only with its next turn. */
  nudge?: { at: number; silentAt?: number; cut?: true; asks?: string };
  /** When squadrant itself last set out to close this task's session, and the last time that session was seen to end. */
  closedAt?: number;
  end?: PlannerSessionEnd;
  /** `squadrant crew answer` is answering its dialog: that answer is not the operator's word. */
  carried?: { at: number };
  /** The goal facts the session was last told. */
  told?: string;
  endedAt?: number;
  /** The parent this child was dropped with: reopening that parent brings it back (#1303). */
  droppedWith?: string;
  /** The captain's card this one went to the backlog with (#1318): that captain is told when it starts again. */
  asideWith?: string;
  /** What a drop ended, kept so that "Undo" can put the card back (#1303). `withdrawn`: ids of the messages it stopped. */
  beforeDrop?: Pick<PlannerTask, "stage" | "finished" | "gaveUp" | "question" | "setup" | "stopping" | "op" | "preLeft"> & { withdrawn: string[] };
  /** It ended and the operator kept its session open: "Close session" closes it later (#1305). */
  sessionKept?: boolean;
}

/** t35: a goal's place in the run of automatic mode. */
export interface PlannerGoalRun {
  at: number;
  place: number;
  /** It may go: the operator said so, or the wait for them was over. */
  goAt?: number;
  by: PlannerActor;
  /** The planner's safer plan, in the form of goal.order; applied when nobody says go in time. */
  safer?: { order: string; at: number };
  /** Nobody said go: one card at a time. */
  saferSince?: number;
  /** The wait was over and there was no plan to run. */
  noPlanAt?: number;
  checkAsked?: number;
  where?: PlannerWhere;
  check?: { verdict: PlannerVerdict; text: string; at: number };
  /** Only on the board: when the safer plan starts. */
  waitsUntil?: number;
}
/** t57: where the work of a goal's cards is, as last looked up. */
export interface PlannerWhere { at: number; rows: PlannerWhereRow[] }
/** One of the three facts over all cards of a goal, in words. `state`: unknown when none is there and some could not be looked up. */
export interface PlannerWhereRow { what: "Merged" | "In a build" | "Running on this machine"; has: number; of: number; state: "yes" | "part" | "no" | "unknown"; says: string }
export type PlannerVerdict = "met" | "partly" | "not met";

export interface PlannerGoal {
  /** `g<n>`, unique in its scope. */
  id: string;
  /** `group:<name>` or `project:<name>`. */
  scope: string;
  text: string;
  horizon: PlannerHorizon;
  deadline: Day;
  state: PlannerGoalState;
  createdAt: number;
  carried: number;
  /** Since when all its tasks are done; kept so that the operator is told once. */
  allDoneAt?: number;
  /** t35: it is in the run of automatic mode. `place`: its order there; `goAt`: it may go. */
  run?: PlannerGoalRun;
  /** #1342: the phase its plan had come to at the last look; kept so that the operator is told once when the next one can start. */
  phaseAt?: number;
  /** t94: the phase it is in, while no card of that can start for want of a branch to build on; kept so that the operator is told once when one can. */
  phaseHeld?: number;
  history: { at: number; by: PlannerActor; text: string }[];
}

/** One line of the append-only log. Notifications, history and the daily log are read from these. */
export interface PlannerEvent {
  seq: number;
  at: number;
  project: string;
  task?: string;
  goal?: string;
  kind: PlannerEventKind;
  /** One plain sentence. */
  text: string;
  by: PlannerActor;
  /** A failure (t81): the step it was in. */
  step?: string;
  /** What broke by itself, in words: a time limit, a crash, a tool that did not run. */
  broke?: string;
  /** What said no to the work, one entry per thing, without details. */
  said?: string[];
  /** t86: the step did what it is for and the operator decides now, as at a blocker of a review: no fault of squadrant. */
  decision?: true;
}

export type PlannerEventKind =
  | "task.created" | "task.edited" | "task.attached" | "task.merged" | "task.ticket" | "task.stacked" | "task.judged" | "task.moved" | "task.linked" | "task.due" | "task.rolled"
  | "task.done" | "task.redo" | "task.dropped" | "task.reopened" | "task.stop-asked" | "task.stopped" | "task.more" | "task.waits-again"
  | "setup.step" | "setup.failed" | "setup.retried"
  | "report.asked-for" | "report.missing"
  | "session.started" | "session.closed" | "session.close-failed" | "session.resumed" | "session.asked" | "session.compacted" | "session.failed" | "session.ended" | "session.taken" | "session.dismissed"
  | "question.asked" | "question.passed-up" | "question.answered"
  | "plan.ready" | "plan.accepted" | "plan.skipped" | "plan.revise" | "plan.reviewed"
  | "report.finished" | "report.gave-up" | "report.refused" | "report.taken-back"
  | "workflow.started" | "workflow.step" | "workflow.failed" | "workflow.sent-back"
  | "message.delivered" | "message.not-delivered"
  | "pr.open" | "pr.merged" | "pr.closed"
  | "goal.created" | "goal.edited" | "goal.moved" | "goal.carried" | "goal.let-go" | "goal.reached" | "goal.deleted" | "goal.reopened" | "goal.all-done" | "goal.phase-ready"
  | "chat.asked" | "chat.answered" | "chat.failed"
  | "goal.proposed" | "goal.safer" | "goal.no-plan" | "goal.live-check" | "goal.check-asked" | "goal.checked" | "workflow.review-added"
  | "mode.changed" | "goal.included" | "goal.go" | "goal.excluded" | "task.parked" | "task.unparked" | "report.decided"
  | "run.started" | "run.paused" | "run.ended" | "settings.changed" | "workflow.saved"
  | "patrol.ran" | "patrol.repaired" | "patrol.failed" | "fault.cause";

/** t67: what a live check of a whole goal found about the "done when" lines of its cards: all hold, some do not or could not be tried, none does. */
export type PlannerLiveResult = "holds" | "partly" | "does not hold";
/** `not made`: its session said why it could not be made. */
export type PlannerLiveFound = PlannerLiveResult | "not made";

/** What a session says about its own work when it reports finished. `liveResult`: as it came, one of `PlannerLiveResult` or not. `leftWork`: whose the work is that lies in the project's own checkout, or why it stays there. */
export interface PlannerClaim { liveCheck?: string; noLiveCheck?: string; liveResult?: string; prText?: string; worktree?: string; leftWork?: string }

// ── the one door ─────────────────────────────────────────────────────────────

export type PlannerAction =
  /**
   * Anyone may file a task; `start` runs the setup steps. `ticket`: its address, or null for "looked, there is none"; an
   * agent has to say one of them for a card without a parent (#1327). `split`: another open card has that ticket too, on purpose.
   */
  | { type: "task.create"; title: string; text?: string; due?: Day; difficulty?: PlannerDifficulty; why?: string; start?: boolean; goal?: string; parent?: string; step?: string; doneWhen?: string | null; unsure?: PlannerUnsure | null; ticket?: string | null; split?: boolean }
  | { type: "task.edit"; id: string; title?: string; text?: string; difficulty?: PlannerDifficulty; step?: string | null; doneWhen?: string | null; unsure?: PlannerUnsure | null }
  /**
   * Put something on the card: exactly one of `url` (made for the task; the first pull request becomes the card's PR),
   * `card` (a related card of the project) or `path` (an absolute file or folder on this machine).
   */
  | { type: "task.attach"; id: string; url?: string; card?: string; path?: string; title?: string }
  /** #1327: `id` goes into `into`, which gets its text, links and files; `id` is dropped with its record unchanged. */
  | { type: "task.merge"; id: string; into: string }
  | { type: "task.judge"; id: string; difficulty: PlannerDifficulty; why: string }
  | { type: "task.start"; id: string; as?: "captain" | "crew" }
  | { type: "task.retry"; id: string }
  /** A move between columns. Every other verb below is also reachable as a move where a move exists. */
  | { type: "task.move"; id: string; to: PlannerColumn }
  | { type: "task.accept-plan"; id: string }
  | { type: "task.revise-plan"; id: string; comment: string }
  /** `askedAt`: the question the answer was written for; refused when another one is open by now. */
  | { type: "task.answer"; id: string; text: string; askedAt?: number }
  /** Pick an option of the dialog that is open in the crew's tab. `since`: the dialog it was shown for (`waiting.since`). */
  | { type: "task.pick"; id: string; option: string; since?: number; prompt?: string }
  /** Runs the project's Done workflow first, when there is one. `noWorkflow`: only mark it done. */
  | { type: "task.done"; id: string; keepSessions?: boolean; noWorkflow?: boolean }
  | { type: "task.redo"; id: string; comment?: string }
  | { type: "task.drop"; id: string; keepSessions?: boolean }
  | { type: "task.reopen"; id: string }
  /** Take the drop back: the card goes where it was, not to the backlog. */
  | { type: "task.undo-drop"; id: string }
  | { type: "task.resume"; id: string; message?: string }
  | { type: "task.close-session"; id: string }
  | { type: "task.link"; id: string; goal: string | null }
  | { type: "task.due"; id: string; due: Day | null }
  /** Automatic mode leaves the card alone until the operator does something with it. */
  | { type: "task.park"; id: string; reason: string }
  /** t35: a message to the card's live session, from the commander or the operator. */
  | { type: "task.tell"; id: string; text: string }
  /** t35: "Run now". Refused on Manual. */
  | { type: "patrol.run" }
  // reports of the session that holds the task
  /** `safe` or `danger`, with the reason: only for a card that Patrol made for a fault, and there exactly one of them. */
  | { type: "report.plan-ready"; id: string; note: string; path?: string; proto?: string; handoff?: string; safe?: string; danger?: string }
  /** t73: one clear change needs no plan. Only from the captain of a session the operator opened, never on a card automatic mode decides for. */
  | { type: "report.no-plan"; id: string; why: string }
  /** `mustWait`: only the operator may answer it, also in automatic mode. */
  | { type: "report.ask"; id: string; question: string; mustWait?: boolean }
  /** A choice made for the operator while they are away. */
  | { type: "report.decided"; id: string; choice: string; picked: string; why: string; undo?: string }
  | { type: "report.pass-up"; id: string; note?: string }
  /** Refused until the work is checked (`PlannerCheck`). `worktree`: where the work is, when the session itself runs elsewhere. */
  | ({ type: "report.finished"; id: string; note: string; report?: string; pr?: string } & PlannerClaim)
  /** The step of the Done workflow that was given to the session. */
  | { type: "report.step-done"; id: string; note: string }
  | { type: "report.step-failed"; id: string; reason: string }
  | { type: "report.gave-up"; id: string; reason: string }
  // sessions
  /** The session becomes the captain of the task (t73). */
  | ({ type: "session.take"; id?: string; title?: string; text?: string } & PlannerSessionRef)
  | { type: "session.adopt"; sessionId: string; title?: string }
  | { type: "session.dismiss"; sessionId: string }
  // goals
  | { type: "goal.create"; text: string; horizon: PlannerHorizon; deadline?: Day }
  | { type: "goal.edit"; id: string; text?: string; horizon?: PlannerHorizon; deadline?: Day }
  | { type: "goal.carry"; id: string }
  | { type: "goal.let-go"; id: string }
  /** With open work it changes nothing and names it, unless `withOpen` says the operator has seen that. */
  | { type: "goal.reach"; id: string; withOpen?: boolean }
  | { type: "goal.delete"; id: string }
  /** The whole plan in one line: `t1 t2 > t3` (t1 and t2 side by side, then t3), or `none`. A card of another project of the group: `beta/t4`. */
  | { type: "goal.order"; id: string; order: string }
  /** Start what is still in the backlog of the phase that is ready. */
  | { type: "goal.start"; id: string }
  | { type: "goal.reopen"; id: string }
  // automatic mode
  | { type: "mode.set"; mode: PlannerMode }
  | ({ type: "settings.set" } & Partial<PlannerSettings>)
  /** The whole done.yaml of the project. `was`: the text it was edited from. */
  | { type: "workflow.save"; text: string; was: string }
  /** Put a goal in the run, or move it there: before another one, or last. */
  | { type: "goal.include"; id: string; go?: boolean; before?: string }
  | { type: "goal.go"; id: string }
  | { type: "goal.exclude"; id: string }
  /** The planning agent's plan and its safer plan, both as in goal.order. Decides nothing: the go is the operator's. */
  | { type: "goal.propose"; id: string; order: string; safer: string }
  /** What a check of the combined result of a goal found. */
  | { type: "goal.check"; id: string; verdict: PlannerVerdict; text: string }
  /** Put the standard review step under 'pre-done:' of the project's done.yaml. */
  | { type: "workflow.add-review" }
  // the chat box of the board (#1269): both sides are only events, there is no other copy
  | { type: "chat.ask"; text: string }
  | { type: "chat.reply"; text: string };

/** What a running session tells about itself when it takes a task. */
export interface PlannerSessionRef {
  sessionId: string;
  agent: string;
  cwd: string;
  socket?: string;
  workspaceId?: string;
  surfaceId?: string;
}

export interface PlannerReply {
  /** One plain sentence: what happened, and what the caller should know (open children, an open PR). */
  message: string;
  task?: PlannerTask;
  goal?: PlannerGoal;
  /** goal.reach: the open work that held it back; nothing was changed. */
  open?: string[];
}

// ── the one read ─────────────────────────────────────────────────────────────

/** What the task's session is doing. Computed from crew states and session activity, never stored. */
export type SessionLight = "none" | "starting" | "working" | "idle" | "needs" | "stalled" | "failed" | "closed";

export interface PlannerWaiting {
  kind: "question" | "dialog" | "plan" | "finished" | "gave-up" | "lost" | "silent" | "workflow" | "parked";
  text: string;
  since: number;
  /** The tab where the operator answers. */
  where?: string;
}

export type PlannerFact = "setup-failed" | "stalled" | "failed" | "session-closed" | "pr-merged-unreported" | "overdue" | "stopping" | "not-delivered" | "session-open" | "action-failed";

/** What a card shows of a related one: its number, title and what its light needs. Computed, never stored. */
export type PlannerRelatedCard = Pick<PlannerCard, "id" | "title" | "stage" | "column" | "light" | "waiting" | "setup" | "finishing" | "op">;

/** A task with everything a card shows. */
export interface PlannerCard extends PlannerTask {
  column: PlannerColumn;
  light: SessionLight;
  /** Set exactly when the task needs the operator. `column` only says where the card stands (`PLANNER_STAYS`). */
  waiting?: PlannerWaiting;
  facts: PlannerFact[];
  /** Own goal, or the parent's. */
  goalId?: string;
  relatedCards?: PlannerRelatedCard[];
  /** What its session is told about the goal and the dates; absent without a goal and a due date. */
  tells?: string;
  children?: { total: number; done: number; finished: number; blocked: number };
  lastActivityAt?: number;
  /** The git worktree its session works or worked in, while there is no PR and the folder is still on disk. */
  worktree?: string;
  /** Every GitHub, ClickUp, Linear and Jira issue link in the title, the text and the attached links. Computed, never stored. */
  tickets?: PlannerTicket[];
}
/** `title` and `state` are known for GitHub issues once the daemon has read them. */
export interface PlannerTicket { url: string; key: string; title?: string; state?: "open" | "closed" }

/**
 * One phase of a goal's plan. `through`: each card is finished or done. `ready`: every phase before it is
 * through and it has cards to start. `waits`: a phase before it is not through.
 */
export interface PlannerPhase {
  n: number;
  state: "through" | "running" | "ready" | "waits";
  /** `startable`: in the backlog, nobody is starting it, and the stack it builds on is ready for it. */
  cards: { project: string; id: string; title: string; through: boolean; startable: boolean }[];
  /** t94: why a card of it cannot start although the phases before it are through: the stack is not one line. */
  held?: string;
}

export interface PlannerGoalView extends PlannerGoal {
  /** Computed from the steps of its own cards; absent when none has one. */
  phases?: PlannerPhase[];
  /** It has tasks and none of them, nor a child of one, is open. */
  allDone: boolean;
  linked: number;
  done: number;
  daysLeft: number;
  /** Open and past its deadline: offer "carry over" or "let go". */
  leftOver: boolean;
  /** t87: what its work left open and the operator has not decided about, also when it is reached. Not among `linked`; absent when there is none. */
  followUps?: PlannerFollowUp[];
  /** t67: what the newest live check of the whole goal found, once it reported; without `result` it was reported before there was one. `old`: work of the goal is open or ended after it was made. */
  live?: { project: string; id: string; result?: PlannerLiveFound; old?: true };
}

/** A running session of a project that holds no task. */
export interface PlannerLooseSession {
  project: string;
  sessionId: string;
  agent: string;
  name: string;
  cwd: string;
  light: SessionLight;
  since?: number;
}

/** One run of automatic mode in a goal scope: from its first active goal until nothing can move without the operator. */
export interface PlannerRunView {
  scope: string;
  /** Whose folder holds the report. */
  project: string;
  startedAt: number;
  endedAt?: number;
  /** The goal whose cards are being started. */
  active?: string;
  /** The written report. */
  report?: string;
  /** Nothing new starts until then, and why. */
  pausedUntil?: number;
  pausedWhy?: string;
}

export interface PlannerBoard {
  at: number;
  today: Day;
  /** `workflow`: the names of the steps that Done runs; `pre`: of those before review; `stacks` (t94): one of those stacks the pull requests of a goal. `workflowError`: why its file cannot be used. */
  projects: { name: string; scope: string; commander: SessionLight; workflow?: string[]; pre?: string[]; stacks?: true; workflowError?: string; mode?: PlannerModeView }[];
  tasks: PlannerCard[];
  goals: PlannerGoalView[];
  loose: PlannerLooseSession[];
  /** The last run of each scope that had one. */
  runs?: PlannerRunView[];
  /** t35: per project; absent on Manual. */
  patrol?: Record<string, PlannerPatrolView>;
  /** Patrol is switched off for this machine: Automatic cannot be chosen. */
  patrolOff?: true;
}
export interface PlannerReportRow { project: string; id: string; title: string }
/** `says`: which review or live check it came from. */
export type PlannerFollowUp = PlannerReportRow & { says: string };
type Says = PlannerReportRow & { says: string };
/** t35: what one run did, decided and left, goal by goal: the report file and the Report view are made from it. */
export interface PlannerRunReport {
  run: PlannerRunView;
  at: number;
  /** t63: put together from the log, after the fact: what waited for the operator then is not known. */
  rebuilt?: true;
  pauses: string[];
  goals: {
    id: string; text: string; state: PlannerGoalState; note?: string;
    done: (PlannerReportRow & { at?: number; pr?: { url: string; state: string; number?: number }; did?: string })[];
    /** `plan`: an accepted plan (`review`: who read it before); else a choice its session recorded. */
    decided: (PlannerReportRow & { at: number; plan?: string; review?: string } & Partial<Omit<PlannerDecision, "at">>)[];
    waits: (Says & { where?: string })[];
    rest: Says[]; unchecked: Says[]; patrol: Says[];
    /** Cards with a step that failed, or whose work was sent back; `what`: each of those in words. */
    redone: (PlannerReportRow & { sentBack: number; what: string[] })[];
    /** Cards that a session of one of the goal's cards created (crews' own cards are not among them). */
    filed: Says[];
    /** t87: what its work left open; absent in reports from before, and when there is none. */
    followUps?: PlannerFollowUp[];
    /** t57: the live check of the whole goal. `evidence`: the folder or report of the run; `result`: once it reported one. */
    live?: Partial<PlannerReportRow> & { says: string; evidence?: string; result?: PlannerLiveFound };
    where?: PlannerWhere;
    /** Without a verdict it was asked for and is not there yet. */
    check?: { verdict?: PlannerVerdict; text: string };
  }[];
}

/** t63: one run in the list of runs. `cards`: for the search; `n`: how many rows each section of its report has. */
export interface PlannerRunRow {
  run: PlannerRunView;
  goals: { id: string; text: string; state: PlannerGoalState; live?: true; found?: PlannerLiveFound; check?: PlannerVerdict }[];
  cards: PlannerReportRow[];
  n: Record<"done" | "decided" | "waits" | "rest" | "unchecked" | "redone" | "followUps", number>;
}
/** The last run as it stands now, and every run of the last 30 days, the last one too, newest first. */
export interface PlannerRunHistory { last: PlannerRunReport | null; runs: PlannerRunRow[] }

/** t35: the numbers of automatic mode and the patrol; one set for the machine. */
export interface PlannerSettings { sessions: number; waitMinutes: number; keepAwake: boolean; patrolMinutes: number }
/** What the Settings tab shows of one project besides the board. */
export interface PlannerSettingsView {
  settings: PlannerSettings;
  /** Can this machine be kept awake? */
  mac: boolean;
  power?: { onBattery: boolean; percent: number };
  /** Its done.yaml. `error`: why it cannot be used. */
  file: { path: string; text: string; pre: PlannerStepView[]; done: PlannerStepView[]; error?: string };
}
export interface PlannerStepView { name: string; session?: true; review?: true }

/** Only for a project that is not on manual. */
export interface PlannerModeView { is: PlannerMode; at: number; by: PlannerActor }

export const PLANNER_MOVES: Record<PlannerColumn, readonly PlannerColumn[]> = {
  backlog: ["planning", "progress", "done"],
  planning: ["progress", "backlog", "done"],
  progress: ["backlog", "done"],
  waiting: ["backlog", "progress", "done"],
  done: ["backlog"],
  dropped: ["backlog"],
};

/**
 * The reasons to need the operator that leave a card in its stage; any other moves it to `waiting`.
 * Asking is what planning is; in progress a question stops the work.
 */
export const PLANNER_STAYS: Partial<Record<PlannerStage, readonly PlannerWaiting["kind"][]>> = { planning: ["question", "dialog"] };

/**
 * Goals, record copies and daily logs: the operator's documents. Beside the workspace root, so a dev daemon
 * or a test that moved its workspace never writes the real folder; an isolated config without one stays in
 * its own folder.
 */
export function plannerRoot(): string {
  const isolated = isolatedConfigDir();
  if (!process.env.SQUADRANT_WORKSPACE_DIR && isolated) return path.join(isolated, "planner");
  return path.join(path.dirname(workspaceRoot()), "planner");
}

/** Patrol's reports, one file a day: the operator's documents too. */
export const patrolReports = (): string => path.join(path.dirname(plannerRoot()), "patrol");

/** The goal scope of a project: its group, or itself. */
export function plannerScope(project: string, group?: string): string {
  return group ? `group:${group}` : `project:${project}`;
}

export const captainTabTitle = (project: string, name: string): string => `⚓ ${project}:${name}`;

// ── small rules over a task, read by the daemon and by Patrol ───────────────
export const hasEnded = (t: Pick<PlannerTask, "stage">): boolean => t.stage === "done" || t.stage === "dropped";
/** Is it being set up, with no step failed? */
export const inSetup = (t: PlannerTask): boolean => !!t.setup && !t.setup.steps.some((s) => s.state === "failed");
/** t49: how long a session that was cut off, or a crew that has to report, is left before somebody else hears of it. */
export const SILENT_CREW_MS = 10 * 60_000;
/**
 * t49: is this idle crew (since `idleSince`) still being looked after itself? It waits for something it started, or it is
 * asked for its report first. Its captain is not asked meanwhile. Being asked has a limit, so that a silent crew does not hold
 * its captain for good; a background task or a wakeup of its own holds it for as long as it runs.
 */
export function crewSettles(c: PlannerTask, idleSince: number | undefined, now: number): boolean {
  if (c.finished || c.gaveUp || c.question) return false;
  if (c.turn?.waits) return true;
  if (c.nudge?.silentAt || (c.turnTold && c.began === undefined)) return false;
  const since = c.began !== undefined ? idleSince : c.nudge?.at ?? c.turn?.at;
  return since !== undefined && now - since < SILENT_CREW_MS + 60_000;
}
/** The step of the Done workflow that its session works on now. */
export const sessionStep = (t: PlannerTask) => t.finishing?.steps.find((s) => s.state === "running" && !!s.session && !s.reported);
/** The review of the plan that waits now; one of an earlier plan does not count for it. */
export const reviewOf = (t: PlannerTask): PlannerPlanReview | undefined => (t.planReview?.plan === t.plan?.at ? t.planReview : undefined);
/** Its plan waits and the review of it runs or is tried again: nothing is asked of the operator, nor of its session. */
export const planInReview = (t: PlannerTask): boolean => t.stage === "planning" && !!t.plan && !t.plan.acceptedAt && !t.more && !t.parked && ["running", "missed"].includes(reviewOf(t)?.state ?? "");

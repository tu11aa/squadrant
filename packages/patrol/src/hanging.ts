// What a patrol finds hanging on the cards, and what a script does about it first. Pure: the Patrol run and the daemon
// both ask it, so that a finding is checked against the record again before anything is done.
import { crewSettles, hasEnded, inSetup, planInReview, sessionStep, type PlannerBoard, type PlannerCard, type PlannerMode, type PlannerPatrolCause } from "@squadrant/shared";

/** How long a dialog waits before the commander is asked to look. */
const DIALOG_MS = 10 * 60_000;
/** Work with no sign of life for this long is looked at. */
const LIFE_MS = 60 * 60_000;
/** A captain gets this long to answer its crew. */
const ANSWER_MS = 30 * 60_000;
/** A session that just became idle may still be about to report. */
const IDLE_MS = 60_000;
/** A card that was just asked for its report gets this long to answer. */
const ASKED_MS = 10 * 60_000;
/** A script's tries per card and cause, before the commander gets it. */
const TRIES: Record<PlannerPatrolCause, number> = { "no-report": 2, silent: 1, "session-gone": 2, "action-failed": 2, "not-delivered": 2, "merged-unreported": 2, dialog: 0, "no-life": 0 };

export interface Finding {
  project: string;
  task: string;
  cause: PlannerPatrolCause;
  /** What was seen, in words. */
  says: string;
  since: number;
  /** Automatic mode decides for this card: it may be parked when nothing brings it back. */
  run?: true;
}

/** What the board does not say: what only the daemon knows, and what the sub-process looked up. */
export interface CardFacts {
  /** A background task of the session is running. */
  background?: boolean;
  /** The operator took this crew over and drives its tab. */
  held?: boolean;
  /** Its agent's process, and whether something under it works. */
  pid?: number;
  working?: boolean;
  dialogSince?: number;
  /** When its session last wrote its conversation. */
  transcriptAt?: number;
  /** GitHub says its pull request is merged. */
  merged?: boolean;
}
export interface PatrolFacts {
  /** Keyed `project/id`. */
  cards: Record<string, CardFacts>;
  /** When the machine last woke, or the daemon started: nothing was heard before it. */
  awakeSince?: number;
}

export type Repair = "ask" | "reopen" | "retry" | "resend" | "tell-merged";
const REPAIR: Partial<Record<PlannerPatrolCause, Repair>> = { "no-report": "ask", silent: "ask", "session-gone": "reopen", "action-failed": "retry", "not-delivered": "resend", "merged-unreported": "tell-merged" };

/** `tries`: how often a script tried this cause on this card already. */
export function repairOf(f: Finding, tries: number): Repair | "commander" {
  const repair = REPAIR[f.cause];
  // A dialog that is picked is picked by a person or by the commander; a script cannot retry that.
  return repair && tries < TRIES[f.cause] ? repair : "commander";
}

/**
 * May the commander pick this row of a dialog? Only one that turns it down and says nothing else: a number alone says
 * nothing, "Skip the tests and merge" is no refusal, and whatever grants is the operator's.
 */
export const declinesOnly = (option: string): boolean =>
  /^\s*(\d+[.)]\s*)?(no|deny|reject|decline|cancel|skip|not now|(no, )?keep planning|don['’]t allow|no, and tell claude what to do differently( \(esc\))?)\s*\.?\s*$/i.test(option);

const WAITS_FOR_OPERATOR = new Set(["question", "plan", "finished", "gave-up", "workflow", "parked"]);
const GONE = new Set(["closed", "failed", "stalled"]);
/** For a captain that waits: a crew that is "stalled" gets a finding of its own. */
const AT_WORK = new Set(["starting", "working", "needs", "stalled"]);

export function findings(board: PlannerBoard, facts: PatrolFacts, now: number): Finding[] {
  const projects = new Map(board.projects.map((p) => [p.name, p]));
  const inRun = new Set(board.goals.filter((g) => g.state === "open" && g.run?.goAt).map((g) => g.id));
  const paused = new Set((board.runs ?? []).filter((r) => (r.pausedUntil ?? 0) > now).map((r) => r.scope));
  const out: Finding[] = [];
  for (const t of board.tasks) {
    const p = projects.get(t.project);
    if (!p) continue;
    // Every project with the commander, on Manual too: a repair decides nothing.
    const mode = p.mode?.is ?? "manual";
    if (mode === "automatic" && paused.has(p.scope)) continue;
    const parent = t.parent ? board.tasks.find((c) => c.project === t.project && c.id === t.parent) : undefined;
    // A healer's card belongs to no goal, and is Patrol's in both modes.
    const healer = !!(parent ?? t).fault;
    // t150: every other card is looked at too, and stays the operator's: as on Manual.
    const auto = healer || (mode === "automatic" && !!t.goalId && inRun.has(t.goalId));
    // A backlog card has no session that could hang; a parked one is left alone, with its crews.
    if ((t.stage !== "planning" && t.stage !== "progress") || t.parked || (parent?.parked && !hasEnded(parent))) continue;
    const found = look(t, board, auto ? "automatic" : "manual", facts, now);
    if (found) out.push({ project: t.project, task: t.id, ...found, ...(auto ? { run: true as const } : {}) });
  }
  return out;
}

type Seen = Pick<Finding, "cause" | "says" | "since">;

/** How close to the end of a session a closing of squadrant's own explains it. */
const OURS_MS = 5 * 60_000;
/** While the operator decides: a session that was closed through squadrant stays closed. On Automatic, and for a healer, closing one by hand parks the card. */
const byHand = (t: PlannerCard, mode: PlannerMode) => mode !== "automatic" && t.light === "closed" && t.closedAt !== undefined && (!t.end || Math.abs(t.end.at - t.closedAt) < OURS_MS);

function look(t: PlannerCard, board: PlannerBoard, mode: PlannerMode, facts: PatrolFacts, now: number): Seen | undefined {
  const f = facts.cards[`${t.project}/${t.id}`] ?? {}, awakeSince = facts.awakeSince ?? 0;
  if (t.waiting && WAITS_FOR_OPERATOR.has(t.waiting.kind)) return undefined;
  // Its captain checks it, or it is on its way out.
  // While its session does a step of Done it can stop or open a dialog like at any other work.
  const onStep = !!sessionStep(t);
  if ((t.finished && !onStep && !t.more) || t.gaveUp || t.question || t.stopping || t.closing || planInReview(t)) return undefined;
  const seen = (cause: PlannerPatrolCause, says: string, since: number): Seen => ({ cause, says, since });
  const step = t.setup?.steps.find((s) => s.state === "failed");
  if (step) return seen("action-failed", `the "${step.key}" step failed: ${step.reason ?? "no reason"}`, step.at ?? t.updatedAt);
  if (t.setup && inSetup(t)) return undefined;
  if (t.op?.failed) {
    if (t.op.what === "message") return seen("not-delivered", `a message was not delivered: ${t.op.failed}`, t.op.at);
    // A compact that failed is not tried again: the captain builds with its full context. A failed pick shows as its dialog.
    if (t.op.what !== "compact" && t.op.what !== "answer") return seen("action-failed", `${t.op.what} failed: ${t.op.failed}`, t.op.at);
  } else if (t.op) return undefined;
  if (!t.holder) return undefined;
  const last = t.lastActivityAt ?? t.holder.startedAt;
  // A crew is called stalled after some minutes in one command. While its process is there it may well be at work.
  const busy = t.light === "working" || (t.light === "stalled" && f.pid !== undefined);
  if (GONE.has(t.light) && !busy) return byHand(t, mode) ? undefined : seen("session-gone", `its session is ${t.light}`, last);
  if (t.finishing && !onStep) return undefined;
  if (t.light === "needs") {
    return f.dialogSince !== undefined && now - Math.max(f.dialogSince, awakeSince) >= DIALOG_MS
      ? seen("dialog", `a dialog is open: ${t.waiting?.text ?? "unknown"}`, f.dialogSince) : undefined;
  }
  if (f.held || f.background || t.turn?.waits) return undefined;
  if (busy) {
    const sign = Math.max(t.lastActivityAt ?? 0, f.transcriptAt ?? 0, t.holder.startedAt, awakeSince);
    return !f.working && now - sign >= LIFE_MS ? seen("no-life", "at work, with no sign of life for an hour", sign) : undefined;
  }
  if (t.light !== "idle" || t.messages.some((m) => m.state === "pending")) return undefined;
  const left = leftOpen(t, board, awakeSince, now);
  if (!left && waitsForCrews(t, board, facts, now)) return undefined;
  // A session the operator opened and only gave a card: idle means they have not typed.
  if (t.holder.role === "session" || onStep) return undefined; // an idle session with a step is watched by the daemon itself
  // Somebody stopped its turn (Esc, a denied permission). While the operator decides it is not told to go on: planner/runtime.ts tells of it (t49).
  const cut = t.began !== undefined;
  if (cut && mode !== "automatic") return undefined;
  if (f.merged || t.pr?.state === "merged") return seen("merged-unreported", `${t.pr?.url ?? "its pull request"} is merged and nothing was reported`, t.pr?.at ?? last);
  const asked = t.nudge && !t.nudge.cut ? t.nudge : undefined;
  if (asked?.silentAt) return seen("silent", "ended its turn without a report, also after it was asked", asked.silentAt);
  const since = Math.max(last, t.turn?.at ?? 0, ...t.messages.map((m) => m.settledAt ?? 0));
  if (now - since < IDLE_MS || (asked && now - asked.at < ASKED_MS)) return undefined;
  return seen("no-report", left ? `its turn ended, and a question of its crew ${left.id} is open for over 30 minutes` : "its turn ended with nothing reported and nothing pending", since);
}

/** A crew that asked this captain and got no answer. Such a captain waits for nobody, whatever its other crews do. */
const leftOpen = (t: PlannerCard, b: PlannerBoard, awakeSince: number, now: number) => b.tasks.find((c) => c.project === t.project && c.parent === t.id && !hasEnded(c)
  && c.question?.for === "captain" && now - Math.max(c.question.askedAt, awakeSince) >= ANSWER_MS);

/** A child that still works, is being started, was taken over by the operator, has a question out to them, or is asked for its own report first. */
const waitsForCrews = (t: PlannerCard, b: PlannerBoard, facts: PatrolFacts, now: number) => b.tasks.some((c) => c.project === t.project && c.parent === t.id && !hasEnded(c)
  && (c.setup?.steps.some((s) => s.state === "running") || c.question?.for === "operator" || AT_WORK.has(c.light) || (c.light === "idle" && (facts.cards[`${c.project}/${c.id}`]?.held || crewSettles(c, c.lastActivityAt, now)))));

// t35: what the operator reads after a run of automatic mode, built from the events and the records.
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { writeFileAtomicSync, type PlannerEvent, type PlannerGoal, type PlannerReportRow, type PlannerRunReport, type PlannerRunRow, type PlannerRunView, type PlannerTask, type PlannerWaiting } from "@squadrant/shared";
import { hasEnded, phaseOf } from "./board.js";
import { dayOf } from "./days.js";
import { countOpen, openFollowUps } from "./follow-ups.js";
import { foundBy, isLiveResult } from "./goal-live.js";
import { reviewOf } from "./plan-review.js";

const two = (n: number) => String(n).padStart(2, "0");
const clock = (at: number) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const when = (at: number) => `${dayOf(at)} ${clock(at)}`;
const line = (s: string) => s.replace(/\s+/g, " ").trim();
/** One line that ends like a sentence. */
const stop = (s: string) => { const l = line(s); return /[.?!…]$/.test(l) ? l : `${l}.`; };

export interface ReportInput {
  run: PlannerRunView;
  now: number;
  /** The goals of the scope, whatever their state. */
  goals: PlannerGoal[];
  tasks: PlannerTask[];
  /** Of every project of the scope, since the run began (and before `until`). */
  events: PlannerEvent[];
  waiting(t: PlannerTask): Pick<PlannerWaiting, "text" | "where"> | undefined;
  /** t94: why a card cannot start yet, when the stack it builds on is not one line. */
  held?(t: PlannerTask): string | undefined;
  /** t63: when the next run began. What came at that moment or later is not of this run. */
  until?: number;
  /** t63: put together from the log: what waited and what was left then is not known. */
  rebuilt?: true;
}

export const runReportPath = (docsRoot: string, r: PlannerRunView) => join(docsRoot, r.project, "runs", `${dayOf(r.startedAt)}-${clock(r.startedAt).replace(":", "")}.md`);

/** The card as it was when the next run began, as far as its record still tells. */
function asOf(t: PlannerTask, until: number): PlannerTask {
  const later = (at: number | undefined) => at !== undefined && at >= until;
  const { endedAt, finished, ...rest } = t;
  return {
    ...rest, ...(t.decided ? { decided: t.decided.filter((d) => !later(d.at)) } : {}), ...(finished && !later(finished.at) ? { finished } : {}),
    ...(later(endedAt) ? { stage: "progress" as const } : endedAt === undefined ? {} : { endedAt }),
  };
}

const goalIdOf = (t: PlannerTask, tasks: PlannerTask[]) => (t.parent ? tasks.find((p) => p.project === t.project && p.id === t.parent) : t)?.goal;

/**
 * t63: the goals a run was for: those in which automatic mode did something while it lasted, and those that had their
 * go (or no plan) and an open card when it began, or got the go while it lasted. One that was finished before the run is
 * not among them, also when it got a new card since; neither is one whose go, given after the end, began the next run.
 */
function goalsOf({ run, until = Infinity, goals, tasks, events }: ReportInput): PlannerGoal[] {
  // The last tick of a run may act just after `endedAt`; its entry in the log is written after that.
  const over = events.find((e) => e.kind === "run.ended")?.at ?? Infinity;
  // What was done to a card before it came to its goal is not of that goal; the one it left keeps it (engine: task.link).
  const linkedAt = (t: PlannerTask) => Math.max(0, ...events.filter((e) => e.kind === "task.linked" && e.project === t.project && e.task === (t.parent ?? t.id)).map((e) => e.at));
  const touched = new Set(events.filter((e) => e.by.via === "automatic" && e.at <= over).map((e) => {
    const t = tasks.find((x) => x.project === e.project && x.id === e.task);
    if (!t) return e.goal;
    if (e.at >= linkedAt(t)) return goalIdOf(t, tasks);
    return events.find((x) => x.kind === "goal.edited" && x.at >= e.at && x.project === t.project && /^Task (?:moved to g\d+|taken off) \((t\d+) /.exec(x.text)?.[1] === (t.parent ?? t.id))?.goal;
  }));
  const closedBefore = (g: PlannerGoal) => g.state !== "open" && (g.history.at(-1)?.at ?? 0) < run.startedAt;
  const came = new Set(events.filter((e) => e.kind === "task.linked" || e.kind === "task.reopened").map((e) => `${e.project}/${e.task}`));
  const openThen = (t: PlannerTask) => t.createdAt < run.startedAt && !came.has(`${t.project}/${t.id}`);
  return goals.filter((g) => {
    if (touched.has(g.id)) return true;
    const go = g.run?.goAt ?? g.run?.noPlanAt;
    if (go === undefined || go >= (run.endedAt ?? until) || closedBefore(g)) return false;
    return tasks.some((t) => t.goal === g.id && !t.parent && t.stage !== "dropped" && (!hasEnded(t) || (t.endedAt ?? 0) >= run.startedAt) && (go >= run.startedAt || openThen(t)));
  })
    .sort((a, b) => (a.run?.place ?? 99) - (b.run?.place ?? 99));
}

type Row = PlannerReportRow;
type GoalReport = PlannerRunReport["goals"][number];
const row = (t: PlannerTask): Row => ({ project: t.project, id: t.id, title: t.title });

function doneRow(t: PlannerTask, events: PlannerEvent[]): GoalReport["done"][number] {
  const steps = [...new Set(events.filter((e) => e.project === t.project && e.task === t.id).flatMap((e) => /^Done workflow: (.+), ok$/.exec(e.text)?.[1] ?? []))];
  const did = [steps.length ? `Done did: ${steps.join(", ")}` : "", t.pr?.state === "merged" ? "To undo: revert that pull request" : ""].filter(Boolean).join(". ");
  return { ...row(t), at: t.endedAt!, ...(t.pr ? { pr: { url: t.pr.url, state: t.pr.state, ...(t.pr.number ? { number: t.pr.number } : {}) } } : {}), ...(did ? { did } : {}) };
}
function waitRow(t: PlannerTask, waiting: ReportInput["waiting"]): GoalReport["waits"][number] | undefined {
  const w = waiting(t);
  if (!w) return t.parked && { ...row(t), says: line(t.parked.reason) };
  return { ...row(t), says: line(t.parked && t.parked.reason !== w.text ? `${t.parked.reason}. ${w.text}` : w.text), ...(w.where ? { where: w.where } : {}) };
}
const uncheckedRow = (t: PlannerTask): GoalReport["unchecked"] => { const says = unchecked(t); return says ? [{ ...row(t), says }] : []; };
function liveRow(l: NonNullable<ReturnType<typeof liveOf>>): GoalReport["live"] {
  const result = l.t && foundBy(l.t);
  return { ...(l.t ? row(l.t) : {}), says: line(l.says), ...(l.evidence ? { evidence: l.evidence } : {}), ...(result ? { result } : {}) };
}
function checkOf(goal: PlannerGoal | undefined, { run, until = Infinity }: ReportInput): GoalReport["check"] {
  const inRun = (at: number | undefined) => at !== undefined && at >= run.startedAt && at < until;
  const { check, checkAsked } = goal?.run ?? {};
  return check && inRun(check.at) ? { verdict: check.verdict, text: line(check.text) } : inRun(checkAsked) ? { text: "Not made: the commander has not answered." } : undefined;
}

const AFTER_LIVE = "Not made: it comes when the live check of the whole goal has a result.";

/** Everything the report says, for the file and for the page. */
export function reportData(input: ReportInput): PlannerRunReport {
  const { run, until = Infinity, rebuilt } = input;
  const i = until === Infinity ? input : { ...input, tasks: input.tasks.filter((t) => t.createdAt < until).map((t) => asOf(t, until)) };
  const of = (t: PlannerTask) => i.events.filter((e) => e.project === t.project && e.task === t.id);
  const goalOf = (t: PlannerTask) => goalIdOf(t, i.tasks);
  return {
    run, at: i.now, ...(rebuilt ? { rebuilt } : {}), pauses: i.events.filter((e) => e.kind === "run.paused").map((e) => `${clock(e.at)} ${line(e.text)}`),
    goals: goalsOf(i).map((goal) => {
      const all = i.tasks.filter((t) => goalOf(t) === goal.id && t.stage !== "dropped"), cards = all.filter((t) => !t.parent);
      const own = i.tasks.filter((t) => goalOf(t) === goal.id);
      const work = cards.filter((t) => !t.checksGoal);
      const done = work.filter((t) => t.stage === "done" && (t.endedAt ?? 0) >= run.startedAt);
      const open = rebuilt ? [] : cards.filter((t) => !hasEnded(t));
      const held = new Map(open.flatMap((t) => { const w = waitRow(t, i.waiting); return w ? [[t, w] as const] : []; }));
      const rest = open.filter((t) => !held.has(t) && !t.checksGoal);
      const checker = cards.filter((t) => t.checksGoal).at(-1), live = liveOf(work, checker, (t) => held.get(t)?.says);
      const check = checkOf(goal, i) ?? (checker && held.has(checker) && !checker.finished ? { text: AFTER_LIVE } : undefined);
      const { where, noPlanAt, saferSince, goAt } = goal.run ?? {};
      const followUps = rebuilt ? [] : openFollowUps(goal, i.tasks);
      return {
        id: goal.id, text: goal.text, state: goal.state,
        ...(noPlanAt && !goAt ? { note: "No plan was made, so nothing of it was started." } : saferSince ? { note: "No go in time: it ran by the safer plan, one card at a time." } : {}),
        done: done.map((t) => doneRow(t, i.events)),
        decided: [
          ...cards.filter((t) => t.plan).flatMap((t) => of(t).filter((e) => e.kind === "plan.accepted" && e.by.via === "automatic").slice(-1)
            .map((e) => ({ ...row(t), at: e.at, plan: `${line(t.plan!.note)}${t.plan!.path ? ` (${t.plan!.path})` : ""}`, ...(reviewOf(t)?.state === "passed" ? { review: reviewOf(t)!.by ?? "a fresh agent" } : {}) }))),
          ...all.flatMap((t) => (t.decided ?? []).filter((d) => d.at >= run.startedAt).map((d) => ({ ...row(t), ...d }))),
        ].sort((a, b) => a.at - b.at),
        waits: [...held.values()],
        rest: rest.map((t) => ({ ...row(t), says: left(t, i.held?.(t)) })),
        unchecked: [...done, ...[...held.keys()].filter((t) => t.finished && !t.checksGoal)].flatMap(uncheckedRow),
        patrol: [...cards, ...all.filter((t) => t.parent)].flatMap((t) => of(t).flatMap((e) => {
          // Its repair is one line; what the repair set off is in the history.
          if (e.by.via === "patrol") return e.kind !== "patrol.repaired" && e.kind !== "task.parked" ? [] : [{ ...row(t), says: line(e.text.replace(/^Patrol: /, "")) }];
          return e.by.role === "commander" && PATROL_ACTS.has(e.kind) ? [{ ...row(t), says: `the commander: ${line(e.text)}` }] : [];
        })),
        redone: own.flatMap((t) => {
          const back = (e: PlannerEvent) => SENT_BACK.has(e.kind) || (e.kind === "plan.revise" && e.by.via === "automatic");
          const failed = of(t).filter((e) => back(e) || e.kind === "workflow.failed");
          return failed.length ? [{ ...row(t), sentBack: failed.filter(back).length, what: failed.map((e) => line(e.text)) }] : [];
        }),
        filed: i.events.flatMap((e) => {
          if (e.kind !== "task.created" || !own.some((s) => s.project === e.project && s.id === e.by.task)) return [];
          const t = i.tasks.find((c) => c.project === e.project && c.id === e.task);
          return t && !t.parent && !followUps.some((f) => f.project === t.project && f.id === t.id) ? [{ ...row(t), says: `filed by ${e.by.task}` }] : [];
        }),
        ...(followUps.length ? { followUps } : {}),
        ...(live ? { live: liveRow(live) } : {}),
        ...(where && where.at < until ? { where } : {}),
        ...(check ? { check } : {}),
      };
    }),
  };
}

/**
 * t63: the report of a run that is over, from the one that was saved when it ended, so that nothing its cards and goals
 * went through later changes it. Added is only what came of the run since: a card of it that is done, a verdict, where
 * the work is and how the goal stands. `now`: what waits and what is left is said as it stands at this moment, for the
 * page's last run and the short form.
 */
export function sinceEnd(saved: PlannerRunReport, i: ReportInput, now = false): PlannerRunReport {
  const { run, until = Infinity } = i;
  const cardOf = (x: Partial<Row>) => { const t = i.tasks.find((c) => c.project === x.project && c.id === x.id); return t && until !== Infinity ? asOf(t, until) : t; };
  const doneNow = (x: Partial<Row>) => { const t = cardOf(x); return t?.stage === "done" ? t : undefined; };
  return {
    ...saved, run, at: i.now,
    goals: saved.goals.map((g) => {
      const goal = i.goals.find((x) => x.id === g.id), were = [...g.waits, ...g.rest];
      const more = were.flatMap((x) => doneNow(x) ?? []).filter((t) => !t.checksGoal);
      const checker = g.live?.id ? cardOf(g.live) : undefined; // the card of the live check may have been at work: it is in neither list then
      const open = [...new Set([...were.map(cardOf), checker])].flatMap((t) => (t && !hasEnded(t) ? [t] : [])), held = new Map(open.map((t) => [t, waitRow(t, i.waiting)]));
      const still = were.filter((x) => !doneNow(x)).map((x) => x.id);
      const live = checker && (checker.finished || (now && !hasEnded(checker))) ? liveOf([], checker, (t) => held.get(t)?.says) : !g.live?.id && more.length && (g.live || more.some((t) => t.finished?.check?.code)) ? { says: notMade(still) } : undefined;
      const where = goal?.run?.where, check = checkOf(goal, i);
      // One that was done since is no news here; what was decided about the others is said only as of now.
      const followUps = now && goal ? openFollowUps(goal, i.tasks) : g.followUps?.filter((x) => !doneNow(x));
      const { followUps: _then, check: was, ...before } = g;
      // On Manual no goal check is asked, so nothing would replace the line that waited for the live check.
      const read = check && (check.verdict || !was?.verdict) ? check : was?.text === AFTER_LIVE && checker?.finished ? undefined : was;
      return {
        ...before, ...(followUps?.length ? { followUps } : {}), state: goal?.state ?? g.state,
        done: [...g.done.map((x) => { const t = doneNow(x); return t ? doneRow(t, i.events) : x; }), ...more.map((t) => doneRow(t, i.events))],
        waits: now ? open.flatMap((t) => held.get(t) ?? []) : g.waits.filter((x) => !doneNow(x)),
        rest: now ? open.filter((t) => !held.get(t) && !t.checksGoal).map((t) => ({ ...row(t), says: left(t, i.held?.(t)) })) : g.rest.filter((x) => !doneNow(x)),
        unchecked: [...g.unchecked, ...more.filter((t) => !g.unchecked.some((x) => x.project === t.project && x.id === t.id)).flatMap(uncheckedRow)],
        ...(live ? { live: liveRow(live) } : {}), ...(where && where.at < until ? { where } : {}), ...(read ? { check: read } : {}),
      };
    }),
  };
}

/** t63: a run as one line of the list. */
export function runRow({ run, goals }: PlannerRunReport): PlannerRunRow {
  const shown = goals.flatMap((g): Partial<Row>[] => [...g.done, ...g.waits, ...g.rest, ...(g.followUps ?? []), ...g.filed, ...g.decided, ...g.redone, ...g.unchecked, ...g.patrol, ...(g.live ? [g.live] : [])]);
  const cards = new Map(shown.flatMap(({ project, id, title }) => (project && id && title ? [[`${project}/${id}`, { project, id, title }] as const] : [])));
  const n = (k: keyof PlannerRunRow["n"]) => goals.reduce((s, g) => s + (g[k]?.length ?? 0), 0);
  return {
    run, goals: goals.map((g) => ({ id: g.id, text: g.text, state: g.state, ...(g.live?.id ? { live: true as const } : {}), ...(g.live?.result ? { found: g.live.result } : {}), ...(g.check?.verdict ? { check: g.check.verdict } : {}) })),
    cards: [...cards.values()],
    n: { done: n("done"), decided: n("decided"), waits: n("waits"), rest: n("rest"), unchecked: n("unchecked"), redone: n("redone"), followUps: n("followUps") },
  };
}

/** t57: how far the live check of the whole goal is. Nothing for a goal in which no code was finished. */
function liveOf(work: PlannerTask[], t: PlannerTask | undefined, waits: (t: PlannerTask) => string | undefined): { t?: PlannerTask; says: string; evidence?: string } | undefined {
  const last = Math.max(0, ...work.map((c) => c.endedAt ?? 0));
  if (t && (!hasEnded(t) || t.createdAt >= last)) {
    const c = t.finished?.check;
    if (!t.finished) return { t, says: `Not made yet: ${waits(t) ?? left(t)}` };
    return { t, says: c?.noLiveCheck ? `Not made: ${c.noLiveCheck}. ${t.finished.note}` : t.finished.note, ...(c?.liveCheck ? { evidence: c.liveCheck } : {}) };
  }
  if (!work.some((c) => c.finished?.check?.code)) return undefined;
  return { says: notMade(work.filter((c) => c.stage !== "done").map((c) => c.id)) };
}
const notMade = (open: string[]) => (open.length ? `Not made: it comes when all cards are done. Not done: ${open.join(", ")}` : "Not made");

/** Where a card is that is neither done nor waiting. */
function left(t: PlannerTask, held?: string): string {
  const stuck = t.setup?.steps.find((s) => s.state === "failed");
  if (stuck) return `it could not start: ${line(stuck.reason ?? "no reason is known")}`;
  if (t.stage === "backlog") return `in the backlog${phaseOf(t) ? `, phase ${phaseOf(t)}` : ", not in the plan of the goal"}${held ? `. ${held}` : ""}`;
  return t.finishing ? "its steps run" : t.op?.failed ? `a step of squadrant failed: ${line(t.op.failed)}` : "at work";
}

/** What squadrant could not vouch for, in words; undefined when there is nothing to say. */
function unchecked(t: PlannerTask): string | undefined {
  const c = t.finished?.check;
  if (!c) return "its work was not looked at by squadrant";
  if (!c.code) return `work without code: nothing was reviewed or merged${c.left ? `; left in the project's own checkout: ${c.left.says}. Its session says: ${line(c.left.why)}` : ""}`;
  if (c.noLiveCheck) return `no live check: ${line(c.noLiveCheck)}`;
  return c.liveCheckOlder ? "its live check is older than its last commit" : undefined;
}

const SENT_BACK: ReadonlySet<PlannerEvent["kind"]> = new Set(["workflow.sent-back", "task.redo"]);
const sentBackSays = (n: number) => (n ? `sent back ${n === 1 ? "1 time" : `${n} times`}` : "not sent back");

/** What the commander may do after a patrol, as the history names it. */
const PATROL_ACTS: ReadonlySet<PlannerEvent["kind"]> = new Set(["session.asked", "setup.retried", "task.parked"]);

export function reportText({ run, at, goals, pauses }: PlannerRunReport): string {
  const ref = (t: Row) => `${t.project === run.project ? "" : `${t.project}/`}${t.id} "${t.title}"`;
  const section = (head: string, lines: string[]) => (lines.length ? [`### ${head}`, "", ...lines.map((l) => `- ${l}`), ""] : []);
  const out = [`# Automatic mode, ${run.project}`, "", `${when(run.startedAt)} to ${run.endedAt ? when(run.endedAt) : `now (${when(at)}); it goes on`}. Written by squadrant from the task records.`, ""];
  if (pauses.length) out.push(...pauses.map((p) => `- ${p}`), "");
  if (!goals.length) out.push("No goal of the run had anything to do.", "");
  for (const g of goals) {
    out.push(`## Goal: ${g.text} [${g.id}]`, "");
    if (g.note) out.push(g.note, "");
    out.push(...section("Done", g.done.map((x) => `${ref(x)}${x.pr ? `: ${x.pr.url}, ${x.pr.state}` : ""}${x.did ? `. ${x.did}` : ""}`)));
    out.push(...section("Decided for you", g.decided.map((x) => `${ref(x)}: ${x.plan !== undefined ? `its plan was accepted${x.review ? ` after a review by ${x.review}` : ""}: ${x.plan}` : `${stop(x.choice!)} Picked: ${stop(x.picked!)} Why: ${stop(x.why!)}${x.undo ? ` To undo: ${stop(x.undo)}` : ""}`}`)));
    out.push(...section("Failed and sent back", g.redone.map((x) => `${ref(x)}: ${sentBackSays(x.sentBack)}${x.what.map((w) => `\n  - ${w}`).join("")}`)));
    out.push(...section("Cards the sessions filed", g.filed.map((x) => `${ref(x)}: ${x.says}`)));
    out.push(...section("Waiting for you", g.waits.map((x) => `${ref(x)}: ${stop(x.says)}${x.where ? ` Answer in ${x.where}` : ""}`)));
    out.push(...section("Follow-ups, left open", (g.followUps ?? []).map((x) => `${ref(x)}: ${x.says}`)));
    out.push(...section(run.endedAt ? "Not started, or still at work" : "At work, or still to come", g.rest.map((x) => `${ref(x)}: ${x.says}`)));
    out.push(...section("Not checked", g.unchecked.map((x) => `${ref(x)}: ${x.says}`)));
    out.push(...section("Patrol", g.patrol.map((x) => `${ref(x)}: ${stop(x.says)}`)));
    if (g.live) out.push(...section("Live check of the whole goal", [`${g.live.id ? `${ref(g.live as Row)}: ` : ""}${isLiveResult(g.live.result) ? `${g.live.result}: ` : ""}${stop(g.live.says)}${g.live.evidence ? ` Evidence: ${g.live.evidence}` : ""}`]));
    if (g.where) out.push(...section(`Where the work is, looked up ${when(g.where.at)}`, g.where.rows.map((w) => `${w.what}: ${w.state === "unknown" ? "not known" : `${w.has} of ${w.of}`}. ${w.says}`)));
    out.push(...section("Goal check, read by an agent", g.check ? [`${g.check.verdict ? `${g.check.verdict}: ` : ""}${g.check.text}`] : []));
    out.push(g.state === "open" ? "The goal is not marked reached: that is yours to say." : `The goal is ${g.state}.`, "");
  }
  return out.join("\n");
}

/** For the tab and Telegram. */
export function reportShort({ run, goals }: PlannerRunReport, path: string): string {
  const n = (k: "done" | "decided") => goals.reduce((s, g) => s + g[k].length, 0);
  const waits = goals.flatMap((g) => g.waits.map((x) => `- ${x.project === run.project ? "" : `${x.project}/`}${x.id} "${x.title}": ${x.says.slice(0, 200)}`));
  const left = goals.flatMap((g) => (g.followUps ?? []).map((x) => ({ ...x, goal: g.id })));
  // "Not made" says so itself.
  const live = goals.flatMap((g) => (g.live?.result ? [`- live check of the whole goal ${g.id}: ${isLiveResult(g.live.result) ? `${g.live.result}. ` : ""}${g.live.says.slice(0, 200)}`] : []));
  return [
    `Automatic mode, ${when(run.startedAt)} to ${run.endedAt ? clock(run.endedAt) : "now"}: ${n("done")} done, ${n("decided")} decided for you, ${waits.length} waiting for you${left.length ? `, ${countOpen(left)}` : ""}.`,
    ...waits, ...live, ...left.map((x) => `- follow-up of ${x.goal}: ${x.project === run.project ? "" : `${x.project}/`}${x.id} "${x.title}", ${x.says}`), `Report: ${path}`,
  ].join("\n");
}

export function writeRunReport(docsRoot: string, r: PlannerRunReport): string {
  const named = runReportPath(docsRoot, r.run);
  // A run writes its own file again. One that began in the same minute as another gets the second in its name.
  const path = r.run.report ? join(dirname(named), basename(r.run.report)) : existsSync(named) ? named.replace(/\.md$/, `-${two(new Date(r.run.startedAt).getSeconds())}.md`) : named;
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomicSync(path, `${reportText(r).trimEnd()}\n`);
  return path;
}

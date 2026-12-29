// t35: what the operator reads after a run of automatic mode, built from the events and the records.
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { writeFileAtomicSync, type PlannerEvent, type PlannerGoal, type PlannerReportRow, type PlannerRunReport, type PlannerRunRow, type PlannerRunView, type PlannerTask, type PlannerWaiting } from "@squadrant/shared";
import { hasEnded, phaseOf } from "./board.js";
import { dayOf } from "./days.js";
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
  /** t63: when the next run began. What came at that moment or later is not of this run. */
  until?: number;
  /** t63: the goals its report had when it ended. They stay, also one that was taken out of the run since. */
  had?: string[];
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
function goalsOf({ run, until = Infinity, goals, tasks, events, had }: ReportInput): PlannerGoal[] {
  // The last tick of a run may act just after `endedAt`; its entry in the log is written after that.
  const over = events.find((e) => e.kind === "run.ended")?.at ?? Infinity;
  const touched = new Set(events.filter((e) => e.by.via === "automatic" && e.at <= over).map((e) => {
    const t = tasks.find((x) => x.project === e.project && x.id === e.task);
    return t ? goalIdOf(t, tasks) : e.goal;
  }));
  const closedBefore = (g: PlannerGoal) => g.state !== "open" && (g.history.at(-1)?.at ?? 0) < run.startedAt;
  const came = new Set(events.filter((e) => e.kind === "task.linked" || e.kind === "task.reopened").map((e) => `${e.project}/${e.task}`));
  const openThen = (t: PlannerTask) => t.createdAt < run.startedAt && !came.has(`${t.project}/${t.id}`);
  return goals.filter((g) => {
    if (touched.has(g.id) || had?.includes(g.id)) return true;
    const go = g.run?.goAt ?? g.run?.noPlanAt;
    if (go === undefined || go >= (run.endedAt ?? until) || closedBefore(g)) return false;
    return tasks.some((t) => goalIdOf(t, tasks) === g.id && t.stage !== "dropped" && (!hasEnded(t) || (t.endedAt ?? 0) >= run.startedAt) && (go >= run.startedAt || openThen(t)));
  })
    .sort((a, b) => (a.run?.place ?? 99) - (b.run?.place ?? 99));
}

type Row = PlannerReportRow;
/** Everything the report says, for the file and for the page. */
export function reportData(input: ReportInput): PlannerRunReport {
  const { run, until = Infinity, rebuilt } = input;
  const i = until === Infinity ? input : { ...input, tasks: input.tasks.filter((t) => t.createdAt < until).map((t) => asOf(t, until)) };
  const inRun = (at: number | undefined) => at !== undefined && at >= run.startedAt && at < until;
  const row = (t: PlannerTask): Row => ({ project: t.project, id: t.id, title: t.title });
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
      const waits = open.flatMap((t): { t: PlannerTask; says: string; where?: string }[] => {
        const w = i.waiting(t);
        if (!w) return t.parked ? [{ t, says: t.parked.reason }] : [];
        return [{ t, says: t.parked && t.parked.reason !== w.text ? `${t.parked.reason}. ${w.text}` : w.text, ...(w.where ? { where: w.where } : {}) }];
      });
      const held = new Set(waits.map((x) => x.t));
      const rest = open.filter((t) => !held.has(t) && !t.checksGoal);
      const live = liveOf(work, cards.filter((t) => t.checksGoal).at(-1), (t) => waits.find((x) => x.t === t)?.says);
      const { where, check, checkAsked, noPlanAt, saferSince, goAt } = goal.run ?? {};
      return {
        id: goal.id, text: goal.text, state: goal.state,
        ...(noPlanAt && !goAt ? { note: "No plan was made, so nothing of it was started." } : saferSince ? { note: "No go in time: it ran by the safer plan, one card at a time." } : {}),
        done: done.map((t) => {
          const steps = of(t).flatMap((e) => /^Done workflow: (.+), ok$/.exec(e.text)?.[1] ?? []);
          const did = [steps.length ? `Done did: ${steps.join(", ")}` : "", t.pr?.state === "merged" ? "To undo: revert that pull request" : ""].filter(Boolean).join(". ");
          return { ...row(t), at: t.endedAt!, ...(t.pr ? { pr: { url: t.pr.url, state: t.pr.state, ...(t.pr.number ? { number: t.pr.number } : {}) } } : {}), ...(did ? { did } : {}) };
        }),
        decided: [
          ...cards.filter((t) => t.plan).flatMap((t) => of(t).filter((e) => e.kind === "plan.accepted" && e.by.via === "automatic").slice(-1)
            .map((e) => ({ ...row(t), at: e.at, plan: `${line(t.plan!.note)}${t.plan!.path ? ` (${t.plan!.path})` : ""}`, ...(reviewOf(t)?.state === "passed" ? { review: reviewOf(t)!.by ?? "a fresh agent" } : {}) }))),
          ...all.flatMap((t) => (t.decided ?? []).filter((d) => d.at >= run.startedAt).map((d) => ({ ...row(t), ...d }))),
        ].sort((a, b) => a.at - b.at),
        waits: waits.map(({ t, says, where }) => ({ ...row(t), says: line(says), ...(where ? { where } : {}) })),
        rest: rest.map((t) => ({ ...row(t), says: left(t) })),
        unchecked: [...done, ...waits.map((x) => x.t).filter((t) => t.finished && !t.checksGoal)].flatMap((t) => { const says = unchecked(t); return says ? [{ ...row(t), says }] : []; }),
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
          return t && !t.parent ? [{ ...row(t), says: `filed by ${e.by.task}` }] : [];
        }),
        ...(live ? { live: { ...(live.t ? row(live.t) : {}), says: line(live.says), ...(live.evidence ? { evidence: live.evidence } : {}) } } : {}),
        ...(where && where.at < until ? { where } : {}),
        ...(check && inRun(check.at) ? { check: { verdict: check.verdict, text: line(check.text) } } : inRun(checkAsked) ? { check: { text: "Not made: the commander has not answered." } } : {}),
      };
    }),
  };
}

/** t63: a run as one line of the list. */
export function runRow({ run, goals }: PlannerRunReport): PlannerRunRow {
  const shown = goals.flatMap((g): Partial<Row>[] => [...g.done, ...g.waits, ...g.rest, ...g.filed, ...g.decided, ...g.redone, ...g.unchecked, ...g.patrol, ...(g.live ? [g.live] : [])]);
  const cards = new Map(shown.flatMap(({ project, id, title }) => (project && id && title ? [[`${project}/${id}`, { project, id, title }] as const] : [])));
  const n = (k: keyof PlannerRunRow["n"]) => goals.reduce((s, g) => s + g[k].length, 0);
  return {
    run, goals: goals.map((g) => ({ id: g.id, text: g.text, state: g.state, ...(g.live?.id ? { live: true as const } : {}), ...(g.check?.verdict ? { check: g.check.verdict } : {}) })),
    cards: [...cards.values()],
    n: { done: n("done"), decided: n("decided"), waits: n("waits"), rest: n("rest"), unchecked: n("unchecked"), redone: n("redone") },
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
  const open = work.filter((c) => c.stage !== "done");
  return { says: open.length ? `Not made: it comes when all cards are done. Not done: ${open.map((c) => c.id).join(", ")}` : "Not made" };
}

/** Where a card is that is neither done nor waiting. */
function left(t: PlannerTask): string {
  const stuck = t.setup?.steps.find((s) => s.state === "failed");
  if (stuck) return `it could not start: ${line(stuck.reason ?? "no reason is known")}`;
  if (t.stage === "backlog") return `in the backlog${phaseOf(t) ? `, phase ${phaseOf(t)}` : ", not in the plan of the goal"}`;
  return t.finishing ? "its steps run" : t.op?.failed ? `a step of squadrant failed: ${line(t.op.failed)}` : "at work";
}

/** What squadrant could not vouch for, in words; undefined when there is nothing to say. */
function unchecked(t: PlannerTask): string | undefined {
  const c = t.finished?.check;
  if (!c) return "its work was not looked at by squadrant";
  if (!c.code) return "work without code: nothing was reviewed or merged";
  if (c.noLiveCheck) return `no live check: ${line(c.noLiveCheck)}`;
  return c.liveCheckOlder ? "its live check is older than its last commit" : undefined;
}

const SENT_BACK: ReadonlySet<PlannerEvent["kind"]> = new Set(["workflow.sent-back", "task.redo"]);
const sentBackSays = (n: number) => (n ? `sent back ${n === 1 ? "1 time" : `${n} times`}` : "not sent back");

/** What the commander may do after a patrol, as the history names it. */
const PATROL_ACTS: ReadonlySet<PlannerEvent["kind"]> = new Set(["session.asked", "setup.retried", "task.parked"]);

export function reportText(i: ReportInput): string {
  const { run, goals, pauses } = reportData(i);
  const ref = (t: Row) => `${t.project === run.project ? "" : `${t.project}/`}${t.id} "${t.title}"`;
  const section = (head: string, lines: string[]) => (lines.length ? [`### ${head}`, "", ...lines.map((l) => `- ${l}`), ""] : []);
  const out = [`# Automatic mode, ${run.project}`, "", `${when(run.startedAt)} to ${run.endedAt ? when(run.endedAt) : `now (${when(i.now)}); it goes on`}. Written by squadrant from the task records.`, ""];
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
    out.push(...section(run.endedAt ? "Not started, or still at work" : "At work, or still to come", g.rest.map((x) => `${ref(x)}: ${x.says}`)));
    out.push(...section("Not checked", g.unchecked.map((x) => `${ref(x)}: ${x.says}`)));
    out.push(...section("Patrol", g.patrol.map((x) => `${ref(x)}: ${stop(x.says)}`)));
    if (g.live) out.push(...section("Live check of the whole goal", [`${g.live.id ? `${ref(g.live as Row)}: ` : ""}${stop(g.live.says)}${g.live.evidence ? ` Evidence: ${g.live.evidence}` : ""}`]));
    if (g.where) out.push(...section(`Where the work is, looked up ${when(g.where.at)}`, g.where.rows.map((w) => `${w.what}: ${w.state === "unknown" ? "not known" : `${w.has} of ${w.of}`}. ${w.says}`)));
    out.push(...section("Goal check, read by an agent", g.check ? [`${g.check.verdict ? `${g.check.verdict}: ` : ""}${g.check.text}`] : []));
    out.push(g.state === "open" ? "The goal is not marked reached: that is yours to say." : `The goal is ${g.state}.`, "");
  }
  return out.join("\n");
}

/** For the tab and Telegram. */
export function reportShort(i: ReportInput, path: string): string {
  const { run, goals } = reportData(i);
  const n = (k: "done" | "decided") => goals.reduce((s, g) => s + g[k].length, 0);
  const waits = goals.flatMap((g) => g.waits.map((x) => `- ${x.project === run.project ? "" : `${x.project}/`}${x.id} "${x.title}": ${x.says.slice(0, 200)}`));
  return [
    `Automatic mode, ${when(run.startedAt)} to ${run.endedAt ? clock(run.endedAt) : "now"}: ${n("done")} done, ${n("decided")} decided for you, ${waits.length} waiting for you.`,
    ...waits, `Report: ${path}`,
  ].join("\n");
}

export function writeRunReport(docsRoot: string, i: ReportInput): string {
  const named = runReportPath(docsRoot, i.run);
  // A run writes its own file again. One that began in the same minute as another gets the second in its name.
  const path = i.run.report ? join(dirname(named), basename(i.run.report)) : existsSync(named) ? named.replace(/\.md$/, `-${two(new Date(i.run.startedAt).getSeconds())}.md`) : named;
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomicSync(path, `${reportText(i).trimEnd()}\n`);
  return path;
}

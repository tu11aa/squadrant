// t35: what the operator reads after a run of automatic mode, built from the events and the records.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomicSync, type PlannerEvent, type PlannerGoal, type PlannerRunView, type PlannerTask, type PlannerWaiting } from "@squadrant/shared";
import { hasEnded, phaseOf } from "./board.js";
import { dayOf } from "./days.js";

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
  /** Of every project of the scope, since the run began. */
  events: PlannerEvent[];
  waiting(t: PlannerTask): PlannerWaiting | undefined;
}

export const runReportPath = (docsRoot: string, r: PlannerRunView) => join(docsRoot, r.project, "runs", `${dayOf(r.startedAt)}-${clock(r.startedAt).replace(":", "")}.md`);

/** What the run had to do with, per goal. */
function parts(i: ReportInput) {
  const { run } = i;
  const ref = (t: PlannerTask) => `${t.project === run.project ? "" : `${t.project}/`}${t.id} "${t.title}"`;
  const of = (t: PlannerTask) => i.events.filter((e) => e.project === t.project && e.task === t.id);
  const goalOf = (t: PlannerTask) => (t.parent ? i.tasks.find((p) => p.project === t.project && p.id === t.parent) : t)?.goal;
  const touched = new Set(i.tasks.filter((t) => of(t).some((e) => e.by.via === "automatic")).map(goalOf));
  const goals = i.goals.filter((g) => g.run?.goAt || touched.has(g.id)).sort((a, b) => (a.run?.place ?? 99) - (b.run?.place ?? 99));
  return goals.map((goal) => {
    const all = i.tasks.filter((t) => goalOf(t) === goal.id && t.stage !== "dropped"), cards = all.filter((t) => !t.parent);
    const done = cards.filter((t) => t.stage === "done" && (t.endedAt ?? 0) >= run.startedAt);
    const open = cards.filter((t) => !hasEnded(t));
    const waits = open.flatMap((t): { t: PlannerTask; says: string; w?: PlannerWaiting }[] => { const w = i.waiting(t); return w ? [{ t, says: t.parked && t.parked.reason !== w.text ? `${t.parked.reason}. ${w.text}` : w.text, w }] : t.parked ? [{ t, says: t.parked.reason }] : []; });
    const held = new Set(waits.map((x) => x.t));
    const rest = open.filter((t) => !held.has(t));
    const decided = [
      ...cards.filter((t) => of(t).some((e) => e.kind === "plan.accepted" && e.by.via === "automatic") && t.plan)
        .map((t) => ({ t, at: t.plan!.acceptedAt ?? 0, text: `its plan was accepted: ${line(t.plan!.note)}${t.plan!.path ? ` (${t.plan!.path})` : ""}` })),
      ...all.flatMap((t) => (t.decided ?? []).filter((d) => d.at >= run.startedAt).map((d) => ({ t, at: d.at, text: `${stop(d.choice)} Picked: ${stop(d.picked)} Why: ${stop(d.why)}${d.undo ? ` To undo: ${stop(d.undo)}` : ""}` }))),
    ].sort((a, b) => a.at - b.at);
    return { goal, ref, of, done, waits, rest, decided, seen: [...done, ...waits.map((x) => x.t).filter((t) => t.finished)] };
  });
}

/** What squadrant could not vouch for, in words; undefined when there is nothing to say. */
function unchecked(t: PlannerTask): string | undefined {
  const c = t.finished?.check;
  if (!c) return "its work was not looked at by squadrant";
  if (!c.code) return "work without code: nothing was reviewed or merged";
  if (c.noLiveCheck) return `no live check: ${line(c.noLiveCheck)}`;
  return c.liveCheckOlder ? "its live check is older than its last commit" : undefined;
}

/** What the commander may do after a patrol, as the history names it. */
const PATROL_ACTS: ReadonlySet<PlannerEvent["kind"]> = new Set(["session.asked", "setup.retried", "task.parked"]);

export function reportText(i: ReportInput): string {
  const { run } = i;
  const section = (head: string, lines: string[]) => (lines.length ? [`### ${head}`, "", ...lines.map((l) => `- ${l}`), ""] : []);
  const out = [`# Automatic mode, ${run.project}`, "", `${when(run.startedAt)} to ${run.endedAt ? when(run.endedAt) : `now (${when(i.now)}); it goes on`}. Written by squadrant from the task records.`, ""];
  const stops = i.events.filter((e) => e.kind === "run.paused");
  if (stops.length) out.push(...stops.map((e) => `- ${clock(e.at)} ${line(e.text)}`), "");
  const goals = parts(i);
  if (!goals.length) out.push("No goal of the run had anything to do.", "");
  for (const { goal, ref, of, done, waits, rest, decided, seen } of goals) {
    out.push(`## Goal: ${goal.text} [${goal.id}]`, "");
    out.push(...section("Done", done.map((t) => {
      const steps = of(t).flatMap((e) => /^Done workflow: (.+), ok$/.exec(e.text)?.[1] ?? []);
      return `${ref(t)}${t.pr ? `: ${t.pr.url}, ${t.pr.state === "open" ? "open" : t.pr.state}` : ""}${steps.length ? `. Done did: ${steps.join(", ")}` : ""}${t.pr?.state === "merged" ? ". To undo: revert that pull request" : ""}`;
    })));
    out.push(...section("Decided for you", decided.map((d) => `${ref(d.t)}: ${d.text}`)));
    out.push(...section("Waiting for you", waits.map(({ t, says, w }) => `${ref(t)}: ${stop(says)}${w?.where ? ` Answer in ${w.where}` : ""}`)));
    out.push(...section(run.endedAt ? "Not started, or still at work" : "At work, or still to come", rest.map((t) => `${ref(t)}: ${t.stage === "backlog" ? `in the backlog${phaseOf(t) ? `, phase ${phaseOf(t)}` : ", not in the plan of the goal"}` : t.finishing ? "its steps run" : "at work"}`)));
    out.push(...section("Not checked", seen.flatMap((t) => { const why = unchecked(t); return why ? [`${ref(t)}: ${why}`] : []; })));
    out.push(...section("Patrol", [...done, ...waits.map((x) => x.t), ...rest].flatMap((t) => [t, ...i.tasks.filter((c) => c.project === t.project && c.parent === t.id)]).flatMap((t) => of(t).flatMap((e) => {
      if (e.by.via === "patrol") return [`${ref(t)}: ${stop(e.text.replace(/^Patrol: /, ""))}`];
      return e.by.role === "commander" && PATROL_ACTS.has(e.kind) ? [`${ref(t)}: the commander: ${stop(e.text)}`] : [];
    }))));
    out.push(goal.state === "open" ? "The goal is not marked reached: that is yours to say." : `The goal is ${goal.state}.`, "");
  }
  return out.join("\n");
}

/** For the tab and Telegram. */
export function reportShort(i: ReportInput, path: string): string {
  const goals = parts(i);
  const n = (f: (g: (typeof goals)[number]) => unknown[]) => goals.reduce((s, g) => s + f(g).length, 0);
  const waits = goals.flatMap((g) => g.waits.map((w) => `- ${g.ref(w.t)}: ${line(w.says).slice(0, 200)}`));
  return [
    `Automatic mode, ${when(i.run.startedAt)} to ${i.run.endedAt ? clock(i.run.endedAt) : "now"}: ${n((g) => g.done)} done, ${n((g) => g.decided)} decided for you, ${waits.length} waiting for you.`,
    ...waits, `Report: ${path}`,
  ].join("\n");
}

export function writeRunReport(docsRoot: string, i: ReportInput): { path: string; short: string } {
  const path = runReportPath(docsRoot, i.run);
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomicSync(path, `${reportText(i).trimEnd()}\n`);
  return { path, short: reportShort(i, path) };
}

// What one run reads: the inbox of reportFault, the planner's failure events, the incidents squadrant records and
// the new lines of the daemon log. Each file is read from where the last run stopped.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Refusal } from "./refusals.js";
import { isAway, noAnswer, notAFault, outsideAway, wordsOf } from "./rules.js";
import { patrolInbox, reportDamaged, type FaultArea, type FaultEntry, type PlannerEvent } from "@squadrant/shared";

/** By file: which file it was (a rotated log is another one) and the byte the next run starts at. */
export type Cursors = Record<string, { ino: number; at: number }>;
export interface Seen { entry: FaultEntry; lines?: string[]; version?: string }
export interface Collected {
  seen: Seen[];
  /** A gate or a step that did its job and said no to the work: its session solves that. */
  refusals: Refusal[];
  /** New log lines that say nothing of a failure; they are counted (repeats.ts). */
  plain: { at: number; text: string; line: string; area: FaultArea }[];
  cursors: Cursors;
  /** Call when the records are written: only then the inbox is emptied. */
  done(): void;
}

/** One run takes at most this much of one file; the rest waits for the next. */
const MAX_BYTES = 1024 * 1024;
const MAX_LOG_FAULTS = 200;

const PLANNER_FAILURES: Partial<Record<PlannerEvent["kind"], { area: FaultArea; first?: true }>> = {
  // Only a review that gave no answer.
  "plan.reviewed": { area: "done-steps", first: true },
  "setup.failed": { area: "planner", first: true },
  "session.failed": { area: "planner", first: true },
  "chat.failed": { area: "messages", first: true },
  "message.not-delivered": { area: "messages", first: true },
  "session.close-failed": { area: "planner" },
};

/**
 * A step, the local gate or a card that stands still (t81). The daemon says on the event what broke by itself; that is a
 * fault although the session goes on. A step or gate that only said no is none. Steps that stopped leave a card that
 * waits for a person, and so does automatic mode when it parks one; a park at a stopped step is listed by the step.
 */
function stands(e: PlannerEvent): { area: FaultArea; what: string; lines?: string[]; asked?: true } | undefined {
  switch (e.kind) {
    case "workflow.failed": return e.decision ? undefined : { area: "done-steps", what: `a card is stuck: ${e.step ?? "a step"} did not pass`, lines: [`card ${e.task}: ${e.text}`], asked: true };
    case "workflow.sent-back": return e.broke && !isAway(e.broke) ? { area: "done-steps", what: `${e.step ? `${e.step} failed` : "A step failed"}: ${e.broke}` } : undefined;
    case "report.refused": return e.broke && !isAway(e.broke) ? { area: "done-steps", what: `The local gate could not check the work: ${e.broke}` } : undefined;
    // What a patrol parks is in the list as hanging.
    case "task.parked": return e.by.via === "automatic" && !e.step ? { area: "planner", what: `a card was parked: ${e.text.replace(/^Parked: /, "").slice(0, 200)}`, asked: true } : undefined;
    default: return undefined;
  }
}

const LOG_FAILURE = /\b(?:error|failed|failure|exception|crash(?:ed)?|TypeError|ReferenceError|EACCES|EPERM|ENOENT|EADDRINUSE)\b/i;
/** Lines that say "error" and are none: waits of the delivery, what the crash handler reports itself, stack frames. */
const LOG_HARMLESS = /\bdefer(?:red|s|ring)?\b|\bheld\b|\bdraft\b|uncaughtException|unhandledRejection|^\s+at /i;
/** A crew that never came up is reported where it is started. */
const REPORTED = /agent '[^']*' did not start in the crew pane/;
/** Lines about a failure that comes as an event or a report as well, or that is tried again. */
const LOG_TWICE = [
  /planner: [^\s/]+\/t\d+ ".*": .+ failed\. /,
  /planner: reopening \S+ failed \(.*\); trying again/,
  /planner: the commander of \S+ was not told what the patrol found/,
  /mailbox append failed project=/,
  /plugin-control: (?:unexpected|cannot listen on) /,
  /telegram (?:outbound|raw push) failed project=/,
  /captain-restart \S+: FAILED/,
  /router service start failed: /,
  /dashboard: stopped \(/,
  /workspace reconcile failed \(exit /,
];
/** Whole shapes that are no fault of ours: a delivery that worked, a notice that says what failed, a pane showing an error. */
const LOG_NOT_OURS = [
  /\boutcome=delivered\b/,
  /planner: notice for \S+ given to cmux: /,
  /probe -> CREW WARN \S+: pane shows an error string/,
];
const LOG_AREAS: [RegExp, FaultArea][] = [
  [/planner|patrol/i, "planner"], [/telegram/i, "telegram"], [/reactor|github/i, "github"], [/router/i, "router"],
  [/plugin.?control/i, "plugin-control"], [/mailbox|deliver/i, "messages"], [/knowledge|bridge/i, "knowledge"],
  [/dashboard/i, "dashboard"], [/cmux/i, "cmux"], [/config/i, "config"], [/workspace|catalog/i, "documents"],
];
const LOG_LINE = /^\[squadrant(?:d|-cli)\] (\d{4}-\d\d-\d\dT[\d:.]+Z) (.*)$/;

export function collect(o: { stateRoot: string; daemonLog: string; cursors?: Cursors; now: number; version?: string }): Collected {
  // Before the first run there is history nobody asked about: start at its end.
  const first = !o.cursors;
  const cursors: Cursors = { ...o.cursors };
  const seen: Seen[] = [];
  const refusals: Refusal[] = [];
  const read: string[] = [];
  const version = o.version ? { version: o.version } : {};

  /** The new complete lines of a file, and the ones before them for context. */
  function lines(file: string): { fresh: string[]; before: string[] } {
    let fd: number;
    try { fd = openSync(file, "r"); } catch (e) { reportDamaged("patrol", file, e, { stateRoot: o.stateRoot }); return { fresh: [], before: [] }; }
    try {
      const { size, ino } = fstatSync(fd);
      const was = cursors[file];
      let from = was ? was.at : first ? size : 0;
      if (size < from || (was && was.ino !== ino)) from = 0;
      const start = Math.max(0, from - 4096);
      const buf = Buffer.alloc(Math.min(size - start, MAX_BYTES + (from - start)));
      readSync(fd, buf, 0, buf.length, start);
      const head = buf.subarray(0, from - start).toString("utf-8");
      const tail = buf.subarray(from - start);
      const end = tail.lastIndexOf(10) + 1;
      cursors[file] = { ino, at: from + end };
      return { fresh: tail.subarray(0, end).toString("utf-8").split("\n").filter(Boolean), before: head.split("\n").filter(Boolean).slice(-5) };
    } finally {
      closeSync(fd);
    }
  }
  /** No fault, but shown: a request that got no answer for a reason we do not know. */
  const look = (of: Omit<FaultEntry, "what">, text: string, lines: string[]): void => {
    const what = noAnswer(text);
    if (what) seen.push({ entry: { ...of, what, look: "no-answer" }, lines, ...version });
  };
  const json = <T>(l: string, area: FaultArea, what: string): T | undefined => {
    try { return JSON.parse(l) as T; } catch { /* harmless: it is put into the list here, not lost */ seen.push({ entry: { at: o.now, area, what, first: true }, ...version }); return undefined; }
  };

  // ── the inbox ──
  const inbox = patrolInbox(o.stateRoot);
  let names: string[] = [];
  try { names = readdirSync(inbox).filter((n) => n.endsWith(".json")).sort(); } catch { /* harmless: nothing was reported yet */ }
  for (const n of names) {
    const file = join(inbox, n);
    read.push(file);
    const damaged = "a damaged report in the inbox of Patrol";
    const entry = json<FaultEntry>(readFileSync(file, "utf-8"), "patrol", damaged);
    if (!entry) continue;
    if (entry.area && entry.what) {
      const { error: _error, first: _first, what: _what, ...of } = entry;
      if (!outsideAway(entry)) seen.push({ entry, ...version });
      else look(of, wordsOf(entry), [wordsOf(entry)]);
    } else seen.push({ entry: { at: o.now, area: "patrol", what: damaged }, ...version });
  }

  // ── the planner's failures ──
  const planner = join(o.stateRoot, "_planner");
  let projects: string[] = [];
  try { projects = readdirSync(planner).filter((p) => !p.startsWith("_")); } catch { /* harmless: no commander anywhere */ }
  for (const project of projects) {
    for (const l of lines(join(planner, project, "events.jsonl")).fresh) {
      const e = json<PlannerEvent>(l, "planner", "a damaged line in the events of the task records");
      if (!e?.kind) continue;
      const of = { at: e.at, project, ...(e.task ? { task: e.task } : {}) };
      // A tool of a step often ends with an ordinary exit when the network is away; only all of its words say so.
      if (e.task && !(e.step && isAway(e.text))) for (const said of e.said ?? []) refusals.push({ at: e.at, said, project, task: e.task, text: e.text });
      const still = stands(e);
      if (still) seen.push({ entry: { ...of, area: still.area, what: still.what, first: true, ...(still.asked ? { asked: true } : {}) }, ...(still.lines ? { lines: still.lines } : {}), ...version });
      const kind = PLANNER_FAILURES[e.kind];
      const said = [`${e.task ? `card ${e.task}: ` : ""}${e.text}`];
      if (e.kind === "workflow.sent-back" || e.kind === "report.refused") look({ ...of, area: "done-steps" }, e.broke ?? e.text, said);
      if (!kind || REPORTED.test(e.text) || (e.kind === "plan.reviewed" && !/: no answer \(try /.test(e.text))) continue;
      // A lost message is lost, whatever its text.
      if (kind.area !== "messages" && notAFault(e.text)) { look({ ...of, area: kind.area }, e.text, said); continue; }
      seen.push({ entry: { ...of, area: kind.area, what: e.text, ...(kind.first ? { first: true } : {}) }, ...version });
    }
  }

  // ── incidents ──
  for (const l of lines(join(o.stateRoot, "status", "incidents.jsonl")).fresh) {
    const e = json<{ ts: number; event: string; carried?: boolean; incident?: { subject?: string; reason?: string; message?: string } }>(l, "agents", "a damaged line in the incidents");
    const i = e?.incident;
    if (!e || e.event !== "open" || e.carried || !i?.subject || /^(?:machine|network)$/.test(i.subject) || /network/i.test(i.reason ?? "")) continue;
    const project = /^session:([^/]+)\//.exec(i.subject)?.[1];
    const words = `${i.reason ?? ""} ${i.message ?? ""}`;
    const of = { at: e.ts, area: "agents" as const, ...(project ? { project } : { raw: true }) };
    if (notAFault(words)) { look(of, words, [words]); continue; }
    seen.push({ entry: { ...of, what: i.message ?? i.reason ?? i.subject }, ...version });
  }

  // ── the daemon log ──
  const log = lines(o.daemonLog);
  const plain: Collected["plain"] = [];
  let taken = 0;
  log.fresh.forEach((l, i) => {
    const m = LOG_LINE.exec(l);
    const what = m ? m[2] : l;
    const at = m ? Date.parse(m[1]) : o.now;
    const area = LOG_AREAS.find(([re]) => re.test(what))?.[1] ?? "daemon";
    const context = () => [...log.before, ...log.fresh.slice(0, i)].slice(-5).concat(log.fresh.slice(i, i + 6));
    const elsewhere = [...LOG_NOT_OURS, ...LOG_TWICE].some((re) => re.test(l));
    if (noAnswer(l) && !elsewhere && taken < MAX_LOG_FAULTS) { taken++; look({ at, area, raw: true }, l, context()); }
    if (!LOG_FAILURE.test(l) && !notAFault(l) && !/^\s/.test(l)) plain.push({ at, text: what, line: l, area });
    if (!LOG_FAILURE.test(l) || LOG_HARMLESS.test(l) || notAFault(l) || elsewhere || (/Command failed: gh /.test(l) && notAFault(log.fresh[i + 1] ?? "")) || taken >= MAX_LOG_FAULTS) return;
    taken++;
    seen.push({
      entry: { at, area, what: what.slice(0, 500), raw: true },
      lines: context(),
      ...version,
    });
  });

  return { seen, refusals, plain, cursors, done: () => { for (const f of read) rmSync(f, { force: true }); } };
}

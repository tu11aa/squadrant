// What one run reads: the inbox of reportFault, the planner's failure events, the incidents squadrant records and
// the new lines of the daemon log. Each file is read from where the last run stopped.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { notAFault } from "./rules.js";
import { patrolInbox, type FaultArea, type FaultEntry } from "@squadrant/shared";

/** By file: which file it was (a rotated log is another one) and the byte the next run starts at. */
export type Cursors = Record<string, { ino: number; at: number }>;
export interface Seen { entry: FaultEntry; lines?: string[]; version?: string }
export interface Collected {
  seen: Seen[];
  cursors: Cursors;
  /** Call when the records are written: only then the inbox is emptied. */
  done(): void;
}

/** One run takes at most this much of one file; the rest waits for the next. */
const MAX_BYTES = 1024 * 1024;
const MAX_LOG_FAULTS = 200;

const PLANNER_FAILURES: Record<string, { area: FaultArea; first?: true }> = {
  "workflow.failed": { area: "done-steps", first: true },
  "workflow.sent-back": { area: "done-steps", first: true },
  // Only a review that gave no answer.
  "plan.reviewed": { area: "done-steps", first: true },
  "setup.failed": { area: "planner", first: true },
  "session.failed": { area: "planner", first: true },
  "chat.failed": { area: "messages", first: true },
  "message.not-delivered": { area: "messages", first: true },
  // The local gate saying no is mostly a red test of the task, so it takes three.
  "report.refused": { area: "done-steps" },
  "session.close-failed": { area: "planner" },
};

/** A step that did its job and said no to the work: findings, a conflict, red checks. Its session solves that. */
export const WORK_SAID_NO = /Review failed\b.*?, \d+ findings?\b|not mergeable|merge conflict|CONFLICT \(|other commits than the checked one|no pull request yet|checks were not successful|\btests? failed\b/;

const LOG_FAILURE = /\b(?:error|failed|failure|exception|crash(?:ed)?|TypeError|ReferenceError|EACCES|EPERM|ENOENT|EADDRINUSE)\b/i;
/** Lines that say "error" and are none: waits of the delivery, what the crash handler reports itself, stack frames. */
const LOG_HARMLESS = /\bdefer(?:red|s|ring)?\b|\bheld\b|\bdraft\b|uncaughtException|unhandledRejection|^\s+at /i;
/** A crew that never came up is reported where it is started. */
const REPORTED = /agent '[^']*' did not start in the crew pane/;
/** The same words for a step that broke, whether it was sent back or stopped, and whoever was told. */
const stepWords = (text: string) => text.replace(/^(?:Before review|Done|While it waited for you): /, "").replace(/\. (?:captain|crew|session) "[^"]*" was told \(failure \d+ of \d+\)$/, "");
/** Lines about a failure that comes as an event or a report as well, or that is tried again. */
const LOG_TWICE = [
  /planner: [^\s/]+\/t\d+ ".*": .+ failed\. /,
  /planner: reopening \S+ failed \(.*\); trying again/,
  /planner: the commander of \S+ was not told what the patrol found/,
  /mailbox append failed project=/,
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
const LOG_LINE = /^\[squadrantd\] (\d{4}-\d\d-\d\dT[\d:.]+Z) (.*)$/;

export function collect(o: { stateRoot: string; daemonLog: string; cursors?: Cursors; now: number; version?: string }): Collected {
  // Before the first run there is history nobody asked about: start at its end.
  const first = !o.cursors;
  const cursors: Cursors = { ...o.cursors };
  const seen: Seen[] = [];
  const read: string[] = [];
  const version = o.version ? { version: o.version } : {};

  /** The new complete lines of a file, and the ones before them for context. */
  function lines(file: string): { fresh: string[]; before: string[] } {
    let fd: number;
    try { fd = openSync(file, "r"); } catch { return { fresh: [], before: [] }; }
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
  const json = <T>(l: string): T | undefined => { try { return JSON.parse(l) as T; } catch { return undefined; } };

  // ── the inbox ──
  const inbox = patrolInbox(o.stateRoot);
  let names: string[] = [];
  try { names = readdirSync(inbox).filter((n) => n.endsWith(".json")).sort(); } catch { /* nothing was reported yet */ }
  for (const n of names) {
    const file = join(inbox, n);
    read.push(file);
    const entry = json<FaultEntry>(readFileSync(file, "utf-8"));
    if (entry?.area && entry.what) seen.push({ entry, ...version });
    else seen.push({ entry: { at: o.now, area: "patrol", what: "a damaged report in the inbox of Patrol" }, ...version });
  }

  // ── the planner's failures ──
  const planner = join(o.stateRoot, "_planner");
  let projects: string[] = [];
  try { projects = readdirSync(planner).filter((p) => !p.startsWith("_")); } catch { /* no commander anywhere */ }
  for (const project of projects) {
    for (const l of lines(join(planner, project, "events.jsonl")).fresh) {
      const e = json<{ at: number; task?: string; kind: string; text: string }>(l);
      const kind = e && PLANNER_FAILURES[e.kind];
      if (!e || !kind) continue;
      if (REPORTED.test(e.text) || (e.kind === "plan.reviewed" && !/: no answer \(try /.test(e.text))) continue;
      // A lost message is lost, whatever its text.
      if (kind.area !== "messages" && (notAFault(e.text) || (kind.area === "done-steps" && WORK_SAID_NO.test(e.text)))) continue;
      seen.push({ entry: { at: e.at, area: kind.area, what: kind.area === "done-steps" ? stepWords(e.text) : e.text, project, ...(e.task ? { task: e.task } : {}), ...(kind.first ? { first: true } : {}) }, ...version });
    }
  }

  // ── incidents ──
  for (const l of lines(join(o.stateRoot, "status", "incidents.jsonl")).fresh) {
    const e = json<{ ts: number; event: string; carried?: boolean; incident?: { subject?: string; reason?: string; message?: string } }>(l);
    const i = e?.incident;
    if (!e || e.event !== "open" || e.carried || !i?.subject || /^(?:machine|network)$/.test(i.subject) || /network/i.test(i.reason ?? "")) continue;
    if (notAFault(`${i.reason ?? ""} ${i.message ?? ""}`)) continue;
    const project = /^session:([^/]+)\//.exec(i.subject)?.[1];
    seen.push({ entry: { at: e.ts, area: "agents", what: i.message ?? i.reason ?? i.subject, ...(project ? { project } : { raw: true }) }, ...version });
  }

  // ── the daemon log ──
  const log = lines(o.daemonLog);
  let taken = 0;
  log.fresh.forEach((l, i) => {
    if (!LOG_FAILURE.test(l) || LOG_HARMLESS.test(l) || notAFault(l) || [...LOG_NOT_OURS, ...LOG_TWICE].some((re) => re.test(l)) || (/Command failed: gh /.test(l) && notAFault(log.fresh[i + 1] ?? "")) || taken >= MAX_LOG_FAULTS) return;
    taken++;
    const m = LOG_LINE.exec(l);
    const what = m ? m[2] : l;
    seen.push({
      entry: { at: m ? Date.parse(m[1]) : o.now, area: LOG_AREAS.find(([re]) => re.test(what))?.[1] ?? "daemon", what: what.slice(0, 500), raw: true },
      lines: [...log.before, ...log.fresh.slice(0, i)].slice(-5).concat(log.fresh.slice(i, i + 6)),
      ...version,
    });
  });

  return { seen, cursors, done: () => { for (const f of read) rmSync(f, { force: true }); } };
}

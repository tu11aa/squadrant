// Crews in projects without the commander have no card, so they have rules of their own, on the crew records. A
// script cannot solve either of them: both go to that project's captain.
import type { TaskRecord } from "@squadrant/shared";

const LIFE_MS = 60 * 60_000;
const QUESTION_MS = 30 * 60_000;

export interface CrewFacts { working?: boolean; transcriptAt?: number }
export interface CrewFinding {
  project: string;
  id: string;
  name: string;
  cause: "no-life" | "question-open";
  says: string;
  since: number;
}

/** `since` is the crew's own last sign, so one hang keeps one time; before an awake hour (30 minutes) there is none. */
export function crewFindings(records: TaskRecord[], facts: (r: TaskRecord) => CrewFacts, now: number, awakeSince = 0): CrewFinding[] {
  return records.flatMap((r): CrewFinding[] => {
    // A crew with a task record is watched by the rules of its card; one the operator drives is theirs.
    if (r.plannerTask || r.operatorHold) return [];
    const of = (cause: CrewFinding["cause"], says: string, since: number) => [{ project: r.project, id: r.id, name: r.name ?? r.id.slice(0, 8), cause, says, since }];
    if (r.state === "blocked" && r.question) {
      return now - Math.max(r.lastHeartbeat, awakeSince) >= QUESTION_MS ? of("question-open", "a question is open for over 30 minutes", r.lastHeartbeat) : [];
    }
    if (r.state !== "working" && r.state !== "submitted" && r.state !== "stalled") return [];
    const f = facts(r);
    const sign = Math.max(r.lastHeartbeat, f.transcriptAt ?? 0);
    return !f.working && now - Math.max(sign, awakeSince) >= LIFE_MS ? of("no-life", "at work, with no sign of life for an hour", sign) : [];
  });
}

/** Does something under this process work? A command of Claude's shell tool, or anything that uses the CPU. */
export function busyUnder(ps: string, pid: number): boolean {
  const all = ps.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(l);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), cpu: Number(m[3]), command: m[4] }] : [];
  });
  const under = new Set([pid]);
  for (let grown = true; grown;) {
    grown = false;
    for (const p of all) if (under.has(p.parent) && !under.has(p.pid)) { under.add(p.pid); grown = true; }
  }
  return all.some((p) => p.pid !== pid && under.has(p.pid) && (p.cpu >= 1 || p.command.includes("shell-snapshots")));
}

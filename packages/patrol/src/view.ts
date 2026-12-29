// What the tab, the CLI and MCP read: Patrol's state, and one fault as a reader may see it.
import { FAULT_AREAS, type Fault, type FaultArea, type FaultEvidence } from "@squadrant/shared";
import { readRunState } from "./run.js";

export interface PatrolStatus {
  on: boolean;
  everyMinutes: number;
  /** The last run, and when hanging work was last looked for. */
  lastRun?: { at: number; ms: number; found: number; did: string[] };
  lookedAt?: number;
  /** No network: hanging work waits. */
  offline?: true;
  open: number;
  seen: number;
  /** No fault: the same refusal on many cards, or a log line that comes unusually often. */
  look: number;
  /** The modules of squadrant with their open faults. */
  areas: { area: FaultArea; open: number }[];
}

export function patrolStatus(o: { stateRoot: string; on: boolean; everyMinutes: number; faults: Fault[] }): PatrolStatus {
  const state = readRunState(o.stateRoot);
  const open = o.faults.filter((f) => f.state === "fault");
  return {
    on: o.on, everyMinutes: o.everyMinutes,
    ...(state ? { lastRun: state.last } : {}), ...(state?.lookedAt ? { lookedAt: state.lookedAt } : {}), ...(state?.offline ? { offline: true as const } : {}),
    open: open.length, seen: o.faults.filter((f) => f.state === "seen").length, look: o.faults.filter((f) => f.state === "look").length,
    areas: FAULT_AREAS.map((area) => ({ area, open: open.filter((f) => f.area === area).length })),
  };
}

/** Who reads: the operator sees all of it; an agent its own project in full, of another one only kind and time. */
export interface Reader { agent: boolean; project?: string }

export interface SeenFault { fault: Fault; evidence: FaultEvidence[]; withheld?: true }

const own = (f: Fault, r: Reader) => !!r.project && f.projects.includes(r.project);
/** What says nothing about any project. */
const bare = (f: Fault, title: string): Fault =>
  ({ id: f.id, area: f.area, title, kind: f.kind, state: f.state, count: f.count, firstAt: f.firstAt, lastAt: f.lastAt, times: f.times, projects: [], history: [] });

export function faultFor(f: Fault, r: Reader): Fault {
  if (!r.agent) return f;
  if (f.projects.length && !own(f, r)) return bare(f, "a fault in another project");
  if (f.raw) return bare(f, "a fault that belongs to no project");
  // Its title and history may come from another project it was seen in.
  if (f.projects.length > 1) return { ...bare(f, "a fault in this project and others"), projects: [r.project!], ...(f.place ? { place: f.place } : {}) };
  return f;
}

export function evidenceFor(f: Fault, evidence: FaultEvidence[], r: Reader): SeenFault {
  if (!r.agent) return { fault: f, evidence };
  const fault = faultFor(f, r);
  if (f.raw || (f.projects.length && !own(f, r))) return { fault, evidence: [], withheld: true };
  const mine = evidence.flatMap((e): FaultEvidence[] => {
    if (e.project) return e.project === r.project ? [e] : [];
    // Of the machine, not of a project: where it broke, without words and lines that may name one.
    const { lines: _lines, error, ...rest } = e;
    const at = error?.stack?.split("\n").filter((l) => /^\s*at /.test(l)).join("\n");
    return [{ ...rest, ...(error ? { error: { name: error.name, ...(error.code ? { code: error.code } : {}), message: "", ...(at ? { stack: at } : {}) } } : {}) }];
  });
  return { fault, evidence: mine, ...(mine.length < evidence.length ? { withheld: true as const } : {}) };
}

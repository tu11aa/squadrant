// What the tab, the CLI and MCP read: Patrol's state, and one fault as a reader may see it.
import { FAULT_AREAS, type Fault, type FaultArea, type FaultEvidence } from "@squadrant/shared";
import { readRunState } from "./run.js";

export interface PatrolStatus {
  on: boolean;
  everyMinutes: number;
  /** The last run, and when hanging work was last looked for. */
  lastRun?: { at: number; ms: number; found: number; did: string[] };
  lookedAt?: number;
  open: number;
  seen: number;
  /** The modules of squadrant with their open faults. */
  areas: { area: FaultArea; open: number }[];
}

export function patrolStatus(o: { stateRoot: string; on: boolean; everyMinutes: number; faults: Fault[] }): PatrolStatus {
  const state = readRunState(o.stateRoot);
  const open = o.faults.filter((f) => f.state === "fault");
  return {
    on: o.on, everyMinutes: o.everyMinutes,
    ...(state ? { lastRun: state.last } : {}), ...(state?.lookedAt ? { lookedAt: state.lookedAt } : {}),
    open: open.length, seen: o.faults.filter((f) => f.state === "seen").length,
    areas: FAULT_AREAS.map((area) => ({ area, open: open.filter((f) => f.area === area).length })),
  };
}

/** Who reads: the operator sees all of it; an agent sees another project's fault only by kind and time. */
export interface Reader { agent: boolean; project?: string }

export interface SeenFault { fault: Fault; evidence: FaultEvidence[]; withheld?: true }

const foreign = (projects: string[], r: Reader) => r.agent && projects.length > 0 && !(r.project && projects.includes(r.project));

export function faultFor(f: Fault, r: Reader): Fault {
  if (!foreign(f.projects, r)) return r.agent && f.projects.length > 1 ? { ...f, projects: [r.project!] } : f;
  return { id: f.id, area: f.area, title: "a fault in another project", kind: f.kind, state: f.state, count: f.count, firstAt: f.firstAt, lastAt: f.lastAt, times: f.times, projects: [], history: [] };
}

export function evidenceFor(f: Fault, evidence: FaultEvidence[], r: Reader): SeenFault {
  if (!r.agent) return { fault: f, evidence };
  if (foreign(f.projects, r)) return { fault: faultFor(f, r), evidence: [], withheld: true };
  const mine = evidence.flatMap((e): FaultEvidence[] => {
    if (e.project && e.project !== r.project) return [];
    // Lines around an occurrence come from a log of the whole machine, unless the occurrence is the reader's own.
    const { lines, ...rest } = e;
    return [e.project ? e : rest];
  });
  return { fault: faultFor(f, r), evidence: mine, ...(mine.length < evidence.length ? { withheld: true as const } : {}) };
}

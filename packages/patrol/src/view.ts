// What the tab, the CLI and MCP read: Patrol's state, and one fault as a reader may see it.
import { FAULT_AREAS, type Fault, type FaultArea, type FaultEvidence } from "@squadrant/shared";
import { AUTO_FIX_OFF, wantsHealer } from "./queue.js";
import type { HealedFault, HealState } from "./heals.js";
import { readRunState } from "./run.js";
import type { UpdateView } from "./update.js";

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
  /** Healings that wait for the operator, and those that go on. */
  waits: number;
  fixing: number;
  /** Faults that get a healer when it is their turn. */
  line: number;
  /** Open faults on a card that asks the operator already: no healer by itself. */
  asked: number;
  limits: { healers: number; perDay: number; autoFix?: boolean };
  healing?: HealState;
  /** The build this Mac runs and whether it follows develop; nothing where no daemon is registered. */
  update?: UpdateView;
  /** The setting "update by itself". */
  updates?: boolean;
  /** The modules of squadrant with their open faults. */
  areas: { area: FaultArea; open: number }[];
}

export function patrolStatus(o: { stateRoot: string; on: boolean; everyMinutes: number; faults: HealedFault[]; limits: PatrolStatus["limits"]; healing?: HealState; update?: UpdateView; updates?: boolean }): PatrolStatus {
  const state = readRunState(o.stateRoot);
  const at = (...s: HealedFault["stand"][]) => o.faults.filter((f) => s.includes(f.stand));
  const open = at("fault", "fixing", "waits");
  return {
    on: o.on, everyMinutes: o.everyMinutes,
    ...(state ? { lastRun: state.last } : {}), ...(state?.lookedAt ? { lookedAt: state.lookedAt } : {}), ...(state?.offline ? { offline: true as const } : {}),
    open: open.length, seen: at("seen").length, look: at("look").length, waits: at("waits").length, fixing: at("fixing").length, line: o.faults.filter((f) => wantsHealer(f, f.heal)).length, asked: at("fault").filter((f) => f.asked && !f.heal?.asked).length,
    limits: o.limits, ...(o.healing ? { healing: withSwitch(o.healing, o.limits.autoFix) } : {}), ...(o.update ? { update: o.update, updates: !!o.updates } : {}),
    areas: FAULT_AREAS.map((area) => ({ area, open: open.filter((f) => f.area === area).length })),
  };
}

/** The switch counts at once; what the daemon wrote before it was turned may be old. */
function withSwitch(h: HealState, autoFix?: boolean): HealState {
  if (autoFix === false) return { ...h, why: AUTO_FIX_OFF };
  if (h.why !== AUTO_FIX_OFF) return h;
  const { why: _why, ...rest } = h;
  return rest;
}

/** Who reads: the operator sees all of it; an agent its own project in full, of another one only kind and time. */
export interface Reader { agent: boolean; project?: string; /** The card its session holds. */ task?: string }

export interface SeenFault { fault: HealedFault; evidence: FaultEvidence[]; withheld?: true }

const own = (f: Fault, r: Reader) => !!r.project && f.projects.includes(r.project);
/** What says nothing about any project. */
const bare = (f: Fault, title: string): Fault =>
  ({ id: f.id, area: f.area, title, kind: f.kind, state: f.state, count: f.count, firstAt: f.firstAt, lastAt: f.lastAt, times: f.times, projects: [], history: [] });

/** A healer reads all of the fault it was started for: it cannot find the cause otherwise. */
const heals = (f: HealedFault, r: Reader) => !!r.task && f.heal?.task === r.task && f.heal.project === r.project;

export function faultFor(f: HealedFault, r: Reader): HealedFault {
  if (!r.agent || heals(f, r)) return f;
  const seen = cutFor(f, r);
  if (seen !== f) return { ...seen, stand: f.stand };
  // What a healer wrote is of the project it works in; another one sees where the fix stands.
  const h = f.heal;
  return !h || h.project === r.project ? f : { ...f, heal: { fault: h.fault, project: h.project, step: h.step, starts: h.starts, attempts: h.attempts, history: [], ...(h.ticket ? { ticket: h.ticket } : {}) } };
}
function cutFor(f: Fault, r: Reader): Fault {
  if (f.projects.length && !own(f, r)) return bare(f, "a fault in another project");
  if (f.raw) return bare(f, "a fault that belongs to no project");
  // Its title and history may come from another project it was seen in.
  if (f.projects.length > 1) return { ...bare(f, "a fault in this project and others"), projects: [r.project!], ...(f.place ? { place: f.place } : {}) };
  return f;
}

export function evidenceFor(f: HealedFault, evidence: FaultEvidence[], r: Reader): SeenFault {
  if (!r.agent || heals(f, r)) return { fault: f, evidence };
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

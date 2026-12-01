// Autopilot: the operator approved a plan and is away (asleep). The captain drives the plan; the DAEMON
// tracks it so the captain does not poll. One run record per project under <stateRoot>/autopilot/<project>.json.
// The daemon evaluates it on a timer (evaluateAutopilot is pure) and tells the captain only on a CHANGE:
// a crew blocked too long, a crew too big to re-task, the machine unsafe, every crew finished.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TERMINAL_STATES } from "@squadrant/shared";
import type { TaskState } from "@squadrant/shared";
import { runTool } from "./daemon/power-mode.js";

export interface MachineSafety {
  /** true on AC power, false on battery, null unknown. */
  onAC: boolean | null;
  batteryPct: number | null;
  /** pmset disablesleep: true when the machine will not sleep on lid close. */
  sleepDisabled: boolean | null;
}

/** Pure. Parses `pmset -g batt` and `pmset -g` output. */
export function parseMachineSafety(battOut: string, pmsetOut: string): MachineSafety {
  const src = /Now drawing from '(AC Power|Battery Power|UPS Power)'/.exec(battOut)?.[1];
  const pct = /(\d{1,3})%/.exec(battOut)?.[1];
  const sd = /SleepDisabled\s+(\d)/.exec(pmsetOut)?.[1];
  return {
    onAC: src ? src !== "Battery Power" : null,
    batteryPct: pct ? Number(pct) : null,
    sleepDisabled: sd ? sd === "1" : null,
  };
}

export async function readMachineSafety(): Promise<MachineSafety> {
  if (process.platform !== "darwin") return { onAC: null, batteryPct: null, sleepDisabled: null };
  const [b, p] = await Promise.all([runTool("pmset", ["-g", "batt"]), runTool("pmset", ["-g"])]);
  return parseMachineSafety(b, p);
}

export interface AutopilotRun {
  schema: 1;
  project: string;
  /** Absolute path of the approved plan. */
  plan: string;
  /** Branch the crews' PRs integrate into; the captain opens ONE PR from it to `base`. Never merged into base by autopilot. */
  integrationBranch: string;
  base: string;
  startedAt: number;
  status: "active" | "stopped";
  stoppedAt?: number;
  /** false for a daytime run (start --no-machine-check): charger and battery are not the captain's concern. Absent = true. */
  machineCheck?: boolean;
  /** Minutes a crew may stay blocked before the captain is reminded. Absent = 10. */
  blockedAfterMin?: number;
  /** Minutes with nobody working before the OPERATOR is pinged that the run looks stuck. Absent = 15. */
  stallAfterMin?: number;
  /**
   * Bash allow rules (validated `Bash(<prefix>:*)`) the OPERATOR granted every crew of this run, via
   * `autopilot start --crew-allow`. `crew spawn` applies them automatically and the captain cannot widen them.
   */
  crewAllow?: string[];
  /** Latches so the captain hears each change once. */
  latch: {
    machineUnsafe?: boolean;
    /** crew task id -> { first time seen blocked, reminded }. */
    blocked?: Record<string, { since: number; reminded: boolean }>;
    /** crew task ids already told to compact. */
    compact?: string[];
    allDone?: boolean;
    /** The operator was already pinged about the current stall. */
    stalled?: boolean;
  };
  lastDigest?: { at: number; counts: Record<string, number>; machine: MachineSafety };
}

export const autopilotDir = (stateRoot: string): string => join(stateRoot, "autopilot");
export const autopilotPath = (stateRoot: string, project: string): string => join(autopilotDir(stateRoot), `${project}.json`);

export function readRun(stateRoot: string, project: string): AutopilotRun | null {
  try {
    const r = JSON.parse(readFileSync(autopilotPath(stateRoot, project), "utf8")) as AutopilotRun;
    return r && r.schema === 1 && typeof r.project === "string" && r.latch ? r : null;
  } catch { return null; }
}

export function writeRun(stateRoot: string, run: AutopilotRun): void {
  mkdirSync(autopilotDir(stateRoot), { recursive: true });
  const p = autopilotPath(stateRoot, run.project);
  writeFileSync(`${p}.tmp`, JSON.stringify(run, null, 1));
  renameSync(`${p}.tmp`, p);
}

export function newRun(o: { project: string; plan: string; integrationBranch: string; base: string; now: number; machineCheck?: boolean; blockedAfterMin?: number; stallAfterMin?: number; crewAllow?: string[] }): AutopilotRun {
  return { schema: 1, project: o.project, plan: o.plan, integrationBranch: o.integrationBranch, base: o.base, startedAt: o.now, status: "active", latch: {}, ...(o.machineCheck === false ? { machineCheck: false } : {}), ...(o.blockedAfterMin ? { blockedAfterMin: o.blockedAfterMin } : {}), ...(o.stallAfterMin ? { stallAfterMin: o.stallAfterMin } : {}), ...(o.crewAllow?.length ? { crewAllow: o.crewAllow } : {}) };
}

export interface TrackedTask {
  id: string;
  name?: string;
  state: TaskState;
  question?: string;
  createdAt: number;
  /** last event time (heartbeat). Falls back to createdAt. */
  lastActivityAt?: number;
  /** live context tokens, null when unknown. */
  ctxTokens: number | null;
}

export interface EvaluateInput {
  run: AutopilotRun;
  tasks: readonly TrackedTask[];
  machine: MachineSafety;
  now: number;
  crewSoft: number;
  /** A crew blocked this long without leaving blocked gets one reminder. Default 10 min. */
  blockedAfterMs?: number;
  /** Below this battery % (or off AC) the captain is told to stop spawning. Default 20. */
  minBattery?: number;
}

/** `messages` go to the captain; `operatorMessages` go to the operator (squadrant notify). */
export interface EvaluateResult { run: AutopilotRun; messages: string[]; operatorMessages: string[] }

const label = (t: TrackedTask): string => t.name ?? t.id.slice(0, 8);
const k = (n: number): string => `${Math.round(n / 1000)}k`;

/** Pure: next run record + the messages the captain should get now. Never mutates `input.run`. */
export function evaluateAutopilot(i: EvaluateInput): EvaluateResult {
  const run: AutopilotRun = { ...i.run, latch: { ...i.run.latch } };
  const messages: string[] = [];
  const operatorMessages: string[] = [];
  const blockedAfter = i.blockedAfterMs ?? (run.blockedAfterMin ?? 10) * 60_000;
  const minBattery = i.minBattery ?? 20;
  if (run.status !== "active") return { run, messages, operatorMessages };

  // machine
  const unsafe = run.machineCheck !== false && (i.machine.onAC === false || (i.machine.batteryPct !== null && i.machine.batteryPct < minBattery));
  if (unsafe && !run.latch.machineUnsafe) {
    run.latch.machineUnsafe = true;
    messages.push(`AUTOPILOT: machine unsafe (${i.machine.onAC === false ? "charger disconnected" : "battery low"}, ${i.machine.batteryPct ?? "?"}%). Do not spawn new crews. Let running crews finish their step, write the handoff and the report, then notify the operator.`);
  } else if (!unsafe && run.latch.machineUnsafe) {
    run.latch.machineUnsafe = false;
    messages.push("AUTOPILOT: machine is safe again (charger connected, battery ok). You may spawn crews again.");
  }

  // crews of this run only
  const mine = i.tasks.filter((t) => t.createdAt >= run.startedAt);
  const live = mine.filter((t) => !TERMINAL_STATES.has(t.state));

  // blocked too long
  const blocked: Record<string, { since: number; reminded: boolean }> = {};
  for (const t of live.filter((x) => x.state === "blocked")) {
    const prev = run.latch.blocked?.[t.id] ?? { since: i.now, reminded: false };
    if (!prev.reminded && i.now - prev.since >= blockedAfter) {
      prev.reminded = true;
      messages.push(`AUTOPILOT: crew ${label(t)} has been blocked for ${Math.round((i.now - prev.since) / 60_000)} min and nobody answered${t.question ? `: ${t.question.slice(0, 200)}` : ""}. Answer it now (plan, then safest reversible default, else park the item).`);
    }
    blocked[t.id] = prev;
  }
  run.latch.blocked = blocked;

  // too big to re-task
  const compact = new Set(run.latch.compact ?? []);
  for (const t of live.filter((x) => x.state === "review")) {
    if (t.ctxTokens !== null && t.ctxTokens >= i.crewSoft && !compact.has(t.id)) {
      compact.add(t.id);
      messages.push(`AUTOPILOT: crew ${label(t)} is at ${k(t.ctxTokens)} context. Compact it before re-tasking: squadrant crew compact ${run.project} ${label(t)} --keep "<branch, item, decisions>".`);
    }
  }
  run.latch.compact = [...compact].filter((id) => live.some((t) => t.id === id));

  // everything finished
  if (mine.length > 0 && live.length === 0) {
    if (!run.latch.allDone) {
      run.latch.allDone = true;
      const failed = mine.filter((t) => t.state === "failed");
      messages.push(failed.length
        ? `AUTOPILOT: every crew of this run has finished, but ${failed.length} failed (${failed.map(label).join(", ")}). Re-task or park those items first (see the gap rules), then verify the integration branch, open the one PR into the base branch (do not merge it), write the report and notify the operator.`
        : "AUTOPILOT: every crew of this run has finished. Verify the integration branch, open the one PR into the base branch (do not merge it), write the report and notify the operator.");
    }
  } else if (live.length > 0) run.latch.allDone = false;

  // nobody working for a long time while the run is not finished: the captain is probably stuck (permission block,
  // an unanswered decision). Ping the operator once; re-arm when work resumes.
  const busy = live.some((t) => t.state === "submitted" || t.state === "working");
  const lastActivity = Math.max(run.startedAt, ...mine.map((t) => t.lastActivityAt ?? t.createdAt));
  const stallMs = (run.stallAfterMin ?? 15) * 60_000;
  const finished = mine.length > 0 && live.length === 0;
  if (busy || finished) run.latch.stalled = false;
  else if (!run.latch.stalled && i.now - lastActivity >= stallMs) {
    run.latch.stalled = true;
    const waiting = live.length ? `${live.length} crew(s) waiting (${live.map((t) => `${label(t)}:${t.state}`).join(", ")})` : "no crew running";
    operatorMessages.push(`AUTOPILOT may be stuck on '${run.project}': nothing has been working for ${Math.round((i.now - lastActivity) / 60_000)} min (${waiting}). The captain may be waiting on a permission or a decision. Look at its tab.`);
  }

  const counts: Record<string, number> = {};
  for (const t of mine) counts[t.state] = (counts[t.state] ?? 0) + 1;
  run.lastDigest = { at: i.now, counts, machine: i.machine };
  return { run, messages, operatorMessages };
}

export interface PreflightInput {
  planExists: boolean;
  projectRegistered: boolean;
  existing: AutopilotRun | null;
  machine: MachineSafety;
  /** Skip the sleep/charger checks (a daytime run). */
  skipMachine?: boolean;
  /** Skip the registered-project check is never allowed. */
}

/** Pure: the reasons a run must not start. Empty = go. */
export function autopilotPreflight(i: PreflightInput): string[] {
  const out: string[] = [];
  if (!i.projectRegistered) out.push("project is not registered");
  if (!i.planExists) out.push("plan file not found");
  if (i.existing?.status === "active") out.push(`an autopilot run is already active for this project (started ${new Date(i.existing.startedAt).toISOString()}); stop it first`);
  if (!i.skipMachine) {
    if (i.machine.onAC !== true) out.push("not on AC power: connect the charger (or pass --no-machine-check for a daytime run)");
    if (i.machine.sleepDisabled !== true) out.push("the machine will sleep when the lid closes: run `sudo pmset -a disablesleep 1` first (or pass --no-machine-check)");
  }
  return out;
}

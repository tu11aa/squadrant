// What the CLI, the MCP tools and the tab read and do, under one set of rights.
import { createFaults, evidenceFor, faultFor, listRange, patrolStatus, type ListQuery, type PatrolStatus, type Reader, type RunResult, type SeenFault } from "@squadrant/patrol";
import { FAULT_AREAS, isFaultArea, loadConfig, patrolEveryMinutes, patrolOn, reportFault, stateRoot, type Fault, type PlannerActor, type SquadrantConfig } from "@squadrant/shared";
import { realSwitch, setPatrolEvery, switchPatrol, type SwitchDeps } from "./patrol-switch.js";

export interface PatrolDeps {
  stateRoot: string;
  now(): number;
  config(): SquadrantConfig;
  /** Gives whether it was saved. */
  report(r: Parameters<typeof reportFault>[0]): boolean;
  /** Look now, at everything. */
  run(): Promise<RunResult>;
  switch: SwitchDeps;
}

export const realPatrol = (run: PatrolDeps["run"]): PatrolDeps => ({
  stateRoot: stateRoot(), now: () => Date.now(), config: () => loadConfig(), report: (r) => reportFault(r), run, switch: realSwitch,
});

export interface Who {
  by: PlannerActor;
  /** The session's own project: never one it was given by name, as it decides what an agent may read. */
  project?: string;
  /** The project a report is about, when it is another. */
  about?: string;
}
const reader = (w: Who): Reader => ({ agent: w.by.role !== "operator", ...(w.project ? { project: w.project } : {}) });

/** What a run did, for an agent without the project and the card. */
const didFor = (did: string[], w: Who) => (reader(w).agent ? did.map((x) => x.replace(/^repaired .*/s, "repaired a card").replace(/^told the captain of .*/s, "told a captain")) : did);

export function patrolState(d: PatrolDeps, w: Who): PatrolStatus {
  const config = d.config();
  const s = patrolStatus({ stateRoot: d.stateRoot, on: patrolOn(config), everyMinutes: patrolEveryMinutes(config), faults: createFaults(d.stateRoot).all() });
  return s.lastRun ? { ...s, lastRun: { ...s.lastRun, did: didFor(s.lastRun.did, w) } } : s;
}

/** Newest first. Searched after it is cut down to what the reader may see. */
export function patrolList(q: ListQuery, w: Who, d: PatrolDeps): Fault[] {
  return listRange(createFaults(d.stateRoot).all().map((f) => faultFor(f, reader(w))), q, d.now());
}

export function patrolShow(id: string, w: Who, d: PatrolDeps): SeenFault {
  const faults = createFaults(d.stateRoot);
  const f = faults.get(id);
  if (!f) throw new Error(`no fault '${id}'`);
  return evidenceFor(f, faults.evidence(id), reader(w));
}

export type PatrolAction =
  | { type: "report"; what: string; area?: string }
  | { type: "run" }
  | { type: "ignore"; fault: string; why: string }
  | { type: "on" }
  | { type: "off"; confirm?: boolean }
  | { type: "set"; every: number };

export interface PatrolReply { ok: boolean; message: string; open?: string[] }

const IGNORES = new Set(["operator", "commander", "captain"]);

export async function patrolAct(a: PatrolAction, w: Who, d: PatrolDeps): Promise<PatrolReply> {
  const off = !patrolOn(d.config());
  switch (a.type) {
    case "report": {
      if (typeof a.what !== "string" || !a.what.trim()) throw new Error("say what happened");
      const area = a.area ?? "commands";
      if (!isFaultArea(area)) throw new Error(`no area '${area}'. One of: ${FAULT_AREAS.join(", ")}`);
      if (off) return { ok: false, message: "Patrol is off, so nothing is collected. The operator can switch it on: squadrant patrol on." };
      const saved = d.report({ area, what: a.what.trim(), ...(w.about ?? w.project ? { project: w.about ?? w.project } : {}), first: true, said: true });
      if (!saved) return { ok: false, message: "It was not saved: Patrol's inbox is full or cannot be written. Look at 'squadrant patrol status', then tell it again." };
      return { ok: true, message: "Told. Patrol takes it up within a minute: squadrant patrol list." };
    }
    case "run": {
      if (off) return { ok: false, message: "Patrol is off. Switch it on first: squadrant patrol on." };
      const r = await d.run();
      if (r.joined) return { ok: true, message: "A run is out already; its result shows when it ends." };
      return { ok: true, message: `Looked: ${r.found} found${r.did.length ? `, ${didFor(r.did, w).join(", ")}` : ""}.` };
    }
    case "ignore": {
      // A captain without a task is one too.
      if (!IGNORES.has(w.by.role)) throw new Error("only the commander, a captain or the operator ignores a fault");
      createFaults(d.stateRoot).ignore(a.fault, a.why ?? "", w.by.role, d.now());
      return { ok: true, message: `${a.fault} is ignored. It comes back when it gets worse.` };
    }
    case "on": return switchPatrol(true, { by: w.by }, d.switch);
    case "off": return switchPatrol(false, { by: w.by, ...(a.confirm ? { confirm: true } : {}) }, d.switch);
    case "set": return { ok: true, ...setPatrolEvery(a.every, w.by, d.switch) };
    default: throw new Error(`unknown action '${String((a as { type?: unknown }).type)}': report, run, ignore, on, off or set`);
  }
}

// ── as text ──────────────────────────────────────────────────────────────────

const two = (n: number) => String(n).padStart(2, "0");
export const when = (ms: number): string => { const d = new Date(ms); return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const STATE = { seen: "seen", fault: "a fault", look: "worth a look", repaired: "repaired by script", ignored: "ignored" } as const;

export function statusLines(s: PatrolStatus): string {
  const broken = s.areas.filter((a) => a.open).map((a) => `${a.area} ${a.open}`);
  return [
    `Patrol is ${s.on ? "on" : "off"}. ${s.offline ? "No network: hanging work is looked for when it is back." : `Hanging work is looked for every ${s.everyMinutes} min.`}`,
    s.lastRun ? `Last run ${when(s.lastRun.at)}, ${s.lastRun.ms} ms${s.lastRun.did.length ? `: ${s.lastRun.did.join(", ")}` : ""}.` : "No run yet.",
    `${s.open} open fault${s.open === 1 ? "" : "s"}, ${s.seen} seen${s.look ? `, ${s.look} worth a look` : ""}.${broken.length ? ` By module: ${broken.join(", ")}.` : ""}`,
  ].join("\n");
}

export const faultLine = (f: Fault): string =>
  `${f.id}  ${f.area.padEnd(14)} ${STATE[f.state].padEnd(18)} ${String(f.count).padStart(3)}×  ${when(f.lastAt)}  ${f.title.split("\n")[0].slice(0, 100)}`;

export function faultText({ fault: f, evidence, withheld }: SeenFault): string {
  return [
    faultLine(f),
    `Kind: ${f.kind}${f.place ? `, in ${f.place}` : ""}. First ${when(f.firstAt)}.${f.task ? ` Card ${f.task}.` : ""}`,
    ...(f.ignored ? [`Ignored by ${f.ignored.by}: ${f.ignored.why}`] : []),
    ...(f.history.length ? ["", "History:", ...f.history.map((h) => `  ${when(h.at)} ${h.text}`)] : []),
    ...(evidence.length ? ["", "Evidence, newest first:", ...evidence.flatMap((e) => [
      `  ${when(e.at)}${e.version ? ` v${e.version}` : ""} ${e.what}`, ...(e.error?.stack?.split("\n").slice(0, 6).map((l) => `    ${l.trim()}`) ?? []), ...(e.lines?.map((l) => `    | ${l}`) ?? []),
    ])] : []),
    ...(withheld ? ["", "Evidence of other projects is not shown to an agent."] : []),
  ].join("\n");
}

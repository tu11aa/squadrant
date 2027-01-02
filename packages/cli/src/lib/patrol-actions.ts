// What the CLI, the MCP tools and the tab read and do, under one set of rights.
import { createFaults, createHeals, evidenceFor, faultFor, listRange, patrolStatus, readHealState, withHeal, type HealedFault, type ListQuery, type Stand, type PatrolStatus, type Reader, type RunResult, type SeenFault, updateSays, type UpdateView } from "@squadrant/patrol";
import { squadrantdCall } from "../commands/crew-control.js";
import { FAULT_AREAS, isFaultArea, loadConfig, patrolAutoFix, patrolEveryMinutes, patrolHealers, patrolHealsPerDay, patrolOn, patrolUpdates, reportFault, stateRoot, type PlannerActor, type SquadrantConfig } from "@squadrant/shared";
import { goBack, updateOf } from "./daemon-job.js";
import { operators, realSwitch, setPatrol, switchPatrol, type PatrolSet, type SwitchDeps } from "./patrol-switch.js";

export interface PatrolDeps {
  stateRoot: string;
  now(): number;
  config(): SquadrantConfig;
  /** Gives whether it was saved. */
  report(r: Parameters<typeof reportFault>[0]): boolean;
  /** Look now, at everything. */
  run(): Promise<RunResult>;
  switch: SwitchDeps;
  /** The build this Mac runs, with the setting "update by itself" as it is. */
  update(on: boolean): UpdateView | undefined;
  /** Put the build before back; `confirm`: also when that interrupts something. */
  back(confirm: boolean): Promise<PatrolReply>;
  /** Ask the daemon: it alone keeps the healings. */
  call(msg: { kind: string } & Record<string, unknown>): Promise<unknown>;
}

export const realPatrol = (run: PatrolDeps["run"]): PatrolDeps => ({
  stateRoot: stateRoot(), now: () => Date.now(), config: () => loadConfig(), report: (r) => reportFault(r), run, switch: realSwitch, update: updateOf, back: goBack, call: (msg) => squadrantdCall(msg, { timeoutMs: 90_000 }),
});

export interface Who {
  by: PlannerActor;
  /** The session's own project: never one it was given by name, as it decides what an agent may read. */
  project?: string;
  /** The project a report is about, when it is another. */
  about?: string;
}
const reader = (w: Who): Reader => ({ agent: w.by.role !== "operator", ...(w.project ? { project: w.project } : {}), ...(w.by.task ? { task: w.by.task } : {}) });
/** Every fault with its healing. */
function all(d: PatrolDeps): HealedFault[] {
  const heals = new Map(createHeals(d.stateRoot).all().map((h) => [h.fault, h]));
  return createFaults(d.stateRoot).all().map((f) => withHeal(f, heals.get(f.id)));
}

/** What a run did, for an agent without the project and the card. */
const didFor = (did: string[], w: Who) => (reader(w).agent ? did.map((x) => x.replace(/^repaired .*/s, "repaired a card").replace(/^told the captain of .*/s, "told a captain")) : did);

export function patrolState(d: PatrolDeps, w: Who): PatrolStatus {
  const config = d.config();
  const healing = readHealState(d.stateRoot);
  const updates = patrolUpdates(config), seen = d.update(updates);
  // Captains and crews are of any project: an agent reads only which build runs, and how it stands.
  const update = seen && reader(w).agent ? { ...seen, captains: [], ...(seen.waits ? { waits: { ...seen.waits, why: "the daemon cannot be restarted now" } } : {}) } : seen;
  const s = patrolStatus({ stateRoot: d.stateRoot, on: patrolOn(config), everyMinutes: patrolEveryMinutes(config), faults: all(d), limits: { healers: patrolHealers(config), perDay: patrolHealsPerDay(config), autoFix: patrolAutoFix(config) }, ...(healing ? { healing } : {}), ...(update ? { update, updates } : {}) });
  return s.lastRun ? { ...s, lastRun: { ...s.lastRun, did: didFor(s.lastRun.did, w) } } : s;
}

/** Newest first. Searched after it is cut down to what the reader may see. */
export function patrolList(q: ListQuery, w: Who, d: PatrolDeps): HealedFault[] {
  return listRange(all(d).map((f) => faultFor(f, reader(w))), q, d.now());
}

export function patrolShow(id: string, w: Who, d: PatrolDeps): SeenFault {
  const faults = createFaults(d.stateRoot);
  const f = faults.get(id);
  if (!f) throw new Error(`no fault '${id}'`);
  return evidenceFor(withHeal(f, createHeals(d.stateRoot).get(id)), faults.evidence(id), reader(w));
}

export type PatrolAction =
  | { type: "report"; what: string; area?: string }
  | { type: "run" }
  | { type: "ignore"; fault: string; why: string }
  | { type: "on" }
  | { type: "off"; confirm?: boolean }
  | ({ type: "set" } & PatrolSet)
  | { type: "back"; confirm?: boolean }
  | { type: "heal"; fault: string }
  | { type: "same"; fault: string; as: string }
  /** The healer's own: what the cause is, and a word to the commander. */
  | { type: "cause"; fault: string; is: string; title: string; text: string; commit?: string }
  | { type: "tell-commander"; text: string };

export interface PatrolReply { ok: boolean; message: string; open?: string[] }

const need = (w: Who): string => { if (!w.project) throw new Error("run it inside the project of your card"); return w.project; };
const IGNORES = new Set(["operator", "commander", "captain"]);

export async function patrolAct(a: PatrolAction, w: Who, d: PatrolDeps): Promise<PatrolReply> {
  const off = !patrolOn(d.config());
  const asked = async (msg: { kind: string } & Record<string, unknown>): Promise<PatrolReply> => ({ ok: true, message: ((await d.call({ ...msg, by: w.by })) as { message: string }).message });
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
    case "set": {
      const { type: _t, ...what } = a;
      return { ok: true, ...setPatrol(what, w.by, d.switch) };
    }
    case "back": operators(w.by); return d.back(a.confirm === true);
    // The daemon says who may: it knows which session holds which card.
    case "heal": return asked({ kind: "patrol-heal", fault: a.fault });
    case "same": return asked({ kind: "patrol-same", project: need(w), fault: a.fault, as: a.as });
    case "cause": return asked({ kind: "patrol-cause", project: need(w), fault: a.fault, is: a.is, title: a.title, text: a.text, ...(a.commit ? { commit: a.commit } : {}) });
    case "tell-commander": return asked({ kind: "patrol-tell", project: need(w), text: a.text });
    default: throw new Error(`unknown action '${String((a as { type?: unknown }).type)}': report, run, ignore, heal, same, cause, tell-commander, on, off, set or back`);
  }
}

// ── as text ──────────────────────────────────────────────────────────────────

const two = (n: number) => String(n).padStart(2, "0");
export const when = (ms: number): string => { const d = new Date(ms); return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const STATE: Record<Stand, string> = {
  seen: "seen", fault: "a fault", look: "worth a look", repaired: "repaired by script", ignored: "ignored",
  fixing: "being fixed", waits: "waits for you", merged: "fix merged", healed: "healed", "no-fault": "no fault", elsewhere: "solved elsewhere", left: "left as it is",
};

export function statusLines(s: PatrolStatus, now = Date.now()): string {
  const mac = s.update && updateSays(s.update, now);
  const broken = s.areas.filter((a) => a.open).map((a) => `${a.area} ${a.open}`);
  return [
    `Patrol is ${s.on ? "on" : "off"}. ${s.offline ? "No network: hanging work is looked for when it is back." : `Hanging work is looked for every ${s.everyMinutes} min.`}`,
    s.lastRun ? `Last run ${when(s.lastRun.at)}, ${s.lastRun.ms} ms${s.lastRun.did.length ? `: ${s.lastRun.did.join(", ")}` : ""}.` : "No run yet.",
    `${s.open} open fault${s.open === 1 ? "" : "s"}, ${s.seen} seen${s.look ? `, ${s.look} worth a look` : ""}.${broken.length ? ` By module: ${broken.join(", ")}.` : ""}`,
    ...(s.waits || s.fixing || s.healing || s.limits.autoFix === false ? [`${s.fixing} being fixed, ${s.waits} waiting for the operator. ${s.healing?.today ?? 0} of ${s.limits.perDay} healers started today, at most ${s.limits.healers} at work.${s.limits.autoFix === false ? " Auto fix is off." : ""}${s.healing?.why && s.limits.autoFix !== false ? ` No new one now: ${s.healing.why}.` : ""}`] : []),
    ...(mac ? [`${mac.runs} ${mac.more}${s.update!.before ? ` Back to ${mac.back}: squadrant patrol back.` : ""}${s.update!.is === "stopped" && s.update!.version.includes("-dev.g") ? " To go on: squadrant patrol set updates on." : ""}`] : []),
  ].join("\n");
}

export const faultLine = (f: HealedFault): string =>
  `${f.id}  ${f.area.padEnd(14)} ${STATE[f.stand].padEnd(18)} ${String(f.count).padStart(3)}×  ${when(f.lastAt)}  ${f.title.split("\n")[0].slice(0, 100)}`;

const healLines = (h: NonNullable<HealedFault["heal"]>): string[] => [
  ...(h.waits ? [`Waits for the operator: ${h.waits.text}`] : []),
  ...(h.cause ? [`Cause (${h.cause.is}): ${h.cause.title}`] : []),
  ...(h.task || h.ticket || h.merged?.pr ? [[h.task && `Healer's card ${h.task} of ${h.project}, attempt ${h.attempts}`, h.ticket && `ticket ${h.ticket.url}`, h.merged && `merged ${h.merged.pr ?? h.merged.sha?.slice(0, 8)}`].filter(Boolean).join(", ")] : []),
  ...(h.end ? [`Ended: ${h.end.text}`] : []),
];

export function faultText({ fault: f, evidence, withheld }: SeenFault): string {
  return [
    faultLine(f),
    `Kind: ${f.kind}${f.place ? `, in ${f.place}` : ""}. First ${when(f.firstAt)}.${f.task ? ` Card ${f.task}.` : ""}`,
    ...(f.heal ? healLines(f.heal) : []),
    ...(f.ignored ? [`Ignored by ${f.ignored.by}: ${f.ignored.why}`] : []),
    ...(f.history.length || f.heal?.history.length ? ["", "History:", ...[...f.history, ...(f.heal?.history ?? [])].sort((a, b) => a.at - b.at).map((h) => `  ${when(h.at)} ${h.text}`)] : []),
    ...(evidence.length ? ["", "Evidence, newest first:", ...evidence.flatMap((e) => [
      `  ${when(e.at)}${e.version ? ` v${e.version}` : ""} ${e.what}`, ...(e.error?.stack?.split("\n").slice(0, 6).map((l) => `    ${l.trim()}`) ?? []), ...(e.lines?.map((l) => `    | ${l}`) ?? []),
    ])] : []),
    ...(withheld ? ["", "Evidence of other projects is not shown to an agent."] : []),
  ].join("\n");
}

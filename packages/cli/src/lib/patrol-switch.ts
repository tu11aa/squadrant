// Patrol's switch and its limits: the operator's, or the commander's with the operator's words. It works with the
// daemon down. Used by the CLI, the MCP tool and the tab.
import { createPlannerStore, syncPatrolJob } from "@squadrant/core";
import { changeUpdateState, forgetRun, readUpdateState } from "@squadrant/patrol";
import { reportFault, HEALERS_MAX, HEALS_PER_DAY_MAX, loadConfig, patrolOn, plannerRoot, saveConfig, stateRoot, type PlannerActor, type SquadrantConfig } from "@squadrant/shared";
import { plannerDo } from "./planner-client.js";
import { reportPart } from "./cli-failure.js";

export interface SwitchDeps {
  config(): SquadrantConfig;
  save(c: SquadrantConfig): void;
  /** The projects on Automatic. */
  automatic(): string[];
  toManual(project: string, by: PlannerActor): Promise<void>;
  /** Install or remove Patrol's launchd job. */
  sync(): void;
  /** Drop what the last run remembered: the time off is not looked at. */
  forget(): void;
  /** After a take back: updates may go on. */
  goOn(): void;
}

export function operators(by: PlannerActor): void {
  if (by.role === "operator" || (by.role === "commander" && by.word)) return;
  throw new Error("Patrol's switch and limits are the operator's: the operator does it, or the commander with their words");
}

export async function switchPatrol(on: boolean, o: { by: PlannerActor; confirm?: boolean }, d: SwitchDeps = realSwitch): Promise<{ ok: boolean; message: string; open?: string[] }> {
  operators(o.by);
  if (!on) {
    const autos = d.automatic();
    if (autos.length && !o.confirm) {
      return { ok: false, open: autos, message: `Automatic needs Patrol on, and ${autos.join(", ")} ${autos.length === 1 ? "is" : "are"} on Automatic. Switching off puts ${autos.length === 1 ? "it" : "them"} on Manual; confirm to do that.` };
    }
    for (const p of autos) await d.toManual(p, o.by);
  }
  const c = structuredClone(d.config());
  if (on) delete c.defaults.patrol; else c.defaults.patrol = "off";
  // On while it is on already must not lose what waits in the inbox.
  if (patrolOn(d.config()) !== on) d.forget();
  d.save(c);
  d.sync();
  return { ok: true, message: on ? "Patrol is on." : "Patrol is off: nothing is collected, repaired or healed." };
}

export type PatrolSetting = "every" | "healers" | "perDay";
const SETTINGS: Record<PatrolSetting, { key: "patrolEveryMinutes" | "patrolHealers" | "patrolHealsPerDay"; min: number; max: number; what: string; says(n: number): string }> = {
  every: { key: "patrolEveryMinutes", min: 5, max: 240, what: "the minutes between two looks", says: (n) => `Patrol looks for hanging work every ${n} minutes.` },
  healers: { key: "patrolHealers", min: 1, max: HEALERS_MAX, what: "the healers at work at once", says: (n) => `At most ${n} healer${n === 1 ? "" : "s"} at work at once.` },
  perDay: { key: "patrolHealsPerDay", min: 0, max: HEALS_PER_DAY_MAX, what: "the healers started on one day", says: (n) => (n ? `At most ${n} new healer${n === 1 ? "" : "s"} a day.` : "No healer is started any more. Faults are still collected.") },
};

export type PatrolSet = Partial<Record<PatrolSetting, number>> & { updates?: boolean; autoFix?: boolean };

export function setPatrol({ updates, autoFix, ...to }: PatrolSet, by: PlannerActor, d: Pick<SwitchDeps, "config" | "save" | "goOn"> = realSwitch): { message: string } {
  operators(by);
  const all = Object.entries(to) as [PatrolSetting, number][];
  if (!all.length && updates === undefined && autoFix === undefined) throw new Error("say what to set: every (minutes), healers, perDay, autoFix or updates");
  if (updates !== undefined && typeof updates !== "boolean") throw new Error("updates is true or false");
  if (autoFix !== undefined && typeof autoFix !== "boolean") throw new Error("autoFix is true or false");
  const c = structuredClone(d.config());
  for (const [name, n] of all) {
    const s = SETTINGS[name];
    if (!s) throw new Error(`no setting '${name}': every (minutes), healers, perDay, autoFix or updates`);
    if (!Number.isInteger(n) || n < s.min || n > s.max) throw new Error(`${s.what} must be a whole number from ${s.min} to ${s.max}`);
    c.defaults[s.key] = n;
  }
  if (updates) delete c.defaults.patrolUpdates; else if (updates === false) c.defaults.patrolUpdates = "off";
  if (autoFix) delete c.defaults.patrolAutoFix; else if (autoFix === false) c.defaults.patrolAutoFix = "off";
  d.save(c);
  if (updates) d.goOn();
  const says = updates === undefined ? [] : [updates ? "A develop build updates itself to the newest develop." : "Nothing is installed by itself any more. By hand: squadrant update --develop."];
  const fix = autoFix === undefined ? [] : [autoFix ? "Auto fix is on, within the limits as they were." : "Auto fix is off. No new healer starts; healers at work finish. The limits are kept."];
  return { message: [...all.map(([name, n]) => SETTINGS[name].says(n)), ...fix, ...says].join(" ") };
}

export const realSwitch: SwitchDeps = {
  config: () => loadConfig(),
  save: (c) => saveConfig(c),
  automatic() {
    const store = createPlannerStore({ stateRoot: stateRoot(), docsRoot: plannerRoot() });
    return Object.entries(loadConfig().projects).filter(([name, p]) => p.commander && store.meta(name).mode?.is === "automatic").map(([name]) => name);
  },
  // With the daemon down it puts them on Manual itself when it is back: it finds Patrol off.
  toManual: async (project, by) => { await plannerDo(project, { type: "mode.set", mode: "manual" }, by).catch((error) => reportPart("planner", "a project was not put on Manual with Patrol off", error, { first: true, project })); },
  sync: () => syncPatrolJob(),
  forget: () => forgetRun(stateRoot()),
  goOn: () => { if (readUpdateState(stateRoot()).stopped) changeUpdateState(stateRoot(), (s) => { delete s.stopped; }, "Updates go on, with the next merge."); },
};

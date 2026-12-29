// Patrol's switch and its limits: the operator's, or the commander's with the operator's words. It works with the
// daemon down. Used by the CLI, the MCP tool and the tab.
import { createPlannerStore, syncPatrolJob } from "@squadrant/core";
import { forgetRun } from "@squadrant/patrol";
import { reportFault, loadConfig, patrolOn, plannerRoot, saveConfig, stateRoot, type PlannerActor, type SquadrantConfig } from "@squadrant/shared";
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
}

function operators(by: PlannerActor): void {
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
  return { ok: true, message: on ? "Patrol is on." : "Patrol is off: nothing is collected or repaired." };
}

export function setPatrolEvery(minutes: number, by: PlannerActor, d: Pick<SwitchDeps, "config" | "save"> = realSwitch): { message: string } {
  operators(by);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) throw new Error("the minutes between two looks must be a whole number from 5 to 240");
  const c = structuredClone(d.config());
  c.defaults.patrolEveryMinutes = minutes;
  d.save(c);
  return { message: `Patrol looks for hanging work every ${minutes} minutes.` };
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
};

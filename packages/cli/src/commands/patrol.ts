// `squadrant patrol`: the faults of squadrant itself and Patrol's switch.
import chalk from "chalk";
import { Command } from "commander";
import { readFileSync } from "node:fs";
import { plannerActor, plannerProject } from "../lib/planner-client.js";
import { faultLine, faultText, patrolAct, patrolList, patrolShow, patrolState, realPatrol, statusLines, type PatrolAction, type Who } from "../lib/patrol-actions.js";
import type { PatrolSetting } from "../lib/patrol-switch.js";
import { patrolRunNow } from "../lib/patrol-host.js";
import { mcpRole } from "../lib/captain-mcp-tools.js";
import type { PlannerActor } from "@squadrant/shared";

type Opts = { json?: boolean; project?: string; yes?: boolean; area?: string; from?: string; to?: string; search?: string; state?: string };

const deps = () => realPatrol(patrolRunNow);
/** A captain is known to the planner only by its task; here one without a task is a captain too, as for the MCP tools. */
export function patrolActor(env: NodeJS.ProcessEnv = process.env): PlannerActor {
  const by = plannerActor("cli", undefined, env);
  return by.role === "session" && ["captain", "open-captain"].includes(mcpRole(env)) ? { ...by, role: "captain" } : by;
}
function who(o: Opts): Who {
  let project: string | undefined;
  try { project = plannerProject(); } catch { /* harmless: not in a project, which is fine */ }
  return { by: patrolActor(), ...(project ? { project } : {}), ...(o.project ? { about: o.project } : {}) };
}
const print = (o: Opts, data: unknown, text: string) => console.log(o.json ? JSON.stringify(data, null, 2) : text);
async function act(a: PatrolAction, o: Opts): Promise<void> {
  const r = await patrolAct(a, who(o), deps());
  print(o, r, r.ok ? `${chalk.green("✔")} ${r.message}` : `${chalk.yellow("!")} ${r.message}${r.open ? " (--yes)" : ""}`);
  if (!r.ok) process.exitCode = 1;
}
const PROJECT = ["--project <name>", "the project it is about (default: the session's own)"] as const;
const JSON_OPT = ["--json", "as data"] as const;

export const patrolCommand = new Command("patrol").description("Patrol: every fault of squadrant in one list, and the daemon kept running");

patrolCommand.command("on").description("Switch Patrol on (operator)").option(...JSON_OPT).action((o: Opts) => act({ type: "on" }, o));
patrolCommand.command("off").description("Switch Patrol off (operator)").option("--yes", "also when a project on Automatic goes to Manual for it").option(...JSON_OPT)
  .action((o: Opts) => act({ type: "off", ...(o.yes ? { confirm: true } : {}) }, o));
patrolCommand.command("set <what> <value>").description("Change a limit (operator): every <minutes> between two looks for hanging work, healers <n> at work at once, per-day <n> healers started a day, auto-fix on|off: may new healers start, updates on|off: a develop build installs the newest develop by itself").option(...JSON_OPT)
  .action((what: string, value: string, o: Opts) => {
    if (what === "updates") {
      if (value !== "on" && value !== "off") throw new Error("updates is on or off");
      return act({ type: "set", updates: value === "on" }, o);
    }
    if (what === "auto-fix") {
      if (value !== "on" && value !== "off") throw new Error("auto-fix is on or off");
      return act({ type: "set", autoFix: value === "on" }, o);
    }
    const name = ({ every: "every", healers: "healers", "per-day": "perDay" } as Record<string, PatrolSetting>)[what];
    if (!name) throw new Error("the settings are 'every <minutes>', 'healers <n>', 'per-day <n>', 'auto-fix on|off' and 'updates on|off'");
    return act({ type: "set", [name]: Number(value) }, o);
  });
patrolCommand.command("back").description("Put the build back that ran before the last update of a develop build, and stop updating (operator)").option("--yes", "also when the restart of the daemon interrupts something").option(...JSON_OPT)
  .action((o: Opts) => act({ type: "back", ...(o.yes ? { confirm: true } : {}) }, o));
patrolCommand.command("status").description("The switch, the last run and the modules with open faults").option(...JSON_OPT).action((o: Opts) => {
  const s = patrolState(deps(), who(o));
  print(o, s, statusLines(s));
});
patrolCommand.command("list").description("Open faults, and the closed ones of a range of days (today; 30 days at most)")
  .option("--from <day>", "YYYY-MM-DD").option("--to <day>", "YYYY-MM-DD").option("--search <text>", "all days, newest 50").option("--state <state>", "open, closed, seen, fault, fixing, waits, merged, healed, look, repaired, ignored, no-fault, elsewhere or left")
  .option(...JSON_OPT)
  .action((o: Opts) => {
    const list = patrolList({ ...(o.from ? { from: o.from } : {}), ...(o.to ? { to: o.to } : {}), ...(o.search ? { search: o.search } : {}), ...(o.state ? { state: o.state as never } : {}) }, who(o), deps());
    print(o, list, list.length ? list.map(faultLine).join("\n") : "No fault to show.");
  });
patrolCommand.command("show <fault>").description("One fault with its evidence").option(...JSON_OPT).action((id: string, o: Opts) => {
  const s = patrolShow(id, who(o), deps());
  print(o, s, faultText(s));
});
patrolCommand.command("report <what>").description("Tell of a fault in squadrant itself").option("--area <module>", "which module (default: commands)").option(...PROJECT).option(...JSON_OPT)
  .action((what: string, o: Opts) => act({ type: "report", what, ...(o.area ? { area: o.area } : {}) }, o));
patrolCommand.command("run").description("Look at everything now, hanging work included").option(...JSON_OPT).action((o: Opts) => act({ type: "run" }, o));
patrolCommand.command("ignore <fault> <why>").description("Ignore a fault; it comes back when it gets worse (commander, captains, operator)").option(...JSON_OPT)
  .action((fault: string, why: string, o: Opts) => act({ type: "ignore", fault, why }, o));
patrolCommand.command("heal <fault>").description("Give this fault the next healer, within the limits of a day (commander, captains, operator)").option(...JSON_OPT)
  .action((fault: string, o: Opts) => act({ type: "heal", fault }, o));
patrolCommand.command("same <fault> <ticket-or-card>").description("Join a fault to the ticket (#12 or its address) or the card about the same problem (its healer, commander, captains, operator)").option(...JSON_OPT)
  .action((fault: string, as: string, o: Opts) => act({ type: "same", fault, as }, o));
patrolCommand.command("cause <fault>").description("The healer of a fault reports its cause. Title and text go to a public ticket")
  .requiredOption("--is <kind>", "found, not-found, not-ours, no-fault or fixed-already").requiredOption("--title <line>", "the cause in one line").requiredOption("--file <path>", "the text: what happens, how to reproduce it, the cause with file and line")
  .option("--commit <sha>", "fixed-already: the commit that fixed it").option(...JSON_OPT)
  .action((fault: string, o: Opts & { is: string; title: string; file: string; commit?: string }) => act({ type: "cause", fault, is: o.is, title: o.title, text: readFileSync(o.file, "utf-8"), ...(o.commit ? { commit: o.commit } : {}) }, o));
patrolCommand.command("tell-commander <text>").description("A healer tells the commander what needs its attention now").option(...JSON_OPT)
  .action((text: string, o: Opts) => act({ type: "tell-commander", text }, o));

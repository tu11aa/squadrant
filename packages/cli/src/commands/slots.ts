// slots.ts — `squadrant slots`: what holds a test slot, what waits, and the settings (defaults.heavy).
import { Command } from "commander";
import chalk from "chalk";
import { changeHeavy, heavyDuration, heavySettings, loadConfig, readHeavySlots, saveConfig, DEFAULT_CONFIG_PATH, type HeavyEntry, type HeavySettings } from "@squadrant/shared";

export function slotsText(s: HeavySettings, now = readHeavySlots(s), at = Date.now()): string {
  const line = (label: string, e: HeavyEntry, word: string) =>
    `  ${label.padEnd(8)} ${[e.project ?? "no project", e.session].filter(Boolean).join(" · ")}  ${chalk.dim(`${e.command}  ${word} ${heavyDuration(at - e.since)}`)}`;
  const levels = (["high", "low"] as const).flatMap((l) => Object.keys(s.priority).filter((p) => s.priority[p] === l).sort().map((p) => `${p} ${l}`));
  return [
    s.mode === "off" ? chalk.yellow("Test slots are off: heavy commands start at once.") : chalk.bold(`${now.running.length} of ${s.slots} test slots in use, ${now.waiting.length} waiting`),
    ...now.running.map((e) => line("running", e, "for")),
    ...now.waiting.map((e, i) => line(`next ${i + 1}`, e, "waits")),
    chalk.dim(`Priority: ${levels.length ? `${levels.join(", ")}, all others normal` : "all projects equal"}. Workers per vitest: ${s.workers}.`),
  ].join("\n");
}

/** `flooros=high` → { flooros: "high" } */
export function parsePriority(pairs: string[]): Record<string, string> {
  return Object.fromEntries(pairs.map((p) => {
    const m = /^(.+)=([^=]+)$/.exec(p);
    if (!m) throw new Error(`write a priority as <project>=<high|normal|low>, not "${p}"`);
    return [m[1], m[2].toLowerCase()];
  }));
}

export interface SlotsSetOptions { mode?: string; slots?: string; workers?: string; priority?: string[] }

export function runSlotsSet(o: SlotsSetOptions, configPath = DEFAULT_CONFIG_PATH): HeavySettings {
  const change = {
    ...(o.mode !== undefined ? { mode: o.mode } : {}),
    ...(o.slots !== undefined ? { slots: Number(o.slots) } : {}),
    ...(o.workers !== undefined ? { workers: Number(o.workers) } : {}),
    ...(o.priority ? { priority: parsePriority(o.priority) } : {}),
  };
  if (!Object.keys(change).length) throw new Error("nothing to set: give --mode, --slots, --workers or --priority");
  const config = loadConfig(configPath);
  const settings = changeHeavy(config, change);
  saveConfig(config, configPath);
  return settings;
}

export function slotsCommand(): Command {
  const slots = new Command("slots")
    .description("Test slots: heavy commands (tests, builds) of all sessions wait for one of a few slots. Shows what runs and waits")
    .option("--json", "the same as JSON")
    .action((o: { json?: boolean }) => {
      const settings = heavySettings(loadConfig());
      console.log(o.json ? JSON.stringify({ settings, ...readHeavySlots(settings) }, null, 2) : slotsText(settings));
    });
  slots
    .command("set")
    .description("Change the settings for this machine; commands that wait already follow them")
    .option("--mode <on|off>", "off: heavy commands start at once")
    .option("--slots <n>", "heavy commands at once (default 2)")
    .option("--workers <n>", "workers of a vitest that is called directly (default 4)")
    .option("--priority <project=level...>", "high, normal or low, for example: flooros=high career-stack=low")
    .action((o: SlotsSetOptions) => {
      try {
        console.log(slotsText(runSlotsSet(o)));
      } catch (e) {
        console.error(chalk.red((e as Error).message));
        process.exitCode = 1;
      }
    });
  return slots;
}

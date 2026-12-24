import { loadConfig, getDefaultConfig, slotRole, type SlotRole, type SquadrantConfig } from "@squadrant/shared";

let lastGood: SquadrantConfig | undefined;
let lastReported: string | undefined;

/**
 * For the daemon's boot and ticks, which must keep running on a broken config: the last config this process
 * loaded, else the defaults. Read-only by contract — never save what this returns.
 */
export function loadConfigOrLastGood(configPath?: string): SquadrantConfig {
  try {
    lastGood = loadConfig(configPath);
    lastReported = undefined;
    return lastGood;
  } catch (e) {
    const message = (e as Error).message;
    if (message !== lastReported) process.stderr.write(`[squadrantd] ${message} Running on the last good config.\n`);
    lastReported = message;
    return lastGood ?? getDefaultConfig();
  }
}

/** What the session in a project's slot is called in a text for people. */
export const slotRoleOf = (project: string): SlotRole => slotRole(loadConfigOrLastGood().projects?.[project]);

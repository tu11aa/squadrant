// A crew once wrote its hooks into <project>/.claude/settings.local.json also in the main checkout (`--shared`),
// and they stayed there: every Claude session in that checkout starts a process for each of them.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { removeHookHandlers, crewHookEvent } from "@squadrant/agents";
import { reportDamaged, reportFault, writeFileAtomicSync, TERMINAL_STATES, type TaskRecord } from "@squadrant/shared";

const real = (p: string) => { try { return realpathSync(p); } catch { /* harmless: a folder that is gone is compared as written */ return p; } };

/**
 * Takes the crew hooks out of each project's main checkout; everything else in the file stays. A checkout where a
 * `--shared` crew is open and a file that cannot be read are left alone.
 */
export function removeCrewHookLeftovers(o: {
  projects: Record<string, { path: string }>;
  tasks: readonly Pick<TaskRecord, "state" | "cwd">[];
  log: (line: string) => void;
}): void {
  const open = new Set(o.tasks.filter((t) => t.cwd && !TERMINAL_STATES.has(t.state)).map((t) => real(t.cwd!)));
  for (const [project, { path }] of Object.entries(o.projects)) {
    if (open.has(real(path))) continue;
    const file = join(path, ".claude", "settings.local.json");
    let settings: { hooks?: Record<string, unknown> };
    try {
      settings = JSON.parse(readFileSync(file, "utf-8")) as typeof settings;
    } catch (error) {
      reportDamaged("hooks", file, error, { project });
      continue;
    }
    if (!settings?.hooks || typeof settings.hooks !== "object") continue;
    const removed = removeHookHandlers(settings.hooks, (command) => crewHookEvent(command) !== undefined);
    if (!removed) continue;
    if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
    try {
      writeFileAtomicSync(file, JSON.stringify(settings, null, 2) + "\n");
      o.log(`removed ${removed} leftover crew hook(s) from ${file}`);
    } catch (error) {
      reportFault({ area: "hooks", what: "leftover crew hooks could not be removed from a main checkout", error, project });
    }
  }
}

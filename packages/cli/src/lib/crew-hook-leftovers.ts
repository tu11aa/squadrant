// A crew once wrote its hooks into <project>/.claude/settings.local.json also in the main checkout (`--shared`),
// and they stayed there: every Claude session in that checkout starts a process for each of them.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { removeHookHandlers, crewHookEvent } from "@squadrant/agents";
import { loadConfigOrLastGood } from "@squadrant/core";
import { isolatedConfigDir, reportDamaged, reportFault, writeFileAtomicSync, type TaskRecord } from "@squadrant/shared";

const real = (p: string) => { try { return realpathSync(p); } catch { /* harmless: a folder that is gone is compared as written */ return p; } };

/**
 * Takes the crew hooks out of each project's main checkout; everything else in the file stays. Left alone: a file
 * that cannot be read, and a checkout for which the daemon still holds a record of a claude crew that was not
 * cancelled. A finished `--shared` crew may still have its session open, and `crew send` continues it without
 * writing its hooks again.
 */
export function removeCrewHookLeftovers(o: {
  projects: Record<string, { path: string }>;
  tasks: readonly Pick<TaskRecord, "state" | "cwd" | "provider">[];
  log: (line: string) => void;
}): void {
  const used = new Set(o.tasks.filter((t) => t.cwd && t.provider === "claude" && t.state !== "cancelled").map((t) => real(t.cwd!)));
  for (const [project, { path }] of Object.entries(o.projects)) {
    if (used.has(real(path))) continue;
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

/** The daemon's start. An isolated config may name the operator's own checkouts, which a dev daemon does not touch. */
export function removeCrewHookLeftoversAtStart(tasks: () => readonly Pick<TaskRecord, "state" | "cwd" | "provider">[], log: (line: string) => void): void {
  if (isolatedConfigDir()) return;
  try { removeCrewHookLeftovers({ projects: loadConfigOrLastGood().projects, tasks: tasks(), log }); }
  catch (error) { reportFault({ area: "hooks", what: "leftover crew hooks were not looked for", error }); }
}

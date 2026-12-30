import { Command } from "commander";
import chalk from "chalk";
import { loadConfig, cachedMinSafeWarning, workspaceTitle } from "@squadrant/shared";
import { installedVersion } from "./update.js";
import { queryHealth, SOCK } from "../lib/query-health.js";
import { sendRequest } from "@squadrant/core";
import type { SessionActivity, RestartState } from "@squadrant/core";
import { ageText, printServiceHealth, type ComponentHealth } from "@squadrant/patrol";

/** A tracked session as the daemon's `activity` reply carries it (crew names resolved daemon-side). */
export type ActivityRow = SessionActivity & { label: string; restart?: RestartState };

/** Daemon `activity` reply, or null when the daemon is unreachable (never kickstarts it). */
export async function queryActivity(): Promise<ActivityRow[] | null> {
  try {
    const reply = await sendRequest(SOCK, { kind: "activity" });
    return Array.isArray(reply) ? (reply as ActivityRow[]) : [];
  } catch { /* harmless: null says that the daemon is not reached, and that is shown */ return null; }
}

function colorActivity(a: SessionActivity["activity"]): string {
  switch (a) {
    case "busy": return chalk.cyan(a);
    case "idle": return chalk.green(a);
    case "waiting": return chalk.yellow(a);
    case "gone": return chalk.red(a);
    case "ended": return chalk.magenta(a);
    default: return chalk.dim(a); // starting | unknown
  }
}

/** The slot by who sits there, a crew by name, a session that holds a task by its tab. */
const sessionCell = (r: ActivityRow): string => (r.role === "captain" || r.role === "task" ? r.label : r.role === "crew" ? `crew:${r.label}` : r.role);

/**
 * Pure. One line per tracked session: its activity and WHO said so (session-file / hook / pid-floor /
 * restored), so a stale or fallback reading is visible rather than passed off as ground truth.
 */
export function activityRow(r: ActivityRow, now: number, paint: (activity: ActivityRow["activity"]) => string = (a) => a): string {
  const act = paint(r.activity) + " ".repeat(Math.max(0, 8 - r.activity.length));
  const extra = [
    // #1179: a captain restart in progress, or one that failed (delivery stays held until it is re-run).
    r.restart ? (r.restart.phase === "failed" ? `restart-failed: ${r.restart.error ?? "unknown"}` : `restarting (${r.restart.mode}, ${r.restart.phase})`) : "",
    r.waitingFor ? `waiting for ${r.waitingFor}` : "",
    r.backgroundWork ? "background work" : "",
    r.lastError ? `last error: ${r.lastError}` : "",
  ].filter(Boolean).join(" · ");
  return `  ${r.project.padEnd(18)} ${sessionCell(r).padEnd(22)} ${act} ${`(${r.source})`.padEnd(14)} ${r.at > 0 ? ageText(r.at, now) : "—"}${extra ? `  ${extra}` : ""}`;
}

export function printActivity(rows: ActivityRow[] | null, now: number = Date.now()): void {
  console.log(chalk.bold("Session activity\n"));
  if (rows === null) { console.log(chalk.dim("  daemon unreachable — activity unknown\n")); return; }
  if (rows.length === 0) { console.log(chalk.dim("  no tracked sessions yet\n")); return; }
  console.log(chalk.dim(`  ${"PROJECT".padEnd(18)} ${"SESSION".padEnd(22)} ${"ACTIVITY".padEnd(8)} ${"SOURCE".padEnd(14)} AGE`));
  for (const r of [...rows].sort((a, b) => a.project.localeCompare(b.project) || a.role.localeCompare(b.role))) {
    console.log(activityRow(r, now, colorActivity));
  }
  console.log("");
}

/**
 * Pure. Render the captain liveness indicator from the daemon's registry-derived
 * state (#538) — never from status.md, which nothing writes to.
 * `undefined` means the daemon returned no entry for this project (never
 * registered / not yet probed); together with "unknown" it renders "?" rather
 * than the offline glyph, since asserting offline on missing data is a false
 * negative (#538's core ask).
 * "stopped" (deliberate, clean shutdown) gets its own magenta glyph, distinct
 * from "gone" (crashed / dark past the gone window — a genuine fault) — see
 * liveness.ts's #324 comment ("clean close — magenta, not a fault"). Collapsing
 * both into the same dim ○ left the operator unable to tell "I stopped this"
 * from "this died on me" (#549).
 */
export function captainIndicator(state: ComponentHealth["state"] | undefined): string {
  if (state === "alive" || state === "stale") return chalk.green("●");
  if (state === "stopped") return chalk.magenta("⏻");
  if (state === undefined || state === "unknown") return chalk.dim("?");
  return chalk.dim("○");
}

/**
 * Pure. Render one project's status row — captain liveness only. Task/crew
 * counts used to come from status.md, but nothing writes that file (the
 * write-status.sh it depended on doesn't exist) — rather than render stale
 * or fabricated numbers, this command doesn't claim to have them (#630).
 */
export function formatProjectRow(
  name: string,
  captainName: string,
  captainState: ComponentHealth["state"] | undefined,
): string {
  const sessionIndicator = captainIndicator(captainState);
  const captainDisplay = `${captainName.padEnd(11)} ${sessionIndicator}`;
  return `  ${name.padEnd(18)} ${captainDisplay}`;
}

/** One status row per registered project, from the daemon's health reply (`null` = daemon unreachable). */
export function projectStatusRows(config: ReturnType<typeof loadConfig>, health: ComponentHealth[] | null): string[] {
  const captainStateByProject = new Map<string, ComponentHealth["state"]>();
  for (const c of health ?? []) {
    if (c.kind === "captain") captainStateByProject.set(c.project, c.state);
  }
  return Object.entries(config.projects).map(([name, project]) => formatProjectRow(name, workspaceTitle(name, project), captainStateByProject.get(name)));
}

export const statusCommand = new Command("status")
  .description("Show captain liveness for all projects (task/crew counts have no data source — #630)")
  .option("--detailed", "also show live per-component service health from the daemon (#77)")
  .action(async (opts: { detailed?: boolean }) => {
    const config = loadConfig();
    const projects = Object.entries(config.projects);

    if (projects.length === 0) {
      console.log(chalk.yellow("\nNo projects registered. Use: squadrant projects add <name> <path>\n"));
      return;
    }

    // Ground-truth captain liveness comes from the daemon's LivenessRegistry
    // (#538) — status.md's `captain_session` frontmatter is written by nothing
    // and was always stale/absent, producing false "offline" reads for captains
    // that were demonstrably alive. `null` means the daemon is unreachable —
    // liveness is genuinely unknown, not offline (#538's core ask).
    const health = await queryHealth();

    // #1150: below the release's minSafe floor (cached; no network).
    try {
      const w = cachedMinSafeWarning({ config, currentVersion: installedVersion() });
      if (w) console.log(chalk.yellow(`\n${w}`));
    } catch { /* harmless: only a hint about another version */ }

    console.log(chalk.bold("\nProject Status\n"));
    console.log(chalk.dim(`  ${"PROJECT".padEnd(18)} WORKSPACE`));
    console.log(chalk.dim("  " + "─".repeat(35)));

    for (const row of projectStatusRows(config, health)) console.log(row);

    console.log(chalk.dim("\n  Task/crew counts: no data source yet — see squadrant/squadrant#630\n"));

    // #1178: native activity (the agent's own report) per session, with its source.
    printActivity(await queryActivity());

    // #77: --detailed adds the live service-health view (relay/captain/crew/
    // command per-component last-seen + state) queried from the daemon.
    if (opts.detailed) {
      printServiceHealth(health);
    }
  });

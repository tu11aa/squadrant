// The test slots in a Claude session: puts the shims first on PATH for the commands the session runs.
import fs from "node:fs";
import path from "node:path";
import { resolveCurrentProject } from "@squadrant/core";
import { heavySettings, loadConfig, shimsDir, type SquadrantConfig } from "@squadrant/shared";

const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

/** The project and the name of a session of squadrant; undefined for every other session. */
export function slotSession(env: NodeJS.ProcessEnv, config: () => SquadrantConfig, cwd = process.cwd()): { project: string | null; session: string } | undefined {
  if (env.SQUADRANT_CREW_TASK_ID) {
    const project = env.SQUADRANT_CREW_PROJECT ?? null;
    // A crew's worktree is named after the project and the crew.
    const folder = path.basename(cwd), prefix = `${project}-`;
    return { project, session: folder.startsWith(prefix) ? `crew ${folder.slice(prefix.length)}` : "crew" };
  }
  if (env.SQUADRANT_SIDE_PROJECT) {
    return { project: env.SQUADRANT_SIDE_PROJECT, session: env.SQUADRANT_PLANNER_TASK ? `${env.SQUADRANT_PLANNER_ROLE ?? "captain"} ${env.SQUADRANT_PLANNER_TASK}` : `side session ${env.SQUADRANT_SIDE_NAME ?? ""}`.trim() };
  }
  if (env.SQUADRANT_THREAD_PROJECT) return { project: env.SQUADRANT_THREAD_PROJECT, session: "thread" };
  if (env.SQUADRANT_ROLE) return { project: resolveCurrentProject(config()), session: env.SQUADRANT_ROLE };
  return undefined;
}

/**
 * Claude runs the file at CLAUDE_ENV_FILE before each shell command, and empties it when a session is resumed, so this
 * is written at every session start. A PATH in the launch line would not do: the person's .zshrc puts its own in front.
 */
export function putShimsOnPath(env: NodeJS.ProcessEnv, config = loadConfig, dir = shimsDir()): boolean {
  const file = env.CLAUDE_ENV_FILE;
  if (!file) return false;
  let read: SquadrantConfig | undefined;
  const settings = () => (read ??= config());
  const who = slotSession(env, settings);
  if (!who || heavySettings(settings()).mode === "off" || !fs.existsSync(path.join(dir, "_shim"))) return false;
  const line = `export PATH=${quote(dir)}:"$PATH" SQUADRANT_SLOT_PROJECT=${quote(who.project ?? "")} SQUADRANT_SLOT_SESSION=${quote(who.session)}\n`;
  // After a compact the line is still there.
  if (fs.existsSync(file) && fs.readFileSync(file, "utf-8").includes(line)) return false;
  fs.appendFileSync(file, line);
  return true;
}

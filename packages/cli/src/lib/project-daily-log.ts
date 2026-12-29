// project-daily-log.ts — a daily log is a document of kind log, in the folder kinds.yaml gives that kind (#1268, #1338).
// Older places are still read: artifacts/daily-logs/<date>.md (#983) and the spoke's daily-logs/.
import path from "node:path";
import { reportFault, readDailyLog, workspacePath, type DailyLog, type SquadrantConfig } from "@squadrant/shared";
import { folderOf, loadKinds } from "@squadrant/workspace-catalog";
import { createObsidianDriver, WorkspaceRegistry } from "@squadrant/workspaces";

/** A kinds.yaml with a mistake in it must not stop a standup. */
function logFolder(): string {
  try {
    return folderOf(loadKinds(undefined, { create: false }), "log");
  } catch (error) {
    reportFault({ area: "documents", what: "the kinds of documents cannot be read", error, first: true, once: "kinds.yaml" });
    return "logs";
  }
}

export async function readProjectDailyLog(project: string, config: SquadrantConfig, dateStr: string): Promise<DailyLog | null> {
  const artifacts = createObsidianDriver({ root: path.join(workspacePath(project), "artifacts") });
  const logs = logFolder();
  return await readDailyLog(artifacts, dateStr, `${logs}/daily-log-${dateStr}.md`)
    ?? await readDailyLog(artifacts, dateStr, `${logs}/${dateStr}.md`)
    ?? await readDailyLog(artifacts, dateStr)
    ?? readDailyLog(new WorkspaceRegistry({ obsidian: createObsidianDriver }).forProject(project, config), dateStr);
}

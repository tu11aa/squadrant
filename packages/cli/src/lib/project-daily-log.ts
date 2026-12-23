// project-daily-log.ts — a daily log is a document of kind log: workspace/<p>/artifacts/logs/daily-log-<date>.md (#1268).
// Older places are still read: artifacts/daily-logs/<date>.md (#983) and the spoke's daily-logs/.
import path from "node:path";
import { readDailyLog, workspacePath, type DailyLog, type SquadrantConfig } from "@squadrant/shared";
import { createObsidianDriver, WorkspaceRegistry } from "@squadrant/workspaces";

export async function readProjectDailyLog(project: string, config: SquadrantConfig, dateStr: string): Promise<DailyLog | null> {
  const artifacts = createObsidianDriver({ root: path.join(workspacePath(project), "artifacts") });
  return await readDailyLog(artifacts, dateStr, `logs/daily-log-${dateStr}.md`)
    ?? await readDailyLog(artifacts, dateStr, `logs/${dateStr}.md`)
    ?? await readDailyLog(artifacts, dateStr)
    ?? readDailyLog(new WorkspaceRegistry({ obsidian: createObsidianDriver }).forProject(project, config), dateStr);
}

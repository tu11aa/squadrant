// #1327: the look for what exists before a card is made. It runs in the caller's process: a slow GitHub never holds the daemon.
import { execFile } from "node:child_process";
import { loadConfig } from "@squadrant/shared";
import { findText, type FoundIssue } from "@squadrant/core";
import { plannerBoard } from "./planner-client.js";

/** Every open issue of the repository in `cwd` and the newest closed ones; a text when gh cannot say. */
async function issuesOf(cwd: string): Promise<FoundIssue[] | string> {
  const list = (state: "open" | "closed", limit: number) => new Promise<FoundIssue[]>((resolve, reject) => {
    execFile("gh", ["issue", "list", "--state", state, "--limit", String(limit), "--json", "number,title,body,url"], { cwd, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { reject(new Error((err as NodeJS.ErrnoException).code === "ENOENT" ? "gh is not installed" : err.killed ? "GitHub did not answer in time" : stderr.trim().split("\n")[0] || "gh failed")); return; }
      resolve((JSON.parse(stdout) as Omit<FoundIssue, "state">[]).map((i) => ({ ...i, state })));
    });
  });
  try { return (await Promise.all([list("open", 1000), list("closed", 100)])).flat(); } catch (e) { return (e as Error).message; }
}

export async function plannerFind(project: string, query: string, d = { board: plannerBoard, issues: issuesOf }): Promise<string> {
  const path = loadConfig().projects[project]?.path;
  const [b, issues] = await Promise.all([d.board([project]), path ? d.issues(path) : "the project has no folder"]);
  return findText(query, b.tasks, issues);
}

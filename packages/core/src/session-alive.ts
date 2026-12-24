// #1306: a session counts as open only if its agent runs. A tab title outlives the agent: after Ctrl+C the tab
// stays with a bare shell. Shared by the side session, task captain and crew resume.
import fs from "node:fs";
import path from "node:path";
import { stateRoot, type PaneRef, type RuntimeDriver } from "@squadrant/shared";

export interface ReopenDeps {
  runtime: Pick<RuntimeDriver, "closePane" | "paneProgram">;
  /** Does an agent process run this conversation right now, in any tab? */
  agentRuns?(sessionId: string): boolean;
}

/**
 * Before a recorded conversation is opened again: throws unless nothing runs it, and closes the dead tab it left.
 * Never a second copy of a live conversation, and never a tab in which something runs.
 */
export async function clearForReopen(deps: ReopenDeps, o: { what: string; sessionId?: string; tab?: PaneRef }): Promise<void> {
  if (o.sessionId && deps.agentRuns?.(o.sessionId)) throw new Error(`${o.what} is already open: its agent is running.`);
  if (!o.tab) return;
  const program = await deps.runtime.paneProgram?.(o.tab);
  if (program === undefined) throw new Error(`${o.what} has a tab and squadrant cannot tell what runs in it. If its agent has ended, close that tab, then resume.`);
  if (program !== null) throw new Error(`${o.what} is already open: its tab runs '${program}', so the tab is left alone. If that is not its agent, close that tab, then resume.`);
  await deps.runtime.closePane(o.tab);
}

/**
 * #1311: one resume of a conversation at a time, across processes. Until claude is up its new tab holds only a
 * shell, which the next resume would close as a dead one. Returns the release.
 */
export function claimResume(sessionId: string, what: string): () => void {
  const file = path.join(stateRoot(), "resuming", sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, String(process.pid), { flag: "wx" });
  } catch {
    let held = true;
    // The claim of a process that died is stale.
    try { process.kill(Number(fs.readFileSync(file, "utf-8")), 0); } catch (e) { held = (e as NodeJS.ErrnoException).code === "EPERM"; }
    if (held) throw new Error(`${what} is being resumed right now; wait for it.`);
    fs.writeFileSync(file, String(process.pid));
  }
  return () => fs.rmSync(file, { force: true });
}

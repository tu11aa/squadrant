// #1306: a session counts as open only if its agent runs. A tab title outlives the agent: after Ctrl+C the tab
// stays with a bare shell. Shared by the side session, task captain and crew resume.
import type { PaneRef, RuntimeDriver } from "@squadrant/shared";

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

// #1196: the daemon RPC handlers for threads that run as an agent inside the captain's session.
import { closePaneThread, openPaneThread, parkPaneThread, type OpenPaneOutcome, type PaneThreadDeps } from "./pane-threads.js";
import type { PluginRoute } from "./types.js";
import type { SaveDecisionDocument, ThreadRecord } from "../threads.js";

export interface PluginThreadDeps {
  route: PluginRoute;
  stateRoot: string;
  maxThreads(): number;
  workspaceDir(project: string): string;
  saveDecisionDocument?: SaveDecisionDocument;
  now(): Date;
  log(line: string): void;
}

export interface PluginThread {
  open(input: { project: string; topic: string; crews: string[]; captainSessionId: string | null }): Promise<OpenPaneOutcome>;
  park(project: string, id: string, decision: string): ReturnType<typeof parkPaneThread>;
  close(project: string, id: string): Promise<ThreadRecord>;
  /** Offer thread.park to the captain module; it answers with the agent's decision through the event path. */
  parkRequest(project: string, id: string): Promise<{ picked: boolean; why?: string }>;
}

/** The shape check the daemon RPC applies to a string field before acting; throws a message the CLI shows. */
export function parseThreadRef(msg: Record<string, unknown>, field: string): string {
  const v = msg[field];
  if (typeof v !== "string" || !v) throw new Error(`${String(msg.kind)}: ${field} must be a non-empty string`);
  return v;
}

/** Binds the pane-thread logic to the daemon; the log lines are the operator's trail. */
export function createPluginThread(deps: PluginThreadDeps): PluginThread {
  const paneDeps = (project: string): PaneThreadDeps => ({
    route: deps.route, stateRoot: deps.stateRoot, workspaceDir: deps.workspaceDir(project), saveDecisionDocument: deps.saveDecisionDocument, now: deps.now, log: deps.log,
  });
  return {
    async open(input) {
      const out = await openPaneThread(input, { route: deps.route, stateRoot: deps.stateRoot, maxThreads: deps.maxThreads(), now: deps.now, log: deps.log });
      if (out.opened === true) deps.log(`plugin-control: thread ${out.thread.id} opened`);
      return out;
    },
    async park(project, id, decision) {
      const out = await parkPaneThread(project, id, decision, paneDeps(project));
      deps.log(out.parked ? `plugin-control: thread ${id} parked` : `plugin-control: thread ${id} park refused (${out.reason})`);
      return out;
    },
    async close(project, id) {
      const rec = await closePaneThread(project, id, paneDeps(project));
      deps.log(`plugin-control: thread ${id} closed`);
      return rec;
    },
    async parkRequest(project, id) {
      const offer = await deps.route.offer({ role: "captain", project }, { verb: "thread.park", args: { threadId: id } });
      if (!offer.picked) {
        deps.log(`plugin-control: thread ${id} park refused (${offer.why})`);
        return { picked: false, why: offer.why };
      }
      // The decision arrives later as a thread.park event; a failed result is only logged.
      void offer.result.then((r) => { if (r.status !== "done") deps.log(`plugin-control: thread ${id} park refused (${r.reason ?? r.status})`); }, () => { /* harmless: the module is gone, and its thread with it */ });
      return { picked: true };
    },
  };
}

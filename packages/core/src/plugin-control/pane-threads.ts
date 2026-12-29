// #1196: daemon side of a thread that runs as an agent inside the captain's own session. The module
// (plugin/hooks) spawns the agent and stops it on park or close (thread.close); this file owns the record, the one
// decision message and the forged-event checks. Tab threads stay in threads.ts, whose parkThread/closeThread are reused here.
import type { RuntimeDriver } from "@squadrant/shared";
import { appendCaptainMessage } from "../mailbox.js";
import {
  assertThreadCap, buildThreadPrompt, closeThread, listThreads, parkThread, parseDecisionRecord, readThread, removeThread, threadIdFor, writeThread,
  type SaveDecisionDocument, type ThreadRecord,
} from "../threads.js";
import type { PluginEventReply, PluginOffer, PluginResult, PluginRoute, PluginThreadRef } from "./types.js";

const DEFAULT_RESULT_WAIT_MS = 120_000;

/** placed: false when the module opened the pane undrawn (a narrow terminal); the operator opens it from the band. */
export type OpenPaneOutcome = { opened: true; thread: ThreadRecord; placed?: boolean } | { opened: false; why: string } | { opened: "unknown" };

export interface OpenPaneDeps {
  route: PluginRoute;
  stateRoot: string;
  maxThreads: number;
  now(): Date;
  newId?(): string;
  log(line: string): void;
  resultWaitMs?: number;
}

export interface PaneThreadDeps {
  route: PluginRoute;
  stateRoot: string;
  runtime?: RuntimeDriver;
  workspaceId?: string;
  workspaceDir: string;
  saveDecisionDocument?: SaveDecisionDocument;
  now(): Date;
  log(line: string): void;
}

const isOpenPane = (rec: ThreadRecord | undefined): rec is ThreadRecord => rec?.surface === "pane" && rec.state === "open";
/**
 * The module's park of a placeholder (an open whose outcome was unknown, so no agentId was recorded) is refused with
 * this reason. The module keeps the pane and shows the decision, and the operator parks it with the CLI, which needs
 * no agentId. Exported: the module must not read it as "parked elsewhere".
 */
export const NO_AGENT_RECORDED = "pane thread has no agent recorded";

const locks = new Map<string, Promise<unknown>>();
/** Serialise work per project/thread so a double park delivers once. */
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).then(fn, /* harmless: only waits its turn; whoever asked before got the failure */ fn);
  const tail = run.catch(() => /* harmless: whoever asked for it got the failure */ undefined);
  locks.set(key, tail);
  void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return run;
}

export async function openPaneThread(
  input: { project: string; topic: string; crews: string[]; captainSessionId: string | null },
  deps: OpenPaneDeps,
): Promise<OpenPaneOutcome> {
  // The placeholder (open, pane, no agentId) is written under a per-project lock before the offer: it reserves the id
  // and counts toward the cap, so a concurrent or retried open can neither share the id nor slip past the cap.
  const draft = await withLock(`open:${input.project}`, async () => {
    const all = listThreads(deps.stateRoot, input.project);
    assertThreadCap(all, deps.maxThreads);
    const nowIso = deps.now().toISOString();
    const rec: ThreadRecord = {
      id: threadIdFor(input.topic, all.map((t) => t.id)),
      project: input.project,
      topic: input.topic,
      crews: input.crews,
      state: "open",
      agent: "claude",
      mode: "fork",
      surface: "pane",
      forkedAt: nowIso,
      lastActiveAt: nowIso,
      decisions: [],
    };
    writeThread(deps.stateRoot, rec);
    return rec;
  });
  const id = draft.id;
  const notOpened = (why: string): OpenPaneOutcome => {
    removeThread(deps.stateRoot, input.project, id);
    return { opened: false, why };
  };

  let offer: PluginOffer;
  try {
    offer = await deps.route.offer(
      { role: "captain", project: input.project },
      { verb: "thread.open", args: { threadId: id, topic: input.topic, prompt: buildThreadPrompt(draft, { seeded: false, pane: true }) } },
    );
  } catch (e) {
    removeThread(deps.stateRoot, input.project, id);
    throw e;
  }
  if (!offer.picked) return notOpened(offer.why);

  let late = false;
  const unknown = (why: string): OpenPaneOutcome => {
    deps.log(`thread ${id}: open outcome unknown (${why}); its record stays open as a pane thread with no agent: park or close it with squadrant thread`);
    return { opened: "unknown" };
  };
  // Runs whether or not the caller is still waiting: a late result still settles the placeholder.
  // Only "rejected" (the module started no fork) is a definite not-opened; anything else after pickup may have a fork.
  const settle = async (r: PluginResult): Promise<OpenPaneOutcome> => {
    const agentId = r.detail?.agentId;
    if (r.status === "rejected") {
      if (late) deps.log(`thread ${id}: not opened (${r.reason ?? "rejected"})`);
      return notOpened(r.reason ?? "rejected");
    }
    if (r.status !== "done" || typeof agentId !== "string" || !agentId) return unknown(r.reason ?? `thread.open ${r.status}`);
    return withLock(`${input.project}/${id}`, async (): Promise<OpenPaneOutcome> => {
      const cur = readThread(deps.stateRoot, input.project, id);
      if (!isOpenPane(cur) || cur.agentId !== undefined) {
        // The operator parked or closed the placeholder while the module was opening: end the fork it started.
        deps.log(`thread ${id}: opened after its record was ${cur?.state ?? "removed"}; asking the module to close it`);
        offerClose(input.project, id, deps);
        return { opened: "unknown" };
      }
      const rec: ThreadRecord = {
        ...cur,
        agentId,
        ...(input.captainSessionId ? { captainSessionId: input.captainSessionId } : {}),
        ...(typeof r.detail?.sessionId === "string" ? { sessionId: r.detail.sessionId } : {}),
      };
      writeThread(deps.stateRoot, rec);
      if (late) deps.log(`thread ${id}: opened late, in the captain's pane (after the caller stopped waiting)`);
      const placed = r.detail?.placed;
      return { opened: true, thread: rec, ...(typeof placed === "boolean" ? { placed } : {}) };
    });
  };
  const settled = offer.result.then(settle, (e: unknown) => unknown((e as Error)?.message ?? "plugin error")).catch((e: unknown) => {
    deps.log(`thread ${id}: could not record the module's result (${(e as Error)?.message ?? e})`);
    return { opened: "unknown" } as OpenPaneOutcome;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<OpenPaneOutcome>((resolve) => {
    timer = setTimeout(() => {
      late = true;
      deps.log(`thread ${id}: no result from the module yet — outcome unknown; a late result still settles its record`);
      resolve({ opened: "unknown" });
    }, deps.resultWaitMs ?? DEFAULT_RESULT_WAIT_MS);
  });
  try {
    return await Promise.race([settled, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the module to end the thread's agent. Fire and forget: failures are logged only. */
function offerClose(project: string, id: string, deps: Pick<PaneThreadDeps, "route" | "log">): void {
  void deps.route.offer({ role: "captain", project }, { verb: "thread.close", args: { threadId: id } }).then(
    (o) => {
      if (!o.picked) { deps.log(`thread ${id}: close not sent to the module (${o.why})`); return; }
      void o.result.then((r) => { if (r.status !== "done") deps.log(`thread ${id}: module could not close the agent (${r.reason ?? r.status})`); }, () => { /* harmless: the module is gone, and its agent with it */ });
    },
    (e: unknown) => deps.log(`thread ${id}: close offer failed (${(e as Error).message})`),
  );
}

/** expectAgentId: the module's event path names its agent; re-checked inside the lock. The operator's CLI park has none. */
export function parkPaneThread(project: string, id: string, decisionRaw: string, deps: PaneThreadDeps, expectAgentId?: string): Promise<{ parked: true; seq: number } | { parked: false; reason: string }> {
  return withLock(`${project}/${id}`, async () => {
    try {
      const decision = parseDecisionRecord(decisionRaw, deps.now().toISOString());
      const cur = readThread(deps.stateRoot, project, id);
      if (!isOpenPane(cur)) return { parked: false as const, reason: "not open" };
      if (expectAgentId !== undefined && cur.agentId === undefined) return { parked: false as const, reason: NO_AGENT_RECORDED };
      if (expectAgentId !== undefined && cur.agentId !== expectAgentId) return { parked: false as const, reason: "not an open pane thread of this agent" };
      const { seq } = await parkThread(project, id, decision, deps);
      offerClose(project, id, deps);
      return { parked: true as const, seq };
    } catch (e) {
      return { parked: false as const, reason: (e as Error).message };
    }
  });
}

export function closePaneThread(project: string, id: string, deps: PaneThreadDeps): Promise<ThreadRecord> {
  return withLock(`${project}/${id}`, async () => {
    const rec = await closeThread(project, id, deps);
    if (rec.surface === "pane") offerClose(project, id, deps);
    return rec;
  });
}

/** The pane's agent is gone without a park: record it as parked (no decision) and tell the captain once. */
export function markPaneThreadLost(project: string, id: string, agentId: string, reason: string, deps: PaneThreadDeps): Promise<boolean> {
  return withLock(`${project}/${id}`, async () => {
    const rec = readThread(deps.stateRoot, project, id);
    if (!isOpenPane(rec) || rec.agentId !== agentId) return false;
    const now = deps.now().toISOString();
    rec.state = "parked";
    rec.parkedAt = rec.lastActiveAt = now;
    writeThread(deps.stateRoot, rec);
    await appendCaptainMessage({
      stateRoot: deps.stateRoot,
      project,
      text: `💬 Thread ${id} (${rec.topic}) lost its pane: ${reason}. Resume it with: squadrant thread resume ${project} ${id}`,
      source: "daemon",
      from: `thread:${id}`,
    });
    return true;
  });
}

/** Open pane threads of a project, for the captain module's hello. */
export function openPaneRecords(stateRoot: string, project: string): PluginThreadRef[] {
  return listThreads(stateRoot, project)
    .filter((t) => isOpenPane(t) && typeof t.agentId === "string")
    .map((t) => ({ threadId: t.id, agentId: t.agentId!, topic: t.topic }));
}

type ThreadEvent = {
  kind: "thread.park" | "thread.lost";
  project: string;
  threadId: string;
  agentId: string;
  decision?: string;
  reason?: string;
  isNewest: boolean;
};

/** The registry's threads.onEvent: only the newest captain session may act, and only on its own open pane thread. */
export function threadEventHandler(deps: Omit<PaneThreadDeps, "workspaceDir"> & { workspaceDir(project: string): string }): (ev: ThreadEvent) => Promise<PluginEventReply> {
  return async (ev) => {
    if (!ev.isNewest) return { ok: false, reason: "not the newest captain session" };
    let rec: ThreadRecord | undefined;
    try {
      rec = readThread(deps.stateRoot, ev.project, ev.threadId);
    } catch {
      // harmless: the caller is told that there is no such thread
      return { ok: false, reason: "no such thread" };
    }
    if (isOpenPane(rec) && rec.agentId === undefined) return { ok: false, reason: NO_AGENT_RECORDED };
    if (!isOpenPane(rec) || rec.agentId !== ev.agentId) return { ok: false, reason: "not an open pane thread of this agent" };
    const d: PaneThreadDeps = { ...deps, workspaceDir: deps.workspaceDir(ev.project) };
    if (ev.kind === "thread.park") {
      const r = await parkPaneThread(ev.project, ev.threadId, ev.decision ?? "", d, ev.agentId);
      return r.parked ? { ok: true } : { ok: false, reason: r.reason };
    }
    if (await markPaneThreadLost(ev.project, ev.threadId, ev.agentId, ev.reason ?? "lost", d)) deps.log(`plugin-control: thread ${ev.threadId} lost (${ev.reason ?? "lost"})`);
    return { ok: true };
  };
}

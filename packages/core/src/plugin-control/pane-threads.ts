// #1196: daemon side of a thread that runs as an agent inside the captain's own session. The module
// (plugin/hooks) spawns and ends the agent; this file owns the record, the one decision message and the
// forged-event checks. Tab threads stay in threads.ts, whose parkThread/closeThread are reused here.
import type { RuntimeDriver } from "@squadrant/shared";
import { appendCaptainMessage } from "../mailbox.js";
import {
  assertThreadCap, buildThreadPrompt, closeThread, listThreads, parkThread, parseDecisionRecord, readThread, threadIdFor, writeThread,
  type ThreadRecord,
} from "../threads.js";
import type { PluginEventReply, PluginResult, PluginRoute, PluginThreadRef } from "./types.js";

const DEFAULT_RESULT_WAIT_MS = 120_000;

export type OpenPaneOutcome = { opened: true; thread: ThreadRecord } | { opened: false; why: string } | { opened: "unknown" };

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
  now(): Date;
  log(line: string): void;
}

const isOpenPane = (rec: ThreadRecord | undefined): rec is ThreadRecord => rec?.surface === "pane" && rec.state === "open";

const locks = new Map<string, Promise<unknown>>();
/** Serialise work per project/thread so a double park delivers once. */
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  locks.set(key, tail);
  void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return run;
}

export async function openPaneThread(
  input: { project: string; topic: string; crews: string[]; captainSessionId: string | null },
  deps: OpenPaneDeps,
): Promise<OpenPaneOutcome> {
  const all = listThreads(deps.stateRoot, input.project);
  assertThreadCap(all, deps.maxThreads);
  const nowIso = deps.now().toISOString();
  const draft: ThreadRecord = {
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
  const offer = await deps.route.offer(
    { role: "captain", project: input.project },
    { verb: "thread.open", args: { threadId: draft.id, topic: input.topic, prompt: buildThreadPrompt(draft, { seeded: false, pane: true }) } },
  );
  if (!offer.picked) return { opened: false, why: offer.why };

  // Runs whether or not the caller is still waiting: a late done still records the thread.
  const settled = offer.result.then(
    (r: PluginResult): OpenPaneOutcome => {
      const agentId = r.detail?.agentId;
      if (r.status !== "done" || typeof agentId !== "string") return { opened: false, why: r.reason ?? `thread.open ${r.status}` };
      const rec: ThreadRecord = {
        ...draft,
        agentId,
        captainSessionId: input.captainSessionId ?? undefined,
        ...(typeof r.detail?.sessionId === "string" ? { sessionId: r.detail.sessionId } : {}),
      };
      if (rec.captainSessionId === undefined) delete rec.captainSessionId;
      writeThread(deps.stateRoot, rec);
      return { opened: true, thread: rec };
    },
    (e: unknown): OpenPaneOutcome => ({ opened: false, why: (e as Error)?.message ?? "plugin error" }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<OpenPaneOutcome>((resolve) => {
    timer = setTimeout(() => {
      deps.log(`thread ${draft.id}: no result from the module yet — outcome unknown; a late result still records the thread`);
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
      void o.result.then((r) => { if (r.status !== "done") deps.log(`thread ${id}: module could not close the agent (${r.reason ?? r.status})`); }, () => {});
    },
    (e: unknown) => deps.log(`thread ${id}: close offer failed (${(e as Error).message})`),
  );
}

export function parkPaneThread(project: string, id: string, decisionRaw: string, deps: PaneThreadDeps): Promise<{ parked: true; seq: number } | { parked: false; reason: string }> {
  return withLock(`${project}/${id}`, async () => {
    try {
      const decision = parseDecisionRecord(decisionRaw, deps.now().toISOString());
      if (!isOpenPane(readThread(deps.stateRoot, project, id))) return { parked: false as const, reason: "not open" };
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
      return { ok: false, reason: "no such thread" };
    }
    if (!isOpenPane(rec) || rec.agentId !== ev.agentId) return { ok: false, reason: "not an open pane thread of this agent" };
    const d: PaneThreadDeps = { ...deps, workspaceDir: deps.workspaceDir(ev.project) };
    if (ev.kind === "thread.park") {
      const r = await parkPaneThread(ev.project, ev.threadId, ev.decision ?? "", d);
      return r.parked ? { ok: true } : { ok: false, reason: r.reason };
    }
    await markPaneThreadLost(ev.project, ev.threadId, ev.agentId, ev.reason ?? "lost", d);
    return { ok: true };
  };
}

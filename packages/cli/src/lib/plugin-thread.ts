// #1196: the CLI's calls to the daemon for threads that run as an agent inside the captain's session.
// Same rule as plugin-submit.ts (P3): after the request was sent, a timeout or lost reply means unknown and
// nothing is retried another way; an unreachable daemon or a daemon error (an older daemon's unknown kind
// included) means it did not act, so the caller's existing path runs.
import { isDeliveryUnknownError, PICKUP_MS } from "@squadrant/core";
import type { ThreadRecord } from "@squadrant/core";

type Call = (msg: object, opts: { timeoutMs: number }) => Promise<unknown>;

const REPLY_MARGIN_MS = 10_000;
/** The daemon waits up to 120 s for the module's result (pane-threads.ts) on top of the pickup window. */
const OPEN_TIMEOUT_MS = 120_000 + PICKUP_MS + REPLY_MARGIN_MS;
const SHORT_TIMEOUT_MS = PICKUP_MS + REPLY_MARGIN_MS;

export const THREAD_OPEN_UNCONFIRMED = (project: string) =>
  `Thread open unconfirmed — check 'squadrant thread list ${project}'; nothing was opened as a tab.`;
const unconfirmed = (what: string, project: string) =>
  `Thread ${what} unconfirmed — check 'squadrant thread list ${project}'; the daemon may have acted on it.`;

export type PluginThreadOpen = { kind: "pane"; thread: ThreadRecord } | { kind: "tab" };

/** pane: opened in the captain session. tab: positively not opened, open it as a tab. Unknown throws. */
export async function pluginThreadOpen(
  call: Call,
  input: { project: string; topic: string; crews: string[]; captainSessionId: string },
): Promise<PluginThreadOpen> {
  let r: { opened?: unknown; thread?: ThreadRecord } | undefined;
  try {
    r = (await call({ kind: "plugin-thread-open", ...input }, { timeoutMs: OPEN_TIMEOUT_MS })) as typeof r;
  } catch (e) {
    if (isDeliveryUnknownError(e)) throw new Error(THREAD_OPEN_UNCONFIRMED(input.project));
    return { kind: "tab" };
  }
  if (r?.opened === true && r.thread) return { kind: "pane", thread: r.thread };
  if (r?.opened === "unknown") throw new Error(THREAD_OPEN_UNCONFIRMED(input.project));
  return { kind: "tab" };
}

export type PluginThreadPark = { kind: "parked"; seq: number } | { kind: "refused"; reason: string } | { kind: "local" };

/** local: the daemon did not act, park directly. */
export async function pluginThreadPark(call: Call, project: string, id: string, decision: string): Promise<PluginThreadPark> {
  let r: { parked?: boolean; seq?: number; reason?: string } | undefined;
  try {
    r = (await call({ kind: "plugin-thread-park", project, id, decision }, { timeoutMs: SHORT_TIMEOUT_MS })) as typeof r;
  } catch (e) {
    if (isDeliveryUnknownError(e)) throw new Error(unconfirmed("park", project));
    return { kind: "local" };
  }
  if (r?.parked === true) return { kind: "parked", seq: r.seq ?? 0 };
  return { kind: "refused", reason: r?.reason ?? "refused" };
}

/** local: the daemon did not act, close directly. */
export async function pluginThreadClose(call: Call, project: string, id: string): Promise<"closed" | "local"> {
  try {
    await call({ kind: "plugin-thread-close", project, id }, { timeoutMs: SHORT_TIMEOUT_MS });
    return "closed";
  } catch (e) {
    if (isDeliveryUnknownError(e)) throw new Error(unconfirmed("close", project));
    return "local";
  }
}

/** Offer thread.park to the module. Resolves when it picked it up; throws otherwise. */
export async function pluginThreadParkRequest(call: Call, project: string, id: string): Promise<void> {
  let r: { picked?: boolean } | undefined;
  try {
    r = (await call({ kind: "plugin-thread-park-request", project, id }, { timeoutMs: SHORT_TIMEOUT_MS })) as typeof r;
  } catch (e) {
    if (isDeliveryUnknownError(e)) throw new Error(unconfirmed("park request", project));
  }
  if (r?.picked !== true) throw new Error("Thread park not sent: the module is not answering; park from the pane with /park.");
}

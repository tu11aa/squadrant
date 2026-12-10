// #1196: the CLI's calls to the daemon for threads that run as an agent inside the captain's session.
// Same rule as plugin-submit.ts (P3). The request was positively not acted on only when the socket was unreachable,
// an older daemon does not know the kind, or the daemon says plugin control is off (raised before acting): the
// caller's existing path runs. A pre-action refusal (thread cap, no such thread, wrong state) is shown as it is.
// Anything else (timeout, lost reply, an unrecognised error or reply) is unconfirmed: the daemon may have acted.
import { isSocketUnreachableError, PICKUP_MS } from "@squadrant/core";
import type { ThreadRecord } from "@squadrant/core";

type Call = (msg: object, opts: { timeoutMs: number }) => Promise<unknown>;

const REPLY_MARGIN_MS = 10_000;
/** The daemon waits up to 120 s for the module's result (pane-threads.ts) on top of the pickup window. */
const OPEN_TIMEOUT_MS = 120_000 + PICKUP_MS + REPLY_MARGIN_MS;
const SHORT_TIMEOUT_MS = PICKUP_MS + REPLY_MARGIN_MS;

/** An older daemon's reply to a kind it does not have: reduce.ts's exact text. */
const UNKNOWN_KIND = /^unhandled request kind$/;
const PLUGIN_OFF = /plugin control is not running/;
/** Errors the daemon raises before it acts (threads.ts, thread-rpc.ts): their own message is the answer. */
const PRE_ACTION = /^Thread cap reached|^No thread '|^Thread '[^']*' is \w+; cannot move to|^invalid (project|thread id)|must be a non-empty string$/;

type Outcome = "not-sent" | "pre-action" | "unconfirmed";
function classify(e: unknown): Outcome {
  const m = e instanceof Error ? e.message : "";
  if (isSocketUnreachableError(e) || UNKNOWN_KIND.test(m) || PLUGIN_OFF.test(m)) return "not-sent";
  return PRE_ACTION.test(m) ? "pre-action" : "unconfirmed";
}

export const THREAD_OPEN_UNCONFIRMED = (project: string) =>
  `Thread open unconfirmed — check 'squadrant thread list ${project}'; nothing was opened as a tab. ` +
  `If it lists the thread as [pane, opening] and no pane shows up, end it with 'squadrant thread close ${project} <id>'.`;
const unconfirmed = (what: string, project: string) =>
  `Thread ${what} unconfirmed — check 'squadrant thread list ${project}'; the daemon may have acted on it.`;

export type PluginThreadOpen = { kind: "pane"; thread: ThreadRecord; placed?: boolean } | { kind: "tab" };

/** pane: opened in the captain session. tab: positively not opened (`opened === false`, or not sent), open it as a tab. Anything else throws. */
export async function pluginThreadOpen(
  call: Call,
  input: { project: string; topic: string; crews: string[]; captainSessionId: string },
): Promise<PluginThreadOpen> {
  let r: { opened?: unknown; thread?: ThreadRecord; placed?: unknown } | undefined;
  try {
    r = (await call({ kind: "plugin-thread-open", ...input }, { timeoutMs: OPEN_TIMEOUT_MS })) as typeof r;
  } catch (e) {
    const o = classify(e);
    if (o === "not-sent") return { kind: "tab" };
    if (o === "pre-action") throw e;
    throw new Error(THREAD_OPEN_UNCONFIRMED(input.project));
  }
  if (r?.opened === true && r.thread) return { kind: "pane", thread: r.thread, ...(typeof r.placed === "boolean" ? { placed: r.placed } : {}) };
  if (r?.opened === false) return { kind: "tab" };
  throw new Error(THREAD_OPEN_UNCONFIRMED(input.project));
}

export type PluginThreadPark = { kind: "parked"; seq: number } | { kind: "refused"; reason: string } | { kind: "local" };

/** local: the daemon positively did not act, park directly. */
export async function pluginThreadPark(call: Call, project: string, id: string, decision: string): Promise<PluginThreadPark> {
  let r: { parked?: unknown; seq?: number; reason?: string } | undefined;
  try {
    r = (await call({ kind: "plugin-thread-park", project, id, decision }, { timeoutMs: SHORT_TIMEOUT_MS })) as typeof r;
  } catch (e) {
    const o = classify(e);
    if (o === "not-sent") return { kind: "local" };
    if (o === "pre-action") throw e;
    throw new Error(unconfirmed("park", project));
  }
  if (r?.parked === true) return { kind: "parked", seq: r.seq ?? 0 };
  if (r?.parked === false) return { kind: "refused", reason: r.reason ?? "refused" };
  throw new Error(unconfirmed("park", project));
}

/** local: the daemon positively did not act, close directly. */
export async function pluginThreadClose(call: Call, project: string, id: string): Promise<"closed" | "local"> {
  try {
    await call({ kind: "plugin-thread-close", project, id }, { timeoutMs: SHORT_TIMEOUT_MS });
    return "closed";
  } catch (e) {
    const o = classify(e);
    if (o === "not-sent") return "local";
    if (o === "pre-action") throw e;
    throw new Error(unconfirmed("close", project));
  }
}

const NOT_ANSWERING = "Thread park not sent: the module is not answering; park from the pane with /park.";

/** Offer thread.park to the module. Resolves when it picked it up; throws otherwise. */
export async function pluginThreadParkRequest(call: Call, project: string, id: string): Promise<void> {
  let r: { picked?: unknown } | undefined;
  try {
    r = (await call({ kind: "plugin-thread-park-request", project, id }, { timeoutMs: SHORT_TIMEOUT_MS })) as typeof r;
  } catch (e) {
    const o = classify(e);
    if (o === "not-sent") throw new Error(NOT_ANSWERING);
    if (o === "pre-action") throw e;
    throw new Error(unconfirmed("park request", project));
  }
  if (r?.picked === true) return;
  if (r?.picked === false) throw new Error(NOT_ANSWERING);
  throw new Error(unconfirmed("park request", project));
}

// The module's poll loop and compact handler. Pure: every effect is injected, so vitest drives it.
import type { PluginHello } from "./identity.ts";

export interface PluginResult {
  status: "done" | "rejected" | "failed";
  reason?: string;
  detail?: Record<string, unknown>;
}

/** A pane thread the daemon has open for this captain (hello reply `threads`). Mirrors PluginThreadRef in packages/core/src/plugin-control/types.ts. */
export interface ThreadRef {
  threadId: string;
  agentId: string;
  topic: string;
}

export interface LoopDeps {
  hello: PluginHello;
  request(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json?: any }>;
  handlers: Record<string, (args: any, ctx: { id: string }) => Promise<PluginResult>>;
  /** Called after every successful hello, with the session handle and the reply's open pane threads (captain only). */
  onHello?(session: string, reply: { threads?: ThreadRef[] }): void;
  sleep(ms: number): Promise<void>;
  log(l: string): void;
  /** Something here failed that nobody else tells of. */
  failed?(what: string, error: unknown): void;
  stopped(): boolean;
}

const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

export async function runControlLoop(d: LoopDeps): Promise<void> {
  const inFlight = new Set<Promise<void>>();
  await pollLoop(d, inFlight);
  // Handlers picked before the stop still post their result.
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

async function pollLoop(d: LoopDeps, inFlight: Set<Promise<void>>): Promise<void> {
  let session: string | undefined;
  let backoff = BACKOFF_START_MS;
  const fail = async (why: string) => {
    d.log("plugin-control: " + why);
    await d.sleep(backoff);
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
  };
  while (!d.stopped()) {
    try {
      if (!session) {
        const r = await d.request("POST", "/v1/hello", d.hello);
        if (r.status !== 200 || typeof r.json?.session !== "string") {
          await fail("hello status " + r.status);
          continue;
        }
        session = r.json.session;
        try {
          d.onHello?.(session!, { threads: threadRefs(r.json.threads) });
        } catch (e) {
          d.failed?.("the hello was not taken", e); // a reporter failure must not break polling
        }
      }
      const q = "?session=" + encodeURIComponent(session!);
      const n = await d.request("GET", "/v1/next" + q);
      if (d.stopped()) return;
      if (n.status === 404) {
        session = undefined;
        await fail("unknown session, re-hello");
        continue;
      }
      if (n.status === 204) {
        backoff = BACKOFF_START_MS;
        continue;
      }
      if (n.status !== 200 || !n.json) {
        await fail("next status " + n.status);
        continue;
      }
      backoff = BACKOFF_START_MS;
      const req = n.json as { id: string; verb: string; args: unknown };
      const ack = await d.request("POST", "/v1/ack" + q, { id: req.id });
      if (ack.status === 404) {
        session = undefined;
        await fail("unknown session on ack, re-hello");
        continue;
      }
      if (ack.status >= 500) {
        await fail("ack status " + ack.status);
        continue;
      }
      // Run only on a confirmed pickup: anything else leaves the daemon free to withdraw and type.
      if (ack.status !== 200 || ack.json?.ok !== true) continue;
      // Not awaited: a long handler (a submit waiting for an idle session) must not stop the poll.
      const run = runHandler(d, req, q);
      inFlight.add(run);
      void run.finally(() => inFlight.delete(run));
    } catch (e) {
      await fail("request failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }
}

const isRef = (t: any): t is ThreadRef =>
  typeof t?.threadId === "string" && t.threadId !== "" && typeof t.agentId === "string" && t.agentId !== "" && typeof t.topic === "string";

function threadRefs(v: unknown): ThreadRef[] | undefined {
  return Array.isArray(v) ? v.filter(isRef).map((t) => ({ threadId: t.threadId, agentId: t.agentId, topic: t.topic })) : undefined;
}

async function runHandler(d: LoopDeps, req: { id: string; verb: string; args: unknown }, q: string): Promise<void> {
  const handler = d.handlers[req.verb];
  let result: PluginResult;
  if (!handler) {
    result = { status: "failed", reason: "verb not supported" };
  } else {
    try {
      result = await handler((req.args ?? {}) as any, { id: req.id });
    } catch (e) {
      result = { status: "failed", reason: e instanceof Error ? e.message : String(e) };
    }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const posted = await d.request("POST", "/v1/result" + q, { id: req.id, ...result });
      if (posted.status === 200) break;
    } catch {
      /* harmless: tried once more, then the daemon gives the request up by its own clock */
    }
    if (attempt === 0) await d.sleep(BACKOFF_START_MS);
  }
}

/** A submit not entered within this long is reported done (queued): the CLI must not wait on a long-busy session. */
export const SUBMIT_QUEUED_MS = 30_000;

export interface SubmitDeps {
  submit(a: { text: string }): Promise<{ drop?: string } | unknown>;
  /** A sleep that may carry cancel(): it is cancelled when the submit wins the race. */
  sleep(ms: number): Promise<void> & { cancel?(): void };
  postDropped(id: string, reason: string): void;
  queuedMs?: number;
}

/** Mirrors MAX_SUBMIT_TEXT in packages/core/src/plugin-control/types.ts. */
const MAX_SUBMIT_TEXT = 100_000;

export function makeSubmitHandler(d: SubmitDeps): (args: { text?: unknown }, ctx: { id: string }) => Promise<PluginResult> {
  return async (args, ctx) => {
    const text = args?.text;
    if (typeof text !== "string" || text.length === 0 || text.length > MAX_SUBMIT_TEXT) {
      return { status: "failed", reason: "text must be a non-empty string of at most " + MAX_SUBMIT_TEXT + " characters" };
    }
    type Outcome = PluginResult;
    const run: Promise<Outcome> = Promise.resolve()
      .then(() => d.submit({ text }))
      .then(
        (r): Outcome => {
          const drop = (r as { drop?: unknown } | null)?.drop;
          return drop !== undefined ? { status: "rejected", reason: String(drop) } : { status: "done" };
        },
        (e): Outcome => ({ status: "failed", reason: e instanceof Error ? e.message : String(e) }),
      );
    const QUEUED = Symbol("queued");
    const timer = d.sleep(d.queuedMs ?? SUBMIT_QUEUED_MS);
    const first = await Promise.race([run, timer.then(() => QUEUED)]);
    if (first !== QUEUED) {
      timer.cancel?.();
      return first as Outcome;
    }
    void run.then((o) => {
      if (o.status !== "done") d.postDropped(ctx.id, o.reason ?? "dropped");
    });
    return { status: "done", detail: { queued: true } };
  };
}

export interface CompactDeps {
  compact(args: { instructions?: string }): Promise<{ skip?: string; tokensBefore?: number; tokensAfter?: number }>;
  isBusy(): boolean;
  /** Counts main-conversation turn.complete events. */
  turnsCompleted(): number;
  sleep(ms: number): Promise<void>;
  now(): number;
  deadlineMs?: number;
}

/** How long the module waits for the session to go idle before reporting failure. Must stay below the daemon's compact hold (3 min) and result timeout (10 min), so a picked compact settles while the hold is still active. */
export const COMPACT_WAIT_MS = 2 * 60_000;

export function makeCompactHandler(d: CompactDeps): (args: { instructions?: string }) => Promise<PluginResult> {
  const deadlineMs = d.deadlineMs ?? COMPACT_WAIT_MS;
  return async (args) => {
    const end = d.now() + deadlineMs;
    const neverEnded: PluginResult = { status: "failed", reason: "a turn never ended" };
    const instructions = typeof args?.instructions === "string" && args.instructions ? args.instructions : undefined;
    for (;;) {
      while (d.isBusy()) {
        if (d.now() > end) return neverEnded;
        await d.sleep(250);
      }
      const turns = d.turnsCompleted();
      try {
        const r = await d.compact(instructions ? { instructions } : {});
        if (r.skip !== undefined) return { status: "rejected", reason: String(r.skip) };
        return { status: "done", detail: { tokensBefore: r.tokensBefore, tokensAfter: r.tokensAfter } };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes("Not enough messages")) return { status: "rejected", reason: msg };
        if (!msg.includes("a turn is running")) return { status: "failed", reason: msg };
        while (d.turnsCompleted() === turns) {
          if (d.now() > end) return neverEnded;
          await d.sleep(250);
        }
      }
    }
  };
}

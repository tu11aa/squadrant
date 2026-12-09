// The module's poll loop and compact handler. Pure: every effect is injected, so vitest drives it.
import type { PluginHello } from "./identity.ts";

export interface PluginResult {
  status: "done" | "rejected" | "failed";
  reason?: string;
  detail?: Record<string, unknown>;
}

export interface LoopDeps {
  hello: PluginHello;
  request(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json?: any }>;
  handlers: Record<string, (args: any) => Promise<PluginResult>>;
  sleep(ms: number): Promise<void>;
  log(l: string): void;
  stopped(): boolean;
}

const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

export async function runControlLoop(d: LoopDeps): Promise<void> {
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
      const handler = d.handlers[req.verb];
      let result: PluginResult;
      if (!handler) {
        result = { status: "failed", reason: "verb not supported" };
      } else {
        try {
          result = await handler(req.args ?? {});
        } catch (e) {
          result = { status: "failed", reason: e instanceof Error ? e.message : String(e) };
        }
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const posted = await d.request("POST", "/v1/result" + q, { id: req.id, ...result });
          if (posted.status === 200) break;
        } catch {
          /* retry once */
        }
        if (attempt === 0) await d.sleep(BACKOFF_START_MS);
      }
    } catch (e) {
      await fail("request failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }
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

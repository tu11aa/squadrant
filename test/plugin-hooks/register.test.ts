import { describe, expect, it } from "vitest";
import { register } from "../../plugin/hooks/register.ts";

/** A fake Claude Code host: enough of `$` for session.start to say hello and start the reporter. */
function host(eventStatus: () => number) {
  const handlers: Record<string, (...a: any[]) => Promise<unknown>> = {};
  const ticks: Array<() => Promise<void>> = [];
  const fetches: Array<{ path: string; body: any }> = [];
  const env: Record<string, string> = { SQUADRANT_CREW_TASK_ID: "t1", SQUADRANT_CREW_PROJECT: "p", HOME: "/h" };
  const $ = {
    env: { get: async (k: string) => env[k] ?? null },
    session: { id: async () => "sess-1", version: async () => ({ version: "2.1" }), compact: async () => ({}) },
    http: {
      fetch: async (url: string, init: { body?: string }) => {
        const path = url.replace("http://squadrant", "");
        fetches.push({ path, body: init.body ? JSON.parse(init.body) : undefined });
        if (path === "/v1/hello") return { status: 200, text: JSON.stringify({ session: "S" }) };
        if (path.startsWith("/v1/next")) return new Promise(() => {}); // the long poll never answers here
        if (path.startsWith("/v1/event")) return { status: eventStatus(), text: "" };
        return { status: 200, text: "{}" };
      },
    },
    clock: {
      every: (_ms: number, fn: () => Promise<void>) => (ticks.push(fn), { cancel() {} }),
      after: () => ({ cancel() {} }),
    },
    prompt: { read: async () => ({ text: "" }), submit: async () => ({}) },
  };
  register(((name: string, fn: any) => void (handlers[name] = fn)) as any);
  const fire = (name: string, e: object) => handlers[name]($, e, async (x: unknown) => x);
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  const events = () => fetches.filter((f) => f.path.startsWith("/v1/event")).map((f) => f.body);
  return { fire, ticks, settle, events };
}

describe("register: state reporter wiring (I2)", () => {
  it("a 200 event counts as posted; the tick does not re-post it", async () => {
    const h = host(() => 200);
    await h.fire("session.start", {});
    await h.settle();
    await h.ticks[0](); await h.settle();
    expect(h.events()).toEqual([{ kind: "input", state: "empty" }]);
  });
  it("a 404 event is not counted: the next tick posts it again", async () => {
    let n = 0;
    const h = host(() => (n++ === 0 ? 404 : 200));
    await h.fire("session.start", {});
    await h.settle();
    await h.ticks[0](); await h.settle();
    await h.ticks[0](); await h.settle();
    expect(h.events()).toEqual([{ kind: "input", state: "empty" }, { kind: "input", state: "empty" }]);
  });
  it("after session.end the reporter is retired: session.state posts nothing", async () => {
    const h = host(() => 200);
    await h.fire("session.start", {});
    await h.settle();
    await h.fire("session.end", { reason: "exit" });
    await h.fire("session.state", { status: "idle" });
    await h.ticks[0](); await h.settle();
    expect(h.events()).toEqual([{ kind: "input", state: "empty" }]);
  });
});

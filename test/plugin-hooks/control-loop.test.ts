import { describe, expect, it } from "vitest";
import { COMPACT_WAIT_MS, SUBMIT_QUEUED_MS, makeCompactHandler, makeSubmitHandler, runControlLoop, type LoopDeps } from "../../plugin/hooks/control-loop.ts";

const hello = { protocol: 1, role: "crew" as const, verbs: ["compact"] };

function harness(script: Array<(m: string, p: string, b?: any) => any>, handlers: LoopDeps["handlers"] = {}) {
  const calls: Array<[string, string, any]> = [];
  const sleeps: number[] = [];
  let stop = false;
  let i = 0;
  const d: LoopDeps = {
    hello,
    handlers,
    log: () => {},
    sleep: async (ms) => void sleeps.push(ms),
    stopped: () => stop,
    request: async (m, p, b) => {
      calls.push([m, p, b]);
      const step = script[i++];
      if (!step) {
        stop = true;
        return { status: 204 };
      }
      return step(m, p, b);
    },
  };
  return { d, calls, sleeps };
}
/** Answers by path, so concurrent result posts do not shift a call-order script. */
function pathHarness(nexts: Array<() => any>, handlers: LoopDeps["handlers"], resultStatus: () => number = () => 200) {
  const calls: Array<[string, string, any]> = [];
  const sleeps: number[] = [];
  let stop = false;
  let n = 0;
  const d: LoopDeps = {
    hello,
    handlers,
    log: () => {},
    sleep: async (ms) => void sleeps.push(ms),
    stopped: () => stop,
    request: async (m, p, b) => {
      calls.push([m, p, b]);
      if (p === "/v1/hello") return { status: 200, json: { session: "S" } };
      if (p.startsWith("/v1/ack")) return { status: 200, json: { ok: true } };
      if (p.startsWith("/v1/result")) return { status: resultStatus() };
      const step = nexts[n++];
      if (!step) {
        stop = true;
        return { status: 204 };
      }
      return step();
    },
  };
  return { d, calls, sleeps };
}
const hi = () => ({ status: 200, json: { session: "S" } });
const ackOk = () => ({ status: 200, json: { ok: true } });
const req = (verb = "compact") => () => ({ status: 200, json: { id: "r1", verb, args: { instructions: "x" } } });

describe("runControlLoop", () => {
  it("acks then posts done", async () => {
    const h = pathHarness([req()], {
      compact: async (a) => ({ status: "done", detail: { got: a.instructions } }),
    });
    await runControlLoop(h.d);
    const paths = h.calls.map((c) => c[1]);
    expect(paths.slice(0, 3)).toEqual(["/v1/hello", "/v1/next?session=S", "/v1/ack?session=S"]);
    expect(paths.filter((p) => p.startsWith("/v1/result"))).toHaveLength(1);
    expect(h.calls.find((c) => c[1].startsWith("/v1/result"))![2]).toEqual({ id: "r1", status: "done", detail: { got: "x" } });
  });
  it("withdrawn request is not run", async () => {
    let ran = false;
    const h = harness([hi, req(), () => ({ status: 200, json: { withdrawn: true } })], { compact: async () => ((ran = true), { status: "done" }) });
    await runControlLoop(h.d);
    expect(ran).toBe(false);
    expect(h.calls.some((c) => c[1].startsWith("/v1/result"))).toBe(false);
  });
  it("unknown verb => failed", async () => {
    const h = harness([hi, req("nope"), () => ({ status: 200, json: { ok: true } }), () => ({ status: 200 })]);
    await runControlLoop(h.d);
    expect(h.calls[3][2]).toEqual({ id: "r1", status: "failed", reason: "verb not supported" });
  });
  it("re-hellos after 404", async () => {
    const h = harness([hi, () => ({ status: 404 }), hi, () => ({ status: 204 })]);
    await runControlLoop(h.d);
    expect(h.calls.filter((c) => c[1] === "/v1/hello")).toHaveLength(2);
  });
  it("ack 400 => handler not run, no result posted", async () => {
    let ran = false;
    const h = harness([hi, req(), () => ({ status: 400 })], { compact: async () => ((ran = true), { status: "done" }) });
    await runControlLoop(h.d);
    expect(ran).toBe(false);
    expect(h.calls.some((c) => c[1].startsWith("/v1/result"))).toBe(false);
  });
  it("repeated 404 backs off", async () => {
    const h = harness([hi, () => ({ status: 404 }), hi, () => ({ status: 404 }), hi, () => ({ status: 204 })]);
    await runControlLoop(h.d);
    expect(h.sleeps).toEqual([1000, 2000]);
  });
  it("retries a failed result post once", async () => {
    let posts = 0;
    const h = pathHarness([req()], { compact: async () => ({ status: "done" }) }, () => (posts++ === 0 ? 500 : 200));
    await runControlLoop(h.d);
    expect(h.calls.filter((c) => c[1].startsWith("/v1/result"))).toHaveLength(2);
    expect(h.sleeps).toEqual([1000]);
  });
  it("backs off on throw and recovers", async () => {
    const boom = () => {
      throw new Error("down");
    };
    const h = harness([boom, boom, hi, () => ({ status: 204 }), boom]);
    await runControlLoop(h.d);
    expect(h.sleeps).toEqual([1000, 2000, 1000]);
  });
  it("stops when stopped()", async () => {
    const h = harness([]);
    h.d.stopped = () => true;
    await runControlLoop(h.d);
    expect(h.calls).toHaveLength(0);
  });
});

describe("concurrent handlers", () => {
  it("polls again while a handler runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = pathHarness([req(), () => ({ status: 204 }), () => (release(), { status: 204 })], {
      compact: async () => (await gate, { status: "done" }),
    });
    await runControlLoop(h.d);
    const paths = h.calls.map((c) => c[1]);
    expect(paths.indexOf("/v1/next?session=S", 2)).toBeLessThan(paths.indexOf("/v1/result?session=S"));
    expect(paths.filter((p) => p.startsWith("/v1/result"))).toHaveLength(1);
  });
  it("two handlers can run at once and each posts its own result", async () => {
    const releases: Array<() => void> = [];
    const mk = (id: string) => () => ({ status: 200, json: { id, verb: "compact", args: {} } });
    const h = pathHarness([mk("a"), mk("b"), () => ({ status: 204 })], {
      compact: (_a, ctx) => new Promise((r) => releases.push(() => r({ status: "done", detail: { id: ctx.id } }))),
    });
    const loop = runControlLoop(h.d);
    await new Promise((r) => setTimeout(r, 0));
    expect(releases).toHaveLength(2);
    releases.forEach((f) => f());
    await loop;
    const results = h.calls.filter((c) => c[1].startsWith("/v1/result")).map((c) => c[2]);
    expect(results).toEqual(expect.arrayContaining([{ id: "a", status: "done", detail: { id: "a" } }, { id: "b", status: "done", detail: { id: "b" } }]));
    expect(results).toHaveLength(2);
  });
  it("onHello is called with the handle after each hello, including a re-hello after 404", async () => {
    const h = harness([hi, () => ({ status: 404 }), () => ({ status: 200, json: { session: "S2" } }), () => ({ status: 204 })]);
    const seen: string[] = [];
    h.d.onHello = (s) => void seen.push(s);
    await runControlLoop(h.d);
    expect(seen).toEqual(["S", "S2"]);
  });
  it("onHello gets the hello reply's open pane threads; none when the reply has no list", async () => {
    const threads = [{ threadId: "t1", agentId: "a1", topic: "T" }];
    const h = harness([() => ({ status: 200, json: { session: "S", threads } }), () => ({ status: 404 }), hi, () => ({ status: 204 })]);
    const seen: unknown[] = [];
    h.d.onHello = (_s, reply) => void seen.push(reply.threads);
    await runControlLoop(h.d);
    expect(seen).toEqual([threads, undefined]);
  });
  it("drops a malformed threads list and malformed entries", async () => {
    const h = harness([() => ({ status: 200, json: { session: "S", threads: [{ threadId: "t1", agentId: "a1", topic: "T" }, { threadId: 3 }, null] } }), () => ({ status: 404 }), () => ({ status: 200, json: { session: "S2", threads: "x" } }), () => ({ status: 204 })]);
    const seen: unknown[] = [];
    h.d.onHello = (_s, reply) => void seen.push(reply.threads);
    await runControlLoop(h.d);
    expect(seen).toEqual([[{ threadId: "t1", agentId: "a1", topic: "T" }], undefined]);
  });
});

describe("makeSubmitHandler", () => {
  const mk = (submit: any, over: any = {}) => {
    const dropped: Array<[string, string]> = [];
    const handler = makeSubmitHandler({ submit, sleep: () => new Promise(() => {}), postDropped: (id, r) => void dropped.push([id, r]), ...over });
    return { handler, dropped };
  };
  const ctx = { id: "r1" };
  it("entered submit is done", async () => {
    expect(await mk(async () => ({ text: "hi" })).handler({ text: "hi" }, ctx)).toEqual({ status: "done" });
  });
  it("drop is rejected with its reason", async () => {
    expect(await mk(async () => ({ drop: "blocked by a hook" })).handler({ text: "hi" }, ctx)).toEqual({ status: "rejected", reason: "blocked by a hook" });
  });
  it("throw is failed", async () => {
    expect(await mk(async () => { throw new Error("boom"); }).handler({ text: "hi" }, ctx)).toEqual({ status: "failed", reason: "boom" });
  });
  it("empty or non-string text is failed without calling submit", async () => {
    let called = false;
    const { handler } = mk(async () => ((called = true), {}));
    for (const text of ["", 5, undefined, "x".repeat(100_001)]) expect((await handler({ text }, ctx)).status).toBe("failed");
    expect(called).toBe(false);
  });
  it("a submit that wins the race cancels the queued timer", async () => {
    let cancelled = 0;
    const sleep = () => Object.assign(new Promise<void>(() => {}), { cancel: () => void cancelled++ });
    expect(await mk(async () => ({}), { sleep }).handler({ text: "hi" }, ctx)).toEqual({ status: "done" });
    expect(cancelled).toBe(1);
  });
  it("slow submit reports queued after 30 s", async () => {
    expect(SUBMIT_QUEUED_MS).toBe(30_000);
    const asked: number[] = [];
    const { handler } = mk(() => new Promise(() => {}), { sleep: async (ms: number) => void asked.push(ms) });
    expect(await handler({ text: "hi" }, ctx)).toEqual({ status: "done", detail: { queued: true } });
    expect(asked).toEqual([30_000]);
  });
  it("a drop after queued posts submit.dropped once", async () => {
    let drop!: (v: unknown) => void;
    const { handler, dropped } = mk(() => new Promise((r) => (drop = r)), { sleep: async () => {} });
    expect((await handler({ text: "hi" }, ctx)).detail).toEqual({ queued: true });
    drop({ drop: "stop hook blocked" });
    await new Promise((r) => setTimeout(r, 0));
    expect(dropped).toEqual([["r1", "stop hook blocked"]]);
  });
  it("an entered submit after queued posts nothing more", async () => {
    let enter!: (v: unknown) => void;
    const { handler, dropped } = mk(() => new Promise((r) => (enter = r)), { sleep: async () => {} });
    await handler({ text: "hi" }, ctx);
    enter({ text: "hi" });
    await new Promise((r) => setTimeout(r, 0));
    expect(dropped).toEqual([]);
  });
});

describe("makeCompactHandler", () => {
  const mk = (compact: any, over: any = {}) => {
    let t = 0;
    return makeCompactHandler({ compact, isBusy: () => false, turnsCompleted: () => t, sleep: async () => void t++, now: () => t * 1000, ...over });
  };
  it("done carries token counts", async () => {
    const r = await mk(async () => ({ tokensBefore: 9, tokensAfter: 3 }))({});
    expect(r).toEqual({ status: "done", detail: { tokensBefore: 9, tokensAfter: 3 } });
  });
  it("skip and not-enough-messages are rejected", async () => {
    expect(await mk(async () => ({ skip: "nope" }))({})).toEqual({ status: "rejected", reason: "nope" });
    const r = await mk(async () => { throw new Error("Not enough messages to compact"); })({});
    expect(r.status).toBe("rejected");
  });
  it("other errors fail", async () => {
    expect(await mk(async () => { throw new Error("kaput"); })({})).toEqual({ status: "failed", reason: "kaput" });
  });
  it("retries after a turn completes", async () => {
    let n = 0;
    const r = await mk(async () => { if (n++ === 0) throw new Error("a turn is running"); return { tokensBefore: 1, tokensAfter: 1 }; })({});
    expect(n).toBe(2);
    expect(r.status).toBe("done");
  });
  it("the default wait is 2 min, under the daemon's 3 min hold", async () => {
    expect(COMPACT_WAIT_MS).toBe(120_000);
    const r = await mk(async () => ({}), { isBusy: () => true })({});
    expect(r).toEqual({ status: "failed", reason: "a turn never ended" });
  });
  it("a turn that never ends fails at the deadline", async () => {
    const r = await mk(async () => ({}), { isBusy: () => true, deadlineMs: 5000 })({});
    expect(r).toEqual({ status: "failed", reason: "a turn never ended" });
  });
});

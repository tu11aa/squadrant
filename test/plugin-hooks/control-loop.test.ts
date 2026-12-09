import { describe, expect, it } from "vitest";
import { COMPACT_WAIT_MS, makeCompactHandler, runControlLoop, type LoopDeps } from "../../plugin/hooks/control-loop.ts";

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
const hi = () => ({ status: 200, json: { session: "S" } });
const ackOk = () => ({ status: 200, json: { ok: true } });
const req = (verb = "compact") => () => ({ status: 200, json: { id: "r1", verb, args: { instructions: "x" } } });

describe("runControlLoop", () => {
  it("acks then posts done", async () => {
    const h = harness([hi, req(), () => ({ status: 200, json: { ok: true } }), () => ({ status: 200 })], {
      compact: async (a) => ({ status: "done", detail: { got: a.instructions } }),
    });
    await runControlLoop(h.d);
    expect(h.calls.map((c) => c[1])).toEqual(["/v1/hello", "/v1/next?session=S", "/v1/ack?session=S", "/v1/result?session=S", "/v1/next?session=S"]);
    expect(h.calls[3][2]).toEqual({ id: "r1", status: "done", detail: { got: "x" } });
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
    const h = harness([hi, req(), ackOk, () => ({ status: 500 }), () => ({ status: 200 })], { compact: async () => ({ status: "done" }) });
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

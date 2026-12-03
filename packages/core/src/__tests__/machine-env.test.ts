import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { isOnline, JUST_WOKE_MS, measureSpan, parseWakeTime, sleptDuring } from "../machine-env.js";

const fake = () => {
  const c = { w: 1_000_000, m: 1_000_000 };
  return { c, clock: { wall: () => c.w, mono: () => c.m } };
};

describe("sleptDuring / parseWakeTime", () => {
  it("is false for ordinary jitter and true past the slack", () => {
    expect(sleptDuring(120_500, 120_000)).toBe(false);
    expect(sleptDuring(3_700_000, 100_000)).toBe(true);
  });
  it("parses kern.waketime", () => {
    expect(parseWakeTime("{ sec = 1796304626, usec = 94428 } Thu Dec  3 20:30:26 2026")).toBe(1796304626000);
    expect(parseWakeTime("garbage")).toBeUndefined();
  });
});

describe("measureSpan", () => {
  it("wall-vs-mono gap flags a sleep (platforms where the monotonic clock stops)", async () => {
    const { c, clock } = fake();
    const r = await measureSpan(async () => { c.w += 600_000; c.m += 1000; return 7; }, { clock, wakeMs: async () => undefined });
    expect(r).toEqual({ slept: true, result: { ok: true, value: 7 } });
  });
  it("a quick success never reads the wake time", async () => {
    const { c, clock } = fake();
    const r = await measureSpan(async () => { c.w += 1000; c.m += 1000; }, { clock, wakeMs: async () => { throw new Error("must not be read"); } });
    expect(r.slept).toBe(false);
  });
  it("darwin: a wake after the poll started marks it slept even with no clock gap", async () => {
    const { c, clock } = fake();
    const start = c.w;
    const r = await measureSpan(async () => { c.w += 5000; c.m += 5000; throw new Error("gh failed"); }, { clock, wakeMs: async () => start + 2000 });
    expect(r.slept).toBe(true);
    expect(r.result.ok).toBe(false);
  });
  it("a failure under a minute after the wake is 'just woke'; an older wake is a real failure", async () => {
    const a = fake();
    expect((await measureSpan(async () => { a.c.w += 100; a.c.m += 100; throw new Error("x"); }, { clock: a.clock, wakeMs: async () => a.c.w - (JUST_WOKE_MS - 5000) })).slept).toBe(true);
    const b = fake();
    expect((await measureSpan(async () => { b.c.w += 100; b.c.m += 100; throw new Error("x"); }, { clock: b.clock, wakeMs: async () => b.c.w - 3_600_000 })).slept).toBe(false);
  });
  it("an unreadable wake time falls back to not-slept", async () => {
    const { c, clock } = fake();
    const r = await measureSpan(async () => { c.w += 100; c.m += 100; throw new Error("x"); }, { clock, wakeMs: async () => undefined });
    expect(r.slept).toBe(false);
  });
});

describe("isOnline", () => {
  it("is true when a TCP connect succeeds, false when refused or hanging", async () => {
    const srv = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const port = (srv.address() as { port: number }).port;
    expect(await isOnline("127.0.0.1", { port })).toBe(true);
    srv.close();
    await new Promise((r) => srv.once("close", r));
    expect(await isOnline("127.0.0.1", { port, timeoutMs: 500 })).toBe(false);
    // 192.0.2.1 (TEST-NET) never answers: the timeout bounds it
    expect(await isOnline("192.0.2.1", { timeoutMs: 100 })).toBe(false);
  });
});

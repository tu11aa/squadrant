import { describe, expect, it } from "vitest";
import { isOnline, measureSpan, sleptDuring } from "../machine-env.js";

describe("sleptDuring", () => {
  it("is false for ordinary jitter and true past the slack", () => {
    expect(sleptDuring(120_500, 120_000)).toBe(false);
    expect(sleptDuring(3_700_000, 100_000)).toBe(true);
  });
});

describe("measureSpan", () => {
  it("flags a sleep and returns the result or the thrown error", async () => {
    let wall = 0;
    let mono = 0;
    const clock = { wall: () => wall, mono: () => mono };
    const ok = await measureSpan(async () => { wall += 600_000; mono += 1000; return 7; }, clock);
    expect(ok).toEqual({ slept: true, result: { ok: true, value: 7 } });
    const bad = await measureSpan(async () => { wall += 1000; mono += 1000; throw new Error("x"); }, clock);
    expect(bad.slept).toBe(false);
    expect(bad.result.ok).toBe(false);
  });
});

describe("isOnline", () => {
  it("is true when the lookup resolves, false when it fails or hangs", async () => {
    expect(await isOnline("h", { lookup: async () => ({}) })).toBe(true);
    expect(await isOnline("h", { lookup: async () => { throw new Error("ENOTFOUND"); } })).toBe(false);
    expect(await isOnline("h", { timeoutMs: 20, lookup: () => new Promise(() => {}) })).toBe(false);
  });
});

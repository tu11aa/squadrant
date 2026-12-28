import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isOverloaded, probeDaemon } from "../index.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A ping that takes `ms` of the timers, while the played clock moves `slowdown` times as fast. */
async function probe(answer: "answered" | "silent" | "timeout", ms: number, slowdown = 1) {
  const start = Date.now();
  const clock = () => start + (Date.now() - start) * slowdown;
  const out = probeDaemon(() => new Promise((r) => setTimeout(() => r(answer), ms)), clock);
  await vi.advanceTimersByTimeAsync(ms);
  return out;
}

describe("asking the daemon", () => {
  it("says what it got when its own timers were on time", async () => {
    expect(await probe("answered", 50)).toEqual({ answer: "answered", late: false });
    expect(await probe("timeout", 10_000)).toEqual({ answer: "timeout", late: false });
    expect(await probe("silent", 1)).toEqual({ answer: "silent", late: false });
  });
  it("says it was late when a timer of its own fired more than 2 seconds after its time", async () => {
    expect(await probe("timeout", 10_000, 6)).toMatchObject({ late: true });
    expect(await probe("timeout", 10_000, 1.2)).toMatchObject({ late: false });
  });
  it("calls a machine overloaded above twice as much load as it has cores", () => {
    expect(isOverloaded({ load: 60, cores: 10 })).toBe(true);
    expect(isOverloaded({ load: 20, cores: 10 })).toBe(false);
  });
});

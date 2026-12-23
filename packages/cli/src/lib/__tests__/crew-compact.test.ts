// #1051: `crew send` waits out a queued/running compact so its message lands after it.
import { describe, it, expect, vi } from "vitest";
import { requestCrewCompact, cancelCrewCompact, crewCompactCancelLine, waitForCrewCompact } from "../crew-compact.js";

describe("crew compact CLI helpers", () => {
  it("waitForCrewCompact polls until the hold clears", async () => {
    const states = [true, true, false];
    const call = vi.fn(async () => ({ holding: states.shift() }));
    const sleep = vi.fn(async () => {});
    const log = vi.fn();
    await waitForCrewCompact("demo", "crew-1", { call, sleep, log });
    expect(call).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("returns at once when nothing is held, and never blocks a send on a probe failure", async () => {
    const sleep = vi.fn(async () => {});
    await waitForCrewCompact("demo", "c", { call: async () => ({ holding: false }), sleep });
    await waitForCrewCompact("demo", "c", { call: async () => { throw new Error("no daemon"); }, sleep });
    expect(sleep).not.toHaveBeenCalled();
  });

  it("throws, not sends, when the compact outlasts the wait", async () => {
    await expect(
      waitForCrewCompact("demo", "c", { call: async () => ({ holding: true }), sleep: async () => {}, timeoutMs: -1 }),
    ).rejects.toThrow(/still compacting/);
  });

  it("cancelCrewCompact asks the daemon and reports whether anything was queued", async () => {
    const call = vi.fn().mockResolvedValueOnce({ cancelled: true }).mockResolvedValueOnce(undefined);
    expect(await cancelCrewCompact("demo", "c", call)).toEqual({ cancelled: true, running: false });
    expect(await cancelCrewCompact("demo", "c", call)).toEqual({ cancelled: false, running: false });
    expect(call).toHaveBeenCalledWith({ kind: "crew-compact-cancel", project: "demo", crew: "c" });
  });

  it("cancelCrewCompact reports a compact the session already runs", async () => {
    const call = vi.fn(async () => ({ cancelled: false, running: true }));
    expect(await cancelCrewCompact("demo", "c", call)).toEqual({ cancelled: false, running: true });
  });

  it("crewCompactCancelLine names a running compact apart from nothing queued", () => {
    expect(crewCompactCancelLine("demo", "c", { cancelled: false, running: true })).toBe("Compact for demo:c is already running in the session — it cannot be cancelled.");
    expect(crewCompactCancelLine("demo", "c", { cancelled: false, running: false })).toBe("No compact queued for demo:c.");
    expect(crewCompactCancelLine("demo", "c", { cancelled: true, running: false })).toContain("Compact cancelled for demo:c");
  });

  it("requestCrewCompact sends keep only when given and surfaces daemon refusals", async () => {
    const call = vi.fn(async () => ({ queued: true, agent: "claude" }));
    await requestCrewCompact("demo", "c", "x", call);
    await requestCrewCompact("demo", "c", undefined, call);
    expect(call.mock.calls).toEqual([
      [{ kind: "crew-compact", project: "demo", crew: "c", keep: "x" }],
      [{ kind: "crew-compact", project: "demo", crew: "c" }],
    ]);
    await expect(requestCrewCompact("demo", "c", undefined, async () => { throw new Error("under operator takeover"); })).rejects.toThrow(/takeover/);
  });
});

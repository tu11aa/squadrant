import { describe, it, expect, vi } from "vitest";
import { PICKUP_MS } from "@squadrant/core";
import {
  pluginThreadOpen, pluginThreadPark, pluginThreadClose, pluginThreadParkRequest, THREAD_OPEN_UNCONFIRMED,
} from "../plugin-thread.js";

const MAYBE = "control plane: connection lost after the request was sent — it may or may not have been delivered; check (e.g. `squadrant crew list`) before retrying (closed without a reply)";
const TIMED_OUT = "control plane unavailable: request timed out";
const UNREACHABLE = "control plane unavailable: cannot reach squadrantd socket";
const thread = { id: "t1", surface: "pane", agentId: "a1" };
const input = { project: "demo", topic: "auth", crews: ["c"], captainSessionId: "s1" };

describe("pluginThreadOpen", () => {
  it("opened: returns the record and sends the request with a long enough timeout", async () => {
    const call = vi.fn(async () => ({ opened: true, thread }));
    expect(await pluginThreadOpen(call, input)).toEqual({ kind: "pane", thread });
    expect(call).toHaveBeenCalledWith({ kind: "plugin-thread-open", ...input }, { timeoutMs: expect.any(Number) });
    expect((call.mock.calls[0] as unknown[])[1]).toEqual({ timeoutMs: expect.toSatisfy((n: number) => n > 120_000 + PICKUP_MS) });
  });
  it("opened:false means nothing was started: tab path", async () => {
    expect(await pluginThreadOpen(async () => ({ opened: false, why: "not-answering" }), input)).toEqual({ kind: "tab" });
  });
  it("unknown reply throws unconfirmed", async () => {
    await expect(pluginThreadOpen(async () => ({ opened: "unknown" }), input)).rejects.toThrow(THREAD_OPEN_UNCONFIRMED("demo"));
  });
  it("timeout or lost reply throws unconfirmed", async () => {
    await expect(pluginThreadOpen(async () => { throw new Error(TIMED_OUT); }, input)).rejects.toThrow(THREAD_OPEN_UNCONFIRMED("demo"));
    await expect(pluginThreadOpen(async () => { throw new Error(MAYBE); }, input)).rejects.toThrow(THREAD_OPEN_UNCONFIRMED("demo"));
  });
  it("unreachable daemon or an old daemon's unknown-request error: tab path", async () => {
    expect(await pluginThreadOpen(async () => { throw new Error(UNREACHABLE); }, input)).toEqual({ kind: "tab" });
    expect(await pluginThreadOpen(async () => { throw new Error("unknown request kind: plugin-thread-open"); }, input)).toEqual({ kind: "tab" });
  });
});

describe("pluginThreadPark", () => {
  it("parked returns the seq", async () => {
    const call = vi.fn(async () => ({ parked: true, seq: 4 }));
    expect(await pluginThreadPark(call, "demo", "t1", "{}")).toEqual({ kind: "parked", seq: 4 });
    expect(call).toHaveBeenCalledWith({ kind: "plugin-thread-park", project: "demo", id: "t1", decision: "{}" }, expect.anything());
  });
  it("a refusal is surfaced with its reason, never retried locally", async () => {
    expect(await pluginThreadPark(async () => ({ parked: false, reason: "not open" }), "demo", "t1", "{}")).toEqual({ kind: "refused", reason: "not open" });
  });
  it("unreachable or daemon error: local park", async () => {
    expect(await pluginThreadPark(async () => { throw new Error(UNREACHABLE); }, "demo", "t1", "{}")).toEqual({ kind: "local" });
    expect(await pluginThreadPark(async () => { throw new Error("unknown request kind: plugin-thread-park"); }, "demo", "t1", "{}")).toEqual({ kind: "local" });
  });
  it("timeout or lost reply throws unconfirmed", async () => {
    await expect(pluginThreadPark(async () => { throw new Error(TIMED_OUT); }, "demo", "t1", "{}")).rejects.toThrow(/unconfirmed/);
    await expect(pluginThreadPark(async () => { throw new Error(MAYBE); }, "demo", "t1", "{}")).rejects.toThrow(/squadrant thread list demo/);
  });
});

describe("pluginThreadClose", () => {
  it("closed", async () => {
    const call = vi.fn(async () => ({ id: "t1" }));
    expect(await pluginThreadClose(call, "demo", "t1")).toBe("closed");
    expect(call).toHaveBeenCalledWith({ kind: "plugin-thread-close", project: "demo", id: "t1" }, expect.anything());
  });
  it("unreachable or daemon error: local close", async () => {
    expect(await pluginThreadClose(async () => { throw new Error(UNREACHABLE); }, "demo", "t1")).toBe("local");
    expect(await pluginThreadClose(async () => { throw new Error("unknown request kind"); }, "demo", "t1")).toBe("local");
  });
  it("timeout throws unconfirmed", async () => {
    await expect(pluginThreadClose(async () => { throw new Error(TIMED_OUT); }, "demo", "t1")).rejects.toThrow(/unconfirmed/);
  });
});

describe("pluginThreadParkRequest", () => {
  it("picked", async () => {
    const call = vi.fn(async () => ({ picked: true }));
    await expect(pluginThreadParkRequest(call, "demo", "t1")).resolves.toBeUndefined();
    expect(call).toHaveBeenCalledWith({ kind: "plugin-thread-park-request", project: "demo", id: "t1" }, expect.anything());
  });
  it("not picked, unreachable or old daemon: the module is not answering", async () => {
    await expect(pluginThreadParkRequest(async () => ({ picked: false, why: "not-answering" }), "demo", "t1")).rejects.toThrow(/module is not answering; park from the pane with \/park/);
    await expect(pluginThreadParkRequest(async () => { throw new Error(UNREACHABLE); }, "demo", "t1")).rejects.toThrow(/not answering/);
    await expect(pluginThreadParkRequest(async () => { throw new Error("unknown request kind"); }, "demo", "t1")).rejects.toThrow(/not answering/);
  });
  it("timeout throws unconfirmed", async () => {
    await expect(pluginThreadParkRequest(async () => { throw new Error(TIMED_OUT); }, "demo", "t1")).rejects.toThrow(/unconfirmed/);
  });
});

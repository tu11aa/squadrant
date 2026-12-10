import { describe, it, expect, vi } from "vitest";
import { PICKUP_MS } from "@squadrant/core";
import { pluginSubmitViaDaemon, pluginSubmitOrType } from "../plugin-submit.js";

const target = { role: "captain", project: "demo" } as const;
const MAYBE = "control plane: connection lost after the request was sent — it may or may not have been delivered; check (e.g. `squadrant crew list`) before retrying (closed without a reply)";
const TIMED_OUT = "control plane unavailable: request timed out";
const UNREACHABLE = "control plane unavailable: cannot reach squadrantd socket";

describe("pluginSubmitViaDaemon", () => {
  it("sent when the daemon says sent", async () => {
    const call = vi.fn(async () => ({ sent: true }));
    expect(await pluginSubmitViaDaemon(call, target, "hi", "lbl", 2000)).toBe("sent");
    expect(call).toHaveBeenCalledWith({ kind: "plugin-submit", target, text: "hi", label: "lbl", waitAnsweringMs: 2000 }, expect.anything());
  });
  it("omits waitAnsweringMs when not given", async () => {
    const call = vi.fn(async () => ({ sent: true }));
    await pluginSubmitViaDaemon(call, target, "hi", "lbl");
    expect(call).toHaveBeenCalledWith({ kind: "plugin-submit", target, text: "hi", label: "lbl" }, expect.anything());
  });
  it("waits for the daemon's own budget: the answering wait, the 5 s pickup and a margin (C1)", async () => {
    const call = vi.fn(async (_msg: object, _opts: { timeoutMs: number }) => ({ sent: true }));
    await pluginSubmitViaDaemon(call, target, "hi", "lbl", 60_000);
    expect(call.mock.calls[0][1]).toEqual({ timeoutMs: 60_000 + PICKUP_MS + 10_000 });
    await pluginSubmitViaDaemon(call, target, "hi", "lbl");
    expect(call.mock.calls[1][1]).toEqual({ timeoutMs: PICKUP_MS + 10_000 });
  });
  it("typed-ok when the daemon says not sent", async () => {
    expect(await pluginSubmitViaDaemon(async () => ({ sent: false, why: "off" }), target, "hi", "l")).toBe("typed-ok");
  });
  it("typed-ok when the daemon is unreachable, errors, or does not know the kind", async () => {
    expect(await pluginSubmitViaDaemon(async () => { throw new Error(UNREACHABLE); }, target, "hi", "l")).toBe("typed-ok");
    expect(await pluginSubmitViaDaemon(async () => { throw new Error("unknown request kind: plugin-submit"); }, target, "hi", "l")).toBe("typed-ok");
    expect(await pluginSubmitViaDaemon(async () => ({ error: "bad" }), target, "hi", "l")).toBe("typed-ok");
    expect(await pluginSubmitViaDaemon(async () => undefined, target, "hi", "l")).toBe("typed-ok");
    expect(await pluginSubmitViaDaemon(async () => ({ ok: true }), target, "hi", "l")).toBe("typed-ok");
  });
  it("unknown when the call timed out or the connection was lost after the request was sent (C1)", async () => {
    expect(await pluginSubmitViaDaemon(async () => { throw new Error(TIMED_OUT); }, target, "hi", "l")).toBe("unknown");
    expect(await pluginSubmitViaDaemon(async () => { throw new Error(MAYBE); }, target, "hi", "l")).toBe("unknown");
  });
});

describe("pluginSubmitOrType", () => {
  it("true when sent, false when the module positively did not take it", async () => {
    expect(await pluginSubmitOrType(async () => ({ sent: true }), target, "hi", "l")).toBe(true);
    expect(await pluginSubmitOrType(async () => ({ sent: false, why: "not-picked" }), target, "hi", "l")).toBe(false);
  });
  it("throws, never types, when delivery is unknown (C1)", async () => {
    await expect(pluginSubmitOrType(async () => { throw new Error(TIMED_OUT); }, target, "hi", "demo:alpha"))
      .rejects.toThrow("delivery unconfirmed — the message may have reached the session; check it before re-sending");
  });
});

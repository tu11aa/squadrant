import { describe, it, expect, vi } from "vitest";
import { pluginSubmitViaDaemon } from "../plugin-submit.js";

const target = { role: "captain", project: "demo" } as const;

describe("pluginSubmitViaDaemon", () => {
  it("true when the daemon says sent", async () => {
    const call = vi.fn(async () => ({ sent: true }));
    expect(await pluginSubmitViaDaemon(call, target, "hi", "lbl", 2000)).toBe(true);
    expect(call).toHaveBeenCalledWith({ kind: "plugin-submit", target, text: "hi", label: "lbl", waitAnsweringMs: 2000 });
  });
  it("omits waitAnsweringMs when not given", async () => {
    const call = vi.fn(async () => ({ sent: true }));
    await pluginSubmitViaDaemon(call, target, "hi", "lbl");
    expect(call).toHaveBeenCalledWith({ kind: "plugin-submit", target, text: "hi", label: "lbl" });
  });
  it("false when the daemon says not sent", async () => {
    expect(await pluginSubmitViaDaemon(async () => ({ sent: false, why: "off" }), target, "hi", "l")).toBe(false);
  });
  it("false when the daemon throws, errors, or does not know the kind", async () => {
    expect(await pluginSubmitViaDaemon(async () => { throw new Error("ECONNREFUSED"); }, target, "hi", "l")).toBe(false);
    expect(await pluginSubmitViaDaemon(async () => ({ error: "bad" }), target, "hi", "l")).toBe(false);
    expect(await pluginSubmitViaDaemon(async () => undefined, target, "hi", "l")).toBe(false);
    expect(await pluginSubmitViaDaemon(async () => ({ ok: true }), target, "hi", "l")).toBe(false);
  });
});

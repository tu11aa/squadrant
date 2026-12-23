import { describe, it, expect, vi } from "vitest";
import { resendFirstTurnViaModule } from "../lib/first-turn-resend.js";

const rec = { id: "t1", project: "p", name: "n" };

describe("resendFirstTurnViaModule (#1246)", () => {
  it("answering module ⇒ submitted, typed resend not called", async () => {
    const pluginSubmit = vi.fn().mockResolvedValue({ sent: true });
    const typed = vi.fn();
    const r = await resendFirstTurnViaModule(rec, "brief", pluginSubmit, typed);
    expect(pluginSubmit).toHaveBeenCalledWith({ role: "crew", taskId: "t1" }, "brief", "p:n");
    expect(typed).not.toHaveBeenCalled();
    expect(r).toEqual({ delivered: true });
  });
  it("not answering ⇒ typed resend as today", async () => {
    const typed = vi.fn().mockResolvedValue({ delivered: false });
    const r = await resendFirstTurnViaModule(rec, "brief", vi.fn().mockResolvedValue({ sent: false, why: "not-answering" }), typed);
    expect(typed).toHaveBeenCalledOnce();
    expect(r).toEqual({ delivered: false });
  });
  it("no pluginSubmit or a throw ⇒ typed resend", async () => {
    const typed = vi.fn().mockResolvedValue({ delivered: true });
    await resendFirstTurnViaModule(rec, "b", undefined, typed);
    await resendFirstTurnViaModule(rec, "b", vi.fn().mockRejectedValue(new Error("x")), typed);
    expect(typed).toHaveBeenCalledTimes(2);
  });
});

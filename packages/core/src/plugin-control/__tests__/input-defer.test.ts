import { describe, it, expect } from "vitest";
import { moduleInputDefer } from "../input-defer.js";
import { DeferDelivery } from "../../delivery/defer-delivery.js";
import type { ModuleState, PluginRoute } from "../types.js";

const route = (s: ModuleState | undefined) => ({ moduleState: () => s }) as unknown as PluginRoute;
const T = { role: "captain", project: "demo" } as const;

describe("moduleInputDefer", () => {
  it("draft defers as a native draft verdict (never probed)", () => {
    const d = moduleInputDefer(route({ input: "draft" }), T);
    expect(d).toBeInstanceOf(DeferDelivery);
    expect(d).toMatchObject({ draft: null, reason: "draft" });
  });
  it("dialog defers as a modal", () => {
    expect(moduleInputDefer(route({ input: "dialog" }), T)).toMatchObject({ draft: null, reason: "modal" });
  });
  it("empty, unreported, no module and no route never authorise or defer", () => {
    expect(moduleInputDefer(route({ input: "empty" }), T)).toBeUndefined();
    expect(moduleInputDefer(route({}), T)).toBeUndefined();
    expect(moduleInputDefer(route(undefined), T)).toBeUndefined();
    expect(moduleInputDefer(undefined, T)).toBeUndefined();
  });
});

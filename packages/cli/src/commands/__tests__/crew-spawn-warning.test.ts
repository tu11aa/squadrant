// #1306: with the commander on, a crew that opened without its task is a failed step of its card, and the reply says so.
import { describe, expect, it, vi } from "vitest";
import { getDefaultConfig, saveConfig } from "@squadrant/shared";

const h = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock("../../lib/squadrantd-call.js", async (actual) => ({
  ...(await actual<object>()),
  squadrantdCall: async (req: Record<string, unknown>) => {
    h.calls.push(req);
    return req.kind === "planner-crew-starting" ? { id: "t2", title: "Kid" } : req.kind === "planner-brief" ? { task: { id: "t2" }, brief: "brief" } : {};
  },
}));
vi.mock("@squadrant/core", async (actual) => ({ ...(await actual<object>()), runCrewSpawn: async () => ({ title: "c", surfaceId: "s", workspaceId: "w", warning: "no task, send it" }) }));
const { runCrewSpawn } = await import("../crew.js");

describe("crew spawn with the commander on", () => {
  it("returns the warning and records the start as failed with it", async () => {
    const cfg = getDefaultConfig();
    cfg.projects.shop = { path: "/w/shop", captainName: "c", spokeVault: "", host: "local", commander: true };
    saveConfig(cfg);
    const r = await runCrewSpawn({ project: "shop", task: "do it" });
    expect(r.warning).toBe("no task, send it");
    expect(h.calls.at(-1)).toMatchObject({ kind: "planner-start-failed", task: "t2", reason: "no task, send it" });
    expect(h.calls.map((c) => c.kind)).not.toContain("planner-start-ok");
  });
});

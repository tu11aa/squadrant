// #1306: with the commander on, a crew that opened without its task is a failed step of its card, and the reply says so.
import { describe, expect, it, vi } from "vitest";
import { getDefaultConfig, saveConfig } from "@squadrant/shared";

const h = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[], spawned: [] as Record<string, unknown>[], base: undefined as string | undefined }));
vi.mock("../../lib/squadrantd-call.js", async (actual) => ({
  ...(await actual<object>()),
  squadrantdCall: async (req: Record<string, unknown>) => {
    h.calls.push(req);
    return req.kind === "planner-crew-starting" ? { id: "t2", title: "Kid" } : req.kind === "planner-brief" ? { task: { id: "t2" }, brief: "brief", ...(h.base ? { base: h.base } : {}) } : {};
  },
}));
vi.mock("@squadrant/core", async (actual) => ({ ...(await actual<object>()), runCrewSpawn: async (o: Record<string, unknown>) => (h.spawned.push(o), { title: "c", surfaceId: "s", workspaceId: "w", warning: "no task, send it" }) }));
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
  it("starts from the branch the daemon names: that of the card below its captain's (t94)", async () => {
    await runCrewSpawn({ project: "shop", task: "do it" }); expect(h.spawned.at(-1)).not.toHaveProperty("base");
    h.base = "crew/t1"; await runCrewSpawn({ project: "shop", task: "do it" }); expect(h.spawned.at(-1)).toMatchObject({ base: "crew/t1" });
  });
});

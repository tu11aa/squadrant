// #1306: a session that opened without its task is a failed start, with that reason.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultConfig, saveConfig } from "@squadrant/shared";

const h = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[], spawnCrew: vi.fn(), spawnSide: vi.fn(), task: {} as Record<string, unknown>, base: undefined as string | undefined }));
vi.mock("../planner-client.js", () => ({ plannerBrief: async () => ({ task: h.task, brief: "the brief", ...(h.base ? { base: h.base } : {}) }) }));
vi.mock("../../commands/crew.js", () => ({ buildCrewSpawnInput: async () => ({ project: "shop", task: "the brief" }), runCrewSpawn: h.spawnCrew }));
vi.mock("../../commands/side.js", () => ({ sideDeps: () => ({ config: getDefaultConfig(), deps: {} }) }));
vi.mock("@squadrant/core", async (actual) => ({ ...(await actual<object>()), runSideSpawn: h.spawnSide }));
const { startTaskSession } = await import("../planner-session.js");

describe("a planner start whose session did not get its task", () => {
  beforeEach(() => { saveConfig(getDefaultConfig()); });

  it("throws the warning for a crew", async () => {
    h.task = { id: "t1", project: "shop", title: "x", setup: { as: "crew" } };
    h.spawnCrew.mockResolvedValue({ surfaceId: "s", warning: "no task, send it" });
    await expect(startTaskSession("shop", "t1")).rejects.toThrow("no task, send it");
  });

  it("throws the warning for a captain", async () => {
    h.task = { id: "t1", project: "shop", title: "x", setup: { as: "captain" } };
    h.spawnSide.mockResolvedValue({ surfaceId: "s", warning: "no brief" });
    await expect(startTaskSession("shop", "t1")).rejects.toThrow("no brief");
  });

  it("a captain gets the branch of the card below it, when the daemon names one (t94)", async () => {
    h.task = { id: "t1", project: "shop", title: "x", setup: { as: "captain" } }; h.spawnSide.mockResolvedValue({ surfaceId: "s" });
    await startTaskSession("shop", "t1"); expect(h.spawnSide.mock.lastCall![0]).not.toHaveProperty("base");
    h.base = "crew/t0"; await startTaskSession("shop", "t1"); expect(h.spawnSide.mock.lastCall![0]).toMatchObject({ base: "crew/t0", plannerTask: "t1" });
  });
});

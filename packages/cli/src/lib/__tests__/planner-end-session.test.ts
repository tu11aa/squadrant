// t70: the tab of a session that took a task was opened by the operator, maybe in another workspace than the captain's.
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ up: true, holder: {} as Record<string, unknown> }));
vi.mock("../planner-client.js", () => ({ plannerBrief: async () => ({ task: { id: "t1", project: "shop", title: "x", holder: h.holder }, brief: "" }) }));
vi.mock("@squadrant/workspaces", async (actual) => ({ ...(await actual<object>()), resolveCaptainWorkspace: async () => ({ workspaceId: "w", runtime: { listSurfaces: async () => [] } }) }));
vi.mock("@squadrant/agents", async (actual) => ({ ...(await actual<object>()), listClaudeSessions: () => (h.up ? [{ id: "mine", pid: 4242, status: "idle" }] : []) }));
vi.mock("@squadrant/shared", async (actual) => ({ ...(await actual<object>()), loadConfig: () => ({ projects: { shop: { path: "/w/shop" } }, defaults: {} }) }));
const { endTaskSession } = await import("../planner-session.js");

const holder = { role: "captain", name: "t1-x", side: "t1-x", sessionId: "mine" };

it("ends the session in the operator's tab, which is not found by its title", async () => {
  h.holder = { ...holder, pane: { workspaceId: "other", surfaceId: "f" } };
  const kill = vi.spyOn(process, "kill").mockImplementation(() => { h.up = false; return true; });
  await expect(endTaskSession("shop", "t1")).resolves.toBe('Closed captain "t1-x"');
  expect(kill).toHaveBeenCalledWith(4242, "SIGTERM");
  kill.mockRestore();
});

it("a tab of squadrant's own that is not found stays an error: nothing is killed", async () => {
  h.up = true; h.holder = holder;
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  await expect(endTaskSession("shop", "t1")).rejects.toThrow("its tab was not found");
  expect(kill).not.toHaveBeenCalled();
  kill.mockRestore();
});

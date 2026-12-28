// #1318: closing the session of an open card, by hand or as it goes back to the backlog, never touches its worktree.
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ close: vi.fn(async () => {}) }));
vi.mock("../planner-client.js", () => ({ plannerBrief: async () => ({ task: { id: "t1", project: "shop", title: "x", holder: { role: "crew", name: "t1-x", crewTaskId: "c1" } }, brief: "" }) }));
vi.mock("../../commands/crew.js", () => ({ runCrewClose: h.close }));
const { closeTaskSession } = await import("../planner-session.js");

it("closes a crew with its worktree kept, so files that are not committed are no reason to refuse", async () => {
  await closeTaskSession("shop", "t1");
  expect(h.close).toHaveBeenCalledWith("shop", "t1-x", { keepWorktree: true });
});

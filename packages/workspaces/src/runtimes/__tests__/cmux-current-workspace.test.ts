import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const execFileSyncMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (orig) => ({
  ...(await orig<typeof import("node:child_process")>()),
  execFileSync: execFileSyncMock,
}));

import { currentWorkspaceRef, workspaceRefOfSurface } from "../cmux.js";

// #1167: after a workspace move the pane's CMUX_WORKSPACE_ID is dead but its surface id survives.
const TREE = JSON.stringify({
  windows: [{ workspaces: [
    { ref: "workspace:11", id: "WS-LIVE", panes: [{ surfaces: [{ ref: "surface:5", id: "SURF-A" }] }] },
    { ref: "workspace:12", id: "WS-OTHER", panes: [{ surfaces: [{ ref: "surface:6", id: "SURF-B" }] }] },
  ] }],
});

describe("workspaceRefOfSurface", () => {
  it("returns the workspace holding the surface", () => {
    expect(workspaceRefOfSurface(TREE, "surf-b")).toBe("workspace:12");
  });
  it("returns undefined for an unknown surface or bad JSON", () => {
    expect(workspaceRefOfSurface(TREE, "nope")).toBeUndefined();
    expect(workspaceRefOfSurface("garbage", "SURF-A")).toBeUndefined();
  });
});

describe("currentWorkspaceRef", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    execFileSyncMock.mockReset();
    execFileSyncMock.mockImplementation((_bin: string, args: string[]) =>
      args[0] === "tree" ? TREE : "workspace:1000100006 stale");
  });
  afterEach(() => { process.env = { ...saved }; });

  it("a stale CMUX_WORKSPACE_ID with a live surface resolves to the live workspace", () => {
    process.env.CMUX_WORKSPACE_ID = "DEAD";
    process.env.CMUX_SURFACE_ID = "SURF-A";
    expect(currentWorkspaceRef()).toBe("workspace:11");
  });

  it("falls back to current-workspace when no surface id is set", () => {
    delete process.env.CMUX_SURFACE_ID;
    expect(currentWorkspaceRef()).toBe("workspace:1000100006");
  });

  it("falls back to current-workspace when the surface is not in the tree", () => {
    process.env.CMUX_SURFACE_ID = "GONE";
    expect(currentWorkspaceRef()).toBe("workspace:1000100006");
  });

  it("throws when nothing resolves", () => {
    delete process.env.CMUX_SURFACE_ID;
    execFileSyncMock.mockReturnValue("garbage");
    expect(() => currentWorkspaceRef()).toThrow(/current cmux workspace/i);
  });
});

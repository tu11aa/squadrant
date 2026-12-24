import { describe, expect, it, vi } from "vitest";
import { clearForReopen } from "../session-alive.js";

// #1306: a session counts as open only if its agent runs, not because a tab carries its title.

const tab = { workspaceId: "ws:1", surfaceId: "s:1" };
const at = (program: string | null | undefined, runs = false) => {
  const runtime = { closePane: vi.fn(async () => {}), paneProgram: vi.fn(async () => program) };
  return { runtime, deps: { runtime, agentRuns: () => runs } };
};
const open = { what: "Crew 'x'", sessionId: "sid", tab };

describe("clearForReopen", () => {
  it("closes a dead tab that holds only a shell", async () => {
    const x = at(null);
    await clearForReopen(x.deps, open);
    expect(x.runtime.closePane).toHaveBeenCalledWith(tab);
  });

  it("goes on when there is no tab", async () => {
    const x = at(null);
    await clearForReopen(x.deps, { ...open, tab: undefined });
    expect(x.runtime.closePane).not.toHaveBeenCalled();
  });

  it("refuses when the agent of the recorded session runs, whatever the tab shows", async () => {
    for (const t of [tab, undefined]) {
      const x = at(null, true);
      await expect(clearForReopen(x.deps, { ...open, tab: t })).rejects.toThrow("Crew 'x' is already open");
      expect(x.runtime.closePane).not.toHaveBeenCalled();
    }
  });

  it("leaves a tab in which another program runs, and says what to do", async () => {
    const x = at("vim");
    await expect(clearForReopen(x.deps, open)).rejects.toThrow(/already open: its tab runs 'vim'.*close that tab/i);
    expect(x.runtime.closePane).not.toHaveBeenCalled();
  });

  it("refuses when it cannot tell what runs there", async () => {
    const x = at(undefined);
    await expect(clearForReopen(x.deps, open)).rejects.toThrow(/cannot tell what runs/);
    expect(x.runtime.closePane).not.toHaveBeenCalled();
    await expect(clearForReopen({ runtime: { closePane: x.runtime.closePane } }, open)).rejects.toThrow(/cannot tell what runs/);
  });
});

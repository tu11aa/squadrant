// The launch line is typed into a bare shell that may hold what the operator typed during the restart.
import { describe, it, expect, vi } from "vitest";

const calls: string[] = [];
vi.mock("@squadrant/workspaces", () => ({
  createCmuxDriver: () => ({
    sendKeyToPane: async (_p: unknown, key: string) => { calls.push(`key ${key}`); },
    sendToPane: async (_p: unknown, text: string) => { calls.push(`line ${text}`); },
  }),
  parseDraftFromScreen: () => null,
}));

const { buildCaptainRestartHost } = await import("../captain-restart-host.js");

describe("captain restart host typeLine", () => {
  it("clears the shell line before typing the launch command", async () => {
    const host = buildCaptainRestartHost({ cliBin: "x", captainSocket: () => undefined });
    await host.typeLine({ workspaceId: "workspace:1", surfaceId: "surface:2" }, "cd /p && claude");
    expect(calls).toEqual(["key ctrl+u", "line cd /p && claude"]);
  });
});

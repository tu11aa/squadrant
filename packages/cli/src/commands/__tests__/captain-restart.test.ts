// #1179: `squadrant captain restart` is a daemon request now (no detached helper, no lock file).
import { describe, it, expect, vi } from "vitest";

vi.mock("@squadrant/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@squadrant/shared")>();
  return { ...actual, loadConfig: () => ({ projects: { demo: { path: "/p", captainName: "demo-captain" } }, defaults: {} }) };
});

import { runCaptainRestart, restartResultLine } from "../captain.js";

describe("captain restart (#1179)", () => {
  it("asks the daemon for a quick restart by default, --fresh for the whole workspace", async () => {
    const call = vi.fn(async () => ({ status: "queued", mode: "quick" }));
    await runCaptainRestart("demo", {}, call);
    expect(call).toHaveBeenCalledWith({ kind: "captain-restart", project: "demo", fresh: false, focus: false, timeoutMs: undefined });
    await runCaptainRestart("demo", { fresh: true, focus: true, timeoutMs: "5000" }, call);
    expect(call).toHaveBeenLastCalledWith({ kind: "captain-restart", project: "demo", fresh: true, focus: true, timeoutMs: 5000 });
  });

  it("refuses an unknown project without calling the daemon", async () => {
    const call = vi.fn();
    await expect(runCaptainRestart("nope", {}, call)).rejects.toThrow(/not found/);
    expect(call).not.toHaveBeenCalled();
  });

  it("says what each mode does, and when one is already in progress", () => {
    expect(restartResultLine("demo", { status: "queued", mode: "quick" })).toMatch(/only the captain .* crews and other tabs keep running/);
    expect(restartResultLine("demo", { status: "queued", mode: "fresh", note: "no stop adapter for opencode — falling back to a fresh (whole-workspace) restart" })).toMatch(/closes the captain workspace.*no stop adapter/);
    expect(restartResultLine("demo", { status: "pending", mode: "quick", phase: "stopping" })).toMatch(/already in progress \(stopping\)/);
  });
});

import { describe, it, expect } from "vitest";
import { isDaemonCachedKey } from "../daemon-keys.js";

describe("isDaemonCachedKey", () => {
  it("flags daemon-cached keys", () => {
    for (const k of [
      "telegram.remoteControl",
      "telegram.notify.crew",
      "defaults.taskTimeoutMs",
      "defaults.cmuxEventsBridge",
      "defaults.router",
      "defaults.router.baseUrl",
      "projects.brove",
      "status.enabled",
      "status.stableAwakeMs",
    ]) {
      expect(isDaemonCachedKey(k), k).toBe(true);
    }
  });

  it("status.lidGuard is read live: no daemon restart", () => {
    for (const k of ["status.lidGuard", "status.lidGuard.enabled", "status.lidGuard.allowPatterns"]) expect(isDaemonCachedKey(k), k).toBe(false);
  });

  it("treats defaults.router as daemon-cached (config set restarts the daemon)", () => {
    expect(isDaemonCachedKey("defaults.router")).toBe(true);
    expect(isDaemonCachedKey("defaults.router.baseUrl")).toBe(true);
  });

  it("ignores fresh-read keys", () => {
    for (const k of [
      "defaults.effort",
      "defaults.crewRouting.rules",
      "models.crew",
    ]) {
      expect(isDaemonCachedKey(k), k).toBe(false);
    }
  });
});

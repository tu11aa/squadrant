import { afterEach, describe, expect, it } from "vitest";
import { isolatedSessionEnvPrefix } from "../state-paths.js";

describe("isolatedSessionEnvPrefix", () => {
  const saved = { c: process.env.SQUADRANT_CONFIG, w: process.env.SQUADRANT_WORKSPACE_DIR };
  afterEach(() => {
    for (const [k, v] of [["SQUADRANT_CONFIG", saved.c], ["SQUADRANT_WORKSPACE_DIR", saved.w]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it("is empty for the default config", () => {
    delete process.env.SQUADRANT_CONFIG;
    process.env.SQUADRANT_WORKSPACE_DIR = "/tmp/x/workspace";
    expect(isolatedSessionEnvPrefix()).toBe("");
  });

  it("carries the workspace dir of an isolated daemon so session hooks do not write the real one", () => {
    process.env.SQUADRANT_CONFIG = "/tmp/sqdev-x/config.json";
    process.env.SQUADRANT_WORKSPACE_DIR = "/tmp/sqdev-x/workspace";
    const p = isolatedSessionEnvPrefix();
    expect(p).toContain("SQUADRANT_CONFIG='/tmp/sqdev-x/config.json'");
    expect(p).toContain("SQUADRANT_WORKSPACE_DIR='/tmp/sqdev-x/workspace'");
  });

  it("omits the workspace dir when none is set", () => {
    process.env.SQUADRANT_CONFIG = "/tmp/sqdev-x/config.json";
    delete process.env.SQUADRANT_WORKSPACE_DIR;
    expect(isolatedSessionEnvPrefix()).not.toContain("SQUADRANT_WORKSPACE_DIR");
  });
});

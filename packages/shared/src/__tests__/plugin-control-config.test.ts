import { describe, it, expect, afterEach } from "vitest";
import { resolvePluginControlMode } from "../config.js";
import { pluginControlSocketPath } from "../lib/state-paths.js";

describe("resolvePluginControlMode (#1245)", () => {
  it("is on when unset or invalid", () => {
    expect(resolvePluginControlMode(undefined)).toBe("on");
    expect(resolvePluginControlMode({})).toBe("on");
    expect(resolvePluginControlMode({ pluginControl: "bogus" })).toBe("on");
  });

  it("honours off and on", () => {
    expect(resolvePluginControlMode({ pluginControl: "off" })).toBe("off");
    expect(resolvePluginControlMode({ pluginControl: "on" })).toBe("on");
  });
});

describe("pluginControlSocketPath (#1245)", () => {
  it("takes an explicit root", () => {
    expect(pluginControlSocketPath("/r")).toBe("/r/plugin-control/control.sock");
  });

  const prev = process.env.SQUADRANT_STATE_DIR;
  afterEach(() => {
    if (prev === undefined) delete process.env.SQUADRANT_STATE_DIR;
    else process.env.SQUADRANT_STATE_DIR = prev;
  });

  it("lives under stateRoot()", () => {
    process.env.SQUADRANT_STATE_DIR = "/x";
    expect(pluginControlSocketPath()).toBe("/x/plugin-control/control.sock");
  });
});

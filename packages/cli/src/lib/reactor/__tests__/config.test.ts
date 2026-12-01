import { describe, it, expect } from "vitest";
import type { SquadrantConfig } from "@squadrant/shared";
import { reactorIntervalMs, reactorEnabledFor, projectTopics } from "../config.js";

const cfg = (c: Record<string, unknown>) => c as unknown as SquadrantConfig;

describe("reactorIntervalMs", () => {
  it("defaults to 120000", () => expect(reactorIntervalMs(cfg({}))).toBe(120000));
  it("reads reactor.intervalMs", () => expect(reactorIntervalMs(cfg({ reactor: { intervalMs: 300000 } }))).toBe(300000));
  it("falls back to legacy githubReactor", () =>
    expect(reactorIntervalMs(cfg({ githubReactor: { intervalMs: 300000 } }))).toBe(300000));
  it("clamps to 30000", () => expect(reactorIntervalMs(cfg({ reactor: { intervalMs: 1000 } }))).toBe(30000));
});

describe("reactorEnabledFor", () => {
  it("is false when everything is absent", () => expect(reactorEnabledFor(cfg({}), {})).toBe(false));
  it("honours legacy githubReactor.enabled", () =>
    expect(reactorEnabledFor(cfg({ githubReactor: { enabled: true } }), {})).toBe(true));
  it("project override beats global", () =>
    expect(reactorEnabledFor(cfg({ reactor: { enabled: true } }), { reactor: { enabled: false } })).toBe(false));
  it("project can enable when global is absent", () =>
    expect(reactorEnabledFor(cfg({}), { reactor: { enabled: true } })).toBe(true));
});

describe("projectTopics", () => {
  const o = { reactor: { subscribe: { github: ["acme/core", "acme/app"] } } };
  it("puts own topic first and dedupes", () =>
    expect(projectTopics("github", "acme/app", o)).toEqual(["acme/app", "acme/core"]));
  it("works without an own topic", () =>
    expect(projectTopics("github", undefined, { reactor: { subscribe: { github: ["acme/core"] } } })).toEqual(["acme/core"]));
  it("does not prepend own topic for other sources", () => expect(projectTopics("clickup", "acme/app", o)).toEqual([]));
});

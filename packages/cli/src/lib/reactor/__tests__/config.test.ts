import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it, expect } from "vitest";
import type { SquadrantConfig } from "@squadrant/shared";
import { reactorIntervalMs, reactorEnabledFor, projectTopics, loadReactorOverride } from "../config.js";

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
  it("lowercases topics, so case variants are one topic", () =>
    expect(projectTopics("github", "Acme/Core", { reactor: { subscribe: { github: ["acme/core", "ACME/App"] } } })).toEqual([
      "acme/core",
      "acme/app",
    ]));
  it("ignores a subscribe value that is not an array, and non-string entries", () => {
    const bad = (v: unknown) => ({ reactor: { subscribe: { github: v } } }) as never;
    expect(projectTopics("github", undefined, bad("acme/core"))).toEqual([]);
    expect(projectTopics("github", undefined, bad({ x: "acme/core" }))).toEqual([]);
    expect(projectTopics("github", "acme/app", bad([1, "acme/x", null]))).toEqual(["acme/app", "acme/x"]);
  });
});

describe("loadReactorOverride", () => {
  it("reads projects/<name>.json: missing is {}, unparseable is invalid", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "reactor-cfg-"));
    try {
      expect(await loadReactorOverride("p", root)).toEqual({});
      await fs.mkdir(path.join(root, "projects"));
      await fs.writeFile(path.join(root, "projects", "p.json"), '{ "reactor": { "enabled": true } }');
      expect(await loadReactorOverride("p", root)).toEqual({ reactor: { enabled: true } });
      await fs.writeFile(path.join(root, "projects", "p.json"), '{ "reactor": { "enabled": true }, }');
      expect(await loadReactorOverride("p", root)).toBe("invalid");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("treats a non-object value or an unreadable file as invalid, never as {}", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "reactor-cfg-"));
    try {
      await fs.mkdir(path.join(root, "projects"));
      for (const text of ["null", "[]", '"x"', "1", "true"]) {
        await fs.writeFile(path.join(root, "projects", "p.json"), text);
        expect(await loadReactorOverride("p", root)).toBe("invalid");
      }
      await fs.rm(path.join(root, "projects", "p.json"));
      await fs.mkdir(path.join(root, "projects", "p.json")); // EISDIR: unreadable, not missing
      expect(await loadReactorOverride("p", root)).toBe("invalid");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

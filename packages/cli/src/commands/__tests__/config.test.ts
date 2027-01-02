import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runConfigCheck, runConfigGet, runConfigSet, runConfigSetAction } from "../config.js";
import { getDefaultConfig } from "@squadrant/shared";

const __thisDir = dirname(fileURLToPath(import.meta.url));
// Built CLI lives at <repo>/dist/index.js — five levels up from packages/cli/src/commands/__tests__/
const DIST_CLI = join(__thisDir, "..", "..", "..", "..", "..", "dist", "index.js");

let dir: string;
let cfgPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadrant-cfg-"));
  cfgPath = path.join(dir, "config.json");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function writeUser(over: (c: ReturnType<typeof getDefaultConfig>) => void) {
  const c = getDefaultConfig();
  over(c);
  fs.writeFileSync(cfgPath, JSON.stringify(c, null, 2));
}

describe("runConfigCheck", () => {
  it("reports drift without mutating when no flags given", () => {
    writeUser((c) => { delete (c.defaults as any).worktreeDir; });
    const res = runConfigCheck({ configPath: cfgPath, pkgVersion: "0.5.3", fix: false, accept: false });
    expect(res.items.some((i) => i.path === "defaults.worktreeDir" && i.kind === "missing")).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(onDisk.defaults.worktreeDir).toBeUndefined();
  });

  it("--fix applies safe items, writes config, and stamps when clean", () => {
    writeUser((c) => { delete (c.defaults as any).worktreeDir; });
    const res = runConfigCheck({ configPath: cfgPath, pkgVersion: "0.5.3", fix: true, accept: false });
    expect(res.applied).toContain("defaults.worktreeDir");
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(onDisk.defaults.worktreeDir).toBe(getDefaultConfig().defaults.worktreeDir);
    expect(onDisk._squadrantVersion).toBe("0.5.3");
  });

  it("--fix does NOT stamp when advisory/invalid drift remains", () => {
    writeUser((c) => { (c.defaults.roles as any).crew = { agent: "claude", model: "opus" }; });
    const res = runConfigCheck({ configPath: cfgPath, pkgVersion: "0.5.3", fix: true, accept: false });
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(onDisk._squadrantVersion).toBeUndefined();
    expect(res.remaining.some((i) => i.kind === "changed-default")).toBe(true);
  });

  it("--accept stamps without changing config", () => {
    writeUser((c) => { (c.defaults.roles as any).crew = { agent: "claude", model: "opus" }; });
    runConfigCheck({ configPath: cfgPath, pkgVersion: "0.5.3", fix: false, accept: true });
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(onDisk._squadrantVersion).toBe("0.5.3");
    expect(onDisk.defaults.roles.crew.model).toBe("opus");
  });

  it.each([
    { name: "no flags", fix: false, accept: false },
    { name: "--fix", fix: true, accept: false },
    { name: "--accept", fix: false, accept: true },
  ])("does not write a config that is in sync and already stamped ($name, #1280)", ({ fix, accept }) => {
    writeUser((c) => { c._squadrantVersion = "0.5.3"; });
    const old = new Date("2020-01-01T00:00:00Z");
    fs.utimesSync(cfgPath, old, old);
    const before = fs.readFileSync(cfgPath, "utf-8");
    const res = runConfigCheck({ configPath: cfgPath, pkgVersion: "0.5.3", fix, accept });
    expect(res.stamped).toBe(true);
    expect(fs.statSync(cfgPath).mtimeMs).toBe(old.getTime());
    expect(fs.readFileSync(cfgPath, "utf-8")).toBe(before);
  });

  it("stamps a config that is in sync once after an upgrade (#1280)", () => {
    writeUser((c) => { c._squadrantVersion = "0.5.2"; });
    runConfigCheck({ configPath: cfgPath, pkgVersion: "0.5.3", fix: false, accept: false });
    expect(JSON.parse(fs.readFileSync(cfgPath, "utf-8"))._squadrantVersion).toBe("0.5.3");
  });
});

describe("runConfigGet / runConfigSet (dotted path)", () => {
  it("reads a nested value by dotted key", () => {
    writeUser((c) => { c.defaults.effort = "low"; });
    expect(runConfigGet("defaults.effort", cfgPath)).toBe("low");
  });

  it("throws on an unknown key", () => {
    writeUser(() => {});
    expect(() => runConfigGet("defaults.nope.deep", cfgPath)).toThrow();
  });

  it("sets a nested string value and persists it", () => {
    writeUser(() => {});
    runConfigSet("defaults.effort", "max", cfgPath);
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(onDisk.defaults.effort).toBe("max");
  });

  it("parses JSON-looking values (numbers/bools) but keeps bare strings", () => {
    writeUser(() => {});
    runConfigSet("defaults.maxCrew", "9", cfgPath);
    runConfigSet("defaults.effort", "balance", cfgPath);
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(onDisk.defaults.maxCrew).toBe(9);
    expect(onDisk.defaults.effort).toBe("balance");
  });
});

// ── daemon auto-restart on config set ────────────────────────────────────────

describe("runConfigSet — string fields and validation (#1149)", () => {
  it("keeps a numeric-looking value as a string on an env map and passes config check", () => {
    writeUser(() => {});
    runConfigSet("defaults.roles.captain.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE", "0", cfgPath);
    runConfigSet("defaults.claudeEnv.CLAUDE_AFK_TIMEOUT_MS", "240000", cfgPath);
    const c = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(c.defaults.roles.captain.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe("0");
    expect(c.defaults.claudeEnv.CLAUDE_AFK_TIMEOUT_MS).toBe("240000");
    const res = runConfigCheck({ configPath: cfgPath, pkgVersion: "0.5.3", fix: false, accept: false });
    expect(res.items.filter((i) => i.kind === "invalid")).toEqual([]);
  });

  it("still accepts the quoted '\"0\"' workaround", () => {
    writeUser(() => {});
    runConfigSet("defaults.roles.captain.env.X", '"0"', cfgPath);
    expect(runConfigGet("defaults.roles.captain.env.X", cfgPath)).toBe("0");
  });

  it("refuses an invalid value and leaves the file unchanged", () => {
    writeUser(() => {});
    const before = fs.readFileSync(cfgPath, "utf-8");
    expect(() => runConfigSet("defaults.roles.captain.env.SQUADRANT_X", "1", cfgPath)).toThrow(/squadrant-owned/);
    expect(() => runConfigSet("defaults.roles.captain.env", "5", cfgPath)).toThrow(/env must be an object/);
    expect(fs.readFileSync(cfgPath, "utf-8")).toBe(before);
  });

  it("number fields still parse as numbers", () => {
    writeUser(() => {});
    runConfigSet("defaults.maxCrew", "9", cfgPath);
    expect(runConfigGet("defaults.maxCrew", cfgPath)).toBe(9);
  });
});

describe("runConfigSetAction — daemon restart gating", () => {
  it("does NOT call restart for a non-daemon-cached key (defaults.effort)", async () => {
    writeUser(() => {});
    const spy = vi.fn().mockReturnValue("skipped-opt-out");
    await runConfigSetAction({ key: "defaults.effort", value: "low", doRestart: spy, configPath: cfgPath });
    expect(spy).not.toHaveBeenCalled();
  });

  it("DOES call restart for a daemon-cached key (telegram.notify.crew)", async () => {
    writeUser((c) => { (c as any).telegram = { botToken: "t", supergroupId: -1, notify: { crew: "all" } }; });
    const spy = vi.fn().mockReturnValue("restarted");
    await runConfigSetAction({ key: "telegram.notify.crew", value: "none", doRestart: spy, configPath: cfgPath });
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0][0]).toMatchObject({ reason: expect.stringContaining("telegram.notify.crew") });
  });

  it("noRestart suppresses the restart call via noRestart flag passed through", async () => {
    writeUser((c) => { (c as any).telegram = { botToken: "t", supergroupId: -1, notify: { crew: "all" } }; });
    const spy = vi.fn().mockReturnValue("skipped-opt-out");
    await runConfigSetAction({ key: "telegram.notify.crew", value: "none", noRestart: true, doRestart: spy, configPath: cfgPath });
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0][0]).toMatchObject({ noRestart: true });
  });

  it("#1224: restarts (not live-reloads) for a delivery.* key — the delivery loop reads it once at boot", async () => {
    writeUser(() => {});
    const spy = vi.fn().mockReturnValue("restarted");
    await runConfigSetAction({ key: "delivery.reofferAfterMs", value: "20000", doRestart: spy, configPath: cfgPath });
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0][0]).toMatchObject({ reason: expect.stringContaining("delivery.reofferAfterMs"), liveReloadable: false });
  });

  it("marks projects.* keys live-reloadable and telegram.* keys not", async () => {
    writeUser(() => {});
    const spy = vi.fn().mockReturnValue("reloaded");
    await runConfigSetAction({ key: "projects.demo.captainName", value: "x", doRestart: spy, configPath: cfgPath });
    expect(spy.mock.calls[0][0]).toMatchObject({ liveReloadable: true });
    spy.mockClear();
    await runConfigSetAction({ key: "telegram.notify.crew", value: "none", doRestart: spy, configPath: cfgPath });
    expect(spy.mock.calls[0][0]).toMatchObject({ liveReloadable: false });
  });
});

// #363: readPkgVersion() used "../../package.json" relative to import.meta.url
// which overshoots to the parent of the repo root when bundled in dist/index.js.
// Fixed to "../package.json" (one level up from dist/, landing on repo root).
// This test runs the built CLI from /tmp to confirm no ENOENT (#363 regression).
describe("readPkgVersion (bundled path, #363)", () => {
  it.skipIf(!fs.existsSync(DIST_CLI))("config check does not ENOENT when invoked from outside the repo", () => {
    const result = spawnSync("node", [DIST_CLI, "config", "check"], {
      cwd: os.tmpdir(),
      encoding: "utf-8",
      timeout: 15_000,
      // HOME: the CLI syncs its runtime copy into ~/.config/squadrant on startup — never the operator's.
      env: { ...process.env, HOME: dir, SQUADRANT_CONFIG: undefined, SQUADRANT_DAEMON_SKIP: "1" },
    });
    expect(result.stderr ?? "").not.toMatch(/ENOENT/);
    expect(result.error).toBeUndefined();
  });
});

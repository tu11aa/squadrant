import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceTick, maybeSpawnWorkspaceReconcile, RECONCILE_EVERY_MS, runWorkspaceReconcile } from "../workspace-tick.js";

const HOUR = 3_600_000, NOW = 1_800_000_000_000;
const deps = (lastRun: () => number | null, exists = true) => ({ now: () => NOW, catalogExists: () => exists, lastRun: vi.fn(lastRun), spawn: vi.fn(), log: vi.fn() });

describe("maybeSpawnWorkspaceReconcile", () => {
  it.each([["never ran", null, true], ["25 h ago", NOW - 25 * HOUR, true], ["23 h ago", NOW - 23 * HOUR, false], ["exactly a day ago", NOW - RECONCILE_EVERY_MS, false]])("%s", (_n, last, runs) => {
    const d = deps(() => last);
    expect(maybeSpawnWorkspaceReconcile(d)).toBe(runs);
    expect(d.spawn).toHaveBeenCalledTimes(runs ? 1 : 0);
  });

  it("without a catalog it does nothing: only the operator's first scan starts one", () => {
    const d = deps(() => null, false);
    expect(maybeSpawnWorkspaceReconcile(d)).toBe(false);
    expect(d.lastRun).not.toHaveBeenCalled();
    expect(d.spawn).not.toHaveBeenCalled();
  });

  it("a failure is logged, never thrown", () => {
    const d = deps(() => { throw new Error("locked"); });
    expect(maybeSpawnWorkspaceReconcile(d)).toBe(false);
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining("locked"));
    expect(d.spawn).not.toHaveBeenCalled();
  });

  it("the daemon logs a catalog it cannot open once, not on every tick", () => {
    const root = mkdtempSync(join(tmpdir(), "sq-tick-"));
    vi.stubEnv("SQUADRANT_WORKSPACE_DIR", root);
    mkdirSync(join(root, ".catalog", "catalog.db"), { recursive: true }); // there, but it can never be opened
    const log = vi.fn(), tick = createWorkspaceTick("unused", log);
    tick(); tick(); tick();
    expect(log).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true }); // the directory this test made just above
  });

  it("the daemon runs it on the 60 s tick", () => {
    const daemon = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "squadrantd.ts"), "utf-8");
    expect(daemon.slice(daemon.indexOf("knowledgeTick: async"))).toContain("workspaceTick()");
  });
});

describe("runWorkspaceReconcile", () => {
  it("runs the command in a child, recorded as the dashboard, and rejects with its last line when it fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "sq-child-"));
    const cli = join(root, "cli.cjs");
    writeFileSync(cli, `const a = process.argv.slice(2).join(" ");
      if (a !== "workspace reconcile --by dashboard") { console.error(a); process.exit(1); }`);
    await expect(runWorkspaceReconcile(cli)).resolves.toBeUndefined();
    writeFileSync(cli, `console.error("a warning\\ndatabase is locked"); process.exit(1);`);
    await expect(runWorkspaceReconcile(cli)).rejects.toThrow(/^database is locked$/);
    rmSync(root, { recursive: true, force: true }); // the directory this test made just above
  });
});

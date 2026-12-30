import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { _resetReportCapForTest, patrolInbox, stateRoot, type FaultEntry } from "@squadrant/shared";
import { stagedPackage, versionIn } from "../../lib/swap-install.js";
import { updateAndTell, type UpdateDeps } from "../update.js";

const COMMIT = "4f74d16fb23c5a0d0e1f2a3b4c5d6e7f80910111", NEW = "1.0.0-dev.g4f74d16f";
let root: string, pkgRoot: string;
beforeEach(() => {
  _resetReportCapForTest();
  fs.rmSync(patrolInbox(), { recursive: true, force: true });
  root = fs.mkdtempSync(path.join(os.tmpdir(), "update-faults-"));
  vi.stubEnv("SQUADRANT_CONFIG", path.join(root, "config.json"));
  pkgRoot = path.join(root, "lib", "node_modules", "squadrant");
  put(pkgRoot, "0.9.0");
});
afterEach(() => { vi.unstubAllEnvs(); });

const put = (dir: string, version: string) => {
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(dir, "dist", "squadrantd.js"), "the same daemon");
};
const told = () => (fs.existsSync(patrolInbox()) ? fs.readdirSync(patrolInbox()).map((f) => JSON.parse(fs.readFileSync(path.join(patrolInbox(), f), "utf-8")) as FaultEntry) : []);
/** The new build is installed and does not run. */
const deps = (newest: () => string = () => COMMIT): UpdateDeps => ({
  modulePath: path.join(pkgRoot, "dist", "index.js"), current: "0.9.0", manager: "npm", fetchRelease: async () => null, health: async () => [],
  exec: () => { throw new Error("SyntaxError"); }, sleep: async () => {}, now: Date.now, out: () => {}, err: () => {},
  develop: { newest, build: () => NEW, tarball: (v) => v, packInstalled: (v) => v, stage: (v) => put(stagedPackage(pkgRoot), v) },
  swap: { pkgRoot, stateRoot: stateRoot(), quiet: async () => ({ crews: [], steps: [] }), restart: () => {}, notify: () => {}, on: () => true },
});

it("a look at develop that fails is a fault only when there is a network", async () => {
  const away = () => { throw new Error("exit 128"); };
  expect(await updateAndTell({ develop: true }, deps(away), async () => false)).toBe(1);
  expect(told()).toEqual([]);
  await updateAndTell({ develop: true }, deps(away), async () => true);
  expect(told()).toMatchObject([{ what: "the newest develop could not be looked up", outside: true }]);
});

it("a build that was taken back is one fault with both versions, also without a network", async () => {
  expect(await updateAndTell({ develop: true }, deps(), async () => false)).toBe(1);
  expect(versionIn(pkgRoot)).toBe("0.9.0");
  expect(told()).toHaveLength(1);
  expect(told()[0]).toMatchObject({ area: "update", what: "an update was taken back: it does not run", first: true, error: { message: `it does not run: SyntaxError. ${NEW} was installed, 0.9.0 is back` } });
  expect(told()[0].outside).toBeUndefined();
});

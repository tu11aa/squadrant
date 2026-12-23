import { writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stateRoot } from "../packages/shared/src/lib/state-paths.js";
import { violations } from "./guard-real-home.js";

// The parent dir does not exist, so nothing is created even if the guard is broken.
const inReal = (...p: string[]) => path.join(os.userInfo().homedir, ...p, "__guard-test__", "x");

describe("guard: real operator folders (#1295)", () => {
  it("refuses a write into each of the three folders", async () => {
    for (const dir of [[".local", "state", "squadrant"], [".config", "squadrant"], ["squadrant"]]) {
      expect(() => writeFileSync(inReal(...dir), "")).toThrow(/real operator folder/);
    }
    await expect(async () => writeFile(inReal("squadrant"), "")).rejects.toThrow(/real operator folder/);
    expect(violations.splice(0)).toHaveLength(4);
  });

  it("keeps the home fallback in a temp dir when the override is unset", () => {
    const prev = process.env.SQUADRANT_STATE_DIR;
    delete process.env.SQUADRANT_STATE_DIR;
    try {
      expect(stateRoot().startsWith(os.tmpdir())).toBe(true);
    } finally {
      process.env.SQUADRANT_STATE_DIR = prev;
    }
  });
});

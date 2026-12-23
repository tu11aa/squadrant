import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDefaultConfig, saveConfig } from "@squadrant/shared";
import { loadConfigOrLastGood } from "../daemon-config.js";

describe("loadConfigOrLastGood", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "sq-cfg-")); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

  it("serves the last good config, never writing, while the file is broken", () => {
    const file = path.join(dir, "config.json");
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const good = getDefaultConfig();
    good.hubVault = "/hub/kept";
    saveConfig(good, file);
    expect(loadConfigOrLastGood(file).hubVault).toBe("/hub/kept");
    fs.writeFileSync(file, "{ broken");
    expect(loadConfigOrLastGood(file).hubVault).toBe("/hub/kept");
    expect(loadConfigOrLastGood(file).hubVault).toBe("/hub/kept");
    expect(err).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(file, "utf-8")).toBe("{ broken");
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as shared from "../index.js";

// An unreadable config must never read as "no projects" and then be saved over.
describe("config persistence", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sq-cfg-"));
    file = path.join(dir, "config.json");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("returns defaults only when the file does not exist", () => {
    expect(shared.loadConfig(file).projects).toEqual({});
  });

  // A hand-written config may hold only what its author cares about.
  it.each(["defaults", "projects", "hubVault", "commandName"] as const)("fills a missing %s in memory, keeps the rest and writes nothing", (section) => {
    const body = { ...shared.getDefaultConfig(), projects: { a: { path: "/a", captainName: "a-captain" } } } as Record<string, unknown>;
    delete body[section];
    const text = JSON.stringify(body);
    fs.writeFileSync(file, text);
    const config = shared.loadConfig(file);
    expect(config[section]).toEqual(section === "projects" ? {} : shared.getDefaultConfig()[section]);
    if (section !== "projects") expect(config.projects.a?.captainName).toBe("a-captain");
    expect(fs.readFileSync(file, "utf-8")).toBe(text);
  });

  it("throws a typed error naming the path for a file it cannot parse", () => {
    fs.writeFileSync(file, '{"projects": {"a":');
    expect(() => shared.loadConfig(file)).toThrow(shared.ConfigUnreadableError);
    expect(() => shared.loadConfig(file)).toThrow(file);
  });

  it("throws for a file it cannot read", () => {
    fs.mkdirSync(file); // EISDIR
    expect(() => shared.loadConfig(file)).toThrow(shared.ConfigUnreadableError);
  });

  it("refuses to save over a file it cannot parse", () => {
    fs.writeFileSync(file, "{ broken");
    expect(() => shared.saveConfig(shared.getDefaultConfig(), file)).toThrow(shared.ConfigUnreadableError);
    expect(fs.readFileSync(file, "utf-8")).toBe("{ broken");
  });

  it("writes by rename, keeping the file mode and a symlink", () => {
    const real = path.join(dir, "real.json");
    fs.writeFileSync(real, "{}", { mode: 0o400 });
    fs.symlinkSync("real.json", file);
    const before = fs.statSync(real).ino;
    shared.writeFileAtomicSync(file, "new");
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, "utf-8")).toBe("new");
    expect(fs.statSync(real).ino).not.toBe(before);
    expect(fs.statSync(real).mode & 0o777).toBe(0o400);
    expect(fs.readdirSync(dir).sort()).toEqual(["config.json", "real.json"]);
  });
});

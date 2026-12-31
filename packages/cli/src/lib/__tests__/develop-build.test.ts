import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevelopBuilder, developVersion, type BuildExec } from "../develop-build.js";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VERSION = "0.49.0-dev.g01234567";

describe("develop build", () => {
  let root: string;
  let ran: { argv: string[]; cwd?: string; env?: Record<string, string> }[];
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "develop-build-")); ran = []; });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** Stands in for git, pnpm and npm: a checkout brings package.json, a pack writes the tarball. */
  const exec = (fail?: string): BuildExec => (argv, o = {}) => {
    ran.push({ argv, ...o });
    const line = argv.join(" ");
    if (fail && line.includes(fail)) throw new Error(`failed: ${fail}`);
    if (line.includes("ls-remote")) return `${COMMIT}\trefs/heads/develop\n`;
    if (line.includes("checkout")) writeFileSync(join(o.cwd!, "package.json"), JSON.stringify({ name: "squadrant", version: "0.49.0" }));
    if (argv[1] === "pack") {
      const { version } = JSON.parse(readFileSync(join(argv[2], "package.json"), "utf-8"));
      writeFileSync(join(argv[argv.indexOf("--pack-destination") + 1], `squadrant-${version}.tgz`), "");
    }
    return "";
  };
  const lines = () => ran.map((r) => r.argv.join(" "));

  it("marks the commit so that the version stays valid, also for a commit of digits only", () => {
    expect(developVersion("0.49.0", COMMIT)).toBe(VERSION);
  });

  it("asks for develop and no other branch", () => {
    expect(createDevelopBuilder({ root, pkgRoot: "/x", exec: exec() }).newest()).toBe(COMMIT);
    expect(lines()[0]).toMatch(/^git ls-remote https:\/\/github\.com\/tu11aa\/squadrant\.git refs\/heads\/develop$/);
  });

  it("builds that commit in its own folder, tries it, then packs it under its own version", () => {
    const b = createDevelopBuilder({ root, pkgRoot: "/x", exec: exec() });
    expect(b.build(COMMIT)).toBe(VERSION);
    expect(existsSync(b.tarball(VERSION))).toBe(true);
    const l = lines();
    const at = (s: string) => l.findIndex((x) => x.includes(s));
    expect(l.some((x) => x.includes(`fetch`) && x.endsWith(COMMIT))).toBe(true);
    expect([at("pnpm install"), at("pnpm build"), at("index.js --help"), at("squadrantd.js --help"), at("npm pack")])
      .toEqual([...[at("pnpm install"), at("pnpm build"), at("index.js --help"), at("squadrantd.js --help"), at("npm pack")]].sort((x, y) => x - y));
    expect(at("pnpm install")).toBeGreaterThan(0);
    for (const r of ran) expect(r.cwd?.startsWith(root) ?? true).toBe(true);
  });

  it("tries the build under an isolated config, so it never writes to the live install", () => {
    createDevelopBuilder({ root, pkgRoot: "/x", exec: exec() }).build(COMMIT);
    const tries = ran.filter((r) => r.argv.includes("--help"));
    expect(tries).toHaveLength(3);
    for (const t of tries) expect(t.env?.SQUADRANT_CONFIG?.startsWith(root)).toBe(true);
  });

  it("makes no tarball when a try fails", () => {
    const b = createDevelopBuilder({ root, pkgRoot: "/x", exec: exec("squadrantd.js --help") });
    expect(() => b.build(COMMIT)).toThrow(/squadrantd/);
    expect(existsSync(b.tarball(VERSION))).toBe(false);
  });

  it("packs the installed copy for going back, and keeps only that one and the new one", () => {
    const pkgRoot = join(root, "installed");
    mkdirSync(pkgRoot);
    writeFileSync(join(pkgRoot, "package.json"), JSON.stringify({ name: "squadrant", version: "0.48.0" }));
    const b = createDevelopBuilder({ root, pkgRoot, exec: exec() });
    mkdirSync(join(root, "builds"), { recursive: true });
    writeFileSync(b.tarball("0.40.0"), "");
    b.build(COMMIT);
    expect(b.packInstalled("0.48.0")).toBe(b.tarball("0.48.0"));
    expect(readdirSync(join(root, "builds")).sort()).toEqual(["squadrant-0.48.0.tgz", `squadrant-${VERSION}.tgz`]);
  });
});

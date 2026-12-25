import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devCaptainName, devConfig } from "../dev.js";
import { ensureClaudeTrust, ensureStateRootTrust, pruneClaudeProjects } from "../../lib/claude-trust.js";

describe("devCaptainName (dev root workspace collision)", () => {
  it("gives two dev roots with the same project name different captain titles", () => {
    expect(devCaptainName("devtest", "/tmp/sqdev-a")).not.toBe(devCaptainName("devtest", "/tmp/sqdev-b"));
  });
  it("is stable per root and never equals the production title", () => {
    expect(devCaptainName("devtest", "/tmp/sqdev-a")).toBe(devCaptainName("devtest", "/tmp/sqdev-a/"));
    expect(devCaptainName("devtest", "/tmp/sqdev-a")).not.toBe("⚓ devtest-captain");
  });
});

describe("devConfig (#1314)", () => {
  it("points nothing at the real files, and keeps what was switched on when `dev up` runs again", () => {
    const root = mkdtempSync(join(tmpdir(), "devcfg-"));
    const first = devConfig(root, "shop");
    expect(first.metrics.path).toBe(join(root, "metrics.json"));
    first.projects.shop.commander = true;
    writeFileSync(join(root, "config.json"), JSON.stringify(first));
    const again = devConfig(root, "other");
    expect(again.projects.shop).toEqual(first.projects.shop);
    expect(Object.keys(again.projects)).toEqual(["shop", "other"]);
  });
});

describe("pruneClaudeProjects (#1046 dev down)", () => {
  const setup = (data: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "claude-json-"));
    const file = join(dir, ".claude.json");
    writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
    return { dir, file };
  };

  it("removes only the projects under the dev root and keeps every other key", () => {
    const { dir, file } = setup({
      theme: "dark",
      projects: {
        "/tmp/sqdev": { a: 1 },
        "/tmp/sqdev/devtest": { hasTrustDialogAccepted: true },
        "/tmp/sqdev-other/x": { keep: true },
        "/Users/me/real": { keep: true },
      },
    });
    expect(pruneClaudeProjects(["/tmp/sqdev"], file)).toBe(2);
    const out = JSON.parse(readFileSync(file, "utf8"));
    expect(out.theme).toBe("dark");
    expect(Object.keys(out.projects).sort()).toEqual(["/Users/me/real", "/tmp/sqdev-other/x"]);
    expect(readdirSync(dir)).toEqual([".claude.json"]); // no temp file left behind
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("matches the resolved spelling too, and leaves the file untouched when nothing matches", () => {
    const { file } = setup({ projects: { "/private/tmp/sqdev/devtest": {} } });
    expect(pruneClaudeProjects(["/tmp/sqdev", "/private/tmp/sqdev"], file)).toBe(1);
    const before = readFileSync(file, "utf8");
    expect(pruneClaudeProjects(["/tmp/sqdev"], file)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("is a no-op when ~/.claude.json is missing or unparseable", () => {
    const { dir, file } = setup({});
    expect(pruneClaudeProjects(["/tmp/x"], join(dir, "nope.json"))).toBe(0);
    writeFileSync(file, "{not json");
    expect(pruneClaudeProjects(["/tmp/x"], file)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("{not json");
  });
});

describe("ensureClaudeTrust (#1090 dev up / launch)", () => {
  const setup = (data: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "claude-json-"));
    const file = join(dir, ".claude.json");
    writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
    return { dir, file };
  };

  it("adds hasTrustDialogAccepted for both spellings, keeps every other key, and prune removes exactly them", () => {
    const { dir, file } = setup({ theme: "dark", projects: { "/Users/me/real": { keep: true } } });
    expect(ensureClaudeTrust(["/var/x/devtest", "/private/var/x/devtest"], file)).toBe(2);
    const out = JSON.parse(readFileSync(file, "utf8"));
    expect(out.theme).toBe("dark");
    expect(out.projects["/var/x/devtest"].hasTrustDialogAccepted).toBe(true);
    expect(out.projects["/private/var/x/devtest"].hasTrustDialogAccepted).toBe(true);
    expect(readdirSync(dir)).toEqual([".claude.json"]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(pruneClaudeProjects(["/var/x", "/private/var/x"], file)).toBe(2);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).projects)).toEqual(["/Users/me/real"]);
  });

  it("flips an existing untrusted entry without dropping its fields, and is a no-op when already trusted", () => {
    const { file } = setup({ projects: { "/p": { hasTrustDialogAccepted: false, allowedTools: ["a"] } } });
    expect(ensureClaudeTrust(["/p"], file)).toBe(1);
    expect(JSON.parse(readFileSync(file, "utf8")).projects["/p"]).toEqual({ hasTrustDialogAccepted: true, allowedTools: ["a"] });
    const before = readFileSync(file, "utf8");
    expect(ensureClaudeTrust(["/p"], file)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("creates the projects map when absent, and leaves a missing or unparseable file alone", () => {
    const { dir, file } = setup({ theme: "dark" });
    expect(ensureClaudeTrust(["/p"], file)).toBe(1);
    expect(JSON.parse(readFileSync(file, "utf8")).projects["/p"].hasTrustDialogAccepted).toBe(true);
    expect(ensureClaudeTrust(["/p"], join(dir, "nope.json"))).toBe(0);
    writeFileSync(file, "{not json");
    expect(ensureClaudeTrust(["/p"], file)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("{not json");
  });
});

describe("ensureStateRootTrust (#1138 crew brief folder)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("trusts the state root once so every per-task brief folder under it inherits it", () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-json-"));
    const file = join(dir, ".claude.json");
    writeFileSync(file, JSON.stringify({ theme: "dark", projects: { "/keep": { a: 1 } } }), { mode: 0o600 });
    const state = join(dir, "state");
    vi.stubEnv("SQUADRANT_STATE_DIR", state);
    expect(ensureStateRootTrust(file)).toBeGreaterThan(0);
    const out = JSON.parse(readFileSync(file, "utf8"));
    expect(out.theme).toBe("dark");
    expect(out.projects["/keep"]).toEqual({ a: 1 });
    expect(out.projects[state].hasTrustDialogAccepted).toBe(true);
    expect(ensureStateRootTrust(file)).toBe(0);
  });
});

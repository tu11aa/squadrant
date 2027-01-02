import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notAFault } from "@squadrant/patrol";

// The real child process with the real error of Node. A test may cut our time limit short.
const limit = vi.hoisted(() => ({ ms: undefined as number | undefined }));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const execFile = Object.assign((file: string, args: string[], o: object, done: () => void) => real.execFile(file, args, limit.ms ? { ...o, timeout: limit.ms } : o, done), real.execFile);
  return { ...real, execFile };
});
import { newestDevelop } from "../develop-build.js";
import { githubIssues } from "../planner-host.js";

let dir: string;
const fake = (name: string, body: string) => { const file = path.join(dir, name); fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return file; };
const said = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "time-limit-"));
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
});
afterEach(() => { limit.ms = undefined; vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("a call to GitHub that our own time limit ended says so, and is no fault", () => {
  it("git, asked for the newest develop", async () => {
    limit.ms = 300;
    fake("git", "exec sleep 5");
    const text = await said(newestDevelop("https://example.com/a.git"));
    expect(text).toMatch(/^Command failed: git ls-remote https:\/\/example\.com\/a\.git refs\/heads\/develop\noperation timed out after 20 s/);
    expect(notAFault(text)).toBe(true);
  });

  it("git that says no itself keeps its own words", async () => {
    fake("git", "echo 'fatal: Authentication failed' >&2; exit 128");
    const text = await said(newestDevelop("https://example.com/a.git"));
    expect(text).toMatch(/\nfatal: Authentication failed/);
    expect(text).not.toContain("timed out");
    expect(notAFault(text)).toBe(false);
  });

  it("gh, for a ticket, also when it had said something before", async () => {
    limit.ms = 300;
    const gh = fake("gh", "echo 'Creating issue in demo/repo' >&2; exec sleep 5");
    const text = await said(githubIssues(dir, gh).create("t", "b"));
    expect(text).toBe("GitHub did not take it (gh issue create): operation timed out after 60 s");
    expect(notAFault(text)).toBe(true);
  });
});

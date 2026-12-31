import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collect } from "@squadrant/patrol";

// The real child process with the real error of Node. A test may cut our 30 s short.
const limit = vi.hoisted(() => ({ ms: undefined as number | undefined }));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const run = promisify(real.execFile);
  const execFile = Object.assign(() => { throw new Error("only the promise form is used here"); }, {
    [promisify.custom]: (file: string, args: string[], o: object) => run(file, args, limit.ms ? { ...o, timeout: limit.ms } : o),
  });
  return { ...real, execFile };
});
import { createGithubSource, realGh } from "../sources/github.js";

let dir: string;
const fakeGh = (body: string) => fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gh-timeout-"));
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
});
afterEach(() => { limit.ms = undefined; vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });

/** One poll, its log lines as the daemon writes them, and what Patrol takes from them. */
async function faults(): Promise<string[]> {
  const log = path.join(dir, "squadrantd.log");
  fs.writeFileSync(log, "");
  const first = collect({ stateRoot: dir, daemonLog: log, now: 0 });
  const write = (m: string) => fs.appendFileSync(log, `[squadrantd] 2027-01-02T00:00:00.000Z reactor:github: ${m}\n`);
  const r = await createGithubSource(realGh, write).poll({ topics: ["demo/repo"], live: ["demo/repo"], state: null });
  for (const e of r.errors ?? []) write(e.message);
  return collect({ stateRoot: dir, daemonLog: log, cursors: first.cursors, now: 0 }).seen.map((s) => s.entry.what);
}

describe("gh that gives no answer", () => {
  it("is ended by our time limit, says so, and is no fault of squadrant", async () => {
    limit.ms = 300;
    fakeGh("exec sleep 5");
    await expect(realGh.viewer()).rejects.toThrow(/^Command failed: gh api user --jq \.login\noperation timed out after 30 s/);
    expect(await faults()).toEqual([]);
  });

  it("stays a fault when gh itself says no", async () => {
    fakeGh("echo 'gh: Bad credentials (HTTP 401)' >&2; exit 1");
    await expect(realGh.viewer()).rejects.toThrow(/^Command failed: gh api user --jq \.login\ngh: Bad credentials \(HTTP 401\)/);
    expect(await faults()).not.toEqual([]);
  });
});

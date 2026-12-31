import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAliveCheck, githubIssues, runningClaudeSessions, squadrantBuilds } from "../planner-host.js";

it("lists interactive sessions of live processes, and asks ps once for all new ones", () => {
  const dir = mkdtempSync(join(tmpdir(), "sess-"));
  const start = "Wed Dec 23 21:03:37 2026";
  const put = (pid: number, over: object) => writeFileSync(join(dir, `${pid}.json`), JSON.stringify({
    pid, sessionId: `s${pid}`, cwd: "/w/a", procStart: start, version: "2.1.357", kind: "interactive", entrypoint: "cli", status: "idle", statusUpdatedAt: 1, name: "n", ...over }));
  put(process.pid, {});
  put(process.ppid, { procStart: "Mon Dec 21 10:00:00 2026" }); // a leftover file whose pid is now another process
  put(999_999, {}); // dead
  put(1, { entrypoint: "sdk-cli" }); // a program's session, not a person's
  const ps = vi.fn(() => `${process.pid} ${start}\n${process.ppid} ${start}\n`);
  const alive = createAliveCheck(ps);
  for (let i = 0; i < 3; i++) expect(runningClaudeSessions(alive, dir).map((s) => s.sessionId)).toEqual([`s${process.pid}`]);
  expect(ps.mock.calls.map((c) => (c as unknown as [number[]])[0].length)).toEqual([2, 1, 1]); // the wrong one is asked for again
  expect(runningClaudeSessions(alive, join(dir, "none"))).toEqual([]);
});

it("knows what runs here only for squadrant's own repo, and only as an installed build (t57)", () => {
  const version = { running: () => "1.0.0", installed: () => "1.1.0" };
  const repo = (name: string) => { const d = mkdtempSync(join(tmpdir(), "root-")); writeFileSync(join(d, "package.json"), JSON.stringify({ name })); return d; };
  expect(squadrantBuilds(repo("squadrant"), version)).toEqual({ running: "1.0.0", installed: "1.1.0" });
  expect(squadrantBuilds(repo("squadrant"), undefined)).toBeUndefined();
  expect(squadrantBuilds(repo("shop"), version)).toBeUndefined();
  expect(squadrantBuilds("/nowhere", version)).toBeUndefined();
});

describe("tickets through gh (t58)", () => {
  const play = (script: string) => {
    const dir = mkdtempSync(join(tmpdir(), "gh-"));
    const gh = join(dir, "gh");
    writeFileSync(gh, `#!/bin/sh\necho "$@" >> ${dir}/calls\n${script}\n`, { mode: 0o755 });
    return { dir, issues: githubIssues(dir, gh), calls: () => readFileSync(join(dir, "calls"), "utf-8") };
  };
  it("creates one with its text over stdin, and stands without its label", async () => {
    const g = play(`case "$2" in create) cat > ${"$"}(dirname "$0")/body; echo https://github.com/o/r/issues/5;; edit) exit 1;; esac`);
    expect(await g.issues.create("a title", "the body")).toBe("https://github.com/o/r/issues/5");
    expect(readFileSync(join(g.dir, "body"), "utf-8")).toBe("the body");
    expect(g.calls()).not.toContain("the body");
  });
  it("says in words what GitHub did not take, and takes no answer without an address for a ticket", async () => {
    await expect(play("echo 'HTTP 502: bad gateway' >&2; exit 1").issues.create("t", "b")).rejects.toThrow("GitHub did not take it (gh issue create): HTTP 502: bad gateway");
    await expect(play("cat > /dev/null; echo ok").issues.create("t", "b")).rejects.toThrow(/no address/);
  });
});

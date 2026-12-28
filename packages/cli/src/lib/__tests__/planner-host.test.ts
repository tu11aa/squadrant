import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createAliveCheck, runningClaudeSessions, squadrantBuilds } from "../planner-host.js";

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
  const version = { running: "1.0.0", installed: () => "1.1.0" };
  const repo = (name: string) => { const d = mkdtempSync(join(tmpdir(), "root-")); writeFileSync(join(d, "package.json"), JSON.stringify({ name })); return d; };
  expect(squadrantBuilds(repo("squadrant"), version)).toEqual({ running: "1.0.0", installed: "1.1.0" });
  expect(squadrantBuilds(repo("squadrant"), undefined)).toBeUndefined();
  expect(squadrantBuilds(repo("shop"), version)).toBeUndefined();
  expect(squadrantBuilds("/nowhere", version)).toBeUndefined();
});

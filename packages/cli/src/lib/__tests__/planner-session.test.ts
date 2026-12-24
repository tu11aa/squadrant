import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSideRecord, runSideSpawn } from "@squadrant/core";
import { addWorktree, getDefaultConfig, stateRoot, type PlannerTask } from "@squadrant/shared";
import { crewNameFor } from "../../commands/crew.js";
import { rowOf, sideRecordOf } from "../planner-session.js";

const task = (sessionId: string, side?: string) => ({ id: "t1", project: "shop", title: "Returns flow", holder: { role: "captain", name: "t1-returns-flow", agent: "claude", sessionId, cwd: `/w/${sessionId}`, ...(side ? { side } : {}) } }) as unknown as PlannerTask;

describe("the side record of a task's session", () => {
  it("is never another session's: a second session on the same task gets its own", () => {
    const a = sideRecordOf(task("A"));
    expect(a).toMatchObject({ name: "t1-returns-flow", sessionId: "A", cwd: "/w/A", role: "captain", plannerTask: "t1" });
    const b = sideRecordOf(task("B"));
    expect(b).toMatchObject({ name: "t1-returns-flow-2", sessionId: "B", cwd: "/w/B" });
    expect(readSideRecord(stateRoot(), "shop", "t1-returns-flow")!.sessionId).toBe("A");
    expect(sideRecordOf(task("B", "t1-returns-flow-2")).name).toBe("t1-returns-flow-2");
    expect(sideRecordOf(task("A")).name).toBe("t1-returns-flow");
  });
});

it("an option is found by its whole label, then by its row, and never guessed", () => {
  const rows = ["3", "5", "10", "Yes, and don't ask again"].map((label, i) => ({ index: i + 1, label }));
  expect([rowOf(rows, "3").index, rowOf(rows, "10").index, rowOf(rows, "2").index]).toEqual([1, 3, 2]);
  for (const o of ["Yes", "7", ""]) expect(() => rowOf(rows, o)).toThrow(/has no option/);
  expect(() => rowOf([], "Yes")).toThrow(/no dialog is open/);
});

it("a task's crew always has the task id in its name, also when a captain named it", () => {
  const t = { id: "t2", title: "Returns list" };
  expect([crewNameFor(t), crewNameFor(t, "api"), crewNameFor(t, "t2-api"), crewNameFor(t, "t20-api")]).toEqual(["t2-returns-list", "t2-api", "t2-api", "t2-t20-api"]);
});

it("a task's captain is never opened by hand", async () => {
  const cfg = getDefaultConfig();
  await expect(runSideSpawn({ project: "shop", topic: "x", role: "captain" }, cfg, {} as never)).rejects.toThrow("Unknown side role 'captain'. Valid roles: research, debug.");
});

it("a second try of a task goes on in its own worktree, with or without commits; without reuse nothing changed", () => {
  const repo = mkdtempSync(join(tmpdir(), "wt-"));
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf-8" });
  git(repo, "init", "-q", "-b", "main"); git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  const spec = { repoRoot: repo, worktreeDir: ".worktrees", project: "shop", name: "t1-x", base: "main" };
  const first = addWorktree(spec);
  expect(() => addWorktree(spec)).toThrow(); // git will not delete a branch that is checked out
  expect(addWorktree({ ...spec, reuse: true })).toBe(first);
  writeFileSync(join(first, "a"), "a"); git(first, "add", "a"); git(first, "commit", "-q", "-m", "work");
  expect(addWorktree({ ...spec, reuse: true })).toBe(first);
  expect(existsSync(join(addWorktree({ ...spec, name: "t2-y", reuse: true }), ".git"))).toBe(true);
});

import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCrewResumeInfo, readHookEntries, readSideRecord, runSideSpawn, writeSideRecord } from "@squadrant/core";
import { addWorktree, getDefaultConfig, restoreWorktree, saveConfig, stateRoot, type PlannerTask } from "@squadrant/shared";
import { crewNameFor, noteCaptainSent } from "../../commands/crew.js";
import { rowOf, sideRecordOf, tidyWorktree } from "../planner-session.js";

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

it("a message to a crew is kept for its card, also when the daemon is down (#1314)", async () => {
  const cfg = getDefaultConfig();
  cfg.projects.shop = { path: "/w/shop", captainName: "c", spokeVault: "/v", host: "local", commander: true };
  saveConfig(cfg);
  const kept = () => readHookEntries(stateRoot()).map(({ entry }) => entry).filter((e) => e.kind === "sent");
  await noteCaptainSent("shop", "t2-api", "Once more", 7, async () => { throw new Error("down"); });
  await noteCaptainSent("shop", "t2-api", "And again", 8, async (r) => ((r as { kind: string }).kind === "list" ? [{ id: "c-2", name: "t2-api", createdAt: 1 }] : undefined));
  await noteCaptainSent("shop", "nobody", "x", 9, async () => []);
  expect(kept()).toMatchObject([{ project: "shop", crew: "t2-api", text: "Once more", at: 7 }, { project: "shop", crewTaskId: "c-2", text: "And again", at: 8 }]);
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

describe("the worktree of a task that is over", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, stdio: "pipe" }).toString();
  function made(name: string, holder: object, record = true) {
    const repo = mkdtempSync(join(tmpdir(), "tidy-"));
    git(repo, "init", "-q", "-b", "main"); git(repo, "commit", "-q", "--allow-empty", "-m", "init");
    const cfg = getDefaultConfig();
    cfg.projects.shop = { path: repo, captainName: "c", spokeVault: "", host: "local" };
    saveConfig(cfg);
    const cwd = addWorktree({ repoRoot: repo, worktreeDir: ".worktrees", project: "shop", name, base: "main" });
    if (record) writeSideRecord(stateRoot(), { name, project: "shop", role: "captain", topic: "x", agent: "claude", cwd, branch: `crew/${name}`, sessionId: "S", state: "open", createdAt: "", lastActiveAt: "" });
    return { repo, cwd, t: { id: "t1", project: "shop", title: "x", holder: { name, agent: "claude", sessionId: "S", cwd, ...holder } } as unknown as PlannerTask };
  }

  it("a captain's clean one is removed, its branch stays, and the branch it had last brings it back", () => {
    const { repo, cwd, t } = made("t1-a", { role: "captain", side: "t1-a" });
    git(cwd, "checkout", "-q", "-b", "feature");
    expect(tidyWorktree(t, () => [])).toBe("; its worktree had nothing unsaved and is removed, the branch feature stays");
    expect(existsSync(cwd)).toBe(false);
    const rec = readSideRecord(stateRoot(), "shop", "t1-a")!;
    expect(rec).toMatchObject({ state: "open", branch: "feature" });
    restoreWorktree(repo, rec.cwd, rec.branch!);
    expect(git(cwd, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature");
  });
  it("a crew's clean one too, with the branch where crew resume looks for it", () => {
    const { cwd, t } = made("t1-b", { role: "crew", crewTaskId: "crew-b" }, false);
    expect(tidyWorktree(t, () => [])).toContain("the branch crew/t1-b stays");
    expect(existsSync(cwd)).toBe(false);
    expect(readCrewResumeInfo("shop", "crew-b")).toMatchObject({ branch: "crew/t1-b" });
  });
  it("one with work in it, or with another session in it, is kept and says why", () => {
    const { cwd, t } = made("t1-c", { role: "captain", side: "t1-c" });
    expect(tidyWorktree(t, () => [{ cwd }])).toBe(`; its worktree ${cwd} is kept: another session runs in it`);
    writeFileSync(join(cwd, "a"), "a");
    expect(tidyWorktree(t, () => [])).toBe(`; its worktree ${cwd} is kept: 1 file is not committed`);
    expect(existsSync(join(cwd, "a"))).toBe(true);
  });
  it("a folder that was not made for the session is not touched", () => {
    const { repo, cwd, t } = made("t1-d", { role: "captain", side: "t1-d" }, false);
    expect(tidyWorktree(t, () => [])).toBe("");
    expect(tidyWorktree({ ...t, holder: { ...t.holder!, cwd: repo, crewTaskId: "x" } }, () => [])).toBe("");
    expect(existsSync(cwd)).toBe(true);
  });
});

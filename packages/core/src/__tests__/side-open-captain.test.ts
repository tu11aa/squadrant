// #1317: a captain that holds no task is a side session: how it is named, opened, reached, reopened and ended.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeDriver, SquadrantConfig } from "@squadrant/shared";
import {
  isOpenCaptain, openCaptainName, readSideRecord, runSideClose, runSideList, runSideResume, runSideSend, runSideSpawn, sideLaunchLine, writeSideRecord,
  type SideRecord, type SideSpawnDeps,
} from "../side-session.js";

let stateDir = "", repo = "";
const config = () => ({ projects: { p: { path: repo, captainName: "p-captain" } }, defaults: { worktreeDir: ".worktrees", roles: {} } }) as unknown as SquadrantConfig;
type Tab = { workspaceId: string; surfaceId: string; title: string };

function setup(tabs: Tab[] = []) {
  const typed: string[] = [];
  const raw = {
    status: vi.fn(async () => ({ id: "ws:1" })),
    listSurfaces: vi.fn(async (ws: string) => tabs.filter((t) => t.workspaceId === ws)),
    newPane: vi.fn(async (o: { workspaceId: string; title: string }) => { const t = { workspaceId: o.workspaceId, surfaceId: "s:new", title: o.title }; tabs.push(t); return t; }),
    sendToPane: vi.fn(async (_p: unknown, line: string) => { typed.push(line); }),
    readPaneScreen: vi.fn(async () => ""), closePane: vi.fn(async () => {}), paneProgram: vi.fn(async () => null),
  };
  const runtime = raw as unknown as RuntimeDriver;
  const deps: SideSpawnDeps = { runtime, agentCmdFactory: (_cwd, _init, _sock, s) => `claude ${s?.kind} ${s?.id}`, sendFirstTurn: vi.fn(async () => ({ delivered: true })), watchBoot: async () => ({ booted: true }) };
  return { deps, runtime, raw, typed, tabs };
}
const record = (over: Partial<SideRecord> = {}): SideRecord => ({ name: "ideas", project: "p", role: "captain", topic: "x", agent: "claude", cwd: repo, sessionId: "S", state: "open", createdAt: "2026-12-24", lastActiveAt: "2026-12-24", ...over });

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-captain-"));
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "open-captain-repo-"));
  process.env.SQUADRANT_STATE_DIR = stateDir;
  for (const a of [["init", "-q", "-b", "develop"], ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]]) execFileSync("git", ["-C", repo, ...a], { stdio: "pipe" });
});
afterEach(() => { delete process.env.SQUADRANT_STATE_DIR; for (const d of [stateDir, repo]) fs.rmSync(d, { recursive: true, force: true }); });

describe("the captain of a task that builds on another card (t94)", () => {
  it("gets a worktree cut from the branch it is given; without one, from the project's base", async () => {
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@example.invalid", "-c", "user.name=t", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("checkout", "-qb", "crew/t1"); git("commit", "-q", "--allow-empty", "-m", "below"); const below = git("rev-parse", "HEAD"); git("checkout", "-q", "develop");
    const open = (name: string, more: object) => runSideSpawn({ project: "p", topic: "x", role: "captain", name, agent: "claude", plannerTask: name, ...more }, config(), setup().deps);
    await open("t2", { base: "crew/t1" }); await open("t3", {});
    expect(git("rev-parse", "crew/t2")).toBe(below); expect(git("rev-parse", "crew/t3")).toBe(git("rev-parse", "develop"));
  });
});

describe("opening one", () => {
  it("runs in the project's folder, with no worktree, as a captain that holds nothing", async () => {
    const x = setup();
    const pane = await runSideSpawn({ project: "p", topic: "think about prices", role: "captain", name: "ideas", agent: "claude", withoutTask: true }, config(), x.deps);
    expect(pane.title).toBe("⚓ p:ideas");
    const rec = readSideRecord(stateDir, "p", "ideas")!;
    expect(rec).toMatchObject({ role: "captain", cwd: repo, state: "open" });
    expect([rec.branch, rec.plannerTask, isOpenCaptain(rec)]).toEqual([undefined, undefined, true]);
    expect(fs.existsSync(path.join(repo, ".worktrees"))).toBe(false);
    expect(fs.readFileSync(path.join(stateDir, "p", "side", "ideas", "init.md"), "utf-8")).toMatch(/think about prices[\s\S]*Project: p[\s\S]*Side name: ideas/);
  });

  it("a captain is either without a task on purpose or has one", async () => {
    await expect(runSideSpawn({ project: "p", topic: "x", role: "captain" }, config(), setup().deps)).rejects.toThrow("Unknown side role 'captain'. Valid roles: research, debug.");
    await expect(runSideSpawn({ project: "p", topic: "x", role: "research", withoutTask: true }, config(), setup().deps)).rejects.toThrow("Unknown side role 'research'");
  });
});

it("closing one never removes a crew's worktree of the same name", async () => {
  const x = setup([{ workspaceId: "ws:1", surfaceId: "a", title: "⚓ p:ideas" }]);
  const crews = path.join(repo, ".worktrees", "p-ideas");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", crews, "-b", "crew/ideas"], { stdio: "pipe" });
  writeSideRecord(stateDir, record());
  await runSideClose(x.runtime, "ws:1", "p", "ideas", repo, ".worktrees");
  expect(fs.existsSync(path.join(crews, ".git"))).toBe(true);
});

it("a session that took a task as a crew gets its tidied worktree back when it is reopened", async () => {
  const x = setup();
  const cwd = path.join(repo, ".worktrees", "p-t1-x");
  execFileSync("git", ["-C", repo, "branch", "crew/t1-x"], { stdio: "pipe" });
  writeSideRecord(stateDir, record({ name: "t1-x", role: "crew", plannerTask: "t1", cwd, branch: "crew/t1-x" }));
  await runSideResume({ project: "p", name: "t1-x" }, config(), x.deps);
  expect(fs.existsSync(path.join(cwd, ".git"))).toBe(true);
});

it("its environment says what it is; a task's captain and a research session keep theirs", () => {
  const line = (r: SideRecord) => sideLaunchLine(r, config(), "claude");
  expect(line(record())).toContain("SQUADRANT_SIDE_SESSION=1 SQUADRANT_SIDE_PROJECT='p' SQUADRANT_SIDE_NAME='ideas' SQUADRANT_SIDE_ROLE=captain SQUADRANT_PANE_KEY='side:p/ideas' claude");
  expect(line(record({ plannerTask: "t1" }))).toContain("SQUADRANT_SIDE_NAME='ideas' SQUADRANT_PLANNER_TASK='t1' SQUADRANT_PLANNER_ROLE=captain SQUADRANT_PANE_KEY='task:p/t1' claude");
  expect(line(record({ plannerTask: "t1" }))).not.toContain("SQUADRANT_SIDE_ROLE");
  expect(line(record({ role: "research" }))).toContain("SQUADRANT_SIDE_NAME='ideas' claude");
});

it("its name is never the slot's, a task's, or one that is in use", () => {
  writeSideRecord(stateDir, record());
  writeSideRecord(stateDir, record({ name: "captain-1" }));
  writeSideRecord(stateDir, record({ name: "over", state: "finished" }));
  expect([openCaptainName(stateDir, "p"), openCaptainName(stateDir, "p", "over"), openCaptainName(stateDir, "p", "tax-rules")]).toEqual(["captain-2", "over", "tax-rules"]);
  for (const n of ["captain", "commander", "t3", "t3-prices"]) expect(() => openCaptainName(stateDir, "p", n)).toThrow(/is kept for/);
  for (const n of ["a b", "../x", "", "-x", "x".repeat(41)]) expect(() => openCaptainName(stateDir, "p", n)).toThrow(/cannot be a name/);
  expect(() => openCaptainName(stateDir, "p", "ideas")).toThrow(/is called 'ideas'/);
});

describe("reaching one", () => {
  const send = { sendToPane: vi.fn(async () => ({ delivered: true })) } as never;
  it("by its captain's tab, also in the operator's own workspace; a task's captain is not reached here", async () => {
    const x = setup([
      { workspaceId: "ws:1", surfaceId: "a", title: "⚓ p:ideas" }, { workspaceId: "ws:9", surfaceId: "b", title: "⚓ p:far" }, { workspaceId: "ws:9", surfaceId: "c", title: "zsh" },
      { workspaceId: "ws:1", surfaceId: "d", title: "⚓ p:t1-x" }, { workspaceId: "ws:1", surfaceId: "e", title: "⚓ p:captain" }, { workspaceId: "ws:1", surfaceId: "f", title: "🗒 p:side-1" },
    ]);
    writeSideRecord(stateDir, record());
    writeSideRecord(stateDir, record({ name: "far", pane: { workspaceId: "ws:9", surfaceId: "b" } }));
    writeSideRecord(stateDir, record({ name: "t1-x", plannerTask: "t1" }));
    expect((await runSideList(x.runtime, "ws:1", "p")).map((s) => s.name).sort()).toEqual(["far", "ideas", "side-1"]);
    await runSideSend(x.runtime, "ws:1", "p", "far", "hello", send);
    await expect(runSideSend(x.runtime, "ws:1", "p", "t1-x", "hello", send)).rejects.toThrow(/not found/);
    await runSideClose(x.runtime, "ws:1", "p", "far", repo, ".worktrees");
    expect(x.raw.closePane).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: "b" }));
    expect(readSideRecord(stateDir, "p", "far")).toMatchObject({ state: "finished", finishedBy: "close" });
  });

  it("reopening one opens a tab of ours, in the same folder, with the same conversation", async () => {
    const x = setup();
    writeSideRecord(stateDir, record({ pane: { workspaceId: "ws:9", surfaceId: "gone" } }));
    expect((await runSideResume({ project: "p", name: "ideas" }, config(), x.deps)).title).toBe("⚓ p:ideas");
    expect(x.typed[0]).toContain("claude resume S");
    expect(readSideRecord(stateDir, "p", "ideas")!.pane).toBeUndefined();
    expect(fs.existsSync(path.join(repo, ".worktrees"))).toBe(false);
  });
});

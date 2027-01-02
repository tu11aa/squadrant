// #1317: a captain without a task at the CLI edge: its tools, its hooks, joining, and the folder a session moves to
// when it takes a task.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addWorktree, getDefaultConfig, removeWorktree, saveConfig, stateRoot, type PlannerTask } from "@squadrant/shared";
import { createStore, listSideRecords, readSideRecord, writeCrewResumeInfo, writeSideRecord, type SideRecord } from "@squadrant/core";
import { findTranscript } from "@squadrant/agents";

const h = vi.hoisted(() => ({ task: undefined as unknown, calls: [] as unknown[] }));
vi.mock("../planner-client.js", async (orig) => ({ ...(await orig<object>()), plannerBrief: async () => ({ task: h.task, brief: "THE BRIEF" }) }));
vi.mock("../squadrantd-call.js", async (orig) => ({ ...(await orig<object>()), squadrantdCall: async (m: { kind: string }) => { h.calls.push(m); return { name: "ideas" }; } }));
const { folderNote, placeTaskSession, roleLaunchLine } = await import("../planner-session.js");
const { joinLaunchLine, runCaptainJoin } = await import("../captain-join.js");
const { mcpToolList } = await import("../captain-mcp-tools.js");
const { buildActivityHookSignal } = await import("../session-activity-report.js");

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, stdio: "pipe" }).toString().trim();
let repo = "";
beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "cwt-")));
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "init");
  const cfg = getDefaultConfig();
  cfg.projects.shop = { path: repo, captainName: "c", spokeVault: "", host: "local", commander: true };
  cfg.projects.calm = { path: "/w/calm", captainName: "c", spokeVault: "", host: "local" };
  saveConfig(cfg);
  rmSync(join(stateRoot(), "shop"), { recursive: true, force: true });
  h.calls = [];
});
const PANE = { workspaceId: "ws", surfaceId: "sf" };
const wt = (name: string) => join(repo, ".worktrees", `shop-${name}`);
const holds = (cwd: string, sessionId = "S") => { h.task = { id: "t1", project: "shop", title: "Price list", messages: [], holder: { role: "captain", name: "t1-price-list", agent: "claude", sessionId, cwd, pane: PANE, startedBy: { role: "session", via: "cli" }, startedAt: 1 } } as unknown as PlannerTask; };
const mine = () => listSideRecords(stateRoot(), "shop").find((r) => r.plannerTask === "t1" && r.sessionId === "S")!;
const earlier = (over: Partial<SideRecord>) => writeSideRecord(stateRoot(), { name: "t1-old", project: "shop", role: "captain", topic: "", agent: "claude", cwd: "", sessionId: "OLD", plannerTask: "t1", state: "open", createdAt: "2026", lastActiveAt: "2026", ...over });

describe("a session that takes a task", () => {
  it("in the main checkout gets a new worktree, also from a subfolder, and is told what it left behind", async () => {
    mkdirSync(join(repo, "sub")); writeFileSync(join(repo, "draft.md"), "mine");
    holds(join(repo, "sub"));
    await placeTaskSession("shop", "t1");
    expect(mine()).toMatchObject({ cwd: wt("t1-price-list"), branch: "crew/t1-price-list", left: { from: join(repo, "sub") } });
    expect(git(wt("t1-price-list"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("crew/t1-price-list");
    expect([existsSync(join(repo, "draft.md")), existsSync(join(wt("t1-price-list"), "draft.md"))]).toEqual([true, false]);
    const note = folderNote(mine());
    expect(note).toContain(wt("t1-price-list"));
    expect(note).toMatch(/not committed there and were not moved[\s\S]*draft\.md/);
    expect(note).not.toContain("?? .worktrees");
    // A second try finds the same one.
    await placeTaskSession("shop", "t1");
    expect(mine().cwd).toBe(wt("t1-price-list"));
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(2);
  });

  it("goes to the worktree the task has, whatever it is called", async () => {
    const made = addWorktree({ repoRoot: repo, worktreeDir: ".worktrees", project: "shop", name: "t1-old", base: "main" });
    earlier({ cwd: made, branch: "crew/t1-old" });
    holds(repo);
    await placeTaskSession("shop", "t1");
    expect(mine()).toMatchObject({ cwd: made, branch: "crew/t1-old" });
    expect(existsSync(wt("t1-price-list"))).toBe(false);
  });

  it("gets back the one that was tidied away, with its commits: a captain's and a crew's", async () => {
    for (const [name, record] of [["t1-old", true], ["t1-price-list", false]] as const) {
      const made = addWorktree({ repoRoot: repo, worktreeDir: ".worktrees", project: "shop", name, base: "main" });
      writeFileSync(join(made, "work"), name); git(made, "add", "."); git(made, "commit", "-q", "-m", "work");
      if (record) earlier({ cwd: made, branch: `crew/${name}` });
      removeWorktree(repo, made);
      holds(repo);
      await placeTaskSession("shop", "t1");
      expect(mine().cwd).toBe(made);
      expect(readFileSync(join(made, "work"), "utf-8")).toBe(name);
      rmSync(join(stateRoot(), "shop"), { recursive: true, force: true });
    }
  });

  /** A crew of the task that is over: its worktree was made under its own name, worked in on its own branch, and tidied away. */
  const crewWork = (name: string, branch: string) => {
    const made = addWorktree({ repoRoot: repo, worktreeDir: ".worktrees", project: "shop", name, base: "main" });
    git(made, "checkout", "-q", "-B", branch);
    writeFileSync(join(made, "work"), "crew"); git(made, "add", "."); git(made, "commit", "-q", "-m", "work");
    createStore(stateRoot()).put({ id: "crew-1", project: "shop", name, plannerTask: "t1", provider: "claude", mode: "interactive", state: "done", task: "x", cwd: made, createdAt: 5, lastHeartbeat: 5, lastEvent: "x", heartbeatBudgetMs: 1, attempts: [] });
    writeCrewResumeInfo("shop", "crew-1", { branch });
    return made;
  };
  it("goes on with a crew's work, whatever the crew and its branch were called", async () => {
    const made = crewWork("t1-api", "feature/api");
    removeWorktree(repo, made);
    holds(repo);
    await placeTaskSession("shop", "t1");
    expect(mine()).toMatchObject({ cwd: made, branch: "feature/api" });
    expect(readFileSync(join(made, "work"), "utf-8")).toBe("crew");
  });

  it("never starts anew beside work it cannot check out: it stays and names the branch", async () => {
    const made = crewWork("t1-api", "feature/api");
    removeWorktree(repo, made);
    git(repo, "worktree", "add", "-q", join(repo, "review"), "feature/api");
    holds(repo);
    await placeTaskSession("shop", "t1");
    expect(mine()).toMatchObject({ cwd: repo, left: { problem: expect.stringMatching(/on the branch feature\/api, which could not be checked out: .*(already|review)/) } });
    // The same when a plain folder is in the way of it.
    git(repo, "worktree", "remove", join(repo, "review"));
    mkdirSync(join(made, "dist"), { recursive: true });
    await placeTaskSession("shop", "t1");
    expect(mine().left!.problem).toMatch(/is in the way and is no worktree/);
    expect(existsSync(wt("t1-price-list"))).toBe(false);
  });

  it("of a project whose own checkout is a linked worktree gets one too", async () => {
    git(repo, "worktree", "add", "-q", join(repo, "home"), "-b", "home");
    const cfg = getDefaultConfig();
    cfg.projects.shop = { path: join(repo, "home"), captainName: "c", spokeVault: "", host: "local", commander: true };
    saveConfig(cfg);
    holds(join(repo, "home"));
    await placeTaskSession("shop", "t1");
    expect(mine().cwd).toBe(join(repo, "home", ".worktrees", "shop-t1-price-list"));
  });

  it("in a worktree of its own stays there", async () => {
    git(repo, "worktree", "add", "-q", join(repo, "own"), "-b", "own");
    holds(join(repo, "own"));
    await placeTaskSession("shop", "t1");
    expect([mine().cwd, mine().branch, mine().left]).toEqual([join(repo, "own"), undefined, undefined]);
    expect(folderNote(mine())).toBe("");
  });

  it("stays where it is and is told why when no worktree can be made", async () => {
    rmSync(join(repo, ".git"), { recursive: true });
    holds(repo);
    await placeTaskSession("shop", "t1");
    expect(mine()).toMatchObject({ cwd: repo, left: { from: repo, problem: expect.any(String) } });
    expect(folderNote(mine())).toMatch(/could not be moved to a worktree[\s\S]*make a worktree yourself/);
  });

  it("was a captain without a task: the task's record goes on with the conversation, in the new folder", async () => {
    writeSideRecord(stateRoot(), { name: "ideas", project: "shop", role: "captain", topic: "", agent: "claude", cwd: repo, sessionId: "S", state: "open", createdAt: "2026", lastActiveAt: "2026" });
    holds(repo);
    await placeTaskSession("shop", "t1");
    const line = await roleLaunchLine("shop", "t1");
    expect(readSideRecord(stateRoot(), "shop", "ideas")).toMatchObject({ state: "finished", finishedBy: "task" });
    expect(mine().state).toBe("open");
    expect(h.calls).toContainEqual(expect.objectContaining({ kind: "planner-holder", inPlace: true, holder: expect.objectContaining({ cwd: wt("t1-price-list"), sessionId: "S" }) }));
    const init = readFileSync(join(stateRoot(), "shop", "side", "t1-price-list", "init.md"), "utf-8");
    expect(init).toMatch(/now the captain of its task[\s\S]*own worktree[\s\S]*THE BRIEF/);
    expect(line).toMatch(/^\S/);
  });
});

it("a conversation is found by its id when the session moved to another folder", () => {
  const root = mkdtempSync(join(tmpdir(), "projects-"));
  mkdirSync(join(root, "-w-shop")); writeFileSync(join(root, "-w-shop", "abc-1.jsonl"), "{}");
  expect(findTranscript("abc-1", "/w/shop/.worktrees/x", root)).toBe(join(root, "-w-shop", "abc-1.jsonl"));
  expect([findTranscript("abc-2", "/w/shop", root), findTranscript("../abc-1", "/w/shop", root), findTranscript("", "/w", root), findTranscript("abc-1", "/w", join(root, "none"))]).toEqual([null, null, null, null]);
});

const OPEN = { SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "shop", SQUADRANT_SIDE_NAME: "ideas", SQUADRANT_SIDE_ROLE: "captain", SQUADRANT_PANE_KEY: "side:shop/ideas" };

it("has tools to read with and to file a task, the records only where the commander runs, and never a crew", () => {
  const list = (env: object) => mcpToolList(env as never);
  expect(list(OPEN).map((t) => t.name)).toEqual(["planner_status", "planner_task", "planner_find", "planner_events", "planner_do", "status", "rules_search", "patrol_status", "patrol_do"]);
  const does = list(OPEN).find((t) => t.name === "planner_do")!.description;
  expect(does).toContain("task.create");
  expect(does).not.toMatch(/report\.|task\.done|session\.take/);
  expect(list({ ...OPEN, SQUADRANT_SIDE_PROJECT: "calm" }).map((t) => t.name)).toEqual(["status", "rules_search", "patrol_status", "patrol_do"]);
  expect(list({ ...OPEN, SQUADRANT_SIDE_ROLE: undefined })).toEqual([]); // a research session
  expect(list({ ...OPEN, SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_PLANNER_ROLE: "captain" }).map((t) => t.name)).toContain("crew_spawn");
});

it("its hooks report it under its own pane key; a research session reports nothing, as before", () => {
  const p = { session_id: "S", hook_event_name: "Stop" };
  expect(buildActivityHookSignal("stop", p, OPEN as never, "shop", 5)).toMatchObject({ paneKey: "side:shop/ideas", role: "task", project: "shop", sessionId: "S" });
  expect(buildActivityHookSignal("stop", p, { ...OPEN, SQUADRANT_SIDE_ROLE: undefined, SQUADRANT_PANE_KEY: undefined } as never, "shop", 5)).toBeNull();
});

describe("captain join", () => {
  const env = { CLAUDE_CODE_SESSION_ID: "S", CMUX_WORKSPACE_ID: "ws", CMUX_SURFACE_ID: "sf" };
  it("asks the daemon to restart this tab", async () => {
    expect(await runCaptainJoin("calm", "ideas", env, "/w/calm")).toMatch(/becomes the captain "ideas" of calm\. End your turn now/);
    expect(h.calls).toEqual([{ kind: "session-join", project: "calm", sessionId: "S", name: "ideas", workspaceId: "ws", surfaceId: "sf" }]);
  });
  it("is refused outside a Claude session and in one that has a role", async () => {
    await expect(runCaptainJoin("shop", undefined, {}, repo)).rejects.toThrow(/captain open --brief-file/);
    for (const k of ["SQUADRANT_CREW_TASK_ID", "SQUADRANT_PLANNER_TASK", "SQUADRANT_ROLE", "SQUADRANT_SIDE_SESSION"]) await expect(runCaptainJoin("shop", undefined, { ...env, [k]: "1" }, repo)).rejects.toThrow(/already has a role/);
    expect(h.calls).toEqual([]);
  });
  it("outside cmux gives the operator the line to run, and refuses another project's folder", async () => {
    const said = await runCaptainJoin("shop", "ideas", { CLAUDE_CODE_SESSION_ID: "S" }, repo);
    expect(said).toMatch(/not a cmux tab[\s\S]*\/exit/);
    expect(readSideRecord(stateRoot(), "shop", "ideas")).toMatchObject({ role: "captain", sessionId: "S", cwd: repo, state: "open" });
    await expect(runCaptainJoin("shop", "more", { CLAUDE_CODE_SESSION_ID: "S" }, "/elsewhere")).rejects.toThrow(/outside shop/);
  });
  it("starts it again with its conversation, its own role text and all skills", async () => {
    const line = await joinLaunchLine({ project: "shop", name: "ideas", sessionId: "S", cwd: repo });
    const typed = line.includes("cat ") && /'([^']*\/launch\/[^']*)'/.exec(line) ? readFileSync(/'([^']*\/launch\/[^']*)'/.exec(line)![1], "utf-8") : line;
    expect(typed).toContain("--resume S --system-prompt-snapshot off");
    expect(typed).toContain("SQUADRANT_SIDE_ROLE=captain");
    expect(typed).toMatch(/--plugin-dir \S+\/plugin(\s|$)/);
    expect(typed).not.toMatch(/SQUADRANT_ROLE=|SQUADRANT_PLANNER/);
  });
});

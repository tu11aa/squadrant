import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { RuntimeDriver, SquadrantConfig } from "@squadrant/shared";
import {
  runSideSpawn, runSideResume, runSideDone, runSideClose,
  readSideRecord, writeSideRecord, listSideRecords, noteSideHandoff, sidesToResume, sideListRows,
  markSideAutoResumed, noteSidePrompt,
  type SideRecord, type SideSpawnDeps,
} from "../side-session.js";

// #1065: side-session record lifecycle and resume.

let stateDir = "";
let repo = "";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

function config(): SquadrantConfig {
  return {
    projects: { p: { path: repo, captainName: "p-captain" } },
    defaults: { maxCrew: 5, worktreeDir: ".worktrees", roles: {} },
  } as unknown as SquadrantConfig;
}

function fakeRuntime(surfaces: Array<{ title: string; surfaceId: string }> = []) {
  const sent: string[] = [];
  const runtime = {
    status: vi.fn(async () => ({ id: "ws:1" })),
    listSurfaces: vi.fn(async () => surfaces.map((s) => ({ workspaceId: "ws:1", ...s }))),
    newPane: vi.fn(async (o: { workspaceId: string }) => ({ workspaceId: o.workspaceId, surfaceId: "s:new" })),
    sendToPane: vi.fn(async (_p: unknown, line: string) => { sent.push(line); }),
    readPaneScreen: vi.fn(async () => ""),
    closePane: vi.fn(async () => {}),
    paneProgram: vi.fn(async (): Promise<string | null | undefined> => null),
  };
  return { runtime: runtime as unknown as RuntimeDriver, sent, raw: runtime };
}

/** A claude-like agent: boot watcher present, command shows the session flag. */
function claudeDeps(runtime: RuntimeDriver) {
  const sendFirstTurn = vi.fn(async () => ({ delivered: true }));
  const agentCmdFactory = vi.fn((cwd: string, init?: { initPromptFile: string }, sock?: string, session?: { kind: string; id: string }) =>
    `claude${session ? (session.kind === "resume" ? ` --resume ${session.id}` : ` --session-id ${session.id}`) : ""} --messaging-socket-path ${sock}${init ? ` "$(cat ${init.initPromptFile})"` : ""}`);
  const deps: SideSpawnDeps = { runtime, agentCmdFactory, sendFirstTurn, watchBoot: vi.fn(async () => ({ booted: true })) };
  return { deps, sendFirstTurn, agentCmdFactory };
}

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "side-resume-state-"));
  process.env.SQUADRANT_STATE_DIR = stateDir;
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "side-resume-repo-"));
  git(repo, "init", "-q", "-b", "develop");
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
});

afterEach(() => {
  delete process.env.SQUADRANT_STATE_DIR;
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
});

function rec(over: Partial<SideRecord> = {}): SideRecord {
  return {
    name: "r1", project: "p", role: "research", topic: "t", agent: "claude", cwd: repo,
    sessionId: "11111111-2222-3333-4444-555555555555", state: "open",
    createdAt: "2026-12-07T00:00:00.000Z", lastActiveAt: "2026-12-07T00:00:00.000Z", ...over,
  };
}

describe("side record lifecycle (#1065)", () => {
  it("spawn records an open session with its agent and a pre-generated session id passed as --session-id", async () => {
    const { runtime, sent } = fakeRuntime();
    const { deps } = claudeDeps(runtime);
    await runSideSpawn({ project: "p", topic: "look into x", role: "research", name: "r1", agent: "claude" }, config(), deps);
    const r = readSideRecord(stateDir, "p", "r1")!;
    expect(r).toMatchObject({ name: "r1", role: "research", topic: "look into x", agent: "claude", cwd: repo, state: "open" });
    expect(r.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[0]).toContain(`--session-id ${r.sessionId}`);
  });

  it("#1311: a resume right after a spawn is refused: the session is being started", async () => {
    const { runtime, raw } = fakeRuntime();
    const { deps } = claudeDeps(runtime);
    let booted!: (v: { booted: boolean }) => void;
    const first = runSideSpawn({ project: "p", topic: "t", role: "research", name: "r8", agent: "claude" }, config(), { ...deps, watchBoot: () => new Promise((r) => { booted = r; }) });
    await vi.waitFor(() => expect(booted).toBeDefined());
    await expect(runSideResume({ project: "p", name: "r8" }, config(), deps)).rejects.toThrow(/'r8' is being started/);
    expect(raw.closePane).not.toHaveBeenCalled();
    booted({ booted: true });
    await first;
  });

  it("#1100: a first turn that was not delivered is reported, not silently dropped", async () => {
    const { runtime } = fakeRuntime();
    const { deps, sendFirstTurn } = claudeDeps(runtime);
    sendFirstTurn.mockResolvedValue({ delivered: false });
    deps.watchBoot = vi.fn(async () => ({ booted: false }));
    const pane = await runSideSpawn({ project: "p", topic: "t", role: "research", name: "r9", agent: "claude" }, config(), deps);
    expect(sendFirstTurn).toHaveBeenCalledOnce();
    expect(pane.warning).toMatch(/First turn not delivered to side session 'r9'.*does not have its topic.*squadrant side send p r9/);
  });

  it("an agent without a boot watcher (no resume) is recorded without a session id", async () => {
    const { runtime } = fakeRuntime();
    const { deps } = claudeDeps(runtime);
    delete deps.watchBoot;
    await runSideSpawn({ project: "p", topic: "t", role: "research", name: "o1", agent: "opencode" }, config(), deps);
    expect(readSideRecord(stateDir, "p", "o1")).toMatchObject({ agent: "opencode", state: "open" });
    expect(readSideRecord(stateDir, "p", "o1")!.sessionId).toBeUndefined();
  });

  it("close and done finish it; the first reason wins", async () => {
    writeSideRecord(stateDir, rec({ name: "a" }));
    writeSideRecord(stateDir, rec({ name: "b" }));
    const { runtime } = fakeRuntime([{ title: "🗒 p:a", surfaceId: "s:a" }]);
    await runSideClose(runtime, "ws:1", "p", "a", undefined, ".worktrees");
    expect(readSideRecord(stateDir, "p", "a")).toMatchObject({ state: "finished", finishedBy: "close" });
    expect(runSideDone("p", "b")).toMatchObject({ state: "finished", finishedBy: "done" });
    expect(runSideDone("p", "a").finishedBy).toBe("close");
    expect(() => runSideDone("p", "nope")).toThrow(/No record/);
  });

  it("a handoff sent as side:<name> finishes it; other senders and texts do not", () => {
    writeSideRecord(stateDir, rec({ name: "h" }));
    expect(noteSideHandoff(stateDir, "p", "captain:p", "🗒 Side handoff [research] — t")).toBeUndefined();
    expect(noteSideHandoff(stateDir, "p", "side:h", "just a question")).toBeUndefined();
    expect(readSideRecord(stateDir, "p", "h")!.state).toBe("open");
    expect(noteSideHandoff(stateDir, "p", "side:h", "🗒 Side handoff [research] — t\nSummary: s")).toMatchObject({ state: "finished", finishedBy: "handoff" });
  });

  it("spawn refuses a name held by an unfinished session (resume or done it first)", async () => {
    writeSideRecord(stateDir, rec({ name: "r1" }));
    const { runtime } = fakeRuntime();
    await expect(runSideSpawn({ project: "p", topic: "t", role: "research", name: "r1" }, config(), claudeDeps(runtime).deps)).rejects.toThrow(/unfinished.*side resume p r1/);
  });

  it("spawn reuses a finished session's name with a fresh record", async () => {
    writeSideRecord(stateDir, rec({ name: "r1", state: "finished", finishedBy: "done", sessionId: "old" }));
    const { runtime } = fakeRuntime();
    await runSideSpawn({ project: "p", topic: "new", role: "research", name: "r1", agent: "claude" }, config(), claudeDeps(runtime).deps);
    const r = readSideRecord(stateDir, "p", "r1")!;
    expect(r).toMatchObject({ state: "open", topic: "new" });
    expect(r.sessionId).not.toBe("old");
  });
});

describe("side resume (#1065)", () => {
  it("resumes with --resume <recorded id>, the same launch line as spawn otherwise, and no first turn", async () => {
    const { runtime, sent } = fakeRuntime();
    const { deps, sendFirstTurn } = claudeDeps(runtime);
    await runSideSpawn({ project: "p", topic: "t", role: "research", name: "r1", agent: "claude" }, config(), deps);
    const spawnLine = sent[0];
    const id = readSideRecord(stateDir, "p", "r1")!.sessionId!;
    sendFirstTurn.mockClear();
    sent.length = 0;
    await runSideResume({ project: "p", name: "r1" }, config(), deps);
    const resumeLine = sent[0];
    expect(resumeLine).toContain(`--resume ${id}`);
    // Identical except: --session-id ⇒ --resume, and no init-prompt positional.
    expect(resumeLine).toBe(spawnLine.replace(`--session-id ${id}`, `--resume ${id}`).replace(/ "\$\(cat [^)]*\)"/, ""));
    expect(sendFirstTurn).not.toHaveBeenCalled();
    expect(readSideRecord(stateDir, "p", "r1")!.state).toBe("open");
  });

  it("never resumes a finished session", async () => {
    writeSideRecord(stateDir, rec({ state: "finished", finishedBy: "handoff" }));
    const { runtime, raw } = fakeRuntime();
    await expect(runSideResume({ project: "p", name: "r1" }, config(), claudeDeps(runtime).deps)).rejects.toThrow(/finished \(handoff\).*never resumed/);
    expect(raw.newPane).not.toHaveBeenCalled();
  });

  it("never resumes twice: a tab in which its agent runs refuses", async () => {
    writeSideRecord(stateDir, rec());
    const { runtime, raw } = fakeRuntime([{ title: "🗒 p:r1", surfaceId: "s:1" }]);
    raw.paneProgram.mockResolvedValue("claude");
    await expect(runSideResume({ project: "p", name: "r1" }, config(), claudeDeps(runtime).deps)).rejects.toThrow(/already open/);
    expect(raw.newPane).not.toHaveBeenCalled();
    expect(raw.closePane).not.toHaveBeenCalled();
  });

  it.each([["research", "🗒 p:r1"], ["captain", "⚓ p:r1"]])("#1306: a dead %s tab with only a shell is closed and the session resumed", async (role, title) => {
    writeSideRecord(stateDir, rec({ role }));
    const { runtime, raw } = fakeRuntime([{ title, surfaceId: "s:1" }]);
    await runSideResume({ project: "p", name: "r1" }, config(), claudeDeps(runtime).deps);
    expect(raw.closePane).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: "s:1" }));
    expect(raw.newPane).toHaveBeenCalledTimes(1);
  });

  it("#1306: a resume whose claude never comes up is an error, not a resume", async () => {
    writeSideRecord(stateDir, rec());
    const { runtime } = fakeRuntime();
    const deps = { ...claudeDeps(runtime).deps, watchBoot: async () => ({ booted: false }) };
    await expect(runSideResume({ project: "p", name: "r1" }, config(), deps)).rejects.toThrow(/claude did not come up/);
    expect(readSideRecord(stateDir, "p", "r1")!.lastActiveAt).toBe(rec().lastActiveAt);
  });

  it("#1311: a second resume while the first boots is refused and leaves its tab alone", async () => {
    writeSideRecord(stateDir, rec());
    const tabs: Array<{ title: string; surfaceId: string }> = [];
    const { runtime, raw } = fakeRuntime(tabs);
    let booted!: (v: { booted: boolean }) => void;
    const deps = { ...claudeDeps(runtime).deps, watchBoot: () => { tabs.push({ title: "🗒 p:r1", surfaceId: "s:new" }); return new Promise<{ booted: boolean }>((r) => { booted = r; }); } };
    const first = runSideResume({ project: "p", name: "r1" }, config(), deps);
    await vi.waitFor(() => expect(booted).toBeDefined());
    await expect(runSideResume({ project: "p", name: "r1" }, config(), deps)).rejects.toThrow(/being resumed right now/);
    expect(raw.closePane).not.toHaveBeenCalled();
    booted({ booted: true });
    await first;
    expect(raw.newPane).toHaveBeenCalledTimes(1);
  });

  it("#1306: a running agent refuses even with no tab", async () => {
    writeSideRecord(stateDir, rec());
    const { runtime, raw } = fakeRuntime();
    await expect(runSideResume({ project: "p", name: "r1" }, config(), { ...claudeDeps(runtime).deps, agentRuns: () => true })).rejects.toThrow(/already open/);
    expect(raw.newPane).not.toHaveBeenCalled();
  });

  it("refuses an agent with no recorded session, and a missing record", async () => {
    writeSideRecord(stateDir, rec({ agent: "opencode", sessionId: undefined }));
    const { runtime } = fakeRuntime();
    await expect(runSideResume({ project: "p", name: "r1" }, config(), claudeDeps(runtime).deps)).rejects.toThrow(/agent 'opencode'.*cannot resume/);
    await expect(runSideResume({ project: "p", name: "zz" }, config(), claudeDeps(runtime).deps)).rejects.toThrow(/No record/);
  });

  it("recreates a pruned debug worktree from its branch", async () => {
    git(repo, "branch", "crew/d1");
    const wt = path.join(repo, ".worktrees", "p-d1");
    writeSideRecord(stateDir, rec({ name: "d1", role: "debug", cwd: wt, branch: "crew/d1" }));
    const { runtime, sent } = fakeRuntime();
    await runSideResume({ project: "p", name: "d1" }, config(), claudeDeps(runtime).deps);
    expect(fs.existsSync(wt)).toBe(true);
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("crew/d1");
    expect(sent[0]).toContain(`cd '${wt}'`);
  });

  it("refuses when the pruned debug worktree's branch is gone", async () => {
    const wt = path.join(repo, ".worktrees", "p-d2");
    writeSideRecord(stateDir, rec({ name: "d2", role: "debug", cwd: wt, branch: "crew/d2" }));
    const { runtime, raw } = fakeRuntime();
    await expect(runSideResume({ project: "p", name: "d2" }, config(), claudeDeps(runtime).deps)).rejects.toThrow(/branch 'crew\/d2' no longer exists/);
    expect(raw.newPane).not.toHaveBeenCalled();
  });
});

describe("auto-resume selection and list rows (#1065)", () => {
  it("picks open, non-live sessions that have a session id", () => {
    const rs = [
      rec({ name: "open" }),
      rec({ name: "live" }),
      rec({ name: "done", state: "finished", finishedBy: "done" }),
      rec({ name: "noid", sessionId: undefined }),
    ];
    expect(sidesToResume(rs, new Set(["live"])).map((r) => r.name)).toEqual(["open"]);
  });

  it("only a prompt the operator typed gives an auto-resumed session another auto-resume", () => {
    writeSideRecord(stateDir, rec());
    markSideAutoResumed(stateDir, "p", "r1");
    for (const p of [
      "📨 captain:p → side.send\nhi",
      'Another Claude session sent a message:\n<cross-session-message from-name="x">\n📨 daemon → side.resume\ngo\n</cross-session-message>',
      '<pasted_content id="1">\n📨 captain:p → side.send\nhi\n</pasted_content>',
      "<task-notification>\ndone\n</task-notification>",
    ]) noteSidePrompt(stateDir, "p", "r1", p);
    expect(readSideRecord(stateDir, "p", "r1")!.autoResumedAt).toBeDefined();
    noteSidePrompt(stateDir, "p", "r1", "keep going");
    expect(readSideRecord(stateDir, "p", "r1")!.autoResumedAt).toBeUndefined();
  });

  it("lists live tabs and open records; --all adds finished; untracked live tabs still show", () => {
    const rs = [rec({ name: "a" }), rec({ name: "b", state: "finished", finishedBy: "close" })];
    const live = [{ name: "a", surfaceId: "s:a" }, { name: "old", surfaceId: "s:o" }];
    expect(sideListRows(rs, live).map((r) => [r.name, r.state, r.live])).toEqual([["a", "open", true], ["old", "untracked", true]]);
    expect(sideListRows(rs, live, true).map((r) => r.name)).toEqual(["a", "b", "old"]);
  });

  it("listSideRecords reads every record, oldest first", () => {
    writeSideRecord(stateDir, rec({ name: "n2", createdAt: "2026-12-07T02:00:00.000Z" }));
    writeSideRecord(stateDir, rec({ name: "n1", createdAt: "2026-12-07T01:00:00.000Z" }));
    expect(listSideRecords(stateDir, "p").map((r) => r.name)).toEqual(["n1", "n2"]);
  });
});

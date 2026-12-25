import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ControlEvent, PaneRef, RuntimeDriver, SquadrantConfig, TaskRecord } from "@squadrant/shared";
import {
  runCrewSpawn, runCrewResume, findCrewTask, writeCrewResumeInfo, readCrewResumeInfo,
  type CrewSpawnDeps, type CrewResumeDeps, type ResolvedAgent,
} from "../crew-spawn.js";
import { reduce } from "../state-machine.js";

// #1064: `crew resume` reopens the same task through the same launch as spawn.

const PROJECT = "proj";
let stateDir = "";
let repo = "";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

function config(over: Partial<SquadrantConfig["defaults"]> = {}): SquadrantConfig {
  return {
    projects: { [PROJECT]: { path: repo, captainName: "proj-captain" } },
    defaults: { maxCrew: 5, worktreeDir: ".worktrees", permissions: { crew: "auto" }, roles: {}, ...over },
  } as unknown as SquadrantConfig;
}

function fakeRuntime(surfaces: Array<{ title: string; surfaceId: string }> = []) {
  const lines: string[] = [];
  const runtime = {
    status: vi.fn(async () => ({ id: "ws:1" })),
    listSurfaces: vi.fn(async () => surfaces.map((s) => ({ workspaceId: "ws:1", ...s }))),
    newPane: vi.fn(async (o: { workspaceId: string; title: string }): Promise<PaneRef> => ({ workspaceId: o.workspaceId, surfaceId: "s:new" })),
    sendToPane: vi.fn(async (_p: unknown, line: string) => { lines.push(line); }),
    readPaneScreen: vi.fn(async () => ""),
    closePane: vi.fn(async () => {}),
    paneProgram: vi.fn(async (): Promise<string | null | undefined> => null),
  };
  return { runtime: runtime as unknown as RuntimeDriver, lines, raw: runtime };
}

/** A claude-shaped command so the spawn and resume launch lines can be compared verbatim. */
function fakeAgent() {
  const calls: Array<Record<string, unknown>> = [];
  const agent: ResolvedAgent = {
    name: "claude",
    templateSuffix: "claude",
    buildCommand: (o) => {
      calls.push({ ...o });
      const { sessionId, resumeSessionId, initPromptFile, prompt: _p, ...rest } = o as Record<string, unknown>;
      return `claude ${resumeSessionId ? `--resume ${resumeSessionId}` : `--session-id ${sessionId}`} ${JSON.stringify(rest)}${initPromptFile ? ` "$(cat ${initPromptFile})"` : ""}`;
    },
  };
  return { agent, calls };
}

let dispatched: TaskRecord | undefined;

/** A long launch line is spilled to a script (boundedLaunchLine); compare what the shell would run. */
function launched(line: string): string {
  const m = line.match(/^eval "\$\(cat '([^']+)'/);
  return m ? fs.readFileSync(m[1], "utf-8").trim() : line;
}

function spawnDeps(runtime: RuntimeDriver, agent: ResolvedAgent): CrewSpawnDeps {
  return {
    runtime,
    resolveAgent: () => agent,
    dispatchCrew: vi.fn(async (o) => {
      dispatched = {
        id: "a1b2c3d4-0000-4000-8000-000000000001", name: o.name, project: o.project, provider: "claude", mode: "interactive",
        state: "submitted", task: o.task, cwd: o.cwd, sessionId: o.sessionId, messagingSocketPath: o.messagingSocketPath,
        createdAt: 1, lastHeartbeat: 1, lastEvent: "dispatch", heartbeatBudgetMs: 300000, attempts: [],
      };
      return dispatched;
    }),
    writeSettingsLocal: vi.fn(),
    writeOpencodeConfig: vi.fn(() => ""),
    sendFirstTurn: vi.fn(async () => ({ delivered: true })),
    watchClaudeBoot: vi.fn(async () => ({ booted: true })),
    getFreePort: vi.fn(async () => 1),
    sendCodexFirstTurn: vi.fn(async () => {}),
    isAgentInstalled: () => true,
  };
}

function resumeDeps(runtime: RuntimeDriver, agent: ResolvedAgent, tasks: TaskRecord[]) {
  const events: ControlEvent[] = [];
  const deps: CrewResumeDeps = {
    runtime,
    resolveAgent: () => agent,
    listTasks: async () => tasks,
    emitEvent: async (_p, e) => { events.push(e); },
    writeSettingsLocal: vi.fn(),
    watchClaudeBoot: vi.fn(async () => ({ booted: true })),
  };
  return { deps, events };
}

async function spawnCrew(name = "c1") {
  const { runtime, lines } = fakeRuntime();
  const { agent, calls } = fakeAgent();
  await runCrewSpawn({ project: PROJECT, task: "Fix the widget.", name, agent: "claude", agentExplicit: true }, config(), spawnDeps(runtime, agent));
  return { line: lines[0], opts: calls[0], task: { ...dispatched!, state: "cancelled" as const } };
}

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "crew-resume-state-"));
  process.env.SQUADRANT_STATE_DIR = stateDir;
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "crew-resume-repo-")));
  git(repo, "init", "-q", "-b", "develop");
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  dispatched = undefined;
});

afterEach(() => {
  delete process.env.SQUADRANT_STATE_DIR;
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
});

describe("crew resume = crew spawn, except the session flag and the first turn (#1064)", () => {
  it("waits for a closing to be over before it touches anything", async () => {
    const spawned = await spawnCrew();
    const { runtime, lines } = fakeRuntime();
    const { deps, events } = resumeDeps(runtime, fakeAgent().agent, [spawned.task]);
    let over!: () => void;
    deps.waitForClosing = vi.fn(() => new Promise<void>((r) => { over = r; }));
    const p = runCrewResume({ project: PROJECT, target: "c1" }, config(), deps);
    await vi.waitFor(() => expect(deps.waitForClosing).toHaveBeenCalledWith(spawned.task.id));
    expect([events, lines]).toEqual([[], []]);
    over();
    await p;
    expect(events.map((e) => e.type)).toEqual(["task.reopened"]);
  });

  it("launch argv and env equal spawn's except --resume <id> for --session-id <id> and no init prompt", async () => {
    const spawned = await spawnCrew();
    const { runtime, lines } = fakeRuntime();
    const { agent, calls } = fakeAgent();
    const { deps } = resumeDeps(runtime, agent, [spawned.task]);
    await runCrewResume({ project: PROJECT, target: "c1" }, config(), deps);

    const { sessionId, initPromptFile, ...spawnRest } = spawned.opts;
    const { resumeSessionId, ...resumeRest } = calls[0];
    expect(resumeSessionId).toBe(sessionId);
    expect(initPromptFile).toBeTruthy();
    expect(resumeRest).toEqual(spawnRest); // same flags, socket, settings, add-dir, model, name…
    const id = String(sessionId);
    expect(launched(lines[0])).toBe(launched(spawned.line).replace(`--session-id ${id}`, `--resume ${id}`).replace(/ "\$\(cat [^)]*\)"/, ""));
    expect(launched(lines[0])).toContain(`SQUADRANT_CREW_TASK_ID=${spawned.task.id} SQUADRANT_CREW_PROJECT=${PROJECT}`);
  });

  it("reopens the SAME task to awaiting-input without a message, and reuses its messaging socket", async () => {
    const spawned = await spawnCrew();
    const { runtime } = fakeRuntime();
    const { agent, calls } = fakeAgent();
    const { deps, events } = resumeDeps(runtime, agent, [spawned.task]);
    const r = await runCrewResume({ project: PROJECT, target: spawned.task.id.slice(0, 8) }, config(), deps);
    expect(r.state).toBe("awaiting-input");
    expect(r.task.id).toBe(spawned.task.id);
    expect(events).toEqual([{ type: "task.reopened", id: spawned.task.id, awaitingInput: true }]);
    expect(calls[0].messagingSocketPath).toBe(spawned.task.messagingSocketPath);
  });

  it("with --message: the message is the launch-time next turn and the task reopens to working", async () => {
    const spawned = await spawnCrew();
    const { runtime } = fakeRuntime();
    const { agent, calls } = fakeAgent();
    const { deps, events } = resumeDeps(runtime, agent, [spawned.task]);
    const r = await runCrewResume({ project: PROJECT, target: "c1", message: "Apply the review fixes." }, config(), deps);
    expect(r.state).toBe("working");
    expect(events).toEqual([{ type: "task.reopened", id: spawned.task.id }]);
    const file = String(calls[0].initPromptFile);
    expect(path.basename(file)).toBe("resume.md");
    const text = fs.readFileSync(file, "utf-8");
    expect(text).toContain("Apply the review fixes.");
    expect(text).toContain(`captain:${PROJECT}`);
  });

  it("recreates a pruned worktree on the branch recorded at close (the crew may have switched branches)", async () => {
    const spawned = await spawnCrew();
    const wt = spawned.task.cwd!;
    git(wt, "checkout", "-q", "-b", "feat/widget");
    writeCrewResumeInfo(PROJECT, spawned.task.id, { branch: "feat/widget" });
    git(repo, "worktree", "remove", "--force", wt);
    expect(readCrewResumeInfo(PROJECT, spawned.task.id)?.backend).toBe("native"); // merged, not overwritten
    const { runtime } = fakeRuntime();
    const { agent } = fakeAgent();
    await runCrewResume({ project: PROJECT, target: "c1" }, config(), resumeDeps(runtime, agent, [spawned.task]).deps);
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feat/widget");
  });

  it("refuses when the pruned worktree's branch is gone, before reopening anything", async () => {
    const spawned = await spawnCrew();
    const wt = spawned.task.cwd!;
    git(repo, "worktree", "remove", "--force", wt);
    git(repo, "branch", "-D", "crew/c1");
    const { runtime, raw } = fakeRuntime();
    const { agent } = fakeAgent();
    const { deps, events } = resumeDeps(runtime, agent, [spawned.task]);
    await expect(runCrewResume({ project: PROJECT, target: "c1" }, config(), deps)).rejects.toThrow(/branch 'crew\/c1' no longer exists/);
    expect(events).toEqual([]);
    expect(raw.newPane).not.toHaveBeenCalled();
  });
});

describe("crew resume refusals (#1064)", () => {
  const base: TaskRecord = {
    id: "ffff0000-0000-4000-8000-000000000009", name: "c9", project: PROJECT, provider: "claude", mode: "interactive", state: "done",
    task: "t", sessionId: "s-1", messagingSocketPath: "/tmp/cc-socks/squadrant-test-c9.sock",
    createdAt: 1, lastHeartbeat: 1, lastEvent: "task.done", heartbeatBudgetMs: 1, attempts: [],
  };

  async function refuse(tasks: TaskRecord[], surfaces: Array<{ title: string; surfaceId: string }>, target: string, cfg = config(), program: string | null = "claude") {
    const { runtime, raw } = fakeRuntime(surfaces);
    raw.paneProgram.mockResolvedValue(program);
    const { agent } = fakeAgent();
    const { deps, events } = resumeDeps(runtime, agent, tasks);
    const p = runCrewResume({ project: PROJECT, target }, cfg, deps);
    await p.catch(() => {});
    expect(events).toEqual([]);
    expect(raw.newPane).not.toHaveBeenCalled();
    return p;
  }

  beforeEach(() => { base.cwd = repo; });

  it("a live crew with that name (never twice)", async () => {
    await expect(refuse([base], [{ title: `🔧 ${PROJECT}:c9`, surfaceId: "s:9" }], "c9")).rejects.toThrow(/already open/);
  });

  it("#1306: a dead tab with only a shell is closed and the crew resumed", async () => {
    const { runtime, raw } = fakeRuntime([{ title: `🔧 ${PROJECT}:c9`, surfaceId: "s:9" }]);
    const { agent } = fakeAgent();
    const { deps } = resumeDeps(runtime, agent, [base]);
    await runCrewResume({ project: PROJECT, target: "c9" }, config(), deps);
    expect(raw.closePane).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: "s:9" }));
    expect(raw.newPane).toHaveBeenCalledTimes(1);
  });

  it("#1306: a launch that fails leaves the task failed, not open", async () => {
    const { runtime, raw } = fakeRuntime();
    raw.newPane.mockRejectedValue(new Error("cmux is gone"));
    const { agent } = fakeAgent();
    const { deps, events } = resumeDeps(runtime, agent, [base]);
    await expect(runCrewResume({ project: PROJECT, target: "c9" }, config(), deps)).rejects.toThrow("cmux is gone");
    expect(events.at(-1)).toMatchObject({ type: "task.failed", error: "resume failed: cmux is gone" });
  });

  it("#1306: claude does not come up: an error, no terminal event, so a late claude still lands on an open task", async () => {
    const { runtime } = fakeRuntime();
    const { agent } = fakeAgent();
    const { deps, events } = resumeDeps(runtime, agent, [base]);
    deps.watchClaudeBoot = async () => ({ booted: false });
    await expect(runCrewResume({ project: PROJECT, target: "c9" }, config(), deps)).rejects.toThrow(/claude did not come up in the tab .*c9.*comes up late/s);
    expect(events.map((e) => e.type)).toEqual(["task.reopened"]);
  });

  it("#1306: an agent that runs the session counts as resumed, registered or not", async () => {
    const { runtime } = fakeRuntime();
    const { agent } = fakeAgent();
    const { deps } = resumeDeps(runtime, agent, [base]);
    deps.watchClaudeBoot = async () => ({ booted: false });
    let asked = 0;
    deps.agentRuns = () => ++asked > 1; // not before the launch, running after it
    await expect(runCrewResume({ project: PROJECT, target: "c9" }, config(), deps)).resolves.toBeTruthy();
  });

  it("#1311: a resume right after a spawn is refused: the session is being started", async () => {
    const { runtime, raw } = fakeRuntime();
    const { agent } = fakeAgent();
    let booted!: (v: { booted: boolean }) => void;
    const first = runCrewSpawn({ project: PROJECT, task: "Fix the widget.", name: "c1", agent: "claude", agentExplicit: true }, config(), { ...spawnDeps(runtime, agent), watchClaudeBoot: () => new Promise<{ booted: boolean }>((r) => { booted = r; }) });
    await vi.waitFor(() => expect(booted).toBeDefined());
    const { deps } = resumeDeps(runtime, agent, [dispatched!]);
    await expect(runCrewResume({ project: PROJECT, target: "c1" }, config(), deps)).rejects.toThrow(/Crew 'c1' is being started/);
    expect(raw.closePane).not.toHaveBeenCalled();
    booted({ booted: true });
    await first;
    await expect(runCrewResume({ project: PROJECT, target: "c1" }, config(), deps)).resolves.toBeTruthy();
  });

  it("#1311: a second resume while the first boots is refused and leaves its tab alone", async () => {
    const { runtime, raw } = fakeRuntime();
    const { agent } = fakeAgent();
    const { deps } = resumeDeps(runtime, agent, [base]);
    let booted!: (v: { booted: boolean }) => void;
    const slow = { ...deps, watchClaudeBoot: () => new Promise<{ booted: boolean }>((r) => { booted = r; }) };
    const first = runCrewResume({ project: PROJECT, target: "c9" }, config(), slow);
    await vi.waitFor(() => expect(booted).toBeDefined());
    await expect(runCrewResume({ project: PROJECT, target: "c9" }, config(), slow)).rejects.toThrow(/being resumed right now/);
    expect(raw.closePane).not.toHaveBeenCalled();
    booted({ booted: true });
    await first;
    expect(raw.newPane).toHaveBeenCalledTimes(1);
  });

  it("#1306: another program in the tab is left alone", async () => {
    await expect(refuse([base], [{ title: `🔧 ${PROJECT}:c9`, surfaceId: "s:9" }], "c9", config(), "vim")).rejects.toThrow(/runs 'vim'/);
  });

  it("a non-claude crew", async () => {
    await expect(refuse([{ ...base, provider: "opencode" }], [], "c9")).rejects.toThrow(/runs opencode; squadrant can resume only claude/);
  });

  it("a crew without a recorded session", async () => {
    await expect(refuse([{ ...base, sessionId: undefined }], [], "c9")).rejects.toThrow(/no recorded session id/);
  });

  it("maxCrew reached (operator-held crews not counted)", async () => {
    const live = [{ title: `🔧 ${PROJECT}:a`, surfaceId: "s:a" }, { title: `🔧 ${PROJECT}:b`, surfaceId: "s:b" }];
    await expect(refuse([base], live, "c9", config({ maxCrew: 2 }))).rejects.toThrow(/maxCrew reached \(2\/2/);
    const held = { ...base, id: "held-1", name: "b", operatorHold: { since: 1 } };
    const { runtime } = fakeRuntime(live);
    const { agent } = fakeAgent();
    await expect(runCrewResume({ project: PROJECT, target: "c9" }, config({ maxCrew: 2 }), resumeDeps(runtime, agent, [base, held]).deps)).resolves.toBeTruthy();
  });

  it("an unknown crew", async () => {
    await expect(refuse([base], [], "nope")).rejects.toThrow(/No crew task 'nope'/);
  });
});

describe("findCrewTask (#1064)", () => {
  const t = (id: string, name: string, createdAt: number) => ({ id, name, createdAt }) as TaskRecord;
  it("matches a full id or an 8+ char prefix, else the most recent task with that name", () => {
    const tasks = [t("aaaaaaaa-1", "x", 1), t("bbbbbbbb-2", "x", 5), t("cccccccc-3", "y", 3)];
    expect(findCrewTask(tasks, "aaaaaaaa")?.id).toBe("aaaaaaaa-1");
    expect(findCrewTask(tasks, "cccccccc-3")?.id).toBe("cccccccc-3");
    expect(findCrewTask(tasks, "x")?.id).toBe("bbbbbbbb-2");
    expect(findCrewTask(tasks, "aaaa")).toBeUndefined();
  });
});

describe("task.reopened state transitions (#1064)", () => {
  const rec = { id: "t", state: "done", attempts: [], lastHeartbeat: 0, lastEvent: "task.done", error: "x" } as unknown as TaskRecord;
  it.each(["done", "failed", "cancelled"] as const)("%s → awaiting-input without a message, working with one", (state) => {
    expect(reduce({ ...rec, state }, { type: "task.reopened", id: "t", awaitingInput: true }, 5).state).toBe("awaiting-input");
    expect(reduce({ ...rec, state }, { type: "task.reopened", id: "t" }, 5).state).toBe("working");
    expect(reduce({ ...rec, state }, { type: "task.reopened", id: "t", awaitingInput: true }, 5).error).toBeUndefined();
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { spawn } from "node:child_process";

const newPane = vi.hoisted(() => vi.fn());
const sendToPane = vi.hoisted(() => vi.fn());
const closePane = vi.hoisted(() => vi.fn());
const readPaneScreen = vi.hoisted(() => vi.fn());
const listSurfaces = vi.hoisted(() => vi.fn());
const status = vi.hoisted(() => vi.fn());
const buildCommand = vi.hoisted(() => vi.fn());
const probe = vi.hoisted(() => vi.fn());
const sendFirstTurnWhenReadyMock = vi.hoisted(() => vi.fn());
const sendKeyToPane = vi.hoisted(() => vi.fn());
const pasteToPane = vi.hoisted(() => vi.fn());
const readModalOptionsMock = vi.hoisted(() => vi.fn());

vi.mock("@squadrant/workspaces", () => ({
  globalClaudeHooksInstalled: () => false,
  createCmuxDriver: () => ({
    name: "cmux",
    probe,
    list: vi.fn(),
    status,
    spawn: vi.fn(),
    send: vi.fn(),
    sendKey: vi.fn(),
    readScreen: vi.fn(),
    stop: vi.fn(),
    newPane,
    closePane,
    sendToPane,
    pasteToPane,
    sendKeyToPane,
    readPaneScreen,
    listSurfaces,
  }),
  RuntimeRegistry: class {
    constructor(private drivers: Record<string, unknown>) {}
    forProject() { return this.drivers.cmux; }
    global() { return this.drivers.cmux; }
    get(name: string) { return this.drivers[name]; }
    async probeAll() { return {}; }
  },
  // Thin mock implementations of moved helpers — delegate to hoisted vi.fn()s so
  // existing runCrewSpawn / runCrewClose / runCrewList tests work unchanged.
  listProjectCrews: async (_runtime: unknown, workspaceId: string, project: string) => {
    const surfaces: Array<{ title?: string }> = await listSurfaces(workspaceId);
    return surfaces.filter((s) => s.title?.startsWith(`🔧 ${project}:`));
  },
  findCrew: async (_runtime: unknown, workspaceId: string, project: string, name: string) => {
    const want = `🔧 ${project}:${name}`;
    const surfaces: Array<{ title?: string }> = await listSurfaces(workspaceId);
    return surfaces.find((s) => s.title === want) ?? null;
  },
  resolveCaptainWorkspace: async (project: string) => {
    const config = loadConfig();
    const proj = config.projects[project];
    if (!proj) throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);
    const ws = await status(proj.captainName);
    if (!ws) throw new Error(`Captain workspace '${proj.captainName}' is not running. Run 'squadrant launch ${project}' first.`);
    return { runtime: { newPane, closePane, sendToPane, pasteToPane, sendKeyToPane, readPaneScreen, listSurfaces, status }, workspaceId: ws.id };
  },
  sendFirstTurnWhenReady: sendFirstTurnWhenReadyMock,
  confirmedSendToPane: async (_runtime: unknown, pane: unknown, msg: string) => {
    await sendToPane(pane, msg);
    return { delivered: true };
  },
  paneHasOpenModal: async () => false,
  readModalOptions: readModalOptionsMock,
  getFreePort: vi.fn().mockResolvedValue(12345),
}));

const loadConfig = vi.hoisted(() => vi.fn());
const addWorktree = vi.hoisted(() => vi.fn());
const removeWorktree = vi.hoisted(() => vi.fn());
const worktreeDirtyFiles = vi.hoisted(() => vi.fn().mockReturnValue([]));
const resolveWorktreeBase = vi.hoisted(() => vi.fn().mockReturnValue("develop"));
vi.mock("@squadrant/shared", async () => {
  const actual = await vi.importActual<typeof import("@squadrant/shared")>("@squadrant/shared");
  return { ...actual, loadConfig, resolveHome: (p: string) => p, addWorktree, removeWorktree, resolveWorktreeBase, worktreeDirtyFiles };
});

const claudeDriver = vi.hoisted(() => ({
  name: "claude",
  templateSuffix: "claude",
  probe: vi.fn(),
  buildCommand,
}));

vi.mock("@squadrant/agents", () => ({
  movedSession: () => undefined,
  createClaudeDriver: () => claudeDriver,
  createCodexDriver: () => ({ ...claudeDriver, name: "codex", templateSuffix: "generic" }),
  createGeminiDriver: () => ({ ...claudeDriver, name: "gemini", templateSuffix: "generic" }),
  createOpencodeDriver: () => ({ ...claudeDriver, name: "opencode", templateSuffix: "opencode" }),
  OpencodeHttpChannel: class {
    constructor() {}
    send = vi.fn();
    probe = vi.fn();
    name = "opencode-http";
    agent = "opencode";
  },
  ClaudeReceiptListener: class {
    constructor() {}
    start = vi.fn().mockResolvedValue(undefined);
    stop = vi.fn();
    waitFor = vi.fn();
    onLate = vi.fn();
    address = "uds:/test.sock";
  },
  ClaudePeerChannel: class {
    constructor() {}
    send = vi.fn();
    probe = vi.fn();
    name = "claude-peer";
    agent = "claude";
  },
  readClaudeStatus: vi.fn(),
  writeLine: vi.fn(),
  CapabilityRegistry: class {
    constructor(private drivers: Record<string, unknown>) {}
    get(name: string) { return this.drivers[name]; }
  },
}));

const squadrantdCall = vi.hoisted(() => vi.fn());
const buildDispatchRequest = vi.hoisted(() => vi.fn());
const sendCodexFirstTurn = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../doctor.js", () => ({ commandExists: () => true }));
vi.mock("../crew-control.js", () => ({
  squadrantdCall,
  buildDispatchRequest,
  sendCodexFirstTurn,
}));

const writePerCrewSettings = vi.hoisted(() => vi.fn());
const writePerCrewSettingsLocal = vi.hoisted(() => vi.fn());
const writePerCrewOpencodeConfig = vi.hoisted(() => vi.fn());
const writeRouterSettings = vi.hoisted(() => vi.fn());
const readGlobalOpencodeModel = vi.hoisted(() => vi.fn());
// Launch-time init prompt: claude registers immediately (no trust panel) in these tests.
const watchClaudeCrewBoot = vi.hoisted(() => vi.fn());
vi.mock("../../lib/first-turn-peer.js", () => ({
  sendClaudeFirstTurnViaPeer: vi.fn(),
  watchClaudeCrewBoot,
}));
vi.mock("../../lib/per-crew-settings.js", () => ({
  writePerCrewSettings,
  writePerCrewSettingsLocal,
  writePerCrewOpencodeConfig,
  writeRouterSettings,
  readGlobalOpencodeModel,
}));


const existsSyncMock = vi.hoisted(() => vi.fn());
const readFileSyncMock = vi.hoisted(() => vi.fn());
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const merged = { ...actual, existsSync: existsSyncMock, readFileSync: readFileSyncMock };
  return { ...merged, default: merged };
});

const resolveCrewRoute = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@squadrant/core")>(),
  resolveCrewRoute,
}));

import { runCrewSpawn, runCrewSend, runCrewRead, runCrewClose, runCrewList, runCrewAnswer } from "../crew.js";

/** The claude init prompt the last spawn wrote (node:fs.readFileSync is mocked in this file). */
async function readInitFile(): Promise<string> {
  const file = buildCommand.mock.calls.at(-1)?.[0]?.initPromptFile as string;
  return (await vi.importActual<typeof import("node:fs")>("node:fs")).readFileSync(file, "utf8");
}
import { reapCrewChildren } from "@squadrant/core";

const baseConfig = {
  commandName: "command",
  hubVault: "~/hub",
  projects: {
    brove: { path: "/tmp/brove", captainName: "brove-captain", spokeVault: "~/hub/spokes/brove", host: "local" },
  },
  defaults: { maxCrew: 5, worktreeDir: ".worktrees", teammateMode: "in-process", permissions: {} },
  metrics: { enabled: false, path: "" },
};

describe("squadrant crew spawn", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    newPane.mockReset();
    sendToPane.mockReset();
    closePane.mockReset();
    readPaneScreen.mockReset();
    // Staged boot: first read (the call-site preLaunch snapshot) shows the
    // un-entered launch line; subsequent reads show a stable TUI prompt that
    // has advanced past it, so sendFirstTurnWhenReady's readiness gate fires.
    let reads = 0;
    readPaneScreen.mockImplementation(async () => {
      reads++;
      if (reads === 1) return "booting…";
      if (reads <= 4) return "> ready";
      return "> ready\nworking…";
    });
    listSurfaces.mockReset();
    status.mockReset();
    buildCommand.mockReset();
    loadConfig.mockReset();
    squadrantdCall.mockReset();
    buildDispatchRequest.mockReset();
    sendCodexFirstTurn.mockReset();
    sendCodexFirstTurn.mockResolvedValue(undefined);
    writePerCrewSettings.mockReset();
    writePerCrewSettingsLocal.mockReset();
    writePerCrewSettingsLocal.mockReturnValue("/tmp/brove/.claude/settings.local.json");
    writeRouterSettings.mockReset();
    writeRouterSettings.mockReturnValue("/tmp/per-crew/router-settings.json");
    writePerCrewOpencodeConfig.mockReset();
    writePerCrewOpencodeConfig.mockReturnValue("/tmp/per-crew/opencode.json");
    addWorktree.mockReset();
    // Default: worktree isolation is now the default (#296) — return a reasonable path so tests
    // that don't explicitly opt out don't fail trying to use an undefined cwd.
    addWorktree.mockReturnValue("/tmp/brove/.worktrees/brove-crew-1");
    removeWorktree.mockReset();
    existsSyncMock.mockReset();
    readFileSyncMock.mockReset();
    // Default: pretend the codex role template is absent so older tests that
    // don't care about role injection still pass unchanged.
    existsSyncMock.mockReturnValue(false);
    resolveCrewRoute.mockReset();
    // Default: no routing match (fall through to existing defaults).
    resolveCrewRoute.mockReturnValue(null);
    watchClaudeCrewBoot.mockReset();
    watchClaudeCrewBoot.mockResolvedValue({ booted: true });
    sendFirstTurnWhenReadyMock.mockReset();
    sendFirstTurnWhenReadyMock.mockImplementation(async (_: unknown, pane: unknown, task: string) => {
      await sendToPane(pane, task);
      return { delivered: true };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("spawns a Claude crew through the daemon, env-prefixes the CLI, sends the task after boot", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --append-system-prompt-file /tmp/crew.md");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-cl1" } }));
    squadrantdCall.mockResolvedValue({ id: "task-cl1", project: "brove", provider: "claude", mode: "interactive" });

    const promise = runCrewSpawn({ project: "brove", task: "do the thing" });
    await vi.advanceTimersByTimeAsync(3000);
    const result = await promise;

    // Daemon dispatched FIRST, before the cmux tab.
    expect(buildDispatchRequest).toHaveBeenCalledWith(expect.objectContaining({
      provider: "claude",
      mode: "interactive",
      project: "brove",
      cwd: "/tmp/brove/.worktrees/brove-crew-1",
      task: "do the thing",
    }));
    // #472: hooks installed (writeSettingsLocal mock succeeds) → UserPromptSubmit is
    // sole confirmation source; scrape does NOT emit task.first-turn.confirmed.
    expect(squadrantdCall).toHaveBeenCalledTimes(1); // dispatch only
    // Squadrant hooks written to .claude/settings.local.json (auto-loaded source) inside the worktree.
    expect(writePerCrewSettingsLocal).toHaveBeenCalledWith(expect.objectContaining({
      projectCwd: "/tmp/brove/.worktrees/brove-crew-1",
    }));
    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({
      interactive: true,
    }));
    // No --settings flag — hooks come from .claude/settings.local.json.
    expect(buildCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      settingsPath: expect.any(String),
    }));
    expect(newPane).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "workspace:5",
      direction: "tab",
      title: "🔧 brove:crew-1",
    }));
    // First sendToPane carries the env-prefix + CLI command in one line.
    expect(sendToPane.mock.calls[0]?.[1]).toContain("SQUADRANT_CREW_TASK_ID=task-cl1");
    expect(sendToPane.mock.calls[0]?.[1]).toContain("SQUADRANT_CREW_PROJECT=brove");
    expect(sendToPane.mock.calls[0]?.[1]).toContain("claude --append-system-prompt-file /tmp/crew.md");
    // The first prompt is a launch arg (init.md), not a second pane send; the
    // session id is pre-generated and shared by dispatch and launch.
    expect(sendToPane).toHaveBeenCalledTimes(1);
    const sessionId = buildDispatchRequest.mock.calls[0][0].sessionId;
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ sessionId, initPromptFile: expect.stringMatching(/brove\/task-cl1\/init\.md$/) }));
    const init = await readInitFile();
    expect(init).toContain("do the thing");
    expect(init).toContain("--task-id task-cl1");
    expect(init).toContain("--project brove");
    expect(result.title).toBe("🔧 brove:crew-1");
  });

  it("default spawn creates an isolated worktree and spawns the crew with its path as cwd", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --append-system-prompt-file /tmp/crew.md");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-wt1" } }));
    squadrantdCall.mockResolvedValue({ id: "task-wt1", project: "brove", provider: "claude", mode: "interactive" });
    const wtPath = "/tmp/brove/.worktrees/brove-crew-1";
    addWorktree.mockReturnValue(wtPath);

    const promise = runCrewSpawn({ project: "brove", task: "do the thing" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    // Worktree created from config.worktreeDir, off the develop base branch.
    expect(addWorktree).toHaveBeenCalledWith({
      repoRoot: "/tmp/brove",
      worktreeDir: ".worktrees",
      project: "brove",
      name: "crew-1",
      base: "develop",
    });
    // The crew runs in the worktree, not the shared root checkout.
    expect(buildDispatchRequest).toHaveBeenCalledWith(expect.objectContaining({ cwd: wtPath }));
    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ workdir: wtPath }));
    expect(writePerCrewSettingsLocal).toHaveBeenCalledWith(expect.objectContaining({ projectCwd: wtPath }));
  });

  it("a crew of a stacked card starts from the branch it is given (t94)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-wt2" } }));
    squadrantdCall.mockResolvedValue({ id: "task-wt2", project: "brove", provider: "claude", mode: "interactive" });
    const promise = runCrewSpawn({ project: "brove", task: "do the thing", base: "crew/t1" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;
    expect(addWorktree).toHaveBeenCalledWith(expect.objectContaining({ base: "crew/t1", stacked: true }));
  });

  it("--shared opt-out skips worktree creation (cwd stays the root checkout)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-shared" } }));
    squadrantdCall.mockResolvedValue({ id: "task-shared" });

    const promise = runCrewSpawn({ project: "brove", task: "do the thing", shared: true });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(addWorktree).not.toHaveBeenCalled();
    expect(buildDispatchRequest).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/tmp/brove" }));
    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ workdir: "/tmp/brove" }));
  });

  it("--worktree threads a custom config.worktreeDir into worktree creation", async () => {
    loadConfig.mockReturnValue({
      ...baseConfig,
      defaults: { ...baseConfig.defaults, worktreeDir: ".wt" },
    });
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-wtc" } }));
    squadrantdCall.mockResolvedValue({ id: "task-wtc" });
    addWorktree.mockReturnValue("/tmp/brove/.wt/brove-crew-1");

    const promise = runCrewSpawn({ project: "brove", task: "task" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(addWorktree).toHaveBeenCalledWith(expect.objectContaining({ worktreeDir: ".wt" }));
  });

  it("claude crew: launch command starts with cd into worktree path (default isolation)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --append-system-prompt-file /tmp/crew.md");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-wtcd" } }));
    squadrantdCall.mockResolvedValue({ id: "task-wtcd", project: "brove", provider: "claude", mode: "interactive" });
    const wtPath = "/tmp/brove/.worktrees/brove-crew-1";
    addWorktree.mockReturnValue(wtPath);

    const promise = runCrewSpawn({ project: "brove", task: "feature work" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    const launchCmd: string = sendToPane.mock.calls[0]?.[1];
    // Shell must cd into the worktree before launching the agent (#279).
    expect(launchCmd).toMatch(/^cd '\/tmp\/brove\/\.worktrees\/brove-crew-1' && /);
  });

  it("--shared claude crew: launch command starts with cd into main checkout (no-op harmless)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-nowt2" } }));
    squadrantdCall.mockResolvedValue({ id: "task-nowt2", project: "brove", provider: "claude", mode: "interactive" });

    const promise = runCrewSpawn({ project: "brove", task: "small fix", shared: true });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    const launchCmd: string = sendToPane.mock.calls[0]?.[1];
    // Non-worktree: cwd is proj.path — cd is a no-op but still issued for uniformity.
    expect(launchCmd).toMatch(/^cd '\/tmp\/brove' && /);
  });

  it("opencode crew: launch command starts with cd into worktree path (default isolation)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("opencode");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-ocwt" } }));
    squadrantdCall.mockResolvedValue({ id: "task-ocwt", project: "brove", provider: "opencode", mode: "interactive" });
    const wtPath = "/tmp/brove/.worktrees/brove-crew-1";
    addWorktree.mockReturnValue(wtPath);

    const promise = runCrewSpawn({ project: "brove", task: "feature work", agent: "opencode", agentExplicit: true });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    const launchCmd: string = sendToPane.mock.calls[0]?.[1];
    // Shell must cd into the worktree before launching opencode (#279).
    expect(launchCmd).toMatch(/^cd '\/tmp\/brove\/\.worktrees\/brove-crew-1' && /);
  });

  it("auto-names the next crew based on existing tabs (crew-1 + crew-3 → crew-2)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
      { workspaceId: "workspace:5", surfaceId: "surface:12", title: "🔧 brove:crew-3" },
    ]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:13" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-an" } }));
    squadrantdCall.mockResolvedValue({ id: "task-an" });

    const promise = runCrewSpawn({ project: "brove", task: "task" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(newPane).toHaveBeenCalledWith(expect.objectContaining({ title: "🔧 brove:crew-2" }));
  });

  it("respects --name and refuses if a crew with that name already exists", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:fix-typos" },
    ]);

    await expect(runCrewSpawn({ project: "brove", task: "x", name: "fix-typos" }))
      .rejects.toThrow(/already exists/);
  });

  it("spawns an opencode crew through the daemon, sets env vars + OPENCODE_CONFIG, sends task after boot", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("opencode");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-oc1" } }));
    squadrantdCall.mockResolvedValue({ id: "task-oc1", project: "brove", provider: "opencode", mode: "interactive" });

    const promise = runCrewSpawn({ project: "brove", task: "do the thing", agent: "opencode" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    // Daemon dispatched FIRST, before the cmux tab.
    expect(buildDispatchRequest).toHaveBeenCalledWith(expect.objectContaining({
      provider: "opencode",
      mode: "interactive",
      project: "brove",
      cwd: "/tmp/brove/.worktrees/brove-crew-1",
      task: "do the thing",
      budgetMs: 86400000,
    }));
    expect(squadrantdCall).toHaveBeenCalledTimes(2); // dispatch + task.first-turn.confirmed
    // Per-crew opencode config uses the daemon-assigned taskId.
    expect(writePerCrewOpencodeConfig).toHaveBeenCalledWith(expect.objectContaining({
      project: "brove",
      taskId: "task-oc1",
    }));
    // CP3 default unchanged: without --approval, bash is NOT gated.
    expect(writePerCrewOpencodeConfig.mock.calls[0][0].gateBash).toBeFalsy();
    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ interactive: true }));
    expect(newPane).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "workspace:5",
      direction: "tab",
      title: "🔧 brove:crew-1",
    }));
    // First sendToPane carries env-prefix + CLI command.
    expect(sendToPane.mock.calls[0]?.[1]).toContain("SQUADRANT_CREW_TASK_ID=task-oc1");
    expect(sendToPane.mock.calls[0]?.[1]).toContain("SQUADRANT_CREW_PROJECT=brove");
    expect(sendToPane.mock.calls[0]?.[1]).toContain("OPENCODE_CONFIG=/tmp/per-crew/opencode.json");
    expect(sendToPane.mock.calls[0]?.[1]).toContain("opencode");
    // Second sendToPane delivers the task + completion-protocol suffix as the first prompt.
    expect(sendToPane.mock.calls[1]?.[0]).toEqual({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    expect(sendToPane.mock.calls[1]?.[1]).toContain("do the thing");
    expect(sendToPane.mock.calls[1]?.[1]).toContain("--task-id task-oc1");
    expect(sendToPane.mock.calls[1]?.[1]).toContain("--project brove");
  });

  it("--approval gates bash for opencode crews (CP3 opt-in → gateBash:true)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("opencode");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-oc2" } }));
    squadrantdCall.mockResolvedValue({ id: "task-oc2", project: "brove", provider: "opencode", mode: "interactive" });

    const promise = runCrewSpawn({ project: "brove", task: "do it", agent: "opencode", approval: true });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(writePerCrewOpencodeConfig).toHaveBeenCalledWith(expect.objectContaining({ gateBash: true }));
  });

  it("--agent codex routes through the control-plane daemon and opens an attach tab in the captain", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-abc" } }));
    squadrantdCall.mockResolvedValue({ id: "task-abc", project: "brove", provider: "codex", mode: "interactive" });

    const result = await runCrewSpawn({ project: "brove", task: "do the thing", agent: "codex" });

    // dispatch routed via daemon, not buildCommand
    expect(buildDispatchRequest).toHaveBeenCalledWith(expect.objectContaining({
      provider: "codex",
      mode: "interactive",
      project: "brove",
      cwd: "/tmp/brove/.worktrees/brove-crew-1",
      task: "do the thing",
    }));
    expect(squadrantdCall).toHaveBeenCalledTimes(1);
    expect(buildCommand).not.toHaveBeenCalled();
    // tab placed in captain with crew-1 title (same UX as claude)
    expect(newPane).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "workspace:5",
      direction: "tab",
      title: "🔧 brove:crew-1",
    }));
    // sendToPane only opens the renderer; the task arg is delivered to the
    // daemon via sendCodexFirstTurn (attach-socket `say` op), not the tab.
    expect(sendToPane).toHaveBeenCalledTimes(1);
    expect(sendToPane).toHaveBeenCalledWith(
      { workspaceId: "workspace:5", surfaceId: "surface:9" },
      "squadrant crew attach task-abc",
    );
    expect(sendCodexFirstTurn).toHaveBeenCalledWith("task-abc", "📨 captain:brove → task · taskId: task-abc\ndo the thing");
    expect(result.title).toBe("🔧 brove:crew-1");
  });

  it("--agent codex skips the first-turn say when task is the legacy '(interactive)' placeholder", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-noop" } }));
    squadrantdCall.mockResolvedValue({ id: "task-noop" });

    await runCrewSpawn({ project: "brove", task: "(interactive)", agent: "codex" });

    expect(sendCodexFirstTurn).not.toHaveBeenCalled();
  });

  it("--agent codex forwards crew.generic.md role content as roleInstructions on dispatch", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-role" } }));
    squadrantdCall.mockResolvedValue({ id: "task-role" });

    existsSyncMock.mockReturnValue(true);
    readFileSyncMock.mockReturnValue(
      "# Crew Member — Generic Agent\n\nYou are a crew member working on a specific task in a git worktree.\n",
    );

    await runCrewSpawn({ project: "brove", task: "do the thing", agent: "codex" });

    expect(buildDispatchRequest).toHaveBeenCalledWith(expect.objectContaining({
      provider: "codex",
      roleInstructions: expect.stringContaining("You are a crew member"),
    }));
    expect(readFileSyncMock).toHaveBeenCalledWith(
      expect.stringContaining("crew.generic.md"),
      "utf8",
    );
  });

  it("--agent codex --approval propagates approvalPolicy='untrusted' into the dispatch", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-xyz" } }));
    squadrantdCall.mockResolvedValue({ id: "task-xyz" });

    await runCrewSpawn({ project: "brove", task: "task", agent: "codex", approvalPolicy: "untrusted" });

    expect(buildDispatchRequest).toHaveBeenCalledWith(expect.objectContaining({
      approvalPolicy: "untrusted",
    }));
  });

  it("passes the configured crew model when spawn agent matches role agent", async () => {
    loadConfig.mockReturnValue({
      ...baseConfig,
      defaults: {
        ...baseConfig.defaults,
        roles: {
          command: { agent: "claude", model: "opus" },
          captain: { agent: "claude", model: "opus" },
          crew: { agent: "claude", model: "sonnet" },
          exploration: { agent: "claude", model: "haiku" },
        },
      },
    });
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --model sonnet ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-cm" } }));
    squadrantdCall.mockResolvedValue({ id: "task-cm" });

    const promise = runCrewSpawn({ project: "brove", task: "task" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ model: "sonnet" }));
  });

  it("does NOT pass crew model when spawn agent differs from configured role agent", async () => {
    // role config says crew=claude/sonnet, but user spawns with --agent opencode.
    // Model names are agent-specific, so we must NOT pass "sonnet" to opencode.
    // (Codex is excluded — it bypasses buildCommand via the interactive daemon path.)
    loadConfig.mockReturnValue({
      ...baseConfig,
      defaults: {
        ...baseConfig.defaults,
        roles: {
          command: { agent: "claude", model: "opus" },
          captain: { agent: "claude", model: "opus" },
          crew: { agent: "claude", model: "sonnet" },
          exploration: { agent: "claude", model: "haiku" },
        },
      },
    });
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("opencode 'task'");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-oc" } }));
    squadrantdCall.mockResolvedValue({ id: "task-oc" });

    await runCrewSpawn({ project: "brove", task: "task", agent: "opencode" });

    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ model: undefined }));
  });

  it("passes the configured crew permission mode to buildCommand", async () => {
    loadConfig.mockReturnValue({
      ...baseConfig,
      defaults: {
        ...baseConfig.defaults,
        permissions: { command: "auto", captain: "auto", crew: "auto" },
      },
    });
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --permission-mode auto ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-pm" } }));
    squadrantdCall.mockResolvedValue({ id: "task-pm" });

    const promise = runCrewSpawn({ project: "brove", task: "task" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: "auto" }));
  });

  it("falls back to acceptEdits when no crew permission mode is configured", async () => {
    // baseConfig.defaults.permissions = {} → no crew key set.
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-pmf" } }));
    squadrantdCall.mockResolvedValue({ id: "task-pmf" });

    const promise = runCrewSpawn({ project: "brove", task: "task" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: "acceptEdits" }));
  });

  it("respects --direction override", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-d" } }));
    squadrantdCall.mockResolvedValue({ id: "task-d" });

    const promise = runCrewSpawn({ project: "brove", task: "task", direction: "down" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(newPane).toHaveBeenCalledWith(expect.objectContaining({ direction: "down" }));
  });

  it("throws when project is not registered", async () => {
    loadConfig.mockReturnValue({ ...baseConfig, projects: {} });
    await expect(runCrewSpawn({ project: "ghost", task: "x" }))
      .rejects.toThrow(/Project 'ghost' not found/);
  });

  it("throws when captain workspace is not running", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue(null);
    await expect(runCrewSpawn({ project: "brove", task: "x" }))
      .rejects.toThrow(/^Workspace '⚓ brove-workspace' is not running/);
  });

  it("delivered:false returns a warning and does NOT emit task.first-turn.confirmed (#466)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-nd1" } }));
    squadrantdCall.mockResolvedValue({ id: "task-nd1", project: "brove", provider: "claude", mode: "interactive" });
    watchClaudeCrewBoot.mockResolvedValueOnce({ booted: false });

    const promise = runCrewSpawn({ project: "brove", task: "undelivered task" });
    // #745: the daemon's firstTurnConfirmedAt is raced against the scrape for
    // its own full timeout window before the warning fires — advance past that
    // window (squadrantdCall's generic mock never reports firstTurnConfirmedAt).
    await vi.advanceTimersByTimeAsync(101_000);
    expect((await promise).warning).toContain("First turn not delivered");
    // emitEvent must NOT fire when delivery fails
    const kinds = (squadrantdCall.mock.calls as Array<[{ kind: string; event?: { type: string } }]>)
      .map(([r]) => r);
    expect(kinds).not.toContainEqual(expect.objectContaining({ event: { type: "task.first-turn.confirmed", id: "task-nd1" } }));
  });

  // #472: hooks installed (writeSettingsLocal mock succeeds) → scrape does NOT emit.
  it("delivered:true does NOT emit task.first-turn.confirmed from scrape when hooks installed (#472)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-dt1" } }));
    squadrantdCall.mockResolvedValue({ id: "task-dt1", project: "brove", provider: "claude", mode: "interactive" });
    // writePerCrewSettingsLocal default mock returns undefined (no throw) → hooksInstalled=true

    const promise = runCrewSpawn({ project: "brove", task: "delivered task" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    // dispatch only — hook is sole confirmation source
    expect(squadrantdCall).toHaveBeenCalledTimes(1);
    const calls = (squadrantdCall.mock.calls as Array<[{ kind: string; event?: { type: string } }]>).map(([r]) => r);
    expect(calls).not.toContainEqual(expect.objectContaining({ event: { type: "task.first-turn.confirmed" } }));
  });

  // #472 fallback: when writeSettingsLocal throws, scrape emits task.first-turn.confirmed.
  it("emits task.first-turn.confirmed from scrape when writeSettingsLocal fails (fallback) (#472)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-fb1" } }));
    squadrantdCall.mockResolvedValue({ id: "task-fb1", project: "brove", provider: "claude", mode: "interactive" });
    writePerCrewSettingsLocal.mockImplementationOnce(() => { throw new Error("ENOENT"); });

    const promise = runCrewSpawn({ project: "brove", task: "fallback task" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    // dispatch + task.first-turn.confirmed from scrape
    expect(squadrantdCall).toHaveBeenCalledTimes(2);
    expect(squadrantdCall).toHaveBeenNthCalledWith(2, expect.objectContaining({
      kind: "event",
      project: "brove",
      event: { type: "task.first-turn.confirmed", id: "task-fb1" },
    }));
  });

  describe("leveled crew routing (#275)", () => {
    // routing now runs inside @squadrant/core (crew-spawn.ts) via internal relative import;
    // the @squadrant/core mock does NOT intercept it. Tests verify outcome (buildCommand model)
    // and use real config rules so the real resolveCrewRoute returns the expected route.
    const routingConfig = {
      ...baseConfig,
      defaults: {
        ...baseConfig.defaults,
        crewRouting: { rules: [{ match: "refactor", agent: "claude", tier: "hard", model: "sonnet" }] },
      },
    };

    it("uses routed agent+model when no explicit agent/model provided and routing matches", async () => {
      loadConfig.mockReturnValue(routingConfig);
      status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
      listSurfaces.mockResolvedValue([]);
      newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
      buildCommand.mockReturnValue("claude --model sonnet ...");
      buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-route1" } }));
      squadrantdCall.mockResolvedValue({ id: "task-route1" });

      const promise = runCrewSpawn({ project: "brove", task: "refactor the daemon" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;

      // real resolveCrewRoute (in core) matches the rule and applies model=sonnet
      expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ model: "sonnet" }));
    });

    it("explicit --agent overrides routing when agentExplicit=true", async () => {
      // use routingConfig so routing WOULD fire if not suppressed
      loadConfig.mockReturnValue(routingConfig);
      status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
      listSurfaces.mockResolvedValue([]);
      newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
      buildCommand.mockReturnValue("opencode ...");
      buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-oc" } }));
    squadrantdCall.mockResolvedValue({ id: "task-oc" });

      await runCrewSpawn({ project: "brove", task: "refactor the daemon", agent: "opencode", agentExplicit: true });

      // agentExplicit=true suppresses routing — model stays undefined (no override applied)
      expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ model: undefined }));
    });

    it("explicit --model overrides routing model even when agentExplicit is false", async () => {
      // use routingConfig so routing WOULD fire if not suppressed
      loadConfig.mockReturnValue(routingConfig);
      status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
      listSurfaces.mockResolvedValue([]);
      newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
      buildCommand.mockReturnValue("claude --model opus ...");
      buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-modelx" } }));
      squadrantdCall.mockResolvedValue({ id: "task-modelx" });

      const promise = runCrewSpawn({ project: "brove", task: "refactor the daemon", model: "opus" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;

      // explicit model=opus → routing skipped; buildCommand receives the explicit model
      expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ model: "opus" }));
    });

    it("falls through to defaults.roles.crew when routing returns null", async () => {
      loadConfig.mockReturnValue({
        ...baseConfig,
        defaults: {
          ...baseConfig.defaults,
          roles: { crew: { agent: "claude", model: "opus" } },
        },
      });
      status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
      listSurfaces.mockResolvedValue([]);
      newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
      buildCommand.mockReturnValue("claude --model opus ...");
      buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-fallthrough" } }));
      squadrantdCall.mockResolvedValue({ id: "task-fallthrough" });
      resolveCrewRoute.mockReturnValue(null);

      const promise = runCrewSpawn({ project: "brove", task: "some unmatched task" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;

      expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ model: "opus" }));
    });
  });
});


describe("squadrant crew send/read/close/list", () => {
  beforeEach(() => {
    listSurfaces.mockReset();
    status.mockReset();
    sendToPane.mockReset();
    closePane.mockReset();
    readPaneScreen.mockReset();
    loadConfig.mockReset();
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    squadrantdCall.mockReset();
    removeWorktree.mockReset();
  });

  it("send delivers a message to the matching crew tab", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);

    await runCrewSend("brove", "crew-1", "follow up");

    expect(sendToPane).toHaveBeenCalledWith(
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
      expect.stringMatching(/^📨 captain:brove → crew\.send[^\n]*\nfollow up$/),
    );
  });

  it("send throws when crew name is not found", async () => {
    listSurfaces.mockResolvedValue([]);
    await expect(runCrewSend("brove", "ghost", "msg"))
      .rejects.toThrow(/Crew 'ghost' not found/);
  });

  it("send emits task.reopened when the crew's daemon task is terminal", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    // Simulate a daemon with a done task matching the crew name.
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string; project?: string };
      if (r.kind === "list") {
        return [{ id: "task-done-1", name: "crew-1", project: "brove", state: "done", provider: "claude", mode: "interactive", task: "old task", createdAt: 1000, lastHeartbeat: 1000, lastEvent: "task.done", heartbeatBudgetMs: 300000, attempts: [] }];
      }
      return undefined;
    });

    await runCrewSend("brove", "crew-1", "follow up");

    // Should have called list then event (task.reopened)
    expect(squadrantdCall).toHaveBeenCalledWith(expect.objectContaining({ kind: "list", project: "brove" }));
    expect(squadrantdCall).toHaveBeenCalledWith(expect.objectContaining({
      kind: "event",
      project: "brove",
      event: { type: "task.reopened", id: "task-done-1" },
    }));
    expect(sendToPane).toHaveBeenCalledWith(
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
      expect.stringMatching(/^📨 captain:brove → crew\.send[^\n]*\nfollow up$/),
    );
  });

  it("send emits task.started, not task.reopened, when the crew's task is working (non-terminal, #1032)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") {
        return [{ id: "task-w-1", name: "crew-1", project: "brove", state: "working", provider: "claude", mode: "interactive", task: "current", createdAt: 2000, lastHeartbeat: 2000, lastEvent: "task.started", heartbeatBudgetMs: 300000, attempts: [] }];
      }
      return undefined;
    });

    await runCrewSend("brove", "crew-1", "follow up");

    // The list to check state, then task.started (marks the next turn-end as the reply); never a reopen.
    // (#1051: the compact-hold probe comes first and is not part of the state transition.)
    const calls = (squadrantdCall.mock.calls as Array<[{ kind: string; event?: { type: string } }]>).map(([req]) => req).filter((r) => r.kind !== "crew-compact-state" && r.kind !== "plugin-submit");
    expect(calls.map((r) => r.kind)).toEqual(["list", "event"]);
    expect(calls[1].event?.type).toBe("task.started");
    expect(sendToPane).toHaveBeenCalledWith(
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
      expect.stringMatching(/^📨 captain:brove → crew\.send[^\n]*\nfollow up$/),
    );
  });

  it("send tolerates daemon being down (best-effort, caught)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    // Daemon throws on every call.
    squadrantdCall.mockRejectedValue(new Error("daemon unreachable"));

    await runCrewSend("brove", "crew-1", "follow up");

    // sendToPane still fires even with daemon errors.
    expect(sendToPane).toHaveBeenCalledWith(
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
      expect.stringMatching(/^📨 captain:brove → crew\.send[^\n]*\nfollow up$/),
    );
  });

  describe("send to a codex crew (t120)", () => {
    /** The daemon's answers to the requests about codex; the rest is a crew that waits for its next message. */
    function daemon(codex: (req: { kind: string }) => unknown) {
      listSurfaces.mockResolvedValue([{ workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" }]);
      readPaneScreen.mockResolvedValue("what codex wrote");
      squadrantdCall.mockImplementation(async (req: { kind: string }) => {
        if (req.kind === "list") return [{ id: "task-cx", name: "crew-1", project: "brove", state: "awaiting-input", provider: "codex", mode: "interactive", task: "old", createdAt: 1, lastHeartbeat: 1, lastEvent: "", heartbeatBudgetMs: 1, attempts: [] }];
        return req.kind.startsWith("codex-") ? codex(req) : undefined;
      });
    }

    it("goes through the daemon, which gets time for a codex that has to start first", async () => {
      daemon((r) => r.kind === "codex-asks" ? { asks: false } : { taken: true });
      await runCrewSend("brove", "crew-1", "follow up");
      expect(squadrantdCall).toHaveBeenCalledWith({ kind: "codex-say", taskId: "task-cx", text: expect.stringMatching(/\nfollow up$/) }, { timeoutMs: 30_000 });
      expect(sendToPane).not.toHaveBeenCalled();
    });

    it("says what to do when an older daemon runs, which does not know the request", async () => {
      daemon(() => { throw new Error("unhandled request kind"); });
      await expect(runCrewSend("brove", "crew-1", "follow up")).rejects.toThrow(/NOT delivered.*older.*squadrant heal daemon/s);
      expect(squadrantdCall).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "event" }));
    });

    it("says that the message may have arrived when no answer came", async () => {
      daemon((r) => { if (r.kind === "codex-asks") return { asks: false }; throw new Error("control plane unavailable: request timed out"); });
      await expect(runCrewSend("brove", "crew-1", "follow up")).rejects.toThrow(/may have arrived.*crew read brove crew-1/s);
    });
  });

  it("read returns the crew's screen content", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    readPaneScreen.mockResolvedValue("crew screen text");

    const text = await runCrewRead("brove", "crew-1");
    expect(text).toBe("crew screen text");
  });

  it("close shuts the crew tab", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);

    await runCrewClose("brove", "crew-1");

    expect(closePane).toHaveBeenCalledWith({
      workspaceId: "workspace:5",
      surfaceId: "surface:10",
      title: "🔧 brove:crew-1",
    });
  });

  it("close refuses to close pane or emit event if the worktree is dirty, throwing instead", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    const wtPath = "/tmp/brove/.worktrees/brove-crew-1";
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") {
        return [{ id: "task-wt-1", name: "crew-1", project: "brove", state: "working", provider: "claude", mode: "interactive", task: "task", cwd: wtPath, createdAt: 1000, lastHeartbeat: 1000, lastEvent: "task.started", heartbeatBudgetMs: 300000, attempts: [] }];
      }
      return undefined;
    });

    worktreeDirtyFiles.mockReturnValueOnce(["uncommitted.txt"]);

    await expect(runCrewClose("brove", "crew-1")).rejects.toThrow(/uncommitted files/i);

    // Verify it NEVER emitted an event
    expect(squadrantdCall).not.toHaveBeenCalledWith(expect.objectContaining({ 
      kind: "event", 
    }));
    expect(closePane).not.toHaveBeenCalled();
    expect(removeWorktree).not.toHaveBeenCalled();
  });

  it("close removes the crew's worktree when its task ran in one (cwd != root)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    const wtPath = "/tmp/brove/.worktrees/brove-crew-1";
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") {
        return [{ id: "task-wt-1", name: "crew-1", project: "brove", state: "done", provider: "claude", mode: "interactive", task: "task", cwd: wtPath, createdAt: 1000, lastHeartbeat: 1000, lastEvent: "task.done", heartbeatBudgetMs: 300000, attempts: [] }];
      }
      return undefined;
    });

    await runCrewClose("brove", "crew-1");

    expect(removeWorktree).toHaveBeenCalledWith("/tmp/brove", wtPath, undefined);
    expect(closePane).toHaveBeenCalled();
  });

  it("close does NOT remove a worktree for a non-worktree crew (cwd == root)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") {
        return [{ id: "task-root-1", name: "crew-1", project: "brove", state: "done", provider: "claude", mode: "interactive", task: "task", cwd: "/tmp/brove", createdAt: 1000, lastHeartbeat: 1000, lastEvent: "task.done", heartbeatBudgetMs: 300000, attempts: [] }];
      }
      return undefined;
    });

    await runCrewClose("brove", "crew-1");

    expect(removeWorktree).not.toHaveBeenCalled();
    expect(closePane).toHaveBeenCalled();
  });

  it("close emits task.cancelled for a non-terminal crew task before closing the pane (#184)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") {
        return [{ id: "task-b1", name: "crew-1", project: "brove", state: "blocked", provider: "claude", mode: "interactive", task: "task", createdAt: 1000, lastHeartbeat: 1000, lastEvent: "task.blocked", heartbeatBudgetMs: 300000, attempts: [] }];
      }
      return undefined;
    });

    await runCrewClose("brove", "crew-1");

    expect(squadrantdCall).toHaveBeenCalledWith(expect.objectContaining({ kind: "list", project: "brove" }));
    expect(squadrantdCall).toHaveBeenCalledWith(expect.objectContaining({
      kind: "event",
      project: "brove",
      event: { type: "task.cancelled", id: "task-b1", reason: "closed by captain" },
    }));
    expect(closePane).toHaveBeenCalled();
  });

  it("close skips task.cancelled when the crew task is already terminal (#184)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") {
        return [{ id: "task-d1", name: "crew-1", project: "brove", state: "done", provider: "claude", mode: "interactive", task: "task", createdAt: 1000, lastHeartbeat: 1000, lastEvent: "task.done", heartbeatBudgetMs: 300000, attempts: [] }];
      }
      return undefined;
    });

    await runCrewClose("brove", "crew-1");

    const callKinds = (squadrantdCall.mock.calls as Array<[{ kind: string }]>).map(([req]) => req.kind);
    expect(callKinds).toEqual(["list"]); // only list, no event emitted
    expect(closePane).toHaveBeenCalled();
  });

  it("close still calls closePane when daemon is unreachable (#184)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    squadrantdCall.mockRejectedValue(new Error("ENOENT: daemon socket not found"));

    await runCrewClose("brove", "crew-1");

    expect(closePane).toHaveBeenCalled();
  });

  // #139: a dead crew's pane is already gone, but its daemon task record still
  // dangles in a non-terminal state. close must terminalize that record even
  // when there is no pane to close — gating terminalization on findCrew left
  // the zombie record to re-emit false stall forever.
  it("close terminalizes the daemon task when the crew pane is already gone (#139)", async () => {
    listSurfaces.mockResolvedValue([]); // pane gone — crew session died
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") {
        return [{ id: "task-dead-1", name: "crew-1", project: "brove", state: "working", provider: "claude", mode: "interactive", task: "task", createdAt: 1000, lastHeartbeat: 1000, lastEvent: "task.started", heartbeatBudgetMs: 86400000, attempts: [] }];
      }
      return undefined;
    });

    await runCrewClose("brove", "crew-1"); // must NOT throw

    expect(squadrantdCall).toHaveBeenCalledWith(expect.objectContaining({
      kind: "event",
      project: "brove",
      event: { type: "task.cancelled", id: "task-dead-1", reason: "closed by captain" },
    }));
    expect(closePane).not.toHaveBeenCalled(); // no pane to close
  });

  it("close throws when neither a pane nor a daemon task exists (typo guard) (#139)", async () => {
    listSurfaces.mockResolvedValue([]); // no pane
    squadrantdCall.mockImplementation(async (req: unknown) => {
      const r = req as { kind: string };
      if (r.kind === "list") return []; // no daemon task either
      return undefined;
    });

    await expect(runCrewClose("brove", "ghost")).rejects.toThrow(/not found/i);
  });

  it("list returns all crews for the project, ignoring non-crew tabs", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:9", title: "captain shell" },
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
      { workspaceId: "workspace:5", surfaceId: "surface:11", title: "🔧 brove:fix-typos" },
      { workspaceId: "workspace:5", surfaceId: "surface:12", title: "🔧 other:crew-1" },
    ]);

    const crews = await runCrewList("brove");
    expect(crews).toEqual([
      { name: "crew-1", surfaceId: "surface:10" },
      { name: "fix-typos", surfaceId: "surface:11" },
    ]);
  });
});

// #592: CLI-level wiring for `crew answer` — the core algorithm (index/text
// resolution, --expect, key-driving) is covered by crew-answer.test.ts against
// a mock RuntimeDriver; these tests only verify the CLI wrapper plugs
// @squadrant/workspaces' readModalOptions/sendKeyToPane/pasteToPane into it.
describe("squadrant crew answer (#592)", () => {
  beforeEach(() => {
    listSurfaces.mockReset();
    status.mockReset();
    sendKeyToPane.mockReset();
    pasteToPane.mockReset();
    readModalOptionsMock.mockReset();
    loadConfig.mockReset();
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
  });

  it("selects an option by index and drives Down/Enter from the highlighted row", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    readModalOptionsMock
      .mockResolvedValueOnce({
        axis: "vertical",
        options: [
          { index: 1, label: "Red", highlighted: true },
          { index: 2, label: "Blue", highlighted: false },
        ],
      })
      .mockResolvedValueOnce(null);

    const result = await runCrewAnswer("brove", "crew-1", "2");

    expect(sendKeyToPane).toHaveBeenNthCalledWith(1, expect.anything(), "Down", { force: true });
    expect(sendKeyToPane).toHaveBeenNthCalledWith(2, expect.anything(), "Enter", { force: true });
    expect(result).toEqual({ selected: { index: 2, label: "Blue", highlighted: false }, closed: true });
  });

  // #856: the CLI wrapper must drive an opencode permission dialog with
  // Left/Right, proving the axis plumbed through from the parser.
  it("drives Right/Enter for an opencode permission dialog (horizontal axis)", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    readModalOptionsMock
      .mockResolvedValueOnce({
        axis: "horizontal",
        options: [
          { index: 1, label: "Allow once", highlighted: true },
          { index: 2, label: "Allow always", highlighted: false },
          { index: 3, label: "Reject", highlighted: false },
        ],
      })
      .mockResolvedValueOnce(null);

    const result = await runCrewAnswer("brove", "crew-1", "Allow always");

    expect(sendKeyToPane).toHaveBeenNthCalledWith(1, expect.anything(), "Right", { force: true });
    expect(sendKeyToPane).toHaveBeenNthCalledWith(2, expect.anything(), "Enter", { force: true });
    expect(result).toEqual({ selected: { index: 2, label: "Allow always", highlighted: false }, closed: true });
  });

  it("throws when no option list is visible", async () => {
    listSurfaces.mockResolvedValue([
      { workspaceId: "workspace:5", surfaceId: "surface:10", title: "🔧 brove:crew-1" },
    ]);
    readModalOptionsMock.mockResolvedValue(null);
    await expect(runCrewAnswer("brove", "crew-1", "1")).rejects.toThrow(/no interactive option prompt visible/i);
    expect(sendKeyToPane).not.toHaveBeenCalled();
  });

  it("throws when the crew is not found", async () => {
    listSurfaces.mockResolvedValue([]);
    await expect(runCrewAnswer("brove", "ghost", "1")).rejects.toThrow(/Crew 'ghost' not found/);
  });
});

describe("completion-protocol suffix in first turns (#278)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    newPane.mockReset();
    sendToPane.mockReset();
    readPaneScreen.mockReset();
    listSurfaces.mockReset();
    status.mockReset();
    buildCommand.mockReset();
    loadConfig.mockReset();
    squadrantdCall.mockReset();
    buildDispatchRequest.mockReset();
    sendCodexFirstTurn.mockReset();
    sendCodexFirstTurn.mockResolvedValue(undefined);
    writePerCrewSettingsLocal.mockReset();
    writePerCrewSettingsLocal.mockReturnValue("/tmp/brove/.claude/settings.local.json");
    writePerCrewOpencodeConfig.mockReset();
    writePerCrewOpencodeConfig.mockReturnValue("/tmp/per-crew/opencode.json");
    addWorktree.mockReset();
    addWorktree.mockReturnValue("/tmp/brove/.worktrees/brove-crew-1");
    existsSyncMock.mockReset();
    existsSyncMock.mockReturnValue(false);
    resolveCrewRoute.mockReset();
    resolveCrewRoute.mockReturnValue(null);
    watchClaudeCrewBoot.mockReset();
    watchClaudeCrewBoot.mockResolvedValue({ booted: true });
    sendFirstTurnWhenReadyMock.mockReset();
    sendFirstTurnWhenReadyMock.mockImplementation(async (_: unknown, pane: unknown, task: string) => {
      await sendToPane(pane, task);
      return { delivered: true };
    });
    let reads = 0;
    readPaneScreen.mockImplementation(async () => {
      reads++;
      if (reads === 1) return "booting…";
      if (reads <= 4) return "> ready";
      return "> ready\nworking…";
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("claude first turn includes completion-protocol suffix with baked-in task-id and project", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude ...");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-proto-cl" } }));
    squadrantdCall.mockResolvedValue({ id: "task-proto-cl", project: "brove", provider: "claude", mode: "interactive" });

    const promise = runCrewSpawn({ project: "brove", task: "fix the bug" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    const firstTurn = await readInitFile();
    expect(firstTurn).toContain("fix the bug");
    expect(firstTurn).toContain("COMPLETION PROTOCOL");
    expect(firstTurn.split("\n")[0]).toBe("📨 captain:brove → task · taskId: task-pro");
    expect(firstTurn).toContain("mcp__squadrant__crew_signal_done");
    expect(firstTurn).toContain("ToolSearch");
    expect(firstTurn).toContain("--task-id task-proto-cl");
    expect(firstTurn).toContain("--project brove");
    expect(firstTurn).toContain("crew signal done");
    expect(firstTurn).toContain("crew signal blocked");
  });

  it("opencode first turn includes completion-protocol suffix with baked-in task-id and project", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("opencode");
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-proto-oc" } }));
    squadrantdCall.mockResolvedValue({ id: "task-proto-oc", project: "brove", provider: "opencode", mode: "interactive" });

    const promise = runCrewSpawn({ project: "brove", task: "fix the bug", agent: "opencode" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    const firstTurn = sendToPane.mock.calls[1]?.[1] as string;
    expect(firstTurn).toContain("fix the bug");
    expect(firstTurn).toContain("COMPLETION PROTOCOL");
    expect(firstTurn.split("\n")[0]).toBe("📨 captain:brove → task · taskId: task-pro");
    expect(firstTurn).not.toContain("mcp__");
    expect(firstTurn).toContain("--task-id task-proto-oc");
    expect(firstTurn).toContain("--project brove");
    expect(firstTurn).toContain("crew signal done");
    expect(firstTurn).toContain("crew signal blocked");
  });

  it("codex first turn is sent via sendCodexFirstTurn framed — no completion-protocol suffix", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildDispatchRequest.mockImplementation((o) => ({ kind: "dispatch", record: { ...o, id: "task-proto-cx" } }));
    squadrantdCall.mockResolvedValue({ id: "task-proto-cx", project: "brove", provider: "codex", mode: "interactive" });

    await runCrewSpawn({ project: "brove", task: "fix the bug", agent: "codex" });

    // sendCodexFirstTurn receives the framed task text — header, but no protocol suffix (codex gets it as developer instructions)
    expect(sendCodexFirstTurn).toHaveBeenCalledWith("task-proto-cx", "📨 captain:brove → task · taskId: task-pro\nfix the bug");
    // sendToPane only fires once (the crew attach command) — no second first-turn send
    expect(sendToPane).toHaveBeenCalledTimes(1);
    expect(sendToPane.mock.calls[0]?.[1]).toContain("crew attach");
    expect(sendToPane.mock.calls[0]?.[1]).not.toContain("COMPLETION PROTOCOL");
  });
});

describe("reapCrewChildren", () => {
  it.skipIf(process.platform !== "darwin")("kills node processes tagged with the crew task ID and leaves sibling processes alive", async () => {
    const taskId = `reap-crew-test-${process.pid}-${Date.now()}`;
    const siblingId = `reap-sibling-test-${process.pid}-${Date.now()}`;

    // Spawn a long-running node process as the "crew child" (inherits SQUADRANT_CREW_TASK_ID=taskId)
    const crewChild = spawn("node", ["-e", "setInterval(() => {}, 999999)"], {
      env: { ...process.env, SQUADRANT_CREW_TASK_ID: taskId },
      stdio: "ignore",
    });

    // Spawn a sibling with a DIFFERENT task ID — must NOT be killed
    const sibling = spawn("node", ["-e", "setInterval(() => {}, 999999)"], {
      env: { ...process.env, SQUADRANT_CREW_TASK_ID: siblingId },
      stdio: "ignore",
    });

    // Give ps time to see the new processes
    await new Promise<void>((r) => setTimeout(r, 400));

    const crewPid = crewChild.pid!;
    const siblingPid = sibling.pid!;

    // Both alive before reap
    expect(() => process.kill(crewPid, 0)).not.toThrow();
    expect(() => process.kill(siblingPid, 0)).not.toThrow();

    // Reap with a short grace period so the test doesn't take 2 seconds
    await reapCrewChildren(taskId, 50);

    // Crew child must be dead
    expect(() => process.kill(crewPid, 0)).toThrow();
    // Sibling with a different task ID must still be alive
    expect(() => process.kill(siblingPid, 0)).not.toThrow();

    sibling.kill("SIGKILL");
  }, 10000);

  it("is a no-op and does not throw when no processes carry the task ID", async () => {
    await expect(reapCrewChildren("nonexistent-task-id-xyz-abc", 50)).resolves.toBeUndefined();
  });
});

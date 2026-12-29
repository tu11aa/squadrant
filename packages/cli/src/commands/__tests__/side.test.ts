import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── mock setup (mirrors crew.test.ts pattern) ─────────────────────────────

const newPane = vi.hoisted(() => vi.fn());
const sendToPane = vi.hoisted(() => vi.fn());
const closePane = vi.hoisted(() => vi.fn());
const readPaneScreen = vi.hoisted(() => vi.fn());
const listSurfaces = vi.hoisted(() => vi.fn());
const status = vi.hoisted(() => vi.fn());
const buildCommand = vi.hoisted(() => vi.fn());

vi.mock("../doctor.js", () => ({ commandExists: () => true }));
// #1096: no real receipt listener / peer socket in unit tests; the pane path is exercised here,
// the peer path in core's session-delivery.test.ts.
vi.mock("../../lib/session-delivery-factory.js", () => ({
  withSessionDelivery: async (_rt: unknown, run: (d: unknown) => Promise<unknown>) =>
    run({ sendToPane: async (pane: unknown, msg: string) => { await sendToPane(pane, msg); return { delivered: true }; } }),
}));
vi.mock("@squadrant/workspaces", () => ({
  globalClaudeHooksInstalled: () => false,
  createCmuxDriver: () => ({
    name: "cmux",
    probe: vi.fn(),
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
    readPaneScreen,
    listSurfaces,
  }),
  RuntimeRegistry: class {
    constructor(private drivers: Record<string, unknown>) {}
    forProject() { return this.drivers.cmux; }
    global() { return this.drivers.cmux; }
    get(name: string) { return (this.drivers as Record<string, unknown>)[name]; }
    async probeAll() { return {}; }
  },
  // side.ts + crew.ts (dynamically imported by regression test) pull these from
  // @squadrant/workspaces after the crew.ts thin-wrapper refactor (#367). Every
  // symbol either file imports must be declared here or the import resolves to
  // undefined and calls throw at runtime.
  resolveCaptainWorkspace: async (project: string) => {
    const config = loadConfig();
    const proj = config.projects[project];
    if (!proj) throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);
    const ws = await status(proj.captainName);
    if (!ws) throw new Error(`Captain workspace '${proj.captainName}' is not running. Run 'squadrant launch ${project}' first.`);
    return { runtime: { newPane, closePane, sendToPane, readPaneScreen, listSurfaces, status }, workspaceId: ws.id };
  },
  listProjectCrews: async (_runtime: unknown, workspaceId: string, project: string) => {
    const surfaces: Array<{ title?: string }> = await listSurfaces(workspaceId);
    return surfaces.filter((s) => s.title?.startsWith(`🔧 ${project}:`));
  },
  findCrew: async (_runtime: unknown, workspaceId: string, project: string, name: string) => {
    const want = `🔧 ${project}:${name}`;
    const surfaces: Array<{ title?: string }> = await listSurfaces(workspaceId);
    return surfaces.find((s) => s.title === want) ?? null;
  },
  sendFirstTurnWhenReady: async (_runtime: unknown, pane: unknown, task: string) => {
    await sendToPane(pane, task);
    return { delivered: true };
  },
  getFreePort: async () => 12345,
}));

const loadConfig = vi.hoisted(() => vi.fn());
const addWorktreeMock = vi.hoisted(() => vi.fn());
const removeWorktreeMock = vi.hoisted(() => vi.fn());
const worktreePathMock = vi.hoisted(() => vi.fn());
const resolveWorktreeBaseMock = vi.hoisted(() => vi.fn().mockReturnValue("develop"));
vi.mock("@squadrant/shared", async () => {
  const actual = await vi.importActual<typeof import("@squadrant/shared")>("@squadrant/shared");
  return { ...actual, loadConfig, resolveHome: (p: string) => p, addWorktree: addWorktreeMock, removeWorktree: removeWorktreeMock, worktreePath: worktreePathMock, resolveWorktreeBase: resolveWorktreeBaseMock };
});

const claudeDriver = vi.hoisted(() => ({
  name: "claude",
  templateSuffix: "claude",
  probe: vi.fn(),
  buildCommand,
}));

vi.mock("@squadrant/agents", () => ({
  createClaudeDriver: () => claudeDriver,
  createCodexDriver: () => ({ ...claudeDriver, name: "codex", templateSuffix: "generic" }),
  createGeminiDriver: () => ({ ...claudeDriver, name: "gemini", templateSuffix: "generic" }),
  createOpencodeDriver: () => ({ ...claudeDriver, name: "opencode", templateSuffix: "opencode" }),
  CapabilityRegistry: class {
    constructor(private drivers: Record<string, unknown>) {}
    get(name: string) { return (this.drivers as Record<string, unknown>)[name]; }
  },
}));

// per-crew-settings mock — needed by the crew regression test below.
const writePerCrewSettingsLocal = vi.hoisted(() => vi.fn());
const watchClaudeSideBoot = vi.hoisted(() => vi.fn());
// Claude crew spawn: the launch-arg init prompt's boot watch registers at once here.
vi.mock("../../lib/first-turn-peer.js", () => ({
  sendClaudeFirstTurnViaPeer: vi.fn(),
  watchClaudeCrewBoot: vi.fn().mockResolvedValue({ booted: true }),
  watchClaudeSideBoot,
}));
vi.mock("../../lib/per-crew-settings.js", () => ({
  writePerCrewSettings: vi.fn(),
  writePerCrewSettingsLocal,
  writePerCrewOpencodeConfig: vi.fn(),
  writeRouterSettings: vi.fn(),
}));


// squadrantdCall and buildDispatchRequest are the daemon dispatch path.
// side.ts MUST NOT call these — the mocks let us assert that invariant.
const squadrantdCall = vi.hoisted(() => vi.fn());
const buildDispatchRequest = vi.hoisted(() => vi.fn());
vi.mock("../crew-control.js", () => ({
  squadrantdCall,
  buildDispatchRequest,
  sendCodexFirstTurn: vi.fn().mockResolvedValue(undefined),
}));

// No look at this machine's real claude sessions.
vi.mock("../../lib/planner-host.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/planner-host.js")>()),
  claudeSessionRuns: () => false,
}));

const existsSyncMock = vi.hoisted(() => vi.fn());
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const merged = { ...actual, existsSync: existsSyncMock };
  return { ...merged, default: merged };
});

import fsActual from "node:fs";
import os from "node:os";
import {
  sideDeps,
  runSideSpawn,
  runSideSend,
  runSideList,
  runSideClose,
  runSideAutoResume,
  buildSideFirstTurn,
} from "../side.js";
import { readSideRecord, writeSideRecord } from "@squadrant/core";
import { noteSideSessionPrompt } from "../hooks.js";

const baseConfig = {
  commandName: "command",
  hubVault: "~/hub",
  projects: {
    brove: {
      path: "/tmp/brove",
      captainName: "brove-captain",
      spokeVault: "~/hub/spokes/brove",
      host: "local",
    },
  },
  defaults: {
    maxCrew: 5,
    worktreeDir: ".worktrees",
    teammateMode: "in-process",
    permissions: { command: "auto", captain: "auto", crew: "auto" },
    roles: {
      side: { agent: "claude", model: "opus" },
    },
  },
  metrics: { enabled: false, path: "" },
};

let stateDir = "";

it("a session that holds a task is named after its role and task, at start and at resume; a research session has no name", () => {
  loadConfig.mockReturnValue(baseConfig);
  existsSyncMock.mockReturnValue(true);
  buildCommand.mockReset();
  const nameOf = (role: string, session: { kind: "new" | "resume"; id: string }) => {
    sideDeps("brove", "claude", role, "x", "t1-test-task").deps.agentCmdFactory("/w", undefined, undefined, session);
    return buildCommand.mock.calls.at(-1)![0].sessionName;
  };
  expect(nameOf("captain", { kind: "new", id: "s" })).toBe("squadrant-captain-brove-t1-test-task");
  expect(nameOf("captain", { kind: "resume", id: "s" })).toBe("squadrant-captain-brove-t1-test-task");
  expect(nameOf("crew", { kind: "resume", id: "s" })).toBe("squadrant-crew-brove-t1-test-task");
  expect(nameOf("research", { kind: "new", id: "s" })).toBeUndefined();
});

describe("squadrant side spawn", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    newPane.mockReset();
    sendToPane.mockReset();
    closePane.mockReset();
    readPaneScreen.mockReset();
    listSurfaces.mockReset();
    status.mockReset();
    buildCommand.mockReset();
    // Default: the claude boot watch never sees the agent up, so the pane first-turn
    // path (the fallback) runs; the init-prompt tests below flip it to booted.
    watchClaudeSideBoot.mockReset();
    watchClaudeSideBoot.mockResolvedValue({ booted: false });
    stateDir = fsActual.mkdtempSync(path.join(os.tmpdir(), "side-state-"));
    process.env.SQUADRANT_STATE_DIR = stateDir;
    loadConfig.mockReset();
    squadrantdCall.mockReset();
    buildDispatchRequest.mockReset();
    existsSyncMock.mockReset();
    existsSyncMock.mockReturnValue(true);
    addWorktreeMock.mockReset();
    removeWorktreeMock.mockReset();
    worktreePathMock.mockReset();
    addWorktreeMock.mockReturnValue("/tmp/brove/.worktrees/brove-side-1");
    worktreePathMock.mockReturnValue("/tmp/brove/.worktrees/brove-side-1");

    // Staged boot: first read shows pre-launch, subsequent reads show stable TUI.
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
    delete process.env.SQUADRANT_STATE_DIR;
    fsActual.rmSync(stateDir, { recursive: true, force: true });
  });

  it("CRITICAL: does NOT call squadrantdCall or buildDispatchRequest (off daemon lifecycle)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --append-system-prompt-file /tmp/side.research.claude.md");

    const promise = runSideSpawn({ project: "brove", topic: "research oauth options", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(squadrantdCall).not.toHaveBeenCalled();
    expect(buildDispatchRequest).not.toHaveBeenCalled();
  });

  // #864: a long multi-paragraph topic pasted inline into the pane was cut to
  // ~400 chars. Same fix as crew (#730): spill to a temp file, send a pointer.
  it("spills a long multi-paragraph topic to a temp file so nothing is truncated (#864)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const topic = Array.from({ length: 6 }, (_, p) =>
      `Paragraph ${p + 1}: ` + "research detail (status.md, TASKS-2026-06-13.md) ".repeat(6),
    ).join("\n\n") + "\n\nWrite the report to /tmp/OUT-864.md";
    expect(topic.length).toBeGreaterThan(1500);

    const promise = runSideSpawn({ project: "brove", topic, role: "research", name: "spill864" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    const delivered = sendToPane.mock.calls.map((c) => c[1] as string).find((m) => m.includes("cat it and follow it exactly"));
    expect(delivered).toBeDefined();
    expect(delivered!.length).toBeLessThan(200);
    expect(delivered!.split("\n")[0]).toBe("📨 captain:brove → side.open");
    const spillFile = delivered!.match(/Full task is at (\S+\.md)/)![1];
    const onDisk = fsActual.readFileSync(spillFile, "utf8");
    fsActual.rmSync(spillFile, { force: true });
    expect(onDisk).toContain("Write the report to /tmp/OUT-864.md");
    expect(onDisk).toContain("Side-session context (for handoff use):");
    expect(onDisk).toContain(topic);
  });

  describe("launch-time init prompt (claude)", () => {
    const setup = () => {
      loadConfig.mockReturnValue(baseConfig);
      status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
      listSurfaces.mockResolvedValue([]);
      newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
      buildCommand.mockReturnValue("claude");
    };

    it("writes the whole framed first turn to a per-side init.md and builds the launch with it", async () => {
      setup();
      watchClaudeSideBoot.mockResolvedValue({ booted: true });
      const topic = "Paragraph\n\n".repeat(200) + "tail-marker";
      const promise = runSideSpawn({ project: "brove", topic, role: "research", name: "init1" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;

      const initPath = path.join(stateDir, "brove", "side", "init1", "init.md");
      const body = fsActual.readFileSync(initPath, "utf8");
      expect(body.split("\n")[0]).toBe("📨 captain:brove → side.open");
      expect(body).toContain("tail-marker"); // whole topic, no spill pointer
      expect(buildCommand).toHaveBeenCalledWith(expect.objectContaining({ initPromptFile: initPath }));
      // happy path: the launch line is the only thing typed — no first-turn send
      expect(sendToPane).toHaveBeenCalledTimes(1);
      expect(watchClaudeSideBoot).toHaveBeenCalledTimes(1);
    });

    it("keeps side semantics: no daemon task record, no crew lifecycle", async () => {
      setup();
      watchClaudeSideBoot.mockResolvedValue({ booted: true });
      const promise = runSideSpawn({ project: "brove", topic: "t", role: "research", name: "init2" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;
      expect(squadrantdCall).not.toHaveBeenCalled();
      expect(buildDispatchRequest).not.toHaveBeenCalled();
    });

    it("falls back to the pane first turn when the agent never boots", async () => {
      setup();
      watchClaudeSideBoot.mockResolvedValue({ booted: false });
      const promise = runSideSpawn({ project: "brove", topic: "research oauth options", role: "research", name: "init3" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;
      expect(sendToPane.mock.calls[1]?.[1]).toContain("research oauth options");
    });

    it("falls back to the pane first turn when init.md cannot be written", async () => {
      setup();
      watchClaudeSideBoot.mockResolvedValue({ booted: true });
      // a regular file where the state dir should be makes mkdir fail
      const blocker = path.join(stateDir, "blocked");
      fsActual.writeFileSync(blocker, "x");
      process.env.SQUADRANT_STATE_DIR = blocker;
      const promise = runSideSpawn({ project: "brove", topic: "research oauth options", role: "research", name: "init4" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;
      expect(buildCommand).toHaveBeenCalledWith(expect.not.objectContaining({ initPromptFile: expect.anything() }));
      expect(watchClaudeSideBoot).not.toHaveBeenCalled();
      expect(sendToPane.mock.calls[1]?.[1]).toContain("research oauth options");
    });

    it("non-claude agents keep the pane path and are not watched", async () => {
      setup();
      const promise = runSideSpawn({ project: "brove", topic: "research oauth options", role: "research", name: "init5", agent: "opencode" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;
      expect(watchClaudeSideBoot).not.toHaveBeenCalled();
      expect(buildCommand).toHaveBeenCalledWith(expect.not.objectContaining({ initPromptFile: expect.anything() }));
      expect(sendToPane.mock.calls[1]?.[1]).toContain("research oauth options");
    });

    it("close drops init.md and the socket pin but keeps the record, marked finished (#1065)", async () => {
      setup();
      watchClaudeSideBoot.mockResolvedValue({ booted: true });
      const promise = runSideSpawn({ project: "brove", topic: "t", role: "research", name: "init6" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;
      const dir = path.join(stateDir, "brove", "side", "init6");
      const files = () => { try { return fsActual.readdirSync(dir).sort(); } catch { return []; } }; // existsSync is mocked here
      expect(files()).toEqual(["init.md", "record.json", "socket"]);
      listSurfaces.mockResolvedValue([{ workspaceId: "workspace:5", surfaceId: "surface:9", title: "🗒 brove:init6" }]);
      await runSideClose("brove", "init6");
      expect(files()).toEqual(["record.json"]);
      const rec = JSON.parse(fsActual.readFileSync(path.join(dir, "record.json"), "utf-8"));
      expect(rec).toMatchObject({ name: "init6", state: "finished", finishedBy: "close" });
    });
  });

  it("spawns with 🗒 title prefix and side-1 auto-name", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "research oauth", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    const result = await promise;

    expect(newPane).toHaveBeenCalledWith(expect.objectContaining({
      title: "🗒 brove:side-1",
    }));
    expect(result.title).toBe("🗒 brove:side-1");
  });

  it("wires the research template path (side.research.claude.md)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "research oauth", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(buildCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        promptFile: expect.stringContaining("side.research.claude.md"),
        role: "side",
        interactive: true,
      }),
    );
  });

  it("uses the side model from config (opus)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --model opus");

    const promise = runSideSpawn({ project: "brove", topic: "research topic", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(buildCommand).toHaveBeenCalledWith(
      expect.objectContaining({ model: "opus" }),
    );
  });

  it("uses the side thinking level from config", async () => {
    loadConfig.mockReturnValue({
      ...baseConfig,
      defaults: {
        ...baseConfig.defaults,
        roles: { side: { agent: "claude", model: "opus", thinking: "low" } },
      },
    });
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude --model opus --effort low");

    const promise = runSideSpawn({ project: "brove", topic: "research topic", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(buildCommand).toHaveBeenCalledWith(
      expect.objectContaining({ thinking: "low" }),
    );
  });

  it("sends topic + context block as first turn (includes the workspace path, #983)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "research oauth options", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    // Second sendToPane is the first-turn delivery (first is the CLI launch)
    const firstTurnCall = sendToPane.mock.calls[1];
    expect(firstTurnCall?.[1]).toContain("research oauth options");
    expect(firstTurnCall?.[1]).toContain(`Workspace: ${path.join(process.env.SQUADRANT_WORKSPACE_DIR!, "brove")}`);
    expect(firstTurnCall?.[1]).not.toContain("~/hub/spokes/brove");
    expect(firstTurnCall?.[1]).toContain("research");
  });

  it("debug spawn creates a scratch worktree (addWorktree called)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "debug the crash", role: "debug" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(addWorktreeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        repoRoot: "/tmp/brove",
        project: "brove",
        base: "develop",
      }),
    );
  });

  it("research spawn does NOT create a worktree (addWorktree not called)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "research oauth", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(addWorktreeMock).not.toHaveBeenCalled();
  });

  it("debug spawn is off the daemon lifecycle (no squadrantdCall)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "debug the crash", role: "debug" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(squadrantdCall).not.toHaveBeenCalled();
    expect(buildDispatchRequest).not.toHaveBeenCalled();
  });

  it("debug spawn cd-prefixes into the scratch worktree path (#279 fix)", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");
    addWorktreeMock.mockReturnValue("/tmp/brove/.worktrees/brove-side-1");

    const promise = runSideSpawn({ project: "brove", topic: "debug the crash", role: "debug" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    // First sendToPane call is the CLI launch — must cd into the scratch worktree
    const launchCall = sendToPane.mock.calls[0];
    expect(launchCall?.[1]).toContain("cd '/tmp/brove/.worktrees/brove-side-1'");
    // #782: the side session is marked so the permission gate can identify it.
    expect(launchCall?.[1]).toContain("SQUADRANT_SIDE_SESSION=1");
    expect(launchCall?.[1]).toContain("SQUADRANT_SIDE_PROJECT='brove' SQUADRANT_SIDE_NAME='side-1'");
  });

  it("under an isolated config the side launch line carries SQUADRANT_CONFIG so its module reaches the isolated daemon", async () => {
    const prev = process.env.SQUADRANT_CONFIG;
    process.env.SQUADRANT_CONFIG = "/private/tmp/sqdev-x/config.json";
    try {
      loadConfig.mockReturnValue(baseConfig);
      status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
      listSurfaces.mockResolvedValue([]);
      newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
      buildCommand.mockReturnValue("claude");
      addWorktreeMock.mockReturnValue("/tmp/brove/.worktrees/brove-side-1");
      const promise = runSideSpawn({ project: "brove", topic: "debug the crash", role: "debug" });
      await vi.advanceTimersByTimeAsync(3000);
      await promise;
      expect(sendToPane.mock.calls[0]?.[1]).toMatch(/SQUADRANT_CONFIG='\/private\/tmp\/sqdev-x\/config\.json' (SQUADRANT_WORKSPACE_DIR='[^']*' )?SQUADRANT_SIDE_SESSION=1/);
    } finally {
      if (prev === undefined) delete process.env.SQUADRANT_CONFIG; else process.env.SQUADRANT_CONFIG = prev;
    }
  });

  it("debug first turn includes scratch worktree path in context block", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");
    addWorktreeMock.mockReturnValue("/tmp/brove/.worktrees/brove-side-1");

    const promise = runSideSpawn({ project: "brove", topic: "debug the crash", role: "debug" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    const firstTurnCall = sendToPane.mock.calls[1];
    expect(firstTurnCall?.[1]).toContain("Scratch worktree: /tmp/brove/.worktrees/brove-side-1");
  });

  it("throws for unknown --role", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);

    await expect(
      runSideSpawn({ project: "brove", topic: "topic", role: "unknown-role" }),
    ).rejects.toThrow("Unknown side role");
  });

  it("auto-increments name avoiding existing side sessions", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([
      { surfaceId: "s1", title: "🗒 brove:side-1" },
      { surfaceId: "s2", title: "🗒 brove:side-2" },
    ]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "topic", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    const result = await promise;

    expect(result.title).toBe("🗒 brove:side-3");
  });

  it("uses promptFile=undefined when template file is absent (existsSync=false)", async () => {
    existsSyncMock.mockReturnValue(false);
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "topic", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(buildCommand).toHaveBeenCalledWith(
      expect.objectContaining({ promptFile: undefined }),
    );
  });

  it("does not mix 🔧 crew titles into the side name counter", async () => {
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    // Only crew tabs — side counter starts at 1
    listSurfaces.mockResolvedValue([
      { surfaceId: "s1", title: "🔧 brove:crew-1" },
      { surfaceId: "s2", title: "🔧 brove:crew-2" },
    ]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");

    const promise = runSideSpawn({ project: "brove", topic: "topic", role: "research" });
    await vi.advanceTimersByTimeAsync(3000);
    const result = await promise;

    expect(result.title).toBe("🗒 brove:side-1");
  });
});

describe("buildSideFirstTurn", () => {
  it("#1029: names the side so its handoff can use --from side:<name>", () => {
    const result = buildSideFirstTurn("t", "proj", "research", "/vault", undefined, "side-2");
    expect(result).toContain("Side name: side-2");
  });

  it("includes topic, project, role, and the workspace path", () => {
    const result = buildSideFirstTurn(
      "research oauth options",
      "brove",
      "research",
      "/ws/brove",
    );
    expect(result).toContain("research oauth options");
    expect(result).toContain("brove");
    expect(result).toContain("research");
    expect(result).toContain("Workspace: /ws/brove");
  });

  it("puts the topic first (before the context block)", () => {
    const result = buildSideFirstTurn("my topic", "proj", "research", "/vault");
    expect(result.indexOf("my topic")).toBeLessThan(result.indexOf("---"));
  });

  it("separates topic from context with a divider line", () => {
    const result = buildSideFirstTurn("topic text", "proj", "research", "/vault");
    expect(result).toContain("\n---\n");
  });
});

describe("runSideList / runSideClose / runSideSend", () => {
  beforeEach(() => {
    loadConfig.mockReset();
    listSurfaces.mockReset();
    status.mockReset();
    sendToPane.mockReset();
    closePane.mockReset();
    existsSyncMock.mockReset();
    removeWorktreeMock.mockReset();
    worktreePathMock.mockReset();
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    worktreePathMock.mockReturnValue("/tmp/brove/.worktrees/brove-side-1");
  });

  it("runSideList returns only 🗒-prefixed sessions for this project", async () => {
    listSurfaces.mockResolvedValue([
      { surfaceId: "s1", title: "🗒 brove:side-1" },
      { surfaceId: "s2", title: "🔧 brove:crew-1" }, // crew — must be excluded
      { surfaceId: "s3", title: "🗒 brove:side-2" },
      { surfaceId: "s4", title: "🗒 other:side-1" }, // different project — excluded
    ]);

    const result = await runSideList("brove");

    expect(result).toHaveLength(2);
    expect(result.map((r) => r.name)).toEqual(["side-1", "side-2"]);
  });

  it("runSideClose closes the matching pane", async () => {
    listSurfaces.mockResolvedValue([{ surfaceId: "s1", title: "🗒 brove:side-1" }]);
    closePane.mockResolvedValue(undefined);

    await runSideClose("brove", "side-1");

    expect(closePane).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: "s1" }));
  });

  it("runSideClose warns on closePane failure and still prunes the worktree (#895)", async () => {
    listSurfaces.mockResolvedValue([{ surfaceId: "s1", title: "🗒 brove:side-1" }]);
    closePane.mockRejectedValue(new Error("confirmation_required"));
    existsSyncMock.mockReturnValue(true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(runSideClose("brove", "side-1")).rejects.toThrow(/tab could not be closed: confirmation_required/);
      expect(stderrSpy.mock.calls.map((c) => c[0]).join("")).toMatch(/pane close failed: confirmation_required/);
      expect(removeWorktreeMock).toHaveBeenCalled();
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("runSideClose throws when session not found", async () => {
    listSurfaces.mockResolvedValue([]);
    existsSyncMock.mockReturnValue(false);

    await expect(runSideClose("brove", "side-99")).rejects.toThrow("not found");
  });

  it("runSideClose prunes scratch worktree when worktree path exists (debug session)", async () => {
    listSurfaces.mockResolvedValue([{ surfaceId: "s1", title: "🗒 brove:side-1" }]);
    closePane.mockResolvedValue(undefined);
    existsSyncMock.mockReturnValue(true); // worktree path exists → debug session

    await runSideClose("brove", "side-1");

    expect(removeWorktreeMock).toHaveBeenCalledWith(
      "/tmp/brove",
      "/tmp/brove/.worktrees/brove-side-1",
    );
  });

  it("runSideClose does NOT call removeWorktree when worktree path absent (research session)", async () => {
    listSurfaces.mockResolvedValue([{ surfaceId: "s1", title: "🗒 brove:side-1" }]);
    closePane.mockResolvedValue(undefined);
    existsSyncMock.mockReturnValue(false); // no worktree → research session

    await runSideClose("brove", "side-1");

    expect(removeWorktreeMock).not.toHaveBeenCalled();
  });

  it("runSideSend sends to the matching pane without touching daemon", async () => {
    listSurfaces.mockResolvedValue([{ surfaceId: "s1", title: "🗒 brove:side-1" }]);

    await runSideSend("brove", "side-1", "follow-up message");

    expect(sendToPane).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: "s1" }),
      "📨 captain:brove → side.send\nfollow-up message",
    );
    expect(squadrantdCall).not.toHaveBeenCalled();
  });

  it("runSideSend throws when session not found", async () => {
    listSurfaces.mockResolvedValue([]);

    await expect(runSideSend("brove", "side-99", "hi")).rejects.toThrow("not found");
  });
});

describe("runSideAutoResume resumes a session by itself only once", () => {
  beforeEach(() => {
    stateDir = fsActual.mkdtempSync(path.join(os.tmpdir(), "side-state-"));
    process.env.SQUADRANT_STATE_DIR = stateDir;
    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockReset().mockResolvedValue([]);
    newPane.mockReset().mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReset().mockReturnValue("claude");
    existsSyncMock.mockReset().mockReturnValue(true);
    readPaneScreen.mockReset().mockResolvedValue("");
    watchClaudeSideBoot.mockReset().mockResolvedValue({ booted: true });
    writeSideRecord(stateDir, {
      name: "r1", project: "brove", role: "research", topic: "t", agent: "claude", cwd: "/tmp/brove",
      sessionId: "11111111-2222-3333-4444-555555555555", state: "open",
      createdAt: "2026-12-07T00:00:00.000Z", lastActiveAt: "2026-12-07T00:00:00.000Z",
    });
  });

  afterEach(() => {
    delete process.env.SQUADRANT_STATE_DIR;
    fsActual.rmSync(stateDir, { recursive: true, force: true });
  });

  const launch = async () => {
    const lines: string[] = [];
    await runSideAutoResume("brove", (l) => lines.push(l));
    return lines.join("\n");
  };

  it("leaves it closed at the next launch, until the operator types in it", async () => {
    expect(await launch()).toContain("resumed side session");
    expect(await launch()).toMatch(/'r1' is unfinished.*side resume brove r1.*side done brove r1/);
    expect(newPane).toHaveBeenCalledTimes(1);

    noteSideSessionPrompt("prompt-submit", { prompt: "keep going" }, { SQUADRANT_SIDE_PROJECT: "brove", SQUADRANT_SIDE_NAME: "r1" });
    expect(await launch()).toContain("resumed side session");
    expect(newPane).toHaveBeenCalledTimes(2);
  });

  it("does not count a resume that failed", async () => {
    newPane.mockRejectedValueOnce(new Error("no pane"));
    expect(await launch()).toContain("not resumed: no pane");
    expect(readSideRecord(stateDir, "brove", "r1")!.autoResumedAt).toBeUndefined();
    expect(await launch()).toContain("resumed side session");
  });
});

describe("crew spawn regression — daemon path unchanged", () => {
  it("squadrant crew spawn still calls squadrantdCall (daemon path intact)", async () => {
    const { runCrewSpawn } = await import("../crew.js");

    vi.useFakeTimers();

    let reads = 0;
    readPaneScreen.mockImplementation(async () => {
      reads++;
      if (reads === 1) return "booting…";
      if (reads <= 4) return "> ready";
      return "> ready\nworking…";
    });

    loadConfig.mockReturnValue(baseConfig);
    status.mockResolvedValue({ id: "workspace:5", name: "brove-captain", status: "running" });
    listSurfaces.mockResolvedValue([]);
    newPane.mockResolvedValue({ workspaceId: "workspace:5", surfaceId: "surface:9" });
    buildCommand.mockReturnValue("claude");
    buildDispatchRequest.mockImplementation((o: unknown) => ({
      kind: "dispatch",
      record: { ...(o as object), id: "task-cl1" },
    }));
    squadrantdCall.mockResolvedValue({
      id: "task-cl1",
      project: "brove",
      provider: "claude",
      mode: "interactive",
    });
    writePerCrewSettingsLocal.mockReturnValue("/tmp/.claude/settings.local.json");

    const promise = runCrewSpawn({ project: "brove", task: "do the thing" });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    // #472: hooks installed (writePerCrewSettingsLocal mock succeeds) → dispatch only, no scrape emit
    expect(squadrantdCall).toHaveBeenCalledTimes(1); // dispatch only
    vi.useRealTimers();
  });
});

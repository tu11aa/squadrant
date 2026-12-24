import { framedBody } from "./unframe.js";
// Unit tests for crew-spawn.ts orchestration logic.
// Uses mock deps and module mocks — no daemon, no workspaces, no agents, no git.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── module mocks (hoisted before imports) ───────────────────────────────────

const addWorktreeMock = vi.hoisted(() =>
  vi.fn().mockImplementation(
    (spec: { repoRoot: string; project: string; name: string }) =>
      `${spec.repoRoot}/.worktrees/${spec.project}-${spec.name}`,
  ),
);
const resolveWorktreeBaseMock = vi.hoisted(() => vi.fn().mockReturnValue("main"));
const removeWorktreeMock = vi.hoisted(() => vi.fn());
const loadConfigMock = vi.hoisted(() => vi.fn());

const worktreeDirtyFilesMock = vi.hoisted(() => vi.fn().mockReturnValue([]));

vi.mock("@squadrant/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@squadrant/shared")>();
  return {
    ...actual,
    addWorktree: addWorktreeMock,
    resolveWorktreeBase: resolveWorktreeBaseMock,
    removeWorktree: removeWorktreeMock,
    worktreeDirtyFiles: worktreeDirtyFilesMock,
    loadConfig: loadConfigMock,
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  // Default: existsSync returns false so codex role file is treated as absent.
  const existsSync = vi.fn().mockReturnValue(false);
  const readFileSync = vi.fn().mockReturnValue("");
  const copyFileSync = vi.fn();
  const writeFileSync = vi.fn();
  return {
    ...actual,
    existsSync,
    readFileSync,
    copyFileSync,
    writeFileSync,
    default: { ...actual, existsSync, readFileSync, copyFileSync, writeFileSync },
  };
});

// Launch-time init prompt: existing claude tests exercise the peer → pane
// fallback (init.md could not be written); the init-prompt tests switch it on.
const initPromptFails = vi.hoisted(() => ({ on: true }));
vi.mock("../first-turn-init.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../first-turn-init.js")>();
  return {
    ...actual,
    writeInitPrompt: vi.fn((o: Parameters<typeof actual.writeInitPrompt>[0]) => {
      if (initPromptFails.on) throw new Error("state dir not writable");
      return actual.writeInitPrompt(o);
    }),
  };
});

// Prevent reapCrewChildren from running real `ps auxE` during close tests.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const exec = vi.fn((_cmd: string, _opts: unknown, cb: (e: null, out: string) => void) => cb(null, ""));
  return { ...actual, exec, default: { ...actual, exec } };
});

// ─── imports (after mock declarations) ───────────────────────────────────────

import * as nodefs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { INIT_PROMPT_INLINE_MAX_BYTES } from "../first-turn-init.js";
import {
  runCrewSpawn,
  runCrewSend,
  runCrewRead,
  runCrewClose,
  runCrewList,
  claudeEnvShadowsRouter,
  type CrewSpawnInput,
  type CrewSpawnDeps,
  type ResolvedAgent,
} from "../crew-spawn.js";
import type {
  SquadrantConfig,
  RouterConfig,
  RuntimeDriver,
  PaneRef,
  ControlEvent,
  TaskRecord,
} from "@squadrant/shared";

// ─── fixtures ────────────────────────────────────────────────────────────────

const PROJ_PATH = "/fake/repo";
const PROJECT = "myproj";
const CAPTAIN_NAME = "myproj-captain";

function makeConfig(overrides?: Partial<SquadrantConfig["defaults"]>): SquadrantConfig {
  return {
    version: 1,
    projects: {
      [PROJECT]: {
        path: PROJ_PATH,
        captainName: CAPTAIN_NAME,
        spokeVault: "/fake/vault",
      },
    },
    defaults: {
      worktreeDir: ".worktrees",
      permissions: { command: "acceptEdits", captain: "acceptEdits", crew: "acceptEdits" },
      ...overrides,
    },
    runtime: "cmux",
  } as unknown as SquadrantConfig;
}

function makePaneRef(suffix = "42"): PaneRef {
  return { workspaceId: "workspace:1", surfaceId: `surface:${suffix}` };
}

function makeRuntime(captainId = "workspace:1", existingSurfaces: PaneRef[] = []): RuntimeDriver {
  return {
    name: "mock",
    probe: vi.fn(),
    list: vi.fn(),
    status: vi.fn().mockResolvedValue({ id: captainId, name: CAPTAIN_NAME, status: "running" }),
    spawn: vi.fn(),
    send: vi.fn(),
    sendKey: vi.fn(),
    readScreen: vi.fn(),
    stop: vi.fn(),
    newPane: vi.fn().mockImplementation(({ title }) => Promise.resolve({ ...makePaneRef(), title })),
    closePane: vi.fn().mockResolvedValue(undefined),
    sendToPane: vi.fn().mockResolvedValue(undefined),
    readPaneScreen: vi.fn().mockResolvedValue(""),
    listSurfaces: vi.fn().mockResolvedValue(existingSurfaces),
    spawnInjector: vi.fn(),
    sendToSurface: vi.fn(),
  } as unknown as RuntimeDriver;
}

function makeAgent(name = "claude"): ResolvedAgent {
  return {
    name,
    templateSuffix: name,
    buildCommand: vi.fn().mockReturnValue(`${name}-cli --interactive`),
  };
}

function makeSpawnDeps(runtime: RuntimeDriver, agent: ResolvedAgent): CrewSpawnDeps {
  const rec: TaskRecord = {
    id: "task-001",
    project: PROJECT,
    provider: "claude",
    mode: "interactive",
    state: "submitted",
    task: "do work",
    cwd: PROJ_PATH,
    createdAt: 0,
    lastHeartbeat: 0,
    lastEvent: "dispatch",
    heartbeatBudgetMs: 300000,
    attempts: [],
  };
  return {
    runtime,
    resolveAgent: vi.fn().mockReturnValue(agent),
    dispatchCrew: vi.fn().mockResolvedValue(rec),
    writeSettingsLocal: vi.fn(),
    writeOpencodeConfig: vi.fn().mockReturnValue("/fake/opencode.json"),
    writeRouterSettings: vi.fn().mockReturnValue("/fake/router-settings.json"),
    sendFirstTurn: vi.fn().mockResolvedValue({ delivered: true }),
    getFreePort: vi.fn().mockResolvedValue(9876),
    sendCodexFirstTurn: vi.fn().mockResolvedValue(undefined),
    onRouted: vi.fn(),
    onModelResolved: vi.fn(),
  };
}

// Reset call counts between tests; restore implementations that vi.clearAllMocks() clears.
beforeEach(() => {
  vi.clearAllMocks();
  addWorktreeMock.mockImplementation(
    (spec: { repoRoot: string; project: string; name: string }) =>
      `${spec.repoRoot}/.worktrees/${spec.project}-${spec.name}`,
  );
  resolveWorktreeBaseMock.mockReturnValue("main");
  loadConfigMock.mockReturnValue(makeConfig());
  vi.mocked(nodefs.copyFileSync).mockReset();
  initPromptFails.on = true;
});

// ─── runCrewSpawn ────────────────────────────────────────────────────────────

describe("runCrewSpawn", () => {
  it("throws when project is not in config", async () => {
    const config = makeConfig();
    const runtime = makeRuntime();
    const deps = makeSpawnDeps(runtime, makeAgent());
    await expect(runCrewSpawn({ project: "unknown", task: "do work" }, config, deps)).rejects.toThrow(
      "Project 'unknown' not found",
    );
  });

  it("throws when captain is not running", async () => {
    const config = makeConfig();
    const runtime = makeRuntime();
    vi.mocked(runtime.status).mockResolvedValue(null);
    const deps = makeSpawnDeps(runtime, makeAgent());
    await expect(runCrewSpawn({ project: PROJECT, task: "do work" }, config, deps)).rejects.toThrow(
      "is not running",
    );
  });

  it("throws when crew name is already taken", async () => {
    const config = makeConfig();
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const deps = makeSpawnDeps(runtime, makeAgent());
    await expect(
      runCrewSpawn({ project: PROJECT, task: "do work", name: "crew-1" }, config, deps),
    ).rejects.toThrow("already exists");
  });

  it("auto-names to crew-1 when no crews exist", async () => {
    const config = makeConfig();
    const runtime = makeRuntime();
    const deps = makeSpawnDeps(runtime, makeAgent());
    const pane = await runCrewSpawn({ project: PROJECT, task: "do work" }, config, deps);
    expect(pane.title).toBe("🔧 myproj:crew-1");
  });

  it("auto-names to crew-2 when crew-1 already exists", async () => {
    const config = makeConfig();
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const deps = makeSpawnDeps(runtime, makeAgent());
    const pane = await runCrewSpawn({ project: PROJECT, task: "do work" }, config, deps);
    expect(pane.title).toBe("🔧 myproj:crew-2");
  });

  it("throws for unknown agent", async () => {
    const config = makeConfig();
    const runtime = makeRuntime();
    const deps = makeSpawnDeps(runtime, makeAgent());
    deps.resolveAgent = vi.fn().mockReturnValue(null);
    await expect(
      runCrewSpawn({ project: PROJECT, task: "do work", agent: "bogus" }, config, deps),
    ).rejects.toThrow("Unknown agent 'bogus'");
  });

  describe("claude branch", () => {
    it("dispatches, writes settings, launches pane, sends first turn", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);

      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);

      expect(deps.dispatchCrew).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "claude", mode: "interactive", project: PROJECT }),
      );
      expect(deps.writeSettingsLocal).toHaveBeenCalledWith(expect.stringContaining(PROJ_PATH));
      expect(runtime.newPane).toHaveBeenCalledOnce();
      expect(runtime.sendToPane).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("SQUADRANT_CREW_TASK_ID=task-001"),
      );
      expect(deps.sendFirstTurn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("squadrant crew signal done"),
        expect.any(String),
      );
    });

    // #1143: roles.crew.env reaches the launch line; SQUADRANT_* from it is dropped; absent ⇒ untouched.
    it("prefixes the crew launch line with roles.crew.env and drops SQUADRANT_* keys", async () => {
      const config = makeConfig({
        roles: { crew: { agent: "claude", env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1", SQUADRANT_CREW_TASK_ID: "evil" } } },
      });
      const runtime = makeRuntime();
      const deps = makeSpawnDeps(runtime, makeAgent("claude"));
      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
      const typed = (runtime.sendToPane as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      expect(typed).toContain("CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=$'1' ");
      expect(typed).not.toContain("evil");
      expect(typed).toContain("SQUADRANT_CREW_TASK_ID=task-001");
    });

    it("adds nothing to the crew launch line when roles.crew.env is absent", async () => {
      const runtime = makeRuntime();
      const deps = makeSpawnDeps(runtime, makeAgent("claude"));
      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
      const typed = (runtime.sendToPane as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      expect(typed).not.toContain("CLAUDE_CODE_EXPERIMENTAL_CODE_MODE");
    });

    // #1090: the typed launch line must never depend on fitting in the pty's
    // 1024-byte canonical buffer, however long the cwd / flags are.
    it("types a short line when the crew launch command is longer than the tty limit", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      (agent.buildCommand as ReturnType<typeof vi.fn>).mockReturnValue(`claude --mcp-config '${"x".repeat(1500)}'`);
      const deps = makeSpawnDeps(runtime, agent);
      const prev = process.env.SQUADRANT_STATE_DIR;
      process.env.SQUADRANT_STATE_DIR = path.join(tmpdir(), `sq-launch-${process.pid}`);
      try {
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
      } finally {
        if (prev === undefined) delete process.env.SQUADRANT_STATE_DIR; else process.env.SQUADRANT_STATE_DIR = prev;
      }
      const typed = (runtime.sendToPane as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      expect(Buffer.byteLength(typed)).toBeLessThan(1024);
      expect(typed).toMatch(/^eval "\$\(cat '.*\.sh' && rm -f '.*\.sh'\)"$/);
    });

    // #730: a first-turn task above FIRST_TURN_INLINE_MAX_BYTES is spilled to a
    // temp file and replaced with a short pointer instead of being pasted into
    // the pane verbatim — the paste-and-confirm path has no way to verify a
    // large payload landed intact before Enter submits it (mid-sentence cuts
    // and whole dropped items were observed in the wild at ~2.5-3 KB).
    it("spills an oversized first-turn task to a temp file and sends a short pointer (#730)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      // Multi-line payload with parens, ===, and colons — the exact shape #730
      // reported damage on — well above the inline threshold.
      const bigTask = Array.from({ length: 80 }, (_, i) =>
        `${i + 1}. item (${i}) === detail: packages/core/src/daemon/start.ts exit marker persist ppid===1`,
      ).join("\n");
      expect(Buffer.byteLength(bigTask, "utf8")).toBeGreaterThan(1200);

      await runCrewSpawn({ project: PROJECT, task: bigTask }, config, deps);

      expect(vi.mocked(nodefs.writeFileSync)).toHaveBeenCalledWith(
        expect.stringContaining("squadrant-task-"),
        bigTask,
        "utf8",
      );
      expect(deps.sendFirstTurn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("cat it and follow it exactly"),
        expect.any(String),
      );
      expect(deps.sendFirstTurn).toHaveBeenCalledWith(
        expect.anything(),
        expect.not.stringContaining("packages/core/src/daemon/start.ts"),
        expect.any(String),
      );
      // The daemon dispatch still gets the full task text — only pane delivery is spilled.
      expect(deps.dispatchCrew).toHaveBeenCalledWith(expect.objectContaining({ task: bigTask }));
    });

    it("does NOT spill a short first-turn task (preserves current behavior) (#730)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);

      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);

      // #1064: resume.json (launch params for `crew resume`) is the only file written — no spill.
      expect(vi.mocked(nodefs.writeFileSync).mock.calls.map((c) => path.basename(String(c[0])))).toEqual(["resume.json"]);
      expect(deps.sendFirstTurn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("fix the bug"),
        expect.any(String),
      );
    });

    // #917: peer delivery replaces the pane paste for claude when the socket is up.
    describe("peer first turn (#917)", () => {
      it("delivered ⇒ whole multi-line brief goes over the peer channel, no pane paste", async () => {
        const runtime = makeRuntime();
        const deps = makeSpawnDeps(runtime, makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockResolvedValue({ kind: "delivered" });
        await runCrewSpawn({ project: PROJECT, task: "line one\nline two" }, makeConfig(), deps);
        expect(deps.sendFirstTurnPeer).toHaveBeenCalledWith(
          expect.objectContaining({
            taskId: "task-001",
            message: expect.stringContaining("line one\nline two"),
            messagingSocketPath: expect.stringMatching(/\.sock$/),
          }),
        );
        expect(deps.sendFirstTurn).not.toHaveBeenCalled();
      });

      it("fallback ⇒ existing pane path runs unchanged", async () => {
        const runtime = makeRuntime();
        const deps = makeSpawnDeps(runtime, makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockResolvedValue({ kind: "fallback" });
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
        expect(deps.sendFirstTurn).toHaveBeenCalledOnce();
      });

      it("peer dep throwing ⇒ falls back to the pane path", async () => {
        const runtime = makeRuntime();
        const deps = makeSpawnDeps(runtime, makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockRejectedValue(new Error("boom"));
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
        expect(deps.sendFirstTurn).toHaveBeenCalledOnce();
      });

      it("fallback ⇒ module delivers the whole framed brief, pane send not called (#1246)", async () => {
        const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockResolvedValue({ kind: "fallback" });
        deps.sendFirstTurnPlugin = vi.fn().mockResolvedValue("sent");
        await runCrewSpawn({ project: PROJECT, task: "line one\nline two" }, makeConfig(), deps);
        const peerMsg = vi.mocked(deps.sendFirstTurnPeer).mock.calls[0][0].message;
        expect(deps.sendFirstTurnPlugin).toHaveBeenCalledWith({ taskId: "task-001", project: PROJECT, name: expect.any(String), message: peerMsg });
        expect(peerMsg).toContain("line one\nline two");
        expect(deps.sendFirstTurn).not.toHaveBeenCalled();
      });

      it("module not taken (typed-ok) ⇒ pane send exactly as before (#1246)", async () => {
        const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockResolvedValue({ kind: "fallback" });
        deps.sendFirstTurnPlugin = vi.fn().mockResolvedValue("typed-ok");
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
        expect(deps.sendFirstTurn).toHaveBeenCalledOnce();
      });

      it("module delivery unknown (CLI timed out) ⇒ never pastes the brief (C1)", async () => {
        const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockResolvedValue({ kind: "fallback" });
        deps.sendFirstTurnPlugin = vi.fn().mockResolvedValue("unknown");
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
        expect(deps.sendFirstTurn).not.toHaveBeenCalled();
      });

      it("peer delivered ⇒ module not used (#1246)", async () => {
        const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockResolvedValue({ kind: "delivered" });
        deps.sendFirstTurnPlugin = vi.fn();
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
        expect(deps.sendFirstTurnPlugin).not.toHaveBeenCalled();
      });

      it("unconfirmed ⇒ never pastes a duplicate", async () => {
        const runtime = makeRuntime();
        const deps = makeSpawnDeps(runtime, makeAgent("claude"));
        deps.sendFirstTurnPeer = vi.fn().mockResolvedValue({ kind: "unconfirmed" });
        const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        try {
          await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
        } finally { spy.mockRestore(); }
        expect(deps.sendFirstTurn).not.toHaveBeenCalled();
      });
    });

    // #466: when sendFirstTurn resolves { delivered: false }, runCrewSpawn must NOT
    // report clean success — the caller gets the pane ref (crew is usable via send)
    // but the warning is surfaced via stderr so the captain knows to re-send.
    it("writes stderr warning when sendFirstTurn returns { delivered: false } (#466)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: false });

      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).toMatch(/first turn.*not.*delivered|not.*delivered.*first turn/i);
        expect(stderrOutput).toMatch(/crew send/i);
      } finally {
        stderrSpy.mockRestore();
      }
    });

    // #745 (rework per review): the hook's daemon-side confirmation is
    // PRIMARY for a claude crew with hooks installed — it is raced against the
    // scrape for the scrape's own full timeout window, not consulted only
    // after the scrape already gave up. A scrape failure alone must never
    // produce the false-negative warning when the hook confirms within that
    // window (here: immediately).
    it("suppresses the false-negative warning when the hook confirms even though the scrape itself never does (#745)", async () => {
      vi.useFakeTimers();
      try {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);
        // The scrape never resolves within the test — proves the warning path
        // isn't waiting on it, only on the raced hook confirmation.
        deps.sendFirstTurn = vi.fn().mockReturnValue(new Promise(() => {}));
        deps.getTaskRecord = vi.fn().mockResolvedValue({
          id: "task-001",
          firstTurnConfirmedAt: Date.now(),
        } as TaskRecord);

        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const promise = runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        // No timer advance needed — firstTrueOrBothFalse resolves on the hook's
        // first (immediately-confirmed) check, via microtasks only.
        await promise;
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).not.toMatch(/not.*delivered/i);
        expect(deps.getTaskRecord).toHaveBeenCalledWith(PROJECT, "task-001");
        stderrSpy.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    // #745 (rework): a fast scrape SUCCESS is an early-exit hint — it must not
    // be made to wait out the (now much longer) hook-confirmation window.
    it("lets a fast scrape success short-circuit without waiting for the hook window (#745)", async () => {
      vi.useFakeTimers();
      try {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);
        deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: true });
        // Never confirms — if the implementation waited for this to time out,
        // the promise below would never settle without a huge timer advance.
        deps.getTaskRecord = vi.fn().mockResolvedValue({ id: "task-001" } as TaskRecord);

        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const promise = runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        await promise;
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).not.toMatch(/not.*delivered/i);
        stderrSpy.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    // #745 (rework): when NEITHER the scrape nor the hook confirms within the
    // full window, the warning must still fire — this is a fix for false
    // negatives, not a way to silence genuine non-delivery.
    it("still warns when neither the scrape nor the hook confirms within the full window (#745)", async () => {
      vi.useFakeTimers();
      try {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);
        deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: false });
        deps.getTaskRecord = vi.fn().mockResolvedValue({ id: "task-001" } as TaskRecord);

        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const promise = runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        await vi.advanceTimersByTimeAsync(101_000);
        await promise;
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).toMatch(/first turn.*not.*delivered|not.*delivered.*first turn/i);
        expect(stderrOutput).toMatch(/crew send/i);
        stderrSpy.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    // #745: reproduces the exact race the review flagged — a hook confirmation
    // that lands AFTER a fast scrape failure (but well inside the shared
    // window) must still suppress the warning. This is what a fixed-count
    // post-failure poll (the original band-aid) could miss.
    it("suppresses the warning when the hook confirms well after the scrape has already failed (#745)", async () => {
      vi.useFakeTimers();
      try {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);
        deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: false });
        let confirmedAt: number | undefined;
        deps.getTaskRecord = vi.fn().mockImplementation(async () =>
          ({ id: "task-001", firstTurnConfirmedAt: confirmedAt }) as TaskRecord,
        );

        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const promise = runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        // Well past where a 3x1s post-failure poll would have given up, but
        // still inside the shared confirmation window.
        setTimeout(() => { confirmedAt = Date.now(); }, 10_000);
        await vi.advanceTimersByTimeAsync(12_000);
        await promise;
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).not.toMatch(/not.*delivered/i);
        stderrSpy.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    // #745 live regression (0.19.3, 2026-09-03): the hook window was anchored at
    // SPAWN START (100s), but the scrape — which is what actually SENDS the
    // keystrokes — can legitimately run longer than that (90s readiness cap +
    // ~16s of submit retries + a confirmedSendToPane fallback). The hook can
    // therefore only stamp AFTER the poll's fixed window has already expired:
    // measured 108.7s (task 33308346 — createdAt 1788409451151,
    // firstTurnConfirmedAt 1788409559822), producing the false "First turn not
    // delivered" warning on 3/3 spawns. The window must outlive the scrape.
    it("suppresses the warning when the hook confirms just after a very slow scrape failure (#745 live)", async () => {
      vi.useFakeTimers();
      try {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);
        // Scrape grinds for 108s (90s readiness cap + retries) and gives up.
        deps.sendFirstTurn = vi.fn().mockImplementation(
          () => new Promise((resolve) => setTimeout(() => resolve({ delivered: false }), 108_000)),
        );
        let confirmedAt: number | undefined;
        deps.getTaskRecord = vi.fn().mockImplementation(async () =>
          ({ id: "task-001", firstTurnConfirmedAt: confirmedAt }) as TaskRecord,
        );
        // The hook stamps a second after the scrape gave up — the paste DID land.
        setTimeout(() => { confirmedAt = Date.now(); }, 109_000);

        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const promise = runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        await vi.advanceTimersByTimeAsync(130_000);
        await promise;
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).not.toMatch(/not.*delivered/i);
        stderrSpy.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    // #745: when getTaskRecord is absent (pure unit test / no daemon wired),
    // behavior must be identical to before this fix — warn immediately, no poll.
    it("warns immediately without polling when getTaskRecord is not wired (#745)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: false });
      // getTaskRecord intentionally not set

      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).toMatch(/first turn.*not.*delivered|not.*delivered.*first turn/i);
      } finally {
        stderrSpy.mockRestore();
      }
    });

    // #798: a scrape that NEVER settles (claude tab idle at the `❯` prompt, no
    // delivery) must not hold the first-turn await open forever. The overall
    // deadline falls through to the non-delivery warning and returns.
    it("does not hang when sendFirstTurn never settles — warns at the overall deadline (#798)", async () => {
      vi.useFakeTimers();
      try {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);
        // The scrape never resolves — the exact live hang from #798.
        deps.sendFirstTurn = vi.fn().mockReturnValue(new Promise(() => {}));
        // The hook never confirms either.
        deps.getTaskRecord = vi.fn().mockResolvedValue({ id: "task-001" } as TaskRecord);

        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const promise = runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        await vi.advanceTimersByTimeAsync(181_000);
        await promise; // must resolve (never hang)
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).toMatch(/first turn.*not.*delivered|not.*delivered.*first turn/i);
        stderrSpy.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    // #798: the overall deadline must not change the confirmed path — a scrape
    // success still resolves immediately, with no warning.
    it("still resolves on a confirmed first turn without waiting for the deadline (#798)", async () => {
      vi.useFakeTimers();
      try {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);
        deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: true });
        deps.getTaskRecord = vi.fn().mockResolvedValue({ id: "task-001" } as TaskRecord);

        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const promise = runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);
        await promise; // resolves via microtasks, no timer advance
        const stderrOutput = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(stderrOutput).not.toMatch(/not.*delivered/i);
        stderrSpy.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    // #472: when hooks are installed (writeSettingsLocal succeeds), the scrape must
    // NOT emit task.first-turn.confirmed — UserPromptSubmit hook is the sole source.
    it("does NOT emit task.first-turn.confirmed from scrape when hooks installed (#472)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: true });
      const emitEvent = vi.fn().mockResolvedValue(undefined);
      deps.emitEvent = emitEvent;
      // writeSettingsLocal succeeds (default mock returns undefined — no throw)

      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);

      expect(emitEvent).not.toHaveBeenCalled();
    });

    // #472: when writeSettingsLocal throws (OS error / hook install failure),
    // scrape confirmation is the fallback so the crew isn't silently lost.
    it("emits task.first-turn.confirmed from scrape when writeSettingsLocal fails (fallback) (#472)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.writeSettingsLocal = vi.fn().mockImplementation(() => { throw new Error("ENOENT"); });
      deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: true });
      const emitEvent = vi.fn().mockResolvedValue(undefined);
      deps.emitEvent = emitEvent;

      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);

      expect(emitEvent).toHaveBeenCalledWith(
        PROJECT,
        expect.objectContaining({ type: "task.first-turn.confirmed", id: "task-001" }),
      );
    });

    // #466: when emitEvent is absent (not wired), delivered=true is a no-op —
    // the spawn still succeeds (backward-compat for callers without the dep).
    it("succeeds without error when emitEvent is absent and delivered=true (#466)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: true });
      // emitEvent intentionally not set

      await expect(
        runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps),
      ).resolves.toBeDefined();
    });

    it("respects permissionMode from config", async () => {
      const config = makeConfig({ permissions: { command: "auto", captain: "auto", crew: "auto" } });
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      await runCrewSpawn({ project: PROJECT, task: "t" }, config, deps);
      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ permissionMode: "auto" }),
      );
    });

    it("passes a project-and-crew-tied sessionName so the driver can emit `-n` (#708)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      await runCrewSpawn({ project: PROJECT, task: "t", name: "fix-706" }, config, deps);
      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ sessionName: "squadrant-crew-myproj-fix-706" }),
      );
    });

    it("uses worktree cwd by default (no --shared)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      await runCrewSpawn({ project: PROJECT, task: "t" }, config, deps);
      expect(addWorktreeMock).toHaveBeenCalledWith(
        expect.objectContaining({ repoRoot: PROJ_PATH, project: PROJECT }),
      );
    });

    it("uses proj.path for --shared (no addWorktree)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      await runCrewSpawn({ project: PROJECT, task: "t", shared: true }, config, deps);
      expect(addWorktreeMock).not.toHaveBeenCalled();
      expect(runtime.sendToPane).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining(`cd '${PROJ_PATH}'`),
      );
    });

    // #458: --task-file with isolated worktree
    describe("--task-file with isolated worktree (#458)", () => {
      it("claude never copies the task file into the worktree (the brief is stored with the task)", async () => {
        const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));

        await runCrewSpawn(
          { project: PROJECT, task: "full brief contents", taskFile: "/tmp/task-brief.md" },
          makeConfig(),
          deps,
        );

        expect(vi.mocked(nodefs.copyFileSync)).not.toHaveBeenCalled();
      });

      it("does NOT copy task file for --shared spawn (preserves current behavior)", async () => {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);

        await runCrewSpawn(
          { project: PROJECT, task: "full brief contents", taskFile: "/tmp/task-brief.md", shared: true },
          config,
          deps,
        );

        expect(vi.mocked(nodefs.copyFileSync)).not.toHaveBeenCalled();
        // Shared spawn still inlines the task text
        expect(deps.sendFirstTurn).toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining("full brief contents"),
          expect.any(String),
        );
      });

      it("does NOT copy when no taskFile is provided (preserves current behavior)", async () => {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);

        await runCrewSpawn({ project: PROJECT, task: "direct positional task" }, config, deps);

        expect(vi.mocked(nodefs.copyFileSync)).not.toHaveBeenCalled();
        expect(deps.sendFirstTurn).toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining("direct positional task"),
          expect.any(String),
        );
      });

      it("does NOT copy for stdin (taskFile = '-')", async () => {
        const config = makeConfig();
        const runtime = makeRuntime();
        const agent = makeAgent("claude");
        const deps = makeSpawnDeps(runtime, agent);

        await runCrewSpawn(
          { project: PROJECT, task: "stdin task content", taskFile: "-" },
          config,
          deps,
        );

        expect(vi.mocked(nodefs.copyFileSync)).not.toHaveBeenCalled();
        expect(deps.sendFirstTurn).toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining("stdin task content"),
          expect.any(String),
        );
      });
    });
  });

  // Spec 2026-10-26-first-turn-init-prompt: the first turn is claude's launch-time
  // positional prompt (a real user turn), read by the shell from init.md.
  describe("claude launch-time init prompt", () => {
    const written = (suffix: string) =>
      vi.mocked(nodefs.writeFileSync).mock.calls.find(([f]) => String(f).endsWith(suffix));

    beforeEach(() => { initPromptFails.on = false; });

    it("writes brief.md + init.md in the per-task state dir and launches with --session-id + the init file; no first-turn send", async () => {
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.sendFirstTurnPeer = vi.fn();
      deps.sendFirstTurnPlugin = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
      expect(deps.sendFirstTurnPlugin).not.toHaveBeenCalled();

      const taskDir = path.join(process.env.SQUADRANT_STATE_DIR!, PROJECT, "task-001");
      expect(written(`${PROJECT}/task-001/brief/brief.md`)?.[0]).toBe(path.join(taskDir, "brief", "brief.md"));
      expect(written(`${PROJECT}/task-001/brief/brief.md`)?.[1]).toBe("fix the bug");
      const sessionId = vi.mocked(deps.dispatchCrew).mock.calls[0][0].sessionId;
      expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(agent.buildCommand).toHaveBeenCalledWith(expect.objectContaining({
        sessionId,
        initPromptFile: path.join(taskDir, "init.md"),
        addDirs: [path.join(taskDir, "brief")],
      }));
      expect(deps.sendFirstTurn).not.toHaveBeenCalled();
      expect(deps.sendFirstTurnPeer).not.toHaveBeenCalled();
    });

    it("a short positional brief goes inline, under the 📨 header and with the completion protocol", async () => {
      const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));

      await runCrewSpawn({ project: PROJECT, task: "line one\nline two" }, makeConfig(), deps);

      const init = String(written("/init.md")?.[1]);
      expect(init.startsWith("📨 captain:myproj → task · taskId: task-001\n")).toBe(true);
      expect(init).toContain("line one\nline two");
      expect(init).toContain("crew_signal_done");
      expect(init).not.toContain("to get your task brief");
    });

    it("a --task-file brief (any size) is a Read pointer to brief.md, stored verbatim", async () => {
      const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));

      await runCrewSpawn({ project: PROJECT, task: "short file brief", taskFile: "/tmp/b.md" }, makeConfig(), deps);

      const briefFile = String(written("/brief.md")?.[0]);
      expect(written("/brief.md")?.[1]).toBe("short file brief");
      const init = String(written("/init.md")?.[1]);
      expect(init).toContain(`Read ${briefFile} to get your task brief, then execute it.`);
      expect(init).not.toContain("short file brief");
    });

    it("an oversized positional brief becomes a Read pointer", async () => {
      const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));
      const big = "x".repeat(INIT_PROMPT_INLINE_MAX_BYTES + 1);

      await runCrewSpawn({ project: PROJECT, task: big }, makeConfig(), deps);

      expect(String(written("/init.md")?.[1])).toContain("to get your task brief, then execute it.");
      expect(written("/brief.md")?.[1]).toBe(big);
    });

    it("waits on the boot watcher; a bare shell terminalizes the task (#892)", async () => {
      const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));
      deps.watchClaudeBoot = vi.fn().mockResolvedValue({ booted: false, agentNotStarted: true });
      deps.emitEvent = vi.fn().mockResolvedValue(undefined);

      await expect(runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps)).rejects.toThrow(/did not start/);
      expect(deps.watchClaudeBoot).toHaveBeenCalledWith(expect.objectContaining({ messagingSocketPath: expect.stringMatching(/\.sock$/) }));
      expect(deps.emitEvent).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ type: "task.failed" }));
    });

    it("warns when claude never registers (no hook confirmation either)", async () => {
      const deps = makeSpawnDeps(makeRuntime(), makeAgent("claude"));
      deps.watchClaudeBoot = vi.fn().mockResolvedValue({ booted: false });
      const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, makeConfig(), deps);
        expect(spy.mock.calls.some(([m]) => String(m).includes("First turn not delivered"))).toBe(true);
      } finally { spy.mockRestore(); }
      expect(deps.sendFirstTurn).not.toHaveBeenCalled();
    });
  });

  describe("opencode branch", () => {
    it("gets free port, dispatches with budgetMs 86400000, writes opencode config", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn(
        { project: PROJECT, task: "do work", agent: "opencode", agentExplicit: true },
        config,
        deps,
      );

      expect(deps.getFreePort).toHaveBeenCalledOnce();
      expect(deps.dispatchCrew).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "opencode", budgetMs: 86400000, serverPort: 9876 }),
      );
      expect(deps.writeOpencodeConfig).toHaveBeenCalledWith(
        expect.objectContaining({ project: PROJECT, taskId: "task-001" }),
      );
      expect(deps.sendFirstTurn).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ splashMarker: "Ask anything" }),
      );
    });

    it("sets gateBash when approval flag is set", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn(
        { project: PROJECT, task: "t", agent: "opencode", agentExplicit: true, approval: true },
        config,
        deps,
      );

      expect(deps.writeOpencodeConfig).toHaveBeenCalledWith(
        expect.objectContaining({ gateBash: true }),
      );
    });
  });

  describe("opencode branch — gate wiring (#828 P6-C phase 2)", () => {
    function sentCommand(runtime: RuntimeDriver): string {
      const calls = (runtime.sendToPane as ReturnType<typeof vi.fn>).mock.calls;
      return calls[calls.length - 1][1] as string;
    }

    it("gate off (default) — launches opencode exactly as today, byte-identical", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, config, deps);

      expect(sentCommand(runtime)).toContain("opencode-cli --interactive");
      expect(sentCommand(runtime)).not.toContain("gate opencode-run");
    });

    it("gate on + auto-gate engine + credential present — routes through the adapter on squadrant's own port", async () => {
      const config = makeConfig({ gate: { mode: "on", engine: "auto-gate" } });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.env = { TYPESAFE_API_KEY: "sk-test" } as NodeJS.ProcessEnv;

      await runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, config, deps);

      expect(sentCommand(runtime)).toContain("squadrant gate opencode-run --port 9876");
      expect(sentCommand(runtime)).not.toContain("opencode-cli --interactive");
    });

    it("safety fallback: gate on but credential absent — direct launch + one warning, never blocks the crew", async () => {
      const config = makeConfig({ gate: { mode: "on", engine: "auto-gate" } });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.env = {} as NodeJS.ProcessEnv;
      deps.hasAutoGateCredential = vi.fn().mockReturnValue(false);
      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, config, deps);

      expect(sentCommand(runtime)).toContain("opencode-cli --interactive");
      expect(sentCommand(runtime)).not.toContain("gate opencode-run");
      expect(stderrSpy.mock.calls.some(([s]) => String(s).includes("credential not present"))).toBe(true);
      stderrSpy.mockRestore();
    });

    it("#828: gate wrap sets bash+edit to ask so auto-gate's watcher sees prompts", async () => {
      const config = makeConfig({ gate: { mode: "on", engine: "auto-gate" } });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.env = { TYPESAFE_API_KEY: "sk-test" } as NodeJS.ProcessEnv;

      await runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, config, deps);

      expect(deps.writeOpencodeConfig).toHaveBeenCalledWith(expect.objectContaining({ gateBash: true, gateEdit: true }));
    });

    it("#828: unwrapped crew config has no gate flags (unchanged)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, config, deps);

      const arg = (deps.writeOpencodeConfig as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(arg.gateBash).toBeUndefined();
      expect(arg.gateEdit).toBeUndefined();
    });

    it("gate wrap + --approval: auto-gate owns permission answering (single answerer; no separate CP3-only gate)", async () => {
      const config = makeConfig({ gate: { mode: "on", engine: "auto-gate" } });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.env = { TYPESAFE_API_KEY: "sk-test" } as NodeJS.ProcessEnv;

      await runCrewSpawn(
        { project: PROJECT, task: "t", agent: "opencode", agentExplicit: true, approval: true },
        config,
        deps,
      );

      // bash is "ask" only because the gate wrap needs it (with gateEdit), not CP3.
      expect(deps.writeOpencodeConfig).toHaveBeenCalledWith(expect.objectContaining({ gateBash: true, gateEdit: true }));
    });
  });

  // #627 item B: an opencode/codex/gemini crew that resolves to an Anthropic
  // model still depends on the provider a fallback is meant to route around.
  // onModelResolved lets the CLI edge warn (not block — crews are less
  // catastrophic and more often intentional than a captain on the same path).
  describe("onModelResolved (#627 item B)", () => {
    it("fires with the resolved agent+model for a non-claude spawn", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn(
        { project: PROJECT, task: "t", agent: "opencode", agentExplicit: true, model: "anthropic/claude-sonnet-4-5" },
        config,
        deps,
      );

      expect(deps.onModelResolved).toHaveBeenCalledWith({
        agentName: "opencode",
        model: "anthropic/claude-sonnet-4-5",
      });
    });

    it("fires with model=undefined when nothing resolves a model (opencode falls through to its own default)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, config, deps);

      expect(deps.onModelResolved).toHaveBeenCalledWith({ agentName: "opencode", model: undefined });
    });

    it("does NOT fire for the claude branch (claude on an anthropic model is expected, not a trap)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "t", agent: "claude", agentExplicit: true }, config, deps);

      expect(deps.onModelResolved).not.toHaveBeenCalled();
    });

    it("does not throw when onModelResolved is absent (optional dep)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      delete (deps as { onModelResolved?: unknown }).onModelResolved;

      await expect(
        runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, config, deps),
      ).resolves.toBeDefined();
    });
  });

  describe("codex branch", () => {
    it("dispatches codex, creates pane with attach command, sends first turn fire-and-forget", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("codex");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn(
        { project: PROJECT, task: "do work", agent: "codex", agentExplicit: true },
        config,
        deps,
      );

      expect(deps.dispatchCrew).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "codex", mode: "interactive" }),
      );
      expect(runtime.sendToPane).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("squadrant crew attach task-001"),
      );
      expect(deps.sendCodexFirstTurn).toHaveBeenCalledWith("task-001", `📨 captain:${PROJECT} → task · taskId: task-001\ndo work`);
    });

    it("#1100: awaits the first turn and reports a miss instead of dropping it", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("codex");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.sendCodexFirstTurn = vi.fn().mockImplementation(() => new Promise((_, rej) => setTimeout(() => rej(new Error("socket closed")), 20)));
      const written: string[] = [];
      const spy = vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => { written.push(String(c)); return true; });
      try {
        await runCrewSpawn({ project: PROJECT, task: "do work", agent: "codex", agentExplicit: true }, config, deps);
      } finally {
        spy.mockRestore();
      }
      // The warning exists by the time the spawn resolves (a fire-and-forget send lost it at CLI exit).
      expect(written.join("")).toMatch(/First turn not delivered.*socket closed.*crew send/);
    });

    it("sends short Read first-turn to codex when taskFile is set for isolated worktree", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("codex");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn(
        { project: PROJECT, task: "full brief", taskFile: "/tmp/codex-brief.md", agent: "codex", agentExplicit: true },
        config,
        deps,
      );

      expect(vi.mocked(nodefs.copyFileSync)).toHaveBeenCalledWith(
        "/tmp/codex-brief.md",
        expect.stringContaining("codex-brief.md"),
      );
      // sendCodexFirstTurn receives the short "Read" message, not the full content
      expect(deps.sendCodexFirstTurn).toHaveBeenCalledWith(
        "task-001",
        expect.stringContaining("Read ./codex-brief.md"),
      );
      expect(deps.sendCodexFirstTurn).toHaveBeenCalledWith(
        "task-001",
        expect.not.stringContaining("full brief"),
      );
    });
  });

  describe("routing", () => {
    it("suppresses routing when agentExplicit is true", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn(
        { project: PROJECT, task: "do work", agent: "claude", agentExplicit: true },
        config,
        deps,
      );

      expect(deps.onRouted).not.toHaveBeenCalled();
      expect(deps.resolveAgent).toHaveBeenCalledWith("claude");
    });

    it("fires onRouted and applies model when routing matches", async () => {
      const config = {
        ...makeConfig(),
        defaults: {
          ...makeConfig().defaults,
          crewRouting: {
            rules: [{ match: "daemon", agent: "opencode", tier: "standard", model: "gpt-4" }],
          },
        },
      } as unknown as SquadrantConfig;
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "fix daemon bug" }, config, deps);

      expect(deps.onRouted).toHaveBeenCalledWith(
        expect.objectContaining({ agent: "opencode", tier: "standard" }),
      );
      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ model: "gpt-4" }),
      );
    });

    it("suppresses routing when model is explicitly provided", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "do work", model: "opus" }, config, deps);

      expect(deps.onRouted).not.toHaveBeenCalled();
      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ model: "opus" }),
      );
    });

    it("applies the rule backend and reports it via onBackendResolved", async () => {
      const config = {
        ...makeConfig(),
        defaults: {
          ...makeConfig().defaults,
          router: { kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go", apiKey: "k" },
          crewRouting: {
            rules: [{ match: "refactor", agent: "claude", tier: "hard", backend: "proxy", model: "flash" }],
          },
        },
      } as unknown as SquadrantConfig;
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.onBackendResolved = vi.fn();
      // #775: a routed spawn now requires daemon-resolved credentials.
      deps.routerCredentials = vi
        .fn()
        .mockResolvedValue({ backend: "proxy", baseUrl: "http://127.0.0.1:1", token: "t" });

      await runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, config, deps);

      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "proxy" });
    });

    it("prefers an explicit backend over the rule", async () => {
      const config = {
        ...makeConfig(),
        defaults: {
          ...makeConfig().defaults,
          router: { kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go", apiKey: "k" },
          crewRouting: { rules: [{ match: "refactor", agent: "claude", tier: "hard", backend: "proxy" }] },
        },
      } as unknown as SquadrantConfig;
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.onBackendResolved = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "refactor the daemon", backend: "native" }, config, deps);

      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "native" });
    });

    it("defaults to native when neither rule nor role sets a backend", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.onBackendResolved = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "plain work" }, config, deps);

      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "native" });
    });

    it("throws when a proxy backend is selected without defaults.router", async () => {
      const config = {
        ...makeConfig(),
        defaults: {
          ...makeConfig().defaults,
          crewRouting: { rules: [{ match: "refactor", agent: "claude", tier: "hard", backend: "proxy" }] },
        },
      } as unknown as SquadrantConfig;
      const runtime = makeRuntime();
      const deps = makeSpawnDeps(runtime, makeAgent("claude"));

      await expect(
        runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, config, deps),
      ).rejects.toThrow(/defaults\.router is not configured/);
    });

    it("expands a model alias for the resolved agent", async () => {
      const config = {
        ...makeConfig(),
        defaults: {
          ...makeConfig().defaults,
          router: {
            kind: "opencode-go",
            baseUrl: "https://opencode.ai/zen/go",
            apiKey: "k",
            models: { flash: { upstream: "deepseek-v4.1-flash", agents: { opencode: "opencode-go/deepseek-v4.1-flash" } } },
          },
          crewRouting: { rules: [{ match: "daemon", agent: "opencode", tier: "standard", model: "flash" }] },
        },
      } as unknown as SquadrantConfig;
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "fix daemon bug" }, config, deps);

      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ model: "opencode-go/deepseek-v4.1-flash" }),
      );
    });

    it("applies the role backend when the role's agent matches the resolved agent", async () => {
      const config = makeConfig({
        router: { kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go", apiKey: "k" },
        roles: { crew: { agent: "claude", backend: "proxy" } },
      });
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.onBackendResolved = vi.fn();
      // #775: a routed spawn now requires daemon-resolved credentials.
      deps.routerCredentials = vi
        .fn()
        .mockResolvedValue({ backend: "proxy", baseUrl: "http://127.0.0.1:1", token: "t" });

      await runCrewSpawn({ project: PROJECT, task: "plain work" }, config, deps);

      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "proxy" });
    });

    it("ignores the role backend when the role's agent does not match the resolved agent", async () => {
      const config = makeConfig({
        router: { kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go", apiKey: "k" },
        roles: { crew: { agent: "claude", backend: "proxy" } },
        crewRouting: { rules: [{ match: "daemon", agent: "opencode", tier: "standard" }] },
      });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.onBackendResolved = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "fix daemon bug" }, config, deps);

      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "native" });
    });
  });

  // ── U3 router env injection (#775) ────────────────────────────────────────

  describe("router env injection (#775)", () => {
    it("injects the router env prefix for a routed claude spawn", async () => {
      const config = makeConfig({
        router: {
          kind: "opencode-go",
          baseUrl: "https://opencode.ai/zen/go",
          apiKey: "k",
          models: { flash: { upstream: "deepseek-v4.1-flash" } },
        },
        crewRouting: {
          rules: [{ match: "refactor", agent: "claude", tier: "hard", backend: "proxy", model: "flash" }],
        },
      });
      const runtime = makeRuntime();
      const deps = makeSpawnDeps(runtime, makeAgent("claude"));
      const routerCredentials = vi.fn().mockResolvedValue({
        backend: "proxy",
        baseUrl: "http://127.0.0.1:53421",
        token: "minted-tok",
      });
      deps.routerCredentials = routerCredentials;

      await runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, config, deps);

      expect(routerCredentials).toHaveBeenCalledWith({ project: PROJECT, backend: "proxy" });
      const line = vi.mocked(runtime.sendToPane).mock.calls[0]![1] as string;
      expect(line).toContain("ANTHROPIC_BASE_URL=$'http://127.0.0.1:53421'");
      expect(line).toContain("ANTHROPIC_AUTH_TOKEN=$'minted-tok'");
      expect(line).toContain("ANTHROPIC_API_KEY=$''");
      expect(line).toContain("ANTHROPIC_MODEL=$'deepseek-v4.1-flash'");
      expect(line).toContain("CMUX_PRESERVE_CLAUDE_AUTH_SELECTION_ENV=$'1'");
      // The assignments must precede `nice` — `nice -n 10 FOO=bar cmd` is invalid.
      expect(line.indexOf("ANTHROPIC_BASE_URL")).toBeLessThan(line.indexOf("nice -n"));
    });

    it("routed claude spawn selects permission_mode=default and injects SQUADRANT_GATE=on (#772)", async () => {
      const config = makeConfig({
        // Operator config still says auto — the rubric owns this one now.
        permissions: { command: "auto", captain: "auto", crew: "auto" },
        router: { kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go", apiKey: "k" },
        crewRouting: {
          rules: [{ match: "refactor", agent: "claude", tier: "hard", backend: "proxy" }],
        },
      });
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.routerCredentials = vi.fn().mockResolvedValue({
        backend: "proxy",
        baseUrl: "http://127.0.0.1:53421",
        token: "t",
      });

      await runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, config, deps);

      const line = vi.mocked(runtime.sendToPane).mock.calls[0]![1] as string;
      expect(line).toContain("SQUADRANT_GATE=on");
      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ permissionMode: "default" }),
      );
    });

    it("fails loud when a routed spawn has no credentials provider", async () => {
      const config = makeConfig({
        router: { kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go", apiKey: "k" },
        crewRouting: {
          rules: [{ match: "refactor", agent: "claude", tier: "hard", backend: "proxy" }],
        },
      });
      const runtime = makeRuntime();
      const deps = makeSpawnDeps(runtime, makeAgent("claude"));

      await expect(
        runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, config, deps),
      ).rejects.toThrow(/no daemon credentials provider/);
    });

    it("injects nothing for a native claude spawn (byte-for-byte)", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.routerCredentials = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "fix the bug" }, config, deps);

      const line = vi.mocked(runtime.sendToPane).mock.calls[0]![1] as string;
      expect(line).not.toContain("ANTHROPIC_");
      expect(line).not.toContain("CMUX_PRESERVE");
      // Native keeps the operator's configured permission mode and injects no gate.
      expect(line).not.toContain("SQUADRANT_GATE");
      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ permissionMode: "acceptEdits" }),
      );
      expect(deps.routerCredentials).not.toHaveBeenCalled();
      // #772: a native spawn carries no per-spawn --settings and never writes one.
      expect(deps.writeRouterSettings).not.toHaveBeenCalled();
      expect(agent.buildCommand).not.toHaveBeenCalledWith(
        expect.objectContaining({ settingsPath: expect.any(String) }),
      );
    });
  });

  // ── #772: claudeEnv shadowing the router backend ──────────────────────────

  describe("claudeEnv shadowing the router backend (#772)", () => {
    function routedConfig(claudeEnv?: Record<string, string>) {
      return makeConfig({
        router: {
          kind: "opencode-go",
          baseUrl: "https://opencode.ai/zen/go",
          apiKey: "k",
          models: { flash: { upstream: "deepseek-v4.1-flash" } },
        },
        crewRouting: {
          rules: [{ match: "refactor", agent: "claude", tier: "hard", backend: "proxy", model: "flash" }],
        },
        ...(claudeEnv ? { claudeEnv } : {}),
      });
    }

    function routedDeps(runtime: RuntimeDriver, agent: ResolvedAgent = makeAgent("claude")) {
      const deps = makeSpawnDeps(runtime, agent);
      deps.routerCredentials = vi.fn().mockResolvedValue({
        backend: "proxy",
        baseUrl: "http://127.0.0.1:53421",
        token: "minted-tok",
      });
      return deps;
    }

    it("carries the router env in a per-spawn --settings file that outranks settings.json", async () => {
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = routedDeps(runtime, agent);

      await runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, routedConfig(), deps);

      expect(deps.writeRouterSettings).toHaveBeenCalledWith({
        stateRoot: expect.any(String),
        project: PROJECT,
        taskId: "task-001",
        env: expect.objectContaining({
          ANTHROPIC_BASE_URL: "http://127.0.0.1:53421",
          ANTHROPIC_AUTH_TOKEN: "minted-tok",
          ANTHROPIC_MODEL: "deepseek-v4.1-flash",
        }),
      });
      // The written path is passed to claude via --settings (level 2), which
      // outranks the user's ~/.claude/settings.json (level 5).
      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ settingsPath: "/fake/router-settings.json" }),
      );
    });

    it("carries the operator's non-ANTHROPIC claudeEnv keys into the per-spawn --settings env (D1)", async () => {
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = routedDeps(runtime, agent);

      await runCrewSpawn(
        { project: PROJECT, task: "refactor the daemon" },
        routedConfig({
          ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
          CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: "1",
        }),
        deps,
      );

      const env = vi.mocked(deps.writeRouterSettings!).mock.calls[0]![0].env;
      expect(env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT).toBe("1");
      // Shim URL wins — the claudeEnv ANTHROPIC_* value must not leak through.
      expect(env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:53421");
    });

    it("warns when defaults.claudeEnv sets ANTHROPIC_* on a routed spawn", async () => {
      const runtime = makeRuntime();
      const deps = routedDeps(runtime);
      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        await runCrewSpawn(
          { project: PROJECT, task: "refactor the daemon" },
          routedConfig({ ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go", CLAUDE_AFK_TIMEOUT_MS: "1" }),
          deps,
        );
        const out = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(out).toContain("defaults.claudeEnv sets ANTHROPIC_BASE_URL");
        expect(out).toMatch(/shadow the router shim/i);
      } finally {
        stderrSpy.mockRestore();
      }
    });

    it("does not warn when claudeEnv has no ANTHROPIC_* keys", async () => {
      const runtime = makeRuntime();
      const deps = routedDeps(runtime);
      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        await runCrewSpawn(
          { project: PROJECT, task: "refactor the daemon" },
          routedConfig({ CLAUDE_AFK_TIMEOUT_MS: "240000" }),
          deps,
        );
        const out = stderrSpy.mock.calls.map((c) => c[0]).join("");
        expect(out).not.toMatch(/shadow the router shim/i);
      } finally {
        stderrSpy.mockRestore();
      }
    });

    it("fails loud when a routed spawn has no per-spawn settings writer", async () => {
      const runtime = makeRuntime();
      const deps = routedDeps(runtime);
      delete deps.writeRouterSettings;

      await expect(
        runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, routedConfig(), deps),
      ).rejects.toThrow(/per-spawn --settings writer/);
    });

    it("claudeEnvShadowsRouter returns only ANTHROPIC_* keys", () => {
      expect(claudeEnvShadowsRouter(undefined)).toEqual([]);
      expect(claudeEnvShadowsRouter({ CLAUDE_AFK_TIMEOUT_MS: "1" })).toEqual([]);
      expect(
        claudeEnvShadowsRouter({ ANTHROPIC_BASE_URL: "x", ANTHROPIC_API_KEY: "y", FOO: "z" }),
      ).toEqual(["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY"]);
    });
  });

  // ── U4: native multi-CLI coexistence & harness/backend split (#776) ────────
  // Pins the U4 acceptance criteria on top of U2 (#774) + U3 (#775). No new
  // production behavior — these lock the contract so a later change cannot
  // regress harness/backend independence.

  describe("native multi-CLI coexistence (#776)", () => {
    const router: RouterConfig = { kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go", apiKey: "k" };

    it("routes { agent: codex, backend: native } to native codex without touching the router", async () => {
      const config = makeConfig({
        router,
        crewRouting: { rules: [{ tier: "quota", match: "quota work", agent: "codex", backend: "native" }] },
      });
      const runtime = makeRuntime();
      const agent = makeAgent("codex");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.onBackendResolved = vi.fn();
      deps.routerCredentials = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "quota work" }, config, deps);

      expect(deps.resolveAgent).toHaveBeenCalledWith("codex");
      expect(deps.dispatchCrew).toHaveBeenCalledWith(expect.objectContaining({ provider: "codex" }));
      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "native" });
      expect(deps.routerCredentials).not.toHaveBeenCalled();
    });

    it("selects a non-claude harness from a rule while a router is configured (option, not lock-in)", async () => {
      const config = makeConfig({
        router,
        crewRouting: { rules: [{ tier: "cheap", match: "cheap work", agent: "opencode" }] },
      });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.onBackendResolved = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "cheap work" }, config, deps);

      expect(deps.resolveAgent).toHaveBeenCalledWith("opencode");
      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "native" });
    });

    it("hard-errors when a rule pairs a non-claude harness with a router backend", async () => {
      const config = makeConfig({
        router,
        crewRouting: { rules: [{ tier: "routed", match: "route me", agent: "opencode", backend: "proxy" }] },
      });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await expect(
        runCrewSpawn({ project: PROJECT, task: "route me" }, config, deps),
      ).rejects.toThrow(/claude-only/);
    });

    it("stays native when defaults.router exists but no rule or role selects a backend", async () => {
      const config = makeConfig({
        router,
        crewRouting: { rules: [{ tier: "hard", match: "refactor", agent: "claude" }] },
      });
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.onBackendResolved = vi.fn();
      deps.routerCredentials = vi.fn();

      await runCrewSpawn({ project: PROJECT, task: "refactor the daemon" }, config, deps);

      expect(deps.onBackendResolved).toHaveBeenCalledWith({ backend: "native" });
      expect(deps.routerCredentials).not.toHaveBeenCalled();
      const line = vi.mocked(runtime.sendToPane).mock.calls[0]![1] as string;
      expect(line).not.toContain("ANTHROPIC_");
    });

    it("carries no ANTHROPIC env for a native opencode spawn with a router configured", async () => {
      const config = makeConfig({ router });
      const runtime = makeRuntime();
      const agent = makeAgent("opencode");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);
      deps.routerCredentials = vi.fn();

      await runCrewSpawn(
        { project: PROJECT, task: "do work", agent: "opencode", agentExplicit: true },
        config,
        deps,
      );

      const line = vi.mocked(runtime.sendToPane).mock.calls[0]![1] as string;
      expect(line).not.toContain("ANTHROPIC_");
      expect(line).not.toContain("CMUX_PRESERVE");
      expect(deps.routerCredentials).not.toHaveBeenCalled();
    });

    it("carries no ANTHROPIC env for native codex spawns", async () => {
      for (const harness of ["codex"] as const) {
        const config = makeConfig({ router });
        const runtime = makeRuntime();
        const agent = makeAgent(harness);
        const deps = makeSpawnDeps(runtime, agent);
        deps.resolveAgent = vi.fn().mockReturnValue(agent);
        deps.routerCredentials = vi.fn();

        await runCrewSpawn(
          { project: PROJECT, task: "do work", agent: harness, agentExplicit: true },
          config,
          deps,
        );

        const line = vi.mocked(runtime.sendToPane).mock.calls[0]![1] as string;
        expect(line).not.toContain("ANTHROPIC_");
        expect(deps.routerCredentials).not.toHaveBeenCalled();
      }
    });
  });

  // ── thinking level → claude --effort ──────────────────────────────────────

  describe("thinking level", () => {
    it("applies defaults.roles.crew.thinking when no override is passed", async () => {
      const config = makeConfig({ roles: { crew: { agent: "claude", thinking: "high" } } });
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "do work" }, config, deps);

      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ thinking: "high" }),
      );
    });

    it("an explicit thinking override beats defaults.roles.crew.thinking", async () => {
      const config = makeConfig({ roles: { crew: { agent: "claude", thinking: "high" } } });
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "do work", thinking: "low" }, config, deps);

      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.objectContaining({ thinking: "low" }),
      );
    });

    it("omits thinking entirely when neither override nor config sets it", async () => {
      const config = makeConfig();
      const runtime = makeRuntime();
      const agent = makeAgent("claude");
      const deps = makeSpawnDeps(runtime, agent);
      deps.resolveAgent = vi.fn().mockReturnValue(agent);

      await runCrewSpawn({ project: PROJECT, task: "do work" }, config, deps);

      expect(agent.buildCommand).toHaveBeenCalledWith(
        expect.not.objectContaining({ thinking: expect.anything() }),
      );
    });
  });
});

// ─── runCrewSend ─────────────────────────────────────────────────────────────

describe("runCrewSend", () => {
  it("refuses to send to a crew under operator takeover", async () => {
    const held = { id: "t1", name: "c1", state: "working", operatorHold: { since: 1000 } } as TaskRecord;
    await expect(
      runCrewSend(PROJECT, "c1", "message", makeRuntime("ws:1", [{ workspaceId: "ws:1", surfaceId: "p:1", title: "🔧 myproj:c1", type: "pane" } as any]), "ws:1", {
        listTasks: async () => [held],
        emitEvent: vi.fn(),
      }),
    ).rejects.toThrow(/operator takeover/i);
  });

  it("throws when crew pane not found", async () => {
    const runtime = makeRuntime("ws:1", []);
    await expect(
      runCrewSend(PROJECT, "crew-1", "hello", runtime, "ws:1", {
        listTasks: vi.fn().mockResolvedValue([]),
        emitEvent: vi.fn(),
      }),
    ).rejects.toThrow("Crew 'crew-1' not found");
  });

  // #745: refuses to double-run the first turn when the daemon already
  // confirmed it landed and the caller is re-sending the exact original task
  // text — the manual remediation for a stale spawn-side "not delivered"
  // warning. Never delivers to the pane in this case.
  describe("first-turn dedup guard (#745)", () => {
    it("refuses to re-send the exact task text once firstTurnConfirmedAt is set", async () => {
      const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
      const runtime = makeRuntime("workspace:1", [existing]);
      const task = {
        id: "t1",
        name: "crew-1",
        state: "working",
        task: "fix the bug",
        firstTurnConfirmedAt: Date.now(),
      } as TaskRecord;
      await expect(
        runCrewSend(PROJECT, "crew-1", "fix the bug", runtime, "workspace:1", {
          listTasks: vi.fn().mockResolvedValue([task]),
          emitEvent: vi.fn(),
        }),
      ).rejects.toThrow(/already confirmed receipt/i);
      expect(runtime.sendToPane).not.toHaveBeenCalled();
    });

    // Q3: TaskRecord.task is a title; the brief the crew was given lives in
    // brief.md / the dispatch entry, and the guard compares against that.
    describe("with a title-only record (brief shrunk)", () => {
      const BRIEF = "## Objective\nfix the bug in module x\n";
      // node:fs is mocked in this file: serve brief.md, nothing else.
      beforeEach(() => {
        vi.mocked(nodefs.readFileSync).mockImplementation(((p: unknown) => (String(p).endsWith("brief.md") ? BRIEF : "")) as never);
      });
      afterEach(() => {
        vi.mocked(nodefs.readFileSync).mockReset().mockReturnValue("");
      });
      const titleRec = (extra: Partial<TaskRecord> = {}) =>
        ({ id: "t1", project: PROJECT, name: "crew-1", state: "working", task: "## Objective", firstTurnConfirmedAt: Date.now(), ...extra }) as TaskRecord;
      const send = (message: string, task: TaskRecord) => {
        const runtime = makeRuntime("workspace:1", [{ ...makePaneRef("5"), title: "🔧 myproj:crew-1" }]);
        const p = runCrewSend(PROJECT, "crew-1", message, runtime, "workspace:1", {
          listTasks: vi.fn().mockResolvedValue([task]),
          emitEvent: vi.fn(),
        });
        return { p, runtime };
      };

      it("refuses the exact brief (read from brief.md)", async () => {
        const { p, runtime } = send(BRIEF, titleRec());
        await expect(p).rejects.toThrow(/already confirmed receipt/i);
        expect(runtime.sendToPane).not.toHaveBeenCalled();
      });

      it("a message equal to just the title is a genuine follow-up, not the brief", async () => {
        const { p, runtime } = send("## Objective", titleRec());
        await p;
        expect(runtime.sendToPane).toHaveBeenCalled();
      });

      it("an old record holding the full text still dedupes (no brief.md)", async () => {
        vi.mocked(nodefs.readFileSync).mockReturnValue("");
        const { p } = send(BRIEF, titleRec({ task: BRIEF }));
        await expect(p).rejects.toThrow(/already confirmed receipt/i);
      });
    });

    it("still delivers a genuine follow-up (different text) even after firstTurnConfirmedAt is set", async () => {
      const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
      const runtime = makeRuntime("workspace:1", [existing]);
      const task = {
        id: "t1",
        name: "crew-1",
        state: "working",
        task: "fix the bug",
        firstTurnConfirmedAt: Date.now(),
      } as TaskRecord;
      await runCrewSend(PROJECT, "crew-1", "also update the changelog", runtime, "workspace:1", {
        listTasks: vi.fn().mockResolvedValue([task]),
        emitEvent: vi.fn(),
      });
      expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("also update the changelog"));
    });

    it("still delivers the identical task text when firstTurnConfirmedAt is NOT yet set (genuine non-delivery)", async () => {
      const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
      const runtime = makeRuntime("workspace:1", [existing]);
      const task = { id: "t1", name: "crew-1", state: "working", task: "fix the bug" } as TaskRecord;
      await runCrewSend(PROJECT, "crew-1", "fix the bug", runtime, "workspace:1", {
        listTasks: vi.fn().mockResolvedValue([task]),
        emitEvent: vi.fn(),
      });
      expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("fix the bug"));
    });

    // Task explicitly requires task.blocked behavior to be untouched — even in
    // the (unlikely) coincidence of an answer matching the original task text
    // verbatim, a blocked/awaiting-input/review task must still clear back to
    // working via the existing reopen path, never refused by this guard.
    it("does not guard a blocked task even when the answer text matches the original task verbatim", async () => {
      const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
      const runtime = makeRuntime("workspace:1", [existing]);
      const emitEvent = vi.fn().mockResolvedValue(undefined);
      const task = {
        id: "t1",
        name: "crew-1",
        state: "blocked",
        task: "fix the bug",
        firstTurnConfirmedAt: Date.now(),
      } as TaskRecord;
      await runCrewSend(PROJECT, "crew-1", "fix the bug", runtime, "workspace:1", {
        listTasks: vi.fn().mockResolvedValue([task]),
        emitEvent,
      });
      expect(emitEvent).toHaveBeenCalledWith(PROJECT, { type: "task.started", id: "t1" });
      expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("fix the bug"));
    });
  });

  it("sends message to found crew pane", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    await runCrewSend(PROJECT, "crew-1", "hello", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([]),
      emitEvent: vi.fn(),
    });
    expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("hello"));
  });

  it("emits task.reopened for terminal task before sending", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    const task = { id: "t1", name: "crew-1", state: "done" } as Partial<TaskRecord>;
    await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent,
    });
    expect(emitEvent).toHaveBeenCalledWith(PROJECT, { type: "task.reopened", id: "t1" });
    expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("msg"));
  });

  // #1032: a send to any live crew marks the task as awaiting a reply.
  for (const state of ["working", "stalled", "awaiting-input"] as const) {
    it(`emits task.started for a ${state} task (#1032)`, async () => {
      const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
      const runtime = makeRuntime("workspace:1", [existing]);
      const emitEvent = vi.fn().mockResolvedValue(undefined);
      const task = { id: "t1", name: "crew-1", state } as Partial<TaskRecord>;
      await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
        listTasks: vi.fn().mockResolvedValue([task]),
        emitEvent,
      });
      expect(emitEvent).toHaveBeenCalledWith(PROJECT, { type: "task.started", id: "t1" });
    });
  }

  // #595: the caller (CLI output) must be able to truthfully report whether a
  // reopen happened — a silent void return gave no way to distinguish "task
  // was already working" from "task was terminal and got reopened".
  it("returns reopened:true when a terminal task is successfully reopened", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const task = { id: "t1", name: "crew-1", state: "done" } as Partial<TaskRecord>;
    const result = await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent: vi.fn().mockResolvedValue(undefined),
    });
    expect(result).toEqual({ reopened: true });
  });

  it("returns reopened:false when the task is already non-terminal", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const task = { id: "t1", name: "crew-1", state: "working" } as Partial<TaskRecord>;
    const result = await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent: vi.fn().mockResolvedValue(undefined),
    });
    expect(result).toEqual({ reopened: false });
  });

  // The reopen attempt is best-effort against an offline/erroring daemon (the
  // message must still be delivered) — but the return value must be honest
  // about that failure rather than falsely reporting a reopen that didn't
  // actually happen (this is what made the #595 guard message untrue: crew
  // send LOOKED like it succeeded even when the reopen silently failed).
  it("returns reopened:false plus a stateWarning when the daemon reopen call throws, without breaking pane delivery", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const task = { id: "t1", name: "crew-1", state: "done" } as Partial<TaskRecord>;
    const result = await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent: vi.fn().mockRejectedValue(new Error("daemon down")),
    });
    expect(result.reopened).toBe(false);
    expect(result.stateWarning).toContain("task state not updated (daemon down)");
    expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("msg"));
  });

  it("emits task.started for blocked task before sending", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    const task = { id: "t1", name: "crew-1", state: "blocked" } as Partial<TaskRecord>;
    await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent,
    });
    expect(emitEvent).toHaveBeenCalledWith(PROJECT, { type: "task.started", id: "t1" });
  });

  // #599: feedback on a crew awaiting review is the reject path — must clear
  // 'review' back to 'working' the same way an answer clears 'blocked', so the
  // crew's next hook doesn't leave a stale 'review' record lying around.
  it("emits task.started for a 'review' task before sending (reject/feedback path, #599)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    const task = { id: "t1", name: "crew-1", state: "review" } as Partial<TaskRecord>;
    await runCrewSend(PROJECT, "crew-1", "please also add a test", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent,
    });
    expect(emitEvent).toHaveBeenCalledWith(PROJECT, { type: "task.started", id: "t1" });
    expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("please also add a test"));
  });

  it("swallows daemon errors and still delivers the message", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockRejectedValue(new Error("daemon down")),
      emitEvent: vi.fn(),
    });
    expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("msg"));
  });

  // #1124: a failed task lookup silently skipped the control channel and typed the message
  // into the pane — the send reported plain success while the daemon never saw it.
  it("reports a failed task lookup instead of a bare success, and logs the skipped channel", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const logs: string[] = [];
    const result = await runCrewSend(PROJECT, "crew-1", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockRejectedValue(new Error("daemon down")),
      emitEvent: vi.fn(),
      controlChannels: [{ name: "claude-peer", agent: "claude", send: vi.fn(), probe: vi.fn() } as never],
      controlChannelMode: () => "on",
      onChannelLog: (m: string) => logs.push(m),
    });
    expect(result.stateWarning).toContain("task lookup failed (daemon down)");
    expect(logs.join("\n")).toMatch(/no task record \(daemon down\).*control channel skipped/);
    expect(runtime.sendToPane).toHaveBeenCalledWith(expect.anything(), framedBody("msg"));
  });

  // #574: runCrewSend picked tasks.find() = FIRST same-name match, while
  // runCrewClose (#513) picks the MOST RECENT same-name match. With duplicate
  // records (e.g. an orphaned record from a prior close/respawn race), the two
  // call sites disagreed on which record is "the" live one — send would reopen
  // a stale record instead of the one the live crew actually reports against,
  // so a later `crew signal done` targeting the live (already-terminal) record
  // never observably reopened, silently dropping CREW DONE. Send must pick the
  // same most-recent-by-createdAt record as close.
  it("reopens the MOST RECENT same-name record, not the first match (duplicate same-name records, #574)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:cv-qa" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    // Stale orphaned record (non-terminal, earlier) listed BEFORE the live
    // crew's own record (terminal, later) — array order must not matter.
    const stale = { id: "old-id", name: "cv-qa", state: "working", createdAt: 1000 } as Partial<TaskRecord>;
    const live = { id: "new-id", name: "cv-qa", state: "done", createdAt: 2000 } as Partial<TaskRecord>;
    await runCrewSend(PROJECT, "cv-qa", "msg", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([stale, live]),
      emitEvent,
    });
    expect(emitEvent).toHaveBeenCalledWith(PROJECT, { type: "task.reopened", id: "new-id" });
  });

  // #448: when deps.sendToPane is injected, it is used instead of runtime.sendToPane
  // so the CLI can supply the paste-settle-Enter confirmed-submit helper.
  it("uses deps.sendToPane when provided, bypassing runtime.sendToPane", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const injectedSend = vi.fn().mockResolvedValue({ delivered: true });
    await runCrewSend(PROJECT, "crew-1", "big message", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([]),
      emitEvent: vi.fn(),
      sendToPane: injectedSend,
    });
    expect(injectedSend).toHaveBeenCalledWith(expect.anything(), framedBody("big message"));
    expect(runtime.sendToPane).not.toHaveBeenCalled();
  });

  // #516: when the injected sendToPane reports blockedByModal (an open
  // AskUserQuestion/permission modal), the send must fail LOUDLY — a thrown
  // error, not a silent 'success' — so the captain knows the message never
  // reached the crew instead of the crew silently acting on its default option.
  it("throws loudly when send is blocked by an open modal (#516)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const injectedSend = vi.fn().mockResolvedValue({ delivered: false, blockedByModal: true });
    await expect(
      runCrewSend(PROJECT, "crew-1", "pick option 2", runtime, "workspace:1", {
        listTasks: vi.fn().mockResolvedValue([]),
        emitEvent: vi.fn(),
        sendToPane: injectedSend,
      }),
    ).rejects.toThrow(/interactive prompt/i);
  });

  // #516 review follow-up: the daemon-state emit block (task.reopened/task.started)
  // ran BEFORE the blockedByModal check, so a modal-blocked send still flipped a
  // blocked task to working — clearing BLOCKED before the crew ever saw the new
  // message. That is the exact lost-signal class #183 protects against. The
  // isBlockedByModal precheck must run first and make the whole send a TRUE no-op
  // on daemon state — not just a no-op on the pane — when a modal is open.
  it("emits NO daemon event and never attempts delivery when isBlockedByModal reports an open modal (#516)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    const listTasks = vi.fn().mockResolvedValue([
      { id: "t1", name: "crew-1", state: "blocked" } as Partial<TaskRecord>,
    ]);
    const isBlockedByModal = vi.fn().mockResolvedValue(true);
    const injectedSend = vi.fn();
    await expect(
      runCrewSend(PROJECT, "crew-1", "pick option 2", runtime, "workspace:1", {
        listTasks,
        emitEvent,
        sendToPane: injectedSend,
        isBlockedByModal,
      }),
    ).rejects.toThrow(/interactive prompt/i);
    expect(emitEvent).not.toHaveBeenCalled();
    expect(injectedSend).not.toHaveBeenCalled();
  });

  // #566 bug (a): confirmedSendToPane correctly reports { delivered: false } when
  // the paste/Enter could never be confirmed (e.g. the box never went empty), but
  // runCrewSend only wrote a stderr warning and returned normally — the CLI never
  // saw a rejection, so it printed "✔ Sent" and exited 0 for a message that was
  // never submitted. A non-delivered, non-modal send must fail loudly (throw),
  // exactly like the blockedByModal case above.
  it("throws loudly when send is not delivered and not blocked by a modal (#566)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const injectedSend = vi.fn().mockResolvedValue({ delivered: false });
    await expect(
      runCrewSend(PROJECT, "crew-1", "hello", runtime, "workspace:1", {
        listTasks: vi.fn().mockResolvedValue([]),
        emitEvent: vi.fn(),
        sendToPane: injectedSend,
      }),
    ).rejects.toThrow(/not delivered/i);
  });
});

// ─── runCrewRead ─────────────────────────────────────────────────────────────

describe("runCrewRead", () => {
  it("throws when crew pane not found", async () => {
    const runtime = makeRuntime("ws:1", []);
    await expect(runCrewRead(PROJECT, "crew-1", runtime, "ws:1")).rejects.toThrow(
      "Crew 'crew-1' not found",
    );
  });

  it("returns pane screen for found crew", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    vi.mocked(runtime.readPaneScreen).mockResolvedValue("screen content");
    const result = await runCrewRead(PROJECT, "crew-1", runtime, "workspace:1");
    expect(result).toBe("screen content");
  });
});

// ─── runCrewList ─────────────────────────────────────────────────────────────

describe("runCrewList", () => {
  it("returns empty array when no crew panes", async () => {
    const runtime = makeRuntime("ws:1", []);
    const result = await runCrewList(PROJECT, runtime, "ws:1");
    expect(result).toEqual([]);
  });

  it("returns crew names from titles, excluding non-crew panes", async () => {
    const panes = [
      { ...makePaneRef("1"), title: "🔧 myproj:crew-1" },
      { ...makePaneRef("2"), title: "🔧 myproj:crew-2" },
      { ...makePaneRef("3"), title: "🗒 myproj:side-1" }, // side session — excluded
    ];
    const runtime = makeRuntime("ws:1", panes);
    const result = await runCrewList(PROJECT, runtime, "ws:1");
    expect(result).toEqual([
      { name: "crew-1", surfaceId: "surface:1" },
      { name: "crew-2", surfaceId: "surface:2" },
    ]);
  });
});

// ─── runCrewClose ────────────────────────────────────────────────────────────

describe("runCrewClose", () => {
  it("refuses to close a crew under operator takeover", async () => {
    const held = { id: "t1", name: "c1", state: "done", operatorHold: { since: 1000 } } as TaskRecord;
    await expect(
      runCrewClose(PROJECT, "c1", makeRuntime("ws:1", [{ workspaceId: "ws:1", surfaceId: "p:1", title: "🔧 myproj:c1", type: "pane" } as any]), "ws:1", {
        listTasks: async () => [held],
        emitEvent: vi.fn(),
        closeCodexThread: vi.fn(),
      }),
    ).rejects.toThrow(/operator takeover/i);
  });

  it("emits no event when it refuses to close", async () => {
    const held = { id: "t1", name: "c1", state: "done", operatorHold: { since: 1000 } } as TaskRecord;
    const emitted: ControlEvent[] = [];
    await runCrewClose(PROJECT, "c1", makeRuntime("ws:1", [{ workspaceId: "ws:1", surfaceId: "p:1", title: "🔧 myproj:c1", type: "pane" } as any]), "ws:1", {
      listTasks: async () => [held],
      emitEvent: async (_p, e) => { emitted.push(e); },
      closeCodexThread: vi.fn(),
    }).catch(() => {});
    expect(emitted).toEqual([]);   // must not terminalize then bail
  });

  it("closes a held crew when force is set", async () => {
    const held = { id: "t1", name: "c1", state: "working", operatorHold: { since: 1000 }, cwd: "/tmp/foo" } as TaskRecord;
    const emitted: ControlEvent[] = [];
    await runCrewClose(PROJECT, "c1", makeRuntime("ws:1", [{ workspaceId: "ws:1", surfaceId: "p:1", title: "🔧 myproj:c1", type: "pane" } as any]), "ws:1", {
      listTasks: async () => [held],
      emitEvent: async (_p, e) => { emitted.push(e); },
      closeCodexThread: vi.fn(),
    }, { force: true });
    expect(emitted).not.toEqual([]);
  });

  it("warns but still finishes close when closePane fails (#895)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("ws:1", [existing]);
    (runtime.closePane as any).mockRejectedValue(new Error("confirmation_required"));
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(runCrewClose(PROJECT, "crew-1", runtime, "ws:1", {
        listTasks: vi.fn().mockResolvedValue([]),
        emitEvent: vi.fn(),
        closeCodexThread: vi.fn(),
      })).rejects.toThrow(/tab could not be closed: confirmation_required/);
      expect(stderrSpy.mock.calls.map((c) => c[0]).join("")).toMatch(/pane close failed: confirmation_required/);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("keepWorktree: a dirty worktree is no reason to refuse, and it is left alone (#1269)", async () => {
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    worktreeDirtyFilesMock.mockReturnValueOnce(["work.txt"]);
    removeWorktreeMock.mockClear();
    const runtime = makeRuntime("ws:1", [{ ...makePaneRef("5"), title: "🔧 myproj:crew-1" }]);
    await runCrewClose(PROJECT, "crew-1", runtime, "ws:1", {
      listTasks: vi.fn().mockResolvedValue([{ id: "t1", name: "crew-1", state: "working", provider: "claude", cwd: "/tmp/foo" }]), emitEvent, closeCodexThread: vi.fn(),
    }, { keepWorktree: true });
    expect(runtime.closePane).toHaveBeenCalled();
    expect(emitEvent).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ type: "task.cancelled" }));
    expect(removeWorktreeMock).not.toHaveBeenCalled();
    worktreeDirtyFilesMock.mockReset().mockReturnValue([]);
  });

  it("throws when neither pane nor daemon task found", async () => {
    const runtime = makeRuntime("ws:1", []);
    await expect(
      runCrewClose(PROJECT, "crew-1", runtime, "ws:1", {
        listTasks: vi.fn().mockResolvedValue([]),
        emitEvent: vi.fn(),
        closeCodexThread: vi.fn(),
      }),
    ).rejects.toThrow("Crew 'crew-1' not found");
  });

  it("closes pane and emits task.cancelled for non-terminal task", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    const task = { id: "t1", name: "crew-1", state: "working", provider: "claude", cwd: PROJ_PATH } as Partial<TaskRecord>;

    await runCrewClose(PROJECT, "crew-1", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent,
      closeCodexThread: vi.fn(),
    });

    expect(emitEvent).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ type: "task.cancelled", id: "t1" }),
    );
    expect(runtime.closePane).toHaveBeenCalledOnce();
  });

  it("calls closeCodexThread for codex tasks", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const closeCodexThread = vi.fn().mockResolvedValue(undefined);
    const task = { id: "t1", name: "crew-1", state: "working", provider: "codex", cwd: PROJ_PATH } as Partial<TaskRecord>;

    await runCrewClose(PROJECT, "crew-1", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent: vi.fn().mockResolvedValue(undefined),
      closeCodexThread,
    });

    expect(closeCodexThread).toHaveBeenCalledWith("t1");
  });

  it("does not emit task.cancelled for already-terminal task", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    const task = { id: "t1", name: "crew-1", state: "done", provider: "claude", cwd: PROJ_PATH } as Partial<TaskRecord>;

    await runCrewClose(PROJECT, "crew-1", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([task]),
      emitEvent,
      closeCodexThread: vi.fn(),
    });

    expect(emitEvent).not.toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ type: "task.cancelled" }),
    );
    expect(runtime.closePane).toHaveBeenCalledOnce();
  });

  it("succeeds without throwing when pane is gone but daemon task exists (dead crew)", async () => {
    const runtime = makeRuntime("workspace:1", []);
    const task = { id: "t1", name: "crew-1", state: "done", provider: "claude", cwd: PROJ_PATH } as Partial<TaskRecord>;

    await expect(
      runCrewClose(PROJECT, "crew-1", runtime, "workspace:1", {
        listTasks: vi.fn().mockResolvedValue([task]),
        emitEvent: vi.fn().mockResolvedValue(undefined),
        closeCodexThread: vi.fn(),
      }),
    ).resolves.not.toThrow();

    expect(runtime.closePane).not.toHaveBeenCalled();
  });

  it("swallows daemon errors and still closes the pane", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:crew-1" };
    const runtime = makeRuntime("workspace:1", [existing]);

    await runCrewClose(PROJECT, "crew-1", runtime, "workspace:1", {
      listTasks: vi.fn().mockRejectedValue(new Error("daemon down")),
      emitEvent: vi.fn(),
      closeCodexThread: vi.fn(),
    });

    // pane found, pane closed; no throw despite daemon error
    expect(runtime.closePane).toHaveBeenCalledOnce();
  });

  // ── #513: same-name respawn zombie regression ────────────────────────────
  // Repro: spawn cv-qa (opencode) -> close IMMEDIATELY -> respawn cv-qa
  // (claude). The daemon later fires a false CREW STALLED for the CLOSED
  // opencode task because close's single listTasks() snapshot missed the
  // record (registration race) and/or a stale same-name record survives
  // uncancelled once a second one exists.

  it("retries the name lookup when the first snapshot has no match yet, then terminalizes it (registration race)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:cv-qa" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const task = { id: "b3449b4a", name: "cv-qa", state: "working", provider: "opencode", cwd: PROJ_PATH } as Partial<TaskRecord>;
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    // First snapshot: dispatch hasn't landed yet (empty). Second snapshot: it has.
    const listTasks = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([task]);

    await runCrewClose(PROJECT, "cv-qa", runtime, "workspace:1", {
      listTasks,
      emitEvent,
      closeCodexThread: vi.fn(),
      sleep: vi.fn().mockResolvedValue(undefined), // no real delay in tests
    });

    expect(listTasks.mock.calls.length).toBeGreaterThan(1);
    expect(emitEvent).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ type: "task.cancelled", id: "b3449b4a" }),
    );
  });

  it("gives up after bounded retries and still closes the pane when no daemon record ever appears", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:cv-qa" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    const listTasks = vi.fn().mockResolvedValue([]);

    await runCrewClose(PROJECT, "cv-qa", runtime, "workspace:1", {
      listTasks,
      emitEvent,
      closeCodexThread: vi.fn(),
      sleep: vi.fn().mockResolvedValue(undefined),
    });

    expect(emitEvent).not.toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ type: "task.cancelled" }),
    );
    expect(runtime.closePane).toHaveBeenCalledOnce();
  });

  it("terminalizes EVERY non-terminal record matching the name, not just the first match (duplicate same-name records)", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:cv-qa" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const emitEvent = vi.fn().mockResolvedValue(undefined);
    // A prior close-race left an orphaned opencode record uncancelled; the
    // live claude crew (respawned under the same name) is the one being closed now.
    const zombie = { id: "b3449b4a", name: "cv-qa", state: "working", provider: "opencode", cwd: PROJ_PATH, createdAt: 1000 } as Partial<TaskRecord>;
    const live = { id: "f6f5200d", name: "cv-qa", state: "working", provider: "claude", cwd: PROJ_PATH, createdAt: 2000 } as Partial<TaskRecord>;

    await runCrewClose(PROJECT, "cv-qa", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([zombie, live]),
      emitEvent,
      closeCodexThread: vi.fn(),
      sleep: vi.fn().mockResolvedValue(undefined),
    });

    expect(emitEvent).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ type: "task.cancelled", id: "b3449b4a" }),
    );
    expect(emitEvent).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ type: "task.cancelled", id: "f6f5200d" }),
    );
  });

  it("anchors reap/worktree cleanup on the most-recently-dispatched match when duplicates exist", async () => {
    const existing = { ...makePaneRef("5"), title: "🔧 myproj:cv-qa" };
    const runtime = makeRuntime("workspace:1", [existing]);
    const oldWorktree = `${PROJ_PATH}/.worktrees/myproj-cv-qa-old`;
    const newWorktree = `${PROJ_PATH}/.worktrees/myproj-cv-qa-new`;
    const zombie = { id: "old-id", name: "cv-qa", state: "working", provider: "opencode", cwd: oldWorktree, createdAt: 1000 } as Partial<TaskRecord>;
    const live = { id: "new-id", name: "cv-qa", state: "working", provider: "claude", cwd: newWorktree, createdAt: 2000 } as Partial<TaskRecord>;

    await runCrewClose(PROJECT, "cv-qa", runtime, "workspace:1", {
      listTasks: vi.fn().mockResolvedValue([zombie, live]),
      emitEvent: vi.fn().mockResolvedValue(undefined),
      closeCodexThread: vi.fn(),
      sleep: vi.fn().mockResolvedValue(undefined),
    });

    expect(removeWorktreeMock).toHaveBeenCalledWith(PROJ_PATH, newWorktree, undefined);
    expect(removeWorktreeMock).not.toHaveBeenCalledWith(PROJ_PATH, oldWorktree, undefined);
  });
});

// ─── #892: uninstalled agents ────────────────────────────────────────────────

describe("runCrewSpawn — agent not installed (#892)", () => {
  const routedConfig = () =>
    makeConfig({
      crewRouting: {
        rules: [{ match: "bump", tier: "daily", agent: "opencode", model: "x/y" }],
      },
    } as never);

  it("routing to an uninstalled agent falls back to the default agent and prints why", async () => {
    const runtime = makeRuntime();
    const deps = makeSpawnDeps(runtime, makeAgent());
    deps.isAgentInstalled = vi.fn((n: string) => n !== "opencode");
    deps.onRouteSkipped = vi.fn();
    await runCrewSpawn({ project: PROJECT, task: "bump the version", agent: "claude" }, routedConfig(), deps);
    expect(deps.onRouteSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ agent: "opencode", tier: "daily" }),
      "claude",
    );
    expect(deps.onRouted).not.toHaveBeenCalled();
    expect(deps.resolveAgent).toHaveBeenCalledWith("claude");
    expect(deps.resolveAgent).not.toHaveBeenCalledWith("opencode");
  });

  it("explicit --agent that is not installed fails before any worktree or pane", async () => {
    const runtime = makeRuntime();
    const deps = makeSpawnDeps(runtime, makeAgent("opencode"));
    deps.isAgentInstalled = vi.fn(() => false);
    await expect(
      runCrewSpawn({ project: PROJECT, task: "t", agent: "opencode", agentExplicit: true }, makeConfig(), deps),
    ).rejects.toThrow(/'opencode' is not installed/);
    expect(runtime.newPane).not.toHaveBeenCalled();
    expect(addWorktreeMock).not.toHaveBeenCalled();
    expect(deps.dispatchCrew).not.toHaveBeenCalled();
  });

  it("never sends the brief and terminalizes the task when the agent never started", async () => {
    const runtime = makeRuntime();
    const deps = makeSpawnDeps(runtime, makeAgent());
    deps.sendFirstTurn = vi.fn().mockResolvedValue({ delivered: false, agentNotStarted: true });
    deps.emitEvent = vi.fn().mockResolvedValue(undefined);
    await expect(
      runCrewSpawn({ project: PROJECT, task: "do work" }, makeConfig(), deps),
    ).rejects.toThrow(/agent .* did not start/i);
    expect(deps.emitEvent).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ type: "task.failed" }),
    );
  });
});

describe("runCrewSpawn — agent without a crew launcher", () => {
  it.each([
    ["explicit --agent", { agent: "gemini", agentExplicit: true }, makeConfig()],
    ["routing rule", {}, makeConfig({ crewRouting: { rules: [{ tier: "cheap", match: "cheap work", agent: "gemini" }] } } as never)],
  ])("fails before any worktree or tab is created (%s)", async (_label, extra, config) => {
    const runtime = makeRuntime();
    const deps = makeSpawnDeps(runtime, makeAgent("gemini"));
    await expect(runCrewSpawn({ project: PROJECT, task: "cheap work", ...extra }, config, deps)).rejects.toThrow(/gemini.*no crew launcher/);
    expect(addWorktreeMock).not.toHaveBeenCalled();
    expect(runtime.newPane).not.toHaveBeenCalled();
    expect(deps.dispatchCrew).not.toHaveBeenCalled();
  });
});

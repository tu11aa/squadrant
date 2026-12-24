// Unit tests for launchOneWorkspace's --keep semantics (#534).
// Uses real fs on a temp dir (mirrors session-freshness.test.ts) plus a
// minimal RuntimeDriver mock — no real processes or cmux.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { slotTabTitles, workspaceTitle, workspaceTitles, type RuntimeDriver } from "@squadrant/shared";
import { bootWorkspace, launchOneWorkspace, captainLaunchLine, parseLaunchLine, LAUNCH_LINE_MARKER } from "../launch-workspace.js";
import { saveSessions, computeTemplateHash } from "../session-freshness.js";

let tmpDir: string;
let sessionsPath: string;
let templatesDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "squadrant-lw-test-"));
  sessionsPath = path.join(tmpDir, "sessions.json");
  templatesDir = path.join(tmpDir, "templates");
  fs.mkdirSync(templatesDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeRuntime(): RuntimeDriver {
  return {
    name: "mock",
    probe: vi.fn(),
    list: vi.fn(),
    status: vi.fn().mockResolvedValue(null),
    spawn: vi.fn().mockResolvedValue({ id: "workspace:1", name: "ws", status: "running" }),
    send: vi.fn(),
    sendKey: vi.fn(),
    readScreen: vi.fn(),
    stop: vi.fn(),
    newPane: vi.fn(),
    closePane: vi.fn(),
    sendToPane: vi.fn(),
    pasteToPane: vi.fn(),
    sendKeyToPane: vi.fn(),
    readPaneScreen: vi.fn(),
    listSurfaces: vi.fn(),
    spawnInjector: vi.fn(),
  } as unknown as RuntimeDriver;
}

describe("captainLaunchLine (#1179)", () => {
  it("is the same command a spawn would run (captain env prefix included), after a cd, and records the session — nothing is spawned", () => {
    const runtime = makeRuntime();
    const agentCmdFactory = vi.fn().mockReturnValue("claude --append-system-prompt-file x");
    const line = captainLaunchLine({
      workspaceName: "ws-r", role: "captain", cwd: "/p/it's", forceFreshOverride: true, sessionsPath, templatesDir,
      agentCmdFactory, runtime, paneKey: "captain:demo",
    });
    expect(agentCmdFactory).toHaveBeenCalledWith(true);
    expect(line).toMatch(/^cd '\/p\/it'\\''s' && /);
    expect(line).toContain("SQUADRANT_PANE_KEY=captain:demo SQUADRANT_ROLE=captain claude --append-system-prompt-file x");
    expect(runtime.spawn).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync(sessionsPath, "utf-8")).workspaces["ws-r"]).toBeDefined();
  });
  it("parseLaunchLine finds the marked line among other launch output", () => {
    expect(parseLaunchLine(`Launching captain workspace for 'demo'\n  ↻ starting fresh\n${LAUNCH_LINE_MARKER}cd '/p' && claude\n`)).toBe("cd '/p' && claude");
    expect(parseLaunchLine("✘ Failed: nope\n")).toBeUndefined();
  });
});

describe("launchOneWorkspace --keep (#534)", () => {
  it("resumes (no forceFresh) when keepOverride overrides a 'new day' reason", async () => {
    const hash = computeTemplateHash("captain", templatesDir);
    saveSessions(sessionsPath, { workspaces: { "ws-1": { lastLaunched: "2000-01-01", templateHash: hash } } });

    const agentCmdFactory = vi.fn().mockReturnValue("claude-cli");
    const onFreshReason = vi.fn();

    await launchOneWorkspace({
      workspaceName: "ws-1",
      role: "captain",
      cwd: tmpDir,
      keepOverride: true,
      sessionsPath,
      templatesDir,
      agentCmdFactory,
      runtime: makeRuntime(),
      onFreshReason,
    });

    expect(agentCmdFactory).toHaveBeenCalledWith(false);
    expect(onFreshReason).toHaveBeenCalledWith(
      expect.stringContaining("keeping previous session (--keep)"),
    );
  });

  it("still starts fresh on a genuine first launch even with keepOverride (nothing to resume)", async () => {
    const agentCmdFactory = vi.fn().mockReturnValue("claude-cli");
    const onFreshReason = vi.fn();

    await launchOneWorkspace({
      workspaceName: "ws-new",
      role: "captain",
      cwd: tmpDir,
      keepOverride: true,
      sessionsPath,
      templatesDir,
      agentCmdFactory,
      runtime: makeRuntime(),
      onFreshReason,
    });

    expect(agentCmdFactory).toHaveBeenCalledWith(true);
    expect(onFreshReason).toHaveBeenCalledWith("first launch");
  });
});

describe("launchOneWorkspace — captain marker (#636)", () => {
  // ensureDaemon's fail-closed captain gate (launchd.ts) only mutates the
  // shared daemon's registration when SQUADRANT_ROLE=captain is present in
  // the inherited env. This is the ONLY place that marker is set, so it must
  // land on the captain role and must NOT leak onto any other role.
  it("prefixes the spawned command with SQUADRANT_ROLE=captain for role='captain'", async () => {
    const runtime = makeRuntime();
    await launchOneWorkspace({
      workspaceName: "ws-captain",
      role: "captain",
      cwd: tmpDir,
      sessionsPath,
      templatesDir,
      agentCmdFactory: () => "claude --permission-mode auto",
      runtime,
    });

    expect(runtime.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ command: "SQUADRANT_ROLE=captain claude --permission-mode auto" }),
    );
  });

  it("injects the squadrant pane key into a captain's env (#1178), never into other roles", async () => {
    const runtime = makeRuntime();
    await launchOneWorkspace({
      workspaceName: "ws-captain", role: "captain", cwd: tmpDir, sessionsPath, templatesDir,
      agentCmdFactory: () => "claude", runtime, paneKey: "captain:p",
    });
    expect(runtime.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ command: "SQUADRANT_PANE_KEY=captain:p SQUADRANT_ROLE=captain claude" }),
    );
    const other = makeRuntime();
    await launchOneWorkspace({
      workspaceName: "ws-command", role: "command", cwd: tmpDir, sessionsPath, templatesDir,
      agentCmdFactory: () => "claude", runtime: other, paneKey: "captain:p",
    });
    expect(other.spawn).toHaveBeenCalledWith(expect.objectContaining({ command: "claude" }));
  });

  it("does not add a role marker for role='command'", async () => {
    const runtime = makeRuntime();
    await launchOneWorkspace({
      workspaceName: "ws-command",
      role: "command",
      cwd: tmpDir,
      sessionsPath,
      templatesDir,
      agentCmdFactory: () => "claude --permission-mode auto",
      runtime,
    });

    expect(runtime.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ command: "claude --permission-mode auto" }),
    );
  });
});

describe("bootWorkspace stale-workspace stop (B3)", () => {
  it("warns when stopping the stale workspace fails, and still spawns", async () => {
    const runtime = {
      ...makeRuntime(),
      status: vi.fn().mockResolvedValue({ id: "workspace:9", name: "cap", status: "running" }),
      stop: vi.fn().mockRejectedValue(new Error("confirmation_required")),
      spawn: vi.fn().mockResolvedValue({ id: "workspace:10", name: "cap", status: "running" }),
    } as unknown as RuntimeDriver;
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await bootWorkspace({ runtime, workspaceName: "cap", agentCmd: "claude", forceFresh: true });
      expect(stderrSpy.mock.calls.map((c) => c[0]).join("")).toMatch(/close failed: confirmation_required/);
      expect(runtime.spawn).toHaveBeenCalled();
    } finally {
      stderrSpy.mockRestore();
    }
  });
});

describe("bootWorkspace waits for the stale agent's messaging socket (#1104)", () => {
  function staleRuntime(): RuntimeDriver {
    return {
      ...makeRuntime(),
      status: vi.fn().mockResolvedValue({ id: "workspace:9", name: "cap", status: "running" }),
      stop: vi.fn().mockResolvedValue(undefined),
      spawn: vi.fn().mockResolvedValue({ id: "workspace:10", name: "cap", status: "running" }),
    } as unknown as RuntimeDriver;
  }

  function listen(sockPath: string): Promise<net.Server> {
    return new Promise((resolve) => {
      const server = net.createServer((c) => c.destroy());
      server.listen(sockPath, () => resolve(server));
    });
  }

  it("spawns only after the old listener is gone", async () => {
    const sock = path.join(tmpDir, "cap.sock");
    const server = await listen(sock);
    let closedAt = 0;
    setTimeout(() => server.close(() => { closedAt = Date.now(); }), 300);
    const runtime = staleRuntime();
    let spawnedAt = 0;
    (runtime.spawn as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      spawnedAt = Date.now();
      return { id: "workspace:10", name: "cap", status: "running" };
    });

    await bootWorkspace({ runtime, workspaceName: "cap", agentCmd: "claude", forceFresh: true, messagingSocketPath: sock });

    expect(closedAt).toBeGreaterThan(0);
    expect(spawnedAt).toBeGreaterThanOrEqual(closedAt);
  });

  it("fails loudly and does not spawn when the socket stays live", async () => {
    const sock = path.join(tmpDir, "cap.sock");
    const server = await listen(sock);
    const runtime = staleRuntime();
    try {
      await expect(bootWorkspace({
        runtime, workspaceName: "cap", agentCmd: "claude", forceFresh: true,
        messagingSocketPath: sock, staleExitTimeoutMs: 300,
      })).rejects.toThrow(/still listening/);
      expect(runtime.spawn).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("spawns at once when nothing listens (stale file or no file)", async () => {
    const runtime = staleRuntime();
    await bootWorkspace({
      runtime, workspaceName: "cap", agentCmd: "claude", forceFresh: true,
      messagingSocketPath: path.join(tmpDir, "missing.sock"), staleExitTimeoutMs: 300,
    });
    expect(runtime.spawn).toHaveBeenCalled();
  });
});

describe("a project's workspace titles", () => {
  /** One open workspace with its tabs; lookups, renames and closes act on it like cmux does. */
  function open(ws: string | null, tabs: string[] = []) {
    const w = ws === null ? null : { id: "workspace:9", name: ws, status: "running" as const };
    const surfaces = tabs.map((title, i) => ({ workspaceId: "workspace:9", surfaceId: `surface:${i}`, title }));
    const runtime = {
      ...makeRuntime(),
      status: vi.fn(async (n: string | readonly string[]) => (w && [n].flat().includes(w.name) ? w : null)),
      listSurfaces: vi.fn(async () => surfaces),
      renameWorkspace: vi.fn(async (_id: string, title: string) => { w!.name = title; }),
      renamePane: vi.fn(async (p: { surfaceId: string }, title: string) => { surfaces.find((s) => s.surfaceId === p.surfaceId)!.title = title; }),
    } as unknown as RuntimeDriver;
    return { runtime, now: () => [w?.name, ...surfaces.map((s) => s.title)] };
  }
  const boot = (runtime: RuntimeDriver, commander = false, captainName = "⚓ shop-captain") => {
    const proj = { captainName, commander };
    return bootWorkspace({ runtime, workspaceName: workspaceTitle("shop", proj), agentCmd: "claude", titles: { workspace: workspaceTitles("shop", proj), tab: slotTabTitles("shop", proj) } });
  };

  it("a new workspace opens with both titles", async () => {
    const x = open(null);
    await boot(x.runtime, true);
    expect(x.runtime.spawn).toHaveBeenCalledWith(expect.objectContaining({ name: "⚓ shop-workspace", tabTitle: "⚓ shop:commander" }));
  });
  it("one open under an old title is renamed in place: no second workspace, nothing closed, other tabs untouched", async () => {
    for (const old of ["⚓ shop-captain", "shop-captain"]) {
      const x = open(old, ["🔧 shop:api", old, "⚓ shop:t1-fix"]);
      await boot(x.runtime);
      expect(x.now()).toEqual(["⚓ shop-workspace", "🔧 shop:api", "⚓ shop:captain", "⚓ shop:t1-fix"]);
      expect(x.runtime.spawn).not.toHaveBeenCalled();
      expect(x.runtime.stop).not.toHaveBeenCalled();
      expect(x.runtime.closePane).not.toHaveBeenCalled();
    }
  });
  it("a title the operator chose stays; only the tab is renamed", async () => {
    const x = open("Shop", ["Shop"]);
    await boot(x.runtime, false, "Shop");
    expect(x.now()).toEqual(["Shop", "⚓ shop:captain"]);
  });
  it("a tab that already names a role keeps it on a launch: the session in it was not restarted", async () => {
    const x = open("⚓ shop-workspace", ["⚓ shop:captain"]);
    await boot(x.runtime, true);
    expect(x.now()).toEqual(["⚓ shop-workspace", "⚓ shop:captain"]);
  });
  it("a refused rename is not a failed launch", async () => {
    const x = open("⚓ shop-captain", ["⚓ shop-captain"]);
    x.runtime.renamePane = vi.fn().mockRejectedValue(new Error("no"));
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(boot(x.runtime)).resolves.toBeUndefined();
    err.mockRestore();
  });
  it("sessions.json keeps its key, so the first launch after an update does not read as a first launch and close the workspace", async () => {
    saveSessions(sessionsPath, { workspaces: { "⚓ shop-captain": { lastLaunched: new Date().toISOString().slice(0, 10), templateHash: computeTemplateHash("captain", templatesDir) } } });
    const x = open("⚓ shop-captain", ["⚓ shop-captain", "🔧 shop:api"]);
    await launchOneWorkspace({
      workspaceName: "⚓ shop-workspace", sessionKey: "⚓ shop-captain", titles: { workspace: workspaceTitles("shop"), tab: slotTabTitles("shop") },
      role: "captain", cwd: tmpDir, sessionsPath, templatesDir, agentCmdFactory: () => "claude", runtime: x.runtime,
    });
    expect(x.runtime.stop).not.toHaveBeenCalled();
    expect(x.now()).toEqual(["⚓ shop-workspace", "⚓ shop:captain", "🔧 shop:api"]);
  });
});

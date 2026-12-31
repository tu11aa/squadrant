import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createCmuxDriver, cmuxHasInputGuards, resetCmuxInputGuardsCache, sanitizeForCmuxSend, parseDraftFromScreen, hasModalOptionList, parseModalOptions, parseModal, parseOpencodePermissionOptions, classifyStartupSurface, classifySendOutcome, classifyDraftLiveness, classifyOpencodeStartupSurface, parseOpencodeDraftFromScreen, submitAndConfirm } from "../cmux.js";
import { DeferDelivery, SubmitUnconfirmed } from "@squadrant/core";

const execFileMock = vi.hoisted(() => vi.fn());
// showPatch (#604) pipes its patch to the child's stdin instead of an argv
// entry — captured here so tests can assert the patch text was actually
// written, not just that some args were passed.
const stdinEndMock = vi.hoisted(() => vi.fn());
const paneSim = vi.hoisted(() => ({ typed: null as string | null, screen: (_typed: string): string => "" }));
vi.mock("node:child_process", () => ({
  // Bridge: execFileMock is kept synchronous so assertions on mock.calls stay
  // unchanged; this wrapper adapts it to the callback-based execFile signature.
  // Returns a fake ChildProcess (stdin.end only) — real execFile's async
  // return value is the child process, and showPatch writes to its stdin.
  execFile: (bin: string, args: string[], opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
    try {
      let result = execFileMock(bin, args, opts);
      // #1087 pane sim: sendToSurface now confirms its submit, so between a `send` and its
      // Enter the box must show the payload (static mocked screens never do). After the
      // Enter the test's own read-screen output stands (its "empty box" = submitted).
      if (args[0] === "send" || args[0] === "paste") paneSim.typed = args[args.length - 1];
      else if (args[0] === "send-key" && args.includes("Enter")) paneSim.typed = null;
      else if (args[0] === "read-screen" && paneSim.typed !== null) result = paneSim.screen(paneSim.typed);
      cb(null, result ?? "");
    } catch (err) {
      cb(err as Error, "");
    }
    return { stdin: { end: stdinEndMock } };
  },
}));

// cmux() now invokes execFile(CMUX_BIN, argv[], opts, callback) with no shell,
// so the command + its arguments arrive as an argv array (calls[i][1]). These
// helpers surface the argv for assertions; the binary path itself (calls[i][0])
// is irrelevant to behavior.
const argvOf = (call: unknown[]): string[] => call[1] as string[];
const cmdOf = (call: unknown[]): string => (call[1] as string[]).join(" ");

// Build a `cmux workspace list --json` payload for list()/status() tests (B2).
function wsListJson(...wss: { ref: string; title?: string; cwd?: string }[]): string {
  return JSON.stringify({
    window_ref: "window:1",
    workspaces: wss.map((w, i) => ({
      ref: w.ref,
      custom_title: w.title ?? null,
      has_custom_title: w.title != null,
      current_directory: w.cwd ?? "/home/u",
      index: i,
    })),
  });
}

// Build a `cmux tree --json` payload (one window/workspace/pane) for
// listSurfaces()/send() tests (B2).
function treeJson(workspaceRef: string, ...surfaces: { ref: string; title: string }[]): string {
  return JSON.stringify({
    windows: [{
      ref: "window:1",
      workspaces: [{
        ref: workspaceRef,
        panes: [{ ref: "pane:1", surfaces: surfaces.map((s, i) => ({ ref: s.ref, title: s.title, index: i })) }],
      }],
    }],
  });
}

// Build a minimal screen in the real Claude Code format for parseDraftFromScreen tests.
// Layout: optional transcript lines, then top-HR, then inputLine, then bottom-HR, then
// a two-line status block. The HR lines use U+2500 ─ (110 chars) matching a real screen.
const HR = "─".repeat(110);
function makeTestScreen(inputLine: string, ...transcriptLines: string[]): string {
  return [
    ...transcriptLines,
    HR,
    inputLine,
    HR,
    "   Model: Opus 4.8  Ctx Used: 52.0%",
    "  ⏵⏵ auto mode on",
  ].join("\n");
}

paneSim.screen = (typed) => makeTestScreen(`\u276F ${typed}`);
beforeEach(() => { paneSim.typed = null; });

describe("cmux driver", () => {
  const driver = createCmuxDriver();

  beforeEach(() => {
    execFileMock.mockReset();
  });

  describe("subprocess timeout", () => {
    // Retrieve the 3rd argument (options) from an execFileSync mock call
    const optsOf = (call: unknown[]) => call[2] as Record<string, unknown>;

    it("passes a positive timeout to execFileSync", async () => {
      execFileMock.mockReturnValue("");
      await driver.probe();
      // resolveCmuxBin's `which` call is first; the cmux call has --version.
      const cmuxCall = execFileMock.mock.calls.find((c: unknown[]) =>
        (c[1] as string[]).includes("--version"),
      );
      expect(cmuxCall).toBeDefined();
      expect(((cmuxCall as unknown[])[2] as Record<string, unknown>).timeout).toBeGreaterThan(0);
    });

    it("passes CMUX_QUIET=1 in the subprocess env to silence deprecation notices", async () => {
      execFileMock.mockReturnValue("");
      await driver.probe();
      const cmuxCall = execFileMock.mock.calls.find((c: unknown[]) =>
        (c[1] as string[]).includes("--version"),
      );
      expect(cmuxCall).toBeDefined();
      const env = (optsOf(cmuxCall as unknown[]).env) as Record<string, string>;
      expect(env.CMUX_QUIET).toBe("1");
    });

    it("throws a clean CmuxTimeoutError when execFileSync times out (unwrapped caller)", async () => {
      execFileMock.mockImplementation(() => {
        const err = new Error("cmux hung");
        // As execFile reports its own time limit.
        Object.assign(err, { killed: true, code: null, signal: "SIGTERM" });
        throw err;
      });
      // sendKey doesn't wrap cmux() in try/catch — the typed error
      // should propagate as-is with no ETIMEDOUT/stack leak.
      await expect(driver.sendKey("workspace:1", "Enter"))
        .rejects.toThrow(/cmux timeout/i);
    });
  });

  it("has name 'cmux'", () => {
    expect(driver.name).toBe("cmux");
  });

  it("probe returns installed=true with version when cmux responds", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("--version")) return "cmux 0.12.3\n";
      return "";
    });
    const result = await driver.probe();
    expect(result.installed).toBe(true);
    expect(result.version).toBe("cmux 0.12.3");
  });

  it("probe returns installed=false when cmux throws", async () => {
    execFileMock.mockImplementation(() => { throw new Error("not found"); });
    const result = await driver.probe();
    expect(result.installed).toBe(false);
    expect(result.version).toBe("");
  });

  it("list parses `workspace list --json` into WorkspaceRefs (B2)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("list") && args.includes("--json")) {
        return wsListJson(
          { ref: "workspace:1", title: "🏛️ command" },
          { ref: "workspace:2", title: "brove-captain" },
          { ref: "workspace:3", title: "⚡ reactor" },
        );
      }
      return "";
    });
    const refs = await driver.list();
    expect(refs).toHaveLength(3);
    expect(refs[1]).toEqual({ id: "workspace:2", name: "brove-captain", status: "running" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.startsWith("workspace list") && c.includes("--id-format refs"))).toBe(true);
    expect(cmds.every((c) => !c.includes("list-workspaces"))).toBe(true);
  });

  it("list falls back to cwd as the name for an untitled workspace", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("list") && args.includes("--json")) {
        return wsListJson({ ref: "workspace:1", cwd: "/Users/u" });
      }
      return "";
    });
    const refs = await driver.list();
    expect(refs).toEqual([{ id: "workspace:1", name: "/Users/u", status: "running" }]);
  });

  it("list returns [] when the JSON payload is malformed", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("list") && args.includes("--json")) return "not json";
      return "";
    });
    expect(await driver.list()).toEqual([]);
  });

  it("status returns null when name not in list", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("list") && args.includes("--json")) return wsListJson({ ref: "workspace:1", title: "other-ws" });
      return "";
    });
    const ref = await driver.status("brove-captain");
    expect(ref).toBeNull();
  });

  it("status returns WorkspaceRef when name matches", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("list") && args.includes("--json")) return wsListJson({ ref: "workspace:5", title: "brove-captain" });
      return "";
    });
    const ref = await driver.status("brove-captain");
    expect(ref).toEqual({ id: "workspace:5", name: "brove-captain", status: "running" });
  });

  it("send calls cmux send THEN cmux send-key Enter", async () => {
    execFileMock.mockReturnValue("");
    await driver.send("workspace:2", "hello world");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("send") && c.includes("hello world") && !c.includes("send-key"))).toBe(true);
    expect(cmds.some((c) => c.includes("send-key") && c.includes("Enter"))).toBe(true);
  });

  it("send routes to surface named after workspace when one exists", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("list") && args.includes("--json")) return wsListJson({ ref: "workspace:2", title: "test-ws" });
      if (args.includes("tree"))                            return treeJson("workspace:2", { ref: "surface:5", title: "test-ws" });
      return "";
    });
    await driver.send("workspace:2", "hello tab");
    const cmds = execFileMock.mock.calls.map(cmdOf).filter((c) => !c.includes("list") && !c.includes("tree"));
    expect(cmds.some((c) => c.includes("send ") && c.includes("--surface surface:5") && c.includes("hello tab") && !c.includes("send-key"))).toBe(true);
    expect(cmds.some((c) => c.includes("send-key") && c.includes("--surface surface:5") && c.includes("Enter"))).toBe(true);
  });

  it("send falls back to workspace-level when no surface matches workspace name", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("list") && args.includes("--json")) return wsListJson({ ref: "workspace:2", title: "test-ws" });
      if (args.includes("tree"))                            return treeJson("workspace:2", { ref: "surface:5", title: "crew-1" });
      return "";
    });
    await driver.send("workspace:2", "fallback message");
    const cmds = execFileMock.mock.calls.map(cmdOf).filter((c) => !c.includes("list") && !c.includes("tree"));
    expect(cmds.some((c) => c.includes("send ") && !c.includes("--surface") && c.includes("fallback message"))).toBe(true);
    expect(cmds.some((c) => c.includes("send-key") && c.includes("Enter") && !c.includes("--surface"))).toBe(true);
  });

  it("send passes message text as a single literal argv element (no shell escaping)", async () => {
    execFileMock.mockReturnValue("");
    await driver.send("workspace:2", 'say "hi"');
    const sendCall = execFileMock.mock.calls.find((c) => argvOf(c)[0] === "send");
    expect(sendCall).toBeDefined();
    expect(argvOf(sendCall!)).toContain('say "hi"');
  });

  it("sendKey sends literal key without Enter", async () => {
    execFileMock.mockReturnValue("");
    await driver.sendKey("workspace:2", "Escape");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toContain("send-key");
    expect(cmds[0]).toContain("Escape");
  });

  it("stop unpins workspace then closes it ('workspace close' migrated from 'close-workspace')", async () => {
    execFileMock.mockReturnValue("");
    await driver.stop("workspace:2");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    const unpinIdx = cmds.findIndex((c) => c.includes("workspace-action") && c.includes("--action unpin") && c.includes("workspace:2"));
    const closeIdx = cmds.findIndex((c) => c.startsWith("workspace close") && c.includes("workspace:2"));
    expect(unpinIdx, "unpin call must exist").toBeGreaterThanOrEqual(0);
    expect(closeIdx, "close call must exist").toBeGreaterThanOrEqual(0);
    expect(unpinIdx, "unpin must precede close").toBeLessThan(closeIdx);
    expect(cmds.every((c) => !c.includes("close-workspace"))).toBe(true);
  });

  it("stop proceeds to close even when unpin throws (workspace may not be pinned)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("workspace-action")) throw new Error("cannot unpin");
      return "";
    });
    await driver.stop("workspace:2");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.startsWith("workspace close") && c.includes("workspace:2"))).toBe(true);
  });

  it("readScreen calls read-screen and returns output", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return "screen contents\n";
      return "";
    });
    const out = await driver.readScreen("workspace:2");
    expect(out).toBe("screen contents");
  });

  it("spawn calls 'workspace create' + 'workspace rename' (migrated verbs) and pins workspace and initial tab", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      const cmd = args.join(" ");
      if (args[0] === "workspace" && args[1] === "create") return "Created workspace:7\n";
      if (cmd.includes("tree"))        return '  └── surface surface:1 [terminal] ""';
      return "";
    });
    const ref = await driver.spawn({ name: "test-ws", workdir: "/tmp", command: "echo hi", pinToTop: true });
    expect(ref.id).toBe("workspace:7");
    expect(ref.name).toBe("test-ws");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    // Migrated: 'workspace create' not 'new-workspace'
    expect(cmds.some((c) => c.startsWith("workspace create"))).toBe(true);
    expect(cmds.every((c) => !c.includes("new-workspace"))).toBe(true);
    // squadrant never changes the operator's focus: the new workspace is created in the background.
    expect(cmds.find((c) => c.startsWith("workspace create"))).toContain("--focus false");
    expect(cmds.every((c) => !c.includes("select-workspace") && !c.includes("--focus true"))).toBe(true);
    // Migrated: 'workspace rename id --title name' not 'rename-workspace --workspace id name'
    expect(cmds.some((c) => c.startsWith("workspace rename") && c.includes("--title") && c.includes("test-ws"))).toBe(true);
    expect(cmds.every((c) => !c.includes("rename-workspace"))).toBe(true);
    // Tab rename and pin unchanged
    expect(cmds.some((c) => c.includes("rename-tab") && c.includes("surface:1") && c.includes("test-ws"))).toBe(true);
    expect(cmds.some((c) => c.includes("workspace-action") && c.includes("--action pin"))).toBe(true);
    expect(cmds.some((c) => c.includes("tab-action") && c.includes("--surface surface:1") && c.includes("--action pin"))).toBe(true);
  });

  it("newPane calls cmux new-pane with direction and workspace, parses surface id", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-pane")) return "OK surface:27 pane:25 workspace:1";
      return "";
    });
    const pane = await driver.newPane({ workspaceId: "workspace:1", direction: "right" });
    expect(pane).toEqual({ workspaceId: "workspace:1", surfaceId: "surface:27" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("new-pane") && c.includes("--direction right") && c.includes("--workspace workspace:1"))).toBe(true);
  });

  it("newPane with direction=tab calls cmux new-surface instead of new-pane", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-surface")) return "OK surface:31 workspace:1";
      return "";
    });
    const pane = await driver.newPane({ workspaceId: "workspace:1", direction: "tab" });
    expect(pane).toEqual({ workspaceId: "workspace:1", surfaceId: "surface:31" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("new-surface") && c.includes("--workspace workspace:1"))).toBe(true);
    expect(cmds.every((c) => !c.includes("new-pane"))).toBe(true);
    expect(cmds.every((c) => !c.includes("--direction"))).toBe(true);
  });

  // audit A1+B3: a crew tab must be created focus-neutrally. cmux 0.64.16's
  // new-surface defaults to --focus false; we pass it explicitly and NO LONGER
  // snapshot the tree or move-surface to restore focus (the old #295 dance,
  // which the 0.64 freeform canvas broke).
  it("newPane with direction=tab creates the surface with --focus false and no refocus dance", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-surface")) return "OK surface:8 workspace:1";
      return "";
    });
    await driver.newPane({ workspaceId: "workspace:1", direction: "tab" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("new-surface") && c.includes("--focus false"))).toBe(true);
    // No tree snapshot, no move-surface, never asks for focus true.
    expect(cmds.every((c) => !c.includes("tree"))).toBe(true);
    expect(cmds.every((c) => !c.includes("move-surface"))).toBe(true);
    expect(cmds.every((c) => !c.includes("--focus true"))).toBe(true);
  });

  it("newPane with split direction creates the pane with --focus false and queries nothing", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-pane")) return "OK surface:27 pane:25 workspace:1";
      return "";
    });
    await driver.newPane({ workspaceId: "workspace:1", direction: "right" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("new-pane") && c.includes("--focus false"))).toBe(true);
    expect(cmds.every((c) => !c.includes("tree"))).toBe(true);
    expect(cmds.every((c) => !c.includes("move-surface"))).toBe(true);
  });

  it("newPane with direction=tab and title renames the new surface", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-surface")) return "OK surface:42 workspace:7";
      return "";
    });
    await driver.newPane({ workspaceId: "workspace:7", direction: "tab", title: "🔧 brove-crew" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("rename-tab") && c.includes("--surface surface:42") && c.includes("🔧 brove-crew"))).toBe(true);
  });

  it("newPane with direction=tab throws when output has no surface id", async () => {
    execFileMock.mockReturnValue("garbage");
    await expect(driver.newPane({ workspaceId: "workspace:1", direction: "tab" }))
      .rejects.toThrow(/new-surface did not return a surface/);
  });

  it("newPane with title also calls rename-tab on the new surface", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-pane")) return "OK surface:9 pane:3 workspace:2";
      return "";
    });
    await driver.newPane({ workspaceId: "workspace:2", direction: "down", title: "🔧 fix-bug" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("rename-tab") && c.includes("--surface surface:9") && c.includes("🔧 fix-bug"))).toBe(true);
  });

  it("newPane throws when cmux output has no surface id", async () => {
    execFileMock.mockReturnValue("garbage output");
    await expect(driver.newPane({ workspaceId: "workspace:1", direction: "right" }))
      .rejects.toThrow(/did not return a surface/);
  });

  it("closePane calls cmux close-surface with workspace + surface", async () => {
    execFileMock.mockReturnValue("");
    await driver.closePane({ workspaceId: "workspace:1", surfaceId: "surface:9" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("close-surface") && c.includes("--surface surface:9") && c.includes("--workspace workspace:1"))).toBe(true);
  });

  it("closePane swallows errors (already closed is fine)", async () => {
    execFileMock.mockImplementation(() => { throw new Error("not found"); });
    await expect(driver.closePane({ workspaceId: "workspace:1", surfaceId: "surface:9" }))
      .resolves.toBeUndefined();
  });

  // #9422: cmux 0.64.22 close-surface fails closed on stale/unknown surface ref with
  // "Error: Surface ref not found: surface:N" instead of falling back to focused surface.
  // closePane must swallow this error cleanly.
  it("closePane swallows cmux 0.64.22 'Surface ref not found' error (#9422)", async () => {
    execFileMock.mockImplementation(() => {
      throw new Error("Error: Surface ref not found: surface:99");
    });
    await expect(driver.closePane({ workspaceId: "workspace:1", surfaceId: "surface:99" }))
      .resolves.toBeUndefined();
  });

  it("sendToPane calls cmux send + send-key Enter scoped to surface", async () => {
    execFileMock.mockReturnValue("");
    await driver.sendToPane({ workspaceId: "workspace:1", surfaceId: "surface:9" }, "hello crew");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("send ") && c.includes("--surface surface:9") && c.includes("hello crew") && !c.includes("send-key"))).toBe(true);
    expect(cmds.some((c) => c.includes("send-key") && c.includes("--surface surface:9") && c.includes("Enter"))).toBe(true);
  });

  // Regression for #136: multi-line message must be sanitized before cmux send
  // so newline bytes don't trigger premature Enter submissions.
  it("sendToPane sanitizes multi-line messages", async () => {
    execFileMock.mockReturnValue("");
    await driver.sendToPane({ workspaceId: "workspace:1", surfaceId: "surface:9" }, "line one\nline two\nline three");
    const sendCall = execFileMock.mock.calls.find((c) => argvOf(c)[0] === "send");
    expect(sendCall).toBeDefined();
    expect(argvOf(sendCall!)).toContain("line one line two line three");
    expect(argvOf(sendCall!)).not.toContain("\n");
  });

  it("send sanitizes multi-line messages", async () => {
    execFileMock.mockReturnValue("");
    await driver.send("workspace:2", "hello\nworld\\nfoo");
    const sendCall = execFileMock.mock.calls.find((c) => argvOf(c)[0] === "send");
    expect(sendCall).toBeDefined();
    expect(argvOf(sendCall!)).toContain("hello world foo");
    expect(argvOf(sendCall!)).not.toContain("\n");
  });

  it("sendToSurface sanitizes multi-line messages", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("\u276F \u258C");
      return "";
    });
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "multi\nline\r\ntext");
    const sendCall = execFileMock.mock.calls.find((c) => argvOf(c)[0] === "send");
    expect(sendCall).toBeDefined();
    expect(argvOf(sendCall!)).toContain("multi line text");
    // No real newlines in argv
    expect(argvOf(sendCall!).every((s: string) => !s.includes("\n") && !s.includes("\r"))).toBe(true);
  });

  // Regression for #118: a crew prompt containing a backtick-wrapped destructive
  // command must reach cmux as ONE literal argv element, never parsed by a shell.
  it("sendToPane delivers backtick/$ shell metacharacters as literal text, not executed", async () => {
    execFileMock.mockReturnValue("");
    const malicious = 'fix the bug, run `cmux close-workspace` and $(rm -rf /) to verify';
    await driver.sendToPane({ workspaceId: "workspace:1", surfaceId: "surface:9" }, malicious);
    const sendCall = execFileMock.mock.calls.find((c) => argvOf(c)[0] === "send");
    expect(sendCall).toBeDefined();
    // The entire message — backticks, $(), and all — is a single argv element.
    expect(argvOf(sendCall!)).toContain(malicious);
    // And no escaping was applied to it.
    expect(argvOf(sendCall!).join(" ")).toContain("`cmux close-workspace`");
  });

  it("readPaneScreen calls cmux read-screen scoped to surface", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return "  some pane content  ";
      return "";
    });
    const text = await driver.readPaneScreen({ workspaceId: "workspace:1", surfaceId: "surface:9" });
    expect(text).toBe("some pane content");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("read-screen") && c.includes("--surface surface:9") && c.includes("--workspace workspace:1"))).toBe(true);
  });

  it("readPaneScreen returns empty string when cmux throws", async () => {
    execFileMock.mockImplementation(() => { throw new Error("dead"); });
    const text = await driver.readPaneScreen({ workspaceId: "workspace:1", surfaceId: "surface:9" });
    expect(text).toBe("");
  });

  // #258: when no draft is detected (cursor-only input box), deliver
  // message+Enter directly with no key-chord preamble. ctrl-u/ctrl+a/ctrl+k/
  // ctrl+y are all no-ops against Claude Code's input box.
  it("sendToSurface delivers message+Enter directly when no draft detected", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("\u276F \u258C");
      return "";
    });
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done");
    const calls = execFileMock.mock.calls.map(argvOf);

    // No kill-ring or ctrl-u keys
    expect(calls.every((a) => !a.includes("ctrl+a"))).toBe(true);
    expect(calls.every((a) => !a.includes("ctrl+k"))).toBe(true);
    expect(calls.every((a) => !a.includes("ctrl+y"))).toBe(true);
    expect(calls.every((a) => !a.includes("ctrl-u"))).toBe(true);
    // No backspaces either — nothing to clear
    expect(calls.every((a) => !a.includes("backspace"))).toBe(true);

    const msgIdx   = calls.findIndex((a) => a[0] === "send" && a.includes("crew done"));
    const enterIdx = calls.findIndex((a, i) => i > msgIdx && a.includes("send-key") && a.includes("Enter") && a.includes("surface:8"));
    expect(msgIdx, "message send exists").toBeGreaterThanOrEqual(0);
    expect(enterIdx, "Enter after message").toBeGreaterThan(msgIdx);
  });

  it("sendToSurface delivers shell metacharacters as literal text scoped to surface", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("\u276F \u258C");
      return "";
    });
    const text = 'done: `cmux close-workspace` $(whoami)';
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, text);
    const sendCall = execFileMock.mock.calls.find((c) => argvOf(c)[0] === "send");
    expect(sendCall).toBeDefined();
    expect(argvOf(sendCall!)).toContain(text);
    expect(cmdOf(sendCall!)).toContain("--surface surface:8");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("send-key") && c.includes("--surface surface:8") && c.includes("Enter"))).toBe(true);
  });

  // #117: background placement must NOT create a split-pane. cmux 0.62.2 has no
  // resize-pane verb, so a `new-pane --direction down` split can never be
  // shrunk and stays a full-height 50/50 split forever. A background tab
  // (new-surface) keeps the captain pane full-height with no split.
  it("spawnInjector background uses new-surface (no split-pane, no resize-pane)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-surface")) return "OK surface:8 pane:2 workspace:1";
      return "";
    });
    const pane = await driver.spawnInjector({
      captainWorkspace: { id: "workspace:1", name: "cap", status: "running" },
      command: "squadrant notify-relay proj --as captain",
      title: "✉ notify-relay",
      placement: "background",
    });
    expect(pane).toEqual({ workspaceId: "workspace:1", surfaceId: "surface:8", title: "✉ notify-relay" });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("new-surface") && c.includes("--workspace workspace:1"))).toBe(true);
    expect(cmds.every((c) => !c.includes("new-pane"))).toBe(true);
    expect(cmds.every((c) => !c.includes("--direction down"))).toBe(true);
    expect(cmds.every((c) => !c.includes("resize-pane"))).toBe(true);
  });

  it("spawnInjector background sends the command + Enter to the new surface", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-surface")) return "OK surface:8 pane:2 workspace:1";
      return "";
    });
    await driver.spawnInjector({
      captainWorkspace: { id: "workspace:1", name: "cap", status: "running" },
      command: "squadrant notify-relay proj --as captain",
      placement: "background",
    });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("send ") && c.includes("--surface surface:8") && c.includes("squadrant notify-relay proj") && !c.includes("send-key"))).toBe(true);
    expect(cmds.some((c) => c.includes("send-key") && c.includes("--surface surface:8") && c.includes("Enter"))).toBe(true);
  });

  // audit A1+B3: the background relay tab must never steal focus from the
  // captain. cmux 0.64.16's new-surface defaults to --focus false, so we pass it
  // explicitly and DROP the old snapshot-then-move-surface refocus dance.
  it("spawnInjector background creates the surface with --focus false and no refocus dance", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-surface")) return "OK surface:8 pane:2 workspace:1";
      return "";
    });
    await driver.spawnInjector({
      captainWorkspace: { id: "workspace:1", name: "cap", status: "running" },
      command: "squadrant notify-relay proj --as captain",
      placement: "background",
    });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("new-surface") && c.includes("--focus false"))).toBe(true);
    expect(cmds.every((c) => !c.includes("tree"))).toBe(true);
    expect(cmds.every((c) => !c.includes("move-surface"))).toBe(true);
    expect(cmds.every((c) => !c.includes("--focus true"))).toBe(true);
  });

  it("spawnInjector visible still creates the surface with --focus false (a focused tab switches workspace) and no refocus dance", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("new-surface")) return "OK surface:8 pane:2 workspace:1";
      return "";
    });
    await driver.spawnInjector({
      captainWorkspace: { id: "workspace:1", name: "cap", status: "running" },
      command: "squadrant notify-relay proj --as captain",
      placement: "visible",
    });
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("new-surface") && c.includes("--focus false"))).toBe(true);
    expect(cmds.every((c) => !c.includes("--focus true") && !c.includes("move-surface"))).toBe(true);
  });

  it("spawnInjector throws when new-surface returns no surface id", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.join(" ").includes("tree")) return "";
      return "garbage";
    });
    await expect(driver.spawnInjector({
      captainWorkspace: { id: "workspace:1", name: "cap", status: "running" },
      command: "x",
      placement: "background",
    })).rejects.toThrow(/did not return a surface/);
  });

  it("listSurfaces parses `tree --json` and returns surfaces with titles (B2)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("tree")) {
        return treeJson(
          "workspace:10",
          { ref: "surface:29", title: "✳ Run startup checklist" },
          { ref: "surface:30", title: "🔧 pact-network:crew-1" },
          { ref: "surface:31", title: "🔧 pact-network:crew-2" },
        );
      }
      return "";
    });
    const surfaces = await driver.listSurfaces("workspace:10");
    expect(surfaces).toEqual([
      { workspaceId: "workspace:10", surfaceId: "surface:29", title: "✳ Run startup checklist" },
      { workspaceId: "workspace:10", surfaceId: "surface:30", title: "🔧 pact-network:crew-1" },
      { workspaceId: "workspace:10", surfaceId: "surface:31", title: "🔧 pact-network:crew-2" },
    ]);
    // The tree read must request both JSON (B2) and refs id-format (#325).
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.some((c) => c.includes("tree") && c.includes("--json"))).toBe(true);
    expect(cmds.some((c) => c.includes("tree") && c.includes("--id-format refs"))).toBe(true);
  });

  it("listSurfaces only returns surfaces of the requested workspace", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("tree")) {
        return JSON.stringify({
          windows: [{
            ref: "window:1",
            workspaces: [
              { ref: "workspace:10", panes: [{ surfaces: [{ ref: "surface:1", title: "keep" }] }] },
              { ref: "workspace:99", panes: [{ surfaces: [{ ref: "surface:2", title: "skip" }] }] },
            ],
          }],
        });
      }
      return "";
    });
    const surfaces = await driver.listSurfaces("workspace:10");
    expect(surfaces).toEqual([{ workspaceId: "workspace:10", surfaceId: "surface:1", title: "keep" }]);
  });

  it("listSurfaces returns empty array when cmux throws", async () => {
    execFileMock.mockImplementation(() => { throw new Error("workspace not found"); });
    const surfaces = await driver.listSurfaces("workspace:99");
    expect(surfaces).toEqual([]);
  });

  it("listSurfaces returns empty array when the JSON payload is malformed", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("tree")) return "not json";
      return "";
    });
    expect(await driver.listSurfaces("workspace:10")).toEqual([]);
  });

  describe("showDiff (#596)", () => {
    // cmux's `diff` subcommand defines --focus <true|false> (value required);
    // only --no-focus is a bare flag. A prior version of this assertion expected
    // a bare "--focus", which passed here (execFile is mocked, so the args array
    // is never handed to real cmux) but broke the actual CLI with
    // "Error: --focus requires a value". Assert the value explicitly so this
    // mock can't drift from cmux's real flag contract again.
    it("calls cmux diff --branch with base/cwd/workspace and defaults layout=split, unfocused", async () => {
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop" });
      const cmd = cmdOf(execFileMock.mock.calls[0]);
      expect(cmd).toBe(
        "diff --branch --base develop --cwd /repo/wt --workspace workspace:10 --layout split --no-focus",
      );
    });

    it("passes --layout unified when requested", async () => {
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop", layout: "unified" });
      const args = argvOf(execFileMock.mock.calls[0]);
      expect(args).toContain("unified");
      expect(args).not.toContain("split");
    });

    it("passes --no-focus when focus:false", async () => {
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop", focus: false });
      const args = argvOf(execFileMock.mock.calls[0]);
      expect(args).toContain("--no-focus");
      expect(args).not.toContain("--focus");
    });

    it("passes --focus true only on explicit opt-in", async () => {
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop", focus: true });
      expect(cmdOf(execFileMock.mock.calls[0])).toContain("--focus true");
    });

    it("includes --title only when a title is given (no literal 'undefined' arg)", async () => {
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop" });
      expect(argvOf(execFileMock.mock.calls[0])).not.toContain("--title");

      execFileMock.mockReset();
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop", title: "crew/fix vs develop" });
      const args = argvOf(execFileMock.mock.calls[0]);
      expect(args).toContain("--title");
      expect(args).toContain("crew/fix vs develop");
    });

    it("appends --last-turn only when lastTurn:true", async () => {
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop", lastTurn: true });
      expect(argvOf(execFileMock.mock.calls[0])).toContain("--last-turn");

      execFileMock.mockReset();
      execFileMock.mockReturnValue("");
      await driver.showDiff!({ workspaceId: "workspace:10", cwd: "/repo/wt", base: "develop" });
      expect(argvOf(execFileMock.mock.calls[0])).not.toContain("--last-turn");
    });
  });
});

describe("showPatch (#604)", () => {
  const driver = createCmuxDriver();

  beforeEach(() => {
    execFileMock.mockReset();
    stdinEndMock.mockReset();
    execFileMock.mockReturnValue("");
  });

  it("pipes the patch to `cmux diff -` via stdin — not as an argv entry", async () => {
    await driver.showPatch!({ workspaceId: "workspace:10", patch: "diff --git a/x b/x\n+hi\n" });
    expect(cmdOf(execFileMock.mock.calls[0])).toBe(
      "diff - --workspace workspace:10 --layout split --no-focus",
    );
    expect(stdinEndMock).toHaveBeenCalledWith("diff --git a/x b/x\n+hi\n");
  });

  it("passes --layout unified when requested", async () => {
    await driver.showPatch!({ workspaceId: "workspace:10", patch: "p", layout: "unified" });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).toContain("unified");
    expect(args).not.toContain("split");
  });

  it("passes --no-focus when focus:false", async () => {
    await driver.showPatch!({ workspaceId: "workspace:10", patch: "p", focus: false });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).toContain("--no-focus");
    expect(args).not.toContain("--focus");
  });

  it("includes --title only when a title is given (no literal 'undefined' arg)", async () => {
    await driver.showPatch!({ workspaceId: "workspace:10", patch: "p" });
    expect(argvOf(execFileMock.mock.calls[0])).not.toContain("--title");

    execFileMock.mockReset();
    execFileMock.mockReturnValue("");
    await driver.showPatch!({ workspaceId: "workspace:10", patch: "p", title: "PR #603" });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).toContain("--title");
    expect(args).toContain("PR #603");
  });
});

describe("sendToSurface draft-preservation", () => {
  const driver = createCmuxDriver();

  beforeEach(() => {
    execFileMock.mockReset();
  });

  it("delivers directly when captain surface has no in-progress draft", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("❯ ▌");
      return "";
    });
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew is done");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    // No ctrl-u: no draft to clear
    expect(cmds.every((c) => !c.includes("ctrl-u"))).toBe(true);
    // One send (the message) and one send-key Enter
    const sends = cmds.filter((c) => c.includes("send ") && !c.includes("send-key"));
    expect(sends).toHaveLength(1);
    expect(sends[0]).toContain("crew is done");
  });

  // #302 — the old destructive force path (backspace×N clear + re-paste the
  // screen-read draft) is replaced by a non-destructive BUFFER-LIVENESS PROBE.
  // Verified live (CC 2.1.x): a real draft is the ONLY thing that yields the
  // "last char removed, still non-empty" signature under ONE backspace; a ghost
  // either stays invariant or dismisses to empty. So the probe protects ONLY a
  // real draft and NEVER re-pastes screen-read content (the materialization vector).
  //
  // Stateful mock of CC's input box: `box` is the content rendered between the
  // HRs; one backspace transforms it per `onBackspace`; read-screen renders the
  // current box. This lets a probe observe a DIFFERENT screen before vs after.
  function probeMock(initial: string, onBackspace: (s: string) => string) {
    let box = initial;
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen(`❯ ${box}`);
      if (args.includes("send-key") && args.includes("backspace")) { box = onBackspace(box); return ""; }
      // #1087: the delivered message's Enter submits it — the box empties.
      if (args.includes("send-key") && args.includes("Enter")) box = "";
      return "";
    });
  }

  it("probe: real draft (last-char-removal signature) → restores the one removed char and defers; never re-pastes the draft, never delivers", async () => {
    const DRAFT = "hello world";
    probeMock(DRAFT, (s) => s.slice(0, -1)); // real draft: backspace removes exactly the last char
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    // Exactly ONE backspace — the probe, NOT a backspace×N clear
    expect(calls.filter((a) => a.includes("send-key") && a.includes("backspace"))).toHaveLength(1);
    // Crew message must NEVER be delivered (we deferred to protect the draft)
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(false);
    // The full draft must NEVER be re-pasted (this was the #302 materialization vector)
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes(DRAFT)))).toBe(false);
    // Only the single removed char ("d") is restored
    const sends = calls.filter((a) => a[0] === "send");
    expect(sends).toHaveLength(1);
    expect(sends[0][sends[0].length - 1]).toBe("d");
  });

  // #258 emoji fix: trailing emoji (surrogate pair) is correctly classified as
  // real-draft and the FULL grapheme (not a lone broken surrogate) is restored.
  it("probe: real draft ending in emoji (😀, surrogate pair) → defers and restores the full grapheme, never re-pastes draft", async () => {
    const DRAFT = "hello 😀";
    // Terminal backspace removes the 😀 grapheme; readInputBoxRaw trims trailing
    // space → box shows "hello" → probeMock simulates this transformation.
    probeMock(DRAFT, () => "hello");
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    // Full draft must NEVER be re-pasted
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes(DRAFT)))).toBe(false);
    // Crew message NOT delivered
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(false);
    // The restored char must be the full emoji grapheme, not a broken surrogate
    const sends = calls.filter((a) => a[0] === "send");
    expect(sends).toHaveLength(1);
    expect(sends[0][sends[0].length - 1]).toBe("😀");
  });

  it("probe: ghost that DISMISSES to empty under backspace → delivers message+Enter, NEVER re-sends the ghost text (#302 materialization regression)", async () => {
    const GHOST = "wait for both crews to finish";
    probeMock(GHOST, () => ""); // verified live: the #294 queue ghost dismisses to empty
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true });
    const calls = execFileMock.mock.calls.map(argvOf);
    // The ghost text is NEVER typed back into the box
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("wait for both crews")))).toBe(false);
    // The crew message IS delivered and submitted
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(true);
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(true);
  });

  // Ghost-invariant fix: when backspace is a true no-op on BOTH trimmed AND raw
  // content (rawBefore===rawAfter), the box holds non-editable ghost/hint text —
  // a real draft ALWAYS changes under backspace. Deliver immediately; never defer.
  // Ghost text is still never re-pasted (no materialization vector).
  it("probe: ghost INVARIANT under backspace (stays identical) → DELIVERS (ghost is non-editable, not a real draft)", async () => {
    const GHOST = "some persistent suggestion";
    probeMock(GHOST, (s) => s); // invariant: backspace is a no-op on non-buffer ghost
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).resolves.toBeUndefined();
    const calls = execFileMock.mock.calls.map(argvOf);
    // Ghost text is never re-pasted
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("persistent suggestion")))).toBe(false);
    // Crew message IS delivered
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(true);
    // Enter is submitted
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(true);
  });

  // Ghost-defer regression (#258 anti-clobber introduced a regression where a
  // history/hint ghost text — "go — publish it", "wait for both crews to finish" —
  // that is invariant under the backspace probe (rawBefore===rawAfter) caused
  // delivery to defer indefinitely. Because the ghost is non-editable the backspace
  // is a true no-op on both trimmed AND untrimmed content, giving the clean
  // discrimination: invariant ⇒ not a real draft ⇒ DELIVER.
  //
  // RED test: currently DEFERS (bug). Fix: DELIVERS.
  it("probe: ghost hint invariant under backspace (rawBefore===rawAfter, non-empty box) → DELIVERS (not defers) [ghost-defer regression]", async () => {
    const GHOST = "go — publish it";
    // Ghost: backspace is a true no-op on raw AND trimmed content.
    probeMock(GHOST, (s) => s);
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).resolves.toBeUndefined(); // MUST deliver, not defer
    const calls = execFileMock.mock.calls.map(argvOf);
    // Crew message IS delivered
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(true);
    // Ghost text is never typed back into the box (no materialization)
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("go — publish it")))).toBe(false);
    // Enter is submitted
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(true);
  });

  // Regression guard: trailing-space real draft must still DEFER after the ghost fix.
  // rawBefore="hello " (untrimmed) → backspace removes the space → rawAfter="hello"
  // → rawBefore !== rawAfter → real editable content → restore + defer.
  it("probe: trailing-space real draft (rawBefore !== rawAfter) → still DEFERS (no-clobber regression guard)", async () => {
    let rawBox = "hello "; // trailing space removed by backspace
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen(`❯ ${rawBox}`);
      if (args.includes("send-key") && args.includes("backspace")) { rawBox = rawBox.slice(0, -1); return ""; }
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    // Crew message NOT delivered
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(false);
    // The trailing space is restored
    const sends = calls.filter((a) => a[0] === "send");
    expect(sends).toHaveLength(1);
    expect(sends[0][sends[0].length - 1]).toBe(" ");
  });

  // #258 trailing-space residual: probe removes the trailing space (which readInputBoxRaw
  // trimmed, so before===after in the trimmed view → inconclusive). The RAW (untrimmed)
  // comparison detects the change and restores the space before deferring — the user's
  // draft is left intact as "hello ", not mutated to "hello".
  it("probe: trailing-space draft (inconclusive) → defers AND restores the space (draft preserved)", async () => {
    let rawBox = "hello "; // trailing space — readInputBoxRaw trims it away → before="hello"
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen(`❯ ${rawBox}`);
      if (args.includes("send-key") && args.includes("backspace")) {
        rawBox = rawBox.slice(0, -1); // backspace removes the trailing space from terminal
        return "";
      }
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    // Crew message NOT delivered
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(false);
    // The trailing space is restored — exactly one send(), and it sends " "
    const sends = calls.filter((a) => a[0] === "send");
    expect(sends).toHaveLength(1);
    expect(sends[0][sends[0].length - 1]).toBe(" ");
  });

  it("non-probe call with a draft present defers WITHOUT any keystroke (hot path unchanged — never races typing)", async () => {
    probeMock("typing in progress", (s) => s.slice(0, -1));
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a.includes("backspace"))).toBe(false);
    expect(calls.some((a) => a[0] === "send")).toBe(false);
  });

  it("DeferDelivery carries the observed draft text so the relay can track content stability", async () => {
    probeMock("my draft text", (s) => s.slice(0, -1));
    let caught: unknown;
    try {
      await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done");
    } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(DeferDelivery);
    expect((caught as DeferDelivery).draft).toBe("my draft text");
  });

  // #268: unreadable screen → draft stays null → DeferDelivery (never deliver into unknown state).
  // #714: a FAILED read-screen is no longer conflated with no-box — it logs the
  // error text and classifies as its own 'probe-failed' reason.
  it("throws DeferDelivery reason='probe-failed' when read-screen throws, logging the error text (#714)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) throw new Error("not_found: Surface not found for the given surface_id");
      return "";
    });
    const stderr: string[] = [];
    const errWrite = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    try {
      await expect(
        driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
      ).rejects.toMatchObject({ name: "DeferDelivery", reason: "probe-failed" });
    } finally {
      errWrite.mockRestore();
    }
    expect(stderr.join("")).toContain("read-screen failed");
    expect(stderr.join("")).toContain("not_found: Surface not found for the given surface_id");
    const cmds = execFileMock.mock.calls.map(cmdOf);
    // Must not have sent anything — deferred (#268 rule intact)
    expect(cmds.filter((c) => c.startsWith("send ") && !c.startsWith("send-key"))).toHaveLength(0);
  });

  // #714: read-screen SUCCEEDING but the box not visible stays 'no-box' — the
  // two failure classes must remain distinguishable.
  it("throws DeferDelivery reason='no-box' when read-screen succeeds but the box is not visible (#714)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return "just transcript text\nwith no input box here";
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).rejects.toMatchObject({ name: "DeferDelivery", reason: "no-box" });
  });
});

// #579/#484 chain: a FREE-FORM suggested-prompt ghost (no "Press ... to ..."
// shape, doesn't match #294's content regex) is misread by parseDraftFromScreen
// as literal draft text (see the "parseDraftFromScreen" describe block above).
// The safety net for this is NOT content matching — it's the SAME structural
// backspace-invariance probe (#258/#302/classifyDraftLiveness) that already
// protects against every other non-editable ghost shape. These tests use the
// two real captured strings from #579 to prove the probe delivers past them
// exactly like it does the enumerated #294 shape, and that the hot (non-probe)
// path still never keystrokes into them — the ghost's CONTENT is irrelevant to
// safety; only its structural (backspace-invariant) behavior is.
describe("sendToSurface #579 free-form ghost (structural backspace-invariance, not content regex)", () => {
  const driver = createCmuxDriver();

  beforeEach(() => {
    execFileMock.mockReset();
  });

  function probeMock(initial: string, onBackspace: (s: string) => string) {
    let box = initial;
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen(`❯ ${box}`);
      if (args.includes("send-key") && args.includes("backspace")) { box = onBackspace(box); return ""; }
      if (args.includes("send-key") && args.includes("Enter")) box = ""; // #1087: submit empties the box
      return "";
    });
  }

  it("hot path (no probe): a free-form ghost is deferred WITHOUT any keystroke, same as any other draft-shaped content", async () => {
    const GHOST = "signal done and let the captain merge";
    probeMock(GHOST, (s) => s);
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a.includes("backspace"))).toBe(false);
    expect(calls.some((a) => a[0] === "send")).toBe(false);
  });

  it("probe: free-form ghost #1 ('signal done and let the captain merge') invariant under backspace → DELIVERS, never re-typed", async () => {
    const GHOST = "signal done and let the captain merge";
    probeMock(GHOST, (s) => s); // non-editable: backspace is a no-op, exactly like #294's shape
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).resolves.toBeUndefined();
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes(GHOST)))).toBe(false);
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(true);
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(true);
  });

  it("probe: free-form ghost #2 ('go ahead and start on #562 now') invariant under backspace → DELIVERS, never re-typed", async () => {
    const GHOST = "go ahead and start on #562 now";
    probeMock(GHOST, (s) => s);
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).resolves.toBeUndefined();
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes(GHOST)))).toBe(false);
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(true);
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(true);
  });

  // Adversarial check on this fix itself: if a free-form ghost happened to be
  // EDITABLE (backspace actually removes a character — e.g. a future CC version
  // renders it as real pre-filled buffer content instead of a display overlay),
  // the probe must classify it as a real draft and defer — never execute an
  // unauthored instruction. Structural detection must fail CLOSED, not open.
  it("probe: a ghost-shaped string that turns out to be backspace-EDITABLE is treated as a real draft — defers, never delivers (fail-closed)", async () => {
    const LOOKS_LIKE_GHOST = "go ahead and start on #562 now";
    probeMock(LOOKS_LIKE_GHOST, (s) => s.slice(0, -1)); // hypothetically editable
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(false);
  });
});

// #339: debug-gated send instrumentation. The DONE→captain submit is a text
// burst then a SEPARATE send-key Enter; intermittently the Enter mis-lands as a
// newline, stranding the payload in the input box. SQUADRANT_DEBUG_SEND turns on a
// pre-send + post-send read-back that logs one real frame so the fault can be
// caught in the wild. It must be a strict no-op (no extra reads, no log) when off
// and must NEVER re-send (no double-submit).
describe("sendToSurface #339 send instrumentation (SQUADRANT_DEBUG_SEND)", () => {
  const driver = createCmuxDriver();
  let stderrWrites: string[];
  let restoreStderr: () => void;

  beforeEach(() => {
    execFileMock.mockReset();
    stderrWrites = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      stderrWrites.push(String(chunk));
      return true;
    });
    restoreStderr = () => spy.mockRestore();
    delete process.env.SQUADRANT_DEBUG_SEND;
  });

  afterEach(() => {
    restoreStderr();
    delete process.env.SQUADRANT_DEBUG_SEND;
  });

  it("is silent and adds no extra read-screen when the flag is unset", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("❯ ▌");
      return "";
    });
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done");
    // No send-debug line emitted
    expect(stderrWrites.some((w) => w.includes("send-debug"))).toBe(false);
  });

  it("logs a 'submitted' frame and never re-sends when the box is empty after Enter", async () => {
    process.env.SQUADRANT_DEBUG_SEND = "1";
    // Box empty before AND after — a clean submit.
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("❯ ▌");
      return "";
    });
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done");

    // Exactly ONE payload send + ONE Enter — the read-back never re-submits.
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.filter((a) => a[0] === "send" && a.includes("crew done"))).toHaveLength(1);
    expect(calls.filter((a) => a.includes("send-key") && a.includes("Enter"))).toHaveLength(1);

    const debugLine = stderrWrites.find((w) => w.includes("send-debug"));
    expect(debugLine).toBeDefined();
    const frame = JSON.parse(debugLine!.replace(/^\[squadrant\] send-debug /, "").trim());
    expect(frame.surface).toBe("surface:8");
    expect(frame.payload).toBe("crew done");
    expect(frame.verdict).toBe("submitted");
  });

  // #1087: a stranded submit (Enter landed as a newline) is no longer just logged — the
  // chokepoint re-issues ONLY the Enter, and reports non-delivery if it never confirms.
});

describe("sendToSurface confirmed submit (#1087)", () => {
  const driver = createCmuxDriver();
  const pane = { workspaceId: "workspace:3", surfaceId: "surface:8" };
  const PAYLOAD = "/compact keep the plan";

  beforeEach(() => { execFileMock.mockReset(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  // The first `strandedEnters` Enters land as a newline: the box keeps the payload.
  function strandedBox(strandedEnters: number) {
    let box = "";
    let enters = 0;
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen(`\u276F ${box || "\u258C"}`);
      if (args[0] === "send") box = args[args.length - 1];
      if (args.includes("send-key") && args.includes("Enter")) box = ++enters > strandedEnters ? "" : box;
      return "";
    });
  }
  const run = async () => {
    const outcome = driver.sendToSurface(pane, PAYLOAD, { agent: "claude" }).then(() => null, (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    return outcome;
  };
  const calls = () => execFileMock.mock.calls.map(argvOf);

  it("Enter stranded in the box → re-issues ONLY the Enter, then confirms", async () => {
    strandedBox(1);
    expect(await run()).toBeNull();
    expect(calls().filter((a) => a[0] === "send")).toHaveLength(1);
    expect(calls().filter((a) => a.includes("send-key") && a.includes("Enter"))).toHaveLength(2);
  });

  // The #745 race: a short message is pasted AND submitted before settle ever sees the draft.
  // The box is empty, the screen moved — that is a delivery, never "unconfirmed" (which would
  // make the mailbox re-send, or the compact type /compact a second time).
  const AFTER = makeTestScreen("\u276F \u258C", "\u23FA ok");

  it("submitted before settle saw the draft (empty box, screen moved) → delivered, one paste, no SubmitUnconfirmed", async () => {
    const paste = vi.fn(async () => {});
    const key = vi.fn(async () => {});
    let reads = 0;
    const runtime = {
      readPaneScreen: async () => (reads++ === 0 ? makeTestScreen("\u276F \u258C") : AFTER),
      pasteToPane: paste,
      sendKeyToPane: key,
    };
    const out = submitAndConfirm(runtime, pane, PAYLOAD, makeTestScreen("\u276F \u258C"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await out).toEqual({ delivered: true });
    expect(paste).toHaveBeenCalledTimes(1);
  });

  it("the LAST Enter is verified: it may be the one that submits → delivered", async () => {
    const STUCK = makeTestScreen(`\u276F ${PAYLOAD}`);
    const enters = { n: 0 };
    const runtime = {
      // box holds the text until the 5th Enter (1 initial + 4 retries) lands
      readPaneScreen: async () => (enters.n >= 5 ? AFTER : STUCK),
      pasteToPane: async () => {},
      sendKeyToPane: async () => { enters.n++; },
    };
    const out = submitAndConfirm(runtime, pane, PAYLOAD, makeTestScreen("\u276F \u258C"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await out).toEqual({ delivered: true });
  });

  it("a lost paste is NOT a delivery just because the status line ticked (transcript unchanged)", async () => {
    const mk = (tick: string) => makeTestScreen("\u276F \u258C").replace("52.0%", tick);
    let n = 0;
    const runtime = {
      readPaneScreen: async () => mk(`${53 + n++}.0%`),
      pasteToPane: async () => {},
      sendKeyToPane: async () => {},
    };
    const out = submitAndConfirm(runtime, pane, PAYLOAD, mk("52.0%"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await out).toEqual({ delivered: false });
  });

  it("sendToSurface (mailbox + compact path) resolves, exactly one paste, when the submit landed before settle", async () => {
    const saved = paneSim.screen;
    paneSim.screen = () => AFTER; // the draft never renders; the box is already empty and the screen moved
    try {
      let entered = false;
      execFileMock.mockImplementation((_bin: string, args: string[]) => {
        if (args.includes("send-key") && args.includes("Enter")) entered = true;
        return args.includes("read-screen") ? (entered ? AFTER : makeTestScreen("\u276F \u258C")) : "";
      });
      expect(await run()).toBeNull();
      expect(calls().filter((a) => a[0] === "send")).toHaveLength(1);
    } finally { paneSim.screen = saved; }
  });

  it("never confirmed → SubmitUnconfirmed (not reported as sent), payload pasted exactly once", async () => {
    strandedBox(Infinity);
    expect(await run()).toBeInstanceOf(SubmitUnconfirmed);
    expect(calls().filter((a) => a[0] === "send")).toHaveLength(1);
    expect(calls().filter((a) => a.includes("send-key") && a.includes("Enter")).length).toBeGreaterThan(1);
  });
});

describe("classifySendOutcome (#339 verdict)", () => {
  it("returns 'submitted' for an empty post-send box", () => {
    expect(classifySendOutcome("crew done", "")).toBe("submitted");
  });
  it("returns 'stuck' when the box still holds the payload", () => {
    expect(classifySendOutcome("crew done", "crew done")).toBe("stuck");
  });
  it("returns 'box-gone' when the box is not visible (null)", () => {
    expect(classifySendOutcome("crew done", null)).toBe("box-gone");
  });
  it("returns 'unknown' for unrelated box content", () => {
    expect(classifySendOutcome("crew done", "a fresh draft")).toBe("unknown");
  });
});

describe("parseDraftFromScreen", () => {
  it("returns null for empty screen (input box not confirmed visible — defer)", () => {
    expect(parseDraftFromScreen("")).toBeNull();
  });

  it("returns null when screen has no HR boundaries (overlay/unknown — must defer, not deliver)", () => {
    // No long ─ HR lines → cannot confirm input box → null signals DEFER (#268)
    const screen = "Claude Code\nsome transcript\n> looks like input but no HR box";
    expect(parseDraftFromScreen(screen)).toBeNull();
  });

  it("returns empty string when input box is empty (cursor only)", () => {
    const screen = makeTestScreen("❯ ▌");
    expect(parseDraftFromScreen(screen)).toBe("");
  });

  // (i) Happy path: real draft between HR rules above the status bar
  it("extracts draft from plain ‘❯ text’ input line between HR boundaries", () => {
    const screen = makeTestScreen("❯ my draft here", "Some history");
    expect(parseDraftFromScreen(screen)).toBe("my draft here");
  });

  it("extracts draft from plain ‘> text’ input line between HR boundaries", () => {
    const screen = makeTestScreen("> hello this is my draft", "Some history");
    expect(parseDraftFromScreen(screen)).toBe("hello this is my draft");
  });

  // (ii) Box-drawing content variant: │ ❯ text │ line inside the HR-bounded input box
  it("extracts draft from box-drawing input line between HR boundaries", () => {
    const screen = makeTestScreen("│ > my draft message  │");
    expect(parseDraftFromScreen(screen)).toBe("my draft message");
  });

  it("extracts draft from real Claude Code box-drawing prompt between HR boundaries", () => {
    const screen = makeTestScreen("│ ❯ my real draft message │");
    expect(parseDraftFromScreen(screen)).toBe("my real draft message");
  });

  // (iii) Regression: transcript above the top HR has ‘> sent message’ lines — must be ignored
  it("returns '' when input box is empty but transcript above contains sent '> ' lines", () => {
    const screen = makeTestScreen("❯ ", "> this is a sent message in the transcript");
    expect(parseDraftFromScreen(screen)).toBe("");
  });

  it("ignores transcript '> ' lines above the top HR, returns actual draft from input box", () => {
    const screen = makeTestScreen(
      "│ > actual draft       │",
      "> old prompt from history",
      "response text",
      "more history",
    );
    expect(parseDraftFromScreen(screen)).toBe("actual draft");
  });

  it("returns empty string when no prompt glyph inside the input box", () => {
    const screen = makeTestScreen("   thinking...   ", "   Claude Code   ");
    expect(parseDraftFromScreen(screen)).toBe("");
  });

  // Real Claude Code prompt uses ❯ (U+276F) + non-breaking space (U+00A0)
  it("extracts draft from real Claude Code prompt (❯ + non-breaking space)", () => {
    const screen = makeTestScreen("❯ hello draft text", "Some history");
    expect(parseDraftFromScreen(screen)).toBe("hello draft text");
  });

  it("returns empty string when real prompt has only cursor indicator (❯ ▌)", () => {
    const screen = makeTestScreen("│ ❯ ▌  │");
    expect(parseDraftFromScreen(screen)).toBe("");
  });

  // Regression fixture: real captain screen captured during the #258 bug.
  // Input box was empty (❯ with no text) but the transcript contained a sent
  // ❯ message — parseDraftFromScreen must return "" not the sent message.
  it("returns '' for real fixture: empty input box with sent ❯ lines in transcript (regression #258)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/258-parse-bug-fixture.txt"),
      "utf-8",
    );
    expect(parseDraftFromScreen(fixture)).toBe("");
  });

  // #268: overlay/menu/scrolled screen — HR boundaries absent → input box NOT confirmed.
  // Must return null (not "") so the delivery gate knows to defer, never keystroke into unknown UI.
  it("returns null when screen has no HR boundaries (overlay / menu / scrolled-away input box)", () => {
    // No ─{10,} HR lines → topHR stays -1 → box not confirmed visible
    const overlayScreen = [
      " ╔══════════════════════════════════════╗",
      " ║  /model                              ║",
      " ║  ❯ claude-opus-4-8   (Powerful)      ║",
      " ║    claude-sonnet-4-6 (Fast)          ║",
      " ║  [Enter] Select  [Esc] Cancel        ║",
      " ╚══════════════════════════════════════╝",
      "   Model: Opus 4.8  Ctx Used: 31%",
    ].join("\n");
    expect(parseDraftFromScreen(overlayScreen)).toBeNull();
  });

  it("returns null for empty screen (input box not confirmed visible)", () => {
    expect(parseDraftFromScreen("")).toBeNull();
  });

  // Regression fixture: real overlay screen captured for #268.
  it("returns null for real overlay fixture (regression #268)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/268-overlay-fixture.txt"),
      "utf-8",
    );
    expect(parseDraftFromScreen(fixture)).toBeNull();
  });

  // #294: Claude Code ghost-suggestion placeholder must be treated as empty.
  // "Press up to edit queued messages" is a CC UI hint, NOT user-typed content.
  // Captured from a live captain in Working state: ❯ + U+00A0 NBSP + ghost text, no cursor block.
  it("returns '' for CC ghost 'Press up to edit queued messages' (Working state, no cursor — #294)", () => {
    // U+276F ❯, U+00A0 NBSP, then the placeholder text CC shows when there are queued messages
    const screen = makeTestScreen("❯\xa0Press up to edit queued messages");
    expect(parseDraftFromScreen(screen)).toBe("");
  });

  // #294: idle-state variant — cursor block appears at position 0 BEFORE the ghost text.
  // Leading ▌ means cursor is at the start, so nothing has actually been typed.
  it("returns '' when cursor block precedes ghost text in idle state (leading cursor = empty — #294)", () => {
    const screen = makeTestScreen("❯\xa0▌Press up to edit queued messages");
    expect(parseDraftFromScreen(screen)).toBe("");
  });

  // Regression guard (#258): real typed draft must still return its text after #294 fix.
  it("still returns real draft text after #294 fix (regression guard for #258)", () => {
    const screen = makeTestScreen("❯\xa0hello world");
    expect(parseDraftFromScreen(screen)).toBe("hello world");
  });

  // Captain follow-up on #297: if user types "hello world" then presses Ctrl-A/Home to move
  // the cursor to the start, does cmux read-screen render "❯\xa0▌hello world" (leading ▌)?
  // Verified: CC uses native ANSI cursor positioning, NOT a ▌ glyph — cursor-at-position-0
  // on an idle CC session captures as ❯\xa0 (0xe2 0x9d 0xaf 0xc2 0xa0, no 0xe2 0x96 0x8c).
  // cmux read-screen output is ❯\xa0hello world regardless of cursor position.
  // Heuristic #1 (/^[▌█]/ skip) is therefore unreachable for real typed drafts — no clobber.
  it("returns real draft when cursor is at start of typed text (no leading ▌ in CC output — #297)", () => {
    // This is exactly what cmux read-screen yields after: type "hello world", press Ctrl-A.
    const screen = makeTestScreen("❯\xa0hello world");
    expect(parseDraftFromScreen(screen)).toBe("hello world");
  });

  // Regression fixture: real ghost screen captured from live captain during #294.
  // Input box between HR boundaries contains ❯\xa0<ghost> — must return "".
  it("returns '' for real ghost-placeholder fixture (regression #294)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/294-ghost-placeholder-fixture.txt"),
      "utf-8",
    );
    expect(parseDraftFromScreen(fixture)).toBe("");
  });

  // #579: Claude Code also renders FREE-FORM suggested-next-prompt ghost text
  // (not the "Press ... to ..." UI-hint shape #294 catches). Two real captures:
  // "signal done and let the captain merge" and "go ahead and start on #562 now",
  // both observed the instant a crew's turn ended, neither typed by anyone.
  // parseDraftFromScreen has ONE content-regex ghost filter (#294's shape) and
  // these do NOT match it, so they fall through and come back as literal draft
  // text — this is the documented trap, not a bug in parseDraftFromScreen itself:
  // safety for THIS class lives downstream in the structural backspace-invariance
  // probe (classifyDraftLiveness), not in enumerating ghost content here. See the
  // "sendToSurface #579 free-form ghost" describe block below for the safety net.
  it("does NOT filter a free-form suggested-prompt ghost — returns it as literal draft text (#579 trap, by design — safety is downstream)", () => {
    const screen = makeTestScreen("❯ signal done and let the captain merge");
    expect(parseDraftFromScreen(screen)).toBe("signal done and let the captain merge");
  });

  it("does NOT filter a second free-form suggested-prompt ghost shape either (#579 — proves the gap isn't a single enumerable string)", () => {
    const screen = makeTestScreen("❯ go ahead and start on #562 now");
    expect(parseDraftFromScreen(screen)).toBe("go ahead and start on #562 now");
  });

  it("returns the real fixture-1 free-form ghost as literal draft text (#579 captured evidence)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/579-freeform-ghost-fixture-1.txt"),
      "utf-8",
    );
    expect(parseDraftFromScreen(fixture)).toBe("signal done and let the captain merge");
  });

  it("returns the real fixture-2 free-form ghost as literal draft text (#579 captured evidence)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/579-freeform-ghost-fixture-2.txt"),
      "utf-8",
    );
    expect(parseDraftFromScreen(fixture)).toBe("go ahead and start on #562 now");
  });
});

// #484: AskUserQuestion / permission-approval SELECTION modals draw their own
// pair of ── HR borders around a numbered option list, and highlight the
// selected option with the same ❯ glyph as the genuine CC input box. A real
// captured frame (docs/reports/484-askuserquestion-fixture.txt) confirms
// parseDraftFromScreen returns the highlighted option's label ("1. Red") —
// NOT null and NOT "" — so hasCCInputBox (which only checks for *any* ❯/>
// between the HRs) cannot tell the modal apart from a genuine draft-bearing
// input box. hasModalOptionList is the positive modal detector: CC renders
// every selectable option (AskUserQuestion AND the Bash-approval picker) as
// a "N. Label" line, which a real typed draft or ghost/hint placeholder
// never does.
describe("hasModalOptionList (#484 AskUserQuestion / permission-picker detector)", () => {
  it("returns true for a real captured AskUserQuestion modal frame (regression #484)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-askuserquestion-fixture.txt"),
      "utf-8",
    );
    expect(hasModalOptionList(fixture)).toBe(true);
  });

  it("returns false for a real captured permission-approval frame (only one HR — already deferred via the #268 null gate)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-permission-fixture.txt"),
      "utf-8",
    );
    expect(hasModalOptionList(fixture)).toBe(false);
  });

  it("returns false for a real captured genuine idle empty input box", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-idle-fixture.txt"),
      "utf-8",
    );
    expect(hasModalOptionList(fixture)).toBe(false);
  });

  it("returns false for a genuine typed draft (regression guard for #258)", () => {
    const screen = makeTestScreen("❯ my draft here", "Some history");
    expect(hasModalOptionList(screen)).toBe(false);
  });

  it("returns false when HR boundaries are absent (overlay/scrolled — regression guard for #268)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/268-overlay-fixture.txt"),
      "utf-8",
    );
    expect(hasModalOptionList(fixture)).toBe(false);
  });

  it("returns false for ghost/hint placeholder text (regression guard for #294 ghost-defer)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/294-ghost-placeholder-fixture.txt"),
      "utf-8",
    );
    expect(hasModalOptionList(fixture)).toBe(false);
  });
});

// #592: `crew answer` needs the modal's rendered option list, not just a
// boolean. parseModalOptions reuses hasModalOptionList's HR-boundary
// detection, so it inherits the same "which screens count as a modal" rules
// exercised above — these tests focus on what gets extracted once a modal IS
// detected.
describe("parseModalOptions (#592 crew answer option-list parser)", () => {
  it("parses the real captured AskUserQuestion modal frame into structured options", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-askuserquestion-fixture.txt"),
      "utf-8",
    );
    const options = parseModalOptions(fixture);
    expect(options).toEqual([
      { index: 1, label: "Red", highlighted: true },
      { index: 2, label: "Blue", highlighted: false },
      { index: 3, label: "Green", highlighted: false },
      { index: 4, label: "Type something.", highlighted: false },
    ]);
  });

  it("returns null for a real captured permission-approval frame (only one HR — not detected as a modal)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-permission-fixture.txt"),
      "utf-8",
    );
    expect(parseModalOptions(fixture)).toBeNull();
  });

  it("returns null for a real captured genuine idle empty input box", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-idle-fixture.txt"),
      "utf-8",
    );
    expect(parseModalOptions(fixture)).toBeNull();
  });

  it("returns null for a genuine typed draft (no numbered option lines)", () => {
    const screen = makeTestScreen("❯ my draft here", "Some history");
    expect(parseModalOptions(screen)).toBeNull();
  });

  it("returns null when HR boundaries are absent (overlay/scrolled)", () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/268-overlay-fixture.txt"),
      "utf-8",
    );
    expect(parseModalOptions(fixture)).toBeNull();
  });

  it("moves the highlighted row when a second option is selected", () => {
    const screen = [
      "──────────────────────────────",
      "  1. Red",
      "❯ 2. Blue",
      "  3. Green",
      "──────────────────────────────",
    ].join("\n");
    expect(parseModalOptions(screen)).toEqual([
      { index: 1, label: "Red", highlighted: false },
      { index: 2, label: "Blue", highlighted: true },
      { index: 3, label: "Green", highlighted: false },
    ]);
  });
});

// #856: opencode renders its permission prompt as a left-bordered panel with a
// single footer row of space-separated option labels and a ⇆/enter hint bar,
// NOT claude's numbered ❯ list. cmux read-screen captures plain text (no ANSI),
// so the selected option's background-colour highlight is invisible — opencode
// always starts on the first option (keys[0]), which is the honest default.
describe("parseModal / parseOpencodePermissionOptions (#856 opencode permission dialog)", () => {
  const fixture = () =>
    readFileSync(join(process.cwd(), "docs/reports/856-opencode-permission-fixture.txt"), "utf-8");

  it("parses the captured opencode permission dialog into the three option labels", () => {
    expect(parseOpencodePermissionOptions(fixture())).toEqual([
      { index: 1, label: "Allow once", highlighted: true },
      { index: 2, label: "Allow always", highlighted: false },
      { index: 3, label: "Reject", highlighted: false },
    ]);
  });

  it("returns null without the `Permission required` header (footer shape alone is not enough)", () => {
    const screen = "┃   Allow once   Allow always   Reject        ctrl+f fullscreen  ⇆ select  enter confirm";
    expect(parseOpencodePermissionOptions(screen)).toBeNull();
  });

  it("handles a dialog with no fullscreen hint on the option row", () => {
    const screen = ["┃ △ Permission required", "┃   Allow once   Allow always   Reject   ⇆ select  enter confirm"].join("\n");
    expect(parseOpencodePermissionOptions(screen)).toEqual([
      { index: 1, label: "Allow once", highlighted: true },
      { index: 2, label: "Allow always", highlighted: false },
      { index: 3, label: "Reject", highlighted: false },
    ]);
  });

  it("parseModal returns axis 'horizontal' for the opencode dialog", () => {
    expect(parseModal(fixture())).toEqual({
      axis: "horizontal",
      options: [
        { index: 1, label: "Allow once", highlighted: true },
        { index: 2, label: "Allow always", highlighted: false },
        { index: 3, label: "Reject", highlighted: false },
      ],
    });
  });

  it("parseModal returns axis 'vertical' for the claude AskUserQuestion modal", () => {
    const claude = readFileSync(join(process.cwd(), "docs/reports/484-askuserquestion-fixture.txt"), "utf-8");
    expect(parseModal(claude)).toEqual({
      axis: "vertical",
      options: [
        { index: 1, label: "Red", highlighted: true },
        { index: 2, label: "Blue", highlighted: false },
        { index: 3, label: "Green", highlighted: false },
        { index: 4, label: "Type something.", highlighted: false },
      ],
    });
  });

  it("parseModal returns null when neither shape is present", () => {
    const idle = readFileSync(join(process.cwd(), "docs/reports/484-idle-fixture.txt"), "utf-8");
    expect(parseModal(idle)).toBeNull();
  });
});

// #484: the DANGEROUS path is the #302 stable-content probe escalation. Once a
// mailbox entry has been stable (same non-null draft) across stableProbePolls
// polls, captain-delivery.ts retries with probe:true. The probe's backspace
// classifier treats "backspace is a no-op on both raw and trimmed content" as
// proof of a non-editable ghost/hint placeholder → safe to deliver. But
// backspace is ALSO a no-op against a selection modal (it isn't a text field
// at all) — without the #484 guard, the probe would misclassify the modal as
// a ghost and call deliver(), typing the crew message + Enter into the
// picker and auto-confirming whichever option happens to be highlighted.
describe("sendToSurface #484 modal/permission-picker deferral", () => {
  const driver = createCmuxDriver();

  beforeEach(() => {
    execFileMock.mockReset();
  });

  it("defers on a real captured AskUserQuestion modal frame, never types or presses Enter (non-probe path)", async () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-askuserquestion-fixture.txt"),
      "utf-8",
    );
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return fixture;
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a[0] === "send")).toBe(false);
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(false);
  });

  it("defers on a real captured AskUserQuestion modal frame even when probe-escalated (stable-content path) — never sends backspace, never delivers [#484 regression]", async () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-askuserquestion-fixture.txt"),
      "utf-8",
    );
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return fixture;
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    // The modal guard must trip BEFORE the probe ever sends a backspace.
    expect(calls.some((a) => a.includes("send-key") && a.includes("backspace"))).toBe(false);
    expect(calls.some((a) => a[0] === "send")).toBe(false);
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(false);
  });

  it("still defers on a real captured permission-approval frame (regression guard, already-safe via the #268 null gate)", async () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-permission-fixture.txt"),
      "utf-8",
    );
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return fixture;
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a[0] === "send")).toBe(false);
  });

  it("still delivers on a real captured genuine idle empty input box (regression guard)", async () => {
    const fixture = readFileSync(
      join(process.cwd(), "docs/reports/484-idle-fixture.txt"),
      "utf-8",
    );
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return fixture;
      return "";
    });
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done");
    const calls = execFileMock.mock.calls.map(argvOf);
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(true);
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(true);
  });
});

describe("sanitizeForCmuxSend", () => {
  it("collapses real newline bytes to single space", () => {
    expect(sanitizeForCmuxSend("line one\nline two")).toBe("line one line two");
  });

  it("collapses real CRLF to single space", () => {
    expect(sanitizeForCmuxSend("line one\r\nline two")).toBe("line one line two");
  });

  it("collapses real tab to single space", () => {
    expect(sanitizeForCmuxSend("col1\tcol2")).toBe("col1 col2");
  });

  it("collapses literal backslash-n escape to single space", () => {
    expect(sanitizeForCmuxSend("line one\\nline two")).toBe("line one line two");
  });

  it("collapses literal backslash-r escape to single space", () => {
    expect(sanitizeForCmuxSend("line one\\rline two")).toBe("line one line two");
  });

  it("collapses literal backslash-t escape to single space", () => {
    expect(sanitizeForCmuxSend("col1\\tcol2")).toBe("col1 col2");
  });

  it("handles mixed escapes and real whitespace", () => {
    expect(sanitizeForCmuxSend("a\\nb\\nc\r\nd\te")).toBe("a b c d e");
  });

  it("collapses multiple consecutive spaces from collapsed whitespace", () => {
    expect(sanitizeForCmuxSend("a\n\n\nb")).toBe("a b");
  });

  it("trims leading/trailing whitespace", () => {
    expect(sanitizeForCmuxSend("\n  hello world\n  ")).toBe("hello world");
  });

  it("preserves normal text without whitespace", () => {
    expect(sanitizeForCmuxSend("hello world")).toBe("hello world");
  });

  it("handles empty string", () => {
    expect(sanitizeForCmuxSend("")).toBe("");
  });

  // #775: spawn env values are ANSI-C quoted, and a value may need an embedded
  // newline (ANTHROPIC_CUSTOM_HEADERS is newline-separated). The `\n` escape form
  // is destroyed by the rule above, so callers must emit `\x0a` — which this
  // sanitizer must leave byte-for-byte intact or the header silently vanishes.
  it("leaves an ANSI-C \\x escape for an embedded newline intact (#775)", () => {
    const line = "ANTHROPIC_CUSTOM_HEADERS=$'a: 1\\x0ab: 2'";
    expect(sanitizeForCmuxSend(line)).toBe(line);
  });
});

// #258 Approach B: deliver-only-when-empty. No 250ms stability double-read.
// Draft present → DeferDelivery (caller retries next poll until input is empty).
// Draft absent → deliver directly (nothing to protect, no backspaces).
// Draft + force → backspace clear, deliver, restore (walk-away last-resort).
describe("sendToSurface Approach B (#258 deliver-when-empty)", () => {
  const driver = createCmuxDriver();

  beforeEach(() => {
    execFileMock.mockReset();
  });

  it("non-empty draft, not forced → throws DeferDelivery immediately without sending", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("❯ hello draft text");
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const cmds = execFileMock.mock.calls.map(cmdOf);
    // Must not have attempted any send after the defer decision
    expect(cmds.filter((c) => c.startsWith("send ") && !c.startsWith("send-key"))).toHaveLength(0);
    expect(cmds.filter((c) => c.includes("Enter"))).toHaveLength(0);
  });

  it("empty input → delivers directly (no backspace, no restore)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("\u276F \u258C");
      return "";
    });
    await driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done");
    const calls = execFileMock.mock.calls.map(argvOf);
    // No backspaces — nothing to clear
    expect(calls.every((a) => !a.includes("backspace"))).toBe(true);
    // Message delivered then Enter
    const msgIdx = calls.findIndex((a) => a[0] === "send" && a.includes("crew done"));
    const enterIdx = calls.findIndex((a, i) => i > msgIdx && a.includes("send-key") && a.includes("Enter"));
    expect(msgIdx, "message send").toBeGreaterThanOrEqual(0);
    expect(enterIdx, "Enter after message").toBeGreaterThan(msgIdx);
    // No restore send after Enter
    const afterEnter = calls.slice(enterIdx + 1);
    expect(afterEnter.filter((a) => a[0] === "send")).toHaveLength(0);
  });

  // #268: overlay / unknown screen → input box NOT positively confirmed → must defer,
  // never keystroke into an overlay or scrolled-away surface.
  it("throws DeferDelivery when read-screen returns a screen with no input-box boundaries (overlay/menu)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) {
        // No ─{10,} HR lines → parseDraftFromScreen returns null → must defer
        return [
          " ╔══════════════════════════════════════╗",
          " ║  /model                              ║",
          " ║  ❯ claude-opus-4-8   (Powerful)      ║",
          " ║    claude-sonnet-4-6 (Fast)          ║",
          " ║  [Enter] Select  [Esc] Cancel        ║",
          " ╚══════════════════════════════════════╝",
        ].join("\n");
      }
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).rejects.toBeInstanceOf(DeferDelivery);
    // Must not have sent anything into the overlay
    const cmds = execFileMock.mock.calls.map(cmdOf);
    expect(cmds.filter((c) => c.startsWith("send ") && !c.startsWith("send-key"))).toHaveLength(0);
  });

  // #294: ghost placeholder must NOT trigger DeferDelivery — deliver immediately.
  it("delivers immediately when input shows CC ghost placeholder (no DeferDelivery — #294)", async () => {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen("❯\xa0Press up to edit queued messages");
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done"),
    ).resolves.toBeUndefined();
    const calls = execFileMock.mock.calls.map(argvOf);
    const msgIdx = calls.findIndex((a) => a[0] === "send" && a.includes("crew done"));
    expect(msgIdx, "message was delivered").toBeGreaterThanOrEqual(0);
    // No backspaces — ghost is not real content
    expect(calls.every((a) => !a.includes("backspace"))).toBe(true);
  });

  // #302: a real walk-away draft under {probe:true} is detected by the
  // last-char-removal signature → restore + defer; it is NEVER force-delivered
  // (the old backspace×N clear + re-paste, which materialized ghosts, is gone).
  it("real walk-away draft + probe=true → one backspace, restore one char, defers (never force-clobbers)", async () => {
    const DRAFT = "my walk-away draft";
    let box = DRAFT;
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("read-screen")) return makeTestScreen(`❯ ${box}`);
      if (args.includes("send-key") && args.includes("backspace")) { box = box.slice(0, -1); return ""; }
      return "";
    });
    await expect(
      driver.sendToSurface({ workspaceId: "workspace:3", surfaceId: "surface:8" }, "crew done", { probe: true }),
    ).rejects.toBeInstanceOf(DeferDelivery);
    const calls = execFileMock.mock.calls.map(argvOf);
    // Exactly ONE backspace (the probe), not draft.length+2
    expect(calls.filter((a) => a.includes("send-key") && a.includes("backspace"))).toHaveLength(1);
    // Message NOT delivered, full draft NEVER re-pasted, no Enter submitted
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes("crew done")))).toBe(false);
    expect(calls.some((a) => a[0] === "send" && a.some((s: string) => s.includes(DRAFT)))).toBe(false);
    expect(calls.some((a) => a.includes("send-key") && a.includes("Enter"))).toBe(false);
  });
});

// #292: deterministic startup-prompt delivery needs to tell three surface states
// apart so launch can wait out cold init, send when ready, and never re-send into
// a working session. The signals are grounded in real read-screen captures:
//   loading — splash/cold-init: none of the persistent CC bottom-status chrome yet
//   idle    — TUI up, input box accepting keystrokes (⏵⏵ / Ctx Used / for shortcuts)
//   working — a live turn: token-down-counter "↓ Nk tokens" and/or "esc to interrupt"
describe("classifyStartupSurface (#292 startup-readiness classifier)", () => {
  // Real CC working spinner line (see docs/reports/258-parse-bug-fixture.txt).
  const WORKING_STATUS = [
    "✢ Cerebrating… (1m 4s · ↓ 4.3k tokens)",
    HR,
    "❯ ",
    HR,
    "   Model: Opus 4.8  Ctx Used: 52.0%",
    "  ⏵⏵ auto mode on · 1 shell",
  ].join("\n");

  it("returns 'loading' for an empty screen", () => {
    expect(classifyStartupSurface("")).toBe("loading");
  });

  it("returns 'loading' for a cold-init splash with no CC status chrome", () => {
    const splash = ["", " ✻ Welcome to Claude Code", "   Loading…", ""].join("\n");
    expect(classifyStartupSurface(splash)).toBe("loading");
  });

  it("returns 'idle' once the CC bottom-status chrome is present and no turn is running", () => {
    // makeTestScreen renders the real idle layout: HR-boxed empty ❯ + status block.
    expect(classifyStartupSurface(makeTestScreen("❯ "))).toBe("idle");
  });

  it("returns 'working' when the live token-down-counter is on screen", () => {
    expect(classifyStartupSurface(WORKING_STATUS)).toBe("working");
  });

  it("returns 'working' when 'esc to interrupt' is shown", () => {
    const screen = makeTestScreen("❯ ", "Working… (3s · esc to interrupt)");
    expect(classifyStartupSurface(screen)).toBe("working");
  });

  it("prefers 'working' over 'idle' when both chrome and a live turn are present", () => {
    // The 258 fixture shape: idle-looking input box but an active spinner above.
    expect(classifyStartupSurface(WORKING_STATUS)).toBe("working");
  });
});

// #258 probe false-negative cases — RED tests (Step-1: assert DESIRED behavior
// which FAILS against the current slice(0,-1) logic).
//
// The current classifier misses two false-negative triggers and would fall
// through to deliver() — clobbering a real in-progress user draft:
//
//  1. trailing-space: readInputBoxRaw trims trailing whitespace, so a draft
//     ending in " " produces before="hello" AFTER the trim. Backspace removes
//     the space from the terminal; box now reads "hello" too → after="hello".
//     before === after (looks invariant), NOT before.slice(0,-1) → 'no-draft'
//     → deliver → CLOBBER.
//
//  2. trailing emoji (wide/surrogate-pair char): backspace removes one grapheme
//     ("😀" = U+1F600 = 😀); after="hello " trimmed to "hello".
//     before.slice(0,-1) removes only the low surrogate (\uDE00), yielding
//     "hello \uD83D" (broken) ≠ "hello" → 'no-draft' → deliver → CLOBBER.
//
// These tests FAIL on the current Step-1 classifier (it returns 'no-draft' for
// both). They become GREEN in Step-2 after the fix.
describe("classifyDraftLiveness (#258 probe false-negative detection)", () => {
  it("returns 'real-draft' for ASCII draft that is 1 char shorter (sanity: positive detection still works)", () => {
    // "hello world" → backspace removes 'd' → "hello worl"
    expect(classifyDraftLiveness("hello world", "hello worl")).toBe("real-draft");
  });

  it("trailing-space: before='hello', after='hello' → 'inconclusive' (should NOT be no-draft)", () => {
    // User typed "hello " — readInputBoxRaw trims → before="hello".
    // Backspace removes the space from the terminal box: renders "hello" → after="hello".
    // Current logic: after !== before.slice(0,-1) ("hell") → 'no-draft' → delivers → CLOBBER.
    // Desired: 'inconclusive' — ambiguous between ghost-invariant and trailing-space draft;
    // MUST defer rather than risk clobbering the human's real content.
    expect(classifyDraftLiveness("hello", "hello")).toBe("inconclusive");
  });

  it("trailing emoji (surrogate pair): before='hello \\uD83D\\uDE00', after='hello' → 'real-draft'", () => {
    // User typed "hello 😀" (U+1F600 = surrogate pair 😀).
    // readInputBoxRaw: before="hello 😀" (no trailing whitespace to trim).
    // Backspace removes the 😀 grapheme; terminal now shows "hello " → trimmed → after="hello".
    // Current logic: before.slice(0,-1) = "hello \uD83D" (broken surrogate) ≠ "hello" → 'no-draft' → CLOBBER.
    // Desired: 'real-draft' (grapheme-aware detection: drop last grapheme "😀" → "hello " → trim → "hello").
    expect(classifyDraftLiveness("hello 😀", "hello")).toBe("real-draft");
  });
});

// #599 Phase A: showDiff's `source` opt selects which cmux diff flags are
// emitted. 'branch' (default/omitted) is the existing #596 behavior;
// 'staged'/'unstaged' open the crew's uncommitted working-tree changes and
// drop --base/--last-turn, which have no meaning for those sources.
describe("showDiff source mapping (#599)", () => {
  const driver = createCmuxDriver();

  beforeEach(() => {
    execFileMock.mockReset();
    execFileMock.mockImplementation(() => "");
  });

  it("defaults to --branch --base when source is omitted (#596 back-compat)", async () => {
    await driver.showDiff!({ workspaceId: "workspace:1", cwd: "/repo", base: "develop" });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).toEqual(
      expect.arrayContaining(["diff", "--branch", "--base", "develop", "--cwd", "/repo", "--workspace", "workspace:1"]),
    );
    expect(args).not.toContain("--staged");
    expect(args).not.toContain("--unstaged");
  });

  it("source: 'staged' emits --staged and omits --branch/--base", async () => {
    await driver.showDiff!({ workspaceId: "workspace:1", cwd: "/repo", base: "develop", source: "staged" });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).toContain("--staged");
    expect(args).not.toContain("--branch");
    expect(args).not.toContain("--base");
  });

  it("source: 'unstaged' emits --unstaged and omits --branch/--base", async () => {
    await driver.showDiff!({ workspaceId: "workspace:1", cwd: "/repo", base: "develop", source: "unstaged" });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).toContain("--unstaged");
    expect(args).not.toContain("--branch");
    expect(args).not.toContain("--base");
  });

  it("--last-turn is dropped for staged/unstaged sources (meaningless there)", async () => {
    await driver.showDiff!({ workspaceId: "workspace:1", cwd: "/repo", base: "develop", source: "staged", lastTurn: true });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).not.toContain("--last-turn");
  });

  it("--last-turn still applies to the default branch source", async () => {
    await driver.showDiff!({ workspaceId: "workspace:1", cwd: "/repo", base: "develop", lastTurn: true });
    const args = argvOf(execFileMock.mock.calls[0]);
    expect(args).toContain("--last-turn");
  });
});

describe("classifyOpencodeStartupSurface (#786/#789)", () => {
  // Real cold-start screen (opencode 1.18.31, empty session): the input box is
  // up with its persistent placeholder and the footer is rendered. Verified live
  // 2026-09-17 — a prompt typed the moment this rendered was accepted and created
  // a session (docs/specs/2026-09-17-…-design.md §2 test 13).
  const COLD_READY = [
    "  ┃                                                                          ┃",
    '  ┃  Ask anything… "Fix broken tests"                                        ┃',
    "  ┃                                                                          ┃",
    "  ┃  Build · DeepSeek V4.1 Flash OpenCode Go                                 ",
    "  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
    "  tab agents  ctrl+p commands",
  ].join("\n");
  // Real warm-resume screen (session with a transcript): the placeholder is NOT
  // rendered, but the TUI is idle and the footer is. Verified live: the footer
  // renders at the same moment the placeholder does on a cold start.
  const WARM_READY = [
    "     ▣  Build · DeepSeek V4.1 Flash · 1m 32s",
    "  ┃",
    "  ┃  Build · DeepSeek V4.1 Flash OpenCode Go · high     ~/me/squadrant:develop",
    "  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
    "   /Users/q3labsadmin/me/squadrant   513.3K (51%) · $7.41  ctrl+p commands    • OpenCode 1.18.31",
  ].join("\n");
  // Boot splash — logo only, no footer, no input box. Keystrokes are dropped here.
  const BOOT_SPLASH = "  ▄     █▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█\n  ▀▀▀▀  █  █ █▄▄█ █▄▄█ █  █ █▀▀  █  █ █▄▄█ █▄▄█";

  it("is idle when the empty-session input box placeholder is present (cold, ready)", () => {
    expect(classifyOpencodeStartupSurface(COLD_READY)).toBe("idle");
  });
  it("is idle when the TUI footer is present even without the placeholder (warm resume)", () => {
    expect(classifyOpencodeStartupSurface(WARM_READY)).toBe("idle");
  });
  it("is loading while the TUI is still on its boot splash", () => {
    expect(classifyOpencodeStartupSurface(BOOT_SPLASH)).toBe("loading");
  });
  it("never reports working (opencode has no reliable working marker)", () => {
    expect(classifyOpencodeStartupSurface("anything")).not.toBe("working");
  });
  it("treats an empty screen as loading", () => {
    expect(classifyOpencodeStartupSurface("")).toBe("loading");
  });
});

// #786: the agent-appropriate opencode delivery gate. Fixtures are real
// `cmux read-screen` captures from opencode 1.18.31 (2026-09-21) — see the
// live evidence recorded on parseOpencodeDraftFromScreen.
describe("parseOpencodeDraftFromScreen (#786 agent-appropriate opencode gate)", () => {
  const OC_BOTTOM = "  ╹" + "▀".repeat(40);
  // Build an opencode input box from content lines. A blank content line renders
  // as the ┃ border with only padding; a real line carries text.
  const ocBox = (...content: string[]) =>
    [
      ...content.map((l) => (l === "" ? "  ┃" : `  ┃  ${l}`)),
      OC_BOTTOM,
    ].join("\n");

  // Cold empty box: the empty-session placeholder is drawn (no transcript yet).
  const COLD_EMPTY = [
    "                              █▀▀█ █▀▀█ █▀▀█ █▀▀▄",
    ocBox("", 'Ask anything… "What is the tech stack of this project?"', "", "Build · DeepSeek V4.1 Flash OpenCode Go"),
    "                                                            tab agents  ctrl+p commands",
  ].join("\n");
  // Warm empty box: a transcript is on screen, so the placeholder is NOT drawn —
  // only the persistent status footer inside the box remains.
  const WARM_EMPTY = [
    "     ▣  Build · DeepSeek V4.1 Flash · 4.3s",
    ocBox("", "", "Build · DeepSeek V4.1 Flash OpenCode Go · high"),
    "   /private/tmp/oc786cap   49.3K (5%) · $0.01  ctrl+p commands",
  ].join("\n");
  // A real typed draft — the text is a non-chrome content line.
  const DRAFT = ocBox("", "DRAFT_ALPHA_1234", "", "Build · DeepSeek V4.1 Flash OpenCode Go");
  // Mid-turn: the box is structurally empty, but opencode renders an interrupt
  // hint below it. Pasting here is worse than deferring.
  const MID_TURN = [
    ocBox("", "", "", "Build · DeepSeek V4.1 Flash OpenCode Go"),
    "   ⬝⬝⬝⬝⬝⬝⬝⬝  esc interrupt        49.3K (5%) · $0.01  ctrl+p commands",
  ].join("\n");

  it("returns '' (deliverable) for a COLD empty box (placeholder present)", () => {
    expect(parseOpencodeDraftFromScreen(COLD_EMPTY)).toBe("");
  });
  it("returns '' (deliverable) for a WARM empty box (no placeholder, footer only)", () => {
    expect(parseOpencodeDraftFromScreen(WARM_EMPTY)).toBe("");
  });
  it("returns null when a real draft is present (never paste over it)", () => {
    expect(parseOpencodeDraftFromScreen(DRAFT)).toBeNull();
  });
  it("returns null mid-turn even though the box is structurally empty", () => {
    expect(parseOpencodeDraftFromScreen(MID_TURN)).toBeNull();
  });
  it("returns null when no opencode box is rendered at all", () => {
    expect(parseOpencodeDraftFromScreen("just some transcript\nno box here")).toBeNull();
    expect(parseOpencodeDraftFromScreen("")).toBeNull();
  });
});

describe("sendToSurface agent-aware opencode gate (#786)", () => {
  const driver = createCmuxDriver();
  const surface = { workspaceId: "workspace:3", surfaceId: "surface:8" };
  const OC_BOTTOM = "  ╹" + "▀".repeat(40);
  const WARM_EMPTY = ["  ┃", "  ┃", "  ┃  Build · DeepSeek V4.1 Flash OpenCode Go", OC_BOTTOM].join("\n");
  const DRAFT = ["  ┃", "  ┃  DRAFT_ALPHA_1234", "  ┃", "  ┃  Build · DeepSeek V4.1 Flash OpenCode Go", OC_BOTTOM].join("\n");
  const MID_TURN = [
    ["  ┃", "  ┃", "  ┃  Build · DeepSeek V4.1 Flash OpenCode Go", OC_BOTTOM].join("\n"),
    "   ⬝⬝⬝⬝⬝⬝⬝⬝  esc interrupt    ctrl+p commands",
  ].join("\n");

  beforeEach(() => execFileMock.mockReset());
  // Defensive: a mock reset can leave a 0-arg recorded invocation, so guard both
  // the implementation and the argv readers against a non-array argument list.
  const argv = (c: unknown[]): string[] => (Array.isArray(c[1]) ? (c[1] as string[]) : []);
  const reads = (screen: string) =>
    execFileMock.mockImplementation((...a: unknown[]) => {
      const args = a[1] as string[] | undefined;
      return Array.isArray(args) && args.includes("read-screen") ? screen : "";
    });
  const sendCalls = () => execFileMock.mock.calls.filter((c) => argv(c)[0] === "send");
  const anyKeystroke = () =>
    execFileMock.mock.calls.some((c) => argv(c)[0] === "send-key" || argv(c).includes("backspace"));

  it("delivers to an opencode captain pane confirmed empty (not no-box)", async () => {
    reads(WARM_EMPTY);
    await driver.sendToSurface(surface, "crew done", { agent: "opencode" });
    const sendCall = sendCalls()[0];
    expect(sendCall).toBeDefined();
    expect(argvOf(sendCall)).toContain("crew done");
  });

  it("defers with no keystroke when the opencode pane holds a draft", async () => {
    reads(DRAFT);
    await expect(driver.sendToSurface(surface, "crew done", { agent: "opencode" }))
      .rejects.toBeInstanceOf(DeferDelivery);
    expect(sendCalls().length).toBe(0);
    expect(anyKeystroke()).toBe(false);
  });

  it("defers with no keystroke when the opencode pane is mid-turn", async () => {
    reads(MID_TURN);
    await expect(driver.sendToSurface(surface, "crew done", { agent: "opencode" }))
      .rejects.toBeInstanceOf(DeferDelivery);
    expect(sendCalls().length).toBe(0);
    expect(anyKeystroke()).toBe(false);
  });

  it("claude path is byte-for-byte unchanged when agent is 'claude' (regression guard)", async () => {
    reads(makeTestScreen("\u276F \u258C"));
    await driver.sendToSurface(surface, "crew done", { agent: "claude" });
    const sendCall = sendCalls()[0];
    expect(sendCall).toBeDefined();
    expect(argvOf(sendCall)).toContain("crew done");
  });
});

describe("closePane (#895)", () => {
  const driver = createCmuxDriver();
  const pane = { workspaceId: "workspace:3", surfaceId: "surface:8" };
  const closeCalls = () => execFileMock.mock.calls.filter((c) => argvOf(c)[0] === "close-surface");
  beforeEach(() => execFileMock.mockReset());
  const failClose = (msg: string) =>
    execFileMock.mockImplementation((_b: unknown, args: unknown) => {
      const a = Array.isArray(args) ? (args as string[]) : [];
      if (a[0] === "close-surface") throw new Error(msg);
      return "";
    });

  it("passes --force so a surface with a live process is closed", async () => {
    execFileMock.mockReturnValue("");
    await driver.closePane(pane);
    expect(closeCalls()).toHaveLength(1);
    expect(argvOf(closeCalls()[0])).toEqual(["close-surface", "--workspace", "workspace:3", "--surface", "surface:8", "--force"]);
  });

  it("treats an already-gone surface as success", async () => {
    failClose("Error: Surface ref not found: surface:8");
    await expect(driver.closePane(pane)).resolves.toBeUndefined();
  });

  it("propagates any other error instead of swallowing it", async () => {
    failClose("Error: confirmation_required: Surface has a running process");
    await expect(driver.closePane(pane)).rejects.toThrow(/confirmation_required/);
  });
});

describe("stop (B3)", () => {
  const driver = createCmuxDriver();
  const closeCalls = () => execFileMock.mock.calls.filter((c) => argvOf(c)[0] === "workspace" && argvOf(c)[1] === "close");
  beforeEach(() => execFileMock.mockReset());
  const failClose = (msg: string) =>
    execFileMock.mockImplementation((_b: unknown, args: unknown) => {
      const a = Array.isArray(args) ? (args as string[]) : [];
      if (a[0] === "workspace" && a[1] === "close") throw new Error(msg);
      return "";
    });

  it("passes --force so a workspace with a live process is closed", async () => {
    execFileMock.mockReturnValue("");
    await driver.stop("workspace:3");
    expect(closeCalls()).toHaveLength(1);
    expect(argvOf(closeCalls()[0])).toEqual(["workspace", "close", "workspace:3", "--force"]);
  });

  it("treats an already-gone workspace as success", async () => {
    failClose("Error: Workspace ref not found: workspace:3");
    await expect(driver.stop("workspace:3")).resolves.toBeUndefined();
  });

  it("propagates any other error instead of swallowing it", async () => {
    failClose("Error: confirmation_required: Workspace has a running process");
    await expect(driver.stop("workspace:3")).rejects.toThrow(/confirmation_required/);
  });
});

// Study 2026-10-08 (cmux 0.65.0), B1: 0.65.0 added draft/dialog input guards to
// `send`/`send-key` that `--force` bypasses. 0.64.x has no guard and types a
// leading `--force` as literal text, so callers gate the flag on this helper.
describe("cmuxHasInputGuards (cmux >= 0.65.0)", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    resetCmuxInputGuardsCache();
  });
  afterEach(() => resetCmuxInputGuardsCache());

  const versionIs = (out: string) =>
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("--version")) return out;
      return "";
    });
  const versionCalls = () => execFileMock.mock.calls.filter((c: unknown[]) => (c[1] as string[]).includes("--version"));

  it.each([
    ["cmux 0.65.0 (108) [dda24fbd2]", true],
    ["cmux 0.65.3 (120) [abc]", true],
    ["cmux 1.0.0 (1) [abc]", true],
    ["cmux 0.64.25 (99) [abc]", false],
    ["cmux 0.64.22 (97) [3faf000]", false],
    ["cmux 0.9.99 (1) [abc]", false],
  ])("%s → %s", async (out, expected) => {
    versionIs(out);
    await expect(cmuxHasInputGuards()).resolves.toBe(expected);
  });

  it("reads `cmux --version` once and caches the answer", async () => {
    versionIs("cmux 0.65.0 (108) [dda24fbd2]");
    await cmuxHasInputGuards();
    await cmuxHasInputGuards();
    await cmuxHasInputGuards();
    expect(versionCalls()).toHaveLength(1);
  });

  it("fails safe to false when the version is unreadable, and does not cache that", async () => {
    execFileMock.mockImplementation(() => { throw new Error("cmux: socket unavailable"); });
    await expect(cmuxHasInputGuards()).resolves.toBe(false);
    versionIs("cmux 0.65.0 (108) [dda24fbd2]");
    await expect(cmuxHasInputGuards()).resolves.toBe(true);
  });

  it("treats unparseable output as false, uncached", async () => {
    versionIs("cmux dev-build");
    await expect(cmuxHasInputGuards()).resolves.toBe(false);
    versionIs("cmux 0.65.0 (108) [dda24fbd2]");
    await expect(cmuxHasInputGuards()).resolves.toBe(true);
  });
});

describe("sendKeyToPane / pasteToPane force (cmux 0.65 B2)", () => {
  const driver = createCmuxDriver();
  const pane = { workspaceId: "workspace:3", surfaceId: "surface:8" };
  const onVersion = (out: string) =>
    execFileMock.mockImplementation((_bin: string, args: string[]) => (args.includes("--version") ? out : ""));
  const inputArgv = () =>
    execFileMock.mock.calls.map(argvOf).filter((a) => a[0] === "send" || a[0] === "send-key" || a[0] === "paste");
  beforeEach(() => { execFileMock.mockReset(); resetCmuxInputGuardsCache(); onVersion("cmux 0.65.0 (108) [dda24fbd2]"); });
  afterEach(() => resetCmuxInputGuardsCache());

  it("keeps cmux's dialog/draft guard by default (no --force)", async () => {
    await driver.sendKeyToPane(pane, "Enter");
    await driver.pasteToPane(pane, "hi");
    expect(inputArgv()).toEqual([
      ["send-key", "--workspace", "workspace:3", "--surface", "surface:8", "Enter"],
      ["paste", "--workspace", "workspace:3", "--surface", "surface:8", "--", "hi"],
    ]);
  });

  it("passes a leading --force when asked on cmux >= 0.65", async () => {
    await driver.sendKeyToPane(pane, "Down", { force: true });
    await driver.pasteToPane(pane, "hi", { force: true });
    expect(inputArgv()).toEqual([
      ["send-key", "--force", "--workspace", "workspace:3", "--surface", "surface:8", "Down"],
      ["paste", "--force", "--workspace", "workspace:3", "--surface", "surface:8", "--", "hi"],
    ]);
  });

  it("never passes --force on cmux 0.64 (it would be typed as text)", async () => {
    onVersion("cmux 0.64.22 (97) [3faf000]");
    await driver.sendKeyToPane(pane, "Down", { force: true });
    await driver.pasteToPane(pane, "hi", { force: true });
    expect(inputArgv().some((a) => a.includes("--force"))).toBe(false);
  });

  it("sendToPane never forces", async () => {
    await driver.sendToPane(pane, "msg");
    expect(inputArgv().some((a) => a.includes("--force"))).toBe(false);
  });
});

// #1124: a long multi-line message typed as keystrokes reached an idle claude crew with its
// newlines folded and its middle gone — Claude Code guesses paste boundaries in an unbracketed
// burst. cmux 0.65 `paste` delivers it as one bracketed paste, byte for byte.
describe("pasteToPane bracketed paste (#1124)", () => {
  const driver = createCmuxDriver();
  const pane = { workspaceId: "workspace:3", surfaceId: "surface:8" };
  const onVersion = (out: string) =>
    execFileMock.mockImplementation((_bin: string, args: string[]) => (args.includes("--version") ? out : ""));
  const inputArgv = () =>
    execFileMock.mock.calls.map(argvOf).filter((a) => a[0] === "send" || a[0] === "send-key" || a[0] === "paste");
  const multi = "📨 captain:app → crew.send · taskId: ab12cd34\n1. keep `a\\nb` literal\n2. second item\n\n3. third";
  beforeEach(() => { execFileMock.mockReset(); resetCmuxInputGuardsCache(); onVersion("cmux 0.65.2 (111) [9d01f956c]"); });
  afterEach(() => resetCmuxInputGuardsCache());

  it("pastes the text unchanged (newlines and literal escapes kept) on cmux >= 0.65", async () => {
    await driver.pasteToPane(pane, multi);
    expect(inputArgv()).toEqual([["paste", "--workspace", "workspace:3", "--surface", "surface:8", "--", multi]]);
  });

  it("puts the text after `--` so a message starting with a dash is not read as a flag", async () => {
    await driver.pasteToPane(pane, "--force me");
    expect(inputArgv()).toEqual([["paste", "--workspace", "workspace:3", "--surface", "surface:8", "--", "--force me"]]);
  });

  it("falls back to a flattened keystroke send on cmux 0.64 (no `paste` verb)", async () => {
    onVersion("cmux 0.64.22 (97) [3faf000]");
    await driver.pasteToPane(pane, multi);
    expect(inputArgv()).toEqual([["send", "--workspace", "workspace:3", "--surface", "surface:8", sanitizeForCmuxSend(multi)]]);
  });

  it("sendToPane (shell launch lines) still types, never pastes", async () => {
    await driver.sendToPane(pane, "cd /tmp && claude");
    expect(inputArgv()).toEqual([
      ["send", "--workspace", "workspace:3", "--surface", "surface:8", "cd /tmp && claude"],
      ["send-key", "--workspace", "workspace:3", "--surface", "surface:8", "Enter"],
    ]);
  });

  it("confirmedSendToPane's submit (paste → settle → Enter) carries the multi-line text intact", async () => {
    await submitAndConfirm(driver, pane, multi, makeTestScreen("❯ "));
    const paste = inputArgv().find((a) => a[0] === "paste");
    expect(paste?.[paste.length - 1]).toBe(multi);
    expect(inputArgv().some((a) => a[0] === "send")).toBe(false);
  });
});

// Study 2026-10-08 B1: on cmux 0.65.0 the probe's grapheme restore types into a
// prompt that still holds the rest of the draft, which the new `send` guard
// refuses — the draft lost a character per probe cycle. The restore passes a
// leading `--force` (right before the text) only when cmuxHasInputGuards();
// on 0.64.x the argv is unchanged, since 0.64 would type `--force` as text.
describe("sendToSurface probe restore --force gate (B1)", () => {
  const driver = createCmuxDriver();
  const pane = { workspaceId: "workspace:3", surfaceId: "surface:8" };

  beforeEach(() => {
    execFileMock.mockReset();
    resetCmuxInputGuardsCache();
  });
  afterEach(() => resetCmuxInputGuardsCache());

  // Stateful box: backspace transforms `raw`; --version answers `version`.
  function mockBox(version: string, initial: string, onBackspace: (s: string) => string) {
    let raw = initial;
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("--version")) return version;
      if (args.includes("read-screen")) return makeTestScreen(`❯ ${raw}`);
      if (args.includes("send-key") && args.includes("backspace")) { raw = onBackspace(raw); return ""; }
      return "";
    });
  }
  const restoreSends = () => execFileMock.mock.calls.map(argvOf).filter((a) => a[0] === "send");

  it.each([
    ["real-draft", "hello world", (s: string) => s.slice(0, -1), "d"],
    ["trailing-space", "hello ", (s: string) => s.slice(0, -1), " "],
  ])("%s restore on cmux 0.65.0 passes a leading --force right before the grapheme", async (_branch, draft, bs, grapheme) => {
    mockBox("cmux 0.65.0 (108) [dda24fbd2]", draft, bs);
    await expect(driver.sendToSurface(pane, "crew done", { probe: true })).rejects.toBeInstanceOf(DeferDelivery);
    expect(restoreSends()).toEqual([["send", "--workspace", "workspace:3", "--surface", "surface:8", "--force", grapheme]]);
  });

  it.each([
    ["real-draft", "hello world", (s: string) => s.slice(0, -1), "d"],
    ["trailing-space", "hello ", (s: string) => s.slice(0, -1), " "],
  ])("%s restore on cmux 0.64.22 keeps the old argv — no --force typed into the draft", async (_branch, draft, bs, grapheme) => {
    mockBox("cmux 0.64.22 (97) [3faf000]", draft, bs);
    await expect(driver.sendToSurface(pane, "crew done", { probe: true })).rejects.toBeInstanceOf(DeferDelivery);
    expect(restoreSends()).toEqual([["send", "--workspace", "workspace:3", "--surface", "surface:8", grapheme]]);
  });

  it("never adds --force to the delivered message itself (only the restore is forced)", async () => {
    mockBox("cmux 0.65.0 (108) [dda24fbd2]", "", (s) => s);
    await driver.sendToSurface(pane, "crew done");
    // #1124: on 0.65 the message itself is a bracketed paste; nothing is typed.
    expect(execFileMock.mock.calls.map(argvOf).filter((a) => a[0] === "paste")).toEqual([["paste", "--workspace", "workspace:3", "--surface", "surface:8", "--", "crew done"]]);
    expect(restoreSends()).toEqual([]);
  });
});

// #918: findDialog/answerDialog over cmux Feed (0.65+). Items carry no surface
// id, so a crew is matched by the claude session id in workstream_id, or cwd.
describe("findDialog / answerDialog (Feed, #918)", () => {
  const driver = createCmuxDriver();
  const ws = (sid: string) => `cmux-feed-v1:${Buffer.from("claude").toString("base64")}:${Buffer.from(sid).toString("base64")}`;
  const question = { request_id: "r1", kind: "question", cwd: "/wt", workstream_id: ws("s1"), questions: [{ prompt: "Pick", options: [{ label: "Red" }, { label: "Green" }] }] };
  const feed = (version: string, items: unknown[], reply: unknown = { delivered: true }) =>
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args.includes("--version")) return version;
      if (args[1] === "feed.list") return JSON.stringify({ items });
      return JSON.stringify(reply);
    });
  const rpcs = () => execFileMock.mock.calls.map(argvOf).filter((a) => a[0] === "rpc");
  beforeEach(() => { execFileMock.mockReset(); resetCmuxInputGuardsCache(); });
  afterEach(() => resetCmuxInputGuardsCache());

  it("finds a question by claude session id and lists option labels", async () => {
    feed("cmux 0.65.0 (108)", [question, { ...question, request_id: "r2", workstream_id: ws("other") }]);
    await expect(driver.findDialog!({ agentSessionId: "s1" })).resolves.toEqual({
      id: "r1",
      options: [{ index: 1, label: "Red" }, { index: 2, label: "Green" }],
    });
    expect(rpcs()[0]).toEqual(["rpc", "feed.list", '{"pending_only":true}']);
  });

  it("falls back to cwd, and refuses to guess among several items", async () => {
    feed("cmux 0.65.0 (108)", [question]);
    expect((await driver.findDialog!({ cwd: "/wt" }))?.id).toBe("r1");
    feed("cmux 0.65.0 (108)", [question, { ...question, request_id: "r2" }]);
    await expect(driver.findDialog!({ cwd: "/wt" })).resolves.toBeUndefined();
  });

  it("is undefined below cmux 0.65 without touching Feed", async () => {
    feed("cmux 0.64.22 (99)", [question]);
    await expect(driver.findDialog!({ cwd: "/wt" })).resolves.toBeUndefined();
    expect(rpcs()).toEqual([]);
  });

  it("is undefined when feed.list fails", async () => {
    execFileMock.mockImplementation((_b: string, args: string[]) => {
      if (args.includes("--version")) return "cmux 0.65.0";
      throw new Error("boom");
    });
    await expect(driver.findDialog!({ cwd: "/wt" })).resolves.toBeUndefined();
  });

  it("leaves permission and plan dialogs to the keystroke path", async () => {
    feed("cmux 0.65.0", [{ request_id: "p1", kind: "permissionRequest", cwd: "/wt" }]);
    await expect(driver.findDialog!({ cwd: "/wt" })).resolves.toBeUndefined();
    feed("cmux 0.65.0", [{ request_id: "e1", kind: "exitPlan", cwd: "/wt" }]);
    await expect(driver.findDialog!({ cwd: "/wt" })).resolves.toBeUndefined();
  });

  it("answers a question with the option label, or free text, as selections", async () => {
    feed("cmux 0.65.0", [question]);
    const d = (await driver.findDialog!({ cwd: "/wt" }))!;
    await expect(driver.answerDialog!(d, { label: "Green" })).resolves.toBe(true);
    expect(rpcs().at(-1)).toEqual(["rpc", "feed.question.reply", '{"request_id":"r1","selections":["Green"]}']);
    await driver.answerDialog!(d, { text: "teal" });
    expect(rpcs().at(-1)).toEqual(["rpc", "feed.question.reply", '{"request_id":"r1","selections":["teal"]}']);
  });

  it("reports false when cmux did not deliver", async () => {
    feed("cmux 0.65.0", [question], { delivered: false });
    const d = (await driver.findDialog!({ cwd: "/wt" }))!;
    await expect(driver.answerDialog!(d, { label: "Red" })).resolves.toBe(false);
  });
});

// #916: RuntimeDriver.inputState via cmux `surface.input_state` (cmux >= 0.65).
describe("inputState / sendToSurface native input state (#916)", () => {
  const driver = createCmuxDriver();
  const pane = { workspaceId: "workspace:3", surfaceId: "surface:8" };
  const UUID = "8FD987D1-5F4C-4D15-BD04-E99A240B8FF5";

  beforeEach(() => {
    execFileMock.mockReset();
    resetCmuxInputGuardsCache();
  });
  afterEach(() => resetCmuxInputGuardsCache());

  const tree = JSON.stringify({
    windows: [{ workspaces: [{ ref: "workspace:3", panes: [{ surfaces: [
      { ref: "surface:7", id: "OTHER" },
      { ref: "surface:8", id: UUID },
    ] }] }] }],
  });
  const rpcOut = (o: object) => JSON.stringify({ agent: true, terminal: true, blocks_typing: false, ...o });

  // version = cmux --version output; rpc = what surface.input_state returns (or throws)
  function mockCmux(version: string, rpc: () => string, screen = makeTestScreen("❯ ▌")) {
    execFileMock.mockImplementation((_bin: string, args: string[]) => {
      if (args[0] === "--version") return version;
      if (args[0] === "tree") return tree;
      if (args[0] === "rpc") return rpc();
      if (args.includes("read-screen")) return screen;
      return "";
    });
  }
  const V65 = "cmux 0.65.0 (108) [dda24fbd2]";
  const V64 = "cmux 0.64.22 (97) [3faf000]";
  const argvs = () => execFileMock.mock.calls.map(argvOf);

  it.each([
    ["empty", { state: "empty" }, "empty"],
    ["draft", { state: "draft", blocks_typing: true }, "draft"],
    ["dialog", { state: "dialog", waiting_on_human: true }, "dialog"],
    ["unknown", { state: "unknown" }, "unknown"],
    ["empty but agent not yet reporting", { state: "empty", agent: false }, "unknown"],
  ])("maps %s", async (_n, payload, expected) => {
    mockCmux(V65, () => rpcOut(payload));
    expect(await driver.inputState!(pane)).toBe(expected);
    const rpc = argvs().find((a) => a[0] === "rpc")!;
    expect(rpc).toEqual(["rpc", "surface.input_state", JSON.stringify({ surface_id: UUID })]);
  });

  it("is undefined on cmux < 0.65 and never calls the rpc", async () => {
    mockCmux(V64, () => rpcOut({ state: "empty" }));
    expect(await driver.inputState!(pane)).toBeUndefined();
    expect(argvs().some((a) => a[0] === "rpc")).toBe(false);
  });

  it("is undefined when the surface cannot be resolved to a UUID", async () => {
    mockCmux(V65, () => rpcOut({ state: "empty" }));
    expect(await driver.inputState!({ workspaceId: "workspace:3", surfaceId: "surface:99" })).toBeUndefined();
    expect(argvs().some((a) => a[0] === "rpc")).toBe(false);
  });

  it("is undefined on rpc error or unparseable output", async () => {
    mockCmux(V65, () => { throw new Error("not_found"); });
    expect(await driver.inputState!(pane)).toBeUndefined();
    mockCmux(V65, () => "garbage");
    expect(await driver.inputState!(pane)).toBeUndefined();
  });

  it("empty → delivers with no backspace probe and no read-screen parse", async () => {
    mockCmux(V65, () => rpcOut({ state: "empty" }));
    await driver.sendToSurface(pane, "crew done", { probe: true });
    const calls = argvs();
    expect(calls.some((a) => a.includes("backspace"))).toBe(false);
    expect(calls.filter((a) => a[0] === "paste")).toEqual([["paste", "--workspace", "workspace:3", "--surface", "surface:8", "--", "crew done"]]);
    expect(calls.some((a) => a[0] === "send-key" && a.includes("Enter"))).toBe(true);
  });

  it("draft → defers (reason draft) with zero mutation, even when probe-escalated", async () => {
    mockCmux(V65, () => rpcOut({ state: "draft", blocks_typing: true }));
    const err = await driver.sendToSurface(pane, "crew done", { probe: true }).catch((e) => e);
    expect(err).toBeInstanceOf(DeferDelivery);
    expect(err.reason).toBe("draft");
    expect(argvs().some((a) => a[0] === "send" || a[0] === "send-key")).toBe(false);
  });

  it("dialog → defers (reason modal) with zero mutation", async () => {
    mockCmux(V65, () => rpcOut({ state: "dialog" }));
    const err = await driver.sendToSurface(pane, "crew done").catch((e) => e);
    expect(err).toBeInstanceOf(DeferDelivery);
    expect(err.reason).toBe("modal");
    expect(argvs().some((a) => a[0] === "send" || a[0] === "send-key")).toBe(false);
  });

  it("unknown → falls back to the screen-scrape path unchanged", async () => {
    mockCmux(V65, () => rpcOut({ state: "unknown" }), makeTestScreen("❯ half-typed"));
    const err = await driver.sendToSurface(pane, "crew done").catch((e) => e);
    expect(err).toBeInstanceOf(DeferDelivery);
    expect(err.draft).toBe("half-typed");
  });

  it("rpc error → falls back to the screen-scrape path unchanged", async () => {
    mockCmux(V65, () => { throw new Error("boom"); });
    await driver.sendToSurface(pane, "crew done");
    expect(argvs().filter((a) => a[0] === "paste")).toHaveLength(1);
  });

  it("opencode target skips the native state and keeps the #786 gate", async () => {
    mockCmux(V65, () => rpcOut({ state: "empty" }));
    await driver.sendToSurface(pane, "crew done", { agent: "opencode" }).catch(() => {});
    expect(argvs().some((a) => a[0] === "rpc")).toBe(false);
  });
});

// A named Claude session draws its name on the top input-box rule; the crew-compact send guard
// read that as "no box" and deferred forever. Captured live from an idle opus crew (#1051 follow-up).
describe("named-session input box (top rule carries the session name)", () => {
  const screen = readFileSync(join(__dirname, "fixtures", "claude-named-crew-idle.txt"), "utf8");
  it("fixture has the labelled top rule", () => {
    expect(screen).toMatch(/─{10,} squadrant-crew-squadrant-initprompt ─/);
  });
  it("parseDraftFromScreen confirms the box empty instead of no-box", () => {
    expect(parseDraftFromScreen(screen)).toBe("");
  });
  it("still reports a typed draft in the named box", () => {
    expect(parseDraftFromScreen(screen.replace(/❯[^\S\n]*\n/, "❯ half-typed\n"))).toBe("half-typed");
  });
});

describe("workspace and slot tab titles", () => {
  const driver = createCmuxDriver();
  let cmds: string[][];
  const cmux = (wsTitle: string, tabs: string[]) => {
    cmds = [];
    execFileMock.mockReset().mockImplementation((_b: string, args: string[]) => {
      cmds.push(args);
      if (args[0] === "workspace" && args[1] === "list") return wsListJson({ ref: "workspace:1", title: "other" }, { ref: "workspace:2", title: wsTitle });
      if (args[0] === "tree") return treeJson("workspace:2", ...tabs.map((title, i) => ({ ref: `surface:${i + 1}`, title })));
      return "";
    });
  };
  const sentTo = () => cmds.filter((a) => a[0] === "send").map((a) => a[a.indexOf("--surface") + 1]);
  const TABS = ["🔧 shop:api", "⚓ shop:t1-fix-login", "🔍 shop:research-1"];

  it("status finds a workspace by any of its titles, the first title first", async () => {
    for (const open of ["⚓ shop-workspace", "⚓ shop-captain", "shop-captain"]) {
      cmux(open, []);
      expect(await driver.status(["⚓ shop-workspace", "⚓ shop-captain", "shop-captain"])).toMatchObject({ id: "workspace:2", name: open });
    }
    expect(await driver.status(["⚓ nope-workspace"])).toBeNull();
  });
  it("send reaches the slot's tab when its title is not the workspace's, and when it is the old one", async () => {
    for (const [ws, tab] of [["⚓ shop-workspace", "⚓ shop:commander"], ["Shop", "⚓ shop:captain"], ["⚓ shop-captain", "⚓ shop-captain"]]) {
      cmux(ws, [...TABS, tab]);
      await driver.send("workspace:2", "hello");
      expect(sentTo()).toEqual(["surface:4"]);
    }
  });
  it("send refuses rather than type into whichever crew tab has the focus", async () => {
    cmux("⚓ shop-workspace", TABS);
    await expect(driver.send("workspace:2", "hello")).rejects.toThrow(/nothing sent/);
    expect(sentTo()).toEqual([]);
  });
  it("spawn gives the first tab its own title and pins both", async () => {
    cmux("x", []);
    const base = execFileMock.getMockImplementation()!;
    execFileMock.mockImplementation((b: string, args: string[]) => {
      const out = base(b, args);
      return args[1] === "create" ? "OK workspace:2" : args[0] === "tree" ? 'surface surface:7 [terminal] "zsh"' : out;
    });
    await driver.spawn({ name: "⚓ shop-workspace", tabTitle: "⚓ shop:commander", workdir: "/p", command: "x", pinToTop: true });
    const lines = cmds.map((a) => a.join(" "));
    expect(lines).toContain("workspace rename workspace:2 --title ⚓ shop-workspace");
    expect(lines).toContain("rename-tab --workspace workspace:2 --surface surface:7 ⚓ shop:commander");
    expect(lines.filter((l) => l.endsWith("--action pin"))).toHaveLength(2);
  });
});

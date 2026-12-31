// Tests for NativeHookSource — LifecycleSource C (primary, #333 Phase 1)
//
// All I/O deps are injected so tests run without touching disk or real processes.
import { describe, it, expect, vi } from "vitest";
import {
  NativeHookSource,
  installClaudeHooks,
  mapSubToLifecycle,
} from "../native-hook-source.js";
import type { ClaudeHooksInstallOpts, NativeHookSourceOpts } from "../native-hook-source.js";
import type { LifecycleSnapshot, LifecycleSourceDeps } from "@squadrant/core";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TASK_ID = "task-abc-123";
const HOOK_CMD = "squadrant hooks";
const SETTINGS_PATH = "/fake/.claude/settings.json";

/** Build a LifecycleSourceDeps that captures reports. */
function makeDeps() {
  const reports: LifecycleSnapshot[] = [];
  const deps: LifecycleSourceDeps = {
    resolve: (hint) => (hint.taskId === TASK_ID ? { id: TASK_ID } : undefined),
    report: (snap) => reports.push(snap),
    log: vi.fn(),
  };
  return { deps, reports };
}

/** Build ClaudeHooksInstallOpts with injectable I/O. */
function makeInstallOpts(overrides: {
  existingSettings?: Record<string, unknown>;
  existingRaw?: string;
} = {}): { opts: ClaudeHooksInstallOpts; written: Array<{ path: string; content: string }> } {
  const written: Array<{ path: string; content: string }> = [];
  const opts: ClaudeHooksInstallOpts = {
    settingsPath: SETTINGS_PATH,
    hookCmd: HOOK_CMD,
    readFile: () => {
      if (overrides.existingRaw !== undefined) return overrides.existingRaw;
      if (overrides.existingSettings !== undefined) return JSON.stringify(overrides.existingSettings);
      return undefined;
    },
    writeFile: (path, content) => written.push({ path, content }),
    log: vi.fn(),
  };
  return { opts, written };
}

/** Build a NativeHookSource with injectable install opts. */
function makeSource(installOverrides: Parameters<typeof makeInstallOpts>[0] = {}): {
  src: NativeHookSource;
  installOpts: ClaudeHooksInstallOpts;
  written: Array<{ path: string; content: string }>;
} {
  const { opts, written } = makeInstallOpts(installOverrides);
  const src = new NativeHookSource({ hookInstall: opts });
  return { src, installOpts: opts, written };
}

// ── installClaudeHooks ────────────────────────────────────────────────────────

describe("installClaudeHooks — basic installation", () => {
  it("installs hooks for all 9 lifecycle-relevant subs across 8 event keys", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);

    expect(written).toHaveLength(1);
    const result = JSON.parse(written[0].content);
    // 8 unique event keys (PreToolUse appears twice: catch-all + AskUserQuestion matcher)
    for (const ev of ["SessionStart", "UserPromptSubmit", "PreToolUse", "Stop", "Notification", "SessionEnd", "PermissionRequest", "StopFailure", "PreCompact", "PostToolUse"]) {
      expect(result.hooks[ev]).toBeDefined();
      expect(Array.isArray(result.hooks[ev])).toBe(true);
      expect(result.hooks[ev].length).toBeGreaterThan(0);
    }
    // AskUserQuestion is a TOOL not an event — must never be a top-level hook key
    expect(result.hooks["AskUserQuestion"]).toBeUndefined();
    // PreToolUse: the calls we may refuse, a sign of life for the others (t104), and the AskUserQuestion entry
    expect(result.hooks.PreToolUse.map((m: { hooks: { command: string }[] }) => m.hooks[0].command.split(" ").pop())).toEqual(["pre-tool-use", "tool-start", "ask-question"]);
  });

  it("each installed hook entry uses the correct sub-command alias", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    // Single-entry events: first (and only) entry carries the sub-command
    const singleEntryExpectations: Array<[string, string]> = [
      ["SessionStart", "session-start"],
      ["UserPromptSubmit", "prompt-submit"],
      ["Stop", "stop"],
      ["Notification", "notification"],
      ["SessionEnd", "session-end"],
      ["PermissionRequest", "permission-request"],
      ["StopFailure", "stop-failure"],
      ["PreCompact", "pre-compact"],
      ["PostToolUse", "post-tool-use"],
    ];
    for (const [ev, sub] of singleEntryExpectations) {
      const entry = result.hooks[ev][0];
      // #782: PermissionRequest is owned by the U7 gate; every other event is a
      // lifecycle bridge under the configurable hook command.
      const expected =
        ev === "PermissionRequest"
          ? `squadrant gate claude ${sub}`
          : `${HOOK_CMD} claude ${sub}`;
      expect(entry.hooks[0].command).toBe(expected);
    }
    // #899: PostToolUse is scoped to the Read tool
    expect(result.hooks.PostToolUse[0].matcher).toBe("Read");
    // #1268: and to Write, for the workspace catalog
    expect(result.hooks.PostToolUse[1]).toMatchObject({ matcher: "Write", hooks: [{ command: `${HOOK_CMD} claude workspace-record` }] });
    // and to the question dialog, for what a person answered there
    expect(result.hooks.PostToolUse[2]).toMatchObject({ matcher: "AskUserQuestion", hooks: [{ command: `${HOOK_CMD} claude dialog-answered` }] });
    expect(result.hooks.PostToolUse).toHaveLength(3);
    // #1268: the workspace's turn-end check is an entry of its own, so the lifecycle Stop command stays what it was
    expect(result.hooks.Stop.map((e: { hooks: { command: string }[] }) => e.hooks.map((h) => h.command))).toEqual([[`${HOOK_CMD} claude stop`], [`${HOOK_CMD} claude workspace-turn-end`]]);
    // PreToolUse: the calls a check may refuse, and AskUserQuestion-specific (matcher "AskUserQuestion")
    const hasCmd = (entries: unknown[], cmd: string): boolean =>
      entries.some(
        (e) =>
          Array.isArray((e as Record<string, unknown>).hooks) &&
          ((e as Record<string, unknown>).hooks as unknown[]).some(
            (h) => (h as Record<string, unknown>).command === cmd,
          ),
      );
    expect(hasCmd(result.hooks.PreToolUse, `: some tools; ${HOOK_CMD} claude pre-tool-use`)).toBe(true);
    expect(hasCmd(result.hooks.PostToolUseFailure, `: some tools; ${HOOK_CMD} claude post-tool-failure`)).toBe(true);
    expect(hasCmd(result.hooks.PreToolUse, `${HOOK_CMD} claude ask-question`)).toBe(true);
    // ask-question entry must carry the AskUserQuestion tool matcher
    const askEntry = (result.hooks.PreToolUse as unknown[]).find(
      (e) => hasCmd([e], `${HOOK_CMD} claude ask-question`),
    ) as Record<string, unknown> | undefined;
    expect(askEntry?.matcher).toBe("AskUserQuestion");
  });

  it("returns the settings file path", () => {
    const { opts } = makeInstallOpts();
    const returned = installClaudeHooks(opts);
    expect(returned).toBe(SETTINGS_PATH);
  });

  it("writes when settings file is absent (creates fresh)", () => {
    const { opts, written } = makeInstallOpts({ existingSettings: undefined });
    installClaudeHooks(opts);
    expect(written).toHaveLength(1);
  });
});

describe("installClaudeHooks — idempotency (D4: re-run-safe)", () => {
  it("does not write the file on a second call when hooks are already present", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    const contentAfterFirst = written[0].content;

    // Second call: feed the first-call output back as existing content.
    const { opts: opts2, written: written2 } = makeInstallOpts({ existingRaw: contentAfterFirst });
    installClaudeHooks(opts2);

    expect(written2).toHaveLength(0);
  });

  it("does not duplicate hook entries on repeated calls", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    const afterFirst = written[0].content;

    const { opts: opts2, written: written2 } = makeInstallOpts({ existingRaw: afterFirst });
    installClaudeHooks(opts2);

    // No second write means no change.
    expect(written2).toHaveLength(0);
    // And the first result has exactly one entry per event (no duplication).
    const result = JSON.parse(afterFirst);
    expect(result.hooks.Stop).toHaveLength(2); // stop, workspace-turn-end
    expect(result.hooks.SessionEnd).toHaveLength(1);
  });
});

// ── installClaudeHooks — #1141 duplicate collapse ─────────────────────────────

describe("installClaudeHooks — #1141 collapses duplicate squadrant handlers", () => {
  it("leaves one of each squadrant hook and never touches foreign ones", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    const clean = JSON.parse(written[0].content);
    const doubled = JSON.parse(written[0].content);
    for (const ev of Object.keys(doubled.hooks)) {
      doubled.hooks[ev] = [...doubled.hooks[ev], ...JSON.parse(JSON.stringify(clean.hooks[ev]))];
    }
    const foreign = { matcher: "", hooks: [{ type: "command", command: "my-own-hook --twice" }] };
    doubled.hooks.Stop.push(foreign, JSON.parse(JSON.stringify(foreign)));

    const log = vi.fn();
    const { opts: opts2, written: written2 } = makeInstallOpts({ existingSettings: doubled });
    opts2.log = log;
    installClaudeHooks(opts2);

    expect(written2).toHaveLength(1);
    const result = JSON.parse(written2[0].content);
    for (const ev of Object.keys(clean.hooks)) {
      const expected = ev === "Stop" ? [...clean.hooks.Stop, foreign, foreign] : clean.hooks[ev];
      expect(result.hooks[ev]).toEqual(expected);
    }
    expect(log.mock.calls.filter(([m]) => /collapsed/.test(m))).toHaveLength(1);
  });
});

// ── installClaudeHooks — #782 permission-gate migration ───────────────────────

describe("installClaudeHooks — #782 permission-gate migration", () => {
  const commandsOf = (entries: unknown[]): string[] =>
    entries.flatMap((e) =>
      Array.isArray((e as Record<string, unknown>).hooks)
        ? ((e as Record<string, unknown>).hooks as Array<Record<string, unknown>>)
            .map((h) => h.command)
            .filter((c): c is string => typeof c === "string")
        : [],
    );

  it("migrates the legacy PermissionRequest hook to the gate command and logs it", () => {
    const legacy = {
      hooks: {
        PermissionRequest: [
          { matcher: "", hooks: [{ type: "command", command: `${HOOK_CMD} claude permission-request`, timeout: 10 }] },
        ],
      },
    };
    const log = vi.fn();
    const { opts, written } = makeInstallOpts({ existingSettings: legacy });
    opts.log = log;
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(commandsOf(result.hooks.PermissionRequest)).toEqual([
      "squadrant gate claude permission-request",
    ]);
    expect(log.mock.calls.some(([m]) => /migrated/i.test(m))).toBe(true);
  });

  it("preserves an unrelated PermissionRequest hook while migrating", () => {
    const existing = {
      hooks: {
        PermissionRequest: [
          { matcher: "", hooks: [{ type: "command", command: "my-tool permission-hook" }] },
          { matcher: "", hooks: [{ type: "command", command: `${HOOK_CMD} claude permission-request`, timeout: 10 }] },
        ],
      },
    };
    const { opts, written } = makeInstallOpts({ existingSettings: existing });
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    const commands = commandsOf(result.hooks.PermissionRequest);
    expect(commands).toContain("my-tool permission-hook");
    expect(commands).toContain("squadrant gate claude permission-request");
    expect(commands).not.toContain(`${HOOK_CMD} claude permission-request`);
  });

  it("is idempotent after migration (a second call writes nothing)", () => {
    const legacy = {
      hooks: {
        PermissionRequest: [
          { matcher: "", hooks: [{ type: "command", command: `${HOOK_CMD} claude permission-request` }] },
        ],
      },
    };
    const { opts, written } = makeInstallOpts({ existingSettings: legacy });
    installClaudeHooks(opts);

    const { opts: opts2, written: written2 } = makeInstallOpts({ existingRaw: written[0].content });
    installClaudeHooks(opts2);
    expect(written2).toHaveLength(0);
  });
});

describe("installClaudeHooks — #872 absolute CLI command", () => {
  const CLI = "'/opt/node/bin/node' '/lib/node_modules/squadrant/dist/index.js'";
  const commandsOf = (entries: unknown[]): string[] =>
    entries.flatMap((e) =>
      Array.isArray((e as Record<string, unknown>).hooks)
        ? ((e as Record<string, unknown>).hooks as Array<Record<string, unknown>>)
            .map((h) => h.command)
            .filter((c): c is string => typeof c === "string")
        : [],
    );
  const absOpts = (existingSettings?: Record<string, unknown>) => {
    const { opts, written } = makeInstallOpts({ existingSettings });
    delete opts.hookCmd;
    opts.cliCmd = CLI;
    return { opts, written };
  };

  it("writes hook and gate commands with the cliCmd prefix", () => {
    const { opts, written } = absOpts();
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(commandsOf(result.hooks.Stop)).toEqual([`${CLI} hooks claude stop`, `${CLI} hooks claude workspace-turn-end`]);
    expect(commandsOf(result.hooks.PermissionRequest)).toEqual([`${CLI} gate claude permission-request`]);
  });

  it("repoints bare-name and stale absolute handlers, keeping unrelated ones", () => {
    const existing = {
      hooks: {
        Stop: [
          { matcher: "", hooks: [{ type: "command", command: "squadrant hooks claude stop", timeout: 10 }] },
          { matcher: "", hooks: [{ type: "command", command: "my-tool on-stop" }] },
        ],
        SessionStart: [
          { matcher: "", hooks: [{ type: "command", command: "'/old/node' '/old/squadrant/dist/index.js' hooks claude session-start" }] },
        ],
        PermissionRequest: [
          { matcher: "", hooks: [{ type: "command", command: "squadrant gate claude permission-request" }] },
        ],
      },
    };
    const log = vi.fn();
    const { opts, written } = absOpts(existing);
    opts.log = log;
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(commandsOf(result.hooks.Stop)).toEqual(["my-tool on-stop", `${CLI} hooks claude stop`, `${CLI} hooks claude workspace-turn-end`]);
    expect(commandsOf(result.hooks.SessionStart)).toEqual([`${CLI} hooks claude session-start`, `${CLI} hooks claude profile-session-start`, `${CLI} hooks claude captain-core`, `${CLI} hooks claude workspace-session-start`]);
    expect(commandsOf(result.hooks.PermissionRequest)).toEqual([`${CLI} gate claude permission-request`]);
    expect(log.mock.calls.some(([m]) => /repointed 3 squadrant hook/.test(m))).toBe(true);
  });

  it("is idempotent once repointed (a second call writes nothing)", () => {
    const { opts, written } = absOpts({
      hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "squadrant hooks claude stop" }] }] },
    });
    installClaudeHooks(opts);

    const { opts: opts2, written: written2 } = makeInstallOpts({ existingRaw: written[0].content });
    delete opts2.hookCmd;
    opts2.cliCmd = CLI;
    installClaudeHooks(opts2);
    expect(written2).toHaveLength(0);
  });
});

// ── installClaudeHooks — P6 foreign auto-gate handler (spec §15#5) ────────────

describe("installClaudeHooks — P6 foreign auto-gate removal (conditional precedence)", () => {
  const commandsOf = (entries: unknown[]): string[] =>
    entries.flatMap((e) =>
      Array.isArray((e as Record<string, unknown>).hooks)
        ? ((e as Record<string, unknown>).hooks as Array<Record<string, unknown>>)
            .map((h) => h.command)
            .filter((c): c is string => typeof c === "string")
        : [],
    );
  const foreignEntry = (command: string) => ({
    matcher: "",
    hooks: [{ type: "command", command }],
  });
  const FOREIGN_MARKED = "auto-gate decide --agent claude # auto-gate-managed";

  it("(a) gate ON + foreign auto-gate present → foreign removed, ours installed + recorded", () => {
    const log = vi.fn();
    const recorded: Array<{ action: string; command: string }> = [];
    const { opts, written } = makeInstallOpts({
      existingSettings: { hooks: { PermissionRequest: [foreignEntry(FOREIGN_MARKED)] } },
    });
    opts.gateMode = "on";
    opts.log = log;
    opts.recordGateAction = (e) => recorded.push(e);
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    const commands = commandsOf(result.hooks.PermissionRequest);
    expect(commands).not.toContain(FOREIGN_MARKED);
    expect(commands).toContain("squadrant gate claude permission-request");
    expect(recorded).toEqual([{ action: "removed-foreign-gate", command: FOREIGN_MARKED }]);
    expect(log.mock.calls.some(([m]) => /foreign auto-gate/i.test(m) && /removed/i.test(m))).toBe(true);
  });

  it("(a2) gate ON detects a foreign handler by argv basename `auto-gate` (no marker)", () => {
    const foreign = { matcher: "", hooks: [{ type: "command", command: "auto-gate decide --agent claude" }] };
    const { opts, written } = makeInstallOpts({
      existingSettings: { hooks: { PermissionRequest: [foreign] } },
    });
    opts.gateMode = "on";
    installClaudeHooks(opts);

    const commands = commandsOf(JSON.parse(written[0].content).hooks.PermissionRequest);
    expect(commands).not.toContain("auto-gate decide --agent claude");
    expect(commands).toContain("squadrant gate claude permission-request");
  });

  it("(b) gate OFF + foreign present → foreign left untouched (warned + recorded)", () => {
    const log = vi.fn();
    const recorded: Array<{ action: string; command: string }> = [];
    const { opts, written } = makeInstallOpts({
      existingSettings: { hooks: { PermissionRequest: [foreignEntry(FOREIGN_MARKED)] } },
    });
    opts.gateMode = "off";
    opts.log = log;
    opts.recordGateAction = (e) => recorded.push(e);
    installClaudeHooks(opts);

    const commands = commandsOf(JSON.parse(written[0].content).hooks.PermissionRequest);
    expect(commands).toContain(FOREIGN_MARKED);
    expect(commands).toContain("squadrant gate claude permission-request");
    expect(recorded).toEqual([{ action: "left-foreign-gate", command: FOREIGN_MARKED }]);
    expect(log.mock.calls.some(([m]) => /foreign auto-gate/i.test(m) && /left untouched/i.test(m))).toBe(true);
  });

  it("(b2) gate mode absent + foreign present → foreign left untouched", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: { hooks: { PermissionRequest: [foreignEntry(FOREIGN_MARKED)] } },
    });
    installClaudeHooks(opts);
    const commands = commandsOf(JSON.parse(written[0].content).hooks.PermissionRequest);
    expect(commands).toContain(FOREIGN_MARKED);
  });

  it("(c) gate ON + no foreign handler → untouched (nothing recorded beyond our install)", () => {
    const recorded: Array<{ action: string; command: string }> = [];
    const { opts } = makeInstallOpts({
      existingSettings: { hooks: { PermissionRequest: [foreignEntry("my-tool permission-hook")] } },
    });
    opts.gateMode = "on";
    opts.recordGateAction = (e) => recorded.push(e);
    installClaudeHooks(opts);

    expect(recorded).toEqual([]);
  });

  it("(d) never removes a non-auto-gate handler (gate ON)", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: {
        hooks: {
          PermissionRequest: [
            foreignEntry("my-tool permission-hook"),
            foreignEntry("my-auto-gate decide --agent claude"),
          ],
        },
      },
    });
    opts.gateMode = "on";
    installClaudeHooks(opts);

    const commands = commandsOf(JSON.parse(written[0].content).hooks.PermissionRequest);
    expect(commands).toContain("my-tool permission-hook");
    expect(commands).toContain("my-auto-gate decide --agent claude");
  });
});

describe("installClaudeHooks — non-clobbering (D4: preserves existing hooks)", () => {
  it("preserves existing non-squadrant hooks in the same event array", () => {
    const userHook = { matcher: "*", hooks: [{ type: "command", command: "my-tool hook-stop" }] };
    const { opts, written } = makeInstallOpts({
      existingSettings: { hooks: { Stop: [userHook] } },
    });
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    const stopEntries = result.hooks.Stop;
    expect(stopEntries.some((e: unknown) =>
      (e as Record<string, unknown>).hooks &&
      ((e as Record<string, unknown>).hooks as unknown[]).some(
        (h: unknown) => (h as Record<string, unknown>).command === "my-tool hook-stop",
      ),
    )).toBe(true);
  });

  it("preserves unrelated top-level settings fields (model, permissions, etc.)", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: { model: "claude-sonnet-4-6", permissions: { allow: ["Bash(git:*)"] } },
    });
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.model).toBe("claude-sonnet-4-6");
    expect(result.permissions).toEqual({ allow: ["Bash(git:*)"] });
  });

  it("preserves hooks from other tools under the same event (namespacing)", () => {
    const cmuxHook = { matcher: "", hooks: [{ type: "command", command: "cmux hooks claude stop" }] };
    const { opts, written } = makeInstallOpts({
      existingSettings: { hooks: { Stop: [cmuxHook] } },
    });
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    const stopEntries = result.hooks.Stop;
    // cmux hook preserved
    expect(stopEntries.some((e: unknown) =>
      (e as Record<string, unknown>).hooks &&
      ((e as Record<string, unknown>).hooks as unknown[]).some(
        (h: unknown) => (h as Record<string, unknown>).command === "cmux hooks claude stop",
      ),
    )).toBe(true);
    // squadrant hook also added
    expect(stopEntries.some((e: unknown) =>
      (e as Record<string, unknown>).hooks &&
      ((e as Record<string, unknown>).hooks as unknown[]).some(
        (h: unknown) => (h as Record<string, unknown>).command === `${HOOK_CMD} claude stop`,
      ),
    )).toBe(true);
  });

  it("handles malformed JSON in settings file gracefully (writes nothing)", () => {
    const { opts, written } = makeInstallOpts({ existingRaw: "not-valid-json{{" });
    expect(() => installClaudeHooks(opts)).not.toThrow();
    expect(written).toHaveLength(0);
  });

  it("resets hooks when existing value is a non-object (e.g. null)", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: { hooks: null },
    });
    expect(() => installClaudeHooks(opts)).not.toThrow();
    expect(written).toHaveLength(1);
    const result = JSON.parse(written[0].content);
    expect(result.hooks.Stop).toBeDefined();
  });
});

// ── installClaudeHooks — #615 always verify + repair ──────────────────────────

describe("installClaudeHooks — #615 drift repair on an existing settings file", () => {
  it("repairs a squadrant hook missing from an existing settings file and logs a warning", () => {
    // Baseline: a full install, then simulate drift by dropping the
    // AskUserQuestion hook entry (#560 — the one that makes blocked-signalling work).
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    const drifted = JSON.parse(written[0].content);
    drifted.hooks.PreToolUse = (drifted.hooks.PreToolUse as Array<Record<string, unknown>>).filter(
      (e) => e.matcher !== "AskUserQuestion",
    );

    const log = vi.fn();
    const { opts: opts2, written: written2 } = makeInstallOpts({ existingSettings: drifted });
    opts2.log = log;
    installClaudeHooks(opts2);

    expect(written2).toHaveLength(1);
    const result = JSON.parse(written2[0].content);
    const hasAskQuestion = (result.hooks.PreToolUse as Array<Record<string, unknown>>).some(
      (e) => e.matcher === "AskUserQuestion",
    );
    expect(hasAskQuestion).toBe(true);
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls.some(([msg]) => /repaired/i.test(msg) && /warning/i.test(msg))).toBe(true);
  });

  it("does not log a repair warning on a fresh install (no prior settings file)", () => {
    const log = vi.fn();
    const { opts } = makeInstallOpts();
    opts.log = log;
    installClaudeHooks(opts);

    expect(log.mock.calls.some(([msg]) => /repaired/i.test(msg))).toBe(false);
  });
});

// ── installClaudeHooks — #615 opt-in claudeEnv overlay ─────────────────────────

describe("installClaudeHooks — #615 opt-in claudeEnv overlay", () => {
  it("deep-merges claudeEnv into settings.json env when configured", () => {
    const { opts, written } = makeInstallOpts();
    opts.claudeEnv = { CLAUDE_AFK_TIMEOUT_MS: "240000" };
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env).toEqual({ CLAUDE_AFK_TIMEOUT_MS: "240000" });
  });

  it("writes nothing to env when claudeEnv is absent", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env).toBeUndefined();
  });

  it("does not overwrite an existing conflicting user env key, and logs a warning", () => {
    const log = vi.fn();
    const { opts, written } = makeInstallOpts({
      existingSettings: { env: { CLAUDE_AFK_TIMEOUT_MS: "60000" } },
    });
    opts.claudeEnv = { CLAUDE_AFK_TIMEOUT_MS: "240000" };
    opts.log = log;
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env.CLAUDE_AFK_TIMEOUT_MS).toBe("60000");
    expect(log.mock.calls.some(([msg]) => /CLAUDE_AFK_TIMEOUT_MS/.test(msg))).toBe(true);
  });

  it("preserves an existing user env key that matches the claudeEnv value (no clobber, no warning)", () => {
    // Baseline: install hooks first so the second call has nothing left to repair —
    // isolates the assertion to env-only behavior.
    const { opts: baseline, written: baselineWritten } = makeInstallOpts();
    installClaudeHooks(baseline);
    const settled = JSON.parse(baselineWritten[0].content);
    settled.env = { CLAUDE_AFK_TIMEOUT_MS: "240000" };

    const log = vi.fn();
    const { opts, written } = makeInstallOpts({ existingSettings: settled });
    opts.claudeEnv = { CLAUDE_AFK_TIMEOUT_MS: "240000" };
    opts.log = log;
    installClaudeHooks(opts);

    // No hook drift and no env change ⇒ nothing to write.
    expect(written).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
  });

  it("adds new claudeEnv keys alongside preserved unrelated user env keys", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: { env: { SOME_OTHER_VAR: "keep-me" } },
    });
    opts.claudeEnv = { CLAUDE_AFK_TIMEOUT_MS: "240000" };
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env).toEqual({ SOME_OTHER_VAR: "keep-me", CLAUDE_AFK_TIMEOUT_MS: "240000" });
  });
});

// ── installClaudeHooks — subagent/small-fast model reconcile ───────────────────
//
// A custom/router upstream (e.g. opencode-go) only serves the routed model, so
// Claude's subagent + small/fast slots must name it too. A leftover Anthropic
// alias (`sonnet`) 400s every subagent/small call. On boot, align those two keys
// to ANTHROPIC_MODEL — but ONLY on a custom upstream, and never clobber a
// custom id the operator chose.

describe("installClaudeHooks — subagent/small-fast model reconcile", () => {
  const SUBAGENT = "CLAUDE_CODE_SUBAGENT_MODEL";
  const SMALL_FAST = "ANTHROPIC_SMALL_FAST_MODEL";

  /** A settings object with every squadrant hook already installed (no drift). */
  function settled(): Record<string, unknown> {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    return JSON.parse(written[0].content);
  }
  const withEnv = (env: Record<string, unknown>): Record<string, unknown> => ({
    ...settled(),
    env,
  });

  it("row 3: custom base URL + model, keys absent → both filled with ANTHROPIC_MODEL", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
        ANTHROPIC_MODEL: "deepseek-v4.1-flash",
      }),
    });
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env[SUBAGENT]).toBe("deepseek-v4.1-flash");
    expect(result.env[SMALL_FAST]).toBe("deepseek-v4.1-flash");
  });

  it("row 4: bare Claude alias → aligned to ANTHROPIC_MODEL and logged", () => {
    for (const alias of ["sonnet", "opus", "haiku", "Sonnet"]) {
      const log = vi.fn();
      const { opts, written } = makeInstallOpts({
        existingSettings: withEnv({
          ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
          ANTHROPIC_MODEL: "deepseek-v4.1-flash",
          [SUBAGENT]: alias,
        }),
      });
      opts.log = log;
      installClaudeHooks(opts);

      const result = JSON.parse(written[0].content);
      expect(result.env[SUBAGENT]).toBe("deepseek-v4.1-flash");
      expect(log.mock.calls.some(([m]) => m.includes(SUBAGENT))).toBe(true);
    }
  });

  it("row 4b: a claude-* id → aligned", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
        ANTHROPIC_MODEL: "deepseek-v4.1-flash",
        [SMALL_FAST]: "claude-sonnet-4-5",
      }),
    });
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env[SMALL_FAST]).toBe("deepseek-v4.1-flash");
  });

  it("row 5: a custom id → left untouched, skip logged", () => {
    const log = vi.fn();
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
        ANTHROPIC_MODEL: "deepseek-v4.1-flash",
        [SUBAGENT]: "deepseek-v4.1-flash",
        [SMALL_FAST]: "my-custom-small",
      }),
    });
    opts.log = log;
    installClaudeHooks(opts);

    // Nothing changed ⇒ nothing written.
    expect(written).toHaveLength(0);
    expect(log.mock.calls.some(([m]) => /untouched/i.test(m))).toBe(true);
  });

  it("row 6: official api.anthropic.com base URL → never touched (byte-for-byte)", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "https://api.anthropic.com",
        ANTHROPIC_MODEL: "claude-sonnet-4-5",
        [SUBAGENT]: "sonnet",
      }),
    });
    installClaudeHooks(opts);
    expect(written).toHaveLength(0);
  });

  it("row 6b: official base URL without a scheme → treated as non-custom (no-op)", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "api.anthropic.com",
        ANTHROPIC_MODEL: "claude-sonnet-4-5",
        [SUBAGENT]: "sonnet",
      }),
    });
    installClaudeHooks(opts);
    expect(written).toHaveLength(0);
  });

  it("row 2: no base URL → no env change (byte-for-byte)", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({ [SUBAGENT]: "sonnet" }),
    });
    installClaudeHooks(opts);
    expect(written).toHaveLength(0);
  });

  it("row 2b: custom base URL but no ANTHROPIC_MODEL → no env change", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
        [SUBAGENT]: "sonnet",
      }),
    });
    installClaudeHooks(opts);
    expect(written).toHaveLength(0);
  });

  it("row 8: idempotent — a second run writes nothing", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
        ANTHROPIC_MODEL: "deepseek-v4.1-flash",
        [SUBAGENT]: "sonnet",
      }),
    });
    installClaudeHooks(opts);
    const afterFirst = written[0].content;

    const { opts: opts2, written: written2 } = makeInstallOpts({ existingRaw: afterFirst });
    installClaudeHooks(opts2);
    expect(written2).toHaveLength(0);
  });

  it("row 9: does not clobber an unrelated user env key (claudeEnv precedence preserved)", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: {
        env: {
          ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
          ANTHROPIC_MODEL: "deepseek-v4.1-flash",
          CLAUDE_AFK_TIMEOUT_MS: "60000",
        },
      },
    });
    opts.claudeEnv = { CLAUDE_AFK_TIMEOUT_MS: "240000" };
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env.CLAUDE_AFK_TIMEOUT_MS).toBe("60000");
    // …while the reconcile still filled the subagent slot.
    expect(result.env[SUBAGENT]).toBe("deepseek-v4.1-flash");
  });

  it("reconciles a base URL + model supplied only by defaults.claudeEnv", () => {
    const { opts, written } = makeInstallOpts();
    opts.claudeEnv = {
      ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
      ANTHROPIC_MODEL: "deepseek-v4.1-flash",
      [SUBAGENT]: "sonnet",
    };
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env[SUBAGENT]).toBe("deepseek-v4.1-flash");
    expect(result.env[SMALL_FAST]).toBe("deepseek-v4.1-flash");
  });

  it("touches no other env key", () => {
    const { opts, written } = makeInstallOpts({
      existingSettings: withEnv({
        ANTHROPIC_BASE_URL: "https://opencode.ai/zen/go",
        ANTHROPIC_MODEL: "deepseek-v4.1-flash",
        ANTHROPIC_API_KEY: "sk-x",
        KEEP_ME: "1",
      }),
    });
    installClaudeHooks(opts);

    const result = JSON.parse(written[0].content);
    expect(result.env.ANTHROPIC_API_KEY).toBe("sk-x");
    expect(result.env.KEEP_ME).toBe("1");
    expect(Object.keys(result.env).sort()).toEqual(
      [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_MODEL",
        SMALL_FAST,
        SUBAGENT,
        "KEEP_ME",
      ].sort(),
    );
  });
});

// ── mapSubToLifecycle ─────────────────────────────────────────────────────────

describe("mapSubToLifecycle — pure mapping", () => {
  it("maps session-start → running", () => expect(mapSubToLifecycle("session-start")).toBe("running"));
  it("maps prompt-submit → running", () => expect(mapSubToLifecycle("prompt-submit")).toBe("running"));
  it("maps pre-tool-use → running", () => expect(mapSubToLifecycle("pre-tool-use")).toBe("running"));
  it("maps stop → idle", () => expect(mapSubToLifecycle("stop")).toBe("idle"));
  it("maps notification → needsInput", () => expect(mapSubToLifecycle("notification")).toBe("needsInput"));
  it("maps ask-question → needsInput", () => expect(mapSubToLifecycle("ask-question")).toBe("needsInput"));
  it("maps permission-request → needsInput (#760)", () => expect(mapSubToLifecycle("permission-request")).toBe("needsInput"));
  it("maps stop-failure → idle (#763, same coarse bucket as a normal turn-end)", () => expect(mapSubToLifecycle("stop-failure")).toBe("idle"));
  it("maps session-end → 'session-end' (teardown sentinel)", () => expect(mapSubToLifecycle("session-end")).toBe("session-end"));
  it("maps unknown sub → null (no-op)", () => {
    expect(mapSubToLifecycle("")).toBeNull();
    expect(mapSubToLifecycle("unknown-event")).toBeNull();
    expect(mapSubToLifecycle("Stop")).toBeNull();  // case-sensitive: Claude names vs aliases
  });
});

// ── NativeHookSource.handleHook ───────────────────────────────────────────────

describe("NativeHookSource — handleHook lifecycle state mapping", () => {
  it("session-start → state:running, alive:true, origin:agent", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("session-start", TASK_ID);

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ taskId: TASK_ID, state: "running", alive: true, origin: "agent" });
  });

  it("prompt-submit → state:running, alive:true", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("prompt-submit", TASK_ID);
    expect(reports[0]).toMatchObject({ state: "running", alive: true });
  });

  it("stop → state:idle, alive:true", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("stop", TASK_ID);
    expect(reports[0]).toMatchObject({ state: "idle", alive: true });
  });

  it("notification → state:needsInput, alive:true", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("notification", TASK_ID);
    expect(reports[0]).toMatchObject({ state: "needsInput", alive: true });
  });

  it("ask-question → state:needsInput, alive:true", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("ask-question", TASK_ID);
    expect(reports[0]).toMatchObject({ state: "needsInput", alive: true });
  });

  it("session-end → state:unknown, alive:false (teardown — anti-#2576)", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("session-end", TASK_ID);

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ state: "unknown", alive: false, origin: "agent" });
  });

  it("unknown sub → no report emitted", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("Stop", TASK_ID);   // wrong case — should be 'stop'
    src.handleHook("garbage", TASK_ID);
    src.handleHook("", TASK_ID);
    expect(reports).toHaveLength(0);
  });

  it("all reported snapshots carry origin:agent (never scan)", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    for (const sub of ["session-start", "prompt-submit", "pre-tool-use", "stop", "notification", "ask-question", "session-end"]) {
      src.handleHook(sub, TASK_ID);
    }
    for (const snap of reports) {
      expect(snap.origin).toBe("agent");
    }
  });
});

describe("NativeHookSource — handleHook payload extraction", () => {
  it("notification with payload.message → detail.note", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("notification", TASK_ID, undefined, { message: "Claude needs your permission" });

    expect(reports[0].detail?.note).toBe("Claude needs your permission");
  });

  it("notification with no message → no detail", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("notification", TASK_ID, undefined, {});

    expect(reports[0].detail).toBeUndefined();
  });

  it("pre-tool-use with payload.tool_name → detail.tool", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("pre-tool-use", TASK_ID, undefined, { tool_name: "Bash" });

    expect(reports[0].detail?.tool).toBe("Bash");
  });

  it("pre-tool-use with no tool_name → no detail", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("pre-tool-use", TASK_ID, undefined, {});

    expect(reports[0].detail).toBeUndefined();
  });

  it("stop with any payload → no detail (only notification and pre-tool-use extract detail)", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("stop", TASK_ID, undefined, { message: "some message" });

    expect(reports[0].detail).toBeUndefined();
  });

  it("null payload → no detail, no throw", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    expect(() => src.handleHook("notification", TASK_ID, undefined, null)).not.toThrow();
    expect(reports[0].detail).toBeUndefined();
  });
});

describe("NativeHookSource — handleHook pid", () => {
  it("carries pid when provided", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("stop", TASK_ID, 99001);

    expect(reports[0].pid).toBe(99001);
  });

  it("omits pid when not provided", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.handleHook("stop", TASK_ID);

    expect(reports[0].pid).toBeUndefined();
  });
});

describe("NativeHookSource — handleHook before start() (no deps)", () => {
  it("is a no-op — does not throw", () => {
    const { src } = makeSource();
    expect(() => src.handleHook("stop", TASK_ID)).not.toThrow();
  });
});

describe("NativeHookSource — at timestamp", () => {
  it("snapshot at field is a positive number (epoch ms)", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    const before = Date.now();
    src.handleHook("stop", TASK_ID);
    const after = Date.now();

    expect(reports[0].at).toBeGreaterThanOrEqual(before);
    expect(reports[0].at).toBeLessThanOrEqual(after);
  });
});

// ── NativeHookSource — snapshot() liveness floor ─────────────────────────────

describe("NativeHookSource — snapshot()", () => {
  it("returns the last-reported snapshot for a known taskId", () => {
    const { src } = makeSource();
    const { deps } = makeDeps();
    src.start(deps);
    src.handleHook("stop", TASK_ID);

    const snap = src.snapshot(TASK_ID);
    expect(snap).toBeDefined();
    expect(snap?.state).toBe("idle");
    expect(snap?.taskId).toBe(TASK_ID);
  });

  it("returns undefined for an unknown taskId", () => {
    const { src } = makeSource();
    const { deps } = makeDeps();
    src.start(deps);

    expect(src.snapshot("never-seen")).toBeUndefined();
  });

  it("reflects the latest handleHook call when called multiple times", () => {
    const { src } = makeSource();
    const { deps } = makeDeps();
    src.start(deps);
    src.handleHook("session-start", TASK_ID);
    src.handleHook("stop", TASK_ID);

    expect(src.snapshot(TASK_ID)?.state).toBe("idle");
  });

  it("cache is cleared on stop()", () => {
    const { src } = makeSource();
    const { deps } = makeDeps();
    src.start(deps);
    src.handleHook("stop", TASK_ID);
    src.stop();

    expect(src.snapshot(TASK_ID)).toBeUndefined();
  });
});

// ── NativeHookSource — LifecycleSource interface: start/stop ─────────────────

describe("NativeHookSource — start/stop", () => {
  it("does not report after stop()", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.stop();
    src.handleHook("stop", TASK_ID);

    expect(reports).toHaveLength(0);
  });

  it("resumes reporting after start() is called again", () => {
    const { src } = makeSource();
    const { deps, reports } = makeDeps();
    src.start(deps);
    src.stop();
    src.start(deps);
    src.handleHook("stop", TASK_ID);

    expect(reports).toHaveLength(1);
  });

  it("name is 'native-hook'", () => {
    const { src } = makeSource();
    expect(src.name).toBe("native-hook");
  });
});

// ── NativeHookSource — install() ─────────────────────────────────────────────

describe("NativeHookSource — install()", () => {
  it("delegates to installClaudeHooks and returns the settings path", () => {
    const { src, written } = makeSource();
    const returned = src.install();

    expect(returned).toBe(SETTINGS_PATH);
    expect(written).toHaveLength(1);
  });

  it("#615: forwards the source-level log into installClaudeHooks when hookInstall.log is unset", () => {
    const log = vi.fn();
    const written: Array<{ path: string; content: string }> = [];
    const src = new NativeHookSource({
      log,
      hookInstall: {
        settingsPath: SETTINGS_PATH,
        hookCmd: HOOK_CMD,
        readFile: () => "not-valid-json{{",
        writeFile: (p, c) => written.push({ path: p, content: c }),
      },
    });
    src.install();

    expect(log).toHaveBeenCalledWith(expect.stringContaining("cannot read or parse"));
  });

  it("install() is idempotent when called twice", () => {
    const { opts, written } = makeInstallOpts();
    const src1 = new NativeHookSource({ hookInstall: opts });
    src1.install();
    const afterFirst = written[0].content;

    const { opts: opts2, written: written2 } = makeInstallOpts({ existingRaw: afterFirst });
    const src2 = new NativeHookSource({ hookInstall: opts2 });
    src2.install();

    expect(written2).toHaveLength(0);
  });
});

describe("NativeHookSource — health() (B4)", () => {
  it("reports inactive before start()", () => {
    const { src } = makeSource();
    expect(src.health()).toEqual({ active: false, error: null });
  });

  it("reports active after start(), inactive after stop() (never errors — purely push-driven)", () => {
    const { src } = makeSource();
    const { deps } = makeDeps();
    src.start(deps);
    expect(src.health()).toEqual({ active: true, error: null });
    src.stop();
    expect(src.health()).toEqual({ active: false, error: null });
  });
});

// #1109: the captain-ops core has its own SessionStart command (own additionalContext string).
describe("installClaudeHooks — captain-core (#1109)", () => {
  const CORE = `${HOOK_CMD} claude captain-core`;
  const cmds = (s: Record<string, any>) => (s.hooks.SessionStart as { hooks: { command: string }[] }[]).flatMap((e) => e.hooks.map((h) => h.command));

  it("adds the entry and repairs it when missing, idempotently", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    const s = JSON.parse(written[0].content);
    expect(cmds(s)).toContain(CORE);
    s.hooks.SessionStart = s.hooks.SessionStart.filter((e: { hooks: { command: string }[] }) => !e.hooks.some((h) => h.command === CORE));
    const second = makeInstallOpts({ existingSettings: s });
    installClaudeHooks(second.opts);
    const repaired = JSON.parse(second.written[0].content);
    expect(cmds(repaired).filter((c) => c === CORE)).toHaveLength(1);
    const third = makeInstallOpts({ existingSettings: repaired });
    installClaudeHooks(third.opts);
    expect(third.written).toHaveLength(0);
  });
});

// #982: the operator profile has its own SessionStart command so it is its own additionalContext string.
describe("installClaudeHooks — profile-session-start (#982)", () => {
  const PROFILE = `${HOOK_CMD} claude profile-session-start`;
  const commands = (s: Record<string, any>, ev: string) =>
    (s.hooks[ev] as { hooks: { command: string }[] }[]).flatMap((e) => e.hooks.map((h) => h.command));

  it("adds the profile SessionStart entry next to the lifecycle one", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    const cmds = commands(JSON.parse(written[0].content), "SessionStart");
    expect(cmds).toContain(PROFILE);
    expect(cmds).toContain(`${HOOK_CMD} claude session-start`);
  });

  it("repairs a missing profile entry without touching non-squadrant entries, and is idempotent", () => {
    const { opts, written } = makeInstallOpts();
    installClaudeHooks(opts);
    const s = JSON.parse(written[0].content);
    s.hooks.SessionStart = s.hooks.SessionStart.filter((e: { hooks: { command: string }[] }) => !e.hooks.some((h) => h.command === PROFILE));
    s.hooks.SessionStart.push({ matcher: "", hooks: [{ type: "command", command: "my-own-hook" }] });
    const second = makeInstallOpts({ existingSettings: s });
    installClaudeHooks(second.opts);
    const repaired = JSON.parse(second.written[0].content);
    expect(commands(repaired, "SessionStart")).toEqual(expect.arrayContaining([PROFILE, "my-own-hook"]));
    expect(commands(repaired, "SessionStart").filter((c) => c === PROFILE)).toHaveLength(1);
    const third = makeInstallOpts({ existingSettings: repaired });
    installClaudeHooks(third.opts);
    expect(third.written).toHaveLength(0);
  });
});

// packages/core/src/__tests__/launchd.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));
import { execFileSync } from "node:child_process";
import { renderPlist, LABEL, kickstartArgv, sanitizePathForPlist, programArgsBlock, AGENT_BINS, resolveAgentBinDirs, buildDaemonPath, isOperatorInitiatedCommand, OPERATOR_INITIATED_COMMANDS, parseProgramArgs, detectForeignInstall, isVersionUpgrade, isReadOnlyCrewCommand, READ_ONLY_CREW_SUBCOMMANDS, isReadOnlyTopLevelCommand, READ_ONLY_TOP_LEVEL_COMMANDS, decideForeignInstall, printForeignInstallError, printVersionUpgradeNotice, parseLaunchctlStderrPath, parseLaunchctlSpawnType } from "../launchd.js";
import { daemonLogPath } from "@squadrant/shared";

describe("launchd plist", () => {
  it("renders a KeepAlive RunAtLoad plist pointing at the daemon entry", () => {
    const xml = renderPlist("/usr/local/bin/node", "/opt/squadrant/dist/control/squadrantd.js");
    expect(xml).toContain(`<string>${LABEL}</string>`);
    expect(xml).toContain("<key>KeepAlive</key>");
    expect(xml).toContain("<true/>");
    expect(xml).toContain("<key>RunAtLoad</key>");
    expect(xml).toContain("/opt/squadrant/dist/control/squadrantd.js");
  });

  it("sets ThrottleInterval so a crash can't tight-respawn (red-team #2)", () => {
    const xml = renderPlist("/usr/local/bin/node", "/opt/squadrant/dist/control/squadrantd.js");
    expect(xml).toMatch(/<key>ThrottleInterval<\/key><integer>\d+<\/integer>/);
  });

  it("bakes PATH into EnvironmentVariables so launchd headless spawn resolves (red-team #3)", () => {
    const p = "/Users/me/.nvm/versions/node/v24/bin:/Applications/cmux.app/Contents/Resources/bin:/usr/bin";
    const xml = renderPlist("/usr/local/bin/node", "/opt/squadrant/dist/control/squadrantd.js", p);
    expect(xml).toContain("<key>EnvironmentVariables</key>");
    expect(xml).toContain(`<key>PATH</key><string>${p}</string>`);
  });

  // t47: unset means "Standard", which launchd throttles: under load the daemon answered too late.
  it("asks launchd for the priority of an interactive program", () => {
    expect(renderPlist("/n", "/d/squadrantd.js")).toContain("<key>ProcessType</key><string>Interactive</string>");
  });
  it("reads the loaded spawn type from `launchctl print`", () => {
    expect(parseLaunchctlSpawnType("\tspawn type = daemon (3)\n\tpid = 1\n")).toBe("daemon");
    expect(parseLaunchctlSpawnType("\tspawn type = interactive (4)\n")).toBe("interactive");
    expect(parseLaunchctlSpawnType("\tpid = 1\n")).toBeNull();
  });

  it("#983 6a: points launchd's stdout/stderr at logsRoot(), not ~/.config", () => {
    const xml = renderPlist("/n", "/d/squadrantd.js");
    expect(xml).toContain(`<key>StandardErrorPath</key><string>${daemonLogPath()}</string>`);
    expect(xml).toContain(`<key>StandardOutPath</key><string>${daemonLogPath()}</string>`);
    expect(xml).not.toContain(".config/squadrant/squadrantd.log");
  });

  it("#983 6a: parseLaunchctlStderrPath reads the log path launchd actually loaded", () => {
    const out = "gui/501/x = {\n\tactive count = 1\n\tstderr path = /Users/me/.config/squadrant/squadrantd.log\n\tpid = 42\n}";
    expect(parseLaunchctlStderrPath(out)).toBe("/Users/me/.config/squadrant/squadrantd.log");
    expect(parseLaunchctlStderrPath("no such line")).toBeNull();
  });

  it("XML-escapes a PATH containing special chars", () => {
    const xml = renderPlist("/n", "/d/squadrantd.js", "/a&b:/c<d>");
    expect(xml).toContain("<string>/a&amp;b:/c&lt;d&gt;</string>");
    expect(xml).not.toContain("/a&b:/c<d>");
  });

  // Follow-up bug: ensureDaemon ran on EVERY squadrant invocation and
  // `kickstart -k` killed+restarted a healthy daemon each time (orphaning
  // in-flight headless crew). -k must be used ONLY when the plist changed.
  it("kickstartArgv: no -k when plist unchanged (don't bounce a healthy daemon)", () => {
    const t = `gui/501/${LABEL}`;
    expect(kickstartArgv(t, false)).toEqual(["kickstart", t]);
    expect(kickstartArgv(t, false)).not.toContain("-k");
  });

  it("kickstartArgv: -k only when plist changed (force reload of new config)", () => {
    const t = `gui/501/${LABEL}`;
    expect(kickstartArgv(t, true)).toEqual(["kickstart", "-k", t]);
  });

  // Hotfix 2026-05-21: ensureDaemon was killing the running daemon on every
  // CLI invocation because Claude Code shells inject ~/.claude/plugins/cache/*
  // bin dirs into PATH, making renderPlist's output differ from a fresh shell's
  // → plistChanged=true → kickstart -k. The fix strips those ephemeral entries
  // before baking PATH into the plist.
  it("sanitizePathForPlist: produces identical output across captain vs fresh shells", () => {
    const fresh = "/Users/me/.nvm/versions/node/v24/bin:/usr/local/bin:/usr/bin";
    const captain =
      "/Users/me/.claude/plugins/cache/foo/bin:/Users/me/.nvm/versions/node/v24/bin:/Users/me/.claude/plugins/cache/bar/bin:/usr/local/bin:/usr/bin";
    expect(sanitizePathForPlist(captain)).toBe(sanitizePathForPlist(fresh));
  });

  // cmux injects a per-pane shim dir (~/.cmuxterm/cmux-cli-shims/<panel-uuid>)
  // into every pane's PATH, so two panes never agreed on the plist and every
  // command warned that the daemon config was out of date.
  it("sanitizePathForPlist: produces identical output across cmux panes", () => {
    const paneA = "/Users/me/.cmuxterm/cmux-cli-shims/A4685B5A-2E48-4801-ACC7-801E09C3F2DE:/usr/local/bin:/usr/bin";
    const paneB = "/Users/me/.cmuxterm/cmux-cli-shims/EB52E049-2988-4AA1-AEB5-FDE1867F5FEA:/usr/local/bin:/usr/bin";
    expect(sanitizePathForPlist(paneA)).toBe("/usr/local/bin:/usr/bin");
    expect(sanitizePathForPlist(paneA)).toBe(sanitizePathForPlist(paneB));
  });

  // fnm gives every shell its own ~/.local/state/fnm_multishells/<pid>_<ts>/bin,
  // deleted when that shell exits — same per-shell drift as the cmux shims.
  it("sanitizePathForPlist: produces identical output across fnm shells", () => {
    const shellA = "/Users/me/.local/state/fnm_multishells/8530_1791345090499/bin:/usr/local/bin:/usr/bin";
    const shellB = "/Users/me/.local/state/fnm_multishells/69286_1791359792501/bin:/usr/local/bin:/usr/bin";
    expect(sanitizePathForPlist(shellA)).toBe("/usr/local/bin:/usr/bin");
    expect(sanitizePathForPlist(shellA)).toBe(sanitizePathForPlist(shellB));
  });

  it("sanitizePathForPlist: dedupes while preserving first-occurrence order", () => {
    expect(sanitizePathForPlist("/a:/b:/a:/c::/b")).toBe("/a:/b:/c");
  });

  it("XML-escapes interpolated values so a special-char home dir stays well-formed", () => {
    const xml = renderPlist("/Users/O&M/bin/node", "/x/<y>/squadrantd.js");
    expect(xml).toContain("/Users/O&amp;M/bin/node");
    expect(xml).toContain("/x/&lt;y&gt;/squadrantd.js");
    // No raw &/< from interpolation should survive inside <string> values.
    expect(xml).not.toContain("/Users/O&M/bin/node");
    expect(xml).not.toContain("/x/<y>/squadrantd.js");
    // The only `&` occurrences are well-formed entities.
    expect(xml.replace(/&(amp|lt|gt|quot);/g, "")).not.toContain("&");
  });

  // programArgsBlock: used by ensureDaemon to detect semantic drift (PATH vs
  // program-args changes). Only program-arg changes warrant a full restart.
  it("programArgsBlock renders an XML array with both escaped entries", () => {
    expect(programArgsBlock("/usr/local/bin/node", "/opt/squadrant/dist/control/squadrantd.js")).toBe(
      "<array><string>/usr/local/bin/node</string><string>/opt/squadrant/dist/control/squadrantd.js</string></array>"
    );
  });

  it("programArgsBlock escapes special chars like renderPlist does", () => {
    expect(programArgsBlock("/u&s/r/bin/<node>", "/x/y/z.js")).toBe(
      "<array><string>/u&amp;s/r/bin/&lt;node&gt;</string><string>/x/y/z.js</string></array>"
    );
  });

  it("programArgsBlock matches the actual array emitted by renderPlist", () => {
    const xml = renderPlist("/nvm/v24/bin/node", "/dist/squadrantd.js");
    expect(xml).toContain(programArgsBlock("/nvm/v24/bin/node", "/dist/squadrantd.js"));
  });
});

// #636: cold-start / post-upgrade escape hatch — a human explicitly typing
// `squadrant launch` or `squadrant init` is authorized the same as a captain
// marker, even with no SQUADRANT_ROLE set. Everything else stays unauthorized.
describe("isOperatorInitiatedCommand (#636)", () => {
  it("authorizes 'launch' and 'init'", () => {
    expect(isOperatorInitiatedCommand("launch")).toBe(true);
    expect(isOperatorInitiatedCommand("init")).toBe(true);
  });

  it("does NOT authorize 'heal' — heal daemon bypasses this gate entirely via reregisterDaemon", () => {
    expect(isOperatorInitiatedCommand("heal")).toBe(false);
  });

  it("does NOT authorize crew, status, or any other subcommand", () => {
    expect(isOperatorInitiatedCommand("crew")).toBe(false);
    expect(isOperatorInitiatedCommand("status")).toBe(false);
    expect(isOperatorInitiatedCommand("dashboard")).toBe(false);
  });

  it("does NOT authorize a missing/undefined argv[2] (bare `squadrant` invocation)", () => {
    expect(isOperatorInitiatedCommand(undefined)).toBe(false);
  });

  it("OPERATOR_INITIATED_COMMANDS is exactly {launch, init} — deliberately small", () => {
    expect([...OPERATOR_INITIATED_COMMANDS].sort()).toEqual(["init", "launch"]);
  });
});

// #670: ensureDaemon must never seize a plist that belongs to a DIFFERENT
// squadrant install (e.g. a rival npm-global copy). parseProgramArgs reads
// what's currently registered; detectForeignInstall decides whether it's
// safe to overwrite.
describe("parseProgramArgs", () => {
  it("round-trips the nodeBin and daemonEntry rendered by renderPlist", () => {
    const xml = renderPlist("/usr/local/bin/node", "/opt/squadrant/dist/squadrantd.js");
    expect(parseProgramArgs(xml)).toEqual({
      nodeBin: "/usr/local/bin/node",
      daemonEntry: "/opt/squadrant/dist/squadrantd.js",
    });
  });

  it("XML-unescapes special characters", () => {
    const xml = renderPlist("/Users/O&M/bin/node", "/x/<y>/squadrantd.js");
    expect(parseProgramArgs(xml)).toEqual({
      nodeBin: "/Users/O&M/bin/node",
      daemonEntry: "/x/<y>/squadrantd.js",
    });
  });

  it("returns null when ProgramArguments is missing", () => {
    expect(parseProgramArgs("<plist><dict></dict></plist>")).toBeNull();
  });

  it("returns null for garbage input", () => {
    expect(parseProgramArgs("not xml at all")).toBeNull();
  });
});

describe("detectForeignInstall (#670)", () => {
  const thisEntry = "/Users/me/Library/pnpm/global/5/.pnpm/squadrant@0.18.0/dist/squadrantd.js";
  const rivalEntry = "/Users/me/.nvm/versions/node/v24.6.0/lib/node_modules/squadrant/dist/squadrantd.js";

  it("returns null when there is nothing currently registered (parsed=null)", () => {
    expect(detectForeignInstall(null, thisEntry, true)).toBeNull();
  });

  it("returns null when the registered entry IS this install (no conflict)", () => {
    expect(detectForeignInstall({ daemonEntry: thisEntry }, thisEntry, true)).toBeNull();
  });

  it("returns null when the registered entry differs but no longer exists on disk (stale — safe to reclaim)", () => {
    expect(detectForeignInstall({ daemonEntry: rivalEntry }, thisEntry, false)).toBeNull();
  });

  it("flags a foreign install when the registered entry differs AND still exists on disk", () => {
    const result = detectForeignInstall({ daemonEntry: rivalEntry }, thisEntry, true);
    expect(result).toEqual({ registeredEntry: rivalEntry, thisEntry, isUpgrade: false });
  });

  it("classifies a same-manager version bump as isUpgrade=true", () => {
    const upgraded = "/Users/me/Library/pnpm/global/5/.pnpm/squadrant@0.19.3/dist/squadrantd.js";
    const result = detectForeignInstall({ daemonEntry: thisEntry }, upgraded, true);
    expect(result).toEqual({ registeredEntry: thisEntry, thisEntry: upgraded, isUpgrade: true });
  });
});

describe("isVersionUpgrade (#752)", () => {
  it("classifies pnpm's per-version store path bump as an upgrade", () => {
    expect(isVersionUpgrade(
      "/Users/me/Library/pnpm/global/5/.pnpm/squadrant@0.19.2/node_modules/squadrant/dist/squadrantd.js",
      "/Users/me/Library/pnpm/global/5/.pnpm/squadrant@0.19.3/node_modules/squadrant/dist/squadrantd.js",
    )).toBe(true);
  });

  it("classifies a same-shape npm-store version bump as an upgrade", () => {
    expect(isVersionUpgrade(
      "/Users/me/.npm-global/store/squadrant@0.19.2/dist/squadrantd.js",
      "/Users/me/.npm-global/store/squadrant@0.19.3/dist/squadrantd.js",
    )).toBe(true);
  });

  it("keeps refusing when the manager root truly differs (npm vs pnpm)", () => {
    expect(isVersionUpgrade(
      "/Users/me/Library/pnpm/global/5/.pnpm/squadrant@0.19.2/node_modules/squadrant/dist/squadrantd.js",
      "/Users/me/.nvm/versions/node/v24.6.0/lib/node_modules/squadrant/dist/squadrantd.js",
    )).toBe(false);
  });

  it("keeps refusing when more than one path segment differs", () => {
    expect(isVersionUpgrade(
      "/Users/me/Library/pnpm/global/5/.pnpm/squadrant@0.19.2/node_modules/squadrant/dist/squadrantd.js",
      "/Users/other/Library/pnpm/global/5/.pnpm/squadrant@0.19.3/node_modules/squadrant/dist/squadrantd.js",
    )).toBe(false);
  });

  it("keeps refusing when the differing segment isn't a <name>@<version> pair", () => {
    expect(isVersionUpgrade(
      "/Users/me/Library/pnpm/global/5/.pnpm/squadrant/node_modules/squadrant/dist/squadrantd.js",
      "/Users/me/Library/pnpm/global/6/.pnpm/squadrant/node_modules/squadrant/dist/squadrantd.js",
    )).toBe(false);
  });

  it("keeps refusing when the <name> prefix itself differs across the two versioned segments", () => {
    expect(isVersionUpgrade(
      "/Users/me/.pnpm/other-pkg@0.19.2/dist/squadrantd.js",
      "/Users/me/.pnpm/squadrant@0.19.3/dist/squadrantd.js",
    )).toBe(false);
  });

  it("returns false for identical paths (not a difference at all)", () => {
    const p = "/Users/me/.pnpm/squadrant@0.19.2/dist/squadrantd.js";
    expect(isVersionUpgrade(p, p)).toBe(false);
  });
});

describe("decideForeignInstall (#752)", () => {
  const registeredEntry = "/Users/me/.pnpm/squadrant@0.19.2/dist/squadrantd.js";
  const thisEntry = "/Users/me/.pnpm/squadrant@0.19.3/dist/squadrantd.js";

  it("proceeds with the one-line upgrade notice when isUpgrade=true", () => {
    const decision = decideForeignInstall({ registeredEntry, thisEntry, isUpgrade: true });
    expect(decision.proceed).toBe(true);
    expect(decision.message).toBe(printVersionUpgradeNotice({ registeredEntry, thisEntry, isUpgrade: true }));
    expect(decision.message).not.toContain("refusing to restart");
  });

  it("refuses with the full #670 banner when isUpgrade=false", () => {
    const decision = decideForeignInstall({ registeredEntry, thisEntry, isUpgrade: false });
    expect(decision.proceed).toBe(false);
    expect(decision.message).toBe(printForeignInstallError({ registeredEntry, thisEntry, isUpgrade: false }));
    expect(decision.message).toContain("refusing to restart");
  });
});

describe("isReadOnlyCrewCommand (#752)", () => {
  it("recognizes crew list/read/tasks as read-only", () => {
    for (const sub of READ_ONLY_CREW_SUBCOMMANDS) {
      expect(isReadOnlyCrewCommand(["node", "squadrant", "crew", sub])).toBe(true);
    }
  });

  it("does not treat mutating crew subcommands as read-only", () => {
    expect(isReadOnlyCrewCommand(["node", "squadrant", "crew", "spawn"])).toBe(false);
    expect(isReadOnlyCrewCommand(["node", "squadrant", "crew", "close"])).toBe(false);
    expect(isReadOnlyCrewCommand(["node", "squadrant", "crew", "signal"])).toBe(false);
  });

  it("does not treat other top-level commands as read-only", () => {
    expect(isReadOnlyCrewCommand(["node", "squadrant", "heal", "daemon"])).toBe(false);
    expect(isReadOnlyCrewCommand(["node", "squadrant", "launch"])).toBe(false);
  });

  it("handles a bare `crew` invocation with no subcommand", () => {
    expect(isReadOnlyCrewCommand(["node", "squadrant", "crew"])).toBe(false);
  });
});

describe("isReadOnlyTopLevelCommand (#669)", () => {
  it("recognizes sessions/whoami as read-only", () => {
    for (const cmd of READ_ONLY_TOP_LEVEL_COMMANDS) {
      expect(isReadOnlyTopLevelCommand(["node", "squadrant", cmd])).toBe(true);
    }
  });

  it("never reconciles the daemon for `squadrant mcp` (started by every session, #1029)", () => {
    expect(isReadOnlyTopLevelCommand(["node", "squadrant", "mcp"])).toBe(true);
  });

  it("never reconciles the daemon from a hook (it runs on every tool call)", () => {
    expect(isReadOnlyTopLevelCommand(["node", "squadrant", "hooks", "claude", "stop"])).toBe(true);
  });

  it("never reconciles the daemon for `squadrant workspace` (file-backed, and the daemon itself starts its daily pass, #1268)", () => {
    expect(isReadOnlyTopLevelCommand(["node", "squadrant", "workspace", "find", "x"])).toBe(true);
  });

  it("does not treat mutating top-level commands as read-only", () => {
    expect(isReadOnlyTopLevelCommand(["node", "squadrant", "launch"])).toBe(false);
    expect(isReadOnlyTopLevelCommand(["node", "squadrant", "crew", "spawn"])).toBe(false);
    expect(isReadOnlyTopLevelCommand(["node", "squadrant", "heal", "daemon"])).toBe(false);
  });

  it("handles a bare invocation with no subcommand", () => {
    expect(isReadOnlyTopLevelCommand(["node", "squadrant"])).toBe(false);
  });
});

describe("resolveAgentBinDirs", () => {
  beforeEach(() => {
    vi.mocked(execFileSync).mockReset();
  });

  it("resolves available agent binaries and returns their dirnames", () => {
    vi.mocked(execFileSync).mockImplementation((cmd: string, args: readonly string[] | undefined) => {
      if (cmd === "which" && args?.[0] === "cmux") return "/Applications/cmux.app/Contents/Resources/bin/cmux\n";
      if (cmd === "which" && args?.[0] === "claude") return "/Users/me/.npm-global/bin/claude\n";
      if (cmd === "which" && args?.[0] === "opencode") return "/Users/me/.npm-global/bin/opencode\n";
      throw new Error("not found");
    });
    const dirs = resolveAgentBinDirs();
    expect(dirs).toContain("/Applications/cmux.app/Contents/Resources/bin");
    expect(dirs).toContain("/Users/me/.npm-global/bin");
    // codex, gemini, node — not found, skipped
    expect(dirs.length).toBe(2);
  });

  it("skips missing binaries without error", () => {
    vi.mocked(execFileSync).mockImplementation(() => { throw new Error("not found"); });
    expect(resolveAgentBinDirs()).toEqual([]);
  });

  it("dedupes when multiple binaries resolve to the same directory", () => {
    vi.mocked(execFileSync).mockImplementation((cmd: string, args: readonly string[] | undefined) => {
      if (args?.[0] === "node" || args?.[0] === "opencode") return "/Users/me/.npm-global/bin/node\n";
      throw new Error("not found");
    });
    const dirs = resolveAgentBinDirs();
    expect(dirs).toEqual(["/Users/me/.npm-global/bin"]);
  });
});

describe("buildDaemonPath", () => {
  beforeEach(() => {
    vi.mocked(execFileSync).mockReset();
  });

  it("prepends agent bin dirs to sanitized path", () => {
    vi.mocked(execFileSync).mockImplementation((cmd: string, args: readonly string[] | undefined) => {
      if (cmd === "which" && args?.[0] === "claude") return "/opt/homebrew/bin/claude\n";
      if (cmd === "which" && args?.[0] === "node") return "/Users/me/.nvm/versions/node/v24/bin/node\n";
      throw new Error("not found");
    });
    const result = buildDaemonPath("/usr/bin:/bin");
    expect(result).toContain("/opt/homebrew/bin");
    expect(result).toContain("/Users/me/.nvm/versions/node/v24/bin");
    expect(result).toContain("/usr/bin");
    expect(result).toContain("/bin");
    expect(result.startsWith("/opt/homebrew/bin")).toBe(true);
  });

  it("still strips plugin-cache directories from shell PATH", () => {
    vi.mocked(execFileSync).mockImplementation((cmd: string, args: readonly string[] | undefined) => {
      if (cmd === "which" && args?.[0] === "node") return "/usr/local/bin/node\n";
      throw new Error("not found");
    });
    const result = buildDaemonPath("/usr/bin:/Users/me/.claude/plugins/cache/foo/bin:/bin");
    expect(result).not.toContain(".claude/plugins");
    expect(result).toContain("/usr/bin");
    expect(result).toContain("/bin");
  });

  it("drops a cmux per-pane shim dir even when `which` resolves an agent to it", () => {
    vi.mocked(execFileSync).mockImplementation((cmd: string, args: readonly string[] | undefined) => {
      if (cmd === "which" && args?.[0] === "claude") return "/Users/me/.cmuxterm/cmux-cli-shims/EB52E049/claude\n";
      throw new Error("not found");
    });
    const result = buildDaemonPath("/Users/me/.cmuxterm/cmux-cli-shims/EB52E049:/Users/me/.local/bin:/usr/bin");
    expect(result).toBe("/Users/me/.local/bin:/usr/bin");
  });

  it("drops an fnm per-shell dir even when `which node` resolves to it", () => {
    vi.mocked(execFileSync).mockImplementation((cmd: string, args: readonly string[] | undefined) => {
      if (cmd === "which" && args?.[0] === "node") return "/Users/me/.local/state/fnm_multishells/8530_1/bin/node\n";
      throw new Error("not found");
    });
    const result = buildDaemonPath("/Users/me/.local/state/fnm_multishells/8530_1/bin:/Users/me/.local/share/fnm/aliases/default/bin:/usr/bin");
    expect(result).toBe("/Users/me/.local/share/fnm/aliases/default/bin:/usr/bin");
  });

  it("returns sanitized path unchanged when no agent binaries found", () => {
    vi.mocked(execFileSync).mockImplementation(() => { throw new Error("not found"); });
    expect(buildDaemonPath("/usr/bin:/bin")).toBe("/usr/bin:/bin");
  });

  it("output is deterministic (stable order, deduped)", () => {
    vi.mocked(execFileSync).mockImplementation((cmd: string, args: readonly string[] | undefined) => {
      if (cmd === "which" && args?.[0] === "cmux") return "/opt/bin/cmux\n";
      if (cmd === "which" && args?.[0] === "node") return "/usr/local/bin/node\n";
      throw new Error("not found");
    });
    const a = buildDaemonPath("/usr/bin:/opt/bin:/bin");
    const b = buildDaemonPath("/usr/bin:/opt/bin:/bin");
    expect(a).toBe(b);
    // /opt/bin from shell PATH is deduped against the cmux agent dir
    expect(a).toBe("/opt/bin:/usr/local/bin:/usr/bin:/bin");
  });
});

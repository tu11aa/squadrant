import { Command } from "commander";
import { execSync } from "node:child_process";
import fs from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { cachedMinSafeWarning } from "@squadrant/shared";
import { installedVersion } from "./update.js";
import { loadConfig, kbConfigs, workspacePath, stateRoot, legacyStateDir, stateSeedMarkerPath, daemonLogPath, resolveHome, USER_KB, type SquadrantConfig } from "@squadrant/shared";
import { styleReport, formatStyleRow, kbDir, legacyIndexHint, findLegacyKbs, findLegacyOverlays, loadedDaemonLogPath, LABEL, defaultIsPidAlive } from "@squadrant/core";
import { compatManifest, type ToolEntry } from "@squadrant/shared";
import { checkToolCompat } from "@squadrant/shared";
import { createCmuxDriver, RuntimeRegistry, createCmuxNotifier, NotifierRegistry, createObsidianDriver, WorkspaceRegistry } from "@squadrant/workspaces";
import { printServiceHealth } from "@squadrant/patrol";
import { queryHealth } from "../lib/query-health.js";
import { ensureIndexCache } from "./knowledge-doctor.js";
import { claudeMemDoctorLines, defaultProbe, fixClaudeMem, type ClaudeMemProbe } from "./claude-mem-doctor.js";
import { migrateKb } from "../lib/migrate-kb.js";
import { dashboardDoctorLine, readDashboardState } from "../lib/dashboard-child.js";
import { danglingRefs, refSites, type DanglingRef } from "../lib/ref-sweep.js";
import {
  createCursorEmitter,
  createCodexEmitter,
  createGeminiEmitter,
  createOpencodeEmitter,
  createClaudeEmitter,
  ProjectionRegistry,
} from "@squadrant/agents";

export function commandExists(cmd: string): boolean {
  try {
    execSync(`which ${cmd}`, { stdio: "ignore" });
    return true;
  } catch {
    // harmless: not installed is what the doctor shows
    return false;
  }
}

function claudeVersionOk(): boolean {
  try {
    const version = execSync("claude --version", { encoding: "utf-8" }).trim();
    const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!match) return false;
    const [major, minor, patch] = match.slice(1).map(Number);
    const [minMajor, minMinor, minPatch] = compatManifest.tools.claude.min.split(".").map(Number);
    return (
      major > minMajor ||
      (major === minMajor && minor > minMinor) ||
      (major === minMajor && minor === minMinor && patch >= minPatch)
    );
  } catch {
    // harmless: not known to be new enough is what the doctor shows
    return false;
  }
}

function settingsHaveAgentTeams(): boolean {
  try {
    const home = process.env.HOME || "";
    const settings = JSON.parse(
      fs.readFileSync(`${home}/.claude/settings.json`, "utf-8"),
    );
    return settings?.env?.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS === "1";
  } catch {
    // harmless: not switched on is what the doctor shows
    return false;
  }
}

function pluginInstalled(pluginKey: string): boolean {
  try {
    const home = process.env.HOME || "";
    const plugins = JSON.parse(
      fs.readFileSync(
        `${home}/.claude/plugins/installed_plugins.json`,
        "utf-8",
      ),
    );
    return pluginKey in (plugins?.plugins || {});
  } catch {
    // harmless: not installed is what the doctor shows
    return false;
  }
}

function nodeVersionOk(): boolean {
  const major = parseInt(process.versions.node.split(".")[0], 10);
  const [minMajor] = compatManifest.tools.node.min.split(".").map(Number);
  return major >= minMajor;
}

function tryGetVersion(cmd: string): string {
  try {
    return execSync(`${cmd} --version`, { encoding: "utf-8" }).trim();
  } catch {
    // harmless: no version is what the doctor shows
    return "";
  }
}

// #670-C: surface duplicate global installs (npm + pnpm + yarn each claim
// their own daemon entry, and one flip-flops the other's launchd plist).

export interface GlobalInstallCandidate {
  manager: "npm" | "pnpm" | "yarn";
  packageJsonPath: string;
}

/** Pure: turn resolved global-root paths into squadrant/package.json candidates. */
export function candidateGlobalInstalls(roots: { npm?: string; pnpm?: string; yarn?: string }): GlobalInstallCandidate[] {
  const out: GlobalInstallCandidate[] = [];
  if (roots.npm) out.push({ manager: "npm", packageJsonPath: path.join(roots.npm, "squadrant", "package.json") });
  if (roots.pnpm) out.push({ manager: "pnpm", packageJsonPath: path.join(roots.pnpm, "squadrant", "package.json") });
  if (roots.yarn) out.push({ manager: "yarn", packageJsonPath: path.join(roots.yarn, "node_modules", "squadrant", "package.json") });
  return out;
}

export interface DetectedInstall {
  manager: string;
  packageJsonPath: string;
  version: string;
}

/** Pure: keep only candidates whose package.json actually resolves a version. */
export function findInstalledSquadrants(
  candidates: GlobalInstallCandidate[],
  readVersion: (packageJsonPath: string) => string | null,
): DetectedInstall[] {
  const out: DetectedInstall[] = [];
  for (const c of candidates) {
    const version = readVersion(c.packageJsonPath);
    if (version) out.push({ manager: c.manager, packageJsonPath: c.packageJsonPath, version });
  }
  return out;
}

/** Pure: null when there's nothing to warn about (0 or 1 install found). */
export function formatDuplicateInstallWarning(installs: DetectedInstall[]): string | null {
  if (installs.length <= 1) return null;
  const lines = installs.map((i) => `    ${i.manager}: ${i.packageJsonPath} (v${i.version})`);
  return (
    `Multiple squadrant installs detected:\n${lines.join("\n")}\n` +
    "    Two installs fight over the daemon plist (#670) — uninstall the one you don't use, then run `squadrant heal daemon`."
  );
}

function readPackageVersion(packageJsonPath: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    // harmless: no version is what the doctor shows
    return null;
  }
}

function tryGetGlobalRoot(cmd: string, args: string[]): string | undefined {
  try {
    return execSync(`${cmd} ${args.join(" ")}`, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    // harmless: this package manager is not installed
    return undefined;
  }
}

/** Exported for unit testing. */
export function check(label: string, pass: boolean, hint?: string): boolean {
  const icon = pass ? chalk.green("✔ PASS") : chalk.red("✘ FAIL");
  console.log(`  ${icon}  ${label}`);
  if (!pass && hint) {
    console.log(`         ${chalk.cyan("→")} ${chalk.dim(hint)}`);
  }
  return pass;
}

/** Exact install hints for the optional Claude Code plugins. Exported for unit testing. */
export const OPTIONAL_PLUGIN_HINTS = {
  superpowers: "In Claude Code, run: /plugin install superpowers@claude-plugins-official",
  context7: "In Claude Code, run: /plugin install context7@claude-plugins-official",
  claudeMem: "In Claude Code, run: /plugin marketplace add thedotmack/claude-mem  then  /plugin install claude-mem@thedotmack",
};

/**
 * Optional dependency: a miss is a WARN (non-blocking), never a FAIL. Returns
 * whether it is present; callers do NOT add the result to the pass/fail totals,
 * so a WARN is neutral (neither a PASS nor a FAIL).
 * Exported for unit testing.
 */
export function checkOptional(label: string, present: boolean, enables: string, hint: string): boolean {
  if (present) {
    console.log(`  ${chalk.green("✔ PASS")}  ${label}`);
  } else {
    console.log(`  ${chalk.yellow("⚠ WARN")}  ${label} ${chalk.dim(`(optional — ${enables})`)}`);
    console.log(`         ${chalk.cyan("→")} ${chalk.dim(hint)}`);
  }
  return present;
}

/** #983: legacy spoke/hub layout still holding exchange data, and projects with no workspace dir yet. Warn only. */
export function workspaceDoctorLines(cfg: SquadrantConfig): { label: string; ok: boolean; hint?: string; warnOnly?: boolean }[] {
  const pending = migrateKb(cfg, { dryRun: true })
    .filter((r) => r.action.startsWith("would-") && (r.kb.startsWith("workspace:") || r.kb === "archive"));
  const lines: { label: string; ok: boolean; hint?: string; warnOnly?: boolean }[] = [];
  if (pending.length) {
    lines.push({
      label: `spoke/hub layout not yet migrated: ${pending.length} item(s) to move to ~/squadrant/workspace or archive`,
      ok: false, warnOnly: true, hint: "run: squadrant migrate kb --dry-run, then squadrant migrate kb (deletes nothing)",
    });
  }
  for (const name of Object.keys(cfg.projects ?? {})) {
    const exists = fs.existsSync(workspacePath(name));
    lines.push({ label: `workspace dir for '${name}' ${exists ? "exists" : "missing"}`, ok: exists, warnOnly: true, hint: `created on the next: squadrant launch ${name}` });
  }
  return lines;
}

/** #896: rules-KB doctor lines. Empty when no KB is configured, so users without a KB see no new FAILs (#876). */
export function knowledgeDoctorLines(
  cfg: SquadrantConfig,
  hasCommand: (cmd: string) => boolean,
): { label: string; ok: boolean; hint?: string; warnOnly?: boolean }[] {
  const kbs = Object.keys(kbConfigs(cfg));
  const legacy = findLegacyKbs(cfg);
  const overlays = findLegacyOverlays(cfg);
  if (!kbs.length && !legacy.length && !overlays.length) return [];
  const lines: { label: string; ok: boolean; hint?: string; warnOnly?: boolean }[] = [{
    label: "markitdown installed (rules KB conversion)",
    ok: hasCommand("markitdown"),
    hint: "pip install 'markitdown[all]'",
    warnOnly: true,
  }];
  if (legacy.length) {
    lines.push({
      label: `knowledge bases still under <hubVault>/knowledge/: ${legacy.join(", ")}`,
      ok: false, warnOnly: true, hint: "run: squadrant knowledge migrate (moves to ~/squadrant/kb, deletes nothing)",
    });
  }
  if (overlays.length) {
    lines.push({
      label: `project rule overlays still under <spokeVault>/knowledge/rules/: ${overlays.join(", ")}`,
      ok: false, warnOnly: true, hint: "run: squadrant knowledge migrate (moves to <kb>/projects/<p>/rules, deletes nothing)",
    });
  }
  for (const kb of kbs.filter((k) => k !== USER_KB)) {
    const dir = kbDir(cfg, kb);
    if (!fs.existsSync(dir)) {
      lines.push({ label: `KB '${kb}' exists`, ok: false, hint: `knowledge base not found at ${dir} — run: squadrant knowledge init ${kb}` });
      continue;
    }
    // K8: the index is a derived cache; a missing or corrupt one is rebuilt, not reported as a failure.
    const { problem } = ensureIndexCache(cfg, kb);
    lines.push({ label: problem ? `KB '${kb}' index cache rebuilt (${problem})` : `KB '${kb}' index cache valid`, ok: true });
    const legacy = legacyIndexHint(dir, kb);
    if (legacy) lines.push({ label: `KB '${kb}' still has index.json (no longer used; the index is a cache now)`, ok: false, warnOnly: true, hint: `run: ${legacy}` });
  }
  return lines;
}

/**
 * D5: a project with no group and no `knowledgeHome` falls to the `personal` KB. One that looks open source (a `docs/`
 * dir and a LICENSE file) probably wants its knowledge in the repo. Suggests only; never writes config.
 */
export function knowledgeHomeDoctorLines(cfg: SquadrantConfig): { label: string; hint: string }[] {
  const lines: { label: string; hint: string }[] = [];
  for (const [name, pc] of Object.entries(cfg.projects)) {
    if (pc.group || pc.knowledgeHome) continue;
    const repo = resolveHome(pc.path);
    let entries: string[] = [];
    try { entries = fs.readdirSync(repo); } catch { /* harmless: the repository is not there, and another check shows it */ continue; }
    if (!entries.some((f) => /^licen[cs]e/i.test(f)) || !fs.statSync(path.join(repo, "docs"), { throwIfNoEntry: false })?.isDirectory()) continue;
    lines.push({
      label: `project '${name}' has no knowledge home and would use the 'personal' KB`,
      hint: `it looks open source (docs/ + LICENSE); to keep its knowledge in the repo, add to the config: { "projects": { "${name}": { "knowledgeHome": "repo:docs" } } }`,
    });
  }
  return lines;
}

/**
 * #983 6a: state moved from ~/.config/squadrant to stateRoot(). Warn (never
 * FAIL) while the legacy dir still holds data, and while launchd still writes
 * the daemon log to the pre-move path (only a re-bootstrap moves it).
 */
export function stateDoctorLines(o: {
  root: string; legacy: string; loadedLogPath: string | null; desiredLogPath: string;
}): { label: string; ok: boolean; hint?: string; warnOnly: true }[] {
  const lines: { label: string; ok: boolean; hint?: string; warnOnly: true }[] = [];
  let legacyHasData = false;
  try {
    // files only: `migrate kb` archives the files and leaves the (empty) dirs behind
    legacyHasData = fs.readdirSync(o.legacy, { recursive: true, withFileTypes: true }).some((e) => !e.isDirectory());
  } catch { /* harmless: there is no old folder */ }
  if (legacyHasData && path.resolve(o.legacy) !== path.resolve(o.root)) {
    lines.push({
      label: `legacy state dir still holds data: ${o.legacy}`, ok: false, warnOnly: true,
      hint: fs.existsSync(stateSeedMarkerPath(o.root))
        ? `already copied to ${o.root}; nothing reads it now. Archive it with: squadrant migrate kb (moves it under ~/squadrant/archive/<date>/config/, deletes nothing)`
        : `not copied yet. Restart the daemon (squadrant heal daemon) to copy it into ${o.root}`,
    });
  }
  if (o.loadedLogPath !== null && o.loadedLogPath !== o.desiredLogPath) {
    lines.push({
      label: `daemon log still written to ${o.loadedLogPath}`, ok: false, warnOnly: true,
      hint: `run: squadrant heal daemon (reloads the launchd plist; the log moves to ${o.desiredLogPath})`,
    });
  }
  return lines;
}

/**
 * #998: cited home paths that no longer exist, one warning per site with at most `limit`
 * file:line entries (`limit` Infinity: all of them). Read-only; warn only.
 */
export function refDoctorLines(refs: DanglingRef[], limit = 5): { label: string; hint: string; items: string[] }[] {
  const bySite = new Map<string, DanglingRef[]>();
  for (const r of refs) bySite.set(r.site, [...(bySite.get(r.site) ?? []), r]);
  return [...bySite].map(([site, rs]) => {
    const items = rs.slice(0, limit).map((r) => `${r.file}:${r.line}  ${r.ref}`);
    if (rs.length > limit) items.push(`… and ${rs.length - limit} more (squadrant doctor --verbose lists all)`);
    return {
      label: `${rs.length} dangling path reference(s) in ${site}`,
      hint: "moved it? run: squadrant migrate path <old> <new> (rewrites the references, backs up the originals)",
      items,
    };
  });
}

/** #884: WARN lines for an installed-but-broken claude-mem; a PASS line when healthy. Exported for unit testing. */
export async function printClaudeMemHealth(probe: ClaudeMemProbe): Promise<void> {
  const lines = await claudeMemDoctorLines(probe);
  if (lines.length === 0) console.log(`  ${chalk.green("✔ PASS")}  claude-mem healthy (Bun, database, worker)`);
  for (const l of lines) {
    console.log(`  ${chalk.yellow("⚠ WARN")}  ${l.label}`);
    console.log(`         ${chalk.cyan("→")} ${chalk.dim(l.hint)}`);
  }
  if (lines.some((l) => l.label.includes("Bun runtime"))) {
    console.log(`         ${chalk.cyan("→")} ${chalk.dim("or opt in: squadrant doctor --fix claude-mem")}`);
  }
}

export const doctorCommand = new Command("doctor")
  .description("Check system health and prerequisites")
  .option("-v, --verbose", "list every dangling path reference, not just the first 5 per site")
  .option("--fix <what>", "opt-in fix; only 'claude-mem' (installs Bun via Homebrew if missing)")
  .action(async (opts: { verbose?: boolean; fix?: string }) => {
    if (opts.fix !== undefined) {
      if (opts.fix !== "claude-mem") { console.error("--fix supports only: claude-mem"); process.exit(1); }
      fixClaudeMem(defaultProbe(), console.log);
      return;
    }
    console.log(chalk.bold("\nSquadrant Doctor\n"));

    // #1150: below the release's minSafe floor (cached; no network).
    try {
      const w = cachedMinSafeWarning({ config: loadConfig(), currentVersion: installedVersion() });
      if (w) console.log(chalk.yellow(`${w}\n`));
    } catch { /* harmless: only a hint; the check of the config says what is wrong */ }

    const results: boolean[] = [];

    results.push(check("Claude Code installed", commandExists("claude"),
      "Install from: https://claude.ai/code"));
    results.push(check(`Claude Code version >= ${compatManifest.tools.claude.min}`, claudeVersionOk(),
      `Update Claude Code to >= ${compatManifest.tools.claude.min}`));
    checkOptional("Obsidian installed", commandExists("obsidian") || fs.existsSync("/Applications/Obsidian.app"),
      "viewer for the hub vault; the vault is plain Markdown", "Install from: https://obsidian.md");
    results.push(check("Node.js >= 18", nodeVersionOk(),
      "Install from: https://nodejs.org"));
    results.push(
      check(
        "Agent Teams enabled (CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1)",
        settingsHaveAgentTeams(),
        "Run: squadrant init  (enables automatically), or add to shell profile: export CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1",
      ),
    );
    checkOptional("Plugin: superpowers", pluginInstalled("superpowers@claude-plugins-official"),
      "enables the systematic-debugging skill used by side.debug sessions", OPTIONAL_PLUGIN_HINTS.superpowers);
    const claudeMemOn = checkOptional("Plugin: claude-mem", pluginInstalled("claude-mem@thedotmack"),
      "adds a claude-mem tier to `squadrant handoff facts`", OPTIONAL_PLUGIN_HINTS.claudeMem);
    if (claudeMemOn) await printClaudeMemHealth(defaultProbe());
    checkOptional("Plugin: context7", pluginInstalled("context7@claude-plugins-official"),
      "library docs lookup inside Claude Code", OPTIONAL_PLUGIN_HINTS.context7);

    const config = loadConfig();

    const runtimes = new RuntimeRegistry({ cmux: createCmuxDriver() });
    const probeResults = await runtimes.probeAll();

    // Global runtime must be installed
    const globalRuntimeName = config.runtime ?? "cmux";
    const globalProbe = probeResults[globalRuntimeName];
    results.push(check(
      `Runtime '${globalRuntimeName}' installed`,
      !!globalProbe?.installed,
      globalRuntimeName === "cmux"
        ? "Install: npm install -g cmux  or download from https://cmux.dev"
        : undefined,
    ));

    // Any project-level override must also be installed
    const overrides = new Set<string>();
    for (const proj of Object.values(config.projects)) {
      if (proj.runtime && proj.runtime !== globalRuntimeName) overrides.add(proj.runtime);
    }
    for (const runtimeName of overrides) {
      const probe = probeResults[runtimeName];
      results.push(check(
        `Runtime '${runtimeName}' installed (project override)`,
        !!probe?.installed,
      ));
    }

    // Probe workspace providers
    const workspaces = new WorkspaceRegistry({ obsidian: createObsidianDriver });
    const hubDriver = workspaces.hub(config);
    const hubProbe = await hubDriver.probe();
    results.push(check(
      `Workspace '${config.workspace ?? "obsidian"}' — hub reachable`,
      hubProbe.installed && hubProbe.rootExists,
      "Run: squadrant init  to scaffold the hub vault",
    ));

    for (const l of workspaceDoctorLines(config)) {
      if (!l.ok) console.log(`  ${chalk.yellow("! WARN")}  ${l.label}${l.hint ? chalk.dim(` → ${l.hint}`) : ""}`);
      else results.push(check(l.label, l.ok));
    }

    // Probe notifier providers
    const notifiers = new NotifierRegistry({ cmux: createCmuxNotifier });
    const notifierProbes = await notifiers.probeAll();
    for (const [name, probe] of Object.entries(notifierProbes)) {
      results.push(check(
        `Notifier '${name}' installed`,
        probe.installed,
      ));
      if (probe.installed) {
        results.push(check(
          `Notifier '${name}' reachable`,
          probe.reachable,
        ));
      }
    }

    // Probe projection targets
    console.log(chalk.bold("\nProjection"));
    const projectionRegistry = new ProjectionRegistry({
      cursor: createCursorEmitter,
      codex: createCodexEmitter,
      gemini: createGeminiEmitter,
      opencode: createOpencodeEmitter,
      claude: createClaudeEmitter,
    });
    for (const name of projectionRegistry.list()) {
      const emitter = projectionRegistry.get(name);
      const [userDest] = emitter.destinations("user");
      if (!userDest) continue;
      const dir = path.dirname(userDest.path);
      let status: string;
      try {
        await stat(dir);
        status = chalk.green("✓ dir writable");
      } catch {
        // harmless: the doctor shows it on this line
        status = chalk.yellow("! dir missing (will be created on emit)");
      }
      console.log(`  ${name.padEnd(10)} ${userDest.path} — ${status}`);
    }

    try {
      const cfgForKb = loadConfig();
      for (const l of knowledgeDoctorLines(cfgForKb, commandExists)) {
        if (l.warnOnly && !l.ok) console.log(`  ${chalk.yellow("! WARN")}  ${l.label}${l.hint ? chalk.dim(` → ${l.hint}`) : ""}`);
        else results.push(check(l.label, l.ok, l.hint));
      }
      for (const l of knowledgeHomeDoctorLines(cfgForKb)) console.log(`  ${chalk.yellow("! WARN")}  ${l.label}${chalk.dim(` → ${l.hint}`)}`);
    } catch { /* harmless: no config yet — the config check below reports it */ }

    const dash = dashboardDoctorLine(readDashboardState(stateRoot()), defaultIsPidAlive);
    if (dash) console.log(`  ${dash.ok ? chalk.green("✔ OK  ") : chalk.yellow("! WARN")}  ${dash.label}${dash.hint ? chalk.dim(` → ${dash.hint}`) : ""}`);

    const stateLines = stateDoctorLines({
      root: stateRoot(), legacy: legacyStateDir(),
      loadedLogPath: loadedDaemonLogPath(`gui/${process.getuid?.() ?? 0}/${LABEL}`), desiredLogPath: daemonLogPath(),
    });
    for (const l of stateLines) console.log(`  ${chalk.yellow("! WARN")}  ${l.label}${l.hint ? chalk.dim(` → ${l.hint}`) : ""}`);

    for (const l of refDoctorLines(danglingRefs(refSites(config)), opts.verbose ? Infinity : 5)) {
      console.log(`  ${chalk.yellow("! WARN")}  ${l.label}${chalk.dim(` → ${l.hint}`)}`);
      for (const item of l.items) console.log(chalk.dim(`         ${item}`));
    }

    results.push(
      check(
        "Squadrant config exists",
        fs.existsSync(
          process.env.SQUADRANT_CONFIG ||
            `${process.env.HOME}/.config/squadrant/config.json`,
        ),
        "Run: squadrant init",
      ),
    );

    const passed = results.filter(Boolean).length;
    const total = results.length;

    console.log(
      `\n${passed === total ? chalk.green("All checks passed") : chalk.yellow(`${passed}/${total} checks passed`)}\n`,
    );

    // #670-C: warn (non-blocking) when more than one global install is found —
    // whichever one runs a captain command will keep flip-flopping the other's
    // launchd plist registration.
    const installCandidates = candidateGlobalInstalls({
      npm: tryGetGlobalRoot("npm", ["root", "-g"]),
      pnpm: tryGetGlobalRoot("pnpm", ["root", "-g"]),
      yarn: tryGetGlobalRoot("yarn", ["global", "dir"]),
    });
    const duplicateWarning = formatDuplicateInstallWarning(findInstalledSquadrants(installCandidates, readPackageVersion));
    if (duplicateWarning) {
      console.log(`\n${chalk.yellow("⚠ WARN")}  ${duplicateWarning}`);
    }

    // #77 service-health: live per-component liveness from the daemon. Printed
    // before the prereq-fail exit so a degraded install still shows what is up.
    printServiceHealth(await queryHealth());

    // Non-blocking version compat drift for every tool in the manifest.
    // Tools not installed are skipped silently; only drift (below min / above
    // lastVerified) produces a warning line — nothing here causes an exit.
    console.log(chalk.bold("\nTool Version Compat\n"));
    const toolVersionMap: Record<string, string> = {
      cmux:     probeResults["cmux"]?.version ?? "",
      claude:   tryGetVersion("claude"),
      node:     process.versions.node,
      codex:    tryGetVersion("codex"),
      gemini:   tryGetVersion("gemini"),
      opencode: tryGetVersion("opencode"),
    };
    for (const [name, entry] of Object.entries(compatManifest.tools) as [string, ToolEntry][]) {
      const version = toolVersionMap[name] ?? "";
      if (!version) continue;
      const warn = checkToolCompat(name, version, entry);
      if (warn) {
        console.log(`  ${chalk.yellow("⚠ WARN")}  ${name}: ${warn}`);
      } else {
        console.log(`  ${chalk.green("✔ OK  ")}  ${name}: ${version}`);
      }
    }

    // #1129: the operator style section each role/agent got at launch (opt-in; "no style" everywhere = nothing changes).
    console.log(chalk.bold("\nOperator Style\n"));
    for (const r of styleReport(config)) console.log(`  ${r.ids.length ? (r.delivered ? chalk.green("✔") : chalk.yellow("⚠")) : chalk.gray("○")} ${formatStyleRow(r)}`);

    if (results.some((r) => !r)) {
      process.exit(1);
    }

    // --- Agent Probes ---
    console.log(chalk.bold("\nAgent Drivers\n"));

    const { createClaudeDriver, createCodexDriver, createGeminiDriver, createOpencodeDriver, CapabilityRegistry } = await import("@squadrant/agents");

    const agentDrivers = {
      claude: createClaudeDriver(),
      codex: createCodexDriver(),
      gemini: createGeminiDriver(),
      opencode: createOpencodeDriver(),
    };

    const registry = new CapabilityRegistry(agentDrivers);
    await registry.probeAll();

    for (const [name, driver] of Object.entries(agentDrivers)) {
      const probe = registry.getProbeResult(name);
      if (!probe || !probe.installed) {
        console.log(`  ${chalk.gray("○ SKIP")}  ${name} — not installed`);
        continue;
      }
      const caps = probe.capabilities.join(", ");
      console.log(`  ${chalk.green("✔ FOUND")} ${name} ${chalk.gray(probe.version)} — [${caps}]`);
    }

    // Show role assignments from config
    if (config.defaults.roles) {
      console.log(chalk.bold("\nRole Assignments\n"));
      for (const [role, assignment] of Object.entries(config.defaults.roles)) {
        const validation = registry.validateRole(assignment.agent, role as any);
        const statusIcon = validation.allowed ? chalk.green("✔") : chalk.red("✘");
        const warns = validation.missingPreferred.length > 0
          ? chalk.yellow(` (missing preferred: ${validation.missingPreferred.join(", ")})`)
          : "";
        console.log(`  ${statusIcon} ${role}: ${assignment.agent}${assignment.model ? ` (${assignment.model})` : ""}${warns}`);
        if (!validation.allowed && validation.reason) {
          console.log(`    ${chalk.red(validation.reason)}`);
        }
      }
    }
  });

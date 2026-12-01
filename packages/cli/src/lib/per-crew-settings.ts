import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { mergeClaudeHooks } from "@squadrant/agents";

/**
 * Bash permission allowlist for crews running under `--permission-mode
 * acceptEdits` (Phase 2a). acceptEdits auto-accepts file edits but still
 * prompts on EVERY shell command. Without this, the Phase 2b pane probe fires
 * CREW BLOCKED on every commit/install/test/grep = notification spam.
 *
 * Conservative by design: two tiers —
 *   1. Read-only inspection (ps, ls, grep, jq, …) — never mutates anything.
 *   2. Safe-but-mutating dev ops (git commit, npm install, vitest, …) — needed
 *      for normal crew work; scoped to safe subcommands.
 * Genuinely risky ops (`git reset --hard`, `git config`, `rm`, `curl`, `wget`,
 * `sudo`, `kill`, unknown binaries, out-of-workspace writes) STILL prompt and
 * surface as CREW BLOCKED. No blanket `Bash(*)`.
 *
 * Syntax: `Bash(<prefix>:*)` allows any command whose text starts with
 * <prefix>. Patterns match the raw command string — NOT the resolved binary.
 *
 * Known limitation: commands with a leading env-var assignment
 * (e.g. `SQUADRANT_CREW_TASK_ID=x sleep 5`) still prompt because the line
 * starts with the variable name, not the command. This is rare and acceptable;
 * it's not a bug.
 */
export const CREW_PERMISSION_ALLOWLIST: readonly string[] = [
  // git — read + safe mutations (reset/clean/config intentionally excluded)
  "Bash(git status:*)",
  "Bash(git add:*)",
  "Bash(git commit:*)",
  "Bash(git push:*)",
  "Bash(git pull:*)",
  "Bash(git fetch:*)",
  "Bash(git checkout:*)",
  "Bash(git branch:*)",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git stash:*)",
  "Bash(git restore:*)",
  // git — read-only queries (no-mutation subcommands)
  "Bash(git show:*)",
  "Bash(git rev-parse:*)",
  "Bash(git remote -v:*)",
  "Bash(git stash list:*)",
  // npm / npx — installs + script/test/build runners
  "Bash(npm install:*)",
  "Bash(npm ci:*)",
  "Bash(npm run:*)",
  "Bash(npm test:*)",
  "Bash(npm ls:*)",
  "Bash(npm view:*)",
  "Bash(npx vitest:*)",
  "Bash(npx tsc:*)",
  // direct runners
  "Bash(node:*)",
  "Bash(node --version:*)",
  "Bash(vitest:*)",
  "Bash(tsc:*)",
  // pnpm
  "Bash(pnpm ls:*)",
  // process / system read — non-interactive, read-only
  "Bash(ps:*)",
  "Bash(pgrep:*)",
  "Bash(lsof:*)",
  "Bash(top -l:*)",
  "Bash(uptime:*)",
  "Bash(whoami:*)",
  "Bash(uname:*)",
  "Bash(date:*)",
  "Bash(env:*)",
  "Bash(sysctl:*)",
  // file read / navigation
  "Bash(ls:*)",
  "Bash(cat:*)",
  "Bash(head:*)",
  "Bash(tail:*)",
  "Bash(wc:*)",
  "Bash(grep:*)",
  "Bash(rg:*)",
  "Bash(find:*)",
  "Bash(pwd:*)",
  "Bash(stat:*)",
  "Bash(file:*)",
  "Bash(realpath:*)",
  "Bash(basename:*)",
  "Bash(dirname:*)",
  "Bash(du:*)",
  "Bash(df:*)",
  "Bash(tree:*)",
  // read-only text processing
  "Bash(sort:*)",
  "Bash(uniq:*)",
  "Bash(cut:*)",
  "Bash(tr:*)",
  "Bash(jq:*)",
  "Bash(diff:*)",
  "Bash(column:*)",
  // harmless utilities
  "Bash(echo:*)",
  "Bash(which:*)",
  "Bash(true:*)",
  "Bash(sleep:*)",
  "Bash(printf:*)",
];

/**
 * Pure: rewrite the three pre-rebrand `cockpit` tokens left in a Claude Code
 * settings file by the claude-cockpit era. The hook command especially fails
 * with "cockpit: command not found" on every captain/crew turn-end. Token-
 * scoped (NOT a blanket cockpit→squadrant) so unrelated patterns like
 * `Bash(cockpit:*)` are left untouched. Idempotent — a second pass is a no-op.
 *
 * This is the runtime self-heal counterpart to the one-time migration sweep
 * (scripts/migrate-to-squadrant.sh step 4.6): `writePerCrewSettingsLocal`
 * applies it to a project's settings.local.json on every crew spawn, so a
 * project that drifted (or was never swept) repairs itself the next time a
 * crew launches in it.
 */
export function healStaleCockpitRefs(raw: string): string {
  return raw
    .replaceAll("cockpit crew _hook", "squadrant crew _hook")
    .replaceAll(".config/cockpit", ".config/squadrant")
    .replaceAll("cockpit-hub", "squadrant-hub");
}

/**
 * Pure: the `--allow` rules a spawn actually gets. Outside an autopilot run the caller's validated rules apply as
 * given. During an ACTIVE run the permission envelope is the operator's (`autopilot start --crew-allow`): every
 * crew gets it automatically, and the captain may not widen it (a captain granting its crews permissions is
 * exactly what auto mode refuses, and rightly so).
 */
export function resolveCrewAllow(o: { requested: readonly string[]; shared?: boolean; runActive: boolean; runAllow?: readonly string[] }): string[] | undefined {
  const requested = parseCrewAllowRules(o.requested);
  if (requested.problems.length) throw new Error(`Invalid --allow:\n  - ${requested.problems.join("\n  - ")}`);
  if (!o.runActive) {
    if (!requested.rules.length) return undefined;
    // The rules go into <spawn cwd>/.claude/settings.local.json: in a crew's own worktree that is per crew, in a
    // --shared spawn it is the project's root file, shared with every session and never cleaned up.
    if (o.shared) throw new Error("--allow cannot be combined with --shared: the rules would land in the project's shared settings");
    return requested.rules;
  }
  const granted = new Set(o.runAllow ?? []);
  const widening = requested.rules.filter((r) => !granted.has(r));
  if (widening.length) {
    throw new Error(`An autopilot run is active: crew permissions are set by the operator (autopilot start --crew-allow). Not granted for this run: ${widening.join(", ")}`);
  }
  if (!granted.size) return undefined;
  if (o.shared) throw new Error("This run grants crew permissions, which cannot be applied to a --shared crew (its settings file is the project's shared one). Spawn it without --shared.");
  return [...granted];
}

/**
 * Pure: merge the crew permission allowlist into a settings object's
 * `permissions.allow`, de-duplicating and preserving any existing entries and
 * sibling permission keys (deny/ask). Never mutates the input.
 */
export function mergeCrewPermissions(settings: Record<string, unknown>, extraAllow: readonly string[] = []): Record<string, unknown> {
  const next = structuredClone(settings ?? {});
  const permissions = (next.permissions ??= {}) as { allow?: unknown };
  const existing = Array.isArray(permissions.allow) ? (permissions.allow as string[]) : [];
  permissions.allow = [...new Set([...existing, ...CREW_PERMISSION_ALLOWLIST, ...extraAllow])];
  return next;
}

/** Binaries a per-spawn `--allow` rule may never grant: they escalate, delete, fetch-and-run or open a shell. */
const FORBIDDEN_ALLOW_BINARIES = new Set(["sudo", "su", "rm", "dd", "mkfs", "curl", "wget", "ssh", "scp", "eval", "exec", "bash", "sh", "zsh", "fish", "python", "python3", "perl", "ruby", "chmod", "chown", "kill", "pkill", "killall", "launchctl", "osascript", "open", "npm", "npx", "pnpm", "yarn", "node"]);

/**
 * Pure: validate per-spawn `--allow` rules for `squadrant crew spawn`. A rule is `Bash(<command prefix>)` or
 * `Bash(<command prefix>:*)` with a binary AND a subcommand (so `gh pr create` is fine, `gh` or `*` is not), and
 * never one of the escalating binaries above. A bare `gh pr create` is accepted as shorthand for `Bash(gh pr create:*)`.
 */
export function parseCrewAllowRules(rules: readonly string[]): { rules: string[]; problems: string[] } {
  const out: string[] = [];
  const problems: string[] = [];
  for (const raw of rules) {
    const r = raw.trim();
    const m = /^Bash\((.+?)(?::\*)?\)$/.exec(r);
    const prefix = (m ? m[1] : r).trim();
    if (!prefix) { problems.push(`empty rule`); continue; }
    if (/[*()|;&`$<>\n]/.test(prefix)) { problems.push(`'${raw}': no wildcards, pipes, substitutions or separators in the command prefix`); continue; }
    const words = prefix.split(/\s+/);
    if (words.length < 2) { problems.push(`'${raw}': name a subcommand too (e.g. 'gh pr create'), not just '${words[0]}'`); continue; }
    if (FORBIDDEN_ALLOW_BINARIES.has(words[0])) { problems.push(`'${raw}': '${words[0]}' cannot be granted per spawn`); continue; }
    out.push(`Bash(${words.join(" ")}:*)`);
  }
  return { rules: [...new Set(out)], problems };
}

/**
 * Write a Claude `--settings`-compatible JSON file containing the squadrant
 * Stop/SubagentStop/SessionEnd hooks merged onto an empty base. Per-crew
 * scoping (one file per spawned task) keeps the hook out of the user's
 * global `~/.claude/settings.json` — captain/command Claude sessions are
 * untouched. Returns the absolute path to the written file.
 */
export function writePerCrewSettings(o: {
  stateRoot: string;
  project: string;
  taskId: string;
  hookCmd?: string;
}): string {
  const dir = join(o.stateRoot, o.project, o.taskId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "settings.json");
  const merged = mergeClaudeHooks({}, o.hookCmd ?? "squadrant crew _hook");
  writeFileSync(file, JSON.stringify(merged, null, 2));
  return file;
}

/**
 * #772: write a per-spawn `--settings` file carrying the router `env` block.
 *
 * Claude Code applies a settings file's `env` after process start, and a
 * file-based `env` value OVERRIDES the inherited process env (verified: the
 * `defaults.claudeEnv` overlay in `~/.claude/settings.json` shadows a routed
 * spawn's process-env ANTHROPIC_*, silently pointing claude back at the user's
 * upstream and bypassing the router shim). Command-line `--settings` sits ABOVE
 * every file-based settings source in Claude Code's precedence ladder, so
 * passing the router env here is what actually wins over `~/.claude/settings.json`
 * for a routed spawn. The cmux wrapper folds this file into its own single
 * combined `--settings`, so it survives cmux's launch interception.
 *
 * Returns the absolute path to the written file.
 */
export function writeRouterSettings(o: {
  stateRoot: string;
  project: string;
  taskId: string;
  env: Record<string, string>;
}): string {
  const dir = join(o.stateRoot, o.project, o.taskId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "router-settings.json");
  writeFileSync(file, JSON.stringify({ env: o.env }, null, 2));
  return file;
}

/**
 * Write squadrant hooks into `<projectCwd>/.claude/settings.local.json` so they
 * are auto-loaded by Claude Code as a project-local settings source (level 3
 * in the precedence hierarchy). Unlike the per-crew settings.json passed via
 * `--settings` (level 2), this auto-loaded file merges with the cmux wrapper's
 * `--settings` hooks rather than being overwritten by them (#134).
 *
 * Merges with any existing `.claude/settings.local.json` — does not clobber
 * the user's own personal hooks or permissions. Returns the absolute path.
 */
export function writePerCrewSettingsLocal(o: {
  projectCwd: string;
  hookCmd?: string;
  /** Extra `permissions.allow` rules for this crew only (already validated by parseCrewAllowRules). */
  extraAllow?: readonly string[];
}): string {
  const dir = join(o.projectCwd, ".claude");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "settings.local.json");
  let existing: Record<string, unknown> = {};
  try {
    // Self-heal pre-rebrand `cockpit` tokens (e.g. a stale `cockpit crew _hook`
    // that would otherwise survive the merge and keep firing "command not
    // found") before parsing the user's existing settings.
    const raw = healStaleCockpitRefs(readFileSync(file, "utf-8"));
    existing = JSON.parse(raw);
  } catch {
    // File doesn't exist or isn't valid JSON — start fresh
  }
  const withHooks = mergeClaudeHooks(existing, o.hookCmd ?? "squadrant crew _hook");
  const merged = mergeCrewPermissions(withHooks, o.extraAllow ?? []);
  writeFileSync(file, JSON.stringify(merged, null, 2));
  return file;
}

/**
 * Write an opencode config file that auto-approves edit/bash/webfetch so
 * squadrant-spawned opencode crews never block on a manual permission prompt.
 * OPENCODE_CONFIG merges with (does not replace) the global config, so only
 * the permission block is needed — model/plugin/mcp flow through from
 * ~/.config/opencode/opencode.json automatically.
 *
 * Returns the absolute path to the written file.
 *
 * CP3 opt-in: with `gateBash`, bash flips to "ask" so the captain approves
 * shell commands (opencode emits `permission.asked` → daemon surfaces CREW
 * BLOCKED → captain's decision is POSTed back). Default (no flag) keeps bash
 * "allow" — opencode crews stay fully autonomous unless `--approval` is passed.
 */
export const DEFAULT_GLOBAL_OPENCODE_CONFIG_PATH = join(homedir(), ".config", "opencode", "opencode.json");

/**
 * #141: provision a minimal global opencode.json (model default) the first time
 * squadrant runs `init`, so a fresh user's opencode crews don't silently fall
 * back to opencode's own defaults (see writePerCrewOpencodeConfig doc above —
 * the per-crew config deep-merges with this file for model/plugin/mcp). Never
 * overwrites an existing file — uses an exclusive-create write ('wx') so a
 * concurrent writer wins the race instead of one clobbering the other (no
 * separate existsSync check, which would TOCTOU-race a concurrent create).
 * Returns the path if it wrote one, or null if a config was already present.
 */
export function ensureGlobalOpencodeConfig(configPath: string = DEFAULT_GLOBAL_OPENCODE_CONFIG_PATH): string | null {
  mkdirSync(dirname(configPath), { recursive: true });
  const defaultConfig = {
    $schema: "https://opencode.ai/config.json",
    model: "anthropic/claude-sonnet-4-5",
  };
  try {
    writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2) + "\n", { flag: "wx" });
    return configPath;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw err;
  }
}

/**
 * #627 item B: read the `model` field opencode itself would fall back to when
 * a spawn omits an explicit --model (the same global config
 * `ensureGlobalOpencodeConfig` provisions). Lets a caller see through the
 * omission and detect that the *actual* resolved model is the Anthropic
 * default, rather than only checking an explicit --model that was never set.
 * Returns undefined (never throws) when the file is missing, unreadable, or
 * has no string `model` field.
 */
export function readGlobalOpencodeModel(configPath: string = DEFAULT_GLOBAL_OPENCODE_CONFIG_PATH): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf-8"));
    return typeof parsed.model === "string" ? parsed.model : undefined;
  } catch {
    return undefined;
  }
}

export function writePerCrewOpencodeConfig(o: {
  stateRoot: string;
  project: string;
  taskId: string;
  gateBash?: boolean;
  /** #828: auto-gate wrap — edit flips to "ask" too so the watcher sees it. */
  gateEdit?: boolean;
}): string {
  const dir = join(o.stateRoot, o.project, o.taskId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "opencode.json");
  const config = {
    permission: {
      read: "allow",
      edit: o.gateEdit ? "ask" : "allow",
      glob: "allow",
      grep: "allow",
      bash: o.gateBash ? "ask" : "allow",
      webfetch: "allow",
      websearch: "allow",
      task: "allow",
      lsp: "allow",
      // unlike most permission keys, external_directory defaults to "ask" in
      // opencode. The catch-all is deliberately "ask" (not "allow") so unknown
      // external paths stay human-gated — least privilege. Trusted AI/config/
      // memory/tmp dirs are allow-listed explicitly below; each dir is listed
      // both as the bare path AND as `<dir>/**`, so the directory itself is
      // reachable, not only its contents.
      //
      // Ordering: opencode evaluates patterns last-match-wins, so the catch-all
      // goes FIRST and the specific allows follow. If a future version resolves
      // first-match instead, the failure mode is over-prompting (visible, safe)
      // rather than a silent allow-all (invisible, unsafe).
      external_directory: {
        "**": "ask",
        "/tmp": "allow",
        "/tmp/**": "allow",
        "/private/tmp": "allow",
        "/private/tmp/**": "allow",
        "/var/folders": "allow",
        "/var/folders/**": "allow",
        "~/.config/squadrant": "allow",
        "~/.config/squadrant/**": "allow",
        "~/.config/opencode": "allow",
        "~/.config/opencode/**": "allow",
        "~/.config/cmux": "allow",
        "~/.config/cmux/**": "allow",
        "~/.opencode": "allow",
        "~/.opencode/**": "allow",
        "~/.local/share/opencode": "allow",
        "~/.local/share/opencode/**": "allow",
        "~/.local/share/claude": "allow",
        "~/.local/share/claude/**": "allow",
        "~/.cache/opencode": "allow",
        "~/.cache/opencode/**": "allow",
        "~/.claude": "allow",
        "~/.claude/**": "allow",
        "~/.claude.json": "allow",
        "~/squadrant-hub": "allow",
        "~/squadrant-hub/**": "allow",
        "~/.claude-mem": "allow",
        "~/.claude-mem/**": "allow",
        "~/.agents": "allow",
        "~/.agents/**": "allow",
        "~/.cmuxterm": "allow",
        "~/.cmuxterm/**": "allow",
        "~/.codex": "allow",
        "~/.codex/**": "allow",
        "~/.cursor": "allow",
        "~/.cursor/**": "allow",
        "~/.gemini": "allow",
        "~/.gemini/**": "allow",
      },
    },
  };
  writeFileSync(file, JSON.stringify(config, null, 2));
  return file;
}

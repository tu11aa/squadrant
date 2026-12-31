import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "./fs-atomic.js";

/**
 * Copy `src` → `dest` only if `dest` is missing or its bytes differ. Content
 * comparison (not size+mtime) makes this both correct — a same-size edit is
 * always detected — and idempotent: an unchanged file is never rewritten, so
 * there is no mtime churn across runs. Managed files are small; reading them
 * per invocation is sub-millisecond. Returns true if a copy happened.
 */
function copyIfDifferent(src: string, dest: string): boolean {
  if (fs.existsSync(dest)) {
    if (fs.readFileSync(src).equals(fs.readFileSync(dest))) return false;
  }
  fs.copyFileSync(src, dest);
  return true;
}

/**
 * Mirror `src` into `dest`: recursively copy new/changed files AND prune any
 * dest entry that no longer exists in src. Idempotent — unchanged files are
 * left untouched. After this returns, `dest` is a structural copy of `src`.
 * Caller is responsible for only pointing this at source-managed trees — it
 * WILL delete dest entries absent from src.
 */
export function mirrorDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });

  const srcEntries = fs.readdirSync(src, { withFileTypes: true });
  const srcNames = new Set(srcEntries.map((e) => e.name));

  for (const entry of srcEntries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      mirrorDir(srcPath, destPath);
    } else {
      copyIfDifferent(srcPath, destPath);
    }
  }

  for (const entry of fs.readdirSync(dest, { withFileTypes: true })) {
    if (!srcNames.has(entry.name)) {
      fs.rmSync(path.join(dest, entry.name), { recursive: true, force: true });
    }
  }
}

/**
 * Copy the top-level (non-recursive) files of `src` matching `match` into a
 * flat `dest`, prune dest entries no longer in the matched set, and apply
 * `chmod` to freshly copied files when given. Idempotent — unchanged files
 * are left untouched. For runtime dirs whose source is a differently-named,
 * mixed directory (templates ← templates/, scripts).
 */
export function mirrorFlat(
  src: string,
  dest: string,
  match: RegExp,
  chmod?: number,
): void {
  fs.mkdirSync(dest, { recursive: true });

  const matched = fs
    .readdirSync(src, { withFileTypes: true })
    .filter((e) => e.isFile() && match.test(e.name))
    .map((e) => e.name);
  const matchedSet = new Set(matched);

  for (const name of matched) {
    const destPath = path.join(dest, name);
    const copied = copyIfDifferent(path.join(src, name), destPath);
    if (copied && chmod !== undefined) fs.chmodSync(destPath, chmod);
  }

  for (const entry of fs.readdirSync(dest, { withFileTypes: true })) {
    if (!matchedSet.has(entry.name)) {
      fs.rmSync(path.join(dest, entry.name), { recursive: true, force: true });
    }
  }
}

/**
 * Mirror a plugin dir's `.claude-plugin/` manifest verbatim, but only the
 * allow-listed subdirectories of `skills/` — pruning any dest skill dir not
 * in the list. Used to produce a role-scoped plugin dir (e.g. crew's) that
 * is a strict subset of the full squadrant plugin, so the harness's
 * `--plugin-dir` only ever lists skills that role actually needs.
 */
function mirrorPluginSubset(src: string, dest: string, skills: string[], withHooks = true): void {
  fs.mkdirSync(dest, { recursive: true });
  mirrorDir(path.join(src, ".claude-plugin"), path.join(dest, ".claude-plugin"));

  const hooksSrc = path.join(src, "hooks");
  const hooksDest = path.join(dest, "hooks");
  if (withHooks && fs.existsSync(hooksSrc)) mirrorDir(hooksSrc, hooksDest);
  else fs.rmSync(hooksDest, { recursive: true, force: true });

  const skillsDest = path.join(dest, "skills");
  fs.mkdirSync(skillsDest, { recursive: true });
  for (const name of skills) {
    const skillSrc = path.join(src, "skills", name);
    if (fs.existsSync(skillSrc)) mirrorDir(skillSrc, path.join(skillsDest, name));
  }
  for (const entry of fs.readdirSync(skillsDest, { withFileTypes: true })) {
    if (!skills.includes(entry.name)) {
      fs.rmSync(path.join(skillsDest, entry.name), { recursive: true, force: true });
    }
  }
}

/**
 * The folder that goes first on PATH in squadrant's sessions: the files of `src` and a link to `_shim` for each tool.
 * npm packs no links, so they are made here. Sessions run these files all the time, so each one is replaced in one
 * step, and nothing that is right already is touched.
 */
function mirrorShims(src: string, dest: string, tools: readonly string[]): void {
  fs.mkdirSync(dest, { recursive: true });
  const files = fs.readdirSync(src);
  for (const name of files) {
    const to = path.join(dest, name), content = fs.readFileSync(path.join(src, name), "utf-8");
    if (!fs.existsSync(to) || fs.readFileSync(to, "utf-8") !== content) writeFileAtomicSync(to, content, 0o755);
  }
  for (const tool of tools) {
    const link = path.join(dest, tool), there = lstat(link);
    if (there?.isSymbolicLink() && fs.readlinkSync(link) === "_shim") continue;
    if (there) fs.rmSync(link, { recursive: true, force: true });
    try {
      fs.symlinkSync("_shim", link);
    } catch (e) {
      // Two squadrant commands at once: the other one made it.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  for (const name of fs.readdirSync(dest)) {
    // A `.tmp` belongs to another squadrant command that is writing right now.
    if (!files.includes(name) && !tools.includes(name) && !name.endsWith(".tmp")) fs.rmSync(path.join(dest, name), { recursive: true, force: true });
  }
}

/** The tools that `shims/_shim` stands in front of. */
export const SHIM_TOOLS = ["pnpm", "npm", "npx", "yarn", "vitest", "tsc"] as const;

/**
 * A source-managed runtime dir. `name` is the dir under the runtime root;
 * `srcRel` is its source dir relative to the package root (note: the
 * runtime `templates/` is sourced from `templates/`).
 */
export type ManagedTarget =
  | { name: string; srcRel: string; mode: "tree" }
  | {
      name: string;
      srcRel: string;
      mode: "flat";
      match: RegExp;
      chmod?: number;
    }
  | { name: string; srcRel: string; mode: "subset"; skills: string[]; hooks?: boolean }
  | { name: string; srcRel: string; mode: "shims"; tools: readonly string[] };

// Every skill a crew is told to use: by the crew templates (templates/crew.*.md),
// by a daemon message that has the captain spawn a crew with a skill
// (knowledge/schedule.ts: knowledge-review), or by another crew skill
// (knowledge-review hands extraction to knowledge-extract). takeover/handback
// are the operator's in-pane verbs, and human-review-guide is one the operator
// calls directly in any session; workspace is for every session that writes a
// document; live-check is for a crew that checks a whole goal or reports to the
// operator, and holds the page and helper it needs (t100). captain-ops, telegram, wiki-ops, etc. are
// captain/command-only. runtime-sync.test.ts fails when a crew-facing source
// names a skill missing here (#1002).
export const CREW_SKILLS = [
  "karpathy-principles",
  "takeover",
  "handback",
  "rules-ops",
  "knowledge-review",
  "knowledge-extract",
  "human-review-guide",
  "workspace",
  "live-check",
];

/** #1317: the skills that bring an ordinary Claude session into squadrant; the rest comes with the role. */
export const ENTRY_SKILLS = ["join", "take-task"];

export const MANAGED_TARGETS: ManagedTarget[] = [
  { name: "plugin", srcRel: "plugin", mode: "tree" },
  { name: "plugin-crew", srcRel: "plugin", mode: "subset", skills: CREW_SKILLS },
  // No hooks: squadrant's module must not run in a session that has nothing to do with squadrant.
  { name: "plugin-entry", srcRel: "plugin", mode: "subset", skills: ENTRY_SKILLS, hooks: false },
  { name: "scripts", srcRel: "scripts", mode: "flat", match: /\.sh$/, chmod: 0o755 },
  {
    name: "templates",
    srcRel: "templates",
    mode: "flat",
    match: /\.(claude\.md|generic\.md|opencode\.md|CLAUDE\.md)$/,
  },
  { name: "shims", srcRel: "shims", mode: "shims", tools: SHIM_TOOLS },
];

export interface EnsureRuntimeSyncedOptions {
  /** Package root containing the source dirs (`plugin/`, `templates/`, …). */
  sourceRoot: string;
  /** Runtime root, normally ~/.config/squadrant. */
  runtimeRoot: string;
  /** Override the managed-target list (defaults to MANAGED_TARGETS). */
  targets?: ManagedTarget[];
}

/**
 * Self-heal the runtime copy of source-managed dirs. Every invocation
 * mirrors each managed target (mirrorDir for tree, mirrorFlat for flat) —
 * idempotent copy-if-different + prune, so the runtime is always reconciled
 * to source. There is no cached state: nothing can claim "synced" while the
 * dest is actually wrong. Only ever touches the runtime dirs named in the
 * target list — never user/runtime state. Never throws — a sync failure
 * degrades to a stderr warning so the CLI stays usable.
 */
export function ensureRuntimeSynced(opts: EnsureRuntimeSyncedOptions): void {
  const targets = opts.targets ?? MANAGED_TARGETS;

  for (const t of targets) {
    const srcDir = path.join(opts.sourceRoot, t.srcRel);
    try {
      if (!fs.existsSync(srcDir)) continue;
      const destDir = path.join(opts.runtimeRoot, t.name);
      if (t.mode === "tree") {
        mirrorDir(srcDir, destDir);
      } else if (t.mode === "flat") {
        mirrorFlat(srcDir, destDir, t.match, t.chmod);
      } else if (t.mode === "shims") {
        mirrorShims(srcDir, destDir, t.tools);
      } else {
        mirrorPluginSubset(srcDir, destDir, t.skills, t.hooks);
      }
    } catch (err) {
      process.stderr.write(
        `squadrant: runtime sync skipped for ${t.name}: ${(err as Error).message}\n`,
      );
    }
  }
}

const lstat = (p: string): fs.Stats | undefined => fs.lstatSync(p, { throwIfNoEntry: false });
/** Where a link points, whether or not anything is there. */
const linkTarget = (p: string): string => path.resolve(path.dirname(p), fs.readlinkSync(p));

/**
 * #1317: every Claude session loads a plugin folder it finds in `~/.claude/skills/` by itself, under the plugin's own
 * name. One link there gives ordinary sessions the entry skills as `/squadrant:<skill>`; where squadrant passes
 * `--plugin-dir`, that plugin has the same name and wins, so nothing shows twice. Also takes away the link to
 * `take-task` that the docs once told people to make by hand. Anything that is not squadrant's own link is left alone.
 */
export function linkEntrySkills(opts: { runtimeRoot: string; skillsRoot: string }): "linked" | "unchanged" | "foreign" | "no-source" {
  const source = path.join(opts.runtimeRoot, "plugin-entry");
  if (!fs.existsSync(path.join(source, ".claude-plugin", "plugin.json"))) return "no-source";
  fs.mkdirSync(opts.skillsRoot, { recursive: true });

  const link = path.join(opts.skillsRoot, "squadrant");
  const there = lstat(link);
  if (there && !(there.isSymbolicLink() && linkTarget(link) === source)) return "foreign";
  if (!there) {
    try {
      fs.symlinkSync(source, link, "dir");
    } catch (e) {
      // Two squadrant commands at once: the other one made it.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  // Only now that the skill is there under its own name.
  const byHand = path.join(opts.skillsRoot, "take-task");
  if (lstat(byHand)?.isSymbolicLink() && linkTarget(byHand) === path.join(opts.runtimeRoot, "plugin", "skills", "take-task")) fs.rmSync(byHand, { force: true });
  return there ? "unchanged" : "linked";
}

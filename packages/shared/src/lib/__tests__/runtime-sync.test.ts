import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mirrorDir, mirrorFlat, ensureRuntimeSynced, linkEntrySkills, CREW_SKILLS, ENTRY_SKILLS, SHIM_TOOLS } from "../runtime-sync.js";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "squadrant-sync-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(p: string, content: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

describe("mirrorDir", () => {
  it("copies a new file from src into a non-existent dest", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "a.txt"), "hello");

    mirrorDir(src, dest);

    expect(fs.readFileSync(path.join(dest, "a.txt"), "utf-8")).toBe("hello");
  });

  it("overwrites a file whose content changed in src", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "a.txt"), "new");
    write(path.join(dest, "a.txt"), "old");

    mirrorDir(src, dest);

    expect(fs.readFileSync(path.join(dest, "a.txt"), "utf-8")).toBe("new");
  });

  it("prunes a file present in dest but absent in src", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "keep.txt"), "keep");
    write(path.join(dest, "keep.txt"), "keep");
    write(path.join(dest, "stale.txt"), "stale");

    mirrorDir(src, dest);

    expect(fs.existsSync(path.join(dest, "stale.txt"))).toBe(false);
    expect(fs.existsSync(path.join(dest, "keep.txt"))).toBe(true);
  });

  it("prunes a directory present in dest but absent in src", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "a.txt"), "a");
    write(path.join(dest, "a.txt"), "a");
    write(path.join(dest, "gone", "nested.txt"), "x");

    mirrorDir(src, dest);

    expect(fs.existsSync(path.join(dest, "gone"))).toBe(false);
  });

  it("mirrors nested directories including dotfiles", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, ".claude-plugin", "plugin.json"), "{}");

    mirrorDir(src, dest);

    expect(
      fs.readFileSync(path.join(dest, ".claude-plugin", "plugin.json"), "utf-8"),
    ).toBe("{}");
  });

  it("does not rewrite an unchanged file (idempotent, no mtime churn)", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "a.txt"), "same");
    mirrorDir(src, dest);
    const before = fs.statSync(path.join(dest, "a.txt")).mtimeMs;

    mirrorDir(src, dest);

    expect(fs.statSync(path.join(dest, "a.txt")).mtimeMs).toBe(before);
  });
});

describe("mirrorFlat", () => {
  it("copies only files matching the pattern, ignoring others", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "a.sh"), "sh");
    write(path.join(src, "README.md"), "readme");
    write(path.join(src, "b.sh"), "sh2");

    mirrorFlat(src, dest, /\.sh$/);

    expect(fs.existsSync(path.join(dest, "a.sh"))).toBe(true);
    expect(fs.existsSync(path.join(dest, "b.sh"))).toBe(true);
    expect(fs.existsSync(path.join(dest, "README.md"))).toBe(false);
  });

  it("prunes a dest file no longer in the matched source set", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "keep.sh"), "k");
    write(path.join(dest, "keep.sh"), "k");
    write(path.join(dest, "gone.sh"), "g");

    mirrorFlat(src, dest, /\.sh$/);

    expect(fs.existsSync(path.join(dest, "keep.sh"))).toBe(true);
    expect(fs.existsSync(path.join(dest, "gone.sh"))).toBe(false);
  });

  it("applies chmod to copied files when specified", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "x.sh"), "echo");

    mirrorFlat(src, dest, /\.sh$/, 0o755);

    expect(fs.statSync(path.join(dest, "x.sh")).mode & 0o777).toBe(0o755);
  });

  it("does not rewrite an unchanged matched file (idempotent)", () => {
    const src = path.join(tmp, "src");
    const dest = path.join(tmp, "dest");
    write(path.join(src, "a.sh"), "x");
    mirrorFlat(src, dest, /\.sh$/);
    const before = fs.statSync(path.join(dest, "a.sh")).mtimeMs;

    mirrorFlat(src, dest, /\.sh$/);

    expect(fs.statSync(path.join(dest, "a.sh")).mtimeMs).toBe(before);
  });
});

describe("ensureRuntimeSynced", () => {
  function setupSource(): { sourceRoot: string; runtimeRoot: string } {
    const sourceRoot = path.join(tmp, "src-root");
    const runtimeRoot = path.join(tmp, "rt-root");
    // plugin: tree target
    write(path.join(sourceRoot, "plugin", "skills", "captain-ops", "SKILL.md"), "captain");
    write(path.join(sourceRoot, "plugin", "skills", "karpathy-principles", "SKILL.md"), "karpathy");
    write(path.join(sourceRoot, "plugin", "skills", "takeover", "SKILL.md"), "takeover content");
    write(path.join(sourceRoot, "plugin", "skills", "handback", "SKILL.md"), "handback content");
    for (const skill of ["rules-ops", "knowledge-review", "knowledge-extract", "human-review-guide", "workspace", "live-check"]) {
      write(path.join(sourceRoot, "plugin", "skills", skill, "SKILL.md"), skill);
    }
    write(path.join(sourceRoot, "plugin", ".claude-plugin", "plugin.json"), '{"name":"squadrant"}');
    // templates: flat target sourced from templates/, filtered by extension
    write(path.join(sourceRoot, "templates", "captain.claude.md"), "tmpl");
    write(path.join(sourceRoot, "templates", "notes.txt"), "ignore me");
    // scripts: flat target, only *.sh, chmod 0o755
    write(path.join(sourceRoot, "scripts", "learn.sh"), "echo");
    write(path.join(sourceRoot, "scripts", "README.md"), "ignore me");
    fs.mkdirSync(runtimeRoot, { recursive: true });
    return { sourceRoot, runtimeRoot };
  }

  it("syncs all managed subtrees on first run (no state file)", () => {
    const { sourceRoot, runtimeRoot } = setupSource();

    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    expect(
      fs.readFileSync(path.join(runtimeRoot, "plugin", ".claude-plugin", "plugin.json"), "utf-8"),
    ).toBe('{"name":"squadrant"}');
    // templates sourced from templates/, filtered
    expect(fs.existsSync(path.join(runtimeRoot, "templates", "captain.claude.md"))).toBe(true);
    expect(fs.existsSync(path.join(runtimeRoot, "templates", "notes.txt"))).toBe(false);
    // scripts filtered to *.sh and made executable
    expect(fs.existsSync(path.join(runtimeRoot, "scripts", "learn.sh"))).toBe(true);
    expect(fs.existsSync(path.join(runtimeRoot, "scripts", "README.md"))).toBe(false);
    expect(fs.statSync(path.join(runtimeRoot, "scripts", "learn.sh")).mode & 0o777).toBe(0o755);
  });

  it("is a no-op when source is unchanged (does not rewrite runtime files)", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    ensureRuntimeSynced({ sourceRoot, runtimeRoot });
    const target = path.join(runtimeRoot, "plugin", "skills", "captain-ops", "SKILL.md");
    const mtimeBefore = fs.statSync(target).mtimeMs;

    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    expect(fs.statSync(target).mtimeMs).toBe(mtimeBefore);
  });

  it("syncs only the subtree whose source changed", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    ensureRuntimeSynced({ sourceRoot, runtimeRoot });
    const tmplTarget = path.join(runtimeRoot, "templates", "captain.claude.md");
    const tmplMtime = fs.statSync(tmplTarget).mtimeMs;

    // change only the plugin subtree in source
    write(path.join(sourceRoot, "plugin", "skills", "new-skill", "SKILL.md"), "new");
    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    expect(fs.existsSync(path.join(runtimeRoot, "plugin", "skills", "new-skill", "SKILL.md"))).toBe(true);
    expect(fs.statSync(tmplTarget).mtimeMs).toBe(tmplMtime);
  });

  it("never touches user/runtime state files outside managed subtrees", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    write(path.join(runtimeRoot, "config.json"), '{"user":"data"}');
    write(path.join(runtimeRoot, "sessions.json"), '{"s":1}');
    fs.mkdirSync(path.join(runtimeRoot, "spokes", "oneplan"), { recursive: true });

    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    expect(fs.readFileSync(path.join(runtimeRoot, "config.json"), "utf-8")).toBe('{"user":"data"}');
    expect(fs.readFileSync(path.join(runtimeRoot, "sessions.json"), "utf-8")).toBe('{"s":1}');
    expect(fs.existsSync(path.join(runtimeRoot, "spokes", "oneplan"))).toBe(true);
  });

  it("does not throw when a managed source dir is missing", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    fs.rmSync(path.join(sourceRoot, "scripts"), { recursive: true, force: true });

    expect(() => ensureRuntimeSynced({ sourceRoot, runtimeRoot })).not.toThrow();
    expect(fs.existsSync(path.join(runtimeRoot, "plugin", ".claude-plugin"))).toBe(true);
  });

  it("self-heals an incomplete dest even when source is unchanged", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    ensureRuntimeSynced({ sourceRoot, runtimeRoot });
    // simulate runtime corruption: a synced file goes missing
    const victim = path.join(runtimeRoot, "plugin", ".claude-plugin", "plugin.json");
    fs.rmSync(victim);
    expect(fs.existsSync(victim)).toBe(false);

    // source is unchanged — must still repair (no state cache that can lie)
    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    expect(fs.readFileSync(victim, "utf-8")).toBe('{"name":"squadrant"}');
  });

  it("does not write a .sync-state.json (no cache)", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    ensureRuntimeSynced({ sourceRoot, runtimeRoot });
    expect(fs.existsSync(path.join(runtimeRoot, ".sync-state.json"))).toBe(false);
  });

  it("syncs plugin-crew as a strict subset of plugin (only CREW_SKILLS)", () => {
    const { sourceRoot, runtimeRoot } = setupSource();

    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    for (const skill of CREW_SKILLS) {
      expect(fs.existsSync(path.join(runtimeRoot, "plugin-crew", "skills", skill, "SKILL.md"))).toBe(true);
    }
    expect(fs.existsSync(path.join(runtimeRoot, "plugin-crew", "skills", "captain-ops"))).toBe(false);
    expect(
      fs.readFileSync(path.join(runtimeRoot, "plugin-crew", ".claude-plugin", "plugin.json"), "utf-8"),
    ).toBe('{"name":"squadrant"}');
  });

  it("mirrors hooks/ into plugin-crew and prunes stale files (#1245)", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    write(path.join(sourceRoot, "plugin", "hooks", "hooks.json"), "{}");
    write(path.join(sourceRoot, "plugin", "hooks", "register.ts"), "export {}");
    write(path.join(runtimeRoot, "plugin-crew", "hooks", "old.ts"), "old");

    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    const hooks = path.join(runtimeRoot, "plugin-crew", "hooks");
    expect(fs.readFileSync(path.join(hooks, "hooks.json"), "utf-8")).toBe("{}");
    expect(fs.existsSync(path.join(hooks, "register.ts"))).toBe(true);
    expect(fs.existsSync(path.join(hooks, "old.ts"))).toBe(false);
  });

  it("prunes a stale plugin-crew skill dir if CREW_SKILLS shrinks", () => {
    const { sourceRoot, runtimeRoot } = setupSource();
    ensureRuntimeSynced({ sourceRoot, runtimeRoot });
    // simulate a previously-synced skill that's no longer in the allowlist
    write(path.join(runtimeRoot, "plugin-crew", "skills", "stale-skill", "SKILL.md"), "old");

    ensureRuntimeSynced({ sourceRoot, runtimeRoot });

    expect(fs.existsSync(path.join(runtimeRoot, "plugin-crew", "skills", "stale-skill"))).toBe(false);
  });
});

// #1317: the entry skills of every Claude session.
describe("the entry skills", () => {
  const repo = path.resolve(__dirname, "../../../../..");
  const synced = () => {
    const runtimeRoot = path.join(tmp, "rt"), skillsRoot = path.join(tmp, "home", ".claude", "skills");
    ensureRuntimeSynced({ sourceRoot: repo, runtimeRoot });
    return { runtimeRoot, skillsRoot, entry: path.join(runtimeRoot, "plugin-entry"), link: path.join(skillsRoot, "squadrant"), run: () => linkEntrySkills({ runtimeRoot, skillsRoot }) };
  };

  it("are a plugin of their own with squadrant's name, only these skills, and no hooks", () => {
    const { entry } = synced();
    expect(fs.readdirSync(path.join(entry, "skills")).sort()).toEqual([...ENTRY_SKILLS].sort());
    expect(JSON.parse(fs.readFileSync(path.join(entry, ".claude-plugin", "plugin.json"), "utf-8")).name).toBe("squadrant");
    expect(fs.existsSync(path.join(entry, "hooks"))).toBe(false);
    for (const s of ENTRY_SKILLS) expect(fs.existsSync(path.join(entry, "skills", s, "SKILL.md"))).toBe(true);
  });

  it("are linked once, and again when the link is gone", () => {
    const { entry, link, run } = synced();
    expect([run(), run()]).toEqual(["linked", "unchanged"]);
    expect(fs.readlinkSync(link)).toBe(entry);
    fs.unlinkSync(link);
    expect(run()).toBe("linked");
  });

  it("never replace a folder, a file or a link that is not ours", () => {
    const { runtimeRoot, skillsRoot, link, run } = synced();
    write(path.join(link, "SKILL.md"), "mine");
    expect(run()).toBe("foreign");
    expect(fs.readFileSync(path.join(link, "SKILL.md"), "utf-8")).toBe("mine");
    fs.rmSync(link, { recursive: true });
    fs.symlinkSync(path.join(tmp, "gone"), link);
    expect(run()).toBe("foreign");
    expect(fs.readlinkSync(link)).toBe(path.join(tmp, "gone"));
    expect(fs.readdirSync(skillsRoot)).toEqual(["squadrant"]);
    // Without ours, the link made by hand is the only way in: it stays.
    fs.symlinkSync(path.join(runtimeRoot, "plugin", "skills", "take-task"), path.join(skillsRoot, "take-task"));
    run();
    expect(fs.readdirSync(skillsRoot)).toEqual(["squadrant", "take-task"]);
  });

  it("take away the link to take-task that was made by hand, and only that", () => {
    const { runtimeRoot, skillsRoot, run } = synced();
    const byHand = path.join(skillsRoot, "take-task");
    fs.mkdirSync(skillsRoot, { recursive: true });
    fs.symlinkSync(path.join(runtimeRoot, "plugin", "skills", "take-task"), byHand);
    run();
    expect(fs.lstatSync(byHand, { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.existsSync(path.join(runtimeRoot, "plugin", "skills", "take-task", "SKILL.md"))).toBe(true);

    fs.symlinkSync(path.join(tmp, "elsewhere"), byHand);
    run();
    expect(fs.readlinkSync(byHand)).toBe(path.join(tmp, "elsewhere"));
    fs.unlinkSync(byHand);
    write(path.join(byHand, "SKILL.md"), "mine");
    run();
    expect(fs.readFileSync(path.join(byHand, "SKILL.md"), "utf-8")).toBe("mine");
  });

  it("are not linked to a plugin that is not there", () => {
    const skillsRoot = path.join(tmp, "s");
    expect(linkEntrySkills({ runtimeRoot: path.join(tmp, "none"), skillsRoot })).toBe("no-source");
    expect(fs.existsSync(skillsRoot)).toBe(false);
  });
});

// #1268: workspace-triage became workspace-tidy.
describe("a renamed skill", () => {
  const repo = path.resolve(__dirname, "../../../../..");

  it("leaves no old folder behind in the runtime copy", () => {
    const runtimeRoot = path.join(tmp, "rt");
    write(path.join(runtimeRoot, "plugin", "skills", "workspace-triage", "SKILL.md"), "old");
    ensureRuntimeSynced({ sourceRoot: repo, runtimeRoot });
    expect(fs.readdirSync(path.join(runtimeRoot, "plugin", "skills")).filter((n) => n.startsWith("workspace"))).toEqual(["workspace", "workspace-tidy"]);
  });

  it("is not named anywhere a session or the operator would read it", () => {
    const skills = fs.readdirSync(path.join(repo, "plugin", "skills")).map((n) => `plugin/skills/${n}/SKILL.md`).filter((f) => fs.existsSync(path.join(repo, f)));
    for (const f of [...skills, "AGENTS.md", "README.md", "docs/reference.md", "docs/specs/2026-12-20-workspace-module-design.md", "docs/diagrams/2026-12-20-workspace-catalog.html"]) {
      expect(fs.readFileSync(path.join(repo, f), "utf-8"), f).not.toContain("workspace-triage");
    }
  });
});

// #1002: a crew told to use a skill outside the plugin-crew subset can't load it.
describe("CREW_SKILLS covers every skill a crew is told to use", () => {
  const repo = path.resolve(__dirname, "../../../../..");
  const known = new Set(fs.readdirSync(path.join(repo, "plugin", "skills")));
  // Sources whose skill mentions are instructions to a crew.
  const crewFacing = [
    "templates/crew.claude.md",
    "templates/crew.generic.md",
    "templates/crew.opencode.md",
    "packages/core/src/knowledge/schedule.ts", // reconcile-due: "Spawn a crew with the knowledge-review skill"
    ...CREW_SKILLS.map((s) => `plugin/skills/${s}/SKILL.md`), // a crew skill pointing at another skill
  ];
  // "the knowledge-review skill", "`squadrant:rules-ops` skill", "plugin/skills/karpathy-principles/SKILL.md"
  const SKILL_RE = /`?(?:squadrant:)?([a-z][a-z0-9-]+)`?\s+skill\b|skills\/([a-z][a-z0-9-]+)\/SKILL\.md/g;

  it.each(crewFacing)("%s", (rel) => {
    const text = fs.readFileSync(path.join(repo, rel), "utf-8");
    const named = [...text.matchAll(SKILL_RE)].map((m) => m[1] ?? m[2]).filter((n) => known.has(n));
    expect(named.filter((n) => !CREW_SKILLS.includes(n))).toEqual([]);
  });

  it("finds the known crew-facing mentions (the regex still matches)", () => {
    const text = fs.readFileSync(path.join(repo, "packages/core/src/knowledge/schedule.ts"), "utf-8");
    expect([...text.matchAll(SKILL_RE)].map((m) => m[1] ?? m[2])).toContain("knowledge-review");
  });
});

describe("the shims target (t103)", () => {
  const sync = () => ensureRuntimeSynced({ sourceRoot: path.join(tmp, "pkg"), runtimeRoot: path.join(tmp, "run") });
  const at = (name: string) => path.join(tmp, "run", "shims", name);

  it("copies the files as executables and makes a link for each tool", () => {
    write(path.join(tmp, "pkg", "shims", "_shim"), "one");
    write(path.join(tmp, "pkg", "shims", "slot.mjs"), "two");
    sync();
    expect(fs.readdirSync(path.join(tmp, "run", "shims")).sort()).toEqual([...SHIM_TOOLS, "_shim", "slot.mjs"].sort());
    expect(fs.statSync(at("_shim")).mode & 0o111).toBe(0o111);
    for (const tool of SHIM_TOOLS) expect(fs.readlinkSync(at(tool))).toBe("_shim");
  });

  it("touches nothing that is right, repairs what is not, and takes away what does not belong", () => {
    write(path.join(tmp, "pkg", "shims", "_shim"), "one");
    sync();
    const before = fs.lstatSync(at("pnpm")).ino, file = fs.statSync(at("_shim")).ino;
    fs.rmSync(at("npm")); fs.writeFileSync(at("npm"), "not a link");
    write(at("old"), "x");
    sync();
    expect([fs.lstatSync(at("pnpm")).ino, fs.statSync(at("_shim")).ino]).toEqual([before, file]);
    expect(fs.readlinkSync(at("npm"))).toBe("_shim");
    expect(fs.existsSync(at("old"))).toBe(false);
    write(path.join(tmp, "pkg", "shims", "_shim"), "changed");
    sync();
    expect(fs.readFileSync(at("pnpm"), "utf-8")).toBe("changed");
  });
});

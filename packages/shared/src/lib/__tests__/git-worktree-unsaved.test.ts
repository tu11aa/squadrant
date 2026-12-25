import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { removeGeneratedWorktreeFiles, removeWorktree, worktreeUnsaved, isLinkedWorktree } from "../git-worktree.js";

/** A real repo with a remote, and a worktree on its own branch. */
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "unsaved-")));
  const repo = join(dir, "repo"), wt = join(repo, ".worktrees", "x");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.excludesFile=/dev/null", ...a], { cwd, stdio: "pipe" }).toString();
  mkdirSync(repo);
  git(dir, "init", "-q", "--bare", "origin.git"); git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.env\n*.tsbuildinfo\nnotes/\n.claude/settings.local.json\n");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "init"); git(repo, "remote", "add", "origin", join(dir, "origin.git")); git(repo, "push", "-q", "origin", "main");
  git(repo, "worktree", "add", "-q", wt, "-b", "crew/x");
  const put = (f: string, text = "x") => { mkdirSync(dirname(join(wt, f)), { recursive: true }); writeFileSync(join(wt, f), text); };
  return { repo, wt, git, put };
}

it("a clean worktree has nothing to lose, also with what a build and squadrant put there", () => {
  const { repo, wt, put } = setup();
  expect(worktreeUnsaved(wt)).toBeUndefined();
  put("node_modules/a/index.js"); put("tsconfig.tsbuildinfo"); put(".claude/settings.local.json", "{}");
  expect(worktreeUnsaved(wt)).toBeUndefined();
  removeGeneratedWorktreeFiles(wt); removeWorktree(repo, wt);
});

it.each([["an untracked file", "a.txt"], ["an ignored file no build makes", ".env"], ["an ignored folder no build makes", "notes/a.md"]])("%s is a reason to keep it", (_n, f) => {
  const { wt, put } = setup();
  put(f);
  expect(worktreeUnsaved(wt)).toBe("1 file is not committed");
});

it("a changed file is one, and a commit until it is on the remote or on another branch", () => {
  const { repo, wt, git } = setup();
  appendFileSync(join(wt, ".gitignore"), "b\n");
  expect(worktreeUnsaved(wt)).toBe("1 file is not committed");
  git(wt, "commit", "-qam", "one"); git(wt, "commit", "-q", "--allow-empty", "-m", "two");
  expect(worktreeUnsaved(wt)).toBe("2 commits are on no remote");
  git(repo, "branch", "other", "crew/x");
  expect(worktreeUnsaved(wt)).toBeUndefined();
  git(repo, "branch", "-D", "other"); git(wt, "push", "-q", "origin", "crew/x");
  expect(worktreeUnsaved(wt)).toBeUndefined();
});

it("commits on no branch, and a folder git cannot read, are kept", () => {
  const { wt, git } = setup();
  git(wt, "checkout", "-q", "--detach"); git(wt, "commit", "-q", "--allow-empty", "-m", "loose");
  expect(worktreeUnsaved(wt)).toBe("1 commit is on no remote");
  expect(worktreeUnsaved(mkdtempSync(join(tmpdir(), "no-git-")))).toBe("git could not read it");
});

it("a linked worktree is told from the repo's own checkout, a sub-folder and a folder that is gone", () => {
  const { repo, wt } = setup();
  mkdirSync(join(wt, "sub"));
  expect([wt, repo, join(wt, "sub"), join(wt, "gone")].map(isLinkedWorktree)).toEqual([true, false, false, false]);
});

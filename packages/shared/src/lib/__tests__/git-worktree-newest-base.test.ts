// A new worktree starts on the newest base (issue #1357): real git repos, no mocks.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addWorktree } from "../git-worktree.js";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { env: ENV, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
function commit(cwd: string, file: string): string {
  fs.writeFileSync(path.join(cwd, file), file);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", file);
  return git(cwd, "rev-parse", "HEAD");
}

describe("addWorktree starts on the newest base", () => {
  let dir: string, remote: string, repo: string, other: string;
  const spec = (name: string) => ({ repoRoot: repo, worktreeDir: ".worktrees", project: "p", name, base: "develop" });
  const headOf = (wt: string) => git(wt, "rev-parse", "HEAD");

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wt-base-")));
    remote = path.join(dir, "remote.git");
    repo = path.join(dir, "repo");
    other = path.join(dir, "other");
    execFileSync("git", ["init", "-q", "--bare", "-b", "develop", remote]);
    execFileSync("git", ["clone", "-q", remote, repo], { stdio: "pipe" });
    git(repo, "checkout", "-qb", "develop");
    commit(repo, "a");
    git(repo, "push", "-q", "-u", "origin", "develop");
    execFileSync("git", ["clone", "-q", remote, other], { stdio: "pipe" });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Somebody else merged to the remote base; this checkout has not fetched. */
  function remoteMoves(file = "b"): string {
    git(other, "pull", "-q");
    const sha = commit(other, file);
    git(other, "push", "-q");
    return sha;
  }

  it("local base behind the remote: the worktree starts on the remote's commit, and the main checkout stays", () => {
    const local = git(repo, "rev-parse", "develop");
    const newest = remoteMoves();
    const wt = addWorktree(spec("one"));
    expect(headOf(wt)).toBe(newest);
    expect(git(repo, "rev-parse", "develop")).toBe(local);
    expect(git(repo, "rev-parse", "HEAD")).toBe(local);
  });

  it("the new branch follows no remote branch, so a plain push cannot aim at the base", () => {
    remoteMoves();
    const wt = addWorktree(spec("one"));
    expect(() => git(wt, "rev-parse", "--abbrev-ref", "crew/one@{upstream}")).toThrow();
  });

  it("local base with commits of its own: the local one, as before", () => {
    const local = commit(repo, "mine");
    expect(headOf(addWorktree(spec("one")))).toBe(local);
  });

  it("local and remote went apart: the local one", () => {
    remoteMoves();
    const local = commit(repo, "mine");
    expect(headOf(addWorktree(spec("one")))).toBe(local);
  });

  it("no remote: the local one", () => {
    git(repo, "remote", "remove", "origin");
    const local = git(repo, "rev-parse", "develop");
    expect(headOf(addWorktree(spec("one")))).toBe(local);
  });

  it("the remote cannot be reached: no error, and the last commit seen of it is used", () => {
    const seen = remoteMoves();
    git(repo, "fetch", "-q");
    remoteMoves("c");
    fs.renameSync(remote, `${remote}.gone`);
    expect(headOf(addWorktree(spec("one")))).toBe(seen);
  });

  it("a branch of an earlier try that the remote base already holds is made again", () => {
    git(repo, "checkout", "-qb", "crew/one");
    const merged = commit(repo, "work");
    git(repo, "checkout", "-q", "develop");
    git(other, "pull", "-q");
    git(other, "fetch", "-q", repo, "crew/one");
    git(other, "merge", "-q", "--ff-only", merged);
    git(other, "push", "-q");
    const wt = addWorktree(spec("one"));
    expect(path.basename(wt)).toBe("p-one");
    expect(headOf(wt)).toBe(merged);
  });
});

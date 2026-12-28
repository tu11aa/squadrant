// t57: merged, in a build, running here: on a real repo with a remote.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerTask } from "@squadrant/shared";
import { commitOf, whereCards, whereRows, type WhereInput } from "../where.js";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "where-")), root = join(dir, "p");
  const git = (...a: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(root); git("init", "-q", "-b", "develop");
  const commit = (name: string) => { writeFileSync(join(root, name), name); git("add", "-A"); git("commit", "-qm", name); return git("rev-parse", "HEAD"); };
  commit("init");
  const branch = (name: string) => { git("checkout", "-qb", name, "develop"); const sha = commit(name); git("checkout", "-q", "develop"); return sha; };
  const card = (id: string, sha: string, o: object = {}) => ({ project: "alpha", id, title: id, finished: { check: { code: true, sha, base: "develop" } }, ...o }) as unknown as PlannerTask;
  const look = (cards: PlannerTask[], o: Partial<WhereInput> = {}) => whereCards({ root, cards, mergeCommit: async () => undefined, ...o });
  return { git, commit, branch, card, look, root };
}
const PR = { pr: { url: "https://github.com/o/r/pull/1", state: "merged", at: 1 } };

describe("where a card's work is", () => {
  it("follows it from the branch into the base, a release and what runs", async () => {
    const r = repo(); const sha = r.branch("a"), before = r.git("rev-parse", "develop"), t = r.card("t1", sha);
    expect(await r.look([t], { installed: `0.1.0-dev.g${before.slice(0, 8)}`, running: `0.1.0-dev.g${before.slice(0, 8)}` })).toEqual([{ project: "alpha", id: "t1", title: "t1", base: "develop", merged: false, build: false, running: false, runs: `0.1.0-dev.g${before.slice(0, 8)}` }]);
    r.git("merge", "-q", "--no-ff", "-m", "m", "a"); const dev = `0.1.0-dev.g${r.git("rev-parse", "--short=8", "HEAD")}`;
    expect((await r.look([t], { installed: dev, running: before }))[0]).toMatchObject({ merged: true, build: `${dev} (installed here)`, running: false });
    r.git("tag", "v0.2.0"); r.commit("later"); r.git("tag", "v0.3.0");
    expect((await r.look([t], { installed: dev, running: "0.3.0" }))[0]).toMatchObject({ build: "v0.2.0", running: true });
  });
  it("finds a squashed pull request by the commit it became", async () => {
    const r = repo(); const sha = r.branch("a"); r.git("merge", "-q", "--squash", "a"); r.git("commit", "-qm", "a (#1)"); const squash = r.git("rev-parse", "HEAD");
    r.git("tag", "v1.0.0");
    expect((await r.look([r.card("t1", sha, PR)], { mergeCommit: async () => squash, running: "v1.0.0" }))[0]).toMatchObject({ merged: true, build: "v1.0.0", running: true });
  });
  it("never says no to what it cannot find out", async () => {
    const r = repo(); const sha = r.branch("a"); r.git("merge", "-q", "a");
    // GitHub does not say what it became; a version nobody knows; a commit that is not here.
    expect((await r.look([r.card("t1", "f".repeat(40), PR)], { running: "9.9.9" }))[0]).toEqual({ project: "alpha", id: "t1", title: "t1", base: "develop", merged: true, runs: "9.9.9" });
    const odd = (await r.look([r.card("t1", sha)], { installed: "nightly", running: "nightly" }))[0];
    expect(odd).toMatchObject({ merged: true }); expect(odd).not.toHaveProperty("build"); expect(odd).not.toHaveProperty("running");
    expect((await r.look([r.card("t2", sha.replace(/./g, "e"))]))[0]).not.toHaveProperty("merged");
  });
  it("reads a version the way it is written", async () => {
    const r = repo(); const sha = r.git("rev-parse", "HEAD"); r.git("tag", "2.0.0");
    for (const v of [sha, sha.slice(0, 7), `0.49.0-dev.g${sha.slice(0, 8)}`, "2.0.0", "v2.0.0", "app 2.0.0"]) expect(await commitOf(r.root, v), v).toBe(sha);
    for (const v of ["", "latest", "3.0.0", "--help"]) expect(await commitOf(r.root, v), v).toBeUndefined();
  });
});

describe("the three facts", () => {
  const c = (id: string, o: object = {}) => ({ project: "alpha", id, title: id, base: "develop", ...o });
  it("say which cards and where", () => {
    const [m, b, r] = whereRows([c("t1", { merged: true, build: "v1.0.0", running: true, runs: "1.0.0" }), c("t2", { merged: true, build: false, running: false, runs: "1.0.0" }), { ...c("t3", { merged: false, build: false, runs: "1.0.0" }), project: "beta" }], "alpha");
    expect(m).toEqual({ what: "Merged", has: 2, of: 3, state: "part", says: "In develop: t1, t2. Not merged: beta/t3." });
    expect(b).toEqual({ what: "In a build", has: 1, of: 3, state: "part", says: "In v1.0.0: t1. In no build found: t2, beta/t3." });
    expect(r).toEqual({ what: "Running on this machine", has: 1, of: 3, state: "part", says: "1.0.0 runs here. It has t1. It does not have t2. Not known: beta/t3." });
  });
  it("are not known rather than no", () => {
    const [m, b, r] = whereRows([c("t1"), c("t2", { running: false })], "alpha");
    expect([m.state, b.state, r.state]).toEqual(["unknown", "unknown", "unknown"]);
    expect(whereRows([c("t1")], "alpha")[2].says).toBe("What runs here is not known (a line 'running: <command>' in done.yaml says it), for: t1.");
  });
});

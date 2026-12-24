import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerClaim } from "@squadrant/shared";
import { checkFinished, movedSince, type FinishInput, type PrFacts } from "../finish-check.js";

/** A project with a remote-like base branch and a worktree for the task. */
function repo(o: { verify?: boolean } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fin-")));
  const root = join(dir, "p"), wt = join(dir, "wt");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(root);
  git(root, "init", "-q", "-b", "develop");
  if (o.verify) { mkdirSync(join(root, ".squadrant")); writeFileSync(join(root, ".squadrant/verify.json"), JSON.stringify({ base: "develop", steps: [{ name: "t", command: "true" }] })); }
  writeFileSync(join(root, ".gitignore"), ".squadrant/evidence\n");
  git(root, "add", "-A"); git(root, "commit", "-qm", "init");
  git(root, "worktree", "add", "-q", "-b", "crew/t1", wt);
  const commit = (cwd = wt, name = "a") => { writeFileSync(join(cwd, name), String(Math.random())); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", name); return git(cwd, "rev-parse", "HEAD"); };
  const evidence = (sha: string, e: object = { green: true }) => { mkdirSync(join(wt, ".squadrant/evidence"), { recursive: true }); writeFileSync(join(wt, `.squadrant/evidence/${sha}.json`), JSON.stringify(e)); };
  const text = join(dir, "pr.md"); writeFileSync(text, "feat: a thing\n\nWhy.\n");
  const live = join(dir, "live"); mkdirSync(live); writeFileSync(join(live, "log.md"), "ok");
  const s = { pr: undefined as PrFacts | undefined };
  const check = (claim: PlannerClaim = { liveCheck: live, prText: text }, more: Partial<FinishInput> = {}) =>
    checkFinished({ cwd: wt, root, child: false, claim, policy: "warn", workflow: true, prOf: async () => s.pr, now: 1, ...more });
  return { dir, root, wt, git, commit, evidence, text, live, s, check };
}

describe("the check on finished work", () => {
  it("lets work without commits pass as no code", async () => {
    const r = repo();
    expect(await r.check({})).toEqual({ at: 1, code: false, cwd: r.wt });
    expect(await checkFinished({ cwd: r.dir, root: r.root, child: false, claim: {}, policy: "warn", workflow: true, prOf: async () => undefined, now: 1 })).toMatchObject({ code: false });
  });
  it("says what it found for work that is all there", async () => {
    const r = repo({ verify: true });
    const sha = r.commit(); r.evidence(sha);
    expect(await r.check()).toEqual({ at: 1, code: true, cwd: r.wt, sha, branch: "crew/t1", base: "develop", evidence: "green", liveCheck: r.live, ci: "none", prText: r.text });
  });
  it("names everything that is missing at once", async () => {
    const r = repo({ verify: true });
    r.commit(); writeFileSync(join(r.wt, "new"), "x");
    const e = await r.check({}).catch((x: Error) => x.message);
    expect(e).toContain("1 file is not committed");
    expect(e).toContain("evidence is missing");
    expect(e).toContain("No live check");
    expect(e).toContain("No text for the pull request");
  });
  it("does not take files that were never committed for no code", async () => {
    const r = repo();
    writeFileSync(join(r.wt, "new"), "x");
    await expect(r.check()).rejects.toThrow("not committed");
  });

  it("wants evidence for exactly this commit", async () => {
    const r = repo({ verify: true });
    r.evidence(r.commit());
    const next = r.commit();
    await expect(r.check()).rejects.toThrow("evidence is stale");
    r.evidence(next, { green: false });
    await expect(r.check()).rejects.toThrow("evidence is red");
    expect((await r.check(undefined, { policy: "off" })).evidence).toBe("none");
  });
  it("skips evidence in a repo that declares no steps", async () => {
    const r = repo(); r.commit();
    expect((await r.check()).evidence).toBe("none");
  });

  it("wants a live check that exists, or the reason why there is none", async () => {
    const r = repo(); r.commit();
    await expect(r.check({ liveCheck: "/no/such", prText: r.text })).rejects.toThrow("/no/such does not exist");
    expect(await r.check({ noLiveCheck: "docs only", prText: r.text })).toMatchObject({ noLiveCheck: "docs only" });
  });
  it("marks a live check from before the last commit", async () => {
    const r = repo(); r.commit();
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(r.live, "log.md"), old, old); utimesSync(r.live, old, old);
    expect((await r.check()).liveCheckOlder).toBe(true);
    writeFileSync(join(r.live, "log.md"), "again");
    expect((await r.check()).liveCheckOlder).toBeUndefined();
  });

  it("wants the checks of an open pull request to have passed for this commit", async () => {
    const r = repo(); const head = r.commit();
    const pr = (x: Partial<PrFacts>) => { r.s.pr = { url: "https://github.com/x/y/pull/1", state: "open", head, ci: "green", ...x }; };
    pr({ ci: "red" }); await expect(r.check()).rejects.toThrow("checks of https://github.com/x/y/pull/1 failed");
    pr({ ci: "running" }); await expect(r.check()).rejects.toThrow("still running");
    pr({ head: "other" }); await expect(r.check()).rejects.toThrow("does not have the newest commit");
    pr({}); expect(await r.check({ liveCheck: r.live })).toMatchObject({ ci: "green" });
    pr({ ci: "none" }); expect((await r.check({ liveCheck: r.live })).ci).toBe("none");
    pr({ state: "closed", ci: "red" }); await expect(r.check({ liveCheck: r.live })).rejects.toThrow("No text for the pull request");
    pr({ state: "merged", ci: "red" }); expect((await r.check({ liveCheck: r.live })).ci).toBe("none");
  });
  it("wants a text for the pull request only where Done runs steps, and with a title", async () => {
    const r = repo(); r.commit();
    expect((await r.check({ liveCheck: r.live }, { workflow: false })).prText).toBeUndefined();
    writeFileSync(r.text, "\nbody");
    await expect(r.check()).rejects.toThrow("no title");
    await expect(r.check({ liveCheck: r.live, prText: "/no/text" })).rejects.toThrow("cannot be read");
  });

  it("asks a captain's crew for commits and evidence only", async () => {
    const r = repo({ verify: true }); const sha = r.commit();
    r.s.pr = { url: "u", state: "open", head: "x", ci: "red" };
    await expect(r.check({}, { child: true })).rejects.toThrow("evidence is missing");
    r.evidence(sha);
    expect(await r.check({}, { child: true })).toEqual({ at: 1, code: true, cwd: r.wt, sha, branch: "crew/t1", base: "develop", evidence: "green" });
  });

  it("looks in the worktree a session names, when it runs in the project's own checkout", async () => {
    const r = repo(); r.commit();
    writeFileSync(join(r.root, "someone-elses"), "x");
    expect((await r.check({}, { cwd: r.root })).code).toBe(false);
    expect(await r.check({ worktree: r.wt, liveCheck: r.live, prText: r.text }, { cwd: r.root })).toMatchObject({ code: true, cwd: r.wt });
    await expect(r.check({ worktree: repo().wt }, { cwd: r.root })).rejects.toThrow("no worktree of this project");
  });
});

describe("what was checked and what is there now", () => {
  it("sees new commits, new files, a branch that is the base, and a worktree that is gone", async () => {
    const r = repo(); r.commit();
    const c = await r.check();
    expect(await movedSince(c)).toBeUndefined();
    writeFileSync(join(r.wt, "new"), "x");
    expect(await movedSince(c)).toContain("not committed");
    r.commit();
    expect(await movedSince(c)).toContain("other commits than the checked one");
    expect(await movedSince({ ...c, cwd: r.root, sha: r.git(r.root, "rev-parse", "HEAD") })).toContain("works on develop itself");
    expect(await movedSince({ ...c, cwd: "/no/such" })).toContain("is gone");
  });
});

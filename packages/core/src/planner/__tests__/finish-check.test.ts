import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerClaim } from "@squadrant/shared";
import { whatHappened } from "../refused.js";
import { checkFinished, conflictOf, conflictSays, movedSince, workChanged, type FinishInput, type PrFacts } from "../finish-check.js";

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
  const live = join(dir, "live"); mkdirSync(live); writeFileSync(join(live, "review.html"), "<p>ok</p>");
  const s = { pr: undefined as PrFacts | undefined };
  const check = (claim: PlannerClaim = { liveCheck: live, prText: text }, more: Partial<FinishInput> = {}) =>
    checkFinished({ cwd: wt, root, child: false, claim, policy: "warn", workflow: true, prOf: async () => s.pr, now: 1, since: 0, ...more });
  return { dir, root, wt, git, commit, evidence, text, live, s, check };
}

describe("the check on finished work", () => {
  it("lets work without commits pass as no code", async () => {
    const r = repo();
    expect(await r.check({})).toEqual({ at: 1, code: false, cwd: r.wt, sha: expect.any(String) });
    expect(await checkFinished({ cwd: r.dir, root: r.root, child: false, claim: {}, policy: "warn", workflow: true, prOf: async () => undefined, now: 1, since: 0 })).toMatchObject({ code: false });
  });
  it("wants of the live check of a goal that something was looked at, and nothing else (t57)", async () => {
    const r = repo({ verify: true }); r.commit(); writeFileSync(join(r.wt, "new"), "x");
    expect(await r.check({ liveCheck: r.live, liveResult: "holds" }, { checksGoal: true })).toEqual({ at: 1, code: false, cwd: r.wt, liveCheck: r.live, liveResult: "holds" });
    expect(await r.check({ noLiveCheck: "nothing runs here" }, { checksGoal: true })).toMatchObject({ code: false, noLiveCheck: "nothing runs here" });
    await expect(r.check({}, { checksGoal: true })).rejects.toThrow("No live check");
    await expect(r.check({ liveCheck: "/nowhere" }, { checksGoal: true })).rejects.toThrow("/nowhere does not exist");
  });
  it("takes the live check of a goal only with one of the three results, and asks no other card for one (t67)", async () => {
    const r = repo(); r.commit();
    for (const liveResult of ["holds", "partly", "does not hold"]) expect(await r.check({ liveCheck: r.live, liveResult }, { checksGoal: true })).toMatchObject({ liveResult });
    for (const claim of [{}, { liveResult: "fine" }, { liveResult: "not made" }]) await expect(r.check({ liveCheck: r.live, ...claim }, { checksGoal: true })).rejects.toThrow(/No result of the live check[^]*"holds"[^]*"partly"[^]*"does not hold"/);
    // Without a check there is nothing it could have found.
    expect(await r.check({ noLiveCheck: "nothing runs here", liveResult: "holds" }, { checksGoal: true })).toEqual({ at: 1, code: false, cwd: r.wt, noLiveCheck: "nothing runs here" });
    expect(await r.check({ liveCheck: r.live, liveResult: "fine", prText: r.text })).not.toHaveProperty("liveResult");
  });
  it("takes a live check only with the one page the operator reviews, for a card and for a whole goal (t100)", async () => {
    const r = repo(); r.commit();
    const file = (name: string, text: string) => { const p = join(r.dir, name); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); return p; };
    const template = join(__dirname, "../../../../../plugin/skills/live-check/templates/review.html");
    file("bare/log.md", "ok"); file("sample/review.html", readFileSync(template, "utf-8"));
    file("stale/review.html", "<p>ok</p>"); file("stale/review.json", "{}");
    utimesSync(join(r.dir, "stale/review.html"), 1000, 1000);
    for (const more of [{}, { checksGoal: true }]) {
      const says = (path: string) => r.check({ liveCheck: path, liveResult: "holds", prText: r.text }, more).then(() => "taken", (e: Error) => e.message);
      const bare = join(r.dir, "bare");
      expect(await says(bare)).toContain(`No review page: ${bare} has no review.html. Run 'squadrant live-check run ${bare}', write what was checked to review.json in the folder it prints`);
      expect(await says(bare)).toContain(`squadrant live-check page ${bare}'`);
      expect(await says(join(bare, "log.md"))).toContain(`log.md is no page. Run 'squadrant live-check run ${bare}'`);
      expect(await says(join(r.dir, "sample"))).toContain("The review page is the unfilled sample");
      expect(await says(template)).toContain("The review page is the unfilled sample");
      expect(await says(join(r.dir, "stale"))).toContain("The review page is older than what was checked");
      expect(await says(r.live)).toBe("taken");
      expect(await says(file("one.html", "<p>ok</p>"))).toBe("taken");
    }
    const e = await r.check({ liveCheck: join(r.dir, "bare"), prText: r.text }).catch((x: Error) => x);
    expect(whatHappened(e as Error)).toEqual({ said: ["No review page"] });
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
  it("takes the folder that holds the runs, and reads the newest one (t133)", async () => {
    const r = repo(); r.commit();
    const card = join(r.dir, "card"), one = join(card, "run-20261231-100000"), two = join(card, "run-20261231-120000");
    mkdirSync(one, { recursive: true }); writeFileSync(join(one, "review.html"), "<p>ok</p>");
    expect(await r.check({ liveCheck: card, prText: r.text })).toMatchObject({ liveCheck: card });
    mkdirSync(two); writeFileSync(join(two, "review.json"), "{}");
    await expect(r.check({ liveCheck: card, prText: r.text })).rejects.toThrow(`squadrant live-check page ${two}'`);
    writeFileSync(join(two, "review.html"), "<p>ok</p>");
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(two, "review.json"), old, old); utimesSync(join(two, "review.html"), old, old);
    expect((await r.check({ liveCheck: card, prText: r.text })).liveCheckOlder).toBe(true);
  });
  it("marks a live check from before the last commit", async () => {
    const r = repo(); r.commit();
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(r.live, "review.html"), old, old); utimesSync(r.live, old, old);
    expect((await r.check()).liveCheckOlder).toBe(true);
    // Only the page made again from an old review.json is no new check.
    writeFileSync(join(r.live, "review.json"), "{}"); utimesSync(join(r.live, "review.json"), old, old);
    writeFileSync(join(r.live, "review.html"), "<p>again</p>");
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
    // Merged before this commit: the new work needs a pull request, and so a text, of its own.
    pr({ state: "merged", head: "older" }); await expect(r.check({ liveCheck: r.live })).rejects.toThrow("No text for the pull request");
  });
  it("leaves the pull request and its checks to the steps before review, where the project has them", async () => {
    const r = repo(); const head = r.commit();
    const pr = (x: Partial<PrFacts>) => { r.s.pr = { url: "https://github.com/x/y/pull/1", state: "open", head, ci: "green", ...x }; };
    for (const x of [{ ci: "red" as const }, { ci: "running" as const }, { head: "other" }]) { pr(x); expect((await r.check(undefined, { pre: true })).ci).toBe("none"); }
    pr({}); expect((await r.check(undefined, { pre: true })).ci).toBe("green");
    r.s.pr = undefined;
    await expect(r.check({ liveCheck: r.live }, { pre: true })).rejects.toThrow("No text for the pull request");
    expect(await r.check({ liveCheck: r.live }, { pre: true, prOf: async () => { throw new Error("GitHub is down"); } }).catch((e: Error) => e.message)).not.toContain("GitHub is down");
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
    expect((await r.check({ leftWork: "someone else's" }, { cwd: r.root })).code).toBe(false);
    expect(await r.check({ worktree: r.wt, liveCheck: r.live, prText: r.text }, { cwd: r.root })).toMatchObject({ code: true, cwd: r.wt });
    await expect(r.check({ worktree: repo().wt }, { cwd: r.root })).rejects.toThrow("no worktree of this project");
  });
});

describe("which branch the work goes into", () => {
  const plain = (branch: string) => { const r = repo(); r.git(r.root, "branch", "-m", branch); return r; };
  it("is the shared branch it is nearest to, not simply the remote's default", async () => {
    const r = repo(); // develop, with main one commit behind
    r.git(r.root, "branch", "main"); r.commit(r.root, "on-develop"); r.git(r.wt, "reset", "-q", "--hard", "develop"); r.commit();
    r.git(r.root, "update-ref", "refs/remotes/origin/main", "main"); r.git(r.root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    expect((await r.check()).base).toBe("develop");
    expect((await r.check(undefined, { base: "main" })).base).toBe("main");
    r.git(r.root, "update-ref", "refs/remotes/origin/main", "develop"); // both equally near, as after a release
    await expect(r.check()).rejects.toThrow("not clear which branch");
    expect((await r.check(undefined, { base: "develop" })).base).toBe("develop");
    r.git(r.wt, "reset", "-q", "--hard", "develop");
    expect((await r.check({})).code).toBe(false);
  });
  it("is asked for when it cannot be told, where Done runs steps", async () => {
    const r = plain("trunk"); r.commit();
    await expect(r.check()).rejects.toThrow("not clear which branch");
    expect((await r.check(undefined, { base: "trunk" })).base).toBe("trunk");
    await expect(r.check(undefined, { base: "gone" })).rejects.toThrow("gone, named in done.yaml, is not there");
    expect((await r.check(undefined, { workflow: false })).code).toBe(true);
  });
});

describe("work that Done could never take", () => {
  it("is refused at the report: on no branch, or on a shared one", async () => {
    const r = repo(); r.commit(); r.git(r.wt, "checkout", "-q", "--detach");
    await expect(r.check()).rejects.toThrow("on no branch");
    const s = repo(); s.git(s.wt, "checkout", "-q", "-b", "master"); s.commit(s.wt);
    await expect(s.check()).rejects.toThrow("on master itself");
  });
  it("a project in a folder of a repo: files of someone else do not block research", async () => {
    const r = repo(); mkdirSync(join(r.root, "app")); writeFileSync(join(r.root, "notes"), "x");
    expect((await r.check({}, { root: join(r.root, "app"), cwd: join(r.root, "app") })).code).toBe(false);
  });
});

describe("work left in the project's own checkout (t51)", () => {
  /** A project whose develop is on a remote as it is now, and a session that works in the project's own checkout. */
  function main(o: { remote?: boolean } = {}) {
    const r = repo();
    const pushed = () => r.git(r.root, "update-ref", "refs/remotes/origin/develop", "develop");
    if (o.remote !== false) pushed();
    const report = (claim: PlannerClaim = {}, more: Partial<FinishInput> = {}) => r.check(claim, { cwd: r.root, since: Date.now() + 60_000, ...more });
    return { ...r, pushed, report, file: (name: string, text = "x") => { mkdirSync(join(r.root, name, ".."), { recursive: true }); writeFileSync(join(r.root, name), text); } };
  }
  const HOW = /branch in a worktree of its own[^]*as worktree[^]*leftWork[^]*--left-work/;

  it("files that are not committed are not taken for no code without a word", async () => {
    const r = main(); r.file("a"); r.file("b"); r.file(".gitignore", "changed\n");
    const e = await r.report().catch((x: Error) => x) as Error;
    expect(e.message).toContain(`Work lies in the project's own checkout. In ${r.root}: 3 files not committed (.gitignore, a, b).`);
    expect(e.message).toMatch(HOW);
    expect(whatHappened(e)).toEqual({ said: ["Work lies in the project's own checkout"] });
  });
  it("neither are commits on the shared branch that its remote does not have", async () => {
    const r = main(); r.commit(r.root);
    await expect(r.report()).rejects.toThrow(`In ${r.root}: 1 commit on develop that is not on its remote.`);
    r.file("x");
    await expect(r.report()).rejects.toThrow("1 file not committed (x) and 1 commit on develop that is not on its remote.");
    r.commit(r.root, "x"); r.pushed();
    expect(await r.report()).toMatchObject({ code: false });
  });
  it("without a remote it is the commits since the card was made", async () => {
    const r = main({ remote: false }); r.commit(r.root);
    expect(await r.report()).toMatchObject({ code: false });
    await expect(r.report({}, { since: Date.now() - 60_000 })).rejects.toThrow("2 commits on develop since the card was made.");
  });
  it("passes with the session's word about it, which is kept with what lies there", async () => {
    const r = main(); r.file("a");
    expect(await r.report({ leftWork: "the operator's notes" })).toMatchObject({ code: false, cwd: r.root, left: { says: "1 file not committed (a)", why: "the operator's notes" } });
    await expect(r.report({ leftWork: "  " })).rejects.toThrow("Work lies in");
  });
  it("a clean checkout needs no word, and a word about nothing is not kept", async () => {
    const r = main();
    expect(await r.report()).toMatchObject({ code: false });
    expect(await r.report({ leftWork: "nothing" })).not.toHaveProperty("left");
  });
  it("does not count what squadrant wrote there, or a worktree inside it", async () => {
    const r = main(); r.file(".claude/settings.local.json", "{}");
    r.git(r.root, "worktree", "add", "-q", "-b", "crew/t2", join(r.root, ".worktrees/a"));
    expect(await r.report()).toMatchObject({ code: false });
  });
  it("a project in a folder of a repo: only its own folder counts", async () => {
    const r = main(), root = join(r.root, "app"), more = { root, cwd: root };
    r.file("notes"); r.file("app/.claude/settings.local.json", "{}");
    expect(await r.report({}, more)).toMatchObject({ code: false });
    r.file("app/mine");
    await expect(r.report({}, more)).rejects.toThrow(`In ${root}: 1 file not committed (app/mine).`);
    r.git(r.root, "add", "notes"); r.git(r.root, "commit", "-qm", "notes");
    await expect(r.report({}, more)).rejects.toThrow("1 file not committed (app/mine).");
    r.git(r.root, "add", "app/mine"); r.git(r.root, "commit", "-qm", "mine");
    await expect(r.report({}, more)).rejects.toThrow("1 commit on develop that is not on its remote.");
  });
  it("many files are counted, not all named", async () => {
    const r = main(); for (const n of "abcdefgh") r.file(n);
    await expect(r.report()).rejects.toThrow("8 files not committed (a, b, c, d, e and 3 more).");
  });
  it("a session in a worktree of its own is not asked about the project's checkout", async () => {
    const r = main(); r.file("a");
    expect(await r.check({})).toMatchObject({ code: false, cwd: r.wt });
  });

  it("work done there after the report counts as changed work; what lay there, and what is pulled, does not", async () => {
    const r = main(); r.file("a");
    const c = await r.report({ leftWork: "notes" });
    expect(await workChanged(c)).toBe(false);
    r.file("a", "more text");
    expect(await workChanged(c)).toBe(true);
    const d = await r.report({ leftWork: "notes" });
    r.git(r.root, "commit", "-q", "--allow-empty", "-m", "pulled"); r.pushed();
    expect(await workChanged(d)).toBe(false);
    r.git(r.root, "commit", "-q", "--allow-empty", "-m", "here");
    expect(await workChanged(d)).toBe(true);
  });
  it("without a remote a commit after the report is seen too", async () => {
    const r = main({ remote: false }), c = await r.report();
    expect(await workChanged(c)).toBe(false);
    r.git(r.root, "commit", "-q", "--allow-empty", "-m", "here");
    expect(await workChanged(c)).toBe(true);
  });
  it("a clean checkout too: a new file after the report is seen", async () => {
    const r = main(), c = await r.report();
    expect(await workChanged(c)).toBe(false);
    r.file("new");
    expect(await workChanged(c)).toBe(true);
  });
});

it("a pull request GitHub cannot tell about is not taken for none", async () => {
  const r = repo(); r.commit();
  await expect(r.check(undefined, { prOf: async () => { throw new Error("GitHub could not say (timeout)"); } })).rejects.toThrow("GitHub could not say (timeout). Try again");
});

describe("what the gate says no to, and what broke (t81)", () => {
  const no = async (p: Promise<unknown>) => whatHappened(await p.then(() => { throw new Error("it passed"); }, (e: Error) => e));
  it("names each missing thing without its details", async () => {
    const r = repo({ verify: true }); r.commit(); writeFileSync(join(r.wt, "new"), "x");
    expect(await no(r.check({}))).toEqual({ said: ["1 file is not committed", "Verify evidence is missing", "No live check", "No text for the pull request"] });
  });
  it("a conflict is the same thing whatever files it is in", async () => {
    const r = repo(); r.commit(); r.commit(r.root, "a");
    expect(await no(r.check())).toEqual({ said: ["It conflicts with develop"] });
  });
  it("GitHub that gave no answer broke; what else is missing is still said", async () => {
    const r = repo(); r.commit();
    expect(await no(r.check({ prText: r.text }, { prOf: async () => { throw new Error("GitHub could not say (timeout)"); } })))
      .toEqual({ broke: "GitHub could not say (timeout). Try again in a moment.", said: ["No live check"] });
  });
  it("a worktree of another project is a refusal, a bug in the check is not", async () => {
    const r = repo(), other = repo();
    expect((await no(r.check({ worktree: other.wt }))).broke).toBeUndefined();
    expect(whatHappened(new TypeError("x is undefined"))).toEqual({ broke: "x is undefined" });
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
    // After a step for the session new commits are fine; nothing else is.
    expect(await movedSince(c, { commits: true })).toBeUndefined();
    r.git(r.wt, "checkout", "-q", "-b", "other");
    expect(await movedSince(c, { commits: true })).toContain("on the branch other");
  });
});

describe("a conflict with the base", () => {
  /** The task and the base both changed the same file since the branch was cut. */
  const apart = (o: { verify?: boolean } = {}) => { const r = repo(o); const sha = r.commit(r.wt, "a"); r.commit(r.wt, "b"); r.commit(r.root, "a"); r.commit(r.root, "c"); return { ...r, sha }; };

  it("is found with its files, and the worktree is not touched", async () => {
    const r = apart();
    const head = r.git(r.wt, "rev-parse", "HEAD");
    expect(await conflictOf(r.wt, "develop")).toEqual({ ref: "develop", files: ["a"] });
    expect(r.git(r.wt, "rev-parse", "HEAD")).toBe(head);
    expect(r.git(r.wt, "status", "--porcelain")).toBe("");
  });
  it("is none for a branch that merges cleanly, or when git cannot tell", async () => {
    const r = repo(); r.commit(r.wt, "a"); r.commit(r.root, "c");
    expect(await conflictOf(r.wt, "develop")).toBeUndefined();
    expect(await conflictOf(r.wt, "no-such-branch")).toBeUndefined();
    expect(await conflictOf(join(r.dir, "nowhere"), "develop")).toBeUndefined();
  });
  it("is looked for on the remote's base, fetched first", async () => {
    const r = repo(); r.commit(r.wt, "a");
    const remote = join(r.dir, "remote.git"), other = join(r.dir, "other");
    execFileSync("git", ["init", "-q", "--bare", "-b", "develop", remote]);
    r.git(r.root, "remote", "add", "origin", remote); r.git(r.root, "push", "-q", "-u", "origin", "develop");
    execFileSync("git", ["clone", "-q", remote, other], { stdio: "ignore" });
    r.commit(other, "a"); r.git(other, "push", "-q");
    expect(await conflictOf(r.wt, "develop")).toEqual({ ref: "origin/develop", files: ["a"] });
  });
  it("refuses the finished report, with the files and the way to solve it", async () => {
    const r = apart();
    const e = await r.check().catch((x: Error) => x.message);
    expect(e).toContain("It conflicts with develop in: a. Merge the base into your branch");
    expect(e).toContain("git merge develop");
    expect(e).toMatch(/never rebase/i);
  });
  it("is not looked for where Done runs nothing, or for a captain's crew", async () => {
    const r = apart();
    expect(await r.check({ noLiveCheck: "x" }, { workflow: false })).toMatchObject({ code: true });
    expect(await r.check({}, { child: true })).toMatchObject({ code: true });
  });
  it("names a few files and counts the rest", () => {
    expect(conflictSays("develop", { ref: "origin/develop", files: ["a", "b", "c", "d", "e", "f", "g", "h"] })).toBe("It conflicts with develop in: a, b, c, d, e, f and 2 more.");
  });
});

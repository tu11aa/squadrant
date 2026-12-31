// t94: stacked cards on real git with a real remote: the gate, a fix from below, and every way the lower one can be merged. Sessions and GitHub are played.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { newestBase, type SquadrantConfig } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { OP, WED } from "./helpers.js";

// Real git, many times: slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const YAML = `base: develop
pre-done:
  - name: Review
    run: git diff --name-only "$SQUADRANT_BASE"..."$SQUADRANT_SHA" > "../review-$SQUADRANT_TASK"; echo "$SQUADRANT_TASK $SQUADRANT_BASE $SQUADRANT_TRUNK" >> ../bases
    review: true
  - name: Push
    run: git push -q origin HEAD
  - name: Stack
    run: "true"
    stack: true
done:
  - name: Ask for a review
    run: echo "$SQUADRANT_TASK" >> ../asked
`;

function setup(yaml = YAML) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "stack-"))), root = join(dir, "p"), remote = join(dir, "remote.git"), hub = join(dir, "hub");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  mkdirSync(root); git(root, "init", "-q", "-b", "develop");
  const commit = (cwd: string, file: string, text: string) => { writeFileSync(join(cwd, file), text); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", `${file}: ${text}`); return git(cwd, "rev-parse", "HEAD"); };
  commit(root, "base", "0");
  execFileSync("git", ["init", "-q", "--bare", "-b", "develop", remote]);
  git(root, "remote", "add", "origin", remote); git(root, "push", "-q", "origin", "develop");
  execFileSync("git", ["clone", "-q", remote, hub]); // where GitHub merges
  mkdirSync(join(dir, "docs/alpha"), { recursive: true }); writeFileSync(join(dir, "docs/alpha/done.yaml"), yaml);
  const s = { now: WED, activity: {} as Record<string, SessionActivity["activity"]>, told: [] as string[], prs: {} as Record<string, { url: string; state: "open" | "merged" | "closed"; commit?: string; head?: string }>, operator: [] as string[], sessions: [] as { sessionId: string; cwd: string }[] };
  const of = (cwd: string) => s.prs[git(cwd, "rev-parse", "--abbrev-ref", "HEAD")];
  const host = {
    start: async () => {}, close: async () => {}, pick: async () => {}, notice: async () => {}, showTab: async () => {}, options: async () => [], sessions: () => s.sessions,
    resume: async (p: string, t: string, m?: string) => { s.told.push(`${t}: ${m ?? ""}`); s.activity[taskPaneKey(p, t)] = "idle"; }, deliver: async (_p: string, t: string, _f: string, m: string) => { s.told.push(`${t}: ${m}`); },
    end: async (p: string, t: string) => { s.activity[taskPaneKey(p, t)] = "ended"; return "Closed"; },
    prState: async (url: string) => Object.values(s.prs).find((p) => p.url === url)?.state, prOf: async (cwd: string) => of(cwd), prFacts: async (cwd: string) => { const p = of(cwd); return p && { ...p, head: git(cwd, "ls-remote", "origin", git(cwd, "rev-parse", "--abbrev-ref", "HEAD")).split(/\s/)[0], ci: "none" as const }; },
    mergeCommit: async (url: string) => Object.values(s.prs).find((p) => p.url === url)?.commit, prHead: async (url: string) => Object.values(s.prs).find((p) => p.url === url)?.head,
  } as unknown as PlannerHost;
  const config = { projects: { alpha: { path: root, captainName: "c", commander: true } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(dir, "state"), docsRoot: join(dir, "docs"), config: () => config, now: () => s.now, log: () => {}, crew: () => undefined,
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.now } : undefined),
    bind: () => {}, host: () => host, intoRole: (_p, id) => { s.told.push(`into role ${id}`); }, toCommander: async () => {}, toOperator: (_p, _i, t) => { s.operator.push(t); }, morning: () => {}, crewTier: () => "alert_only", verifyGate: () => "off",
  });
  const act = (a: object, by: object = OP) => { s.now += 1000; return planner.door("alpha", a, by); };
  const card = (id: string) => planner.board().tasks.find((t) => t.id === id)!;
  const until = async (ok: () => boolean, what = "it") => { for (let i = 0; i < 500; i++) { if (ok()) return; s.now += 1000; planner.tick(); await new Promise((r) => setTimeout(r, 5)); } throw new Error(`did not happen: ${what}; ${JSON.stringify({ a: card("t1").finishing, b: card("t2")?.finishing, c: card("t2")?.fixing })}`); };
  const wt = (id: string) => join(dir, id);
  const prText = join(dir, "pr.md"); writeFileSync(prText, "feat: it\n\nWhy.\n");
  /** The session of a card is up in a worktree that is cut as the brief says. */
  const up = async (id: string) => {
    await act({ type: "task.start", id });
    await until(() => !!planner.task("alpha", id)?.setup || card(id).stage === "backlog");
    const { base } = planner.brief("alpha", id);
    git(root, "worktree", "add", "-q", "--no-track", "-b", `crew/${id}`, wt(id), newestBase(root, base ?? "develop", !!base));
    planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}`, cwd: wt(id) });
    s.activity[taskPaneKey("alpha", id)] = "idle";
    planner.prompted("alpha", { task: id, text: "📨 daemon → side.open" });
    await act({ type: "task.move", id, to: "progress" }).catch(() => {});
    return base;
  };
  const report = (id: string, more: object = {}) => act({ type: "report.finished", id, note: "there", noLiveCheck: "a test", prText, ...more }, { role: "captain", via: "mcp", task: id });
  /** Reported finished, through the steps before review, with a pull request on GitHub. */
  const passes = async (id: string) => { await report(id); s.prs[`crew/${id}`] ??= { url: `https://github.com/o/r/pull/${id.slice(1)}`, state: "open" }; await until(() => { const c = card(id); return c.stage === "done" || (!!c.finished && !c.finishing); }, `${id} passes`); };
  /** A look that was under way when it is asked for may have seen the state before. */
  const poll = async () => { for (let i = 0; i < 2; i++) { await planner.checkPrs(); await new Promise((r) => setTimeout(r, 60)); await planner.checkStacks(); } };
  /** GitHub merges the pull request of a card, one way or the other. */
  const merge = (id: string, how: "merge" | "squash") => {
    git(hub, "fetch", "-q"); git(hub, "checkout", "-q", "develop"); git(hub, "reset", "-q", "--hard", "origin/develop");
    if (how === "merge") git(hub, "merge", "-q", "--no-ff", "-m", `Merge ${id}`, `origin/crew/${id}`); else { git(hub, "merge", "-q", "--squash", `origin/crew/${id}`); git(hub, "commit", "-qm", `${id} squashed`); }
    git(hub, "push", "-q", "origin", "develop", `origin/crew/${id}:refs/pull/${id.slice(1)}/head`);
    Object.assign(s.prs[`crew/${id}`], { state: "merged", commit: git(hub, "rev-parse", "HEAD"), head: git(hub, "rev-parse", `origin/crew/${id}`) });
  };
  /** GitHub writes a branch anew on top of develop, as it does when that has no conflict. */
  const rewrite = (id: string, drop: string) => { git(hub, "fetch", "-q"); git(hub, "checkout", "-q", "-B", `crew/${id}`, `origin/crew/${id}`); git(hub, "rebase", "-q", "--onto", "origin/develop", drop); git(hub, "push", "-qf", "origin", `crew/${id}`); return git(hub, "rev-parse", "HEAD"); };
  /** What the pull request of a card shows. */
  const shows = (id: string, on = "develop") => { git(root, "fetch", "-q", "origin"); return git(root, "diff", "--name-only", `origin/${on}...origin/crew/${id}`).split("\n"); };
  const has = (commit: string, inside: string) => { try { git(root, "merge-base", "--is-ancestor", commit, inside); return true; } catch { return false; } };
  const read = (f: string) => readFileSync(join(dir, f), "utf-8").trim().split("\n");
  const plan = async (order: string, n: number) => {
    for (let i = 1; i <= n; i++) await act({ type: "task.create", title: `Card ${i}`, difficulty: "hard", why: "x" });
    await act({ type: "goal.create", text: "Ship", horizon: "week" }); await act({ type: "goal.order", id: "g1", order });
  };
  return { dir, root, git, commit, s, planner, act, card, until, wt, up, report, passes, poll, merge, rewrite, shows, has, read, plan };
}
/** t1 and t2 on it, both through; nobody merged. */
async function two() {
  const x = setup(); await x.plan("t1 > t2", 2);
  await x.up("t1"); const a = x.commit(x.wt("t1"), "one", "1"); await x.passes("t1");
  expect(await x.up("t2")).toBe("crew/t1"); const b = x.commit(x.wt("t2"), "two", "2"); await x.passes("t2");
  return { ...x, a, b };
}

describe("two phases and nobody merging", () => {
  it("the second starts from the branch of the first, and its review and its steps see only its own changes", async () => {
    const x = await two();
    expect(x.has(x.a, "crew/t2")).toBe(true);
    expect(x.read("review-t2")).toEqual(["two"]);
    expect(x.read("bases")).toEqual(["t1 develop develop", "t2 crew/t1 develop"]);
    expect(x.card("t2")).toMatchObject({ stack: { on: "t1", branch: "crew/t1", into: "develop" }, finished: { check: { base: "develop" } } });
    expect(x.shows("t2", "crew/t1")).toEqual(["two"]);
    // Nothing to do: nobody is asked for anything.
    await x.poll(); expect(x.card("t2").finished).toBeTruthy();
  });
  it("work without a commit of its own is no code, whatever the branch below brought", async () => {
    const x = setup(); await x.plan("t1 > t2", 2);
    await x.up("t1"); x.commit(x.wt("t1"), "one", "1"); await x.passes("t1"); await x.up("t2");
    await x.report("t2"); expect(x.card("t2").finished?.check?.code).toBe(false);
  });
  it("without the step the second starts from develop and is held against it", async () => {
    const x = setup(YAML.replace("    stack: true\n", "")); await x.plan("t1 > t2", 2);
    await x.up("t1"); const a = x.commit(x.wt("t1"), "one", "1"); await x.passes("t1");
    expect(await x.up("t2")).toBeUndefined(); x.commit(x.wt("t2"), "two", "2"); await x.passes("t2");
    expect(x.has(a, "crew/t2")).toBe(false); expect(x.read("bases").at(-1)).toBe("t2 develop develop"); expect(x.card("t2").stack).toBeUndefined();
  });
});

describe("a fix on the lower one", () => {
  it("reaches the upper one by a merge and a plain push", async () => {
    const x = await two();
    await x.act({ type: "task.redo", id: "t1", comment: "a bug" });
    const fix = x.commit(x.wt("t1"), "one", "1 fixed"); await x.passes("t1");
    await x.until(() => !!x.card("t2").fixing, "t2 is told");
    const said = x.card("t2").messages.at(-1)!.text;
    expect(said).toMatch(new RegExp(`t2 was waiting for the operator, and t1 "Card 1", which it builds on, has changed\\.[^]*git merge ${fix.slice(0, 12)}`));
    // The gate holds it to that.
    await expect(x.report("t2")).rejects.toThrow(/t1 "Card 1", which this card builds on, has changed/);
    x.git(x.wt("t2"), "merge", "-q", "--no-edit", fix.slice(0, 12)); await x.passes("t2");
    expect(x.shows("t2", "crew/t1")).toEqual(["two"]); expect(x.has(fix, "origin/crew/t2")).toBe(true);
    expect(x.has(x.b, "origin/crew/t2")).toBe(true); // nothing was written anew
    await x.poll(); expect(x.card("t2").fixing).toBeUndefined();
  });
  it("brings back an upper one that is done, whose Done does not run twice", async () => {
    const x = await two();
    await x.act({ type: "task.done", id: "t2" }); await x.until(() => x.card("t2").stage === "done"); await x.until(() => !x.card("t2").closing);
    expect(x.read("asked")).toEqual(["t2"]);
    await x.act({ type: "task.redo", id: "t1", comment: "a bug" });
    const fix = x.commit(x.wt("t1"), "one", "1 fixed"); await x.passes("t1");
    await x.until(() => x.s.told.some((m) => m.startsWith("t2: t2 was done, and")), "t2 is opened with it");
    x.git(x.wt("t2"), "merge", "-q", "--no-edit", fix); await x.passes("t2");
    expect(x.card("t2").stage).toBe("done"); expect(x.read("asked")).toEqual(["t2"]);
  });
  it("that conflicts with the upper one is solved in the upper one's session", async () => {
    const x = await two(); x.commit(x.wt("t2"), "one", "2 changed it"); await x.act({ type: "task.redo", id: "t2" }); await x.passes("t2");
    await x.act({ type: "task.redo", id: "t1" }); const fix = x.commit(x.wt("t1"), "one", "1 fixed"); await x.passes("t1");
    await x.until(() => !!x.card("t2").fixing);
    expect(() => x.git(x.wt("t2"), "merge", "-q", "--no-edit", fix)).toThrow();
    writeFileSync(join(x.wt("t2"), "one"), "both"); x.git(x.wt("t2"), "add", "-A"); x.git(x.wt("t2"), "commit", "-qm", "both"); await x.passes("t2");
    expect(x.shows("t2", "crew/t1")).toEqual(["one", "two"]);
  });
});

describe("a conflict with the branch below", () => {
  it("is no news while the steps of the lower one run: it is told when that passed, and counts as no failure", async () => {
    const x = await two(); x.commit(x.wt("t2"), "one", "2 changed it"); await x.act({ type: "task.redo", id: "t2" }); await x.passes("t2");
    await x.act({ type: "task.redo", id: "t1" }); x.commit(x.wt("t1"), "one", "1 fixed"); x.git(x.wt("t1"), "push", "-q", "origin", "HEAD");
    await x.planner.checkConflicts(); expect(x.card("t2").fixing).toBeUndefined();
    await x.passes("t1"); await x.planner.checkConflicts();
    await x.until(() => !!x.card("t2").fixing); expect(x.card("t2").fixing).toMatchObject({ below: true, n: 0 });
  });
});

describe("the lower one is merged", () => {
  it("with a merge commit: the upper one goes into develop, and nobody has to do anything", async () => {
    const x = await two(); x.merge("t1", "merge"); await x.poll();
    expect(x.card("t2").stack).toBeUndefined(); expect(x.card("t2").finished).toBeTruthy();
    expect(x.shows("t2")).toEqual(["two"]);
    expect(x.planner.events("alpha", { task: "t2" }).at(-1)!.text).toBe('t1 "Card 1" is merged: this one goes into develop now');
  });
  it("with a squash: its session takes the new commit in, and the pull request shows its own changes again", async () => {
    const x = await two(); x.merge("t1", "squash"); await x.poll();
    expect(x.shows("t2")).toEqual(["one", "two"]); // what GitHub shows until then
    const said = x.card("t2").messages.at(-1)!.text, c = x.s.prs["crew/t1"].commit!;
    expect(said).toContain(`git merge ${c.slice(0, 12)}^`); expect(said).toContain(`git merge -s ours ${c.slice(0, 12)}`);
    await expect(x.report("t2")).rejects.toThrow(/merged as a new commit/);
    x.git(x.wt("t2"), "fetch", "-q", "origin"); x.git(x.wt("t2"), "merge", "-q", "--no-edit", `${c}^`); x.git(x.wt("t2"), "merge", "-q", "--no-edit", "-s", "ours", c);
    await x.passes("t2"); await x.poll();
    expect(x.shows("t2")).toEqual(["two"]); expect(x.card("t2").stack).toBeUndefined(); expect(x.read("bases").at(-1)).toBe("t2 develop develop");
  });
  it("and GitHub writes the upper branch anew: nobody is asked, and the next report wants it merged in, not forced over", async () => {
    const x = await two(); x.merge("t1", "squash"); const now = x.rewrite("t2", x.a); await x.poll();
    expect(x.card("t2").finished).toBeTruthy(); expect(x.shows("t2")).toEqual(["two"]);
    await x.act({ type: "task.redo", id: "t2" }); const more = x.commit(x.wt("t2"), "three", "3");
    await expect(x.report("t2")).rejects.toThrow(/git merge origin\/crew\/t2\. Never force a push/);
    x.git(x.wt("t2"), "fetch", "-q", "origin"); x.git(x.wt("t2"), "merge", "-q", "--no-edit", "origin/crew/t2"); await x.passes("t2"); await x.poll();
    expect(x.has(now, "origin/crew/t2")).toBe(true); expect(x.has(more, "origin/crew/t2")).toBe(true);
    expect(x.shows("t2")).toEqual(["three", "two"]); expect(x.card("t2").stack).toBeUndefined();
  });
  it("a branch that GitHub wrote anew and merged needs no step of Done any more", async () => {
    const x = await two(); x.merge("t1", "merge"); x.rewrite("t2", x.a); await x.poll(); x.merge("t2", "merge");
    await x.act({ type: "task.done", id: "t2" }); await x.until(() => x.card("t2").stage === "done");
    expect(() => x.read("asked")).toThrow(); // it would have asked for a review of what is in
  });
  it("both at once: nothing is left to take in", async () => {
    const x = await two(); x.merge("t1", "squash"); x.merge("t2", "squash"); await x.poll();
    expect(x.card("t2").stack).toBeUndefined(); expect(x.card("t2").fixing).toBeUndefined();
  });
  /** The words to the session, done as they are written. */
  const follow = (x: Awaited<ReturnType<typeof two>>, id: string, said: string) => {
    for (const l of said.split("\n").filter((l) => /^git (fetch|merge)/.test(l))) x.git(x.wt(id), ...l.replace(/\s+#.*/, "").split(" ").slice(1), ...(l.startsWith("git merge") ? ["--no-edit"] : []));
  };
  const file = (x: Awaited<ReturnType<typeof two>>, f: string) => readFileSync(join(x.wt("t2"), f), "utf-8");
  it("with a squash that has a fix the upper one never saw: that comes in first, or it would be taken out of develop again", async () => {
    const x = await two();
    await x.act({ type: "task.redo", id: "t2" }); // at work, so nobody tells it of a change below
    await x.act({ type: "task.redo", id: "t1" }); const fix = x.commit(x.wt("t1"), "one", "1 fixed"); await x.passes("t1");
    expect(x.card("t2").fixing).toBeUndefined();
    x.merge("t1", "squash"); await x.poll();
    const c = x.s.prs["crew/t1"].commit!, said = x.card("t2").messages.at(-1)!.text;
    expect(said).toMatch(new RegExp(`git merge ${fix.slice(0, 12)}[^]*git merge ${c.slice(0, 12)}\\^[^]*git merge -s ours ${c.slice(0, 12)}`));
    // Without it the gate says so, also when the new commit is in already.
    x.git(x.wt("t2"), "fetch", "-q"); x.git(x.wt("t2"), "merge", "-q", "--no-edit", "-s", "ours", c); expect(file(x, "one")).toBe("1");
    await expect(x.report("t2")).rejects.toThrow(new RegExp(`git merge ${fix.slice(0, 12)}`));
    x.git(x.wt("t2"), "reset", "-q", "--hard", x.b); await expect(x.report("t2")).rejects.toThrow(new RegExp(`git merge ${fix.slice(0, 12)}`));
    follow(x, "t2", said); await x.passes("t2"); await x.poll();
    expect(x.shows("t2")).toEqual(["two"]); expect(file(x, "one")).toBe("1 fixed"); expect(x.card("t2").stack).toBeUndefined();
  });
  it("with commits that the one who merged put on it: the upper one that waits takes them in too", async () => {
    for (const how of ["squash", "merge"] as const) {
      const x = await two(), hub = join(x.dir, "hub");
      x.git(hub, "fetch", "-q"); x.git(hub, "checkout", "-q", "crew/t1"); const more = x.commit(hub, "one", "1 by the lead"); x.git(hub, "push", "-q", "origin", "crew/t1");
      await x.act({ type: "task.redo", id: "t1" }); // at work again when it is merged: no commit of it passed last
      x.merge("t1", how); x.git(hub, "push", "-q", "origin", "--delete", "crew/t1"); x.git(x.root, "fetch", "-q", "--prune"); await x.poll();
      // A merge commit brings it as it is: nothing to do.
      if (how === "merge") { expect(x.card("t2").fixing).toBeUndefined(); expect(x.card("t2").stack).toBeUndefined(); continue; }
      const said = x.card("t2").messages.at(-1)!.text; expect(said).toContain(`git merge ${more.slice(0, 12)} `);
      follow(x, "t2", said); await x.passes("t2"); expect(x.shows("t2")).toEqual(["two"]); expect(file(x, "one")).toBe("1 by the lead");
    }
  });
  it("waits with its words until it is known what was merged", async () => {
    const x = await two(); x.merge("t1", "squash"); const { head } = x.s.prs["crew/t1"]; delete x.s.prs["crew/t1"].head; await x.poll();
    expect(x.card("t2").stack!.squash).toBeUndefined(); expect(x.card("t2").fixing).toBeUndefined();
    x.s.prs["crew/t1"].head = head; await x.poll(); expect(x.card("t2").fixing).toBeTruthy();
  });
  it("a pull request that was closed holds the next card until it is open again", async () => {
    const x = setup(); await x.plan("t1 > t2", 2);
    await x.up("t1"); x.commit(x.wt("t1"), "one", "1"); await x.passes("t1");
    x.s.prs["crew/t1"].state = "closed"; await x.poll(); await expect(x.act({ type: "task.start", id: "t2" })).rejects.toThrow("was closed and not merged");
    x.s.prs["crew/t1"].state = "open"; await x.poll(); expect(await x.up("t2")).toBe("crew/t1");
  });
  it("the next card starts from develop", async () => {
    const x = setup(); await x.plan("t1 > t2", 2);
    await x.up("t1"); const a = x.commit(x.wt("t1"), "one", "1"); await x.passes("t1"); x.merge("t1", "merge"); await x.poll();
    expect(await x.up("t2")).toBeUndefined(); expect(x.has(a, "crew/t2")).toBe(true);
  });
});

describe("a third card", () => {
  it("on a line of two takes a fix at the bottom in from the one below it, one after the other", async () => {
    const x = await two();
    await x.act({ type: "task.create", title: "Card 3", difficulty: "hard", why: "x" }); await x.act({ type: "goal.order", id: "g1", order: "t1 > t2 > t3" });
    expect(await x.up("t3")).toBe("crew/t2"); x.commit(x.wt("t3"), "three", "3"); await x.passes("t3");
    await x.act({ type: "task.redo", id: "t1" }); const fix = x.commit(x.wt("t1"), "one", "1 fixed"); await x.passes("t1");
    await x.until(() => !!x.card("t2").fixing); expect(x.card("t3").fixing).toBeUndefined();
    x.git(x.wt("t2"), "merge", "-q", "--no-edit", fix); await x.passes("t2");
    await x.until(() => !!x.card("t3").fixing);
    x.git(x.wt("t3"), "merge", "-q", "--no-edit", "crew/t2"); await x.passes("t3");
    expect(x.shows("t3", "crew/t2")).toEqual(["three"]); expect(x.has(fix, "origin/crew/t3")).toBe(true);
  });
  it("that started from a branch GitHub wrote anew has its commits: nothing to take in when that one is merged", async () => {
    const x = await two(); x.merge("t1", "merge"); const anew = x.rewrite("t2", x.a); await x.poll();
    await x.act({ type: "task.create", title: "Card 3", difficulty: "hard", why: "x" }); await x.act({ type: "goal.order", id: "g1", order: "t1 > t2 > t3" });
    await x.up("t3"); expect(x.has(anew, "crew/t3")).toBe(true); expect(x.has(x.b, "crew/t3")).toBe(false);
    x.commit(x.wt("t3"), "three", "3"); await x.passes("t3"); x.merge("t2", "merge"); await x.poll();
    expect(x.card("t3").fixing).toBeUndefined(); expect(x.card("t3").stack).toBeUndefined(); expect(x.shows("t3")).toEqual(["three"]);
    // Nor has the branch of t3 to take the base in for the next card: the work of t2 is in it.
    await x.act({ type: "task.create", title: "Card 4", difficulty: "hard", why: "x" }); await x.act({ type: "goal.order", id: "g1", order: "t1 > t2 > t3 > t4" });
    expect(await x.up("t4")).toBe("crew/t3"); await x.poll(); expect(x.card("t3").fixing).toBeUndefined(); expect(x.card("t4").stage).toBe("progress");
  });
  it("whose card below was squashed after GitHub wrote it anew has that work already: only the new commit is taken in", async () => {
    const x = await two();
    await x.act({ type: "task.create", title: "Card 3", difficulty: "hard", why: "x" }); await x.act({ type: "goal.order", id: "g1", order: "t1 > t2 > t3" });
    await x.up("t3"); x.commit(x.wt("t3"), "three", "3"); await x.passes("t3");
    x.merge("t1", "squash"); const anew = x.rewrite("t2", x.a); x.merge("t2", "squash"); await x.poll();
    const { stack, messages } = x.card("t3"), c = x.s.prs["crew/t2"].commit!;
    expect(stack).toMatchObject({ squash: c }); expect(stack!.tip).toBeUndefined();
    expect(messages.at(-1)!.text).toContain(`git merge -s ours ${c.slice(0, 12)}`); expect(messages.at(-1)!.text).not.toContain(anew.slice(0, 12));
    x.git(x.wt("t3"), "fetch", "-q"); x.git(x.wt("t3"), "merge", "-q", "--no-edit", `${c}^`); x.git(x.wt("t3"), "merge", "-q", "--no-edit", "-s", "ours", c); await x.passes("t3");
    expect(x.shows("t3")).toEqual(["three"]);
  });
  it("that needs two side by side waits for one merge, and the one that is left takes that in before it starts", async () => {
    const x = setup(); await x.plan("t1 t2 > t3", 3);
    for (const id of ["t1", "t2"]) await x.up(id);
    const a = x.commit(x.wt("t1"), "one", "1"); x.commit(x.wt("t2"), "two", "2"); await x.passes("t1"); await x.passes("t2");
    await expect(x.act({ type: "task.start", id: "t3" })).rejects.toThrow("cannot start yet");
    x.merge("t1", "merge"); await x.poll();
    await x.act({ type: "task.start", id: "t3" }); await x.until(() => !!x.card("t2").fixing, "t2 is sent for it");
    expect(x.card("t3")).toMatchObject({ stage: "backlog" }); expect(x.card("t3").stack).toBeUndefined();
    expect(x.card("t2").messages.at(-1)!.text).toMatch(/t3 "Card 3" builds on it and needs t1 "Card 1" too, which is merged into develop[^]*git merge origin\/develop/);
    x.git(x.wt("t2"), "fetch", "-q", "origin"); x.git(x.wt("t2"), "merge", "-q", "--no-edit", "origin/develop"); await x.passes("t2");
    expect(await x.up("t3")).toBe("crew/t2"); expect(x.has(a, "crew/t3")).toBe(true);
  });
  it("is not taken by a running session, nor started as a crew by hand, before that is in", async () => {
    const x = setup(); await x.plan("t1 t2 > t3", 3);
    for (const id of ["t1", "t2"]) await x.up(id);
    const a = x.commit(x.wt("t1"), "one", "1"); x.commit(x.wt("t2"), "two", "2"); await x.passes("t1"); await x.passes("t2"); x.merge("t1", "merge"); await x.poll();
    x.s.sessions = [{ sessionId: "mine", cwd: x.root }];
    const take = () => x.act({ type: "session.take", id: "t3", as: "captain", sessionId: "mine", agent: "claude", cwd: x.root }, { role: "captain", via: "mcp", sessionId: "mine" });
    const crew = async (by: object = OP) => x.planner.crewStarting({ project: "alpha", task: "t3", title: "Card 3", text: "x", by });
    // Who may not start it sends nobody to work.
    await expect(crew({ role: "crew", via: "cli" })).rejects.toThrow("not a child task of yours"); expect(x.card("t2").fixing).toBeUndefined();
    const why = /t3 "Card 3" cannot start yet[^]*t2 "Card 2" takes in develop first, which has t1 "Card 1"/;
    await expect(take()).rejects.toThrow(why);
    expect(x.card("t2").messages.at(-1)!.text).toContain("git merge origin/develop"); expect(x.planner.task("alpha", "t3")).toMatchObject({ stage: "backlog" }); expect(x.planner.task("alpha", "t3")!.holder).toBeUndefined();
    await expect(crew()).rejects.toThrow("cannot start yet");
    x.git(x.wt("t2"), "fetch", "-q", "origin"); x.git(x.wt("t2"), "merge", "-q", "--no-edit", "origin/develop"); await x.passes("t2");
    expect(x.has(a, "crew/t2")).toBe(true);
    await take(); expect(x.planner.task("alpha", "t3")).toMatchObject({ stack: { on: "t2" }, holder: { sessionId: "mine" } });
  });
  it("started as a crew by hand first: the same", async () => {
    const x = setup(); await x.plan("t1 t2 > t3", 3);
    for (const id of ["t1", "t2"]) await x.up(id);
    x.commit(x.wt("t1"), "one", "1"); x.commit(x.wt("t2"), "two", "2"); await x.passes("t1"); await x.passes("t2"); x.merge("t1", "merge"); await x.poll();
    const crew = async () => x.planner.crewStarting({ project: "alpha", task: "t3", title: "Card 3", text: "x", by: OP });
    await expect(crew()).rejects.toThrow(/takes in develop first/); expect(x.card("t2").fixing).toMatchObject({ below: true });
    x.git(x.wt("t2"), "fetch", "-q", "origin"); x.git(x.wt("t2"), "merge", "-q", "--no-edit", "origin/develop"); await x.passes("t2");
    expect((await crew()).stack).toMatchObject({ on: "t2" });
  });
});

describe("a card that was pulled back, when the one below it is merged meanwhile", () => {
  /** t2 stood on t1 and is in the backlog; its worktree has a commit. */
  const back = async (n: number) => {
    const x = setup(); await x.plan(n > 2 ? "t1 > t2 > t3" : "t1 > t2", n);
    await x.up("t1"); x.commit(x.wt("t1"), "one", "1"); await x.passes("t1"); await x.up("t2"); x.commit(x.wt("t2"), "two", "2");
    await x.act({ type: "task.move", id: "t2", to: "backlog" });
    x.s.activity[taskPaneKey("alpha", "t2")] = "ended"; await x.until(() => x.card("t2").light === "closed", "its session is closed");
    return x;
  };
  const goOn = async (x: Awaited<ReturnType<typeof back>>, type = "task.start") => {
    await x.act({ type, id: "t2" });
    if (type === "task.start") { await x.until(() => x.planner.task("alpha", "t2")?.setup?.steps.find((k) => k.key === "start")?.state === "ok", "its session is opened"); x.s.activity[taskPaneKey("alpha", "t2")] = "idle"; }
    await x.until(() => x.s.told.some((m) => m.startsWith("t2: ") && m.includes("builds on t3")), "t2 is told");
    return x.s.told.filter((m) => m.startsWith("t2: ")).at(-1)!;
  };
  it.each([["merge", "task.start"], ["merge", "task.resume"], ["squash", "task.start"], ["squash", "task.resume"]] as const)("%s, %s: it goes on top of the one that took its place", async (how, type) => {
    const x = await back(3); await x.act({ type: "goal.order", id: "g1", order: "t1 > t3 > t2" });
    expect(await x.up("t3")).toBe("crew/t1"); x.commit(x.wt("t3"), "three", "3");
    x.merge("t1", how); await x.poll();
    // Also when t3 stands on the base since.
    await expect(x.act({ type, id: "t2" })).rejects.toThrow(/t3 "Card 3" is at work[^]*builds on it when it is finished/);
    const c = x.s.prs["crew/t1"].commit!;
    if (how === "squash") { x.git(x.wt("t3"), "fetch", "-q"); x.git(x.wt("t3"), "merge", "-q", "--no-edit", `${c}^`); x.git(x.wt("t3"), "merge", "-q", "--no-edit", "-s", "ours", c); }
    await x.passes("t3");
    const said = await goOn(x, type), sha = x.git(x.wt("t3"), "rev-parse", "HEAD");
    expect(said).toContain(`git merge ${sha.slice(0, 12)}`); expect(x.card("t2").stack).toEqual({ on: "t3", branch: "crew/t3", into: "develop" });
    // The gate wants it, and the review reads only its own changes.
    await expect(x.report("t2")).rejects.toThrow(/t3 "Card 3", which this card builds on, has changed/);
    x.git(x.wt("t2"), "merge", "-q", "--no-edit", sha); await x.passes("t2");
    expect(x.read("review-t2")).toEqual(["two"]); expect(x.shows("t2", "crew/t3")).toEqual(["two"]);
  });
  it("on one that has not what was merged: that one is sent for it, and this one goes on", async () => {
    // t3 stands beside t1 and was cut before the merge.
    const x = await back(3); await x.act({ type: "goal.order", id: "g1", order: "t1 t3 > t2" });
    expect(await x.up("t3")).toBeUndefined(); x.commit(x.wt("t3"), "three", "3"); await x.passes("t3"); x.merge("t1", "merge"); await x.poll();
    await goOn(x); expect(x.card("t2").stage).not.toBe("backlog");
    expect(x.card("t3")).toMatchObject({ fixing: { below: true } }); expect(x.card("t3").messages.at(-1)!.text).toMatch(/t2 "Card 2" builds on it and needs t1 "Card 1" too[^]*git merge origin\/develop/);
    x.git(x.wt("t3"), "fetch", "-q", "origin"); x.git(x.wt("t3"), "merge", "-q", "--no-edit", "origin/develop"); await x.passes("t3");
    x.git(x.wt("t2"), "merge", "-q", "--no-edit", "crew/t3"); await x.passes("t2"); expect(x.read("review-t2")).toEqual(["two"]);
  });
});

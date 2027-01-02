import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { PluginRoute } from "../../plugin-control/types.js";
import type { SessionActivity } from "../../session-activity.js";
import type { PrFacts } from "../finish-check.js";
import type { FoundSaid, RoundSaid } from "../rounds.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { checkLines, statusText, taskText } from "../status-text.js";
import { applyKeptReports, endsAfterKeptReports, keepCrewReport } from "../../crew-signal.js";
import { crewRecord, OP, WED } from "./helpers.js";

// Every test here runs real git and real commands: on a very busy machine that takes far longer than the default 5 s.
vi.setConfig({ testTimeout: 60_000 });

/** A daemon's planner on a real repo with a worktree per task; steps are real commands. Only sessions and GitHub are played. */
function setup(steps?: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "done-")));
  const root = join(dir, "p");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(root);
  git(root, "init", "-q", "-b", "develop");
  // Older than every card: the clock of the test stands before the real one.
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init"], { env: { ...process.env, GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" } });
  const file = join(dir, "docs/alpha/done.yaml");
  const workflow = (y: string) => { mkdirSync(join(dir, "docs/alpha"), { recursive: true }); writeFileSync(file, y); };
  if (steps) workflow(steps);
  const s = { now: WED, calls: [] as string[], operator: [] as string[], commander: [] as string[], activity: {} as Record<string, SessionActivity["activity"]>, at: {} as Record<string, number>, crews: {} as Record<string, TaskRecord>, pr: undefined as PrFacts | undefined, prBroke: "", deaf: false, /** Sizes by session id; with them each session has a module. */ tokens: undefined as Record<string, number> | undefined, compact: "" };
  const host = {
    start: async () => {}, close: async () => {}, pick: async () => {}, notice: async () => {}, showTab: async () => {}, options: async () => [], sessions: () => [],
    resume: async (p: string, t: string, m?: string) => { s.calls.push(`resume ${t}: ${m ?? ""}`); s.activity[taskPaneKey(p, t)] = "busy"; },
    deliver: async (_p: string, t: string, _f: string, m: string) => { if (s.deaf) throw new Error("nobody listens"); s.calls.push(`deliver ${t}: ${m}`); },
    end: async (p: string, t: string) => { s.calls.push(`end ${t}`); s.activity[taskPaneKey(p, t)] = "ended"; return "Closed"; },
    prState: async () => s.pr?.state, prOf: async () => (s.pr ? { url: s.pr.url, state: s.pr.state, draft: !!(s as { draft?: boolean }).draft } : undefined), prFacts: async () => { if (s.prBroke) throw new Error(s.prBroke); return s.pr; },
  } as unknown as PlannerHost;
  const config = { projects: { alpha: { path: root, captainName: "c", commander: true } }, defaults: {} } as unknown as SquadrantConfig;
  const make = () => createPlanner({
    stateRoot: join(dir, "state"), docsRoot: join(dir, "docs"), config: () => config, now: () => s.now, log: () => {}, crew: (_p, id) => s.crews[id],
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.at[k] ?? s.now } : undefined),
    bind: () => {}, host: () => host, intoRole: () => {}, plugin: () => (s.tokens ? { answering: () => "h", moduleState: () => undefined, offer: async (target: { name?: string }, req: { args: { instructions?: string } }) => { s.calls.push(`compact ${target.name}: ${req.args.instructions}`); return { picked: true, dropped: new Promise<string>(() => {}), result: Promise.resolve(s.compact ? { status: "failed", reason: s.compact } : { status: "done" }) }; } } as unknown as PluginRoute : undefined),
    compactCrew: async (_p, id, keep) => { s.calls.push(`compact crew ${id}: ${keep}`); return s.compact || undefined; },
    meter: ({ sessionId }) => { const n = s.tokens?.[sessionId ?? ""]; return n ? { tokens: n, measuredAt: 0 } : "unknown"; },
    toCommander: async (_p, t) => { s.commander.push(t); }, toOperator: (_p, _i, t) => { s.operator.push(t); }, morning: () => {}, crewTier: () => "alert_only",
  });
  const w = { planner: make() };
  const act = async (a: object, by: object = OP) => { s.now += 1000; return w.planner.door("alpha", a, by); };
  const card = (id = "t1") => w.planner.board().tasks.find((t) => t.id === id)!;
  const tick = async (ms = 1000) => { s.now += ms; w.planner.tick(); await new Promise((r) => setTimeout(r, 5)); };
  /** Tick until it is so; commands take real time. */
  const until = async (ok: () => boolean) => { for (let i = 0; i < 600; i++) { if (ok()) return; await tick(); } throw new Error(`did not happen; ${JSON.stringify(card().finishing)}`); };
  const cap = (id = "t1") => ({ role: "captain", via: "mcp", task: id });
  /** A captain with a commit in a worktree of its own. */
  const work = async (id = "t1", title = "Fix it") => {
    await act({ type: "task.create", title, difficulty: "hard", why: "x", start: true });
    const wt = join(dir, id);
    git(root, "worktree", "add", "-q", "-b", `crew/${id}`, wt);
    writeFileSync(join(wt, "f"), id); git(wt, "add", "-A"); git(wt, "commit", "-qm", "work");
    w.planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}`, cwd: wt });
    s.activity[taskPaneKey("alpha", id)] = "idle";
    w.planner.prompted("alpha", { task: id, text: "📨 daemon → side.open" });
    await act({ type: "task.move", id, to: "progress" }).catch(() => {});
    return wt;
  };
  const prText = join(dir, "pr.md"); writeFileSync(prText, `feat: "it" $(touch ${join(dir, "bad")})\n\nWhy.\n`);
  const report = (id = "t1", more: object = {}) => act({ type: "report.finished", id, note: "all there", noLiveCheck: "a test", prText, ...more }, cap(id));
  const events = (id = "t1") => w.planner.events("alpha", { task: id }).map((e) => `${e.kind}: ${e.text}`);
  /** A step failed and its session was told. */
  const sentBack = (id = "t1", n?: number) => until(() => !!card(id).fixing && !card(id).finishing && (n === undefined || card(id).fixing!.n === n));
  /** The same step failed four times in a row, the session reporting finished in between: now it stays on the card, for the operator. */
  const stuck = async (id = "t1") => { for (const n of [1, 2, 3]) { await sentBack(id, n); await report(id); } await until(() => card(id).waiting?.kind === "workflow"); };
  return { dir, root, git, file, workflow, s, w, make, act, card, tick, until, cap, work, report, events, prText, sentBack, stuck };
}
const HANG = "steps:\n  - name: Wait\n    run: sleep 30\n";

describe("a finished report", () => {
  it("is refused with everything that is missing, and the card stays at work", async () => {
    const x = setup(HANG); const wt = await x.work();
    writeFileSync(join(wt, "new"), "x");
    await expect(x.act({ type: "report.finished", id: "t1", note: "n" }, x.cap())).rejects.toThrow(/not committed[^]*No live check[^]*No text for the pull request/);
    expect(x.card().finished).toBeUndefined();
    expect(x.card().column).not.toBe("waiting");
  });
  it("keeps what was found, and its own copy of the pull request text", async () => {
    const x = setup(HANG); const wt = await x.work();
    await x.report();
    expect(x.card()).toMatchObject({ column: "waiting", finished: { check: { code: true, cwd: wt, branch: "crew/t1", noLiveCheck: "a test", prText: join(x.dir, "docs/alpha/tasks/t1/pr.md") } } });
  });
  it("needs no pull request text where Done runs nothing", async () => {
    const x = setup("workflow: ignore\n"); await x.work();
    await x.act({ type: "report.finished", id: "t1", note: "n", noLiveCheck: "docs" }, x.cap());
    expect(x.card().finished?.check?.code).toBe(true);
  });
  it("of a crew is checked before its signal, and the check counts for the signal", async () => {
    const x = setup(HANG); const wt = await x.work("t1");
    x.w.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "c1", agent: "claude", cwd: wt });
    x.s.crews.c1 = crewRecord("c1", "review");
    await expect(x.w.planner.checkCrew("alpha", "c1", {})).rejects.toThrow("No live check");
    expect(await x.w.planner.checkCrew("alpha", "c1", { noLiveCheck: "why", prText: x.prText })).toEqual({ checked: true });
    x.w.planner.onCrewEvent(x.s.crews.c1, { type: "task.review", id: "c1", message: "ready" });
    expect(x.card()).toMatchObject({ column: "waiting", finished: { note: "ready", check: { noLiveCheck: "why" } } });
    expect(await x.w.planner.checkCrew("alpha", "nobody", {})).toEqual({ checked: false });
  });
});

/** A crew signalled while the daemon was down; the kept file is applied at boot, as the daemon does it. */
describe("a crew's signal that was kept", () => {
  async function kept(signal: "done" | "review", claim: object, state: TaskRecord["state"] = "working") {
    const x = setup(HANG); const wt = await x.work();
    x.w.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "c1", agent: "claude", cwd: wt });
    x.s.crews.c1 = crewRecord("c1", state);
    x.s.activity["crew:c1"] = "idle";
    const root = join(x.dir, "state");
    keepCrewReport(root, { project: "alpha", at: x.s.now, taskId: "c1", signal, message: "built", ...claim });
    const log: string[] = [];
    const apply = () => {
      x.w.planner.boot();
      return applyKeptReports(root, (async (req: { kind: string; event?: { type: string } }) => {
        if (req.kind === "event") { x.s.crews.c1 = { ...x.s.crews.c1, state: signal }; x.w.planner.onCrewEvent(x.s.crews.c1, req.event as never, x.s.now); }
        return x.s.crews.c1;
      }) as never, x.w.planner.checkKept, (m) => log.push(m));
    };
    /** The pid floor finds the crew's process dead. */
    const gone = endsAfterKeptReports(root, async () => {
      x.s.activity["crew:c1"] = "gone";
      if (x.s.crews.c1.state === "working") x.s.crews.c1 = { ...x.s.crews.c1, state: "cancelled" };
    }, () => {});
    return { x, wt, root, apply, log, gone: () => gone({ kind: "event", event: { type: "task.session.ended", id: "c1", source: "pid-floor" } } as { kind: string }) };
  }
  const redo = (x: ReturnType<typeof setup>) => x.card().messages.filter((m) => m.kind === "redo");

  it("does not finish the card when something is missing, and the crew hears what", async () => {
    for (const signal of ["done", "review"] as const) {
      const { x, wt, apply, log } = await kept(signal, { noLiveCheck: "a test" });
      writeFileSync(join(wt, "new"), "x");
      await apply();
      expect(x.card().finished).toBeUndefined();
      expect(x.card().column).toBe("progress");
      expect(x.s.crews.c1.state).toBe("working");
      expect(x.card().gate?.text).toMatch(/not committed/);
      expect(redo(x)).toMatchObject([{ from: "daemon", text: expect.stringMatching(/not committed[^]*No text for the pull request[^]*signal again/) }]);
      expect(log).toEqual([expect.stringContaining("not committed")]);
      await x.until(() => redo(x)[0].state === "delivered");
      expect(x.s.calls.filter((c) => c.startsWith("deliver t1") && c.includes("not committed"))).toHaveLength(1);
    }
  });
  it("counts with its check when everything is there", async () => {
    const text = join(mkdtempSync(join(tmpdir(), "kept-pr-")), "pr.md");
    writeFileSync(text, "fix: it\n\nWhy.\n");
    const { x, wt, apply } = await kept("done", { noLiveCheck: "a test", prText: text });
    await apply();
    expect(x.card()).toMatchObject({ column: "waiting", finished: { note: "built", check: { code: true, cwd: wt, noLiveCheck: "a test" } } });
    expect(redo(x)).toEqual([]);
  });
  it("keeps what the crew said about work in the project's own checkout (t51)", async () => {
    const { x, apply } = await kept("done", { leftWork: "the operator's" });
    x.w.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "c1", agent: "claude", cwd: x.root });
    writeFileSync(join(x.root, "loose"), "x");
    await apply();
    expect(x.card()).toMatchObject({ column: "waiting", finished: { check: { code: false, left: { why: "the operator's" } } } });
  });
  it("opens the closed session of a crew whose signal is refused, with what is missing", async () => {
    const { x, apply } = await kept("done", {});
    x.s.activity["crew:c1"] = "ended";
    await apply();
    await x.until(() => x.s.calls.some((c) => c.startsWith("resume t1") && c.includes("No live check")));
    expect(x.card().finished).toBeUndefined();
  });
  it("opens it only once the daemon has noted the end of the old session", async () => {
    const { x, apply } = await kept("done", {});
    await apply(); // just after boot it still reads as open
    // Its tab is gone, and a moment later its process is found dead. Either one ends the crew's record, also one that was opened again in between.
    x.s.activity["crew:c1"] = "unknown";
    x.s.crews.c1 = { ...x.s.crews.c1, state: "cancelled" };
    await x.tick(); await x.tick();
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toEqual([]);
    x.s.activity["crew:c1"] = "gone";
    await x.until(() => x.s.calls.some((c) => c.startsWith("resume t1") && c.includes("No live check")));
    expect(redo(x)).toMatchObject([{ state: "delivered" }]);
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toHaveLength(1);
  });
  it("counts, or is refused with a message, also when the crew's process is found dead during the look at its work", async () => {
    const good = join(mkdtempSync(join(tmpdir(), "kept-pr-")), "pr.md");
    writeFileSync(good, "fix: it\n\nWhy.\n");
    const ok = await kept("done", { noLiveCheck: "a test", prText: good });
    await Promise.all([ok.apply(), ok.gone()]);
    expect(ok.x.card()).toMatchObject({ column: "waiting", finished: { check: { noLiveCheck: "a test" } } });

    const bad = await kept("done", {});
    await Promise.all([bad.apply(), bad.gone()]);
    expect(redo(bad.x)).toHaveLength(1);
    await bad.x.until(() => bad.x.s.calls.some((c) => c.startsWith("resume t1") && c.includes("No live check")));
  });
  it("opens nothing while other kept signals are still looked at", async () => {
    const { x, root, apply } = await kept("done", {});
    x.s.activity["crew:c1"] = "ended"; x.s.crews.c1 = { ...x.s.crews.c1 };
    await apply();
    x.s.crews.c1 = { ...x.s.crews.c1, state: "cancelled" };
    keepCrewReport(root, { project: "alpha", at: x.s.now, taskId: "other", signal: "done" });
    await x.tick(); await x.tick();
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toEqual([]);
    rmSync(join(root, "_crew-inbox"), { recursive: true });
    await x.until(() => x.s.calls.some((c) => c.startsWith("resume t1")));
  });
  it("sends no message for a refused signal when the crew signalled again after it", async () => {
    const good = join(mkdtempSync(join(tmpdir(), "kept-pr-")), "pr.md");
    writeFileSync(good, "fix: it\n\nWhy.\n");
    const { x, root, apply, log } = await kept("done", {});
    keepCrewReport(root, { project: "alpha", at: x.s.now + 1, taskId: "c1", signal: "done", message: "with text", noLiveCheck: "a test", prText: good });
    await apply();
    expect(log).toEqual([expect.stringContaining("No live check")]);
    expect(x.card()).toMatchObject({ column: "waiting", finished: { note: "with text" } });
    expect(redo(x)).toEqual([]);
  });
  it("does not open the session of a card that was put aside; the message waits on the card", async () => {
    const { x, apply } = await kept("done", {});
    x.s.activity["crew:c1"] = "ended";
    await x.act({ type: "task.move", id: "t1", to: "backlog" });
    await apply();
    await x.tick(); await x.tick();
    expect(redo(x)).toHaveLength(1);
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toEqual([]);
  });
  it("leaves a crew alone whose own record has ended: its signal is refused for that", async () => {
    const { x, apply, log } = await kept("done", {}, "cancelled");
    await apply();
    expect(redo(x)).toEqual([]);
    expect(x.card().gate).toBeUndefined();
    expect(x.s.calls.filter((c) => c.startsWith("resume"))).toEqual([]);
    expect(log).toEqual([expect.stringContaining("already terminal")]);
  });
});

describe("a report the local gate refused", () => {
  it("stands on the card with what is missing, once in the history, until a report is taken", async () => {
    const x = setup(HANG); await x.work();
    for (let n = 0; n < 2; n++) await expect(x.act({ type: "report.finished", id: "t1", note: "n" }, x.cap())).rejects.toThrow("No live check");
    expect(x.card().gate?.text).toContain("No live check.");
    expect(x.card().gate?.text).toContain("No text for the pull request.");
    expect(x.card().gate?.text).not.toContain("Not recorded as finished yet");
    expect(x.events().filter((e) => e.startsWith("report.refused"))).toHaveLength(1);
    await x.report();
    expect(x.card().gate).toBeUndefined();
  });
});

describe("Done", () => {
  it("runs the steps in order, stands in Done meanwhile, and is done only after the last one", async () => {
    const x = setup(`steps:
  - name: One
    run: while [ ! -f "$GO" ]; do sleep 0.02; done; echo "$SQUADRANT_TASK $SQUADRANT_BRANCH $SQUADRANT_BASE" >> ../log
  - name: Two
    run: printf '%s|%s|%s' "$SQUADRANT_PR_TITLE" "$(cat "$SQUADRANT_PR_BODY")" "$SQUADRANT_SHA" >> ../log
`.replace("$GO", "../go"));
    const wt = await x.work(); await x.report();
    expect(x.w.planner.board().projects[0].workflow).toEqual(["One", "Two"]);
    expect((await x.act({ type: "task.done", id: "t1" })).message).toContain("Not done yet");
    await x.until(() => x.card().finishing?.steps[0].state === "running");
    expect(x.card()).toMatchObject({ column: "done", stage: "progress", finishing: { steps: [{ state: "running" }, { state: "waiting" }] } });
    expect(x.card().waiting).toBeUndefined();
    expect(statusText(x.w.planner.board())).toContain("finishing: One (1 of 2)");
    expect(statusText(x.w.planner.board())).not.toContain("Done today");
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("runs already");
    writeFileSync(join(x.dir, "go"), "");
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "log"), "utf-8")).toBe(`t1 crew/t1 develop\nfeat: "it" $(touch ${join(x.dir, "bad")})|Why.|${x.git(wt, "rev-parse", "HEAD")}`);
    expect(existsSync(join(x.dir, "bad"))).toBe(false);
    expect(x.card().finishing).toBeUndefined();
    expect(x.s.operator.filter((m) => m.includes("is done: One, Two."))).toHaveLength(1);
    await x.until(() => x.s.calls.includes("end t1"));
  });
  it("after four failures in a row shows the step that failed to the operator, and Try again goes on from it", async () => {
    const x = setup("steps:\n  - name: One\n    run: echo x >> ../one\n  - name: CI\n    run: test -f ../green || { echo red; exit 1; }\n");
    await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1", keepSessions: true });
    await x.stuck();
    expect(x.card()).toMatchObject({ column: "waiting", stage: "progress", waiting: { text: "CI: exit 1: red" } });
    await x.tick();
    expect(x.s.operator.at(-1)).toContain("could not finish Done: CI: exit 1: red");
    writeFileSync(join(x.dir, "green"), "");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
    // Each of the three runs began with One; Try again went on from CI.
    expect(readFileSync(join(x.dir, "one"), "utf-8")).toBe("x\nx\nx\nx\n");
    expect(x.card().sessionKept).toBe(true);
    expect(x.card().fixing).toBeUndefined();
  });
  it("is held back without a check, unless the workflow is left out", async () => {
    const x = setup(HANG); await x.work();
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("is not reported finished");
    x.w.planner.act("alpha", { type: "report.finished", id: "t1", note: "old" }, x.cap());
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("without a check");
    await x.act({ type: "task.done", id: "t1", noWorkflow: true });
    expect(x.card().stage).toBe("done");
  });
  it.each([["no file", undefined], ["ignore", "workflow: ignore\n"]])("only marks the task done with %s", async (_n, y) => {
    const x = setup(y); await x.work();
    await x.act({ type: "task.done", id: "t1" });
    expect(x.card()).toMatchObject({ stage: "done", column: "done" });
  });
  it("asks whose the work is that lies in the project's own checkout, and shows the answer (t51)", async () => {
    const x = setup(HANG);
    await x.act({ type: "task.create", title: "Read", difficulty: "hard", why: "x", start: true });
    x.w.planner.holder("alpha", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", cwd: x.root });
    writeFileSync(join(x.root, "loose"), "x");
    await expect(x.act({ type: "report.finished", id: "t1", note: "n" }, x.cap())).rejects.toThrow("1 file not committed (loose)");
    expect(x.card()).toMatchObject({ gate: { text: expect.stringContaining("Work lies in the project's own checkout") } });
    expect(x.card().finished).toBeUndefined();
    const reply = await x.act({ type: "report.finished", id: "t1", note: "n", leftWork: "notes of the operator" }, x.cap());
    expect(reply.message).toContain("The card shows what lies there (1 file not committed (loose)) and what you said about it.");
    expect(checkLines(x.card())).toEqual(["No code of its own", "Left in the project's own checkout: 1 file not committed (loose). The session says: notes of the operator"]);
  });
  it("runs nothing for work without code, or a branch that is merged as it was checked", async () => {
    const x = setup(HANG);
    await x.act({ type: "task.create", title: "Read", difficulty: "hard", why: "x", start: true });
    x.w.planner.holder("alpha", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", cwd: x.root });
    expect((await x.act({ type: "report.finished", id: "t1", note: "n" }, x.cap())).message).toContain("counts as work without code");
    await x.act({ type: "task.done", id: "t1" });
    expect(x.card().stage).toBe("done");
    await x.work("t2");
    await x.report("t2");
    x.s.pr = { url: "https://github.com/x/y/pull/2", state: "merged", head: x.card("t2").finished!.check!.sha!, ci: "none" };
    await x.act({ type: "task.done", id: "t2" });
    await x.until(() => x.card("t2").stage === "done");
    expect(x.card("t2").pr).toMatchObject({ number: 2, state: "merged" });
    expect(x.events("t2").join()).toContain("nothing to run");
  });
  it("runs for new work on a task whose earlier pull request was merged, and shows the new one", async () => {
    const x = setup("steps:\n  - run: echo \"$SQUADRANT_PR\" > ../ran\n"); const wt = await x.work();
    await x.act({ type: "task.attach", id: "t1", url: "https://github.com/x/y/pull/1" });
    x.s.pr = { url: "https://github.com/x/y/pull/1", state: "merged", head: "older", ci: "none" };
    await x.w.planner.checkPrs();
    x.git(wt, "commit", "-q", "--allow-empty", "-m", "more"); await x.report();
    x.s.pr = { url: "https://github.com/x/y/pull/3", state: "open", head: x.git(wt, "rev-parse", "HEAD"), ci: "green" };
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "ran"), "utf-8")).toBe("https://github.com/x/y/pull/3\n");
    expect(x.card().pr).toMatchObject({ number: 3, state: "open" });
  });
  it("never gives a task's own title to a command", async () => {
    const x = setup("workflow: ignore\n"); await x.work("t1", "Private words");
    await x.act({ type: "report.finished", id: "t1", note: "n", noLiveCheck: "x" }, x.cap());
    x.workflow("steps:\n  - run: echo \"[$SQUADRANT_PR_TITLE]\" > ../title\n");
    await x.act({ type: "task.done", id: "t1" });
    await x.sentBack();
    expect(x.card().fixing!.reason).toContain("no text for one");
    x.s.pr = { url: "https://github.com/x/y/pull/3", state: "open", head: x.git(join(x.dir, "t1"), "rev-parse", "HEAD"), ci: "green" };
    await x.act({ type: "report.finished", id: "t1", note: "n", noLiveCheck: "x" }, x.cap());
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "title"), "utf-8")).toBe("[]\n");
  });
  it("Try again reads what is left from the file again", async () => {
    const x = setup("steps:\n  - name: One\n    run: echo 1 >> ../log\n  - name: Two\n    run: exti 0\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.stuck();
    x.workflow("steps:\n  - name: One\n    run: echo 1 >> ../log\n  - name: Two\n    run: echo 2 >> ../log\n  - name: Three\n    run: echo 3 >> ../log\n");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "log"), "utf-8")).toBe("1\n1\n1\n1\n2\n3\n");
  });
  it("Try again never runs a step that was taken out of the file", async () => {
    const stopped = async () => { const x = setup("steps:\n  - name: One\n    run: 'true'\n  - name: Merge\n    run: echo merge >> ../log; exit 1\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" }); await x.stuck(); return x; };
    const x = await stopped();
    x.workflow("workflow: ignore\n");
    await expect(x.act({ type: "task.retry", id: "t1" })).rejects.toThrow("no Done steps any more");
    x.workflow("steps:\n  - name: Other\n    run: 'true'\n");
    await expect(x.act({ type: "task.retry", id: "t1" })).rejects.toThrow("not the first ones in done.yaml any more");
    x.workflow("steps:\n  - name: One\n    run: 'true'\n");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "log"), "utf-8")).toBe("merge\nmerge\nmerge\nmerge\n");
  });
  it("on a card that gave up starts clean", async () => {
    const x = setup(HANG); await x.work(); await x.report();
    await x.act({ type: "report.gave-up", id: "t1", reason: "tired" }, x.cap());
    await x.act({ type: "task.done", id: "t1" });
    expect(x.card()).toMatchObject({ column: "done" }); expect(x.card().waiting).toBeUndefined();
    await x.act({ type: "task.drop", id: "t1" });
  });
  it("going on after a stop needs the operator's word, as Done does", async () => {
    const x = setup("steps:\n  - name: One\n    run: test -f ../ok\n"); await x.work(); await x.report();
    x.s.now += 1000; x.w.planner.prompted("alpha", { task: "t1", text: "done" });
    await x.act({ type: "task.done", id: "t1" }, x.cap());
    await x.stuck();
    for (const type of ["task.retry", "task.done"]) await expect(x.act({ type, id: "t1" }, x.cap())).rejects.toThrow("has not typed in this tab since");
    await expect(x.act({ type: "task.retry", id: "t1" }, { role: "commander", via: "mcp" })).rejects.toThrow("operator's decision");
    writeFileSync(join(x.dir, "ok"), "");
    x.s.now += 1000; x.w.planner.prompted("alpha", { task: "t1", text: "try again" });
    await x.act({ type: "task.retry", id: "t1" }, x.cap());
    await x.until(() => x.card().stage === "done");
  });
  it("names the child tasks that stay open", async () => {
    const x = setup(HANG); await x.work(); await x.act({ type: "task.create", title: "Kid", parent: "t1" }, x.cap()); await x.report();
    expect((await x.act({ type: "task.done", id: "t1" })).message).toContain("Still open: t2 Kid.");
    await x.act({ type: "task.drop", id: "t1" });
  });
  it("a daemon that stops ends its command", async () => {
    const x = setup("steps:\n  - run: touch ../started; sleep 1; touch ../late\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => existsSync(join(x.dir, "started")));
    x.w.planner.stop();
    await new Promise((r) => setTimeout(r, 1300));
    expect(existsSync(join(x.dir, "late"))).toBe(false);
    expect(x.card().finishing!.steps[0].state).toBe("running"); // the next start says what happened
  });
  it("stops with the reason when the file is bad, before anything changes", async () => {
    const x = setup(HANG); await x.work(); await x.report();
    x.workflow("steps: 3\n");
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("'steps:' must be a list");
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "finished" } });
    expect(x.w.planner.board().projects[0].workflowError).toContain("done.yaml");
  });
  it("does not start when there are commits nobody checked", async () => {
    const x = setup("steps:\n  - run: touch ../ran\n"); const wt = await x.work(); await x.report();
    x.git(wt, "commit", "-q", "--allow-empty", "-m", "more");
    await x.act({ type: "task.done", id: "t1" });
    await x.sentBack();
    expect(x.card().fixing!.reason).toContain("other commits than the checked one");
    expect(existsSync(join(x.dir, "ran"))).toBe(false);
  });
  it.each([
    ["redo", { type: "task.redo", id: "t1" }, "progress"], ["drop", { type: "task.drop", id: "t1" }, "dropped"],
    ["the backlog", { type: "task.move", id: "t1", to: "backlog" }, "backlog"], ["done without the workflow", { type: "task.done", id: "t1", noWorkflow: true }, "done"],
  ])("a running command ends with %s", async (_n, a, stage) => {
    const x = setup("steps:\n  - run: touch ../started; sleep 1; touch ../late\n"); await x.work(); await x.report();
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => existsSync(join(x.dir, "started")));
    await x.act(a);
    await new Promise((r) => setTimeout(r, 1300));
    await x.tick();
    expect(existsSync(join(x.dir, "late"))).toBe(false);
    expect(x.card()).toMatchObject({ stage }); expect(x.card().finishing).toBeUndefined();
  });
  it("undoing a drop brings the finished work back, not the run", async () => {
    const x = setup(HANG); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.act({ type: "task.drop", id: "t1" }); await x.act({ type: "task.undo-drop", id: "t1" });
    expect(x.card()).toMatchObject({ waiting: { kind: "finished" } }); expect(x.card().finishing).toBeUndefined();
    await x.act({ type: "task.drop", id: "t1" });
  });
  it("a command that ran when the daemon stopped is failed, and can go on", async () => {
    const x = setup("steps:\n  - name: One\n    run: test -f ../again || sleep 30\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.tick();
    await x.until(() => !!x.card().finishing?.steps[0].proc);
    const { pid } = x.card().finishing!.steps[0].proc!;
    x.w.planner = x.make(); x.w.planner.boot();
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(x.card().waiting).toMatchObject({ kind: "workflow", text: "One: the daemon stopped while it ran" });
    writeFileSync(join(x.dir, "again"), "");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
  });
  it("finished again after a step that stayed with the operator is a new report", async () => {
    const x = setup("steps:\n  - run: exit 1\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.stuck();
    await x.report();
    expect(x.card()).toMatchObject({ waiting: { kind: "finished" } }); expect(x.card().finishing).toBeUndefined(); expect(x.card().fixing).toBeUndefined();
  });
});

describe("a step for the session", () => {
  const ASK = "steps:\n  - name: Ask\n    session: Ask for a review.\n    check: test -f ../asked\n";
  const begin = async () => {
    const x = setup(ASK); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.s.calls.some((c) => c.startsWith("deliver t1") && c.includes("Ask for a review.")));
    return x;
  };
  it("is told once, and its result is proven", async () => {
    const x = await begin();
    await x.tick(); await x.tick();
    expect(x.s.calls.filter((c) => c.includes("Ask for a review."))).toHaveLength(1);
    expect(x.card().column).toBe("done");
    await expect(x.report()).rejects.toThrow("report.step-done");
    await x.act({ type: "report.step-done", id: "t1", note: "asked" }, x.cap());
    // What it reported is not there: it is told, and solves it.
    await x.sentBack();
    expect(x.card().fixing).toMatchObject({ phase: "done", step: "Ask", reason: "exit 1" });
    writeFileSync(join(x.dir, "asked"), "");
    await x.report();
    await x.until(() => x.s.calls.filter((c) => c.includes("Ask for a review.")).length === 2);
    await x.act({ type: "report.step-done", id: "t1", note: "asked" }, x.cap());
    await x.until(() => x.card().stage === "done");
  });
  it("that merges does not skip what comes after it", async () => {
    const x = setup(`${ASK}  - name: Deploy\n    run: echo "$SQUADRANT_PR" > ../deployed\n`); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.s.calls.some((c) => c.includes("Ask for a review.")));
    x.s.pr = { url: "https://github.com/x/y/pull/5", state: "merged", head: x.card().finished!.check!.sha!, ci: "none" };
    writeFileSync(join(x.dir, "asked"), "");
    await x.act({ type: "report.step-done", id: "t1", note: "merged" }, x.cap());
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "deployed"), "utf-8")).toBe("https://github.com/x/y/pull/5\n");
  });
  it("that was corrected reaches the session without the old one", async () => {
    const x = setup(ASK); await x.work(); await x.report();
    x.s.activity[taskPaneKey("alpha", "t1")] = "starting";
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().messages.some((m) => m.kind === "step"));
    await x.act({ type: "report.step-failed", id: "t1", reason: "wrong person" }, x.cap());
    x.workflow(ASK.replace("Ask for a review.", "Ask someone else."));
    await x.act({ type: "task.retry", id: "t1" });
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    await x.until(() => x.s.calls.some((c) => c.includes("Ask someone else.")));
    for (let i = 0; i < 12; i++) await x.tick(3000);
    expect(x.s.calls.filter((c) => c.includes("Ask for a review."))).toEqual([]);
  });
  it("may ask the operator, and goes on after the answer", async () => {
    const x = await begin();
    await x.act({ type: "report.ask", id: "t1", question: "Send this?" }, x.cap());
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "question", text: "Send this?" } });
    x.s.now += 1000; x.w.planner.prompted("alpha", { task: "t1", text: "yes" });
    expect(x.card()).toMatchObject({ column: "done", finishing: { steps: [{ state: "running" }] } });
  });
  it("fails when the session says so, or ends its turn without a word", async () => {
    const x = await begin();
    await x.act({ type: "report.step-failed", id: "t1", reason: "no reviewer" }, x.cap());
    expect(x.card().waiting).toMatchObject({ kind: "workflow", text: "Ask: no reviewer" });
    const y = await begin();
    y.s.at[taskPaneKey("alpha", "t1")] = y.s.now + 5000;
    await y.tick(30_000);
    expect(y.card().waiting).toBeUndefined();
    await y.tick(60_000);
    expect(y.card().waiting!.text).toContain("without reporting the step");
  });
  it("never reaches the session once Done is off", async () => {
    for (const off of [[{ type: "task.redo", id: "t1" }], [{ type: "task.drop", id: "t1" }, { type: "task.undo-drop", id: "t1" }], [{ type: "task.move", id: "t1", to: "backlog" }, { type: "task.start", id: "t1", as: "captain" }]]) {
      const x = setup(ASK); await x.work(); await x.report();
      x.s.activity[taskPaneKey("alpha", "t1")] = "starting"; // it cannot be told yet
      await x.act({ type: "task.done", id: "t1" });
      await x.until(() => x.card().messages.some((m) => m.kind === "step"));
      for (const a of off) await x.act(a);
      x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
      await x.act({ type: "task.resume", id: "t1" }).catch(() => {});
      for (let i = 0; i < 12; i++) await x.tick(3000);
      expect(x.s.calls.filter((c) => c.includes("Ask for a review."))).toEqual([]);
    }
  });
  it("does not start on work nobody checked, and nothing after it runs on another branch", async () => {
    const x = setup(`${ASK}  - run: touch ../ran\n`); const wt = await x.work(); await x.report();
    writeFileSync(join(wt, "new"), "x");
    await x.act({ type: "task.done", id: "t1" });
    await x.sentBack();
    expect(x.card().fixing!.reason).toContain("not committed");
    x.git(wt, "clean", "-fdq");
    await x.report();
    await x.until(() => x.s.calls.some((c) => c.includes("Ask for a review.")));
    writeFileSync(join(x.dir, "asked"), ""); x.git(wt, "checkout", "-q", "-b", "elsewhere");
    await x.act({ type: "report.step-done", id: "t1", note: "asked" }, x.cap());
    await x.sentBack("t1", 2);
    expect(x.card().fixing!.reason).toContain("on the branch elsewhere");
    expect(existsSync(join(x.dir, "ran"))).toBe(false);
  });
  it("is off when the session gives up", async () => {
    const x = await begin();
    await expect(x.act({ type: "report.plan-ready", id: "t1", note: "p" }, x.cap())).rejects.toThrow("was marked done");
    await x.act({ type: "report.gave-up", id: "t1", reason: "it breaks" }, x.cap());
    expect(x.card()).toMatchObject({ waiting: { kind: "gave-up" } }); expect(x.card().finishing).toBeUndefined();
  });
  it("reopens a session that is closed", async () => {
    const x = setup(ASK); await x.work(); await x.report();
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.s.calls.some((c) => c.startsWith("resume t1") && c.includes("Ask for a review.")));
    expect(x.card()).toMatchObject({ column: "done" });
  });
});

it("a report for another task is refused before anything of that task changes", async () => {
  const x = setup(HANG); await x.work("t1"); await x.report("t1"); await x.work("t2");
  const mine = readFileSync(join(x.dir, "docs/alpha/tasks/t1/pr.md"), "utf-8");
  const other = join(x.dir, "other.md"); writeFileSync(other, "someone else's\n");
  await expect(x.act({ type: "report.finished", id: "t1", note: "n", noLiveCheck: "x", prText: other }, x.cap("t2"))).rejects.toThrow("only for the session that holds t1");
  expect(readFileSync(join(x.dir, "docs/alpha/tasks/t1/pr.md"), "utf-8")).toBe(mine);
});

// Commands run in the task's worktree; `..` is the folder of the test.
const PRE = `pre-done:
  - name: Push
    run: echo push >> ../pushed
  - name: CI
    run: test -f ../green || { echo red; exit 1; }
done:
  - name: Merge
    run: test -f ../mergeable || { echo not mergeable; exit 1; }; echo merged >> ../merged
`;
const read = (x: { dir: string }, f: string) => readFileSync(join(x.dir, f), "utf-8");
const touch = (x: { dir: string }, f: string) => writeFileSync(join(x.dir, f), "");

describe("the steps before review", () => {
  it("run when the work passed the local gate, and only then is the operator asked", async () => {
    const x = setup(PRE.replace("echo push >> ../pushed", "while [ ! -f ../go ]; do sleep 0.02; done; echo \"$SQUADRANT_BRANCH\" > ../pushed")); touch(x, "green");
    await x.work();
    expect((await x.report()).message).toContain("steps before review run (Push, CI)");
    await x.until(() => x.card().finishing?.steps[0].state === "running");
    expect(x.card()).toMatchObject({ column: "waiting", stage: "progress", finishing: { phase: "pre", steps: [{ name: "Push" }, { name: "CI", state: "waiting" }] } });
    expect(x.card().waiting).toBeUndefined();
    expect(statusText(x.w.planner.board())).toContain("before review: Push (1 of 2)");
    expect(statusText(x.w.planner.board())).not.toContain("Waiting for you");
    expect(x.w.planner.board().projects[0]).toMatchObject({ workflow: ["Merge"], pre: ["Push", "CI"] });
    await x.tick();
    expect(x.s.operator).toEqual([]);
    await expect(x.report()).rejects.toThrow("the steps before review of t1 run");
    touch(x, "go");
    await x.until(() => !x.card().finishing);
    expect(x.card()).toMatchObject({ column: "waiting", stage: "progress", waiting: { kind: "finished" } });
    expect(read(x, "pushed")).toBe("crew/t1\n");
    await x.tick();
    expect(x.s.operator.filter((m) => m.includes("finished"))).toHaveLength(1);
    const told = () => x.s.calls.filter((c) => c.startsWith("deliver t1") && c.includes("all green: Push, CI."));
    await x.until(() => told().length > 0);
    expect(told()).toHaveLength(1);
    expect(x.events()).toEqual(expect.arrayContaining(["workflow.started: Before review: Push, CI", "workflow.step: Before review: CI, ok", "workflow.step: Before review: every step is through"]));
    touch(x, "mergeable");
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(read(x, "merged")).toBe("merged\n");
  });
  it("do not open a closed session to say that they are through", async () => {
    const x = setup(PRE); touch(x, "green"); await x.work();
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    for (let i = 0; i < 5; i++) await x.tick(3000);
    expect(x.s.calls.filter((c) => c.startsWith("resume") || c.includes("all green"))).toEqual([]);
    expect(x.events().filter((ev) => ev.startsWith("message.not-delivered: Message (note)"))).toEqual([]);
  });
  it("are not for work without code, nor for a captain's crew", async () => {
    const x = setup(PRE); await x.work();
    await x.act({ type: "report.finished", id: "t1", note: "n", worktree: x.root }, x.cap());
    expect(x.card()).toMatchObject({ waiting: { kind: "finished" }, finished: { check: { code: false } } }); expect(x.card().finishing).toBeUndefined();
    const y = setup(PRE); const wt = await y.work();
    await y.act({ type: "task.create", title: "part", parent: "t1" }, y.cap());
    y.w.planner.holder("alpha", "t2", { role: "crew", name: "t2", crewTaskId: "c2", agent: "claude", cwd: wt });
    y.s.crews.c2 = crewRecord("c2", "review");
    await y.w.planner.checkCrew("alpha", "c2", {});
    y.w.planner.onCrewEvent(y.s.crews.c2, { type: "task.review", id: "c2", message: "ready" });
    expect(y.card("t2")).toMatchObject({ finished: { for: "captain" } }); expect(y.card("t2").finishing).toBeUndefined();
  });
  it("a step that fails goes back to the session, which solves it and reports again", async () => {
    const x = setup(PRE); await x.work(); await x.report();
    await x.sentBack();
    expect(x.card()).toMatchObject({ column: "progress", stage: "progress", fixing: { phase: "pre", step: "CI", reason: "exit 1: red", n: 1 } });
    expect(x.card().finished).toBeUndefined(); expect(x.card().waiting).toBeUndefined();
    await x.until(() => x.s.calls.some((c) => c.startsWith("deliver t1") && c.includes("a step that runs before the operator is asked failed: \"CI\"")));
    const told = x.s.calls.find((c) => c.includes("failed: \"CI\""))!;
    expect(told).toContain("exit 1: red");
    expect(told).toContain(join(x.dir, "state/_planner/alpha/runs/t1/pre-2.log"));
    expect(told).toContain("report finished again");
    expect(told).toContain("failure 1 in a row");
    const log = (name: string) => read(x, `state/_planner/alpha/runs/t1/${name}`);
    const first = log("pre-2.log");
    expect(statusText(x.w.planner.board())).toContain("solves what stopped before review: CI (failure 1 of 3)");
    await x.tick();
    expect(x.s.operator).toEqual([]);
    touch(x, "green");
    await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    expect(read(x, "pushed")).toBe("push\npush\n"); // from the start again
    expect(log("pre-2.log")).toBe(first); // the retry kept what the failed try said
    expect(log("pre-2-2.log")).toContain("green");
    expect(x.card().fixing).toBeUndefined();
  });
  it("at the fourth failure in a row the operator decides, and Try again goes on from the step", async () => {
    const x = setup(PRE); await x.work(); await x.report();
    await x.stuck();
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "workflow", text: "CI: exit 1: red" }, finishing: { phase: "pre" } });
    await x.tick();
    expect(x.s.operator.at(-1)).toContain("did not pass the steps before review: CI: exit 1: red");
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("did not pass");
    touch(x, "green");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().waiting?.kind === "finished");
    expect(read(x, "pushed")).toBe("push\npush\npush\npush\n");
    expect(x.card().fixing).toBeUndefined();
  });
  const toldOf = (x: ReturnType<typeof setup>, words: string) => x.s.calls.filter((c) => c.startsWith("deliver t1") && c.includes(words));
  it("at the fourth its session is told to change nothing and to explain it, and the operator hears the choices (t65)", async () => {
    const x = setup(PRE); await x.work(); await x.report();
    await x.stuck();
    await x.until(() => toldOf(x, "4th failure in a row").length > 0);
    const told = toldOf(x, "4th failure in a row")[0];
    for (const s of ["exit 1: red", "pre-2-4.log", "needs the operator's check", "Change no code"]) expect(told).toContain(s);
    expect(toldOf(x, "Solve it in your worktree")).toHaveLength(3);
    expect(x.s.operator.at(-1)).toContain("4th failure in a row. Say in its tab: fix it, try the step again, or stop");
  });
  it("a review that stops at the fourth offers to let the finding pass (t65)", async () => {
    const x = setup(PRE.replace("- name: CI", "- name: CI\n    review: true")); await x.work(); await x.report();
    await x.stuck(); await x.tick();
    expect(x.s.operator.at(-1)).toContain("fix it, let this finding pass, or stop");
    await x.until(() => toldOf(x, "let this finding pass").length > 0);
  });
  it("the card says so when the session could not be told of the fourth failure (t65)", async () => {
    const x = setup(PRE); await x.work(); await x.report();
    for (const n of [1, 2, 3]) { await x.sentBack("t1", n); await x.until(() => toldOf(x, `failure ${n} in a row`).length > 0); if (n < 3) await x.report(); }
    x.s.deaf = true;
    await x.report();
    await x.until(() => x.card().waiting?.kind === "workflow");
    await x.until(() => !!x.card().op?.failed);
    expect(x.card().op).toMatchObject({ what: "message", failed: "nobody listens" });
  });
  it("a closed session is opened again to explain the fourth failure (t65)", async () => {
    const x = setup(PRE); await x.work(); await x.report();
    for (const n of [1, 2, 3]) { await x.sentBack("t1", n); if (n < 3) await x.report(); }
    await x.until(() => toldOf(x, "failure 3 in a row").length > 0);
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await x.report();
    await x.until(() => x.s.calls.some((c) => c.startsWith("resume t1") && c.includes("4th failure in a row")));
  });
  const said = (s: Partial<RoundSaid> = {}): RoundSaid => ({ by: "claude opus", card: "c1", notes: "", earlier: [], found: [], ...s });
  const bug = (what: string, more: Partial<FoundSaid> = {}): FoundSaid => ({ level: "bug", where: "f:1", what, ...more });
  /** A review that prints what the test wrote into ../answer, and passes when ../green is there. */
  const REVIEWED = (more = "    review: true\n") => `pre-done:\n  - name: Review\n${more}    run: cat ../answer; test -f ../green\n`;
  const answer = (x: ReturnType<typeof setup>, kept: unknown, rest: string) => writeFileSync(join(x.dir, "answer"), `${kept ? `${JSON.stringify({ taskReview: kept })}\n` : ""}${rest}\n`);
  it("the card keeps what a completed review left, with the commit it read, and one that was not made changes nothing (t65)", async () => {
    const x = setup(REVIEWED()); const wt = await x.work();
    const first = x.git(wt, "rev-parse", "HEAD");
    answer(x, said({ found: [bug("wrong")], notes: "f is all" }), "- f:1: wrong\nReview failed.");
    await x.report(); await x.sentBack("t1", 0);
    expect(x.card().lastReview).toMatchObject({ sha: first, card: "c1", notes: "f is all" });
    expect(x.card().fixing!.reason).toBe("1 bug open. F1 f:1: wrong");
    writeFileSync(join(wt, "f"), "fixed"); x.git(wt, "commit", "-qam", "fix");
    answer(x, undefined, "The review was not made: no agent.");
    await x.report(); await x.sentBack("t1", 1);
    expect(x.card().lastReview).toMatchObject({ sha: first });
    answer(x, { card: 5, findings: "none" }, "odd");
    await x.report(); await x.sentBack("t1", 2);
    expect(x.card().lastReview).toMatchObject({ sha: first });
    answer(x, said({ earlier: [{ id: "F1", state: "fixed" }], notes: "f is fixed" }), "Review passed"); touch(x, "green");
    await x.report(); await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.card().lastReview).toMatchObject({ sha: x.git(wt, "rev-parse", "HEAD"), notes: "f is fixed" });
    expect(taskText(x.card(), x.w.planner.board(), [])).toContain(`Reviewed up to commit ${x.git(wt, "rev-parse", "HEAD").slice(0, 8)}, 2 reviews: 0 open, 1 fixed`);
  });
  it("only the step that is the review can leave one (t65)", async () => {
    const x = setup(REVIEWED("")); await x.work();
    answer(x, said(), "ok"); touch(x, "green");
    await x.report(); await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.card().lastReview).toBeUndefined();
  });
  // ── t86: three levels, tries for each finding, five rounds ──
  /** The played review, and then a step that says that the work went on. */
  const ROUNDS = `pre-done:\n  - name: Review\n    review: true\n    run: cat ../answer; exit $(cat ../code)\n  - name: Push\n    run: echo push >> ../pushed\n`;
  /** What the next review says; it fails when it has something to solve, as the real one does. */
  const plays = (x: ReturnType<typeof setup>, s: Partial<RoundSaid>, code = +(!!s.found?.some((f) => f.level !== "minor") || !!s.earlier?.some((e) => e.state === "open"))) => { answer(x, said(s), "words"); writeFileSync(join(x.dir, "code"), `${code}`); };
  const still = (...ids: string[]) => ids.map((id) => ({ id, state: "open" as const, says: "still there" }));
  /** Report finished and wait until the round led to something. */
  const round = async (x: ReturnType<typeof setup>, s: Partial<RoundSaid>) => { plays(x, s); const n = (x.card().rounds?.n ?? 0) + 1; await x.report(); await x.until(() => x.card().rounds?.n === n && (!!x.card().waiting || (!!x.card().fixing && !x.card().finishing))); };
  it("a round with only minor findings goes on, and has them in its file (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    await round(x, { found: [bug("a name", { level: "minor" })] });
    expect(x.card()).toMatchObject({ waiting: { kind: "finished" }, finished: { reviewed: true } });
    expect(read(x, "pushed")).toBe("push\n");
    expect(x.card().files).toEqual([expect.objectContaining({ path: join(x.dir, "docs/alpha/tasks/t1/review-1.md"), title: "Review 1" })]);
    expect(read(x, "docs/alpha/tasks/t1/review-1.md")).toContain("a name");
    expect(x.events()).toContain("workflow.step: Review 1: 1 minor");
    expect(toldOf(x, "found something to solve")).toEqual([]);
  });
  it("the session gets the open findings whole and nothing else, and no failure is counted (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    const long = `loses rows ${"x".repeat(3000)} END`;
    await round(x, { found: [bug(long, { level: "blocker", check: "run it twice" }), bug("a name", { level: "minor" })] });
    expect(x.card()).toMatchObject({ column: "progress", fixing: { phase: "pre", step: "Review", n: 0, review: true } });
    await x.until(() => toldOf(x, "found something to solve").length > 0);
    const told = toldOf(x, "found something to solve")[0];
    for (const s of [long, "run it twice", "review-1.md", "review 1 of at most 5", "3 tries for each finding", "report finished again"]) expect(told).toContain(s);
    expect(told).not.toMatch(/a name|failure \d/);
    expect(read(x, "docs/alpha/tasks/t1/review-1.md")).toContain(long);
    expect(x.events().at(-1)).toBeDefined();
    expect(x.events()).toContain('workflow.sent-back: Review 1: 1 blocker sent back, 1 minor. captain "t1" was told');
    expect(statusText(x.w.planner.board())).toContain("solves what review 1 of at most 5 found: F1 (blocker, try 1 of 3)");
    expect(x.s.operator).toEqual([]);
  });
  it("a bug that three tries did not solve gets a card of its own, and the work goes on to the next step (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    await x.act({ type: "goal.create", text: "Be quick", horizon: "week" }); await x.act({ type: "task.link", id: "t1", goal: "g1" });
    await x.act({ type: "task.create", title: "Other work on src/slow.ts" });
    await round(x, { found: [bug("it is slow.\nWith many rows", { where: "src/slow.ts:3", check: "time it" })] });
    for (let i = 0; i < 2; i++) await round(x, { earlier: still("F1") });
    expect(x.card("t3")).toBeUndefined();
    await round(x, { earlier: still("F1") });
    expect(x.card().waiting?.kind).toBe("finished"); expect(read(x, "pushed")).toBe("push\n");
    const c = x.card("t3");
    expect(c).toMatchObject({ title: "Follow-up of t1: it is slow", stage: "backlog", followUp: { of: "t1", goal: "g1" }, related: ["t1"], createdBy: { role: "daemon" } });
    expect(c.goal).toBeUndefined();
    for (const s of ["With many rows", "src/slow.ts:3", "How to check: time it", "still there", "tried 3 times", "review-4.md", 'goal g1 "Be quick"', '- t2 "Other work on src/slow.ts"']) expect(c.text).toContain(s);
    expect(x.card().related).toEqual(["t3"]);
    expect(x.card().rounds!.findings[0]).toMatchObject({ state: "follow-up", card: "t3", tries: 3 });
    expect(x.events()).toContain("workflow.step: Review 4: 1 follow-up (t3)");
    expect(read(x, "docs/alpha/tasks/t1/review-4.md")).toContain("card t3");
    expect(taskText(x.card(), x.w.planner.board(), [])).toContain("F1 bug, follow-up t3: src/slow.ts:3: it is slow");
    expect(x.s.calls.some((q) => q.replaceAll(x.dir, "").includes("t3"))).toBe(false); // nobody has to do anything about it now
  });
  it("the text of the pull request names what the review left open, without the card (t87)", async () => {
    const x = setup(ROUNDS.replace("echo push >> ../pushed", "cat $SQUADRANT_PR_BODY >> ../pushed")); await x.work();
    await round(x, { found: [bug("it is slow.\nSee /Users/somebody/x", { where: "src/slow.ts:3" })] });
    for (let i = 0; i < 3; i++) await round(x, { earlier: still("F1") });
    expect(read(x, "pushed")).toMatch(/\n\n## Known and left open\n\n[^\n]*\n\n- src\/slow\.ts:3: it is slow\. See ~\/x\n$/);
    expect(read(x, "pushed")).not.toMatch(/t2/);
  });
  it("what it left open that names something private is counted there and not described (t87)", async () => {
    const x = setup(ROUNDS.replace("echo push >> ../pushed", "cat $SQUADRANT_PR_BODY >> ../pushed")); await x.work();
    await round(x, { found: [bug("ada@corp.io gets no mail"), bug("it is slow"), bug("sends ghp_abcdefghijklmnopqrstuvwxyz0123456789")] });
    for (let i = 0; i < 3; i++) await round(x, { earlier: still("F1", "F2", "F3") });
    expect(read(x, "pushed")).toMatch(/not fixed here:\n\n- f:1: it is slow\n- 2 more, not described here\n$/);
  });
  it("what was solved since is not in it any more: its card is done, or merged back (t87)", async () => {
    const x = setup(ROUNDS.replace("echo push >> ../pushed", "cat $SQUADRANT_PR_BODY > ../pushed")); await x.work();
    await round(x, { found: [bug("one"), bug("two"), bug("three")] });
    for (let i = 0; i < 3; i++) await round(x, { earlier: still("F1", "F2", "F3") });
    expect(read(x, "pushed")).toMatch(/one\n- f:1: two\n- f:1: three\n$/);
    const card = (id: string) => x.card().rounds!.findings.find((f) => f.id === id)!.card!;
    await x.act({ type: "task.done", id: card("F1"), noWorkflow: true });
    await x.act({ type: "task.merge", id: card("F2"), into: "t1" });
    expect(x.card().followUp).toBeUndefined(); // not one of itself
    await x.act({ type: "task.redo", id: "t1" });
    await round(x, {});
    expect(read(x, "pushed")).toMatch(/not fixed here:\n\n- f:1: three\n$/);
  });
  it("other places of one finding share its card while nobody started it (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    await round(x, { found: [bug("swallowed")] });
    await round(x, { earlier: still("F1"), found: [bug("there too", { caseOf: "F1", where: "g:2" })] });
    expect(x.card("t2").title).toBe("Follow-up of t1: there too");
    await round(x, { earlier: [{ id: "F1", state: "fixed" }], found: [bug("and there", { caseOf: "F2", where: "h:3" })] });
    expect(x.card("t3")).toBeUndefined(); expect(x.card("t2").text).toMatch(/g:2[^]*---[^]*h:3/);
    expect(x.card().waiting?.kind).toBe("finished");
    await x.act({ type: "task.start", id: "t2", as: "crew" });
    await x.act({ type: "task.redo", id: "t1" });
    await round(x, { found: [bug("one more", { caseOf: "F1" })] });
    expect(x.card("t3").title).toBe("Follow-up of t1: one more");
  });
  it("a blocker that three tries did not solve stops the card: it waits, says why and cannot be done (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    await round(x, { found: [bug("loses rows", { level: "blocker" })] });
    for (let i = 0; i < 3; i++) await round(x, { earlier: still("F1") });
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "workflow", text: "Review: 1 blocker open after 3 tries. F1 f:1: loses rows" }, finishing: { steps: [{ state: "failed", blockers: ["F1"] }, { state: "waiting" }] } });
    expect(existsSync(join(x.dir, "pushed"))).toBe(false); expect(x.card("t2")).toBeUndefined();
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("did not pass");
    await x.until(() => toldOf(x, "Change no code").length > 0);
    for (const s of ["F1 is a blocker that the work must not be merged with", "loses rows", "still there", "let this finding pass", "review-4.md"]) expect(toldOf(x, "Change no code")[0]).toContain(s);
    await x.tick();
    expect(x.s.operator.at(-1)).toContain("Say in its tab: fix it, let this finding pass, or stop");
    expect(x.events().some((e) => e.startsWith("workflow.failed: Review 4: 1 blocker still open after 3 tries"))).toBe(true);
  });
  it("after the operator's answer at a blocker the tries begin again, and what they let stand passes (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    await round(x, { found: [bug("loses rows", { level: "blocker" })] });
    await round(x, { earlier: [{ id: "F1", state: "allowed", says: "the card says so" }] }); // the session wrote it itself
    expect(x.card().rounds!.findings[0]).toMatchObject({ state: "open", tries: 2, says: expect.stringContaining("only the operator") });
    for (let i = 0; i < 2; i++) await round(x, { earlier: still("F1") });
    await more(x, "let it pass");
    await x.act({ type: "task.edit", id: "t1", text: "F1 stays, the operator decided it" }, x.cap());
    plays(x, { earlier: [{ id: "F1", state: "allowed", says: "the card says so" }] });
    await x.report(); await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.card().rounds).toMatchObject({ n: 5, loop: 0, findings: [{ state: "allowed" }] });
    expect(read(x, "pushed")).toBe("push\n");
  });
  it.each([["bug", "goes on"], ["blocker", "waits"]] as const)("a card stops after five reviews: with a new %s each time it %s (t86)", async (level, _what) => {
    const x = setup(ROUNDS); await x.work();
    for (let i = 0; i < 5; i++) {
      expect(x.card().waiting).toBeUndefined();
      await round(x, { earlier: i ? [{ id: `F${i}`, state: "fixed" }] : [], found: [bug(`new ${i}`, { level })] });
    }
    expect(x.card().rounds!.n).toBe(5);
    expect(x.card().waiting?.kind).toBe(level === "bug" ? "finished" : "workflow");
    expect(x.card("t2")?.title).toBe(level === "bug" ? "Follow-up of t1: new 4" : undefined);
  }, 15_000);
  it("a round does not touch the count of the steps that failed, and they do not touch its tries (t86)", async () => {
    const x = setup(ROUNDS.replace("run: echo push >> ../pushed", "run: test -f ../green")); await x.work();
    plays(x, {}); await x.report(); await x.sentBack("t1", 1);
    await round(x, { found: [bug("wrong")] });
    expect(x.card().fixing).toMatchObject({ n: 1, review: true });
    plays(x, { earlier: [{ id: "F1", state: "fixed" }] }); await x.report(); await x.sentBack("t1", 2);
    expect(x.card().fixing!.review).toBeUndefined();
    touch(x, "green");
    await x.report(); await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.card()).toMatchObject({ rounds: { loop: 0 } }); expect(x.card().fixing).toBeUndefined();
  });
  it("a command that failed although its review left nothing to solve failed at something else (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    plays(x, { found: [bug("a name", { level: "minor" })] }, 3);
    await x.report(); await x.sentBack("t1", 1);
    expect(x.card().fixing!.reason).toMatch(/^exit 3/); expect(x.card().rounds!.n).toBe(1);
  });
  it("a large captain and its large idle crews are compacted before the findings arrive (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    const crew = async (id: string, task: string, tokens: number, activity: SessionActivity["activity"]) => {
      await x.act({ type: "task.create", title: `part ${id}`, parent: "t1", start: true });
      x.s.crews[id] = { ...crewRecord(id, "awaiting-input"), sessionId: `s-${id}` } as TaskRecord;
      x.w.planner.holder("alpha", task, { role: "crew", name: id, crewTaskId: id, agent: "claude", sessionId: `s-${id}`, cwd: x.root });
      x.s.now += 1000; x.s.activity[`crew:${id}`] = "busy"; await x.tick(); // it picks its task up
      x.s.activity[`crew:${id}`] = activity; x.s.tokens = { ...x.s.tokens, [`s-${id}`]: tokens };
    };
    x.s.tokens = { "s-t1": 150_000 };
    await crew("c1", "t2", 120_000, "idle"); await crew("c2", "t3", 120_000, "busy"); await crew("c3", "t4", 50_000, "idle");
    await round(x, { found: [bug("wrong")] });
    await x.until(() => toldOf(x, "found something to solve").length > 0);
    const compacts = x.s.calls.filter((c) => c.startsWith("compact"));
    expect(compacts).toEqual([expect.stringContaining("compact t1: Keep the task"), expect.stringContaining("compact crew c1: Keep the task")]);
    expect(x.s.calls.indexOf(compacts[0])).toBeLessThan(x.s.calls.indexOf(toldOf(x, "found something to solve")[0]));
    expect(toldOf(x, "found something to solve")[0]).toContain("Your context was compacted before this message.");
    expect(x.card().op).toBeUndefined(); expect(x.card("t2").op).toBeUndefined();
    expect(x.events()).toContain('session.compacted: Compacted captain "t1"');
  });
  it("a compact that fails keeps the findings from nobody, and is no fault of the card (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    x.s.tokens = { "s-t1": 150_000 }; x.s.compact = "the session is busy";
    await round(x, { found: [bug("wrong")] });
    await x.until(() => toldOf(x, "found something to solve").length > 0);
    expect(toldOf(x, "found something to solve")[0]).not.toContain("was compacted");
    expect(x.card().op).toBeUndefined(); expect(x.card().facts).not.toContain("action-failed");
    expect(x.events().some((e) => e.includes("the session is busy. It goes on with its full context"))).toBe(true);
    expect(x.s.operator).toEqual([]);
  });
  it("a small one, and one that the round has nothing for, is left alone (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    x.s.tokens = { "s-t1": 99_000 };
    await round(x, { found: [bug("wrong")] });
    x.s.tokens = { "s-t1": 150_000 };
    await round(x, { earlier: [{ id: "F1", state: "fixed" }] });
    expect(x.card().waiting?.kind).toBe("finished");
    expect(x.s.calls.filter((c) => c.startsWith("compact"))).toEqual([]);
  });
  it("a card that was in a loop before has its old findings as open bugs (t86)", async () => {
    const x = setup(ROUNDS); await x.work();
    const file = join(x.dir, "state/_planner/alpha/tasks/t1.json");
    const t = JSON.parse(readFileSync(file, "utf-8"));
    writeFileSync(file, JSON.stringify({ ...t, lastReview: { sha: "a", at: 1, card: "c", notes: "", findings: ["f:1: wrong"] }, fixing: { phase: "pre", step: "Review", reason: "x", at: 1, n: 1 } }));
    x.w.planner = x.make();
    plays(x, { earlier: still("F1") }); await x.report(); await x.until(() => x.card().rounds?.n === 2 && !!x.card().fixing);
    expect(x.card().rounds).toMatchObject({ n: 2, findings: [{ id: "F1", level: "bug", tries: 2, state: "open" }] });
    expect(x.card().fixing).toMatchObject({ n: 1, review: true });
  });
  it("after the operator's answer the count starts again; without one every later failure is told too (t65)", async () => {
    const x = setup(PRE); await x.work(); await x.report(); await x.stuck();
    await x.report(); // on its own, without a word of the operator
    await x.until(() => toldOf(x, "5th failure in a row").length > 0);
    await x.until(() => x.card().waiting?.kind === "workflow");
    await more(x, "fix it");
    await x.act({ type: "task.edit", id: "t1", title: "Fix it" }, x.cap());
    await x.report(); // in the same turn
    await x.sentBack("t1", 1);
  });
  /** The same, with a first step that runs until the test lets it go. */
  const HELD = PRE.replace("run: echo push", "run: until test -f ../go; do sleep 0.05; done; echo push");
  /** The operator types in the captain's tab and its turn begins. */
  const more = async (x: ReturnType<typeof setup>, words: string) => { x.s.now += 1000; x.w.planner.prompted("alpha", { task: "t1", text: words }); x.s.activity[taskPaneKey("alpha", "t1")] = "busy"; await x.tick(); };
  const idle = async (x: ReturnType<typeof setup>) => { x.s.activity[taskPaneKey("alpha", "t1")] = "idle"; x.s.at[taskPaneKey("alpha", "t1")] = x.s.now; await x.tick(15_000); await new Promise((r) => setTimeout(r, 300)); };
  it("hold while the session is on the operator's words, and go on when nothing changed (#1318)", async () => {
    const x = setup(HELD); await x.work(); await x.report();
    await x.until(() => x.card().finishing?.steps[0].state === "running");
    await more(x, "what does it push?");
    expect(x.card()).toMatchObject({ column: "progress", finishing: { phase: "pre" } });
    touch(x, "green"); touch(x, "go");
    for (let i = 0; i < 40; i++) await x.tick();
    expect(x.card().finishing!.steps[1].state).toBe("waiting");
    await idle(x);
    await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.events()).toContain("task.waits-again: Nothing changed: it waits for the operator again, as before");
  });
  it("do not say that the card waits while its session is on the operator's words (t99)", async () => {
    const x = setup(PRE.replace("test -f ../green || { echo red; exit 1; }", "until test -f ../go; do sleep 0.05; done")); await x.work(); await x.report();
    await x.until(() => x.card().finishing?.steps[1].state === "running");
    await more(x, "also g");
    touch(x, "go");
    await x.until(() => !x.card().finishing);
    for (let i = 0; i < 5; i++) await x.tick(3000);
    expect(x.s.calls.filter((c) => c.includes("all green"))).toEqual([]);
  });
  it("end when the work went on meanwhile, and a report in that same turn is taken (#1318)", async () => {
    const x = setup(HELD); const wt = await x.work(); await x.report();
    await x.until(() => x.card().finishing?.steps[0].state === "running");
    await more(x, "also g");
    writeFileSync(join(wt, "g"), "g"); x.git(wt, "add", "-A"); x.git(wt, "commit", "-qm", "more");
    await idle(x);
    await x.until(() => !x.card().finished);
    expect(x.card()).toMatchObject({ column: "progress" }); expect(x.card().finishing).toBeUndefined();
    await expect(x.report()).rejects.toThrow("also g");
    await x.act({ type: "task.edit", id: "t1", title: "Fix it and g" }, x.cap());
    touch(x, "green"); touch(x, "go");
    await x.report();
    await more(x, "and h");
    await x.act({ type: "task.edit", id: "t1", title: "Fix it, g and h" }, x.cap());
    await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.card().title).toBe("Fix it, g and h");
  });
  it("that stopped for good are the operator's again after a plain question, and are gone when the work changed (#1318)", async () => {
    const x = setup(PRE); const wt = await x.work(); await x.report(); await x.stuck(); await x.tick();
    const notices = x.s.operator.length;
    await more(x, "what is red?");
    expect(x.card().column).toBe("progress");
    await idle(x);
    await x.until(() => x.card().waiting?.kind === "workflow");
    await x.tick();
    expect(x.s.operator).toHaveLength(notices);
    await more(x, "then take the other tool");
    writeFileSync(join(wt, "g"), "g");
    await idle(x);
    await x.until(() => !x.card().finishing);
    expect(x.card().finished).toBeUndefined(); expect(x.card().fixing).toBeUndefined();
  });
  it("show the pull request they opened as a draft, until it is merged", async () => {
    const x = setup("pre-done:\n  - name: Open\n    run: 'true'\ndone:\n  - name: Merge\n    run: 'true'\n"); await x.work();
    x.s.pr = { url: "https://github.com/x/y/pull/9", state: "open", head: "", ci: "none" }; (x.s as { draft?: boolean }).draft = true;
    await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.card().pr).toMatchObject({ number: 9, state: "open", draft: true });
    x.s.pr = { ...x.s.pr, state: "merged" };
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(x.card().pr).toMatchObject({ state: "merged" }); expect(x.card().pr!.draft).toBeUndefined();
  });
  it("a session that is closed is opened again to solve it", async () => {
    const x = setup(PRE); await x.work();
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await x.report();
    await x.until(() => x.s.calls.some((c) => c.startsWith("resume t1") && c.includes("failed: \"CI\"")));
    expect(x.card().column).toBe("progress");
  });
  it("a daemon that comes back runs the step again, and asks nobody", async () => {
    const x = setup("pre-done:\n  - name: One\n    run: echo x >> ../ran; test -f ../again || sleep 30\n"); await x.work(); await x.report();
    await x.until(() => !!x.card().finishing?.steps[0].proc && existsSync(join(x.dir, "ran")) && read(x, "ran") === "x\n");
    x.w.planner.stop();
    await new Promise((r) => setTimeout(r, 100));
    expect(x.card().finishing!.steps[0].state).toBe("running");
    x.w.planner = x.make(); x.w.planner.boot();
    expect(x.card().finishing).toMatchObject({ phase: "pre", steps: [{ state: "waiting" }] });
    touch(x, "again");
    await x.until(() => x.card().waiting?.kind === "finished");
    expect(read(x, "ran")).toBe("x\nx\n");
    expect(x.s.calls.filter((c) => c.includes("failed"))).toEqual([]);
    expect(x.card().fixing).toBeUndefined();
  });
  it("a done that is said while they run is kept, and Done starts when they are through", async () => {
    const x = setup(PRE.replace("echo push >> ../pushed", "while [ ! -f ../go ]; do sleep 0.02; done")); touch(x, "green"); touch(x, "mergeable");
    await x.work(); await x.report();
    expect((await x.act({ type: "task.done", id: "t1" })).message).toContain("Done goes on by itself");
    expect(x.card()).toMatchObject({ column: "waiting", stage: "progress", finishing: { phase: "pre" } });
    touch(x, "go");
    await x.until(() => x.card().stage === "done");
    expect(read(x, "merged")).toBe("merged\n");
  });
  it.each([["redo", { type: "task.redo", id: "t1" }], ["a move back to work", { type: "task.move", id: "t1", to: "progress" }]])("%s stops them", async (_n, a) => {
    const x = setup("pre-done:\n  - run: touch ../started; sleep 1; touch ../late\n"); await x.work(); await x.report();
    await x.until(() => existsSync(join(x.dir, "started")));
    await x.act(a);
    await new Promise((r) => setTimeout(r, 1300));
    await x.tick();
    expect(existsSync(join(x.dir, "late"))).toBe(false);
    expect(x.card()).toMatchObject({ column: "progress" }); expect(x.card().finishing).toBeUndefined(); expect(x.card().finished).toBeUndefined();
  });
  it("a session that cannot solve it gives up, and then the operator decides", async () => {
    const x = setup(PRE); await x.work(); await x.report();
    await x.sentBack();
    await x.act({ type: "report.gave-up", id: "t1", reason: "the checks are broken for everyone" }, x.cap());
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "gave-up", text: "the checks are broken for everyone" } });
    expect(x.card().fixing).toBeUndefined();
  });
  it("a captain that was told and ends its turn without a word is asked once; then the operator sees that it is silent", async () => {
    const x = setup(PRE); await x.work(); await x.report();
    await x.sentBack();
    await x.until(() => x.s.calls.some((c) => c.includes("failed: \"CI\"")));
    const turn = () => { x.w.planner.prompted("alpha", { task: "t1", text: "📨 daemon → task.message" }); x.s.activity[taskPaneKey("alpha", "t1")] = "idle"; x.w.planner.stopped("alpha", { task: "t1", waits: false, at: x.s.now }); };
    turn();
    for (let i = 0; i < 9; i++) await x.tick(10_000);
    expect(x.card().messages.filter((m) => m.kind === "nudge")).toMatchObject([{ state: "delivered" }]);
    turn();
    for (let i = 0; i < 60; i++) await x.tick(10_000);
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "silent" }, fixing: { step: "CI" } });
  });
  it("a crew that holds the task is told the same way", async () => {
    const x = setup(PRE); const wt = await x.work();
    x.w.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "c1", agent: "claude", cwd: wt });
    x.s.crews.c1 = crewRecord("c1", "review");
    await x.w.planner.checkCrew("alpha", "c1", { noLiveCheck: "why", prText: x.prText });
    x.w.planner.onCrewEvent(x.s.crews.c1, { type: "task.review", id: "c1", message: "ready" });
    expect(x.card()).toMatchObject({ column: "waiting", finishing: { phase: "pre" } });
    await x.sentBack();
    expect(x.card().fixing).toMatchObject({ phase: "pre", step: "CI" });
    expect(x.card().messages.at(-1)).toMatchObject({ kind: "redo", from: "daemon" });
  });
});

describe("a Done that fails", () => {
  const failed = async () => {
    const x = setup(PRE); touch(x, "green"); await x.work(); await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    await x.act({ type: "task.done", id: "t1", keepSessions: true });
    await x.sentBack();
    return x;
  };
  it("goes back to the session, and goes on by itself when the work passed again", async () => {
    const x = await failed();
    expect(x.card()).toMatchObject({ column: "progress", stage: "progress", fixing: { phase: "done", step: "Merge", reason: "exit 1: not mergeable", n: 1 }, doneWord: { by: { role: "operator" }, keepSessions: true } });
    await x.until(() => x.s.calls.some((c) => c.startsWith("deliver t1") && c.includes("a step of its Done workflow failed: \"Merge\"")));
    expect(x.s.calls.find((c) => c.includes("failed: \"Merge\""))).toContain("The operator's \"done\" stands");
    expect(x.s.operator.filter((m) => m.includes("Done stopped at \"Merge\""))).toHaveLength(1);
    expect(statusText(x.w.planner.board())).toContain("Done goes on after this");
    touch(x, "mergeable");
    expect((await x.report()).message).toContain("steps before review run");
    await x.until(() => x.card().stage === "done");
    expect(read(x, "pushed")).toBe("push\npush\n");
    expect(read(x, "merged")).toBe("merged\n");
    expect(x.card().sessionKept).toBe(true);
    expect(x.card().fixing).toBeUndefined(); expect(x.card().doneWord).toBeUndefined();
    expect(x.events()).toContain("workflow.started: Done goes on, as it was said before: Merge");
    expect(x.events().at(-1)).toContain("task.done");
  });
  it("is the operator's again after a redo, a move to the backlog, or when its session gives up", async () => {
    for (const a of [{ type: "task.redo", id: "t1", comment: "also rename it" }, { type: "task.move", id: "t1", to: "backlog" }]) {
      const x = await failed();
      await x.act(a);
      expect(x.card().doneWord).toBeUndefined(); expect(x.card().fixing).toBeUndefined();
    }
    const x = await failed();
    await x.act({ type: "report.gave-up", id: "t1", reason: "no" }, x.cap());
    expect(x.card().doneWord).toBeUndefined();
  });
});

describe("a conflict that comes after the report", () => {
  /** The base changes the file the task changed. */
  const baseMoves = (x: ReturnType<typeof setup>) => { writeFileSync(join(x.root, "f"), "base"); x.git(x.root, "add", "-A"); x.git(x.root, "commit", "-qm", "someone else"); };
  const merged = (x: ReturnType<typeof setup>, wt: string) => x.git(wt, "merge", "-q", "-s", "ours", "develop");

  it("is refused at the local gate when it is there already", async () => {
    const x = setup(PRE); await x.work(); baseMoves(x);
    await expect(x.report()).rejects.toThrow("It conflicts with develop in: f. Merge the base into your branch (git merge develop)");
  });
  it("found before the first step goes to the session with the files, and nothing runs", async () => {
    const x = setup(PRE.replace("echo push >> ../pushed", "while [ ! -f ../go ]; do sleep 0.02; done; echo push >> ../pushed")); touch(x, "green"); touch(x, "go");
    const wt = await x.work(); await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    baseMoves(x);
    await x.act({ type: "task.done", id: "t1" });
    await x.sentBack();
    expect(x.card().fixing).toMatchObject({ phase: "done", step: "Merge", files: ["f"] });
    expect(x.card().fixing!.reason).toContain("It conflicts with develop in: f. Merge the base into your branch");
    expect(existsSync(join(x.dir, "merged"))).toBe(false);
    merged(x, wt); touch(x, "mergeable");
    await x.report();
    await x.until(() => x.card().stage === "done");
  });
  it("found after a step failed is named with the failure", async () => {
    const x = setup("pre-done:\n  - name: CI\n    run: while [ ! -f ../go ]; do sleep 0.02; done; echo no checks reported; exit 1\n");
    await x.work(); await x.report();
    await x.until(() => x.card().finishing?.steps[0].state === "running");
    baseMoves(x); touch(x, "go");
    await x.sentBack();
    expect(x.card().fixing).toMatchObject({ step: "CI", files: ["f"] });
    expect(x.card().fixing!.reason).toContain("exit 1: no checks reported. It conflicts with develop in: f.");
  });
  it("under work that waits for the operator sends it back to its session", async () => {
    const x = setup(PRE); touch(x, "green"); const wt = await x.work(); await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    await x.w.planner.checkConflicts();
    expect(x.card().waiting?.kind).toBe("finished");
    baseMoves(x);
    await x.w.planner.checkConflicts();
    expect(x.card()).toMatchObject({ column: "progress", fixing: { phase: "review", step: "it conflicts with develop now", files: ["f"], n: 1 } });
    expect(x.card().finished).toBeUndefined();
    expect(x.card().messages.at(-1)!.text).toContain("t1 was waiting for the operator, and then: it conflicts with develop now.");
    merged(x, wt);
    await x.report();
    await x.until(() => x.card().waiting?.kind === "finished");
    expect(x.card().fixing).toBeUndefined();
  });
  it("is found for every card that waits, also when their sessions are closed", async () => {
    const x = setup(PRE); touch(x, "green");
    for (const id of ["t1", "t2", "t3"]) { await x.work(id); await x.report(id); }
    for (const id of ["t1", "t2", "t3"]) await x.until(() => x.card(id).waiting?.kind === "finished");
    // One reported from Planning, before a plan of its was accepted: it waits all the same.
    await x.act({ type: "task.redo", id: "t3" }); await x.act({ type: "report.plan-ready", id: "t3", note: "a plan" }, x.cap("t3")); await x.report("t3");
    await x.until(() => x.card("t3").waiting?.kind === "finished");
    expect(x.card("t3").stage).toBe("planning");
    for (const id of ["t1", "t2", "t3"]) x.s.activity[taskPaneKey("alpha", id)] = "ended";
    baseMoves(x);
    await x.w.planner.checkConflicts();
    expect(["t1", "t2", "t3"].map((id) => x.card(id).fixing?.phase)).toEqual(["review", "review", "review"]);
    await x.until(() => ["t1", "t2", "t3"].every((id) => x.s.calls.some((c) => c.startsWith(`resume ${id}`))));
  });
  it("is looked for again when a Done went through", async () => {
    const x = setup("done:\n  - name: Merge\n    run: git -C \"$ROOT\" merge -q \"$SQUADRANT_BRANCH\"\n".replace("$ROOT", "../p"));
    await x.work("t1"); await x.report("t1");
    const wt2 = join(x.dir, "t2");
    await x.work("t2"); writeFileSync(join(wt2, "f"), "another"); x.git(wt2, "add", "-A"); x.git(wt2, "commit", "-qm", "same file");
    // Both change `f`; neither conflicts with the base until the other one is in.
    x.git(wt2, "reset", "-q", "--hard", "HEAD~1"); x.git(wt2, "rm", "-q", "f"); writeFileSync(join(wt2, "f"), "another"); x.git(wt2, "add", "-A"); x.git(wt2, "commit", "-qm", "work 2");
    await x.report("t2");
    expect(x.card("t2").waiting?.kind).toBe("finished");
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card("t1").stage === "done");
    await x.until(() => !!x.card("t2").fixing);
    expect(x.card("t2").fixing).toMatchObject({ phase: "review", files: ["f"] });
  });
});

describe("asking about Done", () => {
  it("happens once per project, when the commander is there", async () => {
    const x = setup();
    await x.tick(61_000);
    expect(existsSync(x.file)).toBe(false);
    x.s.activity["captain:alpha"] = "idle";
    await x.tick(61_000); await x.tick(61_000);
    expect(x.s.commander.filter((m) => m.includes("What should run before you are asked to review a task here, and what when you mark it done?"))).toHaveLength(1);
    expect(readFileSync(x.file, "utf-8")).toContain("workflow: ignore");
    expect(readFileSync(join(x.dir, "docs/README.md"), "utf-8")).toContain("## Before review, and Done");
  });
  it("leaves the guide beside the files, also when nobody is asked, and keeps it current", async () => {
    const x = setup(HANG), guide = join(x.dir, "docs/README.md");
    mkdirSync(join(x.dir, "docs"), { recursive: true }); writeFileSync(guide, "an older one");
    await x.tick();
    expect(readFileSync(guide, "utf-8")).toContain("### Test your file");
  });
  it("does not happen where a file is there already", async () => {
    const x = setup(HANG); x.s.activity["captain:alpha"] = "idle";
    await x.tick(61_000);
    expect(x.s.commander).toEqual([]);
  });
});

describe("the history says if a step said no or broke (t81)", () => {
  const facts = (x: ReturnType<typeof setup>, kind: string) => x.w.planner.events("alpha", { task: "t1" }).filter((e) => e.kind === kind).map(({ step, broke, said }) => ({ ...(step ? { step } : {}), ...(broke ? { broke } : {}), ...(said ? { said } : {}) }));
  it("a step that said no, sent back three times and then stopped", async () => {
    const x = setup("pre-done:\n  - name: Lint\n    run: echo 2 rules broken; exit 1\n"); await x.work(); await x.report();
    await x.stuck();
    const no = { step: "Lint", said: ["Lint: 2 rules broken"] };
    expect(facts(x, "workflow.sent-back")).toEqual([no, no, no]);
    expect(facts(x, "workflow.failed")).toEqual([no]);
  });
  it("a step that ran out of time", async () => {
    const x = setup("pre-done:\n  - name: Wait for CI\n    run: sleep 30\n    timeout: 1s\n"); await x.work(); await x.report();
    await x.sentBack();
    expect(facts(x, "workflow.sent-back")).toEqual([{ step: "Wait for CI", broke: "not done after 1 s" }]);
  });
  it("GitHub that did not answer before the first step", async () => {
    const x = setup("pre-done:\n  - name: Push\n    run: \"true\"\n"); await x.work();
    x.s.prBroke = "GitHub could not say how the pull request stands (bad token)";
    await x.report(); await x.sentBack();
    expect(facts(x, "workflow.sent-back")).toEqual([{ step: "Push", broke: "GitHub could not say how the pull request stands (bad token)" }]);
  });
  it("commits nobody checked, and a conflict, are refusals", async () => {
    const x = setup("pre-done:\n  - name: Push\n    run: \"true\"\n"); await x.work();
    writeFileSync(join(x.root, "f"), "base"); x.git(x.root, "add", "-A");
    await x.report();
    x.git(x.root, "commit", "-qm", "someone else");
    await x.until(() => facts(x, "workflow.sent-back").length === 1);
    expect(facts(x, "workflow.sent-back")).toEqual([{ step: "Push", said: ["It conflicts with develop"] }]);
  });
  it("a step that ran out of time broke, also when the base conflicts by then", async () => {
    const x = setup();
    x.workflow(`pre-done:\n  - name: Wait for CI\n    run: touch ${x.dir}/began; sleep 30\n    timeout: 1s\n`);
    await x.work(); await x.report(); await x.until(() => existsSync(join(x.dir, "began")));
    writeFileSync(join(x.root, "f"), "base"); x.git(x.root, "add", "-A"); x.git(x.root, "commit", "-qm", "someone else");
    await x.sentBack();
    expect(facts(x, "workflow.sent-back")).toEqual([{ step: "Wait for CI", broke: "not done after 1 s", said: ["It conflicts with develop"] }]);
  });
  it("a report the gate refused", async () => {
    const x = setup(HANG); await x.work();
    await expect(x.act({ type: "report.finished", id: "t1", note: "n" }, x.cap())).rejects.toThrow("No live check");
    expect(facts(x, "report.refused")).toEqual([{ said: ["No live check", "No text for the pull request"] }]);
  });
  it("a card that is parked while it stands at a stopped step names the step", async () => {
    const x = setup("pre-done:\n  - name: Lint\n    run: exit 1\n"); await x.work(); await x.report(); await x.stuck();
    await x.act({ type: "task.park", id: "t1", reason: "it stopped" });
    expect(facts(x, "task.parked")).toEqual([{ step: "Lint" }]);
  });
});

// t58: from a fault to a merged fix, tick by tick, with nobody typing. Real: the repository, the records, the door, the
// gate, the project's steps. Played: the sessions, what the reviewer says, and GitHub.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFaults, createHeals, standOf } from "@squadrant/patrol";
import type { FaultEntry } from "@squadrant/shared";
import { taskPaneKey } from "../runtime.js";
import { setup } from "./run-world.js";

const HOUR = 3_600_000;
const SAFE = '{"taskReview":{"by":"x","card":"c","notes":"n","earlier":[],"found":[],"safe":true}}';
const yaml = (review: string) => `base: develop\npre-done:\n  - name: Review\n    run: ${JSON.stringify(`echo '${review}'`)}\n    review: true\ndone:\n  - name: Merge\n    run: git -C ../p merge -q --no-ff -m merge "$SQUADRANT_BRANCH"\n`;

function world(o: { review?: string; sessions?: number } = {}) {
  const x = setup({ sessions: o.sessions ?? 3 });
  x.git(x.root, "config", "user.name", "t"); x.git(x.root, "config", "user.email", "t@example.invalid");
  const put = (dir: string, file: string, text: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };
  put(x.root, "package.json", '{"name":"squadrant"}');
  put(x.root, "packages/core/src/gate.ts", "x\n"); put(x.root, "packages/web/src/render.ts", "x\n");
  put(x.root, ".squadrant/verify.json", '{"steps":[{"name":"t","run":"true"}]}'); put(x.root, ".gitignore", ".squadrant/evidence\n");
  x.git(x.root, "add", "-A"); x.git(x.root, "commit", "-qm", "source");
  x.yaml(yaml(o.review ?? SAFE));
  Object.assign(x.config.projects, { "blue-shop": { path: "/nowhere", captainName: "b" } });
  const state = join(x.dir, "state");
  const faults = createFaults(state), heals = createHeals(state);
  const fault = (over: Partial<FaultEntry> = {}) => faults.add({ at: x.s.now, area: "hooks", what: "the stop hook of blue-shop failed", first: true, ...over }).id;
  const cards = () => x.w.planner.board().tasks.filter((t) => t.fault);
  const cardOf = (f: string) => cards().filter((t) => t.fault!.id === f).at(-1);
  const started = async (f: string) => { await x.until(() => !!cardOf(f), `a healer for ${f}`); const id = cardOf(f)!.id; await x.up(id, false); return id; };
  const by = (id: string) => ({ role: "captain", via: "cli", task: id });
  const cause = (id: string, over: object = {}) => x.w.planner.heal.cause("alpha", by(id), { fault: x.card(id).fault!.id, is: "found", title: "readPayload has no check", text: "What happens, how to reproduce it, packages/web/src/render.ts:1.", ...over });
  const plan = (id: string, over: object = { safe: "one line and a test" }) => x.act({ type: "report.plan-ready", id, note: "add the check", ...over }, x.cap(id));
  const build = (id: string, file = "packages/web/src/render.ts", text = "fixed\n") => { put(join(x.dir, id), file, text); x.git(join(x.dir, id), "add", "-A"); x.git(join(x.dir, id), "commit", "-qm", "fix: the check"); };
  /** What `squadrant verify` leaves. */
  const evidence = (id: string) => { const wt = join(x.dir, id); put(wt, `.squadrant/evidence/${x.git(wt, "rev-parse", "HEAD")}.json`, '{"green":true}'); };
  /** The whole way of a safe fix. */
  const fix = async (id: string, file?: string) => { await cause(id); await plan(id); await x.until(() => x.card(id).stage === "progress", "the acceptance"); build(id, file); evidence(id); await x.report(id); };
  const merged = (id: string) => x.git(x.root, "log", "--format=%s%n%P", "develop").includes(x.git(join(x.dir, id), "rev-parse", "HEAD"));
  const events = () => x.events().filter((e) => e.by.role === "operator");
  return { ...x, state, faults, heals, fault, cards, cardOf, started, by, cause, plan, build, evidence, fix, merged, events, put };
}
export { world as healWorld };

describe("a fault that is safe to fix", () => {
  it("goes from fault to merge on Manual with no word typed, and the report names it", async () => {
    const x = world();
    const f = x.fault();
    const id = await x.started(f);
    // The branch name comes from the title and is public.
    expect(x.card(id).title).toBe(`Fault ${f}: hooks`);
    expect(x.card(id).text).toContain("the stop hook of blue-shop failed");
    await x.fix(id);
    await x.until(() => x.card(id).stage === "done", "the merge");
    expect(x.merged(id)).toBe(true);
    expect(x.events()).toEqual([]);
    expect(x.w.planner.events("alpha").filter((e) => e.task === id && ["plan.accepted", "task.done"].includes(e.kind)).map((e) => e.by.via)).toEqual(["patrol", "patrol"]);
    // Nothing was asked of the operator on the way.
    expect(x.s.operator).toEqual([]);
    expect(x.s.issues[0]).toMatch(/^create \[patrol\] readPayload has no check\n[\s\S]*fault `f-/);
    expect(x.s.issues.join()).not.toContain("blue-shop");
    await x.until(() => !!x.heals.get(f)!.merged, "the look where it is");
    await x.tick(61_000); await x.tick(61_000);
    expect(x.s.issues.at(-1)).toMatch(/^close https:\/\/github\.com\/o\/r\/issues\/100 Fixed and merged/);
    const report = readFileSync(join(x.dir, "patrol", "2026-12-23.md"), "utf-8");
    expect(report).toMatch(/## Fixed\n\n- \*\*the stop hook of blue-shop failed/);
    expect(report).toContain("Undo: revert the merge of");
    expect(x.heals.get(f)).toMatchObject({ step: "merged", task: id, cause: { is: "found" }, attempts: 1 });
  });

  it("is healed when the build with the fix runs here and the fault stayed away for a day", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.fix(id);
    await x.until(() => !!x.heals.get(f)!.merged);
    await x.tick(301_000); await x.tick();
    expect(x.heals.get(f)!.here).toBeUndefined();
    // It happened again, but this machine does not have the fix yet: only counted.
    x.fault();
    await x.tick(301_000); await x.tick();
    expect(x.heals.get(f)).toMatchObject({ step: "merged" });
    x.s.running = x.git(x.root, "rev-parse", "develop");
    await x.until(() => !!x.heals.get(f)!.here);
    await x.tick(23 * HOUR);
    expect(x.heals.get(f)!.healed).toBeUndefined();
    await x.tick(HOUR); await x.until(() => !!x.heals.get(f)!.healed);
  });

  it("a build that was taken back takes the fix with it: the fault may come again, and it waits for the next build", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.fix(id);
    await x.until(() => x.card(id).stage === "done");
    const before = x.s.running, fixed = x.git(x.root, "rev-parse", "develop");
    x.s.running = fixed;
    await x.until(() => !!x.heals.get(f)!.here);
    x.s.running = before ?? x.git(x.root, "rev-parse", "develop~1");
    x.s.now += 1000; x.fault();
    await x.tick(301_000); await x.until(() => !x.heals.get(f)!.here, "the fix gone with its build");
    expect(x.heals.get(f)).toMatchObject({ step: "merged", merged: { sha: expect.any(String) } });
    expect(x.heals.get(f)!.back).toBeUndefined();
    x.s.running = fixed;
    await x.tick(301_000); await x.until(() => !!x.heals.get(f)!.here, "the fix here again");
  });

  it("going back by hand after it was healed: the fault that returns is not called a fix that did not hold", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.fix(id);
    await x.until(() => x.card(id).stage === "done");
    x.s.running = x.git(x.root, "rev-parse", "develop");
    await x.until(() => !!x.heals.get(f)!.here);
    await x.tick(24 * HOUR); await x.until(() => !!x.heals.get(f)!.healed);
    x.s.running = x.git(x.root, "rev-parse", "develop~1");
    x.s.now += 1000; x.fault();
    await x.tick(301_000); await x.until(() => !x.heals.get(f)!.here, "the fix gone with its build");
    expect(x.heals.get(f)).toMatchObject({ step: "merged" });
    expect(x.heals.get(f)!.healed).toBeUndefined();
    expect(x.card(id).stage).toBe("done");
    expect(x.s.issues.some((i) => i.startsWith("reopen "))).toBe(false);
  });

  it("that comes back with the fix in place opens the ticket and the card again and waits: no third try", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.fix(id);
    await x.until(() => x.card(id).stage === "done");
    x.s.running = x.git(x.root, "rev-parse", "develop");
    await x.until(() => !!x.heals.get(f)!.here);
    x.s.now += 1000; x.fault();
    await x.until(() => x.card(id).column === "waiting", "the card open again");
    expect(x.card(id).waiting!.text).toContain("The fault is back");
    await x.until(() => x.s.issues.some((i) => i.startsWith("reopen ")), "the ticket open again");
    await x.tick(61_000);
    expect(x.cards()).toHaveLength(1);
    expect(x.heals.get(f)).toMatchObject({ waits: { kind: "back" } });
    expect(x.s.operator.join()).toContain("The fault is back");
  });
});

describe("a fault that somebody else goes on with, or that was healed", () => {
  it("comes back after it was healed: open again, and the operator's", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.fix(id);
    await x.until(() => x.card(id).stage === "done");
    x.s.running = x.git(x.root, "rev-parse", "develop");
    await x.until(() => !!x.heals.get(f)!.here);
    await x.tick(25 * HOUR); await x.until(() => !!x.heals.get(f)!.healed);
    await x.tick(48 * HOUR); x.fault();
    await x.until(() => x.card(id).column === "waiting", "the card open again");
    await x.tick();
    expect(x.heals.get(f)).toMatchObject({ waits: { kind: "back" } });
    expect(x.heals.get(f)!.healed).toBeUndefined();
  });
  it("is not joined to a card in the backlog that nobody works on: the healer goes on with its own", async () => {
    const x = world();
    await x.act({ type: "task.create", title: "The hooks", difficulty: "hard", why: "x" });
    const f = x.fault(), id = await x.started(f);
    await expect(x.w.planner.heal.same("alpha", x.by(id), { fault: f, as: "t1" })).rejects.toThrow(/t1 is in the backlog and nobody works on it/);
    expect(x.card(id).stage).toBe("planning");
    expect(x.heals.get(f)!.end).toBeUndefined();
    expect(x.card("t1").text).not.toContain(f);
  });
  it("gets a healer after all when the card it was joined to goes back to the backlog", async () => {
    const x = world();
    await x.act({ type: "task.create", title: "The hooks", difficulty: "hard", why: "x" });
    await x.act({ type: "task.start", id: "t1" }); await x.up("t1");
    const f = x.fault(), id = await x.started(f);
    await x.w.planner.heal.same("alpha", x.by(id), { fault: f, as: "t1" });
    await x.tick(301_000); await x.tick();
    expect(x.cards()).toHaveLength(1);
    await x.act({ type: "task.move", id: "t1", to: "backlog" });
    await x.until(() => x.card("t1").stage === "backlog", "the card put back");
    await x.until(() => x.cards().length === 2, "a healer after all");
    expect(x.heals.get(f)!.end).toBeUndefined();
  });
  it("gets a healer after all when the card it was joined to is dropped, or ended and it happens again", async () => {
    for (const end of ["task.drop", "task.done"]) {
      const x = world();
      await x.act({ type: "task.create", title: "The hooks", difficulty: "hard", why: "x" });
      await x.act({ type: "task.start", id: "t1" }); await x.up("t1");
      const f = x.fault(), id = await x.started(f);
      await x.w.planner.heal.same("alpha", x.by(id), { fault: f, as: "t1" });
      await x.tick(301_000); await x.tick();
      expect(x.cards()).toHaveLength(1);
      await x.act({ type: end, id: "t1", ...(end === "task.done" ? { noWorkflow: true } : {}) });
      if (end === "task.done") { await x.tick(301_000); await x.tick(6000); expect(x.cards()).toHaveLength(1); x.s.now += 1000; x.fault(); }
      await x.until(() => x.cards().length === 2, `a healer after ${end}`);
    }
  });
  it("one ticket GitHub refuses does not hold the news of another", async () => {
    const x = world();
    const a = await x.started(x.fault()); await x.fix(a); x.s.refuses = "issues/100"; await x.until(() => x.card(a).stage === "done");
    const b = await x.started(x.fault({ what: "another" })); await x.fix(b, "packages/web/src/shell.ts"); await x.until(() => x.card(b).stage === "done");
    await x.until(() => x.s.issues.filter((i) => i.startsWith("close ")).length === 1, "the other ticket closed");
    expect(x.s.issues.at(-1)).not.toContain("issues/100");
  });
});

describe("a healer that hangs", () => {
  it("holds the place while a session is lost or a dialog is open, and frees it when the rules for hanging cards gave up", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    const second = x.fault({ what: "another one" });
    x.s.activity[taskPaneKey("alpha", id)] = "waiting"; // a dialog
    await x.tick(6000); await x.tick(6000);
    expect(x.card(id).waiting?.kind).toBe("dialog");
    expect(x.cardOf(second)).toBeUndefined();
    expect(x.heals.get(f)!.waits).toBeUndefined();
    // No script answers a dialog: the card is parked, on Manual too.
    for (let i = 0; i < 4; i++) await x.tick(4 * 60_000);
    await x.w.planner.patrolFindings([{ project: "alpha", task: id, cause: "dialog", says: "a dialog is open", since: 0 }]);
    expect(x.card(id)).toMatchObject({ column: "waiting", parked: { reason: expect.stringMatching(/its healer hangs: a dialog is open/) } });
    await x.until(() => !!x.cardOf(second), "the next healer");
  });
  it("whose session the operator closed is parked and frees the place", async () => {
    const x = world();
    const id = await x.started(x.fault());
    await x.act({ type: "task.close-session", id });
    x.s.activity[taskPaneKey("alpha", id)] = "ended";
    expect(x.card(id).parked?.reason).toBe("its session was closed by hand");
    await x.started(x.fault({ what: "another one" }));
  });
});

describe("a Done of Patrol's that fails", () => {
  it("is told to its healer three times; the fourth time in a row the operator decides, and no second attempt begins", async () => {
    const x = world();
    x.yaml(yaml(SAFE).replace(/run: git .*\n$/, "run: echo no merge today; exit 1\n"));
    const id = await x.started(x.fault());
    await x.fix(id);
    for (let i = 1; i <= 3; i++) { await x.until(() => x.card(id).fixing?.n === i && !x.card(id).finished, `failure ${i}`); await x.report(id); }
    await x.until(() => x.card(id).waiting?.kind === "workflow", "the fourth");
    await x.tick(); await x.tick();
    expect(x.card(id)).toMatchObject({ fault: { attempt: 1 }, waiting: { kind: "workflow" } });
    expect(x.heals.get(x.card(id).fault!.id)!.waits!.kind).toBe("other");
    expect(x.s.operator.length).toBeGreaterThan(0);
  }, 20_000);
  it("cut off by a daemon that stopped is the operator's: it may have merged", async () => {
    const x = world();
    x.yaml(yaml(SAFE).replace(/run: git .*\n$/, "run: sleep 30\n"));
    const id = await x.started(x.fault());
    await x.fix(id);
    await x.until(() => x.card(id).finishing?.phase === undefined && x.card(id).finishing?.steps[0].state === "running", "the merge under way");
    x.w.planner.stop();
    x.w.planner = x.make(); x.w.planner.boot();
    await x.tick(); await x.tick(601_000); await x.tick();
    expect(x.card(id)).toMatchObject({ fault: { attempt: 1 }, waiting: { kind: "workflow" } });
    expect(x.card(id).messages.some((m) => /another way/.test(m.text))).toBe(false);
  }, 20_000);
});

describe("what the report says was fixed", () => {
  const again = (x: ReturnType<typeof world>, id: string, note: string) => x.act({ type: "report.finished", id, note, noLiveCheck: "a test", prText: join(x.dir, "pr.md") }, x.cap(id));
  const failsUntil = (x: ReturnType<typeof world>) => x.yaml(yaml(SAFE).replace("pre-done:\n", `pre-done:\n  - name: Tests\n    run: test -f ${join(x.dir, "ok")}\n`));

  it("is the note of the first finished report, not of the retry after a step said no", async () => {
    const x = world();
    failsUntil(x);
    const f = x.fault(), id = await x.started(f);
    await x.fix(id);
    await x.until(() => x.card(id).fixing?.n === 1 && !x.card(id).finished, "the failure");
    x.put(x.dir, "ok", "");
    await again(x, id, "No change since the last report; the review can run now.");
    await x.until(() => !!x.heals.get(f)!.merged, "the merge");
    expect(x.heals.get(f)!.merged!.fix).toBe(`built ${id}.`);
  }, 20_000);

  it("is the note of the second attempt when the first one did not work", async () => {
    const x = world();
    failsUntil(x);
    const f = x.fault(), id = await x.started(f);
    await x.fix(id);
    await x.until(() => x.card(id).fixing?.n === 1 && !x.card(id).finished, "the failure");
    await x.act({ type: "report.gave-up", id, reason: "it cannot be done so" }, x.cap(id));
    await x.until(() => x.card(id).fault!.attempt === 2, "the second attempt");
    x.put(x.dir, "ok", "");
    await again(x, id, "Fixed another way.");
    await x.until(() => !!x.heals.get(f)!.merged, "the merge");
    expect(x.heals.get(f)!.merged!.fix).toBe("Fixed another way.");
  }, 20_000);
});

describe("what counts as merged", () => {
  it("not a card the operator ended without its workflow: no ticket is closed for it", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.fix(id, "packages/core/src/gate.ts");
    await x.until(() => x.card(id).waiting?.kind === "finished");
    await x.act({ type: "task.done", id, noWorkflow: true });
    await x.until(() => !!x.heals.get(f)!.end, "the end");
    expect(x.heals.get(f)).toMatchObject({ end: { is: "dropped", text: expect.stringContaining("not known to be merged") } });
    await x.tick(61_000); await x.tick();
    expect(x.s.issues.filter((i) => i.startsWith("close "))).toEqual([]);
  });
  it("a fix merged after the last report of its day is written into that day", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.tick(31_000); // the report of today is written, without the fix
    await x.fix(id);
    x.s.now = new Date(2026, 11, 23, 23, 59, 40).getTime();
    for (let i = 0; i < 1000 && !x.heals.get(f)!.merged; i++) await x.tick(1);
    expect(x.heals.get(f)!.merged).toBeDefined();
    const file = join(x.dir, "patrol", "2026-12-23.md");
    const { utimesSync } = await import("node:fs"); utimesSync(file, new Date(2026, 11, 23, 23, 59, 30), new Date(2026, 11, 23, 23, 59, 30));
    x.s.now = new Date(2026, 11, 24, 0, 0, 20).getTime(); await x.tick(); await x.tick(31_000);
    expect(readFileSync(file, "utf-8")).toMatch(/# Patrol, 2026-12-23[\s\S]*## Fixed/);
  });
  it("a joined card that is done on a day without news leaves no file for it, and holds up no other report", async () => {
    const x = world();
    await x.act({ type: "task.create", title: "The hooks", difficulty: "hard", why: "x" });
    await x.act({ type: "task.start", id: "t1" }); await x.up("t1");
    const f = x.fault(), id = await x.started(f);
    await x.w.planner.heal.same("alpha", x.by(id), { fault: f, as: "t1" });
    x.s.now += 24 * HOUR; await x.tick(); // the 24th: only the joined card ends
    const wt = join(x.dir, "t1"); x.put(wt, `.squadrant/evidence/${x.git(wt, "rev-parse", "HEAD")}.json`, '{"green":true}');
    await x.report("t1"); await x.until(() => x.card("t1").waiting?.kind === "finished");
    await x.act({ type: "task.done", id: "t1" }); await x.until(() => x.card("t1").stage === "done");
    await x.tick(301_000); await x.until(() => !!x.heals.get(f)!.merged, "the end of the joined card");
    expect(existsSync(join(x.dir, "patrol", "2026-12-24.md"))).toBe(false);
    // Only the report of the 25th has a section for this.
    x.s.now += 24 * HOUR; x.faults.repaired(x.fault({ what: "another one" }), "reopened it", x.s.now);
    await x.tick(31_000); await x.tick(31_000);
    expect(readFileSync(join(x.dir, "patrol", "2026-12-25.md"), "utf-8")).toContain("another one");
  });
  it("the morning message tells what came after the last one, however long ago that was", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    x.s.now = new Date(2026, 11, 24, 8, 31).getTime(); await x.tick(); // the first message
    await x.fix(id); await x.until(() => !!x.heals.get(f)!.merged);
    x.s.now = new Date(2026, 11, 26, 11).getTime(); await x.tick();
    expect(x.s.morning.at(-1)).toMatch(/Fixed by Patrol:/);
  });
});

describe("what waits for the operator", () => {
  it("the same fix in the permission gate: finished, reviewed, not merged", async () => {
    const x = world();
    const id = await x.started(x.fault());
    await x.fix(id, "packages/core/src/gate.ts");
    await x.until(() => x.card(id).column === "waiting" && !x.card(id).finishing, "the wait");
    await x.tick(); await x.tick();
    expect(x.card(id)).toMatchObject({ stage: "progress", waiting: { kind: "finished", text: expect.stringMatching(/rule 2.*gate\.ts/) } });
    expect(x.merged(id)).toBe(false);
    expect(x.s.operator.filter((t) => t.includes("rule 2"))).toHaveLength(1);
    // The operator ends it like any card.
    await x.act({ type: "task.done", id });
    await x.until(() => x.card(id).stage === "done");
    expect(x.merged(id)).toBe(true);
  });
  it("a plan its healer calls dangerous", async () => {
    const x = world();
    const id = await x.started(x.fault());
    await x.cause(id); await x.plan(id, { danger: "rule 2: who may approve" });
    for (let i = 0; i < 3; i++) await x.tick();
    expect(x.card(id)).toMatchObject({ stage: "planning", column: "waiting", waiting: { kind: "plan" } });
    expect(x.s.operator.join()).toContain("dangerous, rule 2: who may approve");
  });
  it("a fix the reviewer does not call safe", async () => {
    const x = world({ review: '{"taskReview":{"by":"x","card":"c","notes":"n","earlier":[],"found":[],"safe":false,"unsafe":"rule 5: it changes a default"}}' });
    const id = await x.started(x.fault());
    await x.fix(id);
    await x.until(() => x.card(id).waiting?.kind === "finished", "the wait");
    await x.tick();
    expect(x.card(id).waiting!.text).toContain("rule 5: it changes a default");
    expect(x.merged(id)).toBe(false);
  });
  it("a fault without a cause: a ticket that says so, and nothing changed", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.cause(id, { is: "not-found", title: "not reproduced in 40 tries", text: "Seen and tried: …" });
    for (let i = 0; i < 3; i++) await x.tick();
    expect(x.s.issues).toEqual([expect.stringMatching(/^create \[patrol\] not reproduced[\s\S]*The cause was not found, and nothing was changed/)]);
    expect(x.card(id)).toMatchObject({ column: "waiting", waiting: { kind: "parked", text: "Cause not found: not reproduced in 40 tries" } });
    expect(x.heals.get(f)).toMatchObject({ waits: { kind: "no-cause" } });
    expect(x.git(join(x.dir, id), "rev-list", "--count", "develop..HEAD")).toBe("0");
    expect(x.s.operator).toHaveLength(1);
    // It reported all there is: its session is not asked for more.
    x.w.planner.stopped("alpha", { task: id, waits: false, at: x.s.now }); x.s.activity[taskPaneKey("alpha", id)] = "idle";
    await x.tick(61_000); await x.tick(61_000);
    expect(x.w.planner.events("alpha").filter((e) => e.kind === "report.asked-for")).toEqual([]);
    // One that waits is not at work: the next fault gets its healer.
    await x.started(x.fault({ what: "another one" }));
  });
});

describe("what a healer reports", () => {
  it("nothing private gets into a ticket", async () => {
    const x = world();
    const id = await x.started(x.fault());
    const home = ["/Users", "somebodyelse", "x"].join("/");
    await expect(x.cause(id, { text: `seen in blue-shop at ${home}` })).rejects.toThrow(/a home folder[\s\S]*the name of another project \(blue-shop\)[\s\S]*Nothing was published/);
    expect(x.s.issues).toEqual([]);
    expect(x.card(id).fault!.cause).toBeUndefined();
  });
  it("nor into a push: the gate names it, and no step runs", async () => {
    const x = world();
    const id = await x.started(x.fault());
    await x.cause(id); await x.plan(id);
    await x.until(() => x.card(id).stage === "progress");
    x.build(id, "packages/web/src/render.ts", "// as in blue-shop\n"); x.evidence(id);
    await expect(x.report(id)).rejects.toThrow(/Something private is in the commits/);
    expect(x.card(id).finishing).toBeUndefined();
  });
  it("nor what a review left open into the text of the pull request, which the gate never saw (t87)", async () => {
    const x = world();
    const says = (o: object) => { put("answer", `${JSON.stringify({ taskReview: { by: "x", card: "c", notes: "n", earlier: [], found: [], safe: true, ...o } })}\n`); };
    const put = (file: string, text: string) => writeFileSync(join(x.dir, file), text);
    x.yaml(`base: develop\npre-done:\n  - name: Review\n    run: cat ../answer\n    review: true\n  - name: Push\n    run: cat "$SQUADRANT_PR_BODY" > ../pushed\n`);
    const id = await x.started(x.fault());
    const found = ["seen in Blue-Shop too", "ada@corp.io is told twice", "it is slow"].map((what) => ({ level: "bug", where: "a.ts:1", what }));
    says({ found });
    await x.fix(id);
    for (let i = 0; i < 3; i++) {
      await x.until(() => !!x.card(id).fixing && !x.card(id).finishing, "the findings");
      says({ earlier: found.map((_, n) => ({ id: `F${n + 1}`, state: "open", says: "still there" })) });
      await x.report(id);
    }
    await x.until(() => existsSync(join(x.dir, "pushed")) && !x.card(id).finishing, "the push");
    expect(readFileSync(join(x.dir, "pushed"), "utf-8")).toMatch(/## Known and left open\n\n[^\n]*\n\n- a\.ts:1: it is slow\n- 2 more, not described here\n$/);
  });
  it("only from the healer of that fault, and not by a session that says so", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.act({ type: "task.create", title: "other", difficulty: "hard", why: "x", start: true });
    const other = x.w.planner.board().tasks.find((t) => t.title === "other")!.id;
    const say = (by: object) => x.w.planner.heal.cause("alpha", by, { fault: f, is: "no-fault", title: "t", text: "t" });
    await expect(say(x.by(other))).rejects.toThrow(/only the healer/);
    await expect(say({ role: "operator", via: "cli" })).rejects.toThrow(/only the healer/);
    await expect(say({ role: "daemon", via: "patrol", task: id })).rejects.toThrow(/only the healer/);
  });
  it("a ticket GitHub did not make is no cause yet, and the second try makes one", async () => {
    const x = world();
    const id = await x.started(x.fault());
    x.s.issueFails = "HTTP 502";
    await expect(x.cause(id)).rejects.toThrow("HTTP 502");
    expect(x.card(id).fault!.cause).toBeUndefined();
    x.s.issueFails = undefined;
    await x.cause(id);
    expect(x.s.issues).toHaveLength(1);
  });
  it("no fault: the card ends, no ticket, and the shape starts no healer again", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.cause(id, { is: "no-fault", title: "it is meant so", text: "why" });
    expect(x.card(id).stage).toBe("dropped");
    expect(x.s.issues).toEqual([]);
    for (let i = 0; i < 5; i++) x.fault();
    await x.tick(HOUR); await x.tick(6000);
    expect(x.cards()).toHaveLength(1);
  });
  it("fixed already: only with a commit that is in the base and not in the build that runs here", async () => {
    const x = world();
    const old = x.git(x.root, "rev-parse", "develop");
    x.git(x.root, "commit", "-q", "--allow-empty", "-m", "the fix of somebody");
    const sha = x.git(x.root, "rev-parse", "develop");
    const f = x.fault(), id = await x.started(f);
    const say = (commit?: string) => x.cause(id, { is: "fixed-already", title: "fixed", text: "t", ...(commit ? { commit } : {}) });
    await expect(say()).rejects.toThrow(/--commit/);
    await expect(say("1234567")).rejects.toThrow(/not in the base/);
    await expect(say(sha)).rejects.toThrow(/not known which build/);
    x.s.running = sha;
    await expect(say(sha)).rejects.toThrow(/has .* already/);
    x.s.running = old;
    await say(sha);
    expect(x.card(id).stage).toBe("dropped");
    x.fault(); await x.tick(301_000); await x.tick(6000);
    expect(x.cards()).toHaveLength(1); // only counted
    x.s.running = sha;
    await x.until(() => !!x.heals.get(f)!.here);
    x.s.now += 1000; x.fault();
    await x.until(() => x.cards().length === 2, "a healer after all");
  });
  it("the same as a ticket: joined and commented, never a second one; not a ticket of somebody else", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    const same = (as: string, by: object = x.by(id)) => x.w.planner.heal.same("alpha", by, { fault: f, as });
    await expect(same("https://github.com/evil/r/issues/1")).rejects.toThrow(/a ticket is one of https:\/\/github\.com\/o\/r\/issues/);
    await same("#7");
    await x.cause(id);
    expect(x.s.issues).toEqual([expect.stringMatching(/^comment https:\/\/github\.com\/o\/r\/issues\/7 /)]);
    await x.plan(id); await x.until(() => x.card(id).stage === "progress");
    x.build(id); x.evidence(id); await x.report(id);
    await x.until(() => !!x.heals.get(f)!.merged);
    await x.tick(61_000); await x.tick();
    // Not Patrol's own ticket: it gets the news and stays open.
    expect(x.s.issues.at(-1)).toMatch(/^comment .*issues\/7 Fixed and merged/);
  });
  it("the same as a card: that one is told, and the healer's card ends", async () => {
    const x = world();
    await x.act({ type: "task.create", title: "The hooks", text: "all of them", difficulty: "hard", why: "x" });
    await x.act({ type: "task.start", id: "t1" }); await x.up("t1");
    const f = x.fault(), id = await x.started(f);
    await x.w.planner.heal.same("alpha", x.by(id), { fault: f, as: "t1" });
    expect(x.card("t1").messages.at(-1)!.text).toMatch(/the same problem as your task t1/);
    expect(x.card(id).stage).toBe("dropped");
    expect(x.heals.get(f)).toMatchObject({ end: { is: "same" } });
  });
  it("a word to the commander, from a healer only", async () => {
    const x = world();
    const id = await x.started(x.fault());
    x.w.planner.heal.tell("alpha", x.by(id), "messages are being lost");
    expect(x.s.commander.at(-1)).toContain("messages are being lost");
    expect(() => x.w.planner.heal.tell("alpha", { role: "captain", task: "t99" }, "x")).toThrow(/only a healer/);
  });
});

describe("the limits", () => {
  it("one healer at work: the rest wait, and the reason is written down", async () => {
    const x = world();
    for (let i = 0; i < 3; i++) x.fault({ what: `fault number ${"abc"[i]}`, area: i === 2 ? "daemon" : "config" });
    await x.tick(6000); await x.tick(6000); await x.tick(6000);
    expect(x.cards()).toHaveLength(1);
    expect(x.cards()[0].title).toMatch(/daemon$/);
    expect(JSON.parse(readFileSync(join(x.state, "patrol", "healing.json"), "utf-8"))).toMatchObject({ atWork: 1, today: 1, why: "another healer is at work" });
  });
  it("a card the operator put back in the backlog waits for them, and is not read as being fixed (t106)", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.cause(id, { is: "not-found", title: "not reproduced in 40 tries", text: "Seen and tried: …" });
    await x.until(() => x.heals.get(f)!.waits?.kind === "no-cause");
    const stand = () => standOf(x.faults.get(f)!, x.heals.get(f));
    await x.act({ type: "task.move", id, to: "backlog" });
    await x.tick(61_000);
    expect(x.card(id).stage).toBe("backlog");
    expect(stand()).toBe("waits");
    expect(x.heals.get(f)!.waits!.text).toBe("its card is in the backlog and nobody works on it: start it again, or drop it");
    const report = readFileSync(join(x.dir, "patrol", "2026-12-23.md"), "utf-8");
    expect(report).toContain("## Waiting for you");
    expect(report).not.toContain("## At work");
    // Started again, it is being fixed again.
    await x.act({ type: "task.start", id }); await x.tick();
    expect(stand()).toBe("fixing");
  });

  it("a card the operator put aside in the backlog holds no place", async () => {
    const x = world();
    const id = await x.started(x.fault());
    await x.act({ type: "task.move", id, to: "backlog" });
    await x.started(x.fault({ what: "another one" }));
  });
  it("five a day, whatever comes of them, also when a person asks; the next day goes on", async () => {
    const x = world();
    const ids = ["a", "b", "c", "d", "e", "g"].map((c) => x.fault({ what: `fault ${c}` }));
    for (let i = 0; i < 5; i++) { await x.until(() => x.cards().length === i + 1); const id = x.cards().at(-1)!.id; await x.up(id, false); await x.cause(id, { is: "no-fault", title: "meant so", text: "t" }); }
    await x.tick(6000); await x.tick(6000);
    expect(x.cards()).toHaveLength(5);
    const left = ids.find((f) => !x.cardOf(f))!;
    expect(x.w.planner.heal.next({ role: "operator" }, left).message).toMatch(/5 healers were started today/);
    await x.tick(6000);
    expect(x.cards()).toHaveLength(5);
    x.s.now += 24 * HOUR;
    await x.until(() => x.cards().length === 6, "the healer of the next day");
  });
  it("two attempts: the first is sent back by Patrol, after the second the card waits", async () => {
    const x = world();
    const f = x.fault(), id = await x.started(f);
    await x.cause(id); await x.plan(id);
    await x.until(() => x.card(id).stage === "progress");
    await x.act({ type: "report.gave-up", id, reason: "it cannot be done so" }, x.cap(id));
    await x.tick(); await x.tick();
    expect(x.card(id)).toMatchObject({ stage: "progress", fault: { attempt: 2 } });
    expect(x.card(id).waiting).toBeUndefined();
    expect(x.s.operator).toEqual([]);
    await x.act({ type: "report.gave-up", id, reason: "nor like this" }, x.cap(id));
    await x.tick(); await x.tick();
    expect(x.card(id)).toMatchObject({ column: "waiting", waiting: { kind: "gave-up" } });
    expect(x.s.operator).toHaveLength(1);
    expect(x.heals.get(f)).toMatchObject({ attempts: 2, waits: { kind: "failed", text: "nor like this" } });
  });
  it("a blocker of a review that names the network is about the work: the second attempt, not a wait (t86)", async () => {
    const said = (o: object) => JSON.stringify({ taskReview: { by: "x", card: "c", notes: "", earlier: [], found: [], ...o } });
    const x = world({ review: said({ found: [{ level: "blocker", where: "a.ts:1", what: "API Error: 529 Overloaded is not handled" }] }) });
    const id = await x.started(x.fault());
    await x.fix(id);
    // Not mentioned again, so it stays open: three tries, then the stop, which Patrol sends back once.
    x.yaml(yaml(said({})));
    for (let n = 2; n <= 4; n++) { await x.until(() => x.card(id).rounds?.n === n - 1 && !x.card(id).finishing, `round ${n - 1}`); await x.report(id); }
    await x.until(() => x.card(id).fault?.attempt === 2, "the second attempt");
    expect(x.card(id).messages.at(-1)!.text).toMatch(/529 Overloaded is not handled/);
  });
  it("the network away is no attempt: it goes on ten minutes later", async () => {
    const x = world();
    const id = await x.started(x.fault());
    await x.cause(id); await x.plan(id);
    await x.until(() => x.card(id).stage === "progress");
    await x.act({ type: "report.gave-up", id, reason: "gh: error connecting to api.github.com" }, x.cap(id));
    await x.tick(); await x.tick(60_000);
    expect(x.card(id).waiting?.kind).toBe("gave-up");
    expect(x.s.operator).toEqual([]);
    await x.tick(10 * 60_000); await x.tick();
    expect(x.card(id)).toMatchObject({ stage: "progress", fault: { attempt: 1 } });
    expect(x.card(id).waiting).toBeUndefined();
  });
  it("words about the network are tried three times and then count: they may be about the cause", async () => {
    const x = world();
    const id = await x.started(x.fault());
    await x.cause(id); await x.plan(id);
    await x.until(() => x.card(id).stage === "progress");
    const giveUp = () => x.act({ type: "report.gave-up", id, reason: "it only happens while the machine is offline" }, x.cap(id));
    for (let i = 0; i < 3; i++) { await giveUp(); await x.tick(601_000); await x.tick(); expect(x.card(id)).toMatchObject({ stage: "progress", fault: { attempt: 1 } }); }
    await giveUp(); await x.tick(); await x.tick();
    expect(x.card(id).fault!.attempt).toBe(2);
  });
  it("none on a full or an overloaded machine, without a network or an open workspace, or with Patrol off", async () => {
    const x = world({ sessions: 1 });
    await x.act({ type: "task.create", title: "other", difficulty: "hard", why: "x", start: true });
    await x.up("t1");
    const f = x.fault();
    const none = async (why: RegExp) => { await x.tick(6000); await x.tick(6000); expect(x.cardOf(f)).toBeUndefined(); expect(readFileSync(join(x.state, "patrol", "healing.json"), "utf-8")).toMatch(why); };
    await none(/1 session is at work, which is the limit/);
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    x.s.load = 40; await none(/overloaded/);
    x.s.load = 1;
    writeFileSync(join(x.state, "patrol", "run-state.json"), JSON.stringify({ offline: true })); await none(/no network/);
    writeFileSync(join(x.state, "patrol", "run-state.json"), "{}");
    x.s.open = false; await x.tick(31_000); await none(/the workspace of alpha is not open here/);
    x.s.open = true; await x.tick(31_000);
    x.config.defaults.patrol = "off";
    await x.tick(6000); expect(x.cardOf(f)).toBeUndefined();
    delete x.config.defaults.patrol;
    await x.until(() => !!x.cardOf(f));
  });
  it("trouble with the model API holds healers back, also without a run of automatic mode", async () => {
    const x = world();
    const id = await x.started(x.fault());
    x.w.planner.turnFailed(taskPaneKey("alpha", id), "API Error: 529");
    await x.act({ type: "task.create", title: "other", difficulty: "hard", why: "x", start: true });
    const other = x.w.planner.board().tasks.find((t) => t.title === "other")!.id;
    x.w.planner.turnFailed(taskPaneKey("alpha", other), "API Error: 529");
    await x.cause(id, { is: "no-fault", title: "t", text: "t" });
    const f = x.fault({ what: "another" });
    await x.tick(6000); await x.tick(6000);
    expect(x.cardOf(f)).toBeUndefined();
    await x.tick(31 * 60_000); await x.until(() => !!x.cardOf(f));
  });
});

describe("where nothing is healed", () => {
  it("a Mac without squadrant's source as a project: faults stay in the list", async () => {
    const x = world();
    x.put(x.root, "package.json", '{"name":"shop"}');
    x.fault();
    await x.tick(6000); await x.tick(6000);
    expect(x.cards()).toEqual([]);
    expect(existsSync(join(x.dir, "patrol"))).toBe(true); // the open fault is in the report all the same
  });
  it("Manual decides nothing for a card that is not Patrol's", async () => {
    const x = world();
    await x.act({ type: "task.create", title: "mine", difficulty: "hard", why: "x", start: true });
    await x.up("t1");
    await x.act({ type: "report.plan-ready", id: "t1", note: "n" }, x.cap("t1"));
    for (let i = 0; i < 3; i++) await x.tick(6000);
    expect(x.card("t1")).toMatchObject({ stage: "planning", waiting: { kind: "plan" } });
  });
  it("the commander hears of a fault that hurts a card at work, and a daemon that comes back knows its healings", async () => {
    const x = world();
    await x.act({ type: "task.create", title: "mine", difficulty: "hard", why: "x", start: true });
    await x.up("t1");
    const f = x.fault({ project: "alpha", task: "t1" });
    await x.until(() => !!x.cardOf(f));
    expect(x.s.commander.at(-1)).toMatch(/hurts t1 "mine"/);
    x.w.planner = x.make(); x.w.planner.boot();
    await x.tick(6000); await x.tick(6000);
    expect(x.cards()).toHaveLength(1);
  });
});

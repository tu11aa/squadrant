import { describe, expect, it } from "vitest";
import type { PlannerTask, TaskRecord } from "@squadrant/shared";
import type { Activity, SessionActivity } from "../../session-activity.js";
import { lightOf, waitingOf } from "../board.js";
import { eventsText, sayAge, statusText, taskText } from "../status-text.js";
import { captain, CMD, crewRecord, world } from "./helpers.js";

const act = (activity: Activity) => ({ activity, at: 1 }) as SessionActivity;
const task = (over: Partial<PlannerTask>) => ({ id: "t1", project: "alpha", title: "x", text: "", stage: "progress", messages: [], ...over }) as PlannerTask;
const crew = task({ holder: { role: "crew", name: "n", agent: "claude", crewTaskId: "c", startedBy: { role: "daemon", via: "daemon" }, startedAt: 1 } });
const cap = task({ holder: { role: "captain", name: "n", agent: "claude", side: "n", startedBy: { role: "daemon", via: "daemon" }, startedAt: 1 } });

describe("the light", () => {
  it.each([
    ["submitted", undefined, "starting"], ["working", "busy", "working"], ["working", undefined, "working"], ["working", "idle", "idle"], ["working", "waiting", "needs"],
    ["awaiting-input", "idle", "idle"], ["review", "idle", "idle"], ["stalled", "busy", "stalled"], ["failed", "idle", "failed"], ["cancelled", undefined, "closed"], ["done", "idle", "idle"], ["done", "ended", "closed"],
  ] as [TaskRecord["state"], Activity | undefined, string][])("a crew that is %s with a session %s is %s", (state, a, light) => {
    expect(lightOf(crew, { crew: crewRecord("c", state), activity: a && act(a) })).toBe(light);
  });
  it.each([["starting", "starting"], ["busy", "working"], ["idle", "idle"], ["waiting", "needs"], ["ended", "closed"], ["gone", "closed"], ["unknown", "idle"]] as [Activity, string][])("a captain whose session is %s is %s", (a, light) => {
    expect(lightOf(cap, { activity: act(a) })).toBe(light);
  });
  it("nobody holds it, or its session is unknown", () => {
    expect([lightOf(task({}), {}), lightOf(cap, {}), lightOf(crew, {})]).toEqual(["none", "closed", "closed"]);
  });
});

it("an open dialog says what it asks when the crew's record knows it", () => {
  const status = { ...act("waiting"), waitingFor: "permission prompt (AskUserQuestion)" };
  expect(waitingOf(crew, "needs", { crew: crewRecord("c", "blocked", { question: "Which colour? (options: Red, Blue)" }), activity: status })?.text).toBe("Which colour? (options: Red, Blue)");
  expect(waitingOf(crew, "needs", { crew: crewRecord("c", "working", { question: "an old one" }), activity: status })?.text).toBe("permission prompt (AskUserQuestion)");
  expect(waitingOf(cap, "needs", { activity: act("waiting") })?.text).toBe("an open dialog");
});

describe("where am I", () => {
  it("lists what waits first, the tree, done today, and the goals", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Four screens", horizon: "week" });
    x.act({ type: "task.create", title: "Returns flow", start: true, difficulty: "hard", goal: "g1" }); x.run("t1");
    x.act({ type: "task.accept-plan", id: "t1" });
    for (const [title, step] of [["List", "2.1"], ["Form", "2.2"]]) x.engine.internal.crewStarting({ project: "alpha", parent: "t1", title, text: title, step, by: captain("t1") });
    x.run("t2", "crew"); x.run("t3", "crew");
    x.act({ type: "task.create", title: "Fix rounding", start: true, difficulty: "easy" }); x.run("t4", "crew");
    x.engine.internal.crewEvent(crewRecord("crew-t4", "done"), { type: "task.done", id: "crew-t4", resultRef: "", message: "rounds to cents" });
    x.act({ type: "task.create", title: "Rename status" }); x.act({ type: "task.done", id: "t5" }, { ...CMD, word: "rename is done" });
    x.act({ type: "task.create", title: "Later", ticket: null }, captain("t1"));
    x.act({ type: "report.ask", id: "t1", question: "Keep the old endpoint?" }, captain("t1"));
    x.w.now += 12 * 60_000;
    expect(statusText(x.board())).toBe([
      "alpha: 5 open tasks", "",
      "Waiting for you (2)",
      '  ⚓ alpha:t1-x "Returns flow" [t1] asks: Keep the old endpoint? (12 min). Answer in ⚓ alpha:t1-x',
      '  crew "Fix rounding" [t4] finished: rounds to cents (12 min). Answer in 🔧 alpha:t4-x', "",
      "In work (2)",
      '  ⚓ alpha:t1-x "Returns flow" [t1]: waits for you: asks, 0 of 2 child tasks finished',
      '    step 2.1 crew "List" [t2]: working',
      '    step 2.2 crew "Form" [t3]: working',
      '  crew "Fix rounding" [t4]: waits for you: finished', "",
      "Done today (1)", '  "Rename status" [t5]', "",
      "Backlog (1)", '  "Later" [t6] (idea of a captain)', "",
      "Goals this week (1)", '  g1 "Four screens" by Sun 27 Dec (4 days left), 0 of 1 tasks done',
    ].join("\n"));
    expect(eventsText(x.store.events("alpha", { task: "t5" }))).toMatch(/Done \(operator, through the commander: "rename is done"\)$/);
  });
  it("a question while planning waits for the operator like any other", () => {
    const x = world();
    x.act({ type: "task.create", title: "Returns flow", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "report.ask", id: "t1", question: "Keep the old endpoint?" }, captain("t1"));
    const b = x.board();
    expect(b.tasks[0].column).toBe("planning");
    expect(statusText(b)).toContain('Waiting for you (1)\n  ⚓ alpha:t1-x "Returns flow" [t1] asks: Keep the old endpoint? (0 min). Answer in ⚓ alpha:t1-x');
    expect(statusText(b)).toContain('  ⚓ alpha:t1-x "Returns flow" [t1]: waits for you: asks');
    expect(taskText(b.tasks[0], b, [])).toContain("Stage: planning (asks: Keep the old endpoint?)");
  });
  it("says ages the way people do", () => {
    expect([30_000, 5 * 60_000, 90 * 60_000, 50 * 3_600_000].map(sayAge)).toEqual(["1 min", "5 min", "2 h", "2 days"]);
  });
});

describe("a card's worktree", () => {
  it("is where its session works when that is a worktree on disk, in every column, until there is a PR", () => {
    const x = world();
    const wt = "/repo/alpha/.worktrees/alpha-t1";
    x.w.worktrees.push(wt);
    x.act({ type: "task.create", title: "Own", start: true, difficulty: "easy" });
    x.run("t1", "crew", { cwd: wt });
    x.act({ type: "task.create", title: "Sub-folder", start: true, difficulty: "easy" });
    x.run("t2", "crew", { cwd: "/repo/alpha/packages/api" });
    expect(x.card("t1").worktree).toBe(wt);
    expect(x.card("t2").worktree).toBeUndefined();
    x.act({ type: "task.done", id: "t1" });
    expect(x.card("t1").worktree).toBe(wt);
    x.w.worktrees.pop();
    expect(x.card("t1").worktree).toBeUndefined();
  });
  it("gives way to the PR", () => {
    const x = world();
    x.w.worktrees.push("/wt");
    x.act({ type: "task.create", title: "PR", start: true, difficulty: "easy" });
    x.run("t1", "crew", { cwd: "/wt" });
    x.act({ type: "report.finished", id: "t1", note: "ok", pr: "https://github.com/o/r/pull/7" }, { role: "crew", via: "mcp", task: "t1" });
    expect(x.card("t1").worktree).toBeUndefined();
  });
});

describe("a card's ticket", () => {
  it("is an issue link in its text", () => {
    const x = world();
    const of = (text: string) => { const id = x.act({ type: "task.create", title: "T", text }).task!.id; return x.card(id).tickets?.[0]; };
    expect(of("see https://github.com/o/r/issues/12.")).toEqual({ url: "https://github.com/o/r/issues/12", key: "#12" });
    expect(of("(https://app.clickup.com/t/9001/86abc)")).toEqual({ url: "https://app.clickup.com/t/9001/86abc", key: "86abc" });
    expect(of("https://linear.app/acme/issue/ENG-4/some-title")).toEqual({ url: "https://linear.app/acme/issue/ENG-4", key: "ENG-4" });
    expect(of("https://acme.atlassian.net/browse/AB-7")).toEqual({ url: "https://acme.atlassian.net/browse/AB-7", key: "AB-7" });
    expect(of("#12, and https://github.com/o/r/pull/3")).toBeUndefined();
  });
});

describe("what a session made for its card", () => {
  const gh = "https://github.com/o/r/issues/12";
  const started = () => {
    const x = world();
    x.act({ type: "task.create", title: "Mine", start: true, difficulty: "easy" });
    x.run("t1", "crew");
    x.act({ type: "task.create", title: "Other" });
    return { ...x, me: { role: "crew", via: "mcp", task: "t1" } as const };
  };
  it("is attached by the session itself, once per link, and is in the history", () => {
    const x = started();
    x.act({ type: "task.attach", id: "t1", url: gh, title: "Follow-up" }, x.me);
    x.act({ type: "task.attach", id: "t1", url: gh }, x.me);
    expect(x.get("t1").links).toEqual([{ url: gh, title: "Follow-up", at: expect.any(Number) }]);
    expect(x.card("t1").tickets).toEqual([{ url: gh, key: "#12", title: "Follow-up" }]);
    expect(x.store.events("alpha", { task: "t1" }).filter((e) => e.kind === "task.attached").map((e) => [e.text, e.by.role])).toEqual([[`Attached Follow-up: ${gh}`, "crew"]]);
  });
  it("goes only on the session's own card, and is a web address", () => {
    const x = started();
    expect(() => x.act({ type: "task.attach", id: "t2", url: gh }, x.me)).toThrow(/refused/);
    expect(() => x.act({ type: "task.attach", id: "t1", url: "javascript:alert(1)" }, x.me)).toThrow(/https/);
  });
  it("a ticket named in the task's own text comes before an attached one", () => {
    const x = started();
    x.act({ type: "task.edit", id: "t1", text: "https://github.com/o/r/issues/1" }, x.me);
    x.act({ type: "task.attach", id: "t1", url: gh }, x.me);
    expect(x.card("t1").tickets?.map((k) => k.key)).toEqual(["#1", "#12"]);
  });
  it("a pull request becomes the card's PR; a second one is a link", () => {
    const x = started();
    x.act({ type: "task.attach", id: "t1", url: "https://github.com/o/r/pull/7" }, x.me);
    expect(x.get("t1").pr).toMatchObject({ number: 7, state: "open" });
    x.act({ type: "task.attach", id: "t1", url: "https://github.com/o/r/pull/7" }, x.me);
    expect(x.get("t1").links).toBeUndefined();
    x.act({ type: "task.attach", id: "t1", url: "https://github.com/o/r/pull/8" }, x.me);
    expect(x.get("t1")).toMatchObject({ pr: { number: 7 }, links: [{ url: "https://github.com/o/r/pull/8" }] });
  });
  it("found by the hook, counts only from when the session took the task", () => {
    const x = started();
    const from = x.get("t1").holder!.startedAt;
    x.engine.internal.made("alpha", "t1", [{ url: "https://github.com/o/r/issues/3", at: from - 1 }, { url: gh, at: from + 1 }]);
    x.engine.internal.made("alpha", "t1", [{ url: gh, at: from + 1 }]);
    expect(x.get("t1").links?.map((l) => l.url)).toEqual([gh]);
  });
});

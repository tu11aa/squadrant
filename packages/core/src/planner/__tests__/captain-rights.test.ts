import { describe, expect, it } from "vitest";
import type { ControlEvent, PlannerAction, PlannerActor } from "@squadrant/shared";
import { captain, crewRecord, OP, world } from "./helpers.js";

/** Captain t1 with children at the given steps (t2, t3, ...), and another captain's task with one child after them. */
function plan(...steps: string[]) {
  const x = world();
  const kid = (parent: string, title: string, step: string) => {
    const t = x.engine.internal.crewStarting({ project: "alpha", parent, title, text: title, step, by: captain(parent) });
    x.run(t.id, "crew");
    return t.id;
  };
  x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); x.run("t1");
  const kids = steps.map((s, i) => kid("t1", `Child ${i}`, s));
  const other = x.act({ type: "task.create", title: "Other", start: true, difficulty: "hard" }).task!.id; x.run(other);
  const stranger = kid(other, "Stranger", "1");
  const report = (id: string, ev: Partial<ControlEvent> & { type: "task.done" | "task.failed" } = { type: "task.done" }) =>
    x.engine.internal.crewEvent(crewRecord(`crew-${id}`, ev.type === "task.done" ? "done" : "failed"), { id: `crew-${id}`, message: "built", error: "broke", ...ev } as unknown as ControlEvent);
  const send = (id: string, text = "do it again", by: PlannerActor = captain("t1")) => x.engine.internal.captainSent("alpha", id, text, by);
  const history = (id: string) => x.store.events("alpha", { task: id }).map((e) => e.text);
  const added = (id: string, f: () => void) => { const n = history(id).length; f(); return history(id).slice(n); };
  return { ...x, kids, other, stranger, report, send, history, added };
}

const by = captain("t1");
const refused = /refused: .* needs the operator's word/;

describe("a captain and its own cards (#1304)", () => {
  it("puts its child aside, starts it, sends it back, drops, reopens and closes it, each in its own name", () => {
    const x = plan("1");
    const [k] = x.kids;
    x.act({ type: "task.move", id: k, to: "backlog" }, by);
    expect(x.get(k).stage).toBe("backlog");
    expect(x.get(k).messages.at(-1)!.text).toMatch(/^Your captain pulled this task back/);
    x.act({ type: "task.move", id: k, to: "progress" }, by);
    expect(x.get(k).stage).toBe("progress");
    expect(x.get(k).messages.map((m) => m.text).join()).toContain("Your captain started this task again");
    x.report(k);
    x.act({ type: "task.redo", id: k, comment: "cents" }, by);
    expect(x.get(k).messages.at(-1)).toMatchObject({ kind: "redo", from: "captain", text: expect.stringContaining("Your captain looked at the result") });
    x.act({ type: "task.drop", id: k }, by);
    expect(x.get(k).messages.at(-1)!.text).toMatch(/^Your captain dropped this task/);
    x.act({ type: "task.reopen", id: k }, by);
    x.act({ type: "task.start", id: k }, by);
    x.act({ type: "task.close-session", id: k }, by);
    expect(x.store.events("alpha", { task: k }).slice(-3).map((e) => e.by.role)).toEqual(["captain", "captain", "captain"]);
    expect(x.get("t1").messages.filter((m) => m.kind === "note")).toEqual([]);
  });

  it("retries and resumes a child", () => {
    const x = plan("1");
    const [k] = x.kids;
    x.w.lights[k] = "closed"; delete x.w.crews[`crew-${k}`];
    expect(x.act({ type: "task.resume", id: k }, by).effects).toEqual([{ kind: "resume", project: "alpha", task: k }]);
    x.act({ type: "task.move", id: k, to: "backlog" }, by);
    x.act({ type: "task.start", id: k }, by);
    x.engine.internal.stepFailed("alpha", k, "start", "no pane");
    expect(x.act({ type: "task.retry", id: k }, by).effects).toEqual([{ kind: "start", project: "alpha", task: k }]);
  });

  const moves = (id: string): PlannerAction[] => [
    { type: "task.move", id, to: "backlog" }, { type: "task.start", id }, { type: "task.drop", id }, { type: "task.reopen", id },
    { type: "task.redo", id }, { type: "task.resume", id }, { type: "task.close-session", id }, { type: "task.retry", id },
  ];

  it.each([
    ["another captain's child", (x: ReturnType<typeof plan>) => [x.stranger, by] as const],
    ["another captain's card", (x: ReturnType<typeof plan>) => [x.other, by] as const],
    ["a crew, its sibling", (x: ReturnType<typeof plan>) => [x.kids[1], { role: "crew", via: "mcp", task: x.kids[0] }] as const],
    ["a crew, its parent", (x: ReturnType<typeof plan>) => ["t1", { role: "crew", via: "mcp", task: x.kids[0] }] as const],
    ["a session that holds another task and names its old one", (x: ReturnType<typeof plan>) => [x.kids[0], { ...by, sessionId: `sess-${x.other}` }] as const],
  ])("refuses %s, and names a way that works", (_, who) => {
    const x = plan("1", "2");
    const [id, actor] = who(x);
    for (const a of moves(id)) expect(() => x.act(a, actor)).toThrow(refused);
    expect(() => x.act({ type: "task.drop", id }, actor)).toThrow(/use the board or the commander/);
  });

  it("reopens its own dropped card and children and goes on, though the operator dropped them", () => {
    const x = plan("1", "2");
    x.act({ type: "task.drop", id: "t1" });
    x.act({ type: "task.reopen", id: "t1" }, by);
    expect(x.get("t1").closing).toBeDefined(); // it closes after its turn (#1318), unless it goes on
    x.act({ type: "task.move", id: "t1", to: "planning" }, by);
    expect(x.get("t1").closing).toBeUndefined();
    expect(x.get("t1")).toMatchObject({ stage: "planning", messages: expect.not.arrayContaining([expect.objectContaining({ state: "pending" })]) });
    expect(x.get("t1").setup).toBeUndefined();
    for (const k of x.kids) { expect(x.get(k).stage).toBe("backlog"); x.act({ type: "task.start", id: k }, by); expect(x.get(k).stage).toBe("progress"); }
    for (const k of x.kids) { x.report(k); expect(x.get(k).finished).toBeDefined(); }
  });

  it("leaves done, and accepting or returning a plan, with the operator, also through a move", () => {
    const x = plan("1");
    const [k] = x.kids;
    for (const id of ["t1", k]) {
      expect(() => x.act({ type: "task.done", id }, by)).toThrow(refused);
      expect(() => x.act({ type: "task.move", id, to: "done" }, by)).toThrow(/refused/);
      expect(() => x.act({ type: "task.revise-plan", id, comment: "x" }, by)).toThrow(refused);
    }
    x.act({ type: "report.plan-ready", id: "t1", note: "the plan" }, by);
    expect(() => x.act({ type: "task.accept-plan", id: "t1" }, by)).toThrow(/has not answered/);
    expect(() => x.act({ type: "task.move", id: "t1", to: "progress" }, by)).toThrow(/has not answered/);
    x.act({ type: "task.move", id: "t1", to: "backlog" }, by);
    x.engine.internal.operatorTyped("alpha", "t1", "yes, go");
    expect(() => x.act({ type: "task.move", id: "t1", to: "progress" }, by)).toThrow(/move it to Planning/);
  });

  it("takes its own card from the backlog to In progress when the plan was accepted before, with no message to itself", () => {
    const x = plan("1");
    x.act({ type: "report.plan-ready", id: "t1", note: "the plan" }, by);
    x.act({ type: "task.accept-plan", id: "t1" });
    const pending = x.get("t1").messages.length;
    x.act({ type: "task.move", id: "t1", to: "backlog" }, by);
    x.act({ type: "task.move", id: "t1", to: "progress" }, by);
    expect(x.get("t1")).toMatchObject({ stage: "progress" });
    expect(x.get("t1").messages).toHaveLength(pending);
    x.act({ type: "task.drop", id: "t1" }, by);
    expect(x.get("t1").messages).toHaveLength(pending);
  });
});

describe("a send moves the crew's card (#1304, #1302)", () => {
  it.each([
    ["finished", (x: ReturnType<typeof plan>, k: string) => x.report(k), "Reopened by the captain: do it again"],
    ["done", (x: ReturnType<typeof plan>, k: string) => { x.report(k); x.act({ type: "task.done", id: k }); }, "Reopened by the captain: do it again"],
    ["dropped", (x: ReturnType<typeof plan>, k: string) => x.act({ type: "task.drop", id: k }), "Reopened by the captain: do it again"],
    ["in the backlog", (x: ReturnType<typeof plan>, k: string) => x.act({ type: "task.move", id: k, to: "backlog" }), "Started by the captain: do it again"],
  ])("a card that is %s goes to In progress with one entry, and its report shows", (_, make, entry) => {
    const x = plan("1");
    const [k] = x.kids;
    make(x, k);
    expect(x.added(k, () => {
      for (const type of ["task.reopened", "task.started"] as const) x.engine.internal.crewEvent(crewRecord(`crew-${k}`, "working"), { type, id: `crew-${k}` });
      x.send(k);
    })).toEqual([entry]);
    expect(x.get(k)).toMatchObject({ stage: "progress" });
    expect(x.get(k)).not.toHaveProperty("finished");
    expect(x.get(k)).not.toHaveProperty("stopping");
    expect(x.get(k)).not.toHaveProperty("closing");
    expect(x.get(k)).not.toHaveProperty("endedAt");
    expect(x.get(k).messages.filter((m) => m.kind === "stop" && m.state === "pending")).toEqual([]);
    x.report(k);
    expect(x.get(k).finished!.note).toBe("built");
  });

  it("adds nothing for a message to a crew at work, or from anyone but its captain", () => {
    const x = plan("1");
    const [k] = x.kids;
    expect(x.added(k, () => x.send(k))).toEqual([]);
    x.report(k);
    expect(x.added(k, () => x.send(k, "hi", captain(x.other)))).toEqual([]);
    expect(x.get(k).finished).toBeDefined();
  });
});

describe("a crew that answers before the send has returned", () => {
  it("adds no line when it was only at work", () => {
    const x = plan("1");
    const [k] = x.kids;
    const sentAt = (x.w.now += 1000);
    x.w.now += 1000; x.report(k);
    x.w.now += 1000;
    expect(x.added(k, () => x.engine.internal.captainSent("alpha", k, "one more thing", captain("t1"), sentAt))).toEqual([]);
    expect(x.get(k)).toMatchObject({ stage: "progress", finished: { note: "built" } });
  });

  it("keeps its report, and the history reads in the order it happened", () => {
    const x = plan("1");
    const [k] = x.kids;
    x.report(k);
    const sentAt = (x.w.now += 1000);
    x.w.now += 1000; x.report(k);
    x.w.now += 1000; x.engine.internal.captainSent("alpha", k, "one change", captain("t1"), sentAt);
    expect(x.get(k)).toMatchObject({ stage: "progress", finished: { note: "built" } });
    expect(x.history(k).filter((t) => /^(Finished|Reopened)/.test(t))).toEqual(["Finished: built", "Reopened by the captain: one change", "Finished: built"]);
  });
});

describe("no crew report is lost (#1304)", () => {
  it("shows on a backlog card", () => {
    const x = plan("1", "2");
    const [a, b] = x.kids;
    for (const k of x.kids) x.act({ type: "task.move", id: k, to: "backlog" });
    x.report(a); x.report(b, { type: "task.failed" });
    expect(x.get(a)).toMatchObject({ stage: "backlog", finished: { note: "built" } });
    expect(x.get(b)).toMatchObject({ stage: "backlog", gaveUp: { reason: "broke" } });
  });

  it.each([["task.done", "marked done"], ["task.drop", "dropped"]] as const)("is a history entry on a card after %s", (type, how) => {
    const x = plan("1", "2");
    const [a, b] = x.kids;
    x.act({ type, id: a }); x.act({ type, id: b });
    expect(x.added(a, () => x.report(a))).toEqual([`Finished after the task was ${how}: built`]);
    expect(x.added(b, () => x.report(b, { type: "task.failed" }))).toEqual([`Gave up after the task was ${how}: broke`]);
    expect(x.get(a).finished).toBeUndefined();
  });
});

describe("a plan of two phases, redone by the captain alone", () => {
  it("redoes 1.1, then 2, and leaves 1.2", () => {
    const x = plan("1.1", "1.2", "2");
    const [a, b, c] = x.kids;
    for (const k of x.kids) x.report(k);
    x.engine.internal.operatorTyped("alpha", "t1", "1.1 must use cents");
    for (const k of [a, c]) { x.send(k); expect(x.get(k).finished).toBeUndefined(); x.report(k); }
    expect(x.history(a).filter((t) => /^(Finished|Reopened)/.test(t))).toEqual(["Finished: built", "Reopened by the captain: do it again", "Finished: built"]);
    expect(x.history(b).filter((t) => /^(Finished|Reopened)/.test(t))).toEqual(["Finished: built"]);
  });
});

describe("the captain is told when its task is over (#1305)", () => {
  const told = (x: ReturnType<typeof plan>, id = "t1") => x.get(id).messages.filter((m) => m.kind === "stop").map((m) => m.text);

  it.each([["idle", "task.done", "marked this task done"], ["working", "task.done", "marked this task done"], ["idle", "task.drop", "dropped this task"], ["working", "task.drop", "dropped this task"]] as const)("once, when %s, after %s; idle crews get nothing", (light, type, says) => {
    const x = plan("1", "2", "3");
    const [a, b, c] = x.kids;
    x.report(a); x.act({ type: "task.drop", id: c });
    for (const id of ["t1", a, b]) x.w.lights[id] = "idle";
    x.w.lights.t1 = light; x.w.crews[`crew-${a}`].state = x.w.crews[`crew-${b}`].state = "awaiting-input";
    x.act({ type, id: "t1" });
    expect(told(x)).toHaveLength(1);
    const [m] = told(x);
    expect(m).toContain(`The operator ${says}.`);
    expect(m).toContain(type === "task.done" ? `Ended with it: ${a} "Child 0".\nStill open: ${b} "Child 1".` : `Ended with it: ${a} "Child 0", ${b} "Child 1".`);
    expect(m).not.toContain("Child 2");
    expect(m).toContain("committed or saved");
    expect(told(x, a)).toEqual([]);
    expect(told(x, b)).toEqual([]);
  });

  it("also in a session the operator opened, which stays open", () => {
    const x = plan("1");
    const t = x.get("t1"); delete t.holder!.side; x.store.put(t);
    x.w.lights.t1 = "idle";
    x.act({ type: "task.done", id: "t1" });
    expect(told(x)).toHaveLength(1);
    expect(told(x)[0]).not.toContain("This session is closed");
    expect(x.get("t1").closing).toBeUndefined();
  });

  it.each(["closed", "none"] as const)("not when its session is %s; the record still shows it", (light) => {
    const x = plan("1");
    x.w.lights.t1 = light;
    x.act({ type: "task.done", id: "t1" });
    expect(told(x)).toEqual([]);
    expect(x.history("t1")).toContain("Done");
  });

  it("not when the captain drops its own card", () => {
    const x = plan("1");
    x.act({ type: "task.drop", id: "t1" }, by);
    expect(told(x)).toEqual([]);
  });
});

describe("a captain passes on the operator's \"done\" for its own card", () => {
  const ready = () => {
    const x = plan("1");
    x.act({ type: "report.finished", id: "t1", note: "all done" }, by);
    return x;
  };
  const type = (x: ReturnType<typeof plan>, text = "ok, done", id = "t1") => { x.w.now += 1000; x.engine.internal.operatorTyped("alpha", id, text); };

  it.each([["task.done", {}], ["task.move", { to: "done" }]] as const)("with %s, after the operator typed: recorded as the operator's, with the words, and no message back", (t, extra) => {
    const x = ready();
    type(x);
    x.act({ type: t, id: "t1", ...extra } as PlannerAction, by);
    expect(x.get("t1")).toMatchObject({ stage: "done" });
    expect(x.store.events("alpha", { task: "t1" }).at(-1)).toMatchObject({ kind: "task.done", by: { role: "operator", via: "tab", word: "ok, done" } });
    expect(x.get("t1").messages.filter((m) => m.kind === "stop")).toEqual([]);
    expect(x.get("t1").closing).toBeDefined();
  });

  it("is refused, saying why", () => {
    const x = plan("1");
    const [k] = x.kids;
    type(x);
    expect(() => x.act({ type: "task.done", id: "t1" }, by)).toThrow(/you have not reported it finished/);
    x.act({ type: "report.finished", id: "t1", note: "all done" }, by);
    expect(() => x.act({ type: "task.done", id: "t1" }, by)).toThrow(/has not typed in this tab since/);
    type(x); type(x, "ok", k); x.report(k);
    expect(() => x.act({ type: "task.done", id: k }, by)).toThrow(/your own card only/);
    expect(() => x.act({ type: "task.done", id: x.other }, by)).toThrow(/your own card only/);
    expect(() => x.act({ type: "task.done", id: "t1" }, { role: "crew", via: "mcp", task: k })).toThrow(refused);
  });

  it.each(["task.redo", "task.reopen"] as const)("needs a new word after %s and a new report", (again) => {
    const x = ready();
    type(x);
    if (again === "task.reopen") x.act({ type: "task.drop", id: "t1" }, by);
    x.act({ type: again, id: "t1" }, by);
    if (again === "task.reopen") x.act({ type: "task.start", id: "t1" }, by);
    x.act({ type: "report.plan-ready", id: "t1", note: "p" }, by); x.act({ type: "task.accept-plan", id: "t1" });
    x.act({ type: "report.finished", id: "t1", note: "again" }, by);
    expect(() => x.act({ type: "task.done", id: "t1" }, by)).toThrow(/has not typed in this tab since/);
  });
});

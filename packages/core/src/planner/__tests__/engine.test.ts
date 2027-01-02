import { describe, expect, it } from "vitest";
import { PLANNER_MOVES, type PlannerActor, type PlannerColumn } from "@squadrant/shared";
import { parseAction, parseActor } from "../action.js";
import { taskBrief } from "../brief.js";
import { taskText } from "../status-text.js";
import { captain, CMD, crewRecord, OP, REVIEWED, world } from "./helpers.js";

const kinds = (x: ReturnType<typeof world>, task: string) => x.store.events("alpha", { task }).map((e) => e.kind);

describe("the chat box of the board (#1269)", () => {
  const BOARD = { role: "operator", via: "board" } as const;
  it("keeps both sides as events and hands the question on; no task changes", () => {
    const x = world();
    expect(x.act({ type: "chat.ask", text: "Where am I?" }, BOARD).effects).toEqual([{ kind: "chat", project: "alpha", text: "Where am I?" }]);
    expect(x.act({ type: "chat.reply", text: "Two wait." }, CMD).effects).toEqual([]);
    expect(x.store.events("alpha").map((e) => [e.kind, e.text, e.by.role])).toEqual([["chat.asked", "Where am I?", "operator"], ["chat.answered", "Two wait.", "commander"]]);
    expect(x.store.list("alpha")).toEqual([]);
  });
  it("only the operator asks and only the commander answers", () => {
    const x = world();
    expect(() => x.act({ type: "chat.ask", text: "x" }, CMD)).toThrow(/refused/);
    expect(() => x.act({ type: "chat.reply", text: "x" }, BOARD)).toThrow(/refused/);
    for (const type of ["chat.ask", "chat.reply"] as const) expect(() => x.act({ type, text: "x" }, captain("t1"))).toThrow(/refused/);
    expect(x.store.events("alpha")).toEqual([]);
  });
});

describe("what the board shows can be old (#1269)", () => {
  it("an answer written for one question is refused for the next", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "report.ask", id: "t1", question: "A or B?" }, captain("t1"));
    const askedAt = x.get("t1").question!.askedAt;
    x.act({ type: "report.ask", id: "t1", question: "Delete the table?" }, captain("t1"));
    expect(() => x.act({ type: "task.answer", id: "t1", text: "yes", askedAt })).toThrow(/asks something else by now/);
    x.act({ type: "task.answer", id: "t1", text: "no", askedAt: x.get("t1").question!.askedAt });
    expect(x.get("t1").question).toBeUndefined();
  });
  it("a pick goes with the words of its dialog, and is refused when another one is open (#1314)", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "easy" }); x.run("t1", "crew"); x.w.lights.t1 = "needs";
    Object.assign(x.w.crews["crew-t1"], { state: "blocked", blockedOnPermission: true, question: "crew needs permission to run Bash(ls)" });
    const r = x.act({ type: "task.pick", id: "t1", option: "Yes", prompt: "Bash(ls)" });
    expect(r.effects).toEqual([{ kind: "pick", project: "alpha", task: "t1", option: "Yes", prompt: "crew needs permission to run Bash(ls)" }]);
    expect(r.message).toContain('for "crew needs permission to run Bash(ls)"');
    x.w.crews["crew-t1"].question = "crew needs permission to run Bash(rm -r x)";
    expect(() => x.act({ type: "task.pick", id: "t1", option: "Yes", prompt: "Bash(ls)" })).toThrow(/no longer the open one; open now: "crew needs permission to run Bash\(rm -r x\)"/);
    x.w.lights.t1 = "working"; x.w.crews["crew-t1"] = crewRecord("crew-t1", "working");
    expect(() => x.act({ type: "task.pick", id: "t1", option: "Yes", prompt: "Bash(ls)" })).toThrow(/no longer the open one/);
  });
  it("a pick is refused when its dialog is not the open one", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "easy" }); x.run("t1", "crew"); x.w.lights.t1 = "needs"; x.w.crews["crew-t1"].state = "blocked"; x.w.crews["crew-t1"].blockedOnPermission = true;
    const since = x.card("t1").waiting!.since;
    expect(x.act({ type: "task.pick", id: "t1", option: "Yes" }).effects).toHaveLength(1);
    expect(() => x.act({ type: "task.pick", id: "t1", option: "Yes", since: since - 1 })).toThrow(/no longer the open one/);
    x.w.lights.t1 = "working"; x.w.crews["crew-t1"] = crewRecord("crew-t1", "working");
    expect(() => x.act({ type: "task.pick", id: "t1", option: "Yes", since })).toThrow(/no longer the open one/);
  });
  it("a task whose judging failed can be put back in the backlog", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true });
    expect(() => x.act({ type: "task.move", id: "t1", to: "backlog" })).toThrow();
    x.engine.internal.stepFailed("alpha", "t1", "judge", "no answer");
    x.act({ type: "task.move", id: "t1", to: "backlog" });
    expect(x.card("t1")).toMatchObject({ column: "backlog", light: "none", facts: [] });
  });
});

describe("where a card that needs the operator stands (#1269)", () => {
  /** A captain's task in this stage that needs the operator for this reason. */
  function needing(stage: "planning" | "progress", kind: string) {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    if (stage === "progress") x.act({ type: "task.accept-plan", id: "t1" });
    if (kind === "question") x.act({ type: "report.ask", id: "t1", question: "A or B?" }, captain("t1"));
    if (kind === "dialog") x.w.lights.t1 = "needs";
    if (kind === "plan") x.act({ type: "report.plan-ready", id: "t1", note: "three steps" }, captain("t1"));
    if (kind === "finished") x.act({ type: "report.finished", id: "t1", note: "ok" }, captain("t1"));
    if (kind === "gave-up") x.act({ type: "report.gave-up", id: "t1", reason: "no access" }, captain("t1"));
    if (kind === "lost") x.w.lights.t1 = "closed";
    return x;
  }
  it.each([
    ["planning", "question", "planning"], ["planning", "dialog", "planning"],
    ["planning", "plan", "waiting"], ["planning", "finished", "waiting"], ["planning", "gave-up", "waiting"], ["planning", "lost", "waiting"],
    ["progress", "question", "waiting"], ["progress", "dialog", "waiting"], ["progress", "finished", "waiting"], ["progress", "gave-up", "waiting"], ["progress", "lost", "waiting"],
  ] as const)("in %s, %s: %s", (stage, kind, column) => {
    const x = needing(stage, kind);
    expect(x.card("t1")).toMatchObject({ column, waiting: { kind } });
    // The read and the door agree on where it stands.
    if (column === "planning") expect(() => x.act({ type: "task.move", id: "t1", to: "planning" })).toThrow(/From Planning/);
  });

  it("a planning question: answered it stays, a second or a late answer is refused, and its plan moves it once", () => {
    const x = needing("planning", "question");
    const askedAt = x.get("t1").question!.askedAt;
    x.act({ type: "task.answer", id: "t1", text: "A", askedAt });
    expect(x.card("t1").column).toBe("planning");
    expect(x.card("t1").waiting).toBeUndefined();
    expect(() => x.act({ type: "task.answer", id: "t1", text: "B", askedAt })).toThrow(/no open question/);
    x.act({ type: "report.ask", id: "t1", question: "C or D?" }, captain("t1"));
    expect(() => x.act({ type: "task.answer", id: "t1", text: "B", askedAt })).toThrow(/asks something else by now/);
    // A plan that is ready replaces a question nobody answered.
    x.act({ type: "report.plan-ready", id: "t1", note: "three steps" }, captain("t1"));
    expect(x.card("t1")).toMatchObject({ column: "waiting", waiting: { kind: "plan" } });
    expect(() => x.act({ type: "task.answer", id: "t1", text: "C" })).toThrow(/no open question/);
  });

  it.each(["progress", "backlog", "done"] as const)("a planning card with an open question can be moved to %s", (to) => {
    const x = needing("planning", "question");
    x.act({ type: "task.move", id: "t1", to });
    expect(x.get("t1").stage).toBe(to);
    expect(x.card("t1").waiting).toBeUndefined();
  });
});

describe("starting a task", () => {
  it("saves the task before anything is started, and only then asks for the session", () => {
    const x = world();
    const r = x.act({ type: "task.create", title: "Returns flow", start: true, difficulty: "hard" });
    expect(r.effects).toEqual([{ kind: "start", project: "alpha", task: "t1" }]);
    expect(x.get("t1")).toMatchObject({ stage: "planning", setup: { as: "captain", steps: [{ key: "saved", state: "ok", who: "operator" }, { key: "start", state: "running" }, { key: "pickup", state: "waiting" }] } });
    expect(x.card("t1").light).toBe("starting");
  });

  it("an easy task goes straight to a crew, in progress", () => {
    const x = world();
    x.act({ type: "task.create", title: "Fix rounding", start: true, difficulty: "easy" });
    expect(x.get("t1")).toMatchObject({ stage: "progress", setup: { as: "crew" } });
  });

  it("without a difficulty the commander judges first", () => {
    const x = world();
    expect(x.act({ type: "task.create", title: "Something", start: true }).effects[0].kind).toBe("judge");
    expect(x.get("t1").stage).toBe("backlog");
    const r = x.act({ type: "task.judge", id: "t1", difficulty: "hard", why: "touches three screens" }, CMD);
    expect(r.effects).toEqual([{ kind: "start", project: "alpha", task: "t1" }]);
    expect(x.get("t1")).toMatchObject({ stage: "planning", difficultyWhy: "touches three screens" });
  });

  it("the commander must say how hard it is and why when it starts one", () => {
    const x = world();
    expect(() => x.act({ type: "task.create", title: "A", start: true }, CMD)).toThrow(/hard or easy, and why/);
    expect(x.store.list("alpha")).toEqual([]);
  });

  it("a start cut off by a daemon stop keeps the task, names the step, and can be retried from it", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" });
    x.engine.internal.recover("alpha");
    expect(x.card("t1")).toMatchObject({ column: "planning", light: "failed", facts: ["setup-failed"] });
    expect(x.get("t1").setup!.steps[1]).toMatchObject({ key: "start", state: "failed", reason: expect.stringContaining("daemon stopped") });
    expect(x.act({ type: "task.retry", id: "t1" }).effects).toEqual([{ kind: "start", project: "alpha", task: "t1" }]);
    expect(x.card("t1").light).toBe("starting");
  });

  it("a session that picks the task up after the step had failed clears the failure", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" });
    x.engine.internal.stepFailed("alpha", "t1", "start", "x");
    x.engine.internal.stepOk("alpha", "t1", "pickup");
    expect(x.get("t1").setup).toBeUndefined();
  });

  it("does not start a task twice", () => {
    const x = world();
    x.act({ type: "task.create", title: "A" });
    x.act({ type: "task.start", id: "t1", as: "captain" });
    expect(() => x.act({ type: "task.start", id: "t1", as: "captain" })).toThrow(/not in the backlog/);
    x.act({ type: "task.create", title: "B", start: true });
    expect(() => x.act({ type: "task.start", id: "t2" })).toThrow(/being started/);
  });
});

describe("only the operator's word", () => {
  const finished = () => { const x = world(); x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1"); x.act({ type: "report.finished", id: "t1", note: "all done" }, captain("t1")); return x; };

  it.each(["task.done", "task.drop", "task.redo", "task.reopen", "task.move"] as const)("a crew and an unknown session are refused %s, a captain only \"done\" on its own card", (type) => {
    const x = finished();
    const a = { type, id: "t1", ...(type === "task.move" ? { to: "done" } : {}) } as never;
    const roles = type === "task.done" || type === "task.move" ? (["captain", "crew", "session"] as const) : (["crew", "session"] as const);
    for (const role of roles) expect(() => x.act(a, { role, via: "cli", task: "t1" })).toThrow(/refused/);
    expect(x.card("t1").column).toBe("waiting");
  });

  it("a session that claims to be the operator is known by the task it holds", () => {
    const x = finished();
    expect(() => x.act({ type: "task.done", id: "t1" }, { role: "operator", via: "cli", sessionId: "sess-t1" })).toThrow(/refused/);
  });

  it("the commander must quote the operator, and the event keeps the words", () => {
    const x = finished();
    expect(() => x.act({ type: "task.done", id: "t1" }, CMD)).toThrow(/own words/);
    x.act({ type: "task.done", id: "t1" }, { ...CMD, word: "returns is done" });
    expect(x.store.events("alpha", { task: "t1" }).at(-1)).toMatchObject({ kind: "task.done", by: { role: "operator", via: "commander", word: "returns is done" } });
  });

  it("a move by the commander to Done needs the same words", () => {
    const x = finished();
    expect(() => x.act({ type: "task.move", id: "t1", to: "done" }, CMD)).toThrow(/own words/);
    x.act({ type: "task.move", id: "t1", to: "done" }, { ...CMD, word: "yes, done" });
    expect(x.get("t1").stage).toBe("done");
  });

  it("the commander cannot get past a plan by moving the task back and forth", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "report.plan-ready", id: "t1", note: "steps" }, captain("t1"));
    x.act({ type: "task.move", id: "t1", to: "backlog" }, CMD);
    expect(() => x.act({ type: "task.move", id: "t1", to: "progress" }, CMD)).toThrow(/own words/);
    expect(x.get("t1").stage).toBe("backlog");
  });

  it("the commander never carries an answer", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "report.ask", id: "t1", question: "Keep it?" }, captain("t1"));
    expect(() => x.act({ type: "task.answer", id: "t1", text: "yes" }, { ...CMD, word: "yes" })).toThrow(/does not carry answers/);
  });

  it("a captain passes on a plan acceptance only after the operator typed in its tab", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "report.plan-ready", id: "t1", note: "three steps" }, captain("t1"));
    expect(x.card("t1")).toMatchObject({ column: "waiting", waiting: { kind: "plan", where: "⚓ alpha:t1-x" } });
    expect(() => x.act({ type: "task.accept-plan", id: "t1" }, captain("t1"))).toThrow(/not answered/);
    x.w.now += 1000;
    x.engine.internal.operatorTyped("alpha", "t1", "go");
    x.act({ type: "task.accept-plan", id: "t1" }, captain("t1"));
    expect(x.get("t1").stage).toBe("progress");
    expect(x.store.events("alpha", { task: "t1" }).at(-1)).toMatchObject({ kind: "plan.accepted", by: { role: "operator", via: "tab", word: "go" } });
  });

  it("a report is only for the session that holds the task", () => {
    const x = finished();
    expect(() => x.act({ type: "report.finished", id: "t1", note: "x" }, captain("t9"))).toThrow(/only for the session/);
    expect(() => x.act({ type: "report.finished", id: "t1", note: "x" }, OP)).toThrow(/comes from the session/);
  });

  it("nobody outside can claim to be the daemon", () => {
    expect(parseActor({ role: "daemon", via: "daemon" })).toEqual({ role: "session", via: "cli" });
  });
});

describe("starting a crew on a task that exists", () => {
  const spawn = (x: ReturnType<typeof world>, task: string, by: object) => () => x.engine.internal.crewStarting({ project: "alpha", task, title: "x", text: "x", by: by as never });
  it("a captain cannot get past its own plan by putting a crew on its own task", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "report.plan-ready", id: "t1", note: "steps" }, captain("t1"));
    expect(spawn(x, "t1", captain("t1"))).toThrow(/refused/);
    expect(x.get("t1")).toMatchObject({ stage: "planning", holder: { name: "t1-x" } });
  });
  it("an unknown session, another captain and a crew cannot take over or reopen a task", () => {
    const x = world();
    x.act({ type: "task.create", title: "A" }); x.act({ type: "task.done", id: "t1" });
    for (const by of [{ role: "session", via: "cli" }, captain("t9"), { role: "crew", via: "cli", task: "t9" }]) expect(spawn(x, "t1", by)).toThrow(/refused/);
    expect(spawn(x, "t1", OP)).toThrow(/is in Done/);
    expect(x.get("t1").stage).toBe("done");
    expect(() => x.engine.internal.crewStarting({ project: "alpha", title: "x", text: "x", by: { role: "crew", via: "cli" } })).toThrow(/starts no crews/);
  });
  it("a captain starts, and starts again, a crew on its own waiting child", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "task.create", title: "Kid", parent: "t1" }, captain("t1"));
    spawn(x, "t2", captain("t1"))();
    expect(spawn(x, "t2", captain("t1"))).toThrow(/being started/);
    x.engine.internal.stepFailed("alpha", "t2", "start", "no room");
    spawn(x, "t2", captain("t1"))();
    expect(x.get("t2").setup!.steps.map((s) => s.state)).toEqual(["ok", "running", "waiting"]);
  });
});

describe("a task that ends or changes hands", () => {
  it("no session opens on a task that was dropped while it was being started", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" });
    x.act({ type: "task.drop", id: "t1" });
    expect(() => x.run("t1")).toThrow(/was dropped meanwhile/);
    expect(x.get("t1").holder).toBeUndefined();
  });
  it("a message on its way is withdrawn when the task ends or goes to another session", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "task.move", id: "t1", to: "backlog" });
    x.act({ type: "task.start", id: "t1", as: "crew" }); // a new session: the stop was for the old one
    expect(x.get("t1").messages.map((m) => [m.kind, m.state])).toEqual([["stop", "not-delivered"]]);
    x.run("t1", "crew");
    x.engine.internal.crewEvent(crewRecord("crew-t1", "done"), { type: "task.done", id: "crew-t1", resultRef: "", message: "ok" });
    x.w.lights.t1 = "idle"; x.w.crews["crew-t1"] = crewRecord("crew-t1", "done");
    x.act({ type: "task.redo", id: "t1", comment: "again" });
    x.act({ type: "task.drop", id: "t1" });
    expect(x.get("t1").messages.filter((m) => m.state === "pending")).toEqual([]);
  });
});

describe("moves", () => {
  /** A task in each column, made through the door. */
  function at(col: PlannerColumn) {
    const x = world();
    x.act({ type: "task.create", title: "A", difficulty: "hard" });
    if (col === "backlog") return x;
    x.act({ type: "task.start", id: "t1" }); x.run("t1");
    if (col === "planning") return x;
    x.act({ type: "task.accept-plan", id: "t1" });
    if (col === "progress") return x;
    if (col === "dropped") { x.act({ type: "task.drop", id: "t1" }); return x; }
    x.act({ type: "report.finished", id: "t1", note: "ok" }, captain("t1"));
    if (col === "done") x.act({ type: "task.done", id: "t1" });
    return x;
  }
  const COLS: PlannerColumn[] = ["backlog", "planning", "progress", "waiting", "done", "dropped"];
  for (const from of COLS) for (const to of COLS) {
    if (from === to) continue;
    const ok = PLANNER_MOVES[from].includes(to);
    it(`${from} to ${to} is ${ok ? "allowed" : "refused"}`, () => {
      const x = at(from);
      expect(x.card("t1").column).toBe(from);
      if (!ok) { expect(() => x.act({ type: "task.move", id: "t1", to })).toThrow(to === "waiting" ? /by itself/ : /not defined/); return; }
      x.act({ type: "task.move", id: "t1", to });
      expect(x.get("t1").stage).toBe(to);
    });
  }

  it("dragging a backlog task to In progress starts a captain with no plan step", () => {
    const x = at("backlog");
    expect(x.act({ type: "task.move", id: "t1", to: "progress" }).effects[0].kind).toBe("start");
    expect(x.get("t1")).toMatchObject({ stage: "progress", setup: { as: "captain" } });
  });

  describe("which session a backlog card starts", () => {
    /** A card of this difficulty; `held` = done by such a session before, then reopened. */
    function backlog(difficulty?: "hard" | "easy", held?: "captain" | "crew") {
      const x = world();
      x.act({ type: "task.create", title: "A", ...(difficulty ? { difficulty } : {}) });
      if (!held) return x;
      x.act({ type: "task.start", id: "t1", as: held }); x.run("t1", held);
      if (held === "captain") x.act({ type: "task.accept-plan", id: "t1" });
      x.w.lights.t1 = "closed";
      x.act({ type: "task.done", id: "t1" });
      x.act({ type: "task.reopen", id: "t1" });
      expect(x.get("t1").stage).toBe("backlog");
      return x;
    }
    const ROWS = [
      // difficulty, held by, to In progress, to Planning
      ["easy", "crew", "crew", "captain"],
      ["hard", "crew", "crew", "captain"],
      ["easy", "captain", "captain", "captain"],
      ["easy", undefined, "crew", "captain"],
      ["hard", undefined, "captain", "captain"],
      [undefined, undefined, "captain", "captain"],
    ] as const;
    for (const [difficulty, held, progress, planning] of ROWS) {
      const card = `${difficulty ?? "not judged"}, ${held ? `held by a ${held}` : "never held"}`;
      for (const [to, as] of [["progress", progress], ["planning", planning]] as const) it(`${card}: to ${to} starts a ${as}`, () => {
        const x = backlog(difficulty, held);
        x.act({ type: "task.move", id: "t1", to });
        expect(x.get("t1").setup?.as).toBe(as);
        // The same role keeps its session, so the conversation is reopened; another one is a new session.
        expect(x.get("t1").holder?.sessionId).toBe(held === as ? "sess-t1" : undefined);
      });
    }

    it("task start follows the same rule, and a named role still wins", () => {
      for (const [difficulty, held] of [["hard", "crew"], ["easy", "captain"]] as const) {
        const x = backlog(difficulty, held);
        x.act({ type: "task.start", id: "t1" });
        expect(x.get("t1")).toMatchObject({ setup: { as: held }, holder: { sessionId: "sess-t1" } });
        const y = backlog(difficulty, held);
        const other = held === "crew" ? "captain" : "crew";
        y.act({ type: "task.start", id: "t1", as: other });
        expect(y.get("t1").setup?.as).toBe(other);
        expect(y.get("t1").holder).toBeUndefined();
      }
    });

    it("a child card goes to a crew from either column", () => {
      for (const to of ["planning", "progress"] as const) {
        const x = at("progress");
        x.act({ type: "task.create", title: "Child", parent: "t1", difficulty: "hard" });
        x.act({ type: "task.move", id: "t2", to });
        expect(x.get("t2")).toMatchObject({ stage: "progress", setup: { as: "crew" } });
      }
    });

    it("a crew started this way leaves no accepted plan, so a later captain still plans first", () => {
      const x = backlog("easy");
      x.act({ type: "task.move", id: "t1", to: "progress" }); x.run("t1", "crew");
      expect(x.get("t1").plan).toBeUndefined();
      x.act({ type: "task.move", id: "t1", to: "backlog" });
      x.act({ type: "task.move", id: "t1", to: "planning" });
      expect(x.get("t1")).toMatchObject({ stage: "planning", setup: { as: "captain" } });
    });
  });

  it("an open question is answered, not moved away", () => {
    const x = at("progress");
    x.act({ type: "report.ask", id: "t1", question: "A or B?" }, captain("t1"));
    expect(() => x.act({ type: "task.move", id: "t1", to: "progress" })).toThrow(/answer the question first/);
  });
});

describe("pulling back, redo, done, drop", () => {
  const running = () => { const x = world(); x.act({ type: "task.create", title: "A", start: true, difficulty: "hard" }); x.run("t1"); x.act({ type: "task.accept-plan", id: "t1" }); x.engine.internal.settle("alpha", "t1", "m1", "delivered"); return x; };

  it("asks a running session to stop at a safe point and keeps everything", () => {
    const x = running();
    x.act({ type: "task.move", id: "t1", to: "backlog" });
    expect(x.card("t1")).toMatchObject({ column: "backlog", facts: ["stopping"], holder: { name: "t1-x" } });
    const m = x.get("t1").messages.at(-1)!;
    expect(m).toMatchObject({ kind: "stop", state: "pending" });
    x.engine.internal.turnEnded("alpha", "t1"); // a turn that ended before the message arrived
    expect(x.get("t1").stopping).toBeDefined();
    x.engine.internal.settle("alpha", "t1", m.id, "delivered");
    x.engine.internal.turnEnded("alpha", "t1");
    expect(x.get("t1").stopping).toBeUndefined();
  });

  it("redo sends the comment and reopens a closed session", () => {
    const x = running();
    x.act({ type: "report.finished", id: "t1", note: "ok" }, captain("t1"));
    x.w.lights.t1 = "closed";
    const r = x.act({ type: "task.redo", id: "t1", comment: "the total is wrong" });
    expect(r.effects).toEqual([{ kind: "resume", project: "alpha", task: "t1" }]);
    expect(x.get("t1").messages.at(-1)!.text).toContain("the total is wrong");
    expect(x.get("t1").finished).toBeUndefined();
  });

  it("done on a parent closes its finished children and names the open ones and the open PR", () => {
    const x = running();
    for (const [title, step] of [["One", "1"], ["Two", "2"]]) x.engine.internal.crewStarting({ project: "alpha", parent: "t1", title, text: title, step, by: captain("t1") });
    x.run("t2", "crew"); x.run("t3", "crew");
    x.engine.internal.crewEvent(crewRecord("crew-t2", "done"), { type: "task.done", id: "crew-t2", resultRef: "", message: "one is in" });
    x.act({ type: "report.finished", id: "t1", note: "ok", pr: "https://github.com/x/y/pull/7" }, captain("t1"));
    const r = x.act({ type: "task.done", id: "t1" });
    expect(r.message).toBe("t1 is done. Still open: t3 Two. Its PR is still open: https://github.com/x/y/pull/7");
    expect([x.get("t2").stage, x.get("t3").stage]).toEqual(["done", "progress"]);
  });

  it("a dropped task is kept and can come back", () => {
    const x = running();
    x.act({ type: "task.drop", id: "t1" });
    expect(x.get("t1")).toMatchObject({ stage: "dropped", messages: expect.arrayContaining([expect.objectContaining({ kind: "stop" })]) });
    x.act({ type: "task.reopen", id: "t1" });
    expect(x.get("t1").stage).toBe("backlog");
  });

  it("starting a pulled back task again keeps its session, and a stop that did not arrive yet is withdrawn", () => {
    const x = running();
    x.act({ type: "task.move", id: "t1", to: "backlog" });
    x.act({ type: "task.start", id: "t1" });
    expect(x.get("t1").messages.map((m) => [m.kind, m.state]).slice(-2)).toEqual([["stop", "not-delivered"], ["note", "pending"]]);
    expect(x.get("t1")).toMatchObject({ stage: "progress", holder: { sessionId: "sess-t1" } });
  });
});

describe("questions", () => {
  function split() {
    const x = world();
    x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); x.run("t1");
    x.act({ type: "task.accept-plan", id: "t1" });
    x.engine.internal.crewStarting({ project: "alpha", parent: "t1", title: "Child", text: "do it", step: "2.1", by: captain("t1") });
    x.run("t2", "crew");
    const ask = (q: string) => { x.w.now += 1000; const rec = crewRecord("crew-t2", "blocked", { question: q }); x.w.crews["crew-t2"] = rec; x.engine.internal.crewEvent(rec, { type: "task.blocked", id: "crew-t2", reason: "explicit", question: q }); };
    return { ...x, ask };
  }

  it("a crew's question goes to its captain and does not wait for the operator", () => {
    const x = split(); x.ask("Which table?");
    expect(x.get("t2").question).toMatchObject({ for: "captain" });
    expect([x.card("t1").column, x.card("t2").column]).toEqual(["progress", "progress"]);
    x.w.now += 1000;
    x.engine.internal.captainSent("alpha", "t2", "orders", captain("t1"));
    expect(x.get("t2").question).toBeUndefined();
    expect(x.store.events("alpha", { task: "t2" }).at(-1)).toMatchObject({ kind: "question.answered", by: { role: "captain" } });
  });

  it("a patrol asks the captain again, naming the crew and the question; an answered one is not named", () => {
    const x = split(); x.ask("Which table?");
    x.engine.internal.repair("alpha", "t1", "no-report");
    expect(x.get("t1").messages.at(-1)).toMatchObject({ kind: "nudge", from: "patrol", text: expect.stringMatching(/^Your crew on t2 "Child" waits for your answer: Which table\?\nAnswer it with crew_send, or pass it to the operator with report\.pass-up\.\nA patrol found/) });
    x.w.now += 1000;
    x.engine.internal.captainSent("alpha", "t2", "orders", captain("t1"));
    x.engine.internal.repair("alpha", "t1", "no-report");
    expect(x.get("t1").messages.at(-1)?.text).toMatch(/^A patrol found/);
  });

  it("what a patrol tried on the captain is forgotten with each question of its crew, and when it is answered or passed up", () => {
    const x = split();
    const tried = () => { x.engine.internal.repair("alpha", "t1", "no-report"); x.engine.internal.repair("alpha", "t1", "no-report"); x.engine.internal.patrolTold("alpha", "t1", "no-report"); x.engine.internal.patrolTold("alpha", "t1", "dialog"); };
    // Only what a question says something about: a dialog of the captain is still open.
    const left = () => Object.keys(x.get("t1").repairs ?? {});
    tried(); x.ask("Which table?"); expect(left()).toEqual(["dialog"]);
    tried(); x.w.now += 1000; x.engine.internal.captainSent("alpha", "t2", "orders", captain("t1")); expect(left()).toEqual(["dialog"]);
    x.ask("Drop the column?");
    tried(); x.act({ type: "report.pass-up", id: "t2" }, captain("t1")); expect(left()).toEqual(["dialog"]);
  });

  it("a question passed up waits for the operator, and the captain cannot answer it alone", () => {
    const x = split(); x.ask("Drop the column?");
    x.act({ type: "report.pass-up", id: "t2", note: "I would keep it" }, captain("t1"));
    expect(x.card("t2")).toMatchObject({ column: "waiting", waiting: { kind: "question", where: "⚓ alpha:t1-x or 🔧 alpha:t2-x" } });
    x.engine.internal.captainSent("alpha", "t2", "keep it", captain("t1"));
    expect(x.card("t2").column).toBe("waiting");
    x.w.now += 1000;
    x.engine.internal.operatorTyped("alpha", "t1", "keep it");
    x.engine.internal.captainSent("alpha", "t2", "keep it", captain("t1"));
    expect(x.card("t2").column).toBe("progress");
    expect(x.store.events("alpha", { task: "t2" }).at(-1)).toMatchObject({ by: { role: "operator", via: "tab" } });
  });

  it("an answer typed in the crew's tab is shown to the captain", () => {
    const x = split(); x.ask("Drop the column?");
    x.act({ type: "report.pass-up", id: "t2" }, captain("t1"));
    x.w.now += 1000;
    x.engine.internal.operatorTyped("alpha", "t2", "drop it");
    expect(x.get("t2").question).toBeUndefined();
    expect(x.get("t1").messages.at(-1)).toMatchObject({ kind: "note", text: expect.stringContaining("drop it") });
  });

  it("only the captain of a crew passes its question up", () => {
    const x = split(); x.ask("?");
    expect(() => x.act({ type: "report.pass-up", id: "t2" }, { role: "crew", via: "mcp", task: "t2" })).toThrow(/only the captain/);
  });

  it("a permission prompt is no question for the captain", () => {
    const x = split();
    x.engine.internal.crewEvent(crewRecord("crew-t2", "blocked"), { type: "task.blocked", id: "crew-t2", reason: "permission", question: "Bash", permission: true });
    expect(x.get("t2").question).toBeUndefined();
  });

  it("a crew without a captain asks the operator", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", start: true, difficulty: "easy" }); x.run("t1", "crew");
    x.engine.internal.crewEvent(crewRecord("crew-t1", "blocked"), { type: "task.blocked", id: "crew-t1", reason: "explicit", question: "Which?" });
    expect(x.card("t1")).toMatchObject({ column: "waiting", waiting: { kind: "question", where: "🔧 alpha:t1-x" } });
  });
});

describe("two levels", () => {
  it("a child has no child, no goal of its own, and no captain", () => {
    const x = world();
    x.act({ type: "goal.create", text: "G", horizon: "week" });
    x.act({ type: "task.create", title: "P" });
    x.act({ type: "task.create", title: "C", parent: "t1", step: "1" });
    expect(() => x.act({ type: "task.create", title: "D", parent: "t2" })).toThrow(/two levels/);
    expect(() => x.act({ type: "task.link", id: "t2", goal: "g1" })).toThrow(/link its parent t1/);
    expect(() => x.act({ type: "task.start", id: "t2", as: "captain" })).toThrow(/two levels/);
  });
  it("a captain adds children to its own task only", () => {
    const x = world();
    x.act({ type: "task.create", title: "P" }); x.act({ type: "task.create", title: "Q" });
    x.act({ type: "task.create", title: "C", parent: "t1" }, captain("t1"));
    expect(() => x.act({ type: "task.create", title: "C", parent: "t2" }, captain("t1"))).toThrow(/own task only/);
  });
});

describe("own sessions", () => {
  const ref = { sessionId: "own-1", agent: "claude", cwd: "/w", surfaceId: "s", workspaceId: "w" };
  const me = { role: "session", via: "cli", sessionId: "own-1" } as const;
  const takes = (x: ReturnType<typeof world>, what: { id?: string; title?: string }, sessionId = "own-1") =>
    x.act({ type: "session.take", ...what, ...ref, sessionId }, { ...me, sessionId });
  /** What the runtime does next: the session is restarted into its role, with the same conversation or a new one. */
  const restarted = (x: ReturnType<typeof world>, id: string, sessionId = "own-1", startedBy: PlannerActor = { ...me, sessionId }) => {
    x.engine.internal.holder("alpha", id, { role: "captain", name: `${id}-x`, side: `${id}-x`, agent: "claude", sessionId, startedBy, startedAt: x.w.now });
    x.engine.internal.stepOk("alpha", id, "start"); x.engine.internal.stepOk("alpha", id, "pickup"); x.w.lights[id] = "working";
  };
  it("takes a new task as its captain and is restarted into the role; nobody judges how hard it is (t73)", () => {
    const x = world();
    const r = takes(x, { title: "Big thing" });
    expect(r.effects).toEqual([{ kind: "into-role", project: "alpha", task: "t1" }]);
    expect(r.message).toMatch(/as its captain/);
    expect(x.get("t1")).toMatchObject({ stage: "planning", holder: { role: "captain", sessionId: "own-1", pane: { workspaceId: "w", surfaceId: "s" } } });
    expect(x.get("t1").difficulty).toBeUndefined();
  });
  it("takes a backlog task, also an easy one, as its captain, but not one another session holds", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", difficulty: "easy", why: "one line" });
    takes(x, { id: "t1" });
    expect(x.get("t1")).toMatchObject({ stage: "planning", difficulty: "easy", difficultyWhy: "one line", holder: { role: "captain" } });
    x.engine.internal.stepOk("alpha", "t1", "pickup"); x.w.lights.t1 = "idle";
    expect(() => takes(x, { id: "t1" }, "own-2")).toThrow(/is held by captain/);
  });
  it("does not take a step of another card: the refusal names that card, and nothing is written (t73)", () => {
    const x = world();
    x.act({ type: "task.create", title: "Returns flow" }); x.act({ type: "task.create", title: "API", parent: "t1", step: "1" });
    const before = x.get("t2");
    expect(() => takes(x, { id: "t2" })).toThrow('t2 is a step of t1 "Returns flow"; a step is built by a crew of that card\'s captain. Take t1, or have t2 started by its captain.');
    expect(x.get("t2")).toEqual(before);
  });

  describe("building without a plan (t73)", () => {
    const skip = (x: ReturnType<typeof world>, id = "t1", sessionId = "own-1") => x.act({ type: "report.no-plan", id, why: "one label changes" }, { role: "captain", via: "mcp", task: id, sessionId });
    const taken = () => { const x = world(); takes(x, { title: "Rename a label" }); restarted(x, "t1"); return x; };
    it("the captain the operator made says why, and the card is in work with the reason on it", () => {
      const x = taken();
      expect(skip(x).message).toMatch(/Build it now/);
      expect(x.get("t1")).toMatchObject({ stage: "progress", plan: { note: "", skipped: "one label changes", acceptedAt: expect.any(Number) } });
      expect(x.store.events("alpha").at(-1)).toMatchObject({ kind: "plan.skipped", text: "Builds without a plan: one label changes" });
      expect(x.card("t1").waiting).toBeUndefined();
      expect(taskText(x.card("t1"), x.board(), [])).toContain("Plan: builds without one: one label changes");
      expect(taskBrief(x.get("t1"))).toContain("You build it without a plan, as you reported: one label changes");
      // It turned out bigger: a plan as always.
      x.act({ type: "report.plan-ready", id: "t1", note: "three steps" }, captain("t1"));
      expect(x.card("t1")).toMatchObject({ stage: "planning", waiting: { kind: "plan" } });
      expect(x.get("t1").plan!.skipped).toBeUndefined();
    });
    it("holds after its own session is closed and reopened, and not for another session", () => {
      const x = taken(); skip(x);
      restarted(x, "t1");
      expect(x.get("t1")).toMatchObject({ stage: "progress", plan: { skipped: "one label changes" } });
      restarted(x, "t1", "new-1", { role: "daemon", via: "daemon" });
      expect(x.get("t1").stage).toBe("planning"); expect(x.get("t1").plan).toBeUndefined();

      const y = taken(); skip(y);
      y.act({ type: "task.move", id: "t1", to: "backlog" }); y.w.lights.t1 = "closed";
      takes(y, { id: "t1" }, "own-2");
      expect(y.get("t1").stage).toBe("planning"); expect(y.get("t1").plan).toBeUndefined();
    });
    it("is refused for a captain the commander or a rule started", () => {
      const x = world();
      x.act({ type: "task.create", title: "A" }); x.act({ type: "task.start", id: "t1", as: "captain" }); restarted(x, "t1", "own-1", { role: "daemon", via: "daemon" });
      expect(() => skip(x)).toThrow(/only the captain of a session the operator opened/);
      expect(x.get("t1").stage).toBe("planning");
    });
    it("is refused while a plan waits, after one was sent back, and once it is in work", () => {
      const x = taken();
      x.act({ type: "report.plan-ready", id: "t1", note: "three steps" }, captain("t1"));
      expect(() => skip(x)).toThrow(/a plan of t1 waits for the operator/);
      x.act({ type: "task.revise-plan", id: "t1", comment: "two steps" });
      expect(() => skip(x)).toThrow(/sent the plan of t1 back/);
      x.act({ type: "report.plan-ready", id: "t1", note: "two steps" }, captain("t1")); x.act({ type: "task.accept-plan", id: "t1" });
      expect(() => skip(x)).toThrow(/t1 is in In progress, not in Planning/);
    });
    it("is refused for a card that Patrol made, and for anyone but its session", () => {
      const x = taken();
      expect(() => x.act({ type: "report.no-plan", id: "t1", why: "x" })).toThrow(/comes from the session/);
      x.store.put({ ...x.get("t1"), fault: { id: "f-1" } as never });
      expect(() => skip(x)).toThrow(/Patrol made t1/);
    });
    it("is refused on a card automatic mode decides for, which forgets an earlier one when it starts it again", () => {
      const x = taken(); skip(x);
      x.act({ type: "task.move", id: "t1", to: "backlog" }); x.w.lights.t1 = "closed";
      x.act({ type: "goal.create", text: "G", horizon: "week" }); x.act({ type: "task.link", id: "t1", goal: "g1" }); x.act({ type: "goal.order", id: "g1", order: "t1" });
      x.w.workflow = REVIEWED; x.act({ type: "mode.set", mode: "automatic" }); x.act({ type: "goal.include", id: "g1", go: true });
      x.act({ type: "task.start", id: "t1" });
      expect(x.get("t1").stage).toBe("planning"); expect(x.get("t1").plan).toBeUndefined();
      restarted(x, "t1");
      expect(() => skip(x)).toThrow(/automatic mode decides for t1/);
    });
  });
  it("a session without a task can be made one, or ignored", () => {
    const x = world();
    const s = { project: "alpha", agent: "claude", cwd: "/w", light: "idle" as const };
    x.w.loose = [{ ...s, sessionId: "aaaaaaaa-1", name: "notes" }, { ...s, sessionId: "bbbbbbbb-1", name: "try" }, { ...s, sessionId: "bbbbbbbb-2", name: "try 2" }];
    expect(() => x.act({ type: "session.adopt", sessionId: "bbbbbbbb" })).toThrow(/more than one/);
    expect(x.act({ type: "session.adopt", sessionId: "aaaaaaaa" }).effects).toEqual([{ kind: "bind", project: "alpha", task: "t1" }]);
    expect(x.get("t1")).toMatchObject({ stage: "progress", holder: { role: "session", name: "notes" } });
    x.act({ type: "session.dismiss", sessionId: "bbbbbbbb-1" });
    expect(x.store.meta("alpha").dismissed).toEqual(["bbbbbbbb-1"]);
  });
});

describe("events and due dates", () => {
  it("every change is an event with its time and who made it", () => {
    const x = world();
    x.act({ type: "task.create", title: "A" }); x.act({ type: "task.due", id: "t1", due: "2026-12-22" }); x.act({ type: "task.due", id: "t1", due: null });
    expect(kinds(x, "t1")).toEqual(["task.created", "task.due", "task.due"]);
    const e = x.store.events("alpha");
    expect(e.map((v) => v.seq)).toEqual([1, 2, 3]);
    expect(e.every((v) => v.at > 0 && v.by.role === "operator")).toBe(true);
  });
  it("counts each due date that passes once", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", due: "2026-12-22" });
    x.engine.internal.roll("alpha", "2026-12-23"); x.engine.internal.roll("alpha", "2026-12-24");
    expect(x.get("t1").rollovers).toBe(1);
    x.act({ type: "task.due", id: "t1", due: "2026-12-24" });
    x.engine.internal.roll("alpha", "2026-12-24"); expect(x.get("t1").rollovers).toBe(1);
    x.engine.internal.roll("alpha", "2026-12-25"); expect(x.get("t1").rollovers).toBe(2);
  });
});

describe("the shape of an action", () => {
  it("refuses what it does not know", () => {
    expect(() => parseAction({ type: "task.explode" })).toThrow(/unknown action/);
    expect(() => parseAction({ type: "task.done" })).toThrow(/'id' is missing/);
    expect(() => parseAction({ type: "task.due", id: "t1", due: "tomorrow" })).toThrow(/not a day/);
    expect(() => parseAction({ type: "goal.create", text: "x", horizon: "year" })).toThrow(/one of day, week, month/);
    expect(parseAction({ type: "task.due", id: "t1", due: null, extra: 1 })).toEqual({ type: "task.due", id: "t1", due: null });
  });
});

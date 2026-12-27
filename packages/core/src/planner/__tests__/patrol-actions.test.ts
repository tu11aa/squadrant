import { describe, expect, it } from "vitest";
import { CMD, OP, captain, world } from "./helpers.js";

const PATROL = { role: "daemon", via: "patrol" } as const;
const on = (x: ReturnType<typeof world>) => x.act({ type: "mode.set", mode: "patrol" });
const started = (x: ReturnType<typeof world>, role: "captain" | "crew" = "captain") => {
  x.act({ type: "task.create", title: "Login", start: true, difficulty: "hard" });
  x.run("t1", role);
  x.w.lights.t1 = "idle";
};

describe("patrol.run", () => {
  it("is for the operator and the commander, and refused on Manual", () => {
    const x = world();
    expect(() => x.act({ type: "patrol.run" })).toThrow(/Manual/);
    on(x);
    expect(x.act({ type: "patrol.run" }, CMD).effects).toEqual([{ kind: "patrol", project: "alpha" }]);
    expect(() => x.act({ type: "patrol.run" }, captain("t1"))).toThrow(/refused/);
  });
});

describe("task.tell", () => {
  it("sends the card's live session a message from the commander", () => {
    const x = world();
    started(x);
    x.act({ type: "task.tell", id: "t1", text: "Report where you are." }, CMD);
    expect(x.get("t1").messages.at(-1)).toMatchObject({ from: "commander", text: "Report where you are.", state: "pending" });
    x.w.lights.t1 = "closed";
    expect(() => x.act({ type: "task.tell", id: "t1", text: "x" }, CMD)).toThrow(/resume/);
    expect(() => x.act({ type: "task.tell", id: "t1", text: "x" }, captain("t1"))).toThrow(/refused/);
  });
});

describe("a pick by the commander", () => {
  const dialog = () => {
    const x = world();
    started(x, "crew");
    x.w.lights.t1 = "needs";
    return x;
  };
  const named = (x: ReturnType<typeof world>) => x.store.patchMeta("alpha", { patrol: { sent: { cards: [{ task: "t1", cause: "dialog" }] } } });
  const pick = (x: ReturnType<typeof world>, option: string, by = CMD) => x.act({ type: "task.pick", id: "t1", option }, by);

  it("is only for a card of the last patrol message, and only for an option that declines", () => {
    const x = dialog();
    expect(() => pick(x, "3. No, and tell Claude what to do differently")).toThrow(/does not carry answers/);
    named(x);
    for (const grants of ["1. Yes", "2. Yes, and don't ask again", "Allow always", "3"]) expect(() => pick(x, grants)).toThrow(/declines/);
    expect(pick(x, "3. No, and tell Claude what to do differently").effects).toMatchObject([{ kind: "pick" }]);
    expect(x.get("t1").op?.by).toMatchObject({ role: "commander" });
  });
});

describe("a repair", () => {
  it("counts on the record, is marked patrol, and is never the operator's word", () => {
    const x = world();
    on(x); started(x, "crew");
    expect(x.engine.internal.repair("alpha", "t1", "no-report")).toEqual([]);
    const t = x.get("t1");
    expect(t.repairs).toMatchObject({ "no-report": { n: 1 } });
    expect(t.messages.at(-1)).toMatchObject({ kind: "nudge", from: "patrol", state: "pending" });
    expect(t.nudge).toBeDefined();
    const events = x.store.events("alpha").filter((e) => e.by.via === "patrol");
    expect(events.map((e) => e.kind)).toEqual(["patrol.repaired"]);
    expect(t.operatorPrompt).toBeUndefined();
  });

  it("reopens a session that is gone, with what it missed", () => {
    const x = world();
    on(x); started(x); x.w.lights.t1 = "closed";
    expect(x.engine.internal.repair("alpha", "t1", "session-gone")).toEqual([{ kind: "resume", project: "alpha", task: "t1" }]);
    expect(x.get("t1").op).toMatchObject({ what: "reopen", by: PATROL });
  });

  it("sends an undelivered message again, reopening the session when it is closed", () => {
    const x = world();
    on(x); started(x);
    x.act({ type: "task.tell", id: "t1", text: "x" });
    x.engine.internal.settle("alpha", "t1", x.get("t1").messages.at(-1)!.id, "not-delivered", "no socket");
    x.engine.internal.opFailed("alpha", "t1", "message", "no socket");
    expect(x.engine.internal.repair("alpha", "t1", "not-delivered")).toEqual([]);
    expect(x.get("t1").messages.at(-1)).toMatchObject({ state: "pending" });
  });

  it("is forgotten when the card makes progress, not by the repair itself", () => {
    const x = world();
    on(x); started(x);
    x.engine.internal.repair("alpha", "t1", "no-report");
    x.engine.internal.patrolTold("alpha", "t1", "no-life");
    expect(Object.keys(x.get("t1").repairs!)).toEqual(["no-report", "no-life"]);
    x.act({ type: "report.ask", id: "t1", question: "Which?" }, captain("t1"));
    expect(x.get("t1").repairs).toBeUndefined();
    x.engine.internal.repair("alpha", "t1", "no-report");
    x.engine.internal.operatorTyped("alpha", "t1", "go on");
    expect(x.get("t1").repairs).toBeUndefined();
    expect(OP.via).toBe("cli");
  });
});

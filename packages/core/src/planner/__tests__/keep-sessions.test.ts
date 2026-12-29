// #1305 part 2: done and drop can leave the sessions open.
import { describe, expect, it } from "vitest";
import { captain, OP, world } from "./helpers.js";

/** A captain's card t1 with a crew's child t2, both in tabs squadrant opened and both at work. */
function family() {
  const x = world();
  x.act({ type: "task.create", title: "Plan", difficulty: "hard", start: true });
  x.run("t1");
  x.act({ type: "task.create", title: "one", parent: "t1" }, captain("t1"));
  x.act({ type: "task.start", id: "t2" }, captain("t1"));
  x.run("t2", "crew");
  return x;
}

describe.each([["task.done", "Done"], ["task.drop", "Dropped"]] as const)("%s with keepSessions", (type, word) => {
  function ended(keepSessions?: boolean) {
    const x = family();
    if (type === "task.done") x.act({ type: "report.finished", id: "t2", note: "ok" }, { role: "crew", via: "mcp", task: "t2" });
    x.act({ type, id: "t1", ...(keepSessions ? { keepSessions } : {}) }, OP);
    return x;
  }

  it("closes nothing, for the card and the children that end with it, and says so", () => {
    const x = ended(true);
    for (const id of ["t1", "t2"]) {
      expect(x.get(id).closing).toBeUndefined();
      expect(x.get(id).sessionKept).toBe(true);
      expect(x.store.events("alpha", { task: id }).at(-1)!.text).toBe(`${word}. Its session is kept open`);
      expect(x.card(id).facts).toContain("session-open");
    }
    const told = x.get("t1").messages.at(-1)!.text;
    expect(told).toContain("This session stays open.");
    expect(told).not.toContain("closed after that");
  });

  it("without it closes them after their turn, as before", () => {
    const x = ended();
    expect(x.get("t1").closing).toBeDefined();
    expect(x.get("t2").closing).toBeDefined();
    expect(x.get("t1").sessionKept).toBeUndefined();
  });

  it("\"Close session\" closes a kept one later", () => {
    const x = ended(true);
    x.act({ type: "task.close-session", id: "t1" });
    expect(x.get("t1").closing).toMatchObject({ now: true });
  });

  it("reopening takes the mark back; the session is closed with its worktree kept, as for every card in the backlog (#1318)", () => {
    for (const keep of [true, false]) {
      const x = ended(keep);
      x.act({ type: "task.reopen", id: "t1" });
      expect(x.get("t1")).toMatchObject({ stage: "backlog", closing: { by: OP } });
      expect(x.get("t1").sessionKept).toBeUndefined();
      expect(x.get("t1").holder).toBeDefined();
      x.act({ type: "task.start", id: "t1" });
      expect(x.get("t1").closing).toBeUndefined();
    }
  });
});

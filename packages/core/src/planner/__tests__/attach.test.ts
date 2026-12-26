// t37 step 6a: what a card can hold besides web links: related cards, local files and a prototype.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAction } from "../action.js";
import { captain, CMD, OP, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const crew = (task: string) => ({ role: "crew" as const, via: "mcp" as const, task });
/** t1 and t2 captains at work, t3 in the backlog. */
function three() {
  const x = world();
  x.act({ type: "task.create", title: "Login", start: true, difficulty: "hard" }); x.run("t1");
  x.act({ type: "task.create", title: "Logout", start: true, difficulty: "hard" }); x.run("t2");
  x.act({ type: "task.create", title: "Later" });
  return x;
}
const said = (x: World, id: string) => x.get(id).messages.filter((m) => m.text.startsWith("Related card")).map((m) => m.text);

describe("related cards", () => {
  it("are kept on both records as ids, once", () => {
    const x = three();
    expect(x.act({ type: "task.attach", id: "t1", card: "t3" }).message).toContain('Related card t3 "Later": in the backlog');
    expect(x.get("t1").related).toEqual(["t3"]);
    expect(x.get("t3").related).toEqual(["t1"]);
    const events = x.store.events("alpha").length;
    expect(x.act({ type: "task.attach", id: "t3", card: "t1" }).message).toContain("already");
    expect(x.get("t1").related).toEqual(["t3"]);
    expect(x.store.events("alpha").length).toBe(events);
  });
  it("refuses a card that is not there and the card itself", () => {
    const x = three();
    expect(() => x.act({ type: "task.attach", id: "t1", card: "t9" })).toThrow(/no task 't9'/);
    expect(() => x.act({ type: "task.attach", id: "t1", card: "t1" })).toThrow(/itself/);
    expect(x.get("t1").related).toBeUndefined();
  });
  it("is linked by the operator, the commander and a captain for its own card only", () => {
    const x = three();
    x.act({ type: "task.attach", id: "t1", card: "t2" }, captain("t1"));
    x.act({ type: "task.attach", id: "t2", card: "t3" }, CMD);
    expect(() => x.act({ type: "task.attach", id: "t2", card: "t1" }, captain("t1"))).toThrow(/refused/);
    x.act({ type: "task.create", title: "Kid", parent: "t1" });
    expect(() => x.act({ type: "task.attach", id: "t4", card: "t3" }, captain("t1"))).toThrow(/refused/);
    expect(() => x.act({ type: "task.attach", id: "t4", card: "t3" }, crew("t4"))).toThrow(/refused/);
    expect(x.get("t4").related).toBeUndefined();
  });
  it("needs exactly one of url, card and path", () => {
    const x = three();
    expect(() => x.act({ type: "task.attach", id: "t1" })).toThrow(/exactly one/);
    expect(() => x.act({ type: "task.attach", id: "t1", card: "t2", url: "https://x.y/1" })).toThrow(/exactly one/);
    expect(parseAction({ type: "task.attach", id: "t1", card: "t2" })).toEqual({ type: "task.attach", id: "t1", card: "t2" });
  });
  it("tells the sessions at work on both cards when the link is made", () => {
    const x = three();
    x.act({ type: "report.plan-ready", id: "t2", note: "n", path: "/docs/plan.md", proto: "mock" }, captain("t2"));
    x.act({ type: "report.finished", id: "t2", note: "ok", pr: "https://github.com/a/b/pull/7" }, captain("t2"));
    x.act({ type: "task.attach", id: "t1", card: "t2" });
    expect(said(x, "t1")).toEqual(['Related card t2 "Logout": reported finished, PR https://github.com/a/b/pull/7 (open), plan /docs/plan.md, prototype /mock']);
    expect(said(x, "t2")).toEqual(['Related card t1 "Login": in planning']);
  });
  it("does not message the captain that made the link, and reopens no session for it", () => {
    const x = three();
    x.w.lights.t2 = "closed";
    const r = x.act({ type: "task.attach", id: "t1", card: "t2" }, captain("t1"));
    expect(r.effects).toEqual([]);
    expect(r.message).toContain('Related card t2 "Logout"');
    expect(said(x, "t1")).toEqual([]);
    expect(said(x, "t2")).toEqual([]);
  });
  it("gives the lines for a session that starts", () => {
    const x = three();
    expect(x.engine.relatedLines(x.get("t1"))).toEqual([]);
    x.act({ type: "task.attach", id: "t1", card: "t3" });
    expect(x.engine.relatedLines(x.get("t1"))).toEqual(['Related card t3 "Later": in the backlog']);
  });
  it("tells once more when the related card is done, and blocks nothing", () => {
    const x = three();
    x.act({ type: "task.attach", id: "t1", card: "t2" });
    x.act({ type: "report.finished", id: "t2", note: "ok", pr: "https://github.com/a/b/pull/7" }, captain("t2"));
    x.engine.internal.prState("alpha", "t2", "merged");
    x.act({ type: "task.done", id: "t2" });
    expect(said(x, "t1").at(-1)).toBe('Related card t2 "Logout" is done (PR https://github.com/a/b/pull/7, merged).');
    expect(said(x, "t1")).toHaveLength(2);
    expect(x.card("t1").waiting).toBeUndefined();
  });
  it("says nothing about a dropped card", () => {
    const x = three();
    x.act({ type: "task.attach", id: "t1", card: "t2" });
    x.act({ type: "task.drop", id: "t2" });
    expect(said(x, "t1")).toHaveLength(1);
  });
  it("gives the board the other card's id, title and what its light needs", () => {
    const x = three();
    x.act({ type: "task.attach", id: "t1", card: "t2" });
    x.act({ type: "report.ask", id: "t2", question: "A?" }, captain("t2"));
    expect(x.card("t1").relatedCards).toMatchObject([{ id: "t2", title: "Logout", column: "planning", light: "working", waiting: { kind: "question" } }]);
    expect(x.get("t1")).not.toHaveProperty("relatedCards");
    expect(x.card("t3").relatedCards).toBeUndefined();
  });
});

describe("local files", () => {
  it("are kept beside the links, once", () => {
    const x = three();
    const file = join(x.root, "notes.md");
    writeFileSync(file, "n");
    mkdirSync(join(x.root, "run"));
    x.act({ type: "task.attach", id: "t1", path: file, title: "Notes" }, captain("t1"));
    x.act({ type: "task.attach", id: "t1", path: `${join(x.root, "run")}/` });
    expect(x.act({ type: "task.attach", id: "t1", path: file }, OP).message).toContain("already");
    expect(x.get("t1").files).toMatchObject([{ path: file, title: "Notes" }, { path: join(x.root, "run") }]);
    expect(x.get("t1").links).toBeUndefined();
    expect(x.store.events("alpha", { task: "t1" }).at(-1)).toMatchObject({ kind: "task.attached" });
  });
  it("a crew attaches to its own card", () => {
    const x = three();
    x.act({ type: "task.create", title: "Kid", parent: "t1" });
    x.act({ type: "task.attach", id: "t4", path: x.root }, crew("t4"));
    expect(x.get("t4").files).toHaveLength(1);
  });
  it("refuses a path that is not there, or not absolute", () => {
    const x = three();
    expect(() => x.act({ type: "task.attach", id: "t1", path: join(x.root, "gone") })).toThrow(/is not there/);
    expect(() => x.act({ type: "task.attach", id: "t1", path: "package.json" })).toThrow(/absolute/);
    expect(x.get("t1").files).toBeUndefined();
  });
});

describe("a prototype with the plan", () => {
  it("is kept beside the plan's path", () => {
    const x = three();
    x.act(parseAction({ type: "report.plan-ready", id: "t1", note: "n", path: "plan.md", proto: "mock/" }), captain("t1"));
    expect(x.get("t1").plan).toMatchObject({ path: "plan.md", proto: "mock/" });
  });
});

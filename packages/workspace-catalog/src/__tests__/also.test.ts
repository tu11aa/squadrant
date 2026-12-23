import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@squadrant/shared", async (orig) => ({
  ...(await orig<typeof import("@squadrant/shared")>()),
  loadConfig: () => ({ projects: { alpha: { group: "duo" }, demo: { group: "duo" }, solo: {}, duo2: { group: "solo" } } }),
}));
import { runAction } from "../actions.js";
import { addItem, alsoOf, findItems, setAlso } from "../catalog.js";
import { allRoots } from "../kinds.js";
import { applyMoves, toMove } from "../move.js";
import { renderPage } from "../page.js";
import { PAGE_SCRIPT } from "../page-client.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); w.ctx.roots = allRoots(w.ctx.kinds, ["alpha", "demo", "solo", "duo2"]); });
afterEach(() => { w.dispose(); });

const doc = (rel = "alpha/spec/plan.md") => addItem(w.ctx, w.put(rel));
const stored = (id: string) => w.ctx.store.get(id)!.meta.also;

describe("also for", () => {
  it("replaces the list without the home project, records it, and refuses a project that is not there", () => {
    const a = doc();
    setAlso(w.ctx, a.id, ["solo", "alpha", "demo", "solo"]);
    expect(stored(a.id)).toBe("solo demo");
    expect(w.ctx.store.events(a.id).at(-1)).toMatchObject({ type: "updated", detail: { also: ["solo", "demo"] } });
    expect(() => setAlso(w.ctx, a.id, ["nope"])).toThrow('no project "nope"; projects: alpha, demo, duo2, solo');
    expect(stored(a.id)).toBe("solo demo");
    setAlso(w.ctx, a.id, []);
    expect(alsoOf(w.ctx.store.get(a.id)!)).toEqual([]);
  });

  it("add takes a project, or a group for its other projects; a project name wins over a group name", () => {
    const a = doc();
    const add = (also: string[]) => addItem(w.ctx, a.location, { also });
    expect(add(["duo"]).meta.also).toBe("demo");
    expect(add(["solo"]).meta.also).toBe("demo solo"); // the project "solo", not the group of duo2
    expect(() => add(["nope"])).toThrow('no project or group "nope"; projects: alpha, demo, duo2, solo; groups: duo, solo');
  });

  it("find by project matches the home project and the others", () => {
    const a = doc(), b = doc("demo/spec/plan.md");
    setAlso(w.ctx, a.id, ["demo"]);
    const ids = (project: string) => findItems(w.ctx, ["plan"], { project }).items.map((i) => i.id).sort();
    expect(ids("demo")).toEqual([a.id, b.id].sort());
    expect(ids("alpha")).toEqual([a.id]);
    expect(ids("solo")).toEqual([]);
    expect(w.ctx.store.list({ project: "demo" }).map((i) => i.id)).toEqual([b.id]);
  });

  it("a move into one of those projects leaves it out", () => {
    const a = doc();
    setAlso(w.ctx, a.id, ["demo", "solo"]);
    w.put("demo/x.md");
    applyMoves(w.ctx, [toMove(a.location, w.ws + "/demo/artifacts/specs/plan.md")], { recent: true });
    const moved = w.ctx.store.get(a.id)!;
    expect(moved.project).toBe("demo");
    expect(alsoOf(moved)).toEqual(["solo"]);
  });

  it("the action sets the list and takes real projects only", () => {
    const a = doc();
    const act = (projects: unknown) => runAction(w.ctx, "also", { id: a.id, projects });
    expect(act(["demo"])).toEqual({ ok: true, message: "Also for: demo" });
    expect(act(["duo"])).toMatchObject({ ok: false, message: expect.stringContaining("no project") });
    expect(act("demo")).toMatchObject({ ok: false });
    expect(stored(a.id)).toBe("demo");
    expect(act([])).toEqual({ ok: true, message: "Only for alpha" });
  });

  it("the page's project filter counts and shows both, and the totals count a document once", () => {
    const a = doc(), b = doc("demo/spec/other.md");
    setAlso(w.ctx, a.id, ["solo", "demo"]);
    const data = JSON.parse(renderPage(w.ctx, w.ctx.kinds, "panel").match(/id="data">(.*?)<\/script>/s)![1]);
    expect(data.items.find((i: { id: string }) => i.id === a.id).also).toEqual(["solo", "demo"]);
    expect(data.projectGroups).toMatchObject({ alpha: "duo", demo: "duo" });
    const cut = (from: string, to: string) => PAGE_SCRIPT.slice(PAGE_SCRIPT.indexOf(from), PAGE_SCRIPT.indexOf(to));
    const compute = (projects: string[]) => vm.runInNewContext(
      cut("const projectsOf=", "/* The features of the chosen") + cut("const src=", "const total=") + cut("const WHEN=", "const VIEWS=") + cut("function compute(", "function rail(")
      + ";const r=compute();JSON.stringify({p:r.c.p,rows:r.rows.map(i=>i.id),all:PROJECTS})",
      { ITEMS: data.items.map((i: object) => ({ ...i, age: 0, hay: "" })), st: { q: "", when: "any", sort: "updated", projects: new Set(projects), kinds: new Set(), features: new Set(), off: new Set(), status: new Set(["current"]) } });
    const none = JSON.parse(compute([]));
    expect(none.all).toEqual(["alpha", "demo", "solo"]);
    expect(none.p).toEqual({ alpha: 1, demo: 2, solo: 1 });
    expect(none.rows.sort()).toEqual([a.id, b.id].sort());
    expect(JSON.parse(compute(["solo"])).rows).toEqual([a.id]);
  });
});

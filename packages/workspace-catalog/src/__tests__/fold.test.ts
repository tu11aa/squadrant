// A folder that comes to count as one document takes over the entries of the files in it.
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addItem, showItem } from "../catalog.js";
import { applyMoves, toMove } from "../move.js";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => w.dispose());
const live = () => w.ctx.store.list({ status: ["current", "superseded", "expired"] });
const listed = () => live().map((i) => path.relative(w.ws, i.location)).sort();

it("a folder moved into the home of its kind is listed once; the files' entries keep title, notes, kind and history", () => {
  const a = w.put("alpha/artifacts/odd/a.md"), b = w.put("alpha/artifacts/odd/deep/b.md");
  const child = addItem(w.ctx, a, { kind: "spec", title: "Panels", meta: { pr: "12" } });
  addItem(w.ctx, b, { kind: "research" });
  applyMoves(w.ctx, [toMove("alpha/artifacts/odd", "alpha/artifacts/reports/odd")], { recent: true });
  scan(w.ctx);
  expect(listed()).toEqual(["alpha/artifacts/reports/odd"]);
  const folder = live()[0];
  expect(w.ctx.store.get(child.id)).toMatchObject({ status: "deleted", title: "Panels", kind: "spec", meta: { pr: "12" } });
  expect(showItem(w.ctx, child.id).events.map((e) => e.type)).toEqual(["created", "moved", "deleted"]);
  expect(showItem(w.ctx, child.id).events.at(-1)!.detail).toMatchObject({ into: folder.id });
  expect(showItem(w.ctx, folder.id).events.filter((e) => e.detail.folded).map((e) => e.detail.title).sort()).toEqual(["Panels", "deep"]);
  const events = w.ctx.store.events().length;
  scan(w.ctx);
  expect(w.ctx.store.events()).toHaveLength(events);
});

it("a file the operator keeps stays listed inside a folder that can be swept", () => {
  const a = w.put("alpha/artifacts/odd/a.md");
  addItem(w.ctx, a, { kind: "spec" });
  addItem(w.ctx, path.dirname(a), { kind: "scratch" });
  scan(w.ctx);
  expect(listed()).toEqual(["alpha/artifacts/odd", "alpha/artifacts/odd/a.md"]);
});

// A folder that comes to count as one document takes over the entries of the files in it.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addItem, findItems, showItem, supersede } from "../catalog.js";
import { applyMoves, toMove } from "../move.js";
import { renderPage } from "../page.js";
import { PAGE_SCRIPT } from "../page-client.js";
import { createWorkspacePanel } from "../panel.js";
import { scan } from "../scan.js";
import { newDocuments } from "../turn.js";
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

it("a folder moved by hand into the home of its kind keeps its files' titles", () => {
  const child = addItem(w.ctx, w.put("alpha/artifacts/odd/a.md"), { kind: "spec", title: "Alpha spec", meta: { pr: "12" } });
  const unsorted = addItem(w.ctx, w.put("alpha/artifacts/odd/b.md"), { title: "Beta spec", proposeKind: "cv" });
  fs.mkdirSync(path.join(w.ws, "alpha/artifacts/reports"), { recursive: true });
  fs.renameSync(path.join(w.ws, "alpha/artifacts/odd"), path.join(w.ws, "alpha/artifacts/reports/odd"));
  expect(scan(w.ctx)).toMatchObject({ created: 1, moved: 2, missing: 0 });
  expect(listed()).toEqual(["alpha/artifacts/reports/odd"]);
  const folder = live()[0];
  for (const [title, file, id] of [["Alpha spec", "a.md", child.id], ["Beta spec", "b.md", unsorted.id]]) {
    const r = findItems(w.ctx, [title]);
    expect(r.items.map((i) => i.id), title).toEqual([folder.id]);
    expect(r.inner[folder.id]).toEqual([file]);
    expect(showItem(w.ctx, id).events.at(-1)!.detail).toMatchObject({ into: folder.id });
  }
  expect(findItems(w.ctx, ["alpha/artifacts/odd/a.md"]).items.map((i) => i.id)).toEqual([folder.id]);
  const events = w.ctx.store.events().length;
  scan(w.ctx);
  expect(w.ctx.store.events()).toHaveLength(events);
});

it.each([
  ["workspace add", (to: string) => { addItem(w.ctx, to); }],
  ["a Write into it", (to: string) => { addItem(w.ctx, path.join(to, "a.md"), { meta: { session: "s1" } }); }],
  ["the turn-end check", () => { newDocuments(w.ctx, 0, "s1", () => true); }],
])("a folder moved by hand keeps its files' titles when %s listed it before the scan", (_name, list) => {
  addItem(w.ctx, w.put("alpha/artifacts/odd/a.md"), { kind: "spec", title: "Alpha spec" });
  const to = path.join(w.ws, "alpha/artifacts/reports/odd");
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(path.join(w.ws, "alpha/artifacts/odd"), to);
  list(to);
  const n = { created: 0, moved: 1, missing: 0 };
  expect(scan(w.ctx, { dryRun: true })).toMatchObject(n);
  expect(scan(w.ctx)).toMatchObject(n);
  expect(listed()).toEqual(["alpha/artifacts/reports/odd"]);
  const r = findItems(w.ctx, ["Alpha spec"]);
  expect(r.items.map((i) => i.id)).toEqual([live()[0].id]);
  expect(r.inner[live()[0].id]).toEqual(["a.md"]);
});

it.each([
  ["a folder that was already one document", "alpha/artifacts/reports/odd", "alpha/artifacts/research/odd"],
  ["a single file", "alpha/artifacts/reports/one.md", "alpha/artifacts/research/one.md"],
])("%s, moved by hand and listed before the scan, stays one entry with its titles", (_name, from, into) => {
  const folder = !from.endsWith(".md");
  if (folder) {
    addItem(w.ctx, w.put("alpha/artifacts/odd/a.md"), { kind: "spec", title: "Alpha spec" });
    applyMoves(w.ctx, [toMove("alpha/artifacts/odd", from)], { recent: true });
  } else w.put(from);
  scan(w.ctx);
  const old = addItem(w.ctx, path.join(w.ws, from), { title: "Own title", meta: { pr: "12" } });
  const to = path.join(w.ws, into);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(path.join(w.ws, from), to);
  newDocuments(w.ctx, 0, "s1", () => true);
  const n = { created: 0, moved: 1, missing: 0 };
  expect(scan(w.ctx, { dryRun: true })).toMatchObject(n);
  expect(scan(w.ctx)).toMatchObject(n);
  expect(live()).toMatchObject([{ id: old.id, location: to, title: "Own title", kind: old.kind, missing: false, meta: { pr: "12" } }]);
  for (const words of folder ? ["Own title", "Alpha spec"] : ["Own title"]) expect(findItems(w.ctx, [words]).items.map((i) => i.id)).toEqual([old.id]);
});

it("what `add` said about the new place wins over the old entry", () => {
  const old = addItem(w.ctx, w.put("alpha/artifacts/reports/one.md"), { title: "Old title", meta: { pr: "12" } });
  const to = path.join(w.ws, "alpha/artifacts/research/one.md");
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(old.location, to);
  addItem(w.ctx, to, { kind: "spec", title: "New title", meta: { task: "t1" } });
  scan(w.ctx);
  expect(live()).toMatchObject([{ id: old.id, location: to, title: "New title", kind: "spec", meta: { pr: "12", task: "t1" } }]);
});

it("a file that stays listed inside a swept folder moves with it, and content found twice moves nowhere", () => {
  const kept = addItem(w.ctx, w.put("alpha/artifacts/odd/a.md", "one"), { kind: "spec", title: "Kept" });
  const twice = addItem(w.ctx, w.put("alpha/artifacts/odd/b.md", "two"), { kind: "spec", title: "Twice" });
  w.put("alpha/artifacts/odd/c.md", "two");
  fs.mkdirSync(path.join(w.ws, "alpha/artifacts/tmp"), { recursive: true });
  fs.renameSync(path.join(w.ws, "alpha/artifacts/odd"), path.join(w.ws, "alpha/artifacts/tmp/odd"));
  expect(scan(w.ctx)).toMatchObject({ moved: 1, missing: 1 });
  expect(w.ctx.store.get(kept.id)).toMatchObject({ status: "current", missing: false, location: path.join(w.ws, "alpha/artifacts/tmp/odd/a.md") });
  expect(w.ctx.store.get(twice.id)).toMatchObject({ missing: true });
});

it("old paths, and the path of a file inside, still find the folder", () => {
  const a = w.put("alpha/artifacts/odd/a.md");
  addItem(w.ctx, a, { kind: "spec" });
  const go = (from: string, to: string) => applyMoves(w.ctx, [toMove(from, to)], { recent: true });
  go("alpha/artifacts/odd", "alpha/artifacts/reports/odd");
  scan(w.ctx);
  go("alpha/artifacts/reports/odd", "demo/artifacts/reports/odd2");
  const folder = [live()[0].id];
  for (const p of ["alpha/artifacts/odd", "alpha/artifacts/odd/a.md", "alpha/artifacts/reports/odd/a.md", "demo/artifacts/reports/odd2/a.md"]) {
    expect(findItems(w.ctx, [p]).items.map((i) => i.id), p).toEqual(folder);
  }
  expect(findItems(w.ctx, ["demo/artifacts/reports/odd2/gone.md"]).items).toEqual([]);
});

it("the path of a file that was never moved finds the folder that took its entry", () => {
  const a = w.put("alpha/artifacts/odd/a.md");
  addItem(w.ctx, a, { kind: "spec" });
  const folder = addItem(w.ctx, path.dirname(a), { kind: "report" });
  scan(w.ctx);
  expect(findItems(w.ctx, ["alpha/artifacts/odd/a.md"]).items.map((i) => i.id)).toEqual([folder.id]);
});

it("a file the operator keeps stays listed inside a folder that can be swept", () => {
  const a = w.put("alpha/artifacts/odd/a.md");
  addItem(w.ctx, a, { kind: "spec" });
  addItem(w.ctx, path.dirname(a), { kind: "scratch" });
  scan(w.ctx);
  expect(listed()).toEqual(["alpha/artifacts/odd", "alpha/artifacts/odd/a.md"]);
});

/** Two files, "Alpha spec" with a note and a feature, and a plain one; their folder then becomes one report. */
function folded(): string {
  const a = w.put("alpha/artifacts/odd/a.md");
  addItem(w.ctx, a, { kind: "spec", title: "Alpha spec", meta: { task: "t77", pr: "12", features: "billing" } });
  addItem(w.ctx, w.put("alpha/artifacts/odd/b.md"), { kind: "brief", title: "Other" });
  go("alpha/artifacts/odd", "alpha/artifacts/reports/odd");
  return live()[0].id;
}
function go(from: string, to: string) { applyMoves(w.ctx, [toMove(from, to)], { recent: true }); scan(w.ctx); }
const found = (words: string[], o: Parameters<typeof findItems>[2] = {}) => {
  const r = findItems(w.ctx, words, o);
  return r.items.map((i) => [i.id, r.inner[i.id] ?? []]);
};

it("a file's title, notes and kind still find it once its folder is one document, and the file is named", () => {
  const id = folded();
  for (const words of [["Alpha", "spec"], ["t77"], ["billing"], ["odd", "alpha spec"], ["alpha spec", "a.md"]]) expect(found(words), words.join(" ")).toEqual([[id, ["a.md"]]]);
  expect(found(["Other"])).toEqual([[id, ["b.md"]]]);
  expect(found(["Alpha spec", "Other"])).toEqual([]);
  expect(found(["nowhere"])).toEqual([]);
});

it("a file nobody had sorted answers too, whether its folder was moved or given a kind where it is", () => {
  const a = addItem(w.ctx, w.put("alpha/artifacts/odd/a.md"), { title: "Alpha spec", proposeKind: "cv", meta: { task: "t77" } });
  go("alpha/artifacts/odd", "alpha/artifacts/reports/odd");
  const b = addItem(w.ctx, w.put("alpha/artifacts/misc/b.md"), { title: "Beta spec", meta: { features: "billing" } });
  const misc = addItem(w.ctx, path.join(w.ws, "alpha/artifacts/misc"), { kind: "report" });
  scan(w.ctx);
  expect(listed()).toEqual(["alpha/artifacts/misc", "alpha/artifacts/reports/odd"]);
  const odd = live().find((i) => i.id !== misc.id)!;
  for (const words of [["Alpha spec"], ["t77"]]) expect(found(words), words[0]).toEqual([[odd.id, ["a.md"]]]);
  for (const words of [["Beta spec"], ["billing"]]) expect(found(words), words[0]).toEqual([[misc.id, ["b.md"]]]);
  for (const [entry, folder] of [[a, odd], [b, misc]]) {
    expect(w.ctx.store.get(entry.id)).toMatchObject({ status: "deleted", inbox: false });
    expect(showItem(w.ctx, entry.id).events.filter((e) => e.type === "deleted").map((e) => e.detail.into)).toEqual([folder.id]);
    expect(showItem(w.ctx, folder.id).events.filter((e) => e.detail.folded).map((e) => e.detail.folded)).toEqual([entry.id]);
  }
});

it("an old version does not answer for the folder, as it did not before", () => {
  const old = addItem(w.ctx, w.put("alpha/artifacts/odd/old.md"), { kind: "spec", title: "Alpha spec, first" });
  const next = addItem(w.ctx, w.put("alpha/artifacts/odd/new.md"), { kind: "spec", title: "Alpha spec" });
  supersede(w.ctx, next.id, old.id);
  go("alpha/artifacts/odd", "alpha/artifacts/reports/odd");
  expect(found(["Alpha spec"])).toEqual([[live()[0].id, ["new.md"]]]);
  expect(found(["Alpha spec, first"])).toEqual([]);
});

it("the filters take the folder's own kind and feature, or those of the file", () => {
  const id = folded();
  for (const o of [{ kind: "spec" }, { kind: "report" }, { feature: "billing" }, { kind: "spec", feature: "billing", project: "alpha" }]) {
    expect(found(["Alpha spec"], o), JSON.stringify(o)).toEqual([[id, ["a.md"]]]);
  }
  for (const o of [{ kind: "brief" }, { feature: "other" }, { project: "demo" }]) expect(found(["Alpha spec"], o), JSON.stringify(o)).toEqual([]);
});

it("the file is named where it is now: after the folder moved on, and after a larger folder took it over", () => {
  const id = folded();
  go("alpha/artifacts/reports/odd", "demo/artifacts/big/odd2");
  expect(found(["Alpha spec"], { project: "demo" })).toEqual([[id, ["a.md"]]]);
  go("demo/artifacts/big", "demo/artifacts/reports/big");
  const big = live()[0];
  expect(listed()).toEqual(["demo/artifacts/reports/big"]);
  expect(found(["Alpha spec"])).toEqual([[big.id, ["odd2/a.md"]]]);
});

it("a file that is gone from the folder does not answer any more", () => {
  const id = folded();
  fs.rmSync(path.join(w.ctx.store.get(id)!.location, "a.md"));
  scan(w.ctx);
  expect(found(["Alpha spec"])).toEqual([]);
  expect(found(["Other"])).toEqual([[id, ["b.md"]]]);
});

it("the search box of the page finds the folder by them too", () => {
  const id = folded();
  const data = JSON.parse(renderPage(w.ctx, w.ctx.kinds, "panel").match(/id="data">(.*?)<\/script>/s)![1]);
  const cut = (from: string, to: string) => PAGE_SCRIPT.slice(PAGE_SCRIPT.indexOf(from), PAGE_SCRIPT.indexOf(to));
  const search = (q: string) => JSON.parse(vm.runInNewContext(
    cut("const ITEMS=", "/* A filter on a project") + cut("const projectsOf=", "/* The features of the chosen") + cut("const src=", "const total=")
    + cut("const WHEN=", "const VIEWS=") + cut("function compute(", "function rail(") + ";JSON.stringify(compute().rows.map(i=>[i.id,i.in]))",
    { D: data, days: () => 0, st: { q, when: "any", sort: "updated", projects: new Set(), kinds: new Set(), features: new Set(), off: new Set(), status: new Set(["current"]) } }));
  for (const q of ["alpha spec", "t77", "#12", "odd/a.md", "billing", "odd spec"]) expect(search(q), q).toEqual([[id, ["a.md"]]]);
  for (const q of ["alpha spec other", "# other"]) expect(search(q), q).toEqual([]);
});

it("the panel opens what the search names, also a file that is no document by its name, and a folder that was one", async () => {
  addItem(w.ctx, w.put("alpha/artifacts/big/data.json", '{"a":1}'), { kind: "source", title: "Numbers" });
  addItem(w.ctx, path.dirname(w.put("alpha/artifacts/big/old/a.md")), { kind: "report", title: "Old one" });
  w.put("alpha/artifacts/big/plain.json");
  go("alpha/artifacts/big", "alpha/artifacts/reports/big");
  const id = live()[0].id, panel = createWorkspacePanel(async () => {});
  const open = async (file: string) => panel.get!(`item/${id}`, new URLSearchParams({ file }));
  expect(found(["Numbers"])).toEqual([[id, ["data.json"]]]);
  expect(found(["Old one"])).toEqual([[id, ["old"]]]);
  expect(String((await open("data.json"))!.body)).toBe('{"a":1}');
  expect(String((await open("old"))!.body)).toContain("a.md");
  expect(await open("plain.json")).toBeNull();
  const old = path.join(live()[0].location, "old");
  fs.rmSync(old, { recursive: true });
  fs.symlinkSync(w.ws, old);
  expect(await open("old")).toBeNull();
});

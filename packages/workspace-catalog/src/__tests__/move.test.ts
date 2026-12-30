import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addItem, findItems } from "../catalog.js";
import { listFiles } from "../fingerprint.js";
import { applyMoves, movedTo, planMoves, readMoves, toMove, undoMoves } from "../move.js";
import { scan } from "../scan.js";
import { FILING_LOG } from "../store.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => {
  w = world();
  // Each apply names its undo list after the time: two inside one millisecond would collide here (never from the CLI, one apply per run).
  let tick = 0;
  w.ctx.now = () => new Date(Date.now() + tick++);
});
afterEach(() => { w.dispose(); });
const at = (rel: string) => w.ctx.store.byLocation(path.join(w.ws, rel));
const tree = () => Object.fromEntries(listFiles(w.ws).map((f) => [f, fs.readFileSync(path.join(w.ws, f), "utf8")]));
const problems = (from: string, to: string, o = {}) => planMoves(w.ctx, [toMove(from, to)], o)[0].problem;

it("moves a file, a folder item and a folder of documents with their entries; the undo list puts everything back", () => {
  const files = ["alpha/artifacts/daily-logs/1.md", "alpha/artifacts/daily-logs/deep/2.md", "alpha/tools/check/run.mjs", "alpha/loose.md", "alpha/artifacts/crew-reports/r/a.md"];
  for (const f of files) w.put(f, f, 1);
  scan(w.ctx);
  const before = tree(), ids = w.ctx.store.list().map((i) => [i.id, i.location, i.project]).sort(), r = at("alpha/artifacts/crew-reports/r")!;
  const list = w.put("moves.txt", ["# comment", "", "alpha/artifacts/daily-logs\talpha/artifacts/logs", "alpha/tools/check\talpha/artifacts/tools/", "alpha/loose.md\tdemo/artifacts/specs/loose.md", "alpha/artifacts/crew-reports/r\talpha/artifacts/reports/r"].join("\n"));
  delete (before as Record<string, string>)["moves.txt"];
  const plan = planMoves(w.ctx, readMoves(list));
  expect(plan.map((p) => [p.documents, p.problem])).toEqual([[2, null], [1, null], [1, null], [1, null]]);
  expect(at("alpha/loose.md")).toBeDefined();
  const done = applyMoves(w.ctx, readMoves(list));
  expect(done).toMatchObject({ moved: 4, documents: 5 });
  expect([at("alpha/artifacts/logs/deep/2.md")?.kind, at("alpha/artifacts/tools/check")?.kind, at("demo/artifacts/specs/loose.md")]).toMatchObject(["log", "tool", { kind: "spec", inbox: false, project: "demo" }]);
  expect(fs.existsSync(path.join(w.ws, "alpha/tools"))).toBe(false);
  expect(scan(w.ctx)).toMatchObject({ created: 0, moved: 0, missing: 0 });
  expect(at("alpha/artifacts/reports/r")!.id).toBe(r.id);

  fs.rmSync(list);
  expect(undoMoves(w.ctx, done.list)).toMatchObject({ moved: 4, documents: 5, skipped: 0 });
  expect(tree()).toEqual(before);
  expect(w.ctx.store.list().map((i) => [i.id, i.location, i.project]).sort()).toEqual(ids);
  expect(undoMoves(w.ctx, done.list)).toMatchObject({ moved: 0, skipped: 4 });
});

it("the old path answers: in find, for a file inside a folder item, and after a second move", () => {
  w.put("alpha/artifacts/crew-reports/r/a.md", "x", 1);
  scan(w.ctx);
  const id = at("alpha/artifacts/crew-reports/r")!.id, old = path.join(w.ws, "alpha/artifacts/crew-reports/r");
  const go = (from: string, to: string) => applyMoves(w.ctx, [toMove(from, to)]);
  go("alpha/artifacts/crew-reports/r", "alpha/artifacts/reports/r");
  go("alpha/artifacts/reports/r", "demo/artifacts/reports/r2");
  expect(movedTo(w.ctx, old + "/a.md")).toBe(path.join(w.ws, "demo/artifacts/reports/r2/a.md"));
  for (const p of [old, old + "/a.md", "alpha/artifacts/crew-reports/r/a.md"]) expect(findItems(w.ctx, [p]).items.map((i) => i.id)).toEqual([id]);
  expect(findItems(w.ctx, ["alpha/artifacts/crew-reports"]).items.map((i) => i.id)).toEqual([id]); // the folder it was in
  expect(movedTo(w.ctx, path.join(w.ws, "alpha/never.md"))).toBeNull();
  expect(findItems(w.ctx, ["alpha/never.md"]).items).toEqual([]);
});

it("refuses to overwrite, to leave the workspace, to touch squadrant's own files, and what changed just now; then nothing moves", () => {
  w.put("alpha/a.md", "a", 1); w.put("alpha/b.md", "b", 1); w.put("alpha/new.md"); w.put("alpha/handoffs/h.json", "h", 1); w.put("alpha/artifacts/x.md", "x", 1);
  scan(w.ctx);
  expect(problems("alpha/a.md", "alpha/b.md")).toMatch(/already/);
  expect(problems("alpha/none.md", "alpha/c.md")).toBe("no such file");
  expect(problems("alpha/a.md", "/no-workspace-here/a.md")).toMatch(/not in a project/);
  expect(problems("alpha/a.md", "nowhere/a.md")).toMatch(/not in a project/);
  expect(problems("alpha/handoffs/h.json", "alpha/h.json")).toMatch(/owns it/);
  expect(problems("alpha/a.md", "alpha/handoffs/a.md")).toMatch(/owns it/);
  expect(problems("alpha", "demo/alpha")).toMatch(/not a document/);
  expect(problems("alpha/artifacts", "demo/artifacts/old")).toMatch(/not a document/);
  expect(problems("alpha/new.md", "alpha/c.md")).toMatch(/changed 0 minutes ago \(limit 10\)/);
  expect(problems("alpha/new.md", "alpha/c.md", { recent: true })).toBeNull();
  const twice = [toMove("alpha/a.md", "alpha/c.md"), toMove("alpha/b.md", "alpha/c.md")];
  expect(planMoves(w.ctx, twice).map((p) => p.problem)).toEqual(Array(2).fill("another line moves to the same place"));
  const before = tree();
  expect(() => applyMoves(w.ctx, [toMove("alpha/a.md", "alpha/c.md"), toMove("alpha/b.md", "alpha/artifacts/x.md")])).toThrow(/nothing was moved:\n.*b\.md: there is something/);
  expect(tree()).toEqual(before);
  expect(() => readMoves(w.put("l.txt", "only one"))).toThrow(/l\.txt:1/);
});

it("a move that fails half way leaves an undo list that works", () => {
  w.put("alpha/a.md", "a", 1); w.put("alpha/b.md", "b", 1);
  scan(w.ctx);
  const update = w.ctx.store.update;
  w.ctx.store.update = ((id, patch, ...rest) => { if (String(patch.location).endsWith("/b2.md")) throw new Error("disk full"); return update(id, patch, ...rest); }) as typeof update;
  expect(() => applyMoves(w.ctx, [toMove("alpha/a.md", "alpha/a2.md"), toMove("alpha/b.md", "alpha/b2.md")])).toThrow("disk full");
  w.ctx.store.update = update;
  expect(fs.readdirSync(path.join(w.ws, "alpha")).sort()).toEqual(["a2.md", "b.md"]);
  const dir = path.join(w.ws, ".catalog/moves");
  expect(undoMoves(w.ctx, path.join(dir, fs.readdirSync(dir)[0]))).toMatchObject({ moved: 1, skipped: 1 });
  expect(fs.readdirSync(path.join(w.ws, "alpha")).sort()).toEqual(["a.md", "b.md"]);
  expect(at("alpha/b.md")).toBeDefined();
});

it("filing log: one line per document filed, sorted or moved; nothing for a change that was rolled back", () => {
  const p = w.put("alpha/a.md", "a", 1), i = addItem(w.ctx, p);
  addItem(w.ctx, p, { title: "A" });
  addItem(w.ctx, p, { kind: "spec" });
  applyMoves(w.ctx, [toMove("alpha/a.md", "alpha/artifacts/specs/")]);
  expect(() => w.ctx.store.transaction(() => { addItem(w.ctx, w.put("alpha/b.md")); throw new Error("no"); })).toThrow("no");
  const lines = fs.readFileSync(path.join(w.ws, ".catalog", FILING_LOG), "utf8").trim().split("\n").map((l) => l.split("\t").slice(1));
  const to = path.join(w.ws, "alpha/artifacts/specs/a.md");
  expect(lines).toEqual([["filed", i.id, "unsorted", p, "by user:t"], ["sorted", i.id, "spec", p, "from unsorted", "by user:t"], ["moved", i.id, "spec", to, `from ${p}`, "by user:t"]]);
});

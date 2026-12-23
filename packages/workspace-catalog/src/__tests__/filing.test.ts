import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addItem, showItem } from "../catalog.js";
import { fileDocument, undoFiling } from "../filing.js";
import { scan } from "../scan.js";
import { DEFAULT_KINDS_YAML, parseKinds } from "../kinds.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world({ kinds: parseKinds(DEFAULT_KINDS_YAML.replace("features: {}", "features: { alpha: [order] }"), "x") }); w.at(new Date(2026, 11, 22, 9)); });
afterEach(() => { w.dispose(); });
const bytes = (s: string) => new TextEncoder().encode(s);
const rel = (p: string) => path.relative(w.ws, p);

it("files dropped bytes and a local path into their place; the original stays, a second one gets its own name", () => {
  const a = fileDocument(w.ctx, { from: { name: "Export (1).PDF", bytes: bytes("one") }, kind: "source", project: "alpha", feature: "order", title: "Price list" });
  expect(rel(a.location)).toBe("alpha/artifacts/sources/order-price-list-2026-12-22.PDF");
  expect(a).toMatchObject({ kind: "source", inbox: false, title: "Price list", mode: "managed" });
  const from = w.put("demo/x/notes.md", "two");
  const b = fileDocument(w.ctx, { from: { path: from }, kind: "source", project: "alpha" }), c = fileDocument(w.ctx, { from: { path: from }, kind: "source", project: "alpha" });
  expect([rel(b.location), rel(c.location)]).toEqual(["alpha/artifacts/sources/notes-2026-12-22.md", "alpha/artifacts/sources/notes-2026-12-22-2.md"]);
  expect([from, a.location, c.location].map((p) => fs.readFileSync(p, "utf8"))).toEqual(["two", "one", "two"]);
  expect(showItem(w.ctx, b.id).events.at(-1)!.detail).toEqual({ filed: from });
});

it("a folder kind gets a folder around one file; a folder goes in whole, and only where a folder is one document", () => {
  const p = fileDocument(w.ctx, { from: { name: "index.html", bytes: bytes("h") }, kind: "proto", project: "alpha", title: "Order page" });
  expect([rel(p.location), p.unit, fs.readdirSync(p.location)]).toEqual(["alpha/artifacts/proto/order-page-2026-12-22", "folder", ["index.html"]]);
  const dir = path.dirname(w.put("demo/x/pack/deep/a.md", "a"));
  const r = fileDocument(w.ctx, { from: { path: path.dirname(dir) }, kind: "report", project: "alpha" });
  expect([rel(r.location), fs.readFileSync(path.join(r.location, "deep/a.md"), "utf8")]).toEqual(["alpha/artifacts/reports/pack-2026-12-22", "a"]);
  expect(() => fileDocument(w.ctx, { from: { path: dir }, kind: "spec", project: "alpha" })).toThrow("one spec is a file, not a folder");
});

it("a copy that fails partway leaves nothing behind; a link to a folder files what it points at", () => {
  const src = path.dirname(w.put("demo/x/pack/a.md", "a")), locked = w.put("demo/x/pack/z.md", "z");
  const reports = path.join(w.ws, "alpha/artifacts/reports");
  fs.chmodSync(locked, 0o000);
  expect(() => fileDocument(w.ctx, { from: { path: src }, kind: "report", project: "alpha" })).toThrow();
  fs.chmodSync(locked, 0o644);
  expect([fs.readdirSync(reports), w.ctx.store.list()]).toEqual([[], []]);
  const link = path.join(w.ws, "demo/x/link");
  fs.symlinkSync(src, link);
  w.put("alpha/artifacts/reports/.filing-left/copy/a.md", "a"); // what a killed process would leave
  scan(w.ctx);
  expect(w.ctx.store.list().filter((i) => i.location.includes(".filing-"))).toEqual([]);
  fs.rmSync(path.join(reports, ".filing-left"), { recursive: true });
  const i = fileDocument(w.ctx, { from: { path: link }, kind: "report", project: "alpha" });
  expect([fs.lstatSync(i.location).isDirectory(), fs.readdirSync(i.location).sort()]).toEqual([true, ["a.md", "z.md"]]);
});

it("refuses an unknown kind, project or feature, a missing file and a name that leads elsewhere, and writes nothing", () => {
  const f = { from: { name: "a.md", bytes: bytes("x") }, kind: "source", project: "alpha" };
  expect(() => fileDocument(w.ctx, { ...f, kind: "nope" })).toThrow(/unknown kind/);
  expect(() => fileDocument(w.ctx, { ...f, project: "../up" })).toThrow(/unknown project/);
  expect(() => fileDocument(w.ctx, { ...f, feature: "nope" })).toThrow(/no feature/);
  expect(() => fileDocument(w.ctx, { ...f, from: { path: "/nope/a.md" } })).toThrow(/no such file/);
  expect(() => fileDocument(w.ctx, { ...f, from: { name: "..", bytes: bytes("x") } })).toThrow(/file name/);
  expect(w.ctx.store.list()).toEqual([]);
  expect(rel(fileDocument(w.ctx, { ...f, from: { name: "../../../up.md", bytes: bytes("x") } }).location)).toBe("alpha/artifacts/sources/up-2026-12-22.md");
});

it("undo puts an untouched copy aside, and refuses anything else", () => {
  const a = fileDocument(w.ctx, { from: { name: "a.md", bytes: bytes("x") }, kind: "source", project: "alpha" });
  const kept = undoFiling(w.ctx, a.id);
  expect([fs.existsSync(a.location), fs.readFileSync(kept, "utf8"), w.ctx.store.get(a.id)!.status]).toEqual([false, "x", "deleted"]);
  expect(() => undoFiling(w.ctx, a.id)).toThrow(/not filed from here/);
  const b = fileDocument(w.ctx, { from: { name: "a.md", bytes: bytes("x") }, kind: "source", project: "alpha" });
  fs.writeFileSync(b.location, "edited");
  expect(() => undoFiling(w.ctx, b.id)).toThrow(/changed since/);
  expect(() => undoFiling(w.ctx, addItem(w.ctx, w.put("alpha/spec/s.md")).id)).toThrow(/not filed from here/);
  expect(fs.existsSync(b.location)).toBe(true);
});

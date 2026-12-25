import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem, closeItems, findItems, itemId, locate, newPath, showItem, snapshot, supersede } from "../catalog.js";
import { fingerprint } from "../fingerprint.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => { w.dispose(); });
const types = (id: string) => w.ctx.store.events(id).map((e) => e.type);

describe("fingerprint", () => {
  it("file by content, folder by names and sizes, big file by size and mtime", () => {
    const a = w.put("alpha/a.md", "x"), b = w.put("alpha/b.md", "x");
    expect(fingerprint(a).hash).toBe(fingerprint(b).hash);
    w.put("alpha/d/one.md", "1", 3); w.put("alpha/d/two.md", "2", 1); w.put("alpha/d/node_modules/z.js", "zzz");
    const f = fingerprint(path.join(w.ws, "alpha/d"));
    expect(f).toMatchObject({ unit: "folder", size: 2 });
    expect(f.mtime.getTime()).toBe(Math.floor(fs.statSync(path.join(w.ws, "alpha/d/two.md")).mtimeMs));
    const big = w.put("alpha/big.bin", "");
    fs.truncateSync(big, 9 * 1024 * 1024);
    expect(fingerprint(big).hash).toMatch(/^meta:9437184:/);
  });
});

describe("addItem", () => {
  it("classifies, titles and dates a new file from the file itself", () => {
    const p = w.put("alpha/artifacts/specs/2026-01-02-big-plan.md", "x", 10);
    const i = addItem(w.ctx, p);
    expect(i).toMatchObject({ kind: "spec", project: "alpha", title: "big-plan", location: p, mode: "managed", unit: "file", inbox: false, status: "current" });
    expect(i.createdAt).toBe(fs.statSync(p).mtime.toISOString());
    expect(i.updatedAt).toBe(i.createdAt);
  });

  it("a file inside a folder item registers the folder", () => {
    const p = w.put("alpha/artifacts/proto/order-v2/src/a.jsx");
    const i = addItem(w.ctx, p);
    expect(i).toMatchObject({ kind: "proto", unit: "folder", location: path.join(w.ws, "alpha/artifacts/proto/order-v2"), title: "order-v2" });
  });

  it("a folder the operator registered as a whole stays one item for what is inside it", () => {
    const p = w.put("alpha/pack/a.md");
    expect(() => addItem(w.ctx, path.dirname(p))).toThrow(/--kind/);
    const f = addItem(w.ctx, path.dirname(p), { kind: "source" });
    expect(f.unit).toBe("folder");
    expect(addItem(w.ctx, p).id).toBe(f.id);
  });

  it("refuses paths outside every root, missing files, and squadrant's own state", () => {
    expect(() => addItem(w.ctx, path.join(os.tmpdir(), "x.md"))).toThrow("not under a workspace root; add it to roots in kinds.yaml");
    expect(() => addItem(w.ctx, path.join(w.ws, "alpha/none.md"))).toThrow(/no such file/i);
    expect(() => addItem(w.ctx, w.put("alpha/handoffs/x.json"))).toThrow(/not catalogued/);
    expect(() => addItem(w.ctx, path.join(w.ws, "alpha"))).toThrow(/root/);
  });

  it("follows a symlink to where the file really is, so a link out of the root is refused", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-out-"));
    fs.writeFileSync(path.join(out, "s.txt"), "s");
    fs.symlinkSync(out, path.join(w.ws, "alpha/link"));
    expect(() => addItem(w.ctx, path.join(w.ws, "alpha/link/s.txt"))).toThrow(/not under a workspace root/);
    fs.rmSync(out, { recursive: true });
  });

  it("is an upsert: one item per location, reclassified and updated events, nothing for no change", () => {
    const p = w.put("alpha/notes.md", "one");
    const a = addItem(w.ctx, p);
    expect(a).toMatchObject({ kind: "unsorted", inbox: true });
    addItem(w.ctx, p);
    expect(types(a.id)).toEqual(["created"]);
    const b = addItem(w.ctx, p, { kind: "research", title: "Notes", meta: { pr: "9" } });
    expect(b).toMatchObject({ id: a.id, kind: "research", inbox: false, title: "Notes", meta: { pr: "9" } });
    fs.writeFileSync(p, "two");
    const c = addItem(w.ctx, p, { meta: { task: "t" } });
    expect(c.meta).toEqual({ pr: "9", task: "t" });
    expect(c.kind).toBe("research");
    expect(c.hash).not.toBe(b.hash);
    expect(types(a.id)).toEqual(["created", "reclassified", "updated"]);
    expect(w.ctx.store.list()).toHaveLength(1);
  });

  it("an unknown kind is refused with the list; a proposed kind waits in the inbox", () => {
    const p = w.put("alpha/artifacts/specs/a.md");
    expect(() => addItem(w.ctx, p, { kind: "nope" })).toThrow(/nope.*brief.*unsorted/s);
    expect(w.ctx.store.list()).toHaveLength(0);
    expect(addItem(w.ctx, p, { proposeKind: "cv" })).toMatchObject({ kind: "unsorted", inbox: true, meta: { proposed_kind: "cv" } });
    expect(addItem(w.ctx, p, { kind: "spec" }).meta).toEqual({});
  });

  it("a URL is a link, needs a project, and is dated now", () => {
    w.at("2026-05-05T00:00:00Z");
    expect(() => addItem(w.ctx, "https://example.com/a")).toThrow(/project/);
    const i = addItem(w.ctx, "https://example.com/a", { project: "alpha", title: "A" });
    expect(i).toMatchObject({ mode: "url", unit: "url", kind: "link", createdAt: "2026-05-05T00:00:00.000Z", hash: null, size: null });
    expect(addItem(w.ctx, "https://example.com/a", { title: "B" })).toMatchObject({ id: i.id, title: "B", project: "alpha" });
  });

  it("a root outside the workspace gives linked items", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-out-"));
    w.ctx.roots.push({ path: out, project: "demo" });
    const p = path.join(out, "a.md");
    fs.writeFileSync(p, "x");
    expect(addItem(w.ctx, p)).toMatchObject({ mode: "linked", project: "demo", location: p });
    expect(locate(w.ctx, p)).toMatchObject({ rel: "demo/a.md", mode: "linked" });
    fs.rmSync(out, { recursive: true });
  });
});

describe("supersede", () => {
  it("writes both directions and refuses nonsense", () => {
    const [a, b, c] = ["a", "b", "c"].map((n) => addItem(w.ctx, w.put(`alpha/spec/${n}.md`)));
    supersede(w.ctx, b.id, a.id);
    expect(w.ctx.store.get(a.id)!.status).toBe("superseded");
    expect(w.ctx.store.get(b.id)!.supersedes).toBe(a.id);
    expect(w.ctx.store.events(a.id).at(-1)).toMatchObject({ type: "superseded", detail: { by_item: b.id } });
    supersede(w.ctx, b.id, a.id); // again: no change
    expect(types(a.id)).toEqual(["created", "superseded"]);
    expect(() => supersede(w.ctx, c.id, a.id)).toThrow(/already superseded/);
    expect(() => supersede(w.ctx, a.id, a.id)).toThrow(/itself/);
    expect(() => supersede(w.ctx, a.id, b.id)).toThrow(/older version/);
    expect(() => supersede(w.ctx, b.id, c.id)).toThrow(/already supersedes/);
    supersede(w.ctx, c.id, b.id);
    expect(showItem(w.ctx, b.id).chain.map((i) => i.id)).toEqual([a.id, b.id, c.id]);
    expect(() => showItem(w.ctx, "wnope")).toThrow(/wnope/);
  });

  it("add --supersedes does it in one step, or not at all", () => {
    const a = addItem(w.ctx, w.put("alpha/spec/a.md"));
    expect(() => addItem(w.ctx, w.put("alpha/spec/b.md"), { supersedes: "wnope" })).toThrow(/wnope/);
    expect(w.ctx.store.list()).toHaveLength(1);
    expect(addItem(w.ctx, w.put("alpha/spec/b.md"), { supersedes: a.id }).supersedes).toBe(a.id);
  });
});

describe("findItems", () => {
  it("every word must appear, case-insensitive, in any field; old ones are counted, not shown", () => {
    const a = addItem(w.ctx, w.put("alpha/spec/Order-List.md"), { meta: { pr: "#12" } });
    const b = addItem(w.ctx, w.put("alpha/spec/order-list-v2.md"));
    const ids = (words: string[], o = {}) => findItems(w.ctx, words, o).items.map((i) => i.id).sort();
    expect(ids(["ORDER", "alpha"])).toEqual([a.id, b.id].sort());
    expect(ids(["order", "#12"])).toEqual([a.id]);
    expect(ids(["order", "nope"])).toEqual([]);
    expect(ids(["order"], { kind: "brief" })).toEqual([]);
    supersede(w.ctx, b.id, a.id);
    expect(findItems(w.ctx, ["order"])).toMatchObject({ items: [{ id: b.id }], hidden: { superseded: 1, expired: 0, missing: 0 } });
    expect(ids(["order"], { all: true })).toEqual([a.id, b.id].sort());
  });

  it("matches a decomposed file name, and a file name inside a folder item", () => {
    addItem(w.ctx, w.put("alpha/spec/" + "Bài học.md".normalize("NFD")));
    expect(findItems(w.ctx, ["bài", "học".normalize("NFC")]).items).toHaveLength(1);
    addItem(w.ctx, w.put("alpha/artifacts/proto/v1/Ghi chú (2).md"));
    expect(findItems(w.ctx, ["ghi chú (2)"]).items).toMatchObject([{ kind: "proto" }]);
  });

  it("--body also reads the text of current files", () => {
    addItem(w.ctx, w.put("alpha/spec/a.md", "the quick fox"));
    expect(findItems(w.ctx, ["quick", "fox"]).items).toHaveLength(0);
    expect(findItems(w.ctx, ["quick", "fox"], { body: true }).items).toHaveLength(1);
    expect(findItems(w.ctx, ["quick", "dog"], { body: true }).items).toHaveLength(0);
  });
});

describe("closeItems", () => {
  it("closes by id, PR (with or without #) and task, once", () => {
    const a = addItem(w.ctx, w.put("alpha/briefs/a.md"), { meta: { pr: "#5" } });
    const b = addItem(w.ctx, w.put("alpha/briefs/b.md"), { meta: { task: "t1" } });
    w.at("2026-02-01T00:00:00Z");
    expect(closeItems(w.ctx, { pr: "5" }).map((i) => i.id)).toEqual([a.id]);
    w.at("2026-03-01T00:00:00Z");
    expect(closeItems(w.ctx, { id: a.id })).toMatchObject([{ closedAt: "2026-02-01T00:00:00.000Z" }]);
    expect(types(a.id)).toEqual(["created", "closed"]);
    expect(closeItems(w.ctx, { task: "t1" }).map((i) => i.id)).toEqual([b.id]);
    expect(closeItems(w.ctx, { pr: "99" })).toEqual([]);
    expect(() => closeItems(w.ctx, { id: "wnope" })).toThrow(/wnope/);
  });
});

describe("a URL without the kind link", () => {
  it("goes to the inbox as unsorted; an explicit kind still wins", () => {
    delete w.ctx.kinds.kinds.link;
    expect(addItem(w.ctx, "https://example.com/a", { project: "alpha" })).toMatchObject({ kind: "unsorted", inbox: true, mode: "url" });
    expect(addItem(w.ctx, "https://example.com/b", { project: "alpha", kind: "source" })).toMatchObject({ kind: "source", inbox: false });
  });
});

describe("snapshot", () => {
  it("copies a file and a folder and records where", () => {
    const a = addItem(w.ctx, w.put("alpha/spec/my plan.md", "v1"));
    const copy = snapshot(w.ctx, a.id);
    fs.writeFileSync(a.location, "v2");
    expect(copy.startsWith(path.join(w.ws, ".catalog/versions", a.id) + path.sep)).toBe(true);
    expect(fs.readFileSync(copy, "utf8")).toBe("v1");
    expect(w.ctx.store.events(a.id).at(-1)).toMatchObject({ type: "snapshot", detail: { path: copy } });
    const f = addItem(w.ctx, w.put("alpha/artifacts/proto/v1/deep/a.html", "h"));
    expect(fs.readFileSync(path.join(snapshot(w.ctx, f.id), "deep/a.html"), "utf8")).toBe("h");
    const u = addItem(w.ctx, "https://example.com", { project: "alpha" });
    expect(() => snapshot(w.ctx, u.id)).toThrow(/URL/);
  });
});

describe("newPath", () => {
  it("builds <project>/artifacts/<folder>/<title>-<date>.<ext>, creates the folder only, never an existing name", () => {
    w.at(new Date(2026, 11, 22, 9));
    const p = newPath(w.ctx, { kind: "report", project: "alpha", title: "Báo cáo: Đơn hàng / v2!" });
    expect(p).toBe(path.join(w.ws, "alpha/artifacts/reports/bao-cao-don-hang-v2-2026-12-22.md"));
    expect(fs.existsSync(path.dirname(p))).toBe(true);
    expect(fs.existsSync(p)).toBe(false);
    fs.writeFileSync(p, "");
    expect(newPath(w.ctx, { kind: "report", project: "alpha", title: "Báo cáo: Đơn hàng / v2!" })).toMatch(/don-hang-v2-2026-12-22-2\.md$/);
    expect(newPath(w.ctx, { kind: "proto", project: "alpha", title: "x" })).toMatch(/artifacts\/proto\/x-2026-12-22$/);
    expect(newPath(w.ctx, { kind: "source", project: "alpha", title: "x", ext: ".pdf" })).toMatch(/artifacts\/sources\/x-2026-12-22\.pdf$/);
    expect(newPath(w.ctx, { kind: "spec", project: "alpha", title: "..." })).toMatch(/untitled-2026-12-22\.md$/);
    expect(newPath(w.ctx, { kind: "plan", project: "alpha", title: "Order of work", date: false })).toMatch(/artifacts\/plans\/order-of-work\.md$/);
    expect(() => newPath(w.ctx, { kind: "link", project: "alpha", title: "x" })).toThrow(/workspace add <url>/);
    expect(() => newPath(w.ctx, { kind: "nope", project: "alpha", title: "x" })).toThrow(/nope/);
    expect(() => newPath(w.ctx, { kind: "spec", project: "../up", title: "x" })).toThrow(/project/);
    expect(() => newPath(w.ctx, { kind: "spec", project: "alpha", title: "x", ext: "/../x" })).toThrow(/ext/);
  });
});

describe("newPath and a title with a date", () => {
  const name = (title: string, date?: boolean) => path.basename(newPath(w.ctx, { kind: "report", project: "demo", title, date }));
  it("adds today's date only when the title has none", () => {
    w.at("2026-12-25T12:00:00");
    expect(name("probe check 2026-12-25")).toBe("probe-check-2026-12-25.md");
    expect(name("2026-11-01 probe")).toBe("2026-11-01-probe.md");
    expect(name("probe")).toBe("probe-2026-12-25.md");
    expect(name("probe", false)).toBe("probe.md");
  });
});

describe("itemId", () => {
  it("takes an id or a path, and says which it did not find", () => {
    const p = w.put("alpha/spec/a.md"), a = addItem(w.ctx, p);
    expect(itemId(w.ctx, a.id)).toBe(a.id);
    expect(itemId(w.ctx, p)).toBe(a.id);
    expect(itemId(w.ctx, "alpha/spec/a.md")).toBe(a.id); // from the workspace root on
    expect(() => itemId(w.ctx, "alpha/spec/none.md")).toThrow(/^no document at .*none\.md$/);
    expect(() => itemId(w.ctx, "wnope123")).toThrow("no item with id wnope123");
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem, closeItems, findItems, showItem } from "../catalog.js";
import { deletesAt, expiresAt, formatSize, reconcile, RECONCILE_STATE_KEY, status, sweep } from "../retention.js";
import { scan } from "../scan.js";
import type { Item } from "../types.js";
import { DAY, firstReleaseKinds, world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => { w.dispose(); });
const at = (rel: string) => w.ctx.store.byLocation(path.join(w.ws, rel))!;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const inDays = (days: number) => new Date(Date.now() + days * DAY);

describe("expiresAt", () => {
  const base = { kind: "brief", createdAt: ago(61), updatedAt: ago(61), closedAt: null } as Item;
  const days = (i: Partial<Item>) => { const d = expiresAt({ ...base, ...i }, w.ctx.kinds); return d && Math.round((d.getTime() - Date.now()) / DAY); };
  it("keep → never; age, or the time since closing", () => {
    w.ctx.kinds = firstReleaseKinds();
    expect(days({ kind: "spec" })).toBeNull();
    expect(days({ kind: "no-longer-a-kind" })).toBeNull();
    expect(days({})).toBe(-1);
    expect(days({ updatedAt: ago(10) })).toBe(50);
    expect(days({ closedAt: ago(31) })).toBe(-1);
    expect(days({ closedAt: ago(5) })).toBe(25);
    expect(days({ kind: "scratch", closedAt: ago(5), createdAt: ago(1), updatedAt: ago(1) })).toBe(6);
  });
});

describe("reconcile", () => {
  it("hides an old report and leaves its file", () => {
    const p = w.put("alpha/report/old.md", "x", 91);
    w.put("alpha/report/new.md", "y", 89);
    expect(reconcile(w.ctx)).toMatchObject({ scan: { created: 2 }, expired: 1, restored: 0, summary: null });
    expect(findItems(w.ctx, ["report"])).toMatchObject({ items: [{ title: "new" }], hidden: { expired: 1 } });
    expect(fs.existsSync(p)).toBe(true);
    expect(reconcile(w.ctx).expired).toBe(0);
    expect(w.ctx.store.getState(RECONCILE_STATE_KEY)).toBeTruthy();
  });

  it("an expired folder that gets a new file is current again", () => {
    w.ctx.kinds = firstReleaseKinds();
    w.put("alpha/evidence/run/a.png", "x", 31);
    reconcile(w.ctx);
    const run = at("alpha/evidence/run");
    expect(run.status).toBe("expired");
    w.put("alpha/evidence/run/b.png");
    expect(reconcile(w.ctx).restored).toBe(1);
    expect(w.ctx.store.get(run.id)!.status).toBe("current");
  });

  it("writes one summary line, or null when there is nothing to do", () => {
    expect(reconcile(w.ctx).summary).toBeNull();
    for (const n of ["a", "b", "c"]) w.put(`alpha/${n}.md`);
    reconcile(w.ctx);
    addItem(w.ctx, path.join(w.ws, "alpha/a.md"), { proposeKind: "cv" });
    expect(reconcile(w.ctx).summary).toBe("3 in inbox, 1 kinds proposed");
    w.put("alpha/scratch/q.txt", "12345", 91);
    expect(reconcile(w.ctx).summary).toBe("3 in inbox, 1 kinds proposed, 5 B ready to delete");
    expect(status(w.ctx)).toMatchObject({ inbox: 3, proposedKinds: { cv: 1 }, deletable: { count: 1, bytes: 5 }, byKind: { unsorted: { current: 3 }, scratch: { expired: 1 } },
      summary: "3 in inbox, 1 kinds proposed, 5 B ready to delete" });
  });

  it("status groups current files with the same content", () => {
    const [a, b] = [w.put("alpha/spec/a.md", "same"), w.put("alpha/spec/b.md", "same")].map((p) => addItem(w.ctx, p).id);
    addItem(w.ctx, w.put("alpha/spec/c.md", "other"));
    expect(status(w.ctx).duplicates.map((g) => g.sort())).toEqual([[a, b].sort()]);
  });
});

describe("tidy hint", () => {
  const files = (dir: string, n: number) => { for (let i = 0; i < n; i++) w.put(`${dir}/${i}.md`, `${dir}${i}`); };
  const hint = () => { scan(w.ctx); return status(w.ctx).tidy; };
  it("appears at 5 in one folder or 25 in all, and goes again below that", () => {
    files("alpha/a", 4); files("alpha/b", 4);
    expect(hint()).toBeNull();
    w.put("alpha/a/more.md");
    expect(hint()).toMatch(/^Worth a tidy: 9 to sort, 5 of them in one folder\./);
    addItem(w.ctx, path.join(w.ws, "alpha/a/more.md"), { kind: "spec" });
    expect(hint()).toBeNull();
    for (const d of ["c", "d", "e", "f"]) files(`demo/${d}`, 4);
    expect(hint()).toBeNull();
    w.put("demo/g/1.md");
    expect(hint()).toMatch(/^Worth a tidy: 25 to sort\. /);
  });
  it("links are not in a folder", () => {
    for (let n = 0; n < 6; n++) addItem(w.ctx, `https://example.com/${n}`, { project: "demo", kind: "unsorted" });
    expect(status(w.ctx)).toMatchObject({ inbox: 6, tidy: null });
  });
});

describe("sweep", () => {
  it("deletes nothing without a terminal", () => {
    const p = w.put("alpha/scratch/q.txt", "x", 91);
    reconcile(w.ctx);
    expect(() => sweep(w.ctx, { apply: true, isTTY: false })).toThrow("sweep --apply must be run by the operator in a terminal");
    expect(sweep(w.ctx, { apply: false, isTTY: true })).toMatchObject({ items: [{ kind: "scratch" }], bytes: 1, deleted: 0 });
    expect(fs.existsSync(p)).toBe(true);
  });

  it("deletes an expired managed item of a delete kind and nothing else", () => {
    w.ctx.kinds = firstReleaseKinds();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-out-"));
    w.ctx.roots.push({ path: out, project: "demo" });
    const gone = w.put("alpha/scratch/q.txt", "12345", 91);
    const keep = [
      w.put("alpha/report/r.md", "r", 100),
      w.put(path.join(out, "brief/linked.md"), "l", 100),
      w.put("alpha/artifacts/proto/v1/index.html", "p", 400),
      w.put("alpha/briefs/touched.md", "t", 100),
    ];
    reconcile(w.ctx);
    expect(w.ctx.store.list({ status: ["expired"] }).map((i) => i.title).sort()).toEqual(["linked", "q", "r", "touched"]);
    fs.writeFileSync(keep[3], "still needed");
    const id = at("alpha/scratch/q.txt").id;
    expect(sweep(w.ctx, { apply: true, isTTY: true })).toMatchObject({ items: [{ id }], bytes: 5, deleted: 1 });
    expect(fs.existsSync(gone)).toBe(false);
    for (const p of keep) expect(fs.existsSync(p)).toBe(true);
    expect(showItem(w.ctx, id)).toMatchObject({ item: { status: "deleted" } });
    expect(w.ctx.store.events(id).at(-1)).toMatchObject({ type: "deleted", detail: { bytes: 5 } });
    expect(sweep(w.ctx, { apply: true, isTTY: true }).deleted).toBe(0);
    fs.rmSync(out, { recursive: true });
  });

  it("an item changed after it expired is kept, even when it was closed", () => {
    w.ctx.kinds = firstReleaseKinds();
    const p = w.put("alpha/briefs/a.md", "x", 10);
    const i = addItem(w.ctx, p);
    closeItems(w.ctx, { id: i.id });
    w.at(inDays(31));
    reconcile(w.ctx);
    expect(at("alpha/briefs/a.md").status).toBe("expired");
    fs.writeFileSync(p, "edited late");
    fs.utimesSync(p, inDays(31), inDays(31));
    w.at(inDays(32));
    expect(sweep(w.ctx, { apply: false, isTTY: false }).items).toEqual([]);
    expect(reconcile(w.ctx).restored).toBe(1);
  });

  it("never follows a location that now leads elsewhere, nor removes a folder that holds another item", () => {
    w.ctx.kinds = firstReleaseKinds();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-out-"));
    fs.writeFileSync(path.join(out, "precious.txt"), "p");
    const p = w.put("alpha/evidence/run/a.png", "x", 40);
    const p2 = w.put("alpha/evidence/two/keep.md", "x", 40);
    reconcile(w.ctx);
    const old = new Date(Date.now() - 40 * DAY);
    fs.rmSync(path.dirname(p), { recursive: true });
    fs.utimesSync(path.join(out, "precious.txt"), old, old);
    fs.symlinkSync(out, path.dirname(p));
    w.ctx.store.insert({ ...at("alpha/evidence/two"), id: "winner00", kind: "spec", unit: "file", status: "current", location: p2 }, "u");
    expect(sweep(w.ctx, { apply: true, isTTY: true }).deleted).toBe(0);
    expect(fs.existsSync(path.join(out, "precious.txt"))).toBe(true);
    expect(fs.existsSync(p2)).toBe(true);
    fs.rmSync(out, { recursive: true });
  });
});

describe("staged retention", () => {
  const listed = () => sweep(w.ctx, { apply: false, isTTY: false }).items.map((i) => i.title);

  it("keeps a backup, then hides it, then lists it; a change restarts the clock", () => {
    const p = w.put("alpha/backup/a.patch");
    w.put("alpha/backup/b.patch");
    reconcile(w.ctx);
    w.at(inDays(91));
    expect(reconcile(w.ctx).expired).toBe(2);
    expect(listed()).toEqual([]);
    expect(status(w.ctx).deletable.count).toBe(0);
    fs.writeFileSync(p, "edited");
    fs.utimesSync(p, inDays(100), inDays(100));
    w.at(inDays(181));
    reconcile(w.ctx);
    expect(at("alpha/backup/a.patch").status).toBe("current");
    expect(listed()).toEqual(["b"]);
    expect(status(w.ctx).deletable.count).toBe(1);
  });

  it("a closed plan is hidden 30 days later and never listed", () => {
    const i = addItem(w.ctx, w.put("alpha/plan/p.md"));
    w.at(inDays(100));
    expect(reconcile(w.ctx).expired).toBe(0);
    closeItems(w.ctx, { id: i.id });
    w.at(inDays(131));
    expect(reconcile(w.ctx).expired).toBe(1);
    w.at(inDays(900));
    expect(listed()).toEqual([]);
  });

  it("delete_days counts from the close when closed_days applies", () => {
    const kinds = { ...w.ctx.kinds, kinds: { x: { describe: "x", retention: { fallback_days: 90, closed_days: 10, then: "hide" as const, delete_days: 100 } } } };
    const item = { kind: "x", createdAt: ago(50), updatedAt: ago(50), closedAt: ago(20) } as Item;
    expect(Math.round((deletesAt(item, kinds)!.getTime() - Date.now()) / DAY)).toBe(80);
  });
});

it("formatSize", () => {
  expect([0, 999, 2048, 5 * 1024 ** 2, 1.5 * 1024 ** 3].map(formatSize)).toEqual(["0 B", "999 B", "2 KB", "5 MB", "1.5 GB"]);
});

// One file is one document, however its path is spelled (t93).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem } from "../catalog.js";
import { planMoves, toMove } from "../move.js";
import { deleteItem, reconcile, sweep } from "../retention.js";
import { scan } from "../scan.js";
import { DAY, world, type World } from "./helpers.js";

// Only a disk that ignores case (macOS by default) can spell one file two ways.
const folds = fs.existsSync(os.tmpdir().toUpperCase()) && fs.existsSync(os.tmpdir().toLowerCase());

describe.runIf(folds)("one file spelled two ways", () => {
  let w: World;
  beforeEach(() => { w = world(); });
  afterEach(() => w.dispose());
  const live = () => w.ctx.store.list({ status: ["current"] });

  it("add takes the spelling on disk", () => {
    const file = w.put("alpha/artifacts/reports/Notes.md");
    scan(w.ctx);
    const item = addItem(w.ctx, path.join(w.ws, "alpha/Artifacts/reports/notes.md"), { kind: "research" });
    scan(w.ctx);
    expect(live().map((i) => [i.id, i.location, i.kind])).toEqual([[item.id, file, "research"]]);
  });

  it("add takes the accents as the disk has them", () => {
    const name = "Café.md";
    w.put("alpha/artifacts/reports/" + name.normalize("NFC"));
    scan(w.ctx);
    addItem(w.ctx, path.join(w.ws, "alpha/artifacts/reports", name.normalize("NFD")));
    expect(live()).toHaveLength(1);
  });

  it("a rename that only changes case keeps the entry", () => {
    const old = w.put("alpha/artifacts/reports/Notes.md");
    scan(w.ctx);
    const [{ id }] = live();
    const now = path.join(path.dirname(old), "notes.md");
    fs.renameSync(old, now);
    fs.writeFileSync(now, "changed too");
    expect(scan(w.ctx)).toMatchObject({ created: 0, moved: 1, missing: 0 });
    expect(live().map((i) => [i.id, i.location])).toEqual([[id, now]]);
  });

  it("a folder that is one document stays one when only its case changes", () => {
    const old = path.dirname(w.put("alpha/Bundle/a.md"));
    const { id } = addItem(w.ctx, old, { kind: "research" });
    const now = path.join(path.dirname(old), "bundle");
    fs.renameSync(old, now);
    scan(w.ctx);
    expect(live().map((i) => [i.id, i.location])).toEqual([[id, now]]);
  });

  const entries = () => w.ctx.store.list({ status: ["current", "superseded", "expired"] }).map((i) => [i.id, i.location]).sort();
  /** A spec kept inside a scratch folder, then the folder renamed only in case. */
  function renamedKeeper() {
    const spec = w.put("alpha/artifacts/odd/a.md");
    const inner = addItem(w.ctx, spec, { kind: "spec" });
    const folder = addItem(w.ctx, path.dirname(spec), { kind: "scratch" });
    const now = path.join(path.dirname(path.dirname(spec)), "Odd");
    fs.renameSync(path.dirname(spec), now);
    return { inner, folder, now };
  }

  it("a renamed folder keeps what is listed inside it, so it is neither swept nor deleted", () => {
    const { inner, folder, now } = renamedKeeper();
    w.at(new Date(Date.now() + 400 * DAY));
    reconcile(w.ctx);
    expect(entries()).toEqual([[inner.id, path.join(now, "a.md")], [folder.id, now]].sort());
    expect(w.ctx.store.get(folder.id)!.status).toBe("expired");
    expect(sweep(w.ctx, { apply: false, isTTY: true }).items).toEqual([]);
    expect(() => deleteItem(w.ctx, w.ctx.store.get(folder.id)!)).toThrow("holds 1 other document");
  });

  it("sweep and Delete see an entry inside a folder whatever case its path has", () => {
    const { inner, folder, now } = renamedKeeper();
    // The folder's entry alone is up to date.
    w.ctx.store.update(folder.id, { location: now, status: "expired", updatedAt: new Date(0).toISOString() }, "updated", "user:t");
    expect(w.ctx.store.get(inner.id)!.location).not.toContain("Odd");
    w.at(new Date(Date.now() + 400 * DAY));
    expect(sweep(w.ctx, { apply: false, isTTY: true }).items).toEqual([]);
    expect(() => deleteItem(w.ctx, w.ctx.store.get(folder.id)!)).toThrow("holds 1 other document");
  });

  it("an unsorted folder that was emptied and renamed leaves the inbox", () => {
    const file = w.put("alpha/Stuff/a.md");
    const { id } = addItem(w.ctx, path.dirname(file), { kind: "unsorted" });
    expect(w.ctx.store.get(id)!.inbox).toBe(true);
    fs.rmSync(file);
    fs.renameSync(path.dirname(file), path.join(w.ws, "alpha/stuff"));
    scan(w.ctx);
    expect(w.ctx.store.get(id)).toMatchObject({ status: "deleted", inbox: false });
  });

  it("a scan makes one entry of two that are in the catalog already, and keeps the kind someone gave", () => {
    const file = w.put("alpha/loose.md");
    scan(w.ctx);
    const [first] = live();
    expect(first.inbox).toBe(true);
    const twin = path.join(w.ws, "alpha/Loose.md");
    w.ctx.store.insert({ ...first, id: "wtwin000", location: twin, kind: "research", inbox: false }, "user:t");
    scan(w.ctx);
    expect(live().map((i) => [i.id, i.location, i.kind, i.inbox])).toEqual([[first.id, file, "research", false]]);
  });

  it("move asks for the spelling on disk", () => {
    w.put("alpha/artifacts/reports/Notes.md");
    const move = toMove("alpha/artifacts/reports/notes.md", "alpha/artifacts/research/notes.md");
    expect(planMoves(w.ctx, [move], { recent: true })[0].problem).toMatch(/spelled on disk: .*Notes\.md/);
  });
});

describe("a symlink is not another spelling", () => {
  let w: World;
  beforeEach(() => { w = world(); });
  afterEach(() => w.dispose());
  const places = () => w.ctx.store.list({ status: ["current"] }).map((i) => path.relative(w.ws, i.location)).sort();
  const docs = ["alpha/artifacts/reports/a.md", "alpha/artifacts/reports/b.md"];
  /** Replaces what is at `from` with a link to `to`. */
  const link = (from: string, to: string) => {
    fs.rmSync(path.join(w.ws, from), { recursive: true });
    fs.symlinkSync(path.join(w.ws, to), path.join(w.ws, from));
  };

  it("a folder document replaced by a link to a folder of documents takes none of them over", () => {
    docs.forEach((d) => w.put(d));
    addItem(w.ctx, path.dirname(w.put("alpha/old/x.md")), { kind: "report" });
    scan(w.ctx);
    link("alpha/old", "alpha/artifacts/reports");
    scan(w.ctx);
    expect(places()).toEqual([...docs, "alpha/old"].sort());
  });

  it("a file replaced by a link to another document keeps its entry", () => {
    docs.forEach((d) => w.put(d));
    scan(w.ctx);
    link(docs[0], docs[1]);
    scan(w.ctx);
    expect(places()).toEqual(docs);
  });
});

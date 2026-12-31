// One file is one document, however its path is spelled (t93).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem } from "../catalog.js";
import { planMoves, toMove } from "../move.js";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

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

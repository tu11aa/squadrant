import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem, findItems } from "../catalog.js";
import { listFiles } from "../fingerprint.js";
import { DEFAULT_KINDS_YAML, parseKinds } from "../kinds.js";
import { status } from "../retention.js";
import { scan, type ScanReport } from "../scan.js";
import { firstReleaseKinds, world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => { w.dispose(); });
const changes = (r: ScanReport) => [r.created, r.updated, r.moved, r.missing, r.found, r.reclassified];
const at = (rel: string) => w.ctx.store.byLocation(path.join(w.ws, rel));
const listing = () => listFiles(w.ws).sort().map((f) => f + " " + createHash("sha256").update(fs.readFileSync(path.join(w.ws, f))).digest("hex"));

describe("scan", () => {
  it("registers files and folder items by the rules, changes no file, and is quiet the second time", () => {
    w.put("alpha/artifacts/specs/a.md");
    w.put("alpha/artifacts/proto/v1/index.html"); w.put("alpha/artifacts/proto/v1/b/c.js");
    w.put("alpha/loose.md");
    w.put("demo/report/x.md");
    fs.mkdirSync(path.join(w.ws, "stranger"));
    const before = listing();
    const r = scan(w.ctx);
    expect(changes(r)).toEqual([4, 0, 0, 0, 0, 0]);
    expect(r).toMatchObject({ inbox: 1, byKind: { spec: 1, proto: 1, unsorted: 1, report: 1 }, unknownDirs: ["stranger"], unreadable: [] });
    expect(at("alpha/artifacts/proto/v1")).toMatchObject({ kind: "proto", unit: "folder" });
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 0]);
    expect(listing()).toEqual(before);
  });

  it("--project limits the walk and the missing check", () => {
    const d = w.put("demo/spec/d.md");
    w.put("alpha/spec/a.md");
    scan(w.ctx);
    fs.rmSync(d);
    w.put("alpha/spec/b.md");
    expect(changes(scan(w.ctx, { project: "alpha" }))).toEqual([1, 0, 0, 0, 0, 0]);
    expect(at("demo/spec/d.md")!.missing).toBe(false);
    expect(() => scan(w.ctx, { project: "nope" })).toThrow(/nope/);
  });

  it("awkward names survive the round trip", () => {
    w.put("alpha/artifacts/research/Bài học/ghi chú (2).md");
    w.put("alpha/spec/Đặc tả (cuối).md");
    scan(w.ctx);
    expect(findItems(w.ctx, ["ghi chú"]).items).toMatchObject([{ kind: "research", title: "Bài học" }]);
    expect(findItems(w.ctx, ["đặc tả (cuối)"]).items).toMatchObject([{ kind: "spec", location: path.join(w.ws, "alpha/spec/Đặc tả (cuối).md") }]);
  });

  it("deleted by hand: missing with history, left out of find, found again when it returns", () => {
    const p = w.put("alpha/spec/a.md", "body");
    scan(w.ctx);
    const id = at("alpha/spec/a.md")!.id;
    fs.rmSync(p);
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 1, 0, 0]);
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 0]);
    expect(w.ctx.store.get(id)!.missing).toBe(true);
    expect(findItems(w.ctx, ["spec"])).toMatchObject({ items: [], hidden: { missing: 1 } });
    w.put("alpha/spec/a.md", "body");
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 1, 0]);
    expect(w.ctx.store.events(id).map((e) => e.type)).toEqual(["created", "missing", "found"]);
  });

  it("renamed: the same item moves, also across projects and after it was already flagged missing", () => {
    const p = w.put("alpha/spec/a.md", "body");
    scan(w.ctx);
    const id = at("alpha/spec/a.md")!.id;
    fs.mkdirSync(path.join(w.ws, "demo/spec"), { recursive: true });
    const q = path.join(w.ws, "demo/spec/b.md");
    fs.renameSync(p, q);
    expect(changes(scan(w.ctx))).toEqual([0, 0, 1, 0, 0, 0]);
    expect(w.ctx.store.get(id)).toMatchObject({ location: q, project: "demo", missing: false });
    fs.renameSync(q, path.join(w.ws, "aside"));
    scan(w.ctx);
    expect(w.ctx.store.get(id)!.missing).toBe(true);
    fs.renameSync(path.join(w.ws, "aside"), p);
    expect(changes(scan(w.ctx))).toEqual([0, 0, 1, 0, 0, 0]);
    expect(w.ctx.store.list()).toHaveLength(1);
  });

  it("does not guess when two files could be the one that moved, or when it was empty", () => {
    const p = w.put("alpha/spec/a.md", "same"), e = w.put("alpha/spec/e.md", "");
    scan(w.ctx);
    fs.rmSync(p); fs.rmSync(e);
    w.put("alpha/spec/x.md", "same"); w.put("alpha/spec/y.md", "same"); w.put("alpha/spec/z.md", "");
    expect(changes(scan(w.ctx))).toEqual([3, 0, 0, 2, 0, 0]);
  });

  it("a large unknown tree is one item; tool folders, symlinks and squadrant's own state are left alone", () => {
    for (let i = 0; i < 300; i++) w.put(`alpha/artifacts/odd/deep/tree/d${i % 7}/f${i}.txt`, "x");
    w.put("alpha/node_modules/p/i.js"); w.put("alpha/artifacts/node_modules/i.js"); w.put("alpha/.git/config");
    w.put("alpha/handoff.json"); w.put("alpha/handoffs/x.json"); w.put("alpha/captain-sessions.jsonl");
    fs.symlinkSync(os.tmpdir(), path.join(w.ws, "alpha/link"));
    expect(scan(w.ctx)).toMatchObject({ created: 1, inbox: 1, byKind: { unsorted: 1 } });
    expect(at("alpha/artifacts/odd/deep")).toMatchObject({ unit: "folder", size: 300 });
  });

  it("a new file inside a folder item updates that item; an edited file updates its own", () => {
    w.put("alpha/artifacts/proto/v1/a.html"); const s = w.put("alpha/spec/a.md", "1");
    scan(w.ctx);
    w.put("alpha/artifacts/proto/v1/b.html"); fs.writeFileSync(s, "22");
    expect(changes(scan(w.ctx))).toEqual([0, 2, 0, 0, 0, 0]);
  });

  it("a root outside the workspace is linked; core-owned names mean nothing there", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-out-"));
    fs.mkdirSync(path.join(out, "inbox")); fs.writeFileSync(path.join(out, "inbox/a.md"), "x");
    w.ctx.roots.push({ path: out, project: "demo" });
    scan(w.ctx);
    expect(w.ctx.store.list()).toMatchObject([{ mode: "linked", project: "demo", location: path.join(out, "inbox/a.md") }]);
    fs.rmSync(out, { recursive: true });
  });

  it("dry run reports the same and writes nothing, on an empty and on a filled catalog", () => {
    w.put("alpha/spec/a.md");
    const m = world({ memory: true });
    m.put("alpha/spec/a.md");
    expect(scan(m.ctx, { dryRun: true }).created).toBe(1);
    expect(fs.readdirSync(m.ws).sort()).toEqual(["alpha", "demo"]);
    m.dispose();
    process.env.SQUADRANT_WORKSPACE_DIR = w.ws;
    scan(w.ctx);
    w.put("alpha/spec/b.md");
    expect(scan(w.ctx, { dryRun: true })).toMatchObject({ created: 1, byKind: { spec: 2 } });
    expect(w.ctx.store.list()).toHaveLength(1);
  });

  it("an accepted proposal and a new rule both empty the inbox; an open proposal is kept", () => {
    const cv = w.put("alpha/cv.md"), odd = w.put("alpha/odd.md");
    w.put("alpha/docs/plans/deep/one.md"); w.put("alpha/docs/plans/deep/two.md", "2");
    scan(w.ctx);
    addItem(w.ctx, cv, { proposeKind: "cv" });
    addItem(w.ctx, odd, { proposeKind: "later" });
    expect(at("alpha/docs/plans/deep")).toMatchObject({ unit: "folder", inbox: true });
    w.ctx.kinds = parseKinds(DEFAULT_KINDS_YAML
      .replace("  spec:", '  cv: { describe: "CV", retention: keep }\n  spec:')
      .replace("rules:\n", 'rules:\n  - { kind: spec, match: "*/docs/plans/**" }\n  - { kind: log, match: "*/odd.md" }\n'), "x");
    const r = scan(w.ctx);
    expect(at("alpha/cv.md")).toMatchObject({ kind: "cv", inbox: false, meta: {} });
    expect(at("alpha/odd.md")).toMatchObject({ kind: "unsorted", inbox: true });
    // the unknown folder is opened: its files are items now, the folder item is retired, nothing left the disk
    expect(at("alpha/docs/plans/deep")).toBeUndefined();
    expect(at("alpha/docs/plans/deep/one.md")).toMatchObject({ kind: "spec" });
    expect(fs.existsSync(path.join(w.ws, "alpha/docs/plans/deep/two.md"))).toBe(true);
    expect(changes(r)).toEqual([2, 0, 0, 0, 0, 1]);
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("a document whose kind is gone from kinds.yaml waits in the inbox under its old name, and returns with the name", () => {
    const before = w.ctx.kinds;
    const file = w.put("demo/report/a.md"); w.put("demo/report/shots/1.png"); w.put("demo/report/shots/2.png");
    scan(w.ctx);
    const id = at("demo/report/a.md")!.id, folder = at("demo/report/shots")!.id;
    w.ctx.kinds = parseKinds(DEFAULT_KINDS_YAML.replace("  report: {", "  result: {").replaceAll("{ kind: report,", "{ kind: result,"), "x");
    expect(changes(scan(w.ctx, { dryRun: true }))).toEqual([0, 0, 0, 0, 0, 2]);
    expect(at("demo/report/a.md")!.kind).toBe("report");
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 2]);
    for (const i of [id, folder]) expect(w.ctx.store.get(i)).toMatchObject({ kind: "unsorted", inbox: true, status: "current", meta: { proposed_kind: "report" } });
    expect(w.ctx.store.events(id).at(-1)).toMatchObject({ type: "reclassified", detail: { from: "report", to: "unsorted" } });
    expect(status(w.ctx)).toMatchObject({ inbox: 2, proposedKinds: { report: 2 } });
    // the folder is still one document, also for a file written into it
    expect(addItem(w.ctx, path.join(w.ws, "demo/report/shots/1.png")).id).toBe(folder);
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 0]);
    w.ctx.kinds = before;
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 2]);
    for (const i of [id, folder]) expect(w.ctx.store.get(i)).toMatchObject({ kind: "report", inbox: false, meta: {} });
    expect(fs.existsSync(file)).toBe(true);
  });

  it("a catalog and kinds.yaml from the first build still open, evidence kind included; under the new defaults evidence waits to be sorted again", () => {
    const now = w.ctx.kinds;
    w.ctx.kinds = firstReleaseKinds();
    w.put("alpha/artifacts/live-check/run/1.png"); w.put("alpha/artifacts/decision-log.md");
    expect(scan(w.ctx)).toMatchObject({ created: 2, byKind: { evidence: 1, unsorted: 1 } });
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 0]);
    w.ctx.kinds = now;
    expect(scan(w.ctx)).toMatchObject({ created: 0, reclassified: 2, byKind: { unsorted: 1, decision: 1 } });
    expect(status(w.ctx)).toMatchObject({ inbox: 1, proposedKinds: { evidence: 1 } });
  });

  it("a folder registered as a whole is not opened again", () => {
    w.put("alpha/pack/a.md"); w.put("alpha/pack/b.md", "b");
    addItem(w.ctx, path.join(w.ws, "alpha/pack"), { kind: "source" });
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it.skipIf(process.getuid?.() === 0)("an unreadable file is reported, not fatal, and not called missing", () => {
    const p = w.put("alpha/spec/a.md"); w.put("alpha/spec/b.md");
    scan(w.ctx);
    fs.chmodSync(p, 0);
    fs.appendFileSync(path.join(w.ws, "alpha/spec/b.md"), "more");
    const r = scan(w.ctx);
    expect(r.unreadable).toEqual([p]);
    expect(changes(r)).toEqual([0, 1, 0, 0, 0, 0]);
  });
});

describe("an unsorted document that is gone", () => {
  const gone = { status: "deleted", inbox: false };

  it("leaves the inbox, also one already marked missing; a sorted one stays as missing", () => {
    const loose = w.put("alpha/loose.md"), old = w.put("alpha/old.md", "old"), spec = w.put("alpha/spec/a.md", "spec");
    scan(w.ctx);
    const [a, b, c] = [at("alpha/loose.md")!.id, at("alpha/old.md")!.id, at("alpha/spec/a.md")!.id];
    w.ctx.store.update(b, { missing: true }, "missing", "u"); // as an earlier version left it
    fs.rmSync(loose); fs.rmSync(old); fs.rmSync(spec);
    expect(scan(w.ctx).inbox).toBe(0);
    expect(w.ctx.store.get(a)).toMatchObject(gone);
    expect(w.ctx.store.get(b)).toMatchObject(gone);
    expect(w.ctx.store.get(c)).toMatchObject({ status: "current", missing: true });
    expect(w.ctx.store.events(a).map((e) => e.type)).toEqual(["created", "missing", "deleted"]);
    w.put("alpha/loose.md");
    expect(scan(w.ctx)).toMatchObject({ created: 1, inbox: 1 });
  });

  it("one with a proposed kind stays", () => {
    const p = w.put("alpha/loose.md");
    const { id } = addItem(w.ctx, p, { proposeKind: "odd" });
    fs.rmSync(p);
    scan(w.ctx);
    expect(w.ctx.store.get(id)).toMatchObject({ status: "current", missing: true, inbox: true });
  });

  it("a folder with no file in it counts as gone, and is not catalogued again", () => {
    fs.mkdirSync(path.join(w.ws, "alpha/x/y/empty/deeper"), { recursive: true });
    const { id } = addItem(w.ctx, path.join(w.ws, "alpha/x/y/empty"));
    expect(scan(w.ctx)).toMatchObject({ inbox: 0 });
    expect(w.ctx.store.get(id)).toMatchObject(gone);
    expect(changes(scan(w.ctx))).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

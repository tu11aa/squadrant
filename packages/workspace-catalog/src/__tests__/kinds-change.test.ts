import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem, closeItems } from "../catalog.js";
import { applyKinds, checkKinds, kindsUse } from "../kinds-change.js";
import { DEFAULT_KINDS_YAML, loadKinds } from "../kinds.js";
import { deleteItem } from "../retention.js";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

let w: World;
const live = () => path.join(w.ws, "kinds.yaml");
const draft = (edit: (text: string) => string) => { const p = path.join(w.ws, "draft.yaml"); fs.writeFileSync(p, edit(fs.readFileSync(live(), "utf8"))); return p; };
const kindsById = () => Object.fromEntries(w.ctx.store.list().map((i) => [path.relative(w.ws, i.location), i.kind]));
const CATCH = '  - { kind: unsorted, unit: folder, match: "*/*/*/*" }';
const addKind = (t: string, line: string) => t.replace("  tool: {", () => `  ${line}\n  tool: {`);
const addRule = (t: string, line: string) => t.replace(CATCH, () => `  ${line}\n${CATCH}`);
const renameReport = (t: string) => addRule(t.replace("  report: {", "  result: {").replaceAll("kind: report,", "kind: result,"),
  '- { kind: result, unit: folder, match: "*/report/*" }\n  - { kind: result, match: "*/report/**" }');

beforeEach(() => { w = world(); loadKinds(); });
afterEach(() => { w.dispose(); });

describe("checkKinds", () => {
  it("tells what a new kind and rule would sort, and writes nothing", () => {
    w.put("alpha/cv/a.md"); w.put("alpha/cv/b.md"); w.put("alpha/x/c.md"); w.put("alpha/spec/d.md"); w.put("alpha/m/n/o/1.txt"); w.put("alpha/m/n/o/2.txt");
    scan(w.ctx);
    const events = w.ctx.store.events().length, before = fs.readFileSync(live(), "utf8");
    const c = checkKinds(w.ctx, draft((t) => addKind(t, 'cv: { group: after, describe: "CV", retention: keep }')));
    expect(c).toMatchObject({ added: ["cv"], removed: [], changes: [{ from: "unsorted", to: "cv", count: 2 }], toDelete: [],
      before: { documents: 5, sorted: 1, files: 6, sortedFiles: 1 }, after: { documents: 5, sorted: 3, files: 6, sortedFiles: 3 } });
    expect(w.ctx.store.events()).toHaveLength(events);
    expect(fs.readFileSync(live(), "utf8")).toBe(before);
    expect(fs.readdirSync(path.join(w.ws, ".catalog")).filter((f) => f.includes("kinds"))).toEqual([]);
  });

  it("names every document that would get a delete date, or an earlier one", () => {
    w.put("alpha/research/old.md", "x", 40); w.put("alpha/research/new.md"); w.put("alpha/brief/b.md", "x", 40); w.put("alpha/spec/s.md", "x", 400);
    scan(w.ctx);
    const c = checkKinds(w.ctx, draft((t) => t.replace('to help decide", retention: keep', 'to help decide", retention: { fallback_days: 30, then: delete }').replace('session", retention: { fallback_days: 90, then: hide }', 'session", retention: { fallback_days: 50, then: delete }')));
    expect(c.toDelete.map((i) => i.title).sort()).toEqual(["b", "new", "old"]);
    expect(c.dueNow).toBe(1);
  });

  it("names a document that was moved by hand and listed before the scan", () => {
    const old = addItem(w.ctx, w.put("alpha/artifacts/reports/one.md", "x", 400), { title: "Old" });
    scan(w.ctx);
    const to = path.join(w.ws, "alpha/artifacts/research/one.md");
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(old.location, to);
    addItem(w.ctx, to);
    const c = checkKinds(w.ctx, draft((t) => t.replace(/^( {2}report: \{.*)retention: [^}]*?(\{[^}]*\}|keep|[a-z]+) \}/m, "$1retention: { fallback_days: 30, then: delete } }")));
    expect(c.toDelete.map((i) => i.id)).toEqual([old.id]);
  });

  it("answers when the version a moved document replaces was deleted", () => {
    const zero = addItem(w.ctx, w.put("alpha/artifacts/reports/zero.md", "z"));
    const old = addItem(w.ctx, w.put("alpha/artifacts/reports/one.md", "x"));
    scan(w.ctx);
    const to = path.join(w.ws, "alpha/artifacts/research/one.md");
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(old.location, to);
    addItem(w.ctx, to, { supersedes: zero.id });
    deleteItem(w.ctx, w.ctx.store.get(zero.id)!);
    expect(() => checkKinds(w.ctx, draft((t) => t))).not.toThrow();
  });

  it("follows a draft's own roots", () => {
    const out = fs.mkdtempSync(path.join(path.dirname(w.ws), "kinds-root-"));
    try {
      w.put(path.join(out, "a.md"));
      scan(w.ctx);
      expect(checkKinds(w.ctx, draft((t) => t.replace("roots: []", `roots:\n  - { path: "${out}", project: demo }`))).after.documents).toBe(1);
    } finally { fs.rmSync(out, { recursive: true }); }
  });

  it("refuses an invalid draft, a wrong --replace, and an old folder no rule covers", () => {
    w.put("alpha/report/a.md");
    scan(w.ctx);
    expect(() => checkKinds(w.ctx, draft(() => "kinds: ["))).toThrow("draft.yaml");
    const same = draft((t) => t);
    expect(() => checkKinds(w.ctx, same, { nope: "spec" })).toThrow('no kind "nope" in kinds.yaml');
    expect(() => checkKinds(w.ctx, same, { report: "spec" })).toThrow('the draft still has kind "report"');
    expect(() => checkKinds(w.ctx, draft(renameReport), { report: "nope" })).toThrow('the draft has no kind "nope"');
    const noRule = draft((t) => renameReport(t).replace('  - { kind: result, match: "*/report/**" }\n', ""));
    expect(() => checkKinds(w.ctx, noRule, { report: "result" })).toThrow('- { kind: result, match: "*/report/**" }');
  });

  it("a renamed folder kind needs its folder rule too", () => {
    w.put("alpha/proto/one/index.html");
    scan(w.ctx);
    const edit = (t: string) => addRule(t.replace("  proto: {", "  mock: {").replace("kind: proto,", "kind: mock,"), '- { kind: mock, match: "*/proto/**" }');
    expect(() => checkKinds(w.ctx, draft(edit), { proto: "mock" })).toThrow('- { kind: mock, unit: folder, match: "*/proto/*" }');
    const ok = draft((t) => addRule(t.replace("  proto: {", "  mock: {").replace("kind: proto,", "kind: mock,"), '- { kind: mock, unit: folder, match: "*/proto/*" }\n  - { kind: mock, match: "*/proto/**" }'));
    expect(checkKinds(w.ctx, ok, { proto: "mock" }).changes).toEqual([{ from: "proto", to: "mock", count: 1 }]);
  });
});

it("a renamed kind that gives up its folder under artifacts/ needs a rule for it; one that keeps the folder does not", () => {
  w.put("alpha/artifacts/reports/a.md");
  scan(w.ctx);
  const keeps = (t: string) => t.replace("  report: {", "  result: {").replaceAll("kind: report,", "kind: result,");
  expect(checkKinds(w.ctx, draft(keeps), { report: "result" }).changes).toEqual([{ from: "report", to: "result", count: 1 }]);
  expect(() => checkKinds(w.ctx, draft((t) => keeps(t).replace("folder: reports, ", "")), { report: "result" })).toThrow('- { kind: result, match: "*/artifacts/reports/**" }');
});

describe("applyKinds", () => {
  const apply = (p: string, replace: Record<string, string> = {}, allowDelete?: number) =>
    applyKinds(w.ctx, p, { replace, checked: checkKinds(w.ctx, p, replace).code, allowDelete });
  const reload = () => { w.ctx.kinds = loadKinds(); };

  it("rename: every document follows, comments survive, new files in the old folder too; the backup takes it back", () => {
    const old = [w.put("alpha/report/a.md"), w.put("demo/reports/b.md")];
    scan(w.ctx);
    closeItems(w.ctx, { id: addItem(w.ctx, old[1]).id });
    const text = fs.readFileSync(live(), "utf8"), kinds = kindsById();
    const r = apply(draft(renameReport), { report: "result" });
    expect(kindsById()).toEqual({ "alpha/report/a.md": "result", "demo/reports/b.md": "result" });
    expect(w.ctx.store.events(addItem(w.ctx, old[0]).id).at(-1)).toMatchObject({ type: "reclassified", detail: { from: "report", to: "result" } });
    expect(fs.readFileSync(live(), "utf8")).toContain("# Ordered; the first match wins.");
    reload();
    w.put("alpha/report/c.md");
    scan(w.ctx);
    expect(kindsById()["alpha/report/c.md"]).toBe("result");
    expect(fs.readFileSync(r.backup, "utf8")).toBe(text);

    apply(r.backup, { result: "report" });
    expect(kindsById()).toEqual({ ...kinds, "alpha/report/c.md": "report" });
    expect(fs.readFileSync(live(), "utf8")).toBe(text);
  });

  it("merge and remove carry every document; the measured numbers are the promised ones", () => {
    w.put("alpha/log/a.md"); w.put("alpha/backlog/b.md"); w.put("alpha/x/c.md");
    scan(w.ctx);
    const drop = (t: string, k: string) => t.split("\n").filter((l) => !l.startsWith(`  ${k}: {`) && !l.includes(`{ kind: ${k},`)).join("\n");
    const p = draft((t) => addRule(drop(drop(t, "log"), "backlog"), '- { kind: research, match: "*/log/**" }')), promised = checkKinds(w.ctx, p, { log: "research" });
    expect(promised.removed.sort()).toEqual(["backlog", "log"]);
    const r = apply(p, { log: "research" });
    expect(kindsById()).toEqual({ "alpha/log/a.md": "research", "alpha/backlog/b.md": "unsorted", "alpha/x/c.md": "unsorted" });
    expect(r.after).toEqual(promised.after);
    expect(w.ctx.store.list({ inbox: true }).map((i) => i.meta.proposed_kind).sort()).toEqual(["backlog", undefined]);
  });

  it("refuses a change since the check, and documents for the delete list that nobody accepted; both leave everything as it was", () => {
    w.put("alpha/research/a.md");
    scan(w.ctx);
    const p = draft((t) => t.replace('to help decide", retention: keep', 'to help decide", retention: { fallback_days: 30, then: delete }'));
    const { code } = checkKinds(w.ctx, p), text = fs.readFileSync(live(), "utf8");
    expect(() => applyKinds(w.ctx, p, { checked: code })).toThrow("1 document would go to the delete list");
    expect(() => applyKinds(w.ctx, p, { checked: code, allowDelete: 2 })).toThrow("1 document would go to the delete list");
    expect(fs.readFileSync(live(), "utf8")).toBe(text);
    fs.appendFileSync(live(), "# mine\n");
    expect(() => applyKinds(w.ctx, p, { checked: code, allowDelete: 1 })).toThrow("changed since that check");
    expect(fs.readFileSync(live(), "utf8")).toBe(text + "# mine\n");
    expect(fs.existsSync(path.join(w.ws, ".catalog/kinds-backup"))).toBe(false);
    apply(p, {}, 1);
    expect(loadKinds().kinds.research.retention).toMatchObject({ then: "delete" });
  });
});

it("kindsUse counts documents per kind and hits per rule", () => {
  w.put("alpha/spec/a.md"); w.put("alpha/briefs/b.md"); w.put("demo/briefs/c.md"); w.put("alpha/proto/run/1.png"); w.put("alpha/x/d.md");
  scan(w.ctx);
  const u = kindsUse(w.ctx), hits = (m: string) => u.rules.find((r) => r.match === m)!.hits;
  expect(u.kinds.find((k) => k.name === "brief")).toMatchObject({ documents: 2, group: "before" });
  expect([hits("*/briefs/**"), hits("*/artifacts/backlog.md"), hits("**")]).toEqual([2, 0, 1]);
  expect(u.byFolder).toBe(2);
  expect(u).toMatchObject({ file: live(), tally: { documents: 5, sorted: 4 } });
  expect(DEFAULT_KINDS_YAML).toContain("workspace kinds");
});

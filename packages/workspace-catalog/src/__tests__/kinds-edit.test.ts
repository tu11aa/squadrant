import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAction } from "../actions.js";
import { addItem } from "../catalog.js";
import { kindsMark } from "../kinds-edit.js";
import { behindDefaults, classify, DEFAULT_KINDS_YAML, kindsFile, loadKinds, parseKinds } from "../kinds.js";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); w.ctx.by = "dashboard"; fs.writeFileSync(kindsFile(), DEFAULT_KINDS_YAML); });
afterEach(() => { w.dispose(); });

const text = () => fs.readFileSync(kindsFile(), "utf8");
/** As the panel does it: the kinds are read again for every request. The page knows the file as it is now. */
const act = (action: string, input: Record<string, unknown>) => { w.ctx.kinds = loadKinds(); return runAction(w.ctx, action, { seen: kindsMark(), ...input }); };
/** The lines that are not in both texts. */
const changed = (before: string, after: string) => { const a = before.split("\n"), b = after.split("\n"); return [a.filter((l) => !b.includes(l)), b.filter((l) => !a.includes(l))]; };
const byPath = () => Object.fromEntries(w.ctx.store.list().map((i) => [path.relative(w.ws, i.location), i.kind]));
const backups = () => { const d = path.join(w.ws, ".catalog/kinds-backup"); return fs.existsSync(d) ? fs.readdirSync(d) : []; };
const spec = { was: "spec", name: "spec", describe: "What will be built and how", group: "before", retention: "keep" };

describe("editKind", () => {
  it("rewrites its one line, keeps the comment behind it, and keeps a backup", () => {
    fs.writeFileSync(kindsFile(), text().replace(/^(  spec: .*)$/m, "$1   # mine, { not } a map"));
    const before = text();
    expect(act("editKind", { ...spec, describe: 'Says "what", and how: # {x}', group: "after", retention: { closed_days: 30, fallback_days: 90, then: "hide", delete_days: 180 } })).toEqual({ ok: true, message: "spec saved" });
    expect(changed(before, text())).toEqual([[expect.stringMatching(/^ {2}spec: /)],
      ['  spec: { group: after, folder: specs, unit: file, describe: "Says \\"what\\", and how: # {x}", retention: { closed_days: 30, fallback_days: 90, then: hide, delete_days: 180 } }   # mine, { not } a map']]);
    expect(loadKinds().kinds.spec).toEqual({ describe: 'Says "what", and how: # {x}', group: "after", folder: "specs", unit: "file", retention: { closed_days: 30, fallback_days: 90, then: "hide", delete_days: 180 } });
    expect(backups()).toHaveLength(1);
    expect(fs.readFileSync(path.join(w.ws, ".catalog/kinds-backup", backups()[0]), "utf8")).toBe(before);
  });

  it("asks for a yes to the exact number of documents that get a delete date, and writes nothing before it", () => {
    w.put("alpha/artifacts/specs/a.md"); w.put("demo/artifacts/specs/b.md");
    scan(w.ctx);
    const before = text(), gone = { ...spec, retention: { fallback_days: 90, then: "delete" } };
    expect(act("editKind", gone)).toEqual({ ok: false, deletes: 2, message: expect.stringContaining("2 documents get a date for the delete list") });
    expect(act("editKind", { ...gone, allowDelete: 1 })).toMatchObject({ ok: false, deletes: 2 });
    expect([text(), backups()]).toEqual([before, []]);
    expect(act("editKind", { ...gone, allowDelete: 2 })).toMatchObject({ ok: true });
    expect(loadKinds().kinds.spec.retention).toEqual({ fallback_days: 90, then: "delete" });
  });

  it("refuses a page that shows an older file, and values the file could not hold", () => {
    const old = kindsMark();
    fs.appendFileSync(kindsFile(), "# mine\n");
    const before = text();
    expect(act("editKind", { ...spec, seen: old, describe: "x" })).toEqual({ ok: false, message: "kinds.yaml has changed since this page was opened. Refresh, then change it again" });
    for (const [over, says] of [[{ describe: " " }, "one line saying"], [{ name: "Spec!" }, "lowercase"], [{ name: "plan" }, "already a kind"], [{ group: "nope" }, "No group"],
      [{ retention: { fallback_days: 1.5, then: "hide" } }, "whole number"], [{ retention: { fallback_days: 90, then: "hide", delete_days: 90 } }, "more than 90 days"],
      [{ retention: { fallback_days: 90, then: "delete", delete_days: 180 } }, "hidden first"], [{ was: "unsorted" }, "No kind"], [{ was: "toString" }, "No kind"]] as const) {
      expect(act("editKind", { ...spec, ...over })).toMatchObject({ ok: false, message: expect.stringContaining(says) });
    }
    expect(text()).toBe(before);
  });

  it("leaves a file that is written over several lines alone", () => {
    fs.writeFileSync(kindsFile(), text().replace(/^ {2}spec: .*$/m, '  spec:\n    group: before\n    folder: specs\n    describe: "x"\n    retention: keep'));
    const before = text();
    expect(act("editKind", { ...spec, describe: "y" })).toEqual({ ok: false, message: "kinds.yaml is written in a way this page cannot change; change it by hand" });
    expect(act("removeKind", { name: "spec" })).toMatchObject({ ok: false });
    expect(act("editKind", { ...spec, was: "plan", name: "plan" })).toMatchObject({ ok: true }); // another line of it can change
    expect(before).toContain("    folder: specs");
    expect(text()).toContain("    folder: specs");
  });
});

describe("rename", () => {
  it("takes documents, rules and outside folders along; the folder stays, and an old folder of that name still counts", () => {
    const out = fs.mkdtempSync(path.join(w.ws, "..", "sq-out-"));
    try {
      fs.writeFileSync(kindsFile(), text().replace("roots: []", `roots:\n  - { path: "${out}", project: demo, kind: brief }   # kind: brief`));
      w.ctx.kinds = loadKinds(); w.ctx.roots.push(...w.ctx.kinds.roots);
      w.put("alpha/artifacts/briefs/a.md"); w.put("alpha/brief/b.md"); w.put("alpha/briefs/c.md"); w.put(path.join(out, "d.md"));
      scan(w.ctx);
      const before = text();
      expect(act("editKind", { was: "brief", name: "order", describe: "Starts a crew or a session", group: "before", retention: { fallback_days: 90, then: "hide" } })).toEqual({ ok: true, message: "brief is now order" });
      expect(new Set(Object.values(byPath()))).toEqual(new Set(["order"]));
      const k = loadKinds();
      expect(k.kinds.order).toMatchObject({ folder: "briefs", unit: "file" });
      expect(Object.keys(k.kinds).indexOf("order")).toBe(4);
      expect(k.roots[0].kind).toBe("order");
      for (const f of ["alpha/brief/new.md", "alpha/briefs/new.md", "alpha/artifacts/briefs/new.md"]) expect(classify(f, false, k)?.kind).toBe("order");
      expect(changed(before, text())[1]).toEqual([expect.stringMatching(/^ {2}order: /), '  - { kind: order, match: "*/brief/**" }', '  - { kind: order, match: "*/briefs/**" }', `  - { path: "${out}", project: demo, kind: order }   # kind: brief`]);
      expect(w.ctx.store.list({ inbox: true })).toEqual([]);
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  });

  it("a kind that squadrant files under by name keeps it, and can still change otherwise", () => {
    const link = { was: "link", describe: "A link", group: "outside", retention: "keep" };
    expect(act("editKind", { ...link, name: "url" })).toMatchObject({ ok: false, message: expect.stringContaining("squadrant itself saves documents as link") });
    w.ctx.roots.push({ path: path.join(w.ws, "planner"), project: "alpha", files: [{ match: "*.md", kind: "report" }], listed: true });
    expect(act("removeKind", { name: "report", to: "review" })).toMatchObject({ ok: false, message: expect.stringContaining("as report") });
    expect(act("editKind", { ...link, name: "link" })).toMatchObject({ ok: true });
    for (const name of ["decision", "log", "live-check"]) expect(act("removeKind", { name, to: "spec" })).toMatchObject({ ok: false, message: expect.stringContaining(`as ${name}`) });
  });
});

describe("removeKind", () => {
  it("gives its documents, rules and folder to the kind picked, and needs one when it has any", () => {
    w.put("alpha/artifacts/research/a.md"); w.put("alpha/artifacts/research/run/index.html"); w.put("alpha/artifacts/architecture/b.md");
    scan(w.ctx);
    expect(act("removeKind", { name: "research" })).toMatchObject({ ok: false, message: expect.stringContaining("pick the kind they become") });
    expect(act("removeKind", { name: "research", to: "research" })).toMatchObject({ ok: false });
    expect(act("removeKind", { name: "research", to: "spec" })).toEqual({ ok: true, message: "Kind research removed. 3 documents are now spec" });
    expect(new Set(Object.values(byPath()))).toEqual(new Set(["spec"]));
    w.put("alpha/artifacts/research/later.md");
    w.ctx.kinds = loadKinds(); scan(w.ctx);
    expect(byPath()["alpha/artifacts/research/later.md"]).toBe("spec");
    expect(text()).not.toMatch(/kind: research|^ {2}research:/m);
  });

  it("without documents it goes with its rules, and names the delete list when the new kind has one", () => {
    expect(act("removeKind", { name: "meeting" })).toEqual({ ok: true, message: "Kind meeting removed" });
    expect(text()).not.toContain("kind: meeting");
    w.put("alpha/artifacts/specs/a.md"); w.ctx.kinds = loadKinds(); scan(w.ctx);
    expect(act("removeKind", { name: "spec", to: "scratch" })).toMatchObject({ ok: false, deletes: 1 });
    expect(act("removeKind", { name: "spec", to: "scratch", allowDelete: 1 })).toMatchObject({ ok: true });
  });

  it("an own rule for a place inside its folder keeps winning, as it did before", () => {
    fs.writeFileSync(kindsFile(), text().replace("rules:\n", 'rules:\n  - { kind: source, match: "*/artifacts/research/raw/**" }\n'));
    w.put("alpha/artifacts/research/raw/a.csv"); w.put("alpha/artifacts/research/b.md"); w.put("alpha/research/raw/c.md");
    w.ctx.kinds = loadKinds(); scan(w.ctx);
    const files = ["alpha/artifacts/research/raw/new.csv", "alpha/artifacts/research/new.md", "alpha/research/raw/new.md"];
    const was = files.map((f) => classify(f, false, loadKinds())!.kind);
    expect(was).toEqual(["source", "research", "research"]);
    expect(act("removeKind", { name: "research", to: "spec" })).toMatchObject({ ok: true });
    expect(files.map((f) => classify(f, false, loadKinds())!.kind)).toEqual(["source", "spec", "spec"]);
  });
});

describe("newKind", () => {
  it("writes folder, unit and the whole keeping time, above unsorted", () => {
    expect(act("newKind", { name: "dataset", describe: "Data", group: "outside", folder: "data", unit: "file-or-folder", retention: { closed_days: 7, fallback_days: 60, then: "hide", delete_days: 90 } })).toMatchObject({ ok: true });
    expect(text()).toContain('  dataset: { group: outside, folder: data, unit: file-or-folder, describe: "Data", retention: { closed_days: 7, fallback_days: 60, then: hide, delete_days: 90 } }\n  unsorted: ');
    expect(act("newKind", { name: "raw", describe: "Raw", group: "outside", folder: "data", retention: "keep" })).toEqual({ ok: false, message: "The folder data is already the one of dataset" });
    expect(act("newKind", { name: "null", describe: "A word YAML reads as nothing", group: "outside", retention: "keep" })).toMatchObject({ ok: true });
    expect(Object.keys(loadKinds().kinds)).toContain("null");
  });
});

describe("groups", () => {
  const look = { color: "--f-tools", icon: "star" };
  it("adds, changes and removes one; a group with kinds and the group of unsorted stay", () => {
    expect(act("newGroup", { label: "Từ khách hàng", ...look })).toMatchObject({ ok: true });
    expect(loadKinds().groups["tu-khach-hang"]).toEqual({ label: "Từ khách hàng", ...look });
    expect(act("newGroup", { label: "from outside", ...look })).toMatchObject({ ok: false });
    expect(act("editGroup", { id: "tu-khach-hang", label: "Customers", color: "#112233", icon: "chat" })).toEqual({ ok: true, message: "Group Customers saved" });
    expect(act("editGroup", { id: "tools", label: "Tools", color: "red; }", icon: "x" })).toMatchObject({ ok: false });
    expect(act("removeGroup", { id: "tools" })).toMatchObject({ ok: false, message: expect.stringContaining("still in this group") });
    expect(act("removeGroup", { id: "tu-khach-hang" })).toMatchObject({ ok: true });
    expect(act("editGroup", { id: "unsorted", label: "x", ...look })).toMatchObject({ ok: false });
    expect(text()).toBe(DEFAULT_KINDS_YAML);
  });
});

describe("useDefault", () => {
  const first = () => fs.readFileSync(new URL("./fixtures/kinds-first-release.yaml", import.meta.url), "utf8");
  const start = (yaml: string) => { fs.writeFileSync(kindsFile(), yaml); w.ctx.kinds = loadKinds(); };

  it("all of them: an old file ends up with nothing behind, own kinds and rules stay, no sorted document changes kind", () => {
    start(first().replace(/^( +)unsorted: (.*retention.*)$/m, '$1memo: { group: tools, describe: "Mine", retention: keep }\n$1unsorted: $2'));
    w.put("alpha/spec/a.md"); w.put("alpha/reports/b.md"); w.put("alpha/backup/c.patch");
    scan(w.ctx);
    const kinds = byPath(), rules = loadKinds().rules, was = Object.keys(loadKinds().kinds);
    let r = act("useDefault", { all: true });
    if (r.deletes) r = act("useDefault", { all: true, allowDelete: r.deletes });
    expect(r).toEqual({ ok: true, message: "Your kinds are as in the defaults" });
    const now = loadKinds(), def = parseKinds(DEFAULT_KINDS_YAML, "x");
    expect(behindDefaults(now)).toEqual([]);
    expect(kinds["alpha/backup/c.patch"]).toBe("unsorted"); // the old file has no such kind, so it waited
    expect(byPath()).toEqual({ ...kinds, "alpha/backup/c.patch": "backup" });
    expect(now.rules).toEqual(rules);
    for (const k of was) expect(Object.keys(now.kinds)).toContain(k);
    expect(Object.keys(now.groups).filter((g) => Object.hasOwn(def.groups, g))).toEqual(Object.keys(def.groups));
    for (const g of Object.keys(now.groups)) expect(Object.values(now.kinds).some((k) => k.group === g)).toBe(true);
    expect(act("useDefault", { all: true })).toMatchObject({ ok: false });
  });

  it("one of them changes that only, and brings the group it needs", () => {
    start(DEFAULT_KINDS_YAML.replace(/^ {2}after: .*\n/m, "").replaceAll("{ group: after,", "{ group: before,"));
    expect(act("useDefault", { label: "In another group", name: "log" })).toEqual({ ok: true, message: "log is as in the defaults" });
    const k = loadKinds();
    expect([k.kinds.log.group, k.kinds.report.group, Object.keys(k.groups)[1]]).toEqual(["after", "before", "after"]);
    expect(act("useDefault", { label: "In another group", name: "log" })).toMatchObject({ ok: false });
  });
});

it("a new kind sorts the documents that wait for it", () => {
  const i = addItem(w.ctx, w.put("alpha/x/a.md"), { proposeKind: "dataset" });
  expect(act("newKind", { name: "dataset", describe: "Data", group: "outside", retention: "keep" })).toEqual({ ok: true, message: "Kind dataset added. 1 waiting document sorted", mark: kindsMark() });
  expect(w.ctx.store.get(i.id)).toMatchObject({ kind: "dataset", inbox: false });
});

it("a new kind is held back like any change: an old page, and waiting documents that would get a delete date", () => {
  addItem(w.ctx, w.put("alpha/x/a.md"), { proposeKind: "dataset" });
  const before = text(), dataset = { name: "dataset", describe: "Data", group: "outside", retention: { fallback_days: 9, then: "delete" } };
  expect(act("newKind", { ...dataset, seen: "old" })).toMatchObject({ ok: false, message: expect.stringContaining("Refresh") });
  expect(act("newKind", dataset)).toMatchObject({ ok: false, deletes: 1 });
  expect(text()).toBe(before);
  expect(act("newKind", { ...dataset, allowDelete: 1 })).toMatchObject({ ok: true });
});

it("a folder rule from the Sort dialog hands on the new mark, but not to a page that was old already", () => {
  const sort = (rel: string, seen: string) => act("sort", { ids: [addItem(w.ctx, w.put(rel)).id], kind: "spec", rule: true, seen });
  expect(sort("alpha/x/a.md", kindsMark())).toMatchObject({ ok: true, mark: kindsMark() });
  expect(sort("alpha/y/a.md", "old").mark).toBeUndefined();
});

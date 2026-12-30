import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderRule, MAX_FILE_BYTES, runAction } from "../actions.js";
import { addItem } from "../catalog.js";
import { classify, DEFAULT_KINDS_YAML, kindsFile, loadKinds, parseKinds } from "../kinds.js";
import { kindsMark } from "../kinds-edit.js";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); w.ctx.by = "dashboard"; fs.writeFileSync(kindsFile(), DEFAULT_KINDS_YAML); });
afterEach(() => { w.dispose(); });

/** The panel reads the kinds again for every request. */
const act = (action: string, input: unknown) => { w.ctx.kinds = loadKinds(); return runAction(w.ctx, action, action === "newKind" ? { seen: kindsMark(), ...(input as object) } : input); };
const item = (id: string) => w.ctx.store.get(id)!;
const unsorted = (rel: string, ageDays?: number) => addItem(w.ctx, w.put(rel, rel, ageDays));
const last = (id: string) => w.ctx.store.events(id).at(-1)!;
const yamlText = () => fs.readFileSync(kindsFile(), "utf8");

describe("features", () => {
  const listed = () => fs.writeFileSync(kindsFile(), yamlText().replace("features: {}", "features:\n  alpha: [orders, sign-in]"));

  it("replaces the list, and puts the old one back for Undo; a name not in the project's list changes nothing", () => {
    listed();
    const a = unsorted("alpha/x/orders-a.md");
    expect(act("features", { id: a.id, features: ["sign-in", "orders"] })).toEqual({ ok: true, message: "Features: sign-in, orders" });
    expect(item(a.id).meta.features).toBe("sign-in orders");
    expect(act("features", { id: a.id, features: [] })).toEqual({ ok: true, message: "No feature" });
    expect(act("features", { id: a.id, features: ["billing"] })).toMatchObject({ ok: false, message: expect.stringContaining("orders, sign-in") });
    expect(act("features", { id: a.id, features: "orders" })).toMatchObject({ ok: false });
    expect(item(a.id).meta.features).toBe("");
  });
});

describe("file a dropped document", () => {
  const drop = (over: Record<string, unknown> = {}) =>
    act("file", { name: "Export.pdf", data: Buffer.from("one").toString("base64"), kind: "source", project: "alpha", title: "Export", ...over });
  const sources = () => { const d = path.join(w.ws, "alpha/artifacts/sources"); return fs.existsSync(d) ? fs.readdirSync(d).sort() : []; };

  it("saves a copy and answers its id; the same name again gets -2 and overwrites nothing", () => {
    const first = drop(), second = drop({ data: Buffer.from("two").toString("base64") });
    expect(first).toMatchObject({ ok: true, id: expect.any(String), message: expect.stringContaining("alpha/artifacts/sources/export-") });
    expect(second).toMatchObject({ ok: true });
    expect(second.id).not.toBe(first.id);
    expect(sources()).toHaveLength(2);
    expect(sources().some((n) => n.endsWith("-2.pdf"))).toBe(true);
    expect(fs.readFileSync(item(first.id!).location, "utf8")).toBe("one");
    expect(fs.readFileSync(item(second.id!).location, "utf8")).toBe("two");
  });

  it("refuses an unknown kind or feature, and a file over the limit, and writes nothing", () => {
    expect(drop({ kind: "nope" })).toMatchObject({ ok: false, message: expect.stringContaining("nope") });
    expect(drop({ feature: "billing" })).toMatchObject({ ok: false, message: expect.stringContaining("billing") });
    expect(drop({ project: "gamma" })).toMatchObject({ ok: false });
    expect(drop({ data: Buffer.alloc(MAX_FILE_BYTES + 1).toString("base64") })).toEqual({ ok: false, message: "Export.pdf is over the limit of 25 MB" });
    expect(sources()).toEqual([]);
    expect(w.ctx.store.list()).toEqual([]);
  });

  it("Undo takes back that one filing only, and never something that was not filed", () => {
    const first = drop(), second = drop(), own = unsorted("alpha/x/a.md");
    const kept = item(second.id!).location;
    expect(act("unfile", { id: first.id })).toEqual({ ok: true, message: "Taken back. The copy is in .catalog/undone/" });
    expect([item(first.id!).status, item(second.id!).status, fs.existsSync(kept)]).toEqual(["deleted", "current", true]);
    expect(act("unfile", { id: own.id })).toMatchObject({ ok: false });
    expect(fs.existsSync(own.location)).toBe(true);
  });
});

describe("delete", () => {
  it("removes the file for good and keeps the history; a link only leaves the catalog", () => {
    const a = unsorted("alpha/x/a.md");
    expect(act("delete", { id: a.id })).toEqual({ ok: true, message: `Deleted ${a.title}` });
    expect([fs.existsSync(a.location), item(a.id).status, last(a.id).type, last(a.id).by]).toEqual([false, "deleted", "deleted", "dashboard"]);
    expect(act("delete", { id: a.id })).toMatchObject({ ok: false });
    const link = addItem(w.ctx, "https://example.com/x", { project: "alpha" });
    expect(act("delete", { id: link.id })).toEqual({ ok: true, message: "Link removed" });
  });

  it("refuses a folder that holds another document, and a file swapped for a link that leads elsewhere", () => {
    const inner = unsorted("alpha/x/run/note.md"), folder = addItem(w.ctx, path.join(w.ws, "alpha/x/run"), { kind: "report" });
    expect(act("delete", { id: folder.id })).toMatchObject({ ok: false, message: expect.stringContaining("1 other document") });
    expect(fs.existsSync(inner.location)).toBe(true);
    const a = unsorted("alpha/x/a.md"), other = unsorted("alpha/x/b.md");
    fs.rmSync(a.location);
    fs.symlinkSync(other.location, a.location);
    expect(act("delete", { id: a.id })).toMatchObject({ ok: false });
    expect([fs.existsSync(other.location), item(a.id).status]).toEqual([true, "current"]);
  });
});

describe("delete in a module's folder", () => {
  it("is refused: the module keeps those files", () => {
    const a = unsorted("alpha/x/kept.md");
    w.ctx.roots = [{ path: path.dirname(a.location), project: "alpha", listed: true, files: [{ match: "*", kind: "log" }] }];
    expect(act("delete", { id: a.id })).toMatchObject({ ok: false, message: expect.stringContaining("module") });
    expect(fs.existsSync(a.location)).toBe(true);
  });
});

describe("outside places", () => {
  it("offers no folder rule where the place names the kind, because a rule would change nothing", () => {
    const out = path.join(w.ws, "..", path.basename(w.ws) + "-notes");
    try {
      const f = w.put(path.join(out, "x/a.md"));
      expect(folderRule({ roots: [{ path: out, project: "alpha", from: "notes", kind: "source", listed: true }] }, { unit: "file", location: f } as never)).toBeNull();
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  });
});

describe("sort", () => {
  it("sorts one with a title and a note, and says who did it", () => {
    const a = unsorted("alpha/x/a.md");
    expect(act("sort", { ids: [a.id], kind: "research", title: "Ranking", note: "keep" })).toEqual({ ok: true, message: "Sorted as research" });
    expect(item(a.id)).toMatchObject({ kind: "research", inbox: false, title: "Ranking", meta: { note: "keep" } });
    expect(last(a.id)).toMatchObject({ type: "reclassified", by: "dashboard" });
  });

  it("sorts several; a refused one leaves all as they were", () => {
    const a = unsorted("alpha/x/a.md"), b = unsorted("alpha/x/b.md");
    expect(act("sort", { ids: [a.id, "wnothere"], kind: "log" }).ok).toBe(false);
    expect(item(a.id).inbox).toBe(true);
    expect(act("sort", { ids: [a.id, b.id], kind: "log" })).toEqual({ ok: true, message: "2 sorted as log" });
    expect([item(a.id).kind, item(b.id).kind]).toEqual(["log", "log"]);
  });

  it("refuses a kind that does not exist, and unsorted", () => {
    const a = unsorted("alpha/x/a.md");
    for (const kind of ["nope", "unsorted", "__proto__"]) expect(act("sort", { ids: [a.id], kind }).ok).toBe(false);
    expect(item(a.id).inbox).toBe(true);
  });

  it("same for the folder: adds a rule above the unsorted rules, so new files get the kind; comments stay", () => {
    const a = unsorted("alpha/x/a.md"), b = unsorted("alpha/x/b.md");
    expect(act("sort", { ids: [a.id, b.id], kind: "log", rule: true })).toEqual({ ok: true, message: "2 sorted as log. Rule added for this folder" });
    const text = yamlText();
    expect(text).toContain('  - { kind: log, match: "alpha/x/*" }\n');
    expect(text.indexOf('match: "alpha/x/*"')).toBeLessThan(text.indexOf("{ kind: unsorted, unit: folder"));
    expect(text).toContain("# The closed list.");
    expect(classify("alpha/x/new.md", false, parseKinds(text, "k"))).toMatchObject({ kind: "log", inbox: false });
    w.put("alpha/x/new.md"); w.ctx.kinds = loadKinds(); scan(w.ctx);
    expect(w.ctx.store.byLocation(path.join(w.ws, "alpha/x/new.md"))).toMatchObject({ kind: "log", inbox: false });
  });

  it("no rule for a folder a pattern cannot name, nor when an earlier rule already covers it", () => {
    const odd = unsorted("alpha/x [1]/a.md");
    expect(folderRule(w.ctx, odd)).toBeNull();
    expect(act("sort", { ids: [odd.id], kind: "log", rule: true })).toEqual({ ok: true, message: "Sorted as log" });
    const b = addItem(w.ctx, w.put("alpha/briefs/b.md"), { kind: "unsorted" });
    const before = yamlText();
    expect(act("sort", { ids: [b.id], kind: "log", rule: true })).toEqual({ ok: true, message: "Sorted as log. No rule added: an earlier rule in kinds.yaml already covers this folder" });
    expect(yamlText()).toBe(before);
  });
});

describe("new kind", () => {
  const dataset = { name: "dataset", describe: 'Data files: "raw"', group: "outside", retention: "keep" };

  it("adds one line before unsorted and sorts the documents waiting for it", () => {
    const a = addItem(w.ctx, w.put("alpha/x/a.csv"), { proposeKind: "dataset" });
    expect(act("newKind", dataset)).toEqual({ ok: true, mark: kindsMark(), message: "Kind dataset added. 1 waiting document sorted" });
    expect(item(a.id)).toMatchObject({ kind: "dataset", inbox: false });
    const text = yamlText();
    expect(text).toMatch(/  dataset: \{ group: outside, unit: file, describe: "Data files: .*raw.*", retention: keep \}\n  unsorted:/);
    expect(parseKinds(text, "k").kinds.dataset.describe).toBe(dataset.describe);
    expect(text.split("\n").length).toBe(DEFAULT_KINDS_YAML.split("\n").length + 1);
  });

  it("writes a retention with days, after a yes when it puts waiting documents on the delete list", () => {
    addItem(w.ctx, w.put("alpha/x/a.csv", "a", 40), { proposeKind: "dump" });
    expect(act("newKind", { allowDelete: 1, name: "dump", describe: "Dumps", group: "throwaway", retention: { fallback_days: 7, then: "delete" } }).ok).toBe(true);
    expect(yamlText()).toContain("retention: { fallback_days: 7, then: delete } }");
  });

  it("refuses a bad name, a second kind of that name, an empty description, an unknown group or retention, and writes nothing", () => {
    for (const bad of [{ name: "Data Set" }, { name: "a: {" }, { name: "log" }, { describe: " " }, { group: "nope" }, { retention: { fallback_days: -1, then: "delete" } }, { retention: { fallback_days: 1, then: "burn" } }]) {
      expect(act("newKind", { ...dataset, ...bad }).ok, JSON.stringify(bad)).toBe(false);
      expect(yamlText()).toBe(DEFAULT_KINDS_YAML);
    }
  });
});

describe("add link", () => {
  const link = { url: "https://example.com/a", project: "alpha", title: "A page", note: "read" };

  it("saves the address once, and updates it the second time", () => {
    expect(act("addLink", link)).toEqual({ ok: true, message: "Link saved. Nothing was downloaded" });
    expect(act("addLink", { ...link, title: "B", note: "" })).toEqual({ ok: true, message: "That link was already saved; updated it" });
    expect(w.ctx.store.list()).toHaveLength(1);
    expect(w.ctx.store.list()[0]).toMatchObject({ kind: "link", project: "alpha", title: "B", meta: { note: "read" } });
  });

  it("refuses what is not a web address or a known project", () => {
    for (const bad of [{ url: "file:///etc/hosts" }, { url: "javascript:alert(1)" }, { url: "" }, { project: "" }, { project: "nope" }]) expect(act("addLink", { ...link, ...bad }).ok).toBe(false);
    expect(w.ctx.store.list()).toEqual([]);
  });
});

describe("edit, replace, close", () => {
  it("changes the title and the note where they are, the kind, and undoes back to unsorted with its guess", () => {
    const a = addItem(w.ctx, w.put("alpha/x/a.md"), { proposeKind: "cv" });
    expect(act("edit", { id: a.id, title: "New title" })).toEqual({ ok: true, message: "Saved" });
    expect(item(a.id)).toMatchObject({ title: "New title", inbox: true, meta: { proposed_kind: "cv" } });
    expect(act("edit", { id: a.id, note: "n" }).ok).toBe(true);
    expect(act("edit", { id: a.id, kind: "log" })).toEqual({ ok: true, message: "Saved" });
    expect(item(a.id)).toMatchObject({ kind: "log", inbox: false, title: "New title", meta: { note: "n" } });
    expect(act("edit", { id: a.id, kind: "unsorted", proposed: "cv" }).ok).toBe(true);
    expect(item(a.id)).toMatchObject({ kind: "unsorted", inbox: true, meta: { note: "n", proposed_kind: "cv" } });
    expect(last(a.id).by).toBe("dashboard");
  });

  it("refuses an empty title, an unknown kind and a missing file", () => {
    const a = unsorted("alpha/x/a.md");
    expect(act("edit", { id: a.id, title: "  " }).ok).toBe(false);
    expect(act("edit", { id: a.id, kind: "nope" }).ok).toBe(false);
    fs.rmSync(a.location);
    expect(act("edit", { id: a.id, title: "x" })).toEqual({ ok: false, message: "The file is missing, so it cannot be changed" });
    expect(item(a.id).title).toBe("a");
  });

  it("marks a document replaced by a newer one, and closes one", () => {
    const a = unsorted("alpha/x/a.md"), b = unsorted("alpha/x/b.md");
    expect(act("replace", { old: a.id, by: b.id })).toEqual({ ok: true, message: "Replaced by b" });
    expect([item(a.id).status, item(b.id).supersedes]).toEqual(["superseded", a.id]);
    expect(act("replace", { old: b.id }).message).toBe("Pick the newer document from the list");
    const c = addItem(w.ctx, w.put("alpha/briefs/c.md"));
    fs.writeFileSync(kindsFile(), yamlText().replace("fallback_days: 90, then: hide", "fallback_days: 90, closed_days: 30, then: delete")); // brief, the first such line
    expect(act("close", { id: c.id })).toEqual({ ok: true, message: "Closed. The 30-day clock started" });
    expect(item(c.id).closedAt).not.toBeNull();
    expect(last(c.id)).toMatchObject({ type: "closed", by: "dashboard" });
    expect(fs.existsSync(c.location)).toBe(true);
  });

  it("refuses an unknown action and input that is not what the page sends", () => {
    for (const [action, input] of [["delete", { id: "w" }], ["sweep", {}], ["sort", null], ["sort", { ids: "w", kind: "log" }], ["edit", 7], ["edit", { id: { a: 1 } }]] as const) {
      expect(act(action, input).ok, action).toBe(false);
    }
  });
});

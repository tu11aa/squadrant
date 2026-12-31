import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem, supersede } from "../catalog.js";
import { runAction } from "../actions.js";
import { kindsMark } from "../kinds-edit.js";
import { DEFAULT_KINDS_YAML, kindsFile, loadKinds } from "../kinds.js";
import { ACTIONS_SCRIPT } from "../page-actions.js";
import { SETTINGS_ACTIONS } from "../page-settings.js";
import { PAGE_SCRIPT } from "../page-client.js";
import { renderPage } from "../page.js";
import { createWorkspacePanel } from "../panel.js";
import { expiresAt, reconcile } from "../retention.js";

const panel = createWorkspacePanel(async () => {});
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => { w.dispose(); });
const block = (html: string) => /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1];
const dataOf = (html: string) => JSON.parse(block(html));
const get = async (p: string) => panel.get!(p, new URLSearchParams());

describe("page", () => {
  it("carries every item, its history and the groups; the script parses", () => {
    const a = addItem(w.ctx, w.put("alpha/spec/a.md")), b = addItem(w.ctx, w.put("alpha/spec/b.md"));
    supersede(w.ctx, b.id, a.id);
    const d = dataOf(renderPage(w.ctx, w.ctx.kinds, "panel"));
    expect(d.items.map((i: { id: string }) => i.id).sort()).toEqual([a.id, b.id].sort());
    expect(d.items.find((i: { id: string }) => i.id === b.id)).toMatchObject({ kind: "spec", g: "before", project: "alpha", title: "b", supersedes: a.id, href: `item/${b.id}`, del: null });
    expect(d.events[a.id].map((e: { type: string }) => e.type)).toEqual(["created", "superseded"]);
    expect(d.groups.before.kinds).toEqual(["research", "spec", "proto", "plan", "brief", "backlog"]);
    expect(() => new vm.Script(PAGE_SCRIPT)).not.toThrow();
  });

  it("hostile titles and awkward paths survive, encoded where a link needs it", () => {
    const evil = "</script><b>x <!-- $& $1";
    const p = w.put("alpha/spec/Bài học (2) #1.md");
    addItem(w.ctx, p, { title: evil });
    const html = renderPage(w.ctx, w.ctx.kinds, "file");
    expect(block(html)).not.toContain("<");
    const [i] = dataOf(html).items;
    expect([i.title, i.location]).toEqual([evil, p]);
    expect(i.href).toMatch(/^file:\/\/\/.*B%C3%A0i%20h%E1%BB%8Dc%20\(2\)%20%231\.md$/);
  });

  it("says when a tidy is worth it, and only then", () => {
    for (let n = 0; n < 4; n++) addItem(w.ctx, w.put(`alpha/x/${n}.md`));
    expect(renderPage(w.ctx, w.ctx.kinds, "panel")).not.toContain("Worth a tidy");
    addItem(w.ctx, w.put("alpha/x/5.md"));
    expect(renderPage(w.ctx, w.ctx.kinds, "panel")).toContain("Worth a tidy: 5 to sort, 5 of them in one folder.");
  });

  it("names no outside address; the page on disk has no action code, the panel page only asks its own server", () => {
    addItem(w.ctx, w.put("alpha/x/a.md"));
    const file = renderPage(w.ctx, w.ctx.kinds, "file"), live = renderPage(w.ctx, w.ctx.kinds, "panel");
    expect(file).not.toMatch(/https?:\/\/|fetch\(|XMLHttpRequest|@import|addLink|id="al"/);
    expect(live).not.toMatch(/https?:\/\/[a-z0-9]|XMLHttpRequest|@import/);
    expect([...live.matchAll(/fetch\(([^,)]*)/g)].map((m) => m[1]).sort()).toEqual(['"act"', '"preview/"+encodeURIComponent(id']);
    expect([dataOf(file).actions, dataOf(live).actions]).toEqual([false, true]);
  });

  it("carries what the page needs to act: dates from expiresAt, the folder rule, the projects; every script parses", () => {
    const a = addItem(w.ctx, w.put("alpha/x/a.md", "a", 3)), b = addItem(w.ctx, w.put("alpha/scratch/q.txt", "q", 2));
    const html = renderPage(w.ctx, w.ctx.kinds, "panel"), d = dataOf(html);
    const of = (id: string) => d.items.find((i: { id: string }) => i.id === id);
    expect(of(a.id)).toMatchObject({ mode: "managed", rule: "alpha/x/*", ends: null, quiet: 3 });
    expect(of(b.id)).toMatchObject({ rule: null, ends: expiresAt(b, w.ctx.kinds)!.toISOString(), quiet: 2 });
    expect(d.projects).toEqual(["alpha", "demo"]);
    expect(d.kinds.scratch).toMatchObject({ group: "throwaway", retention: { fallback_days: 90, then: "delete" } });
    for (const s of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new vm.Script(s[1])).not.toThrow();
  });

  it("Settings: carries kinds with folder and unit, rules with their hits, outside folders and the names squadrant needs; only the panel's can change", () => {
    w.ctx.roots.push({ path: path.join(w.ws, "planner"), project: "alpha", files: [{ match: "*.md", kind: "report" }], listed: true });
    addItem(w.ctx, w.put("alpha/briefs/a.md"));
    const panelPage = renderPage(w.ctx, w.ctx.kinds, "panel"), filePage = renderPage(w.ctx, w.ctx.kinds, "file"), d = dataOf(panelPage);
    expect(d.kinds.spec).toMatchObject({ folder: "specs", unit: "file", stated: { folder: "specs", unit: "file" } });
    expect(d.settings).toMatchObject({ mark: kindsMark(), named: ["link", "decision", "log", "report", "live-check"], behind: [], roots: [], defaults: { spec: "keep" } });
    expect(d.settings.rules.find((r: { match: string }) => r.match === "*/briefs/**")).toMatchObject({ kind: "brief", hits: 1 });
    expect(filePage).toContain("function settingsView");
    for (const word of ["editKind", "removeKind", "useDefault", "+ New kind</h2>"]) expect(filePage).not.toContain(word);
    expect(panelPage).not.toContain('id="ak"'); // "+ New kind" is in Settings now
  });

  it("the kind form shows the line the catalog then writes", () => {
    const line = vm.runInNewContext(`${/^const kindLine=[\s\S]*?(?=\n\n)/m.exec(SETTINGS_ACTIONS)![0]};kindLine`) as (name: string, v: unknown) => string;
    fs.writeFileSync(kindsFile(), DEFAULT_KINDS_YAML);
    for (const [name, v] of [["one", { folder: "", unit: "file", describe: 'Say "x": \\ {y}', group: "after", retention: "keep" }],
      ["two", { folder: "second", unit: "file-or-folder", describe: "Two", group: "outside", retention: { closed_days: 7, fallback_days: 60, then: "hide", delete_days: 90 } }]] as const) {
      w.ctx.kinds = loadKinds();
      expect(runAction(w.ctx, "newKind", { name, ...v, seen: kindsMark() })).toMatchObject({ ok: true });
      expect(fs.readFileSync(kindsFile(), "utf8").split("\n")).toContain(`  ${line(name, v)}`);
    }
  });

  it("no items and no catalog each say what to run; a kind taken out of the file keeps its documents", () => {
    expect(dataOf(renderPage(w.ctx, w.ctx.kinds, "panel"))).toMatchObject({ catalog: true, items: [] });
    expect(dataOf(renderPage(null, w.ctx.kinds, "panel"))).toMatchObject({ catalog: false, items: [] });
    expect(PAGE_SCRIPT).toContain("squadrant workspace scan --dry-run");
    addItem(w.ctx, w.put("alpha/log/a.md"));
    delete w.ctx.kinds.kinds.log;
    expect(dataOf(renderPage(w.ctx, w.ctx.kinds, "panel")).groups.unsorted.kinds).toEqual(["unsorted", "log"]);
  });

  it("carries features, the outside place a document is from, and the names inside a folder", () => {
    const out = fs.mkdtempSync(path.join(w.ws, "..", "sq-notes-"));
    try {
      w.ctx.kinds.features = { alpha: ["orders"] };
      w.ctx.kinds.roots = [{ path: out, project: "notes", from: "notes", kind: "source", listed: true }];
      w.ctx.roots.push(...w.ctx.kinds.roots);
      const a = addItem(w.ctx, w.put("alpha/spec/orders-a.md")), b = addItem(w.ctx, w.put(path.join(out, "b.md")));
      w.put("alpha/artifacts/proto/v1/pages/list.html");
      const f = addItem(w.ctx, path.join(w.ws, "alpha/artifacts/proto/v1"));
      const d = dataOf(renderPage(w.ctx, w.ctx.kinds, "panel"));
      const of = (id: string) => d.items.find((i: { id: string }) => i.id === id);
      expect(of(a.id)).toMatchObject({ features: ["orders"], from: null, inner: [], innerTotal: 0 });
      expect(of(b.id)).toMatchObject({ features: [], from: "notes" });
      expect(of(f.id)).toMatchObject({ inner: ["pages/list.html"], innerTotal: 1 });
      expect(d.features).toEqual({ alpha: ["orders"] });
      expect(d.projects).toEqual(["alpha", "demo"]); // an outside place is not a project to file into
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  });

  it("says why an item is on the delete list; reconcile leaves the page on disk", () => {
    w.put("alpha/scratch/q.txt", "x", 92);
    reconcile(w.ctx);
    const html = fs.readFileSync(path.join(w.ws, ".catalog/index.html"), "utf8");
    expect(dataOf(html).items[0].del).toBe("unchanged for 92 days (rule: 90)");
  });
});

describe("panel", () => {
  it("with no catalog: says how to start, creates nothing", async () => {
    w.ctx.store.close();
    fs.rmSync(path.join(w.ws, ".catalog"), { recursive: true });
    const s = await panel.summary();
    expect(s.lines.join(" ")).toContain("squadrant workspace scan --dry-run");
    expect(dataOf(await panel.page()).catalog).toBe(false);
    expect(await get("item/wabcdefg")).toBeNull();
    expect(fs.readdirSync(w.ws).sort()).toEqual(["alpha", "demo"]);
    w.ctx.store = { ...w.ctx.store, close: () => {} };
  });

  it("summary: figures, one part per group, and what needs the operator with deep links", async () => {
    w.put("alpha/spec/a.md", "12345"); w.put("demo/b.md", "12345"); w.put("alpha/scratch/q.txt", "123", 92);
    const gone = w.put("alpha/spec/gone.md");
    reconcile(w.ctx);
    fs.rmSync(gone);
    addItem(w.ctx, path.join(w.ws, "demo/b.md"), { proposeKind: "cv" });
    reconcile(w.ctx);
    const s = await panel.summary();
    expect(s).toMatchObject({ level: "attention", badge: 3, lines: [] });
    expect(s.figures).toContainEqual({ label: "Projects", value: 2 });
    expect(s.parts).toContainEqual({ label: "Not sorted", value: 1, color: "--f-unsorted" });
    expect(s.needs).toEqual([
      { level: "attention", text: "Documents to sort", detail: "1 waits for a new kind", count: 1, path: "sort" },
      { level: "attention", text: "Documents to delete", detail: "3 B you can free", count: 1, path: "del" },
      { level: "error", text: "Documents missing", detail: "Gone from where they were", count: 1, path: "miss" },
    ]);
  });

  it("a broken kinds.yaml is an error the shell can show", () => {
    fs.writeFileSync(path.join(w.ws, "kinds.yaml"), "nope: 1");
    expect(() => panel.summary()).toThrow(/nope/);
  });

  it("get gives a preview by id as JSON", async () => {
    const i = addItem(w.ctx, w.put("alpha/spec/a.md", "# T\n\nWords."));
    const r = (await get(`preview/${i.id}`))!;
    expect(r.contentType).toBe("application/json");
    expect(JSON.parse(String(r.body)).para).toBe("Words.");
    expect(await get("preview/wzzzzzzz")).toBeNull();
  });

  it("act refuses with no catalog and creates none", async () => {
    w.ctx.store.close();
    fs.rmSync(path.join(w.ws, ".catalog"), { recursive: true });
    expect(await panel.act!("edit", { id: "w" })).toEqual({ ok: false, message: "No catalog yet. Start it in a terminal: squadrant workspace reconcile" });
    expect(fs.existsSync(path.join(w.ws, ".catalog"))).toBe(false);
    w.ctx.store = { ...w.ctx.store, close: () => {} };
  });

  it("get serves by id only", async () => {
    const i = addItem(w.ctx, w.put("alpha/spec/a.md", "# hi"));
    expect(await get(`item/${i.id}`)).toEqual({ contentType: "text/plain; charset=utf-8", body: Buffer.from("# hi") });
    const u = addItem(w.ctx, "https://example.com", { project: "alpha" });
    for (const p of ["item/wzzzzzzz", `item/${u.id}`, "alpha/spec/a.md", "item/../a", `item/${i.id}/../x`, i.location, ""]) expect(await get(p)).toBeNull();
    fs.rmSync(i.location);
    expect(await get(`item/${i.id}`)).toBeNull();
    fs.symlinkSync("/etc/hosts", i.location);
    expect(await get(`item/${i.id}`)).toBeNull();
  });

  it("no document can run script as the dashboard", async () => {
    const js = '<script>alert(1)</script><p title="a&quot;b">';
    const html = addItem(w.ctx, w.put("alpha/spec/a.html", js)), folder = addItem(w.ctx, w.put("alpha/artifacts/proto/v1/index.html", js));
    for (const i of [html, folder]) {
      const body = String((await get(`item/${i.id}`))!.body);
      expect(body).toContain('sandbox="allow-scripts allow-popups"');
      expect(body).not.toContain("<script");
      expect(body).toContain("&lt;script>alert(1)&lt;/script>&lt;p title=&quot;a&amp;quot;b&quot;>");
    }
    const svg = addItem(w.ctx, w.put("alpha/source/a.svg", "<svg onload='x()'/>"));
    const body = String((await get(`item/${svg.id}`))!.body);
    expect(body).toContain("<img");
    expect(body).not.toContain("onload");
    for (const [name, type] of [["a.xml", "text/plain; charset=utf-8"], ["a.xhtml", "application/octet-stream"], ["a.png", "image/png"], ["a.zip", "application/octet-stream"]]) {
      const i = addItem(w.ctx, w.put(`alpha/source/${name}`, name));
      expect((await get(`item/${i.id}`))!.contentType).toBe(type);
    }
  });

  it("opens a document inside a folder only by a name the catalog lists, and never through a link that leaves the folder", async () => {
    w.put("alpha/artifacts/live-check/run/notes/log.md", "inside");
    const f = addItem(w.ctx, path.join(w.ws, "alpha/artifacts/live-check/run"));
    const outside = w.put("alpha/x/secret.md", "secret");
    const open = async (file: string) => panel.get!(`item/${f.id}`, new URLSearchParams({ file }));
    expect(await open("notes/log.md")).toEqual({ contentType: "text/plain; charset=utf-8", body: Buffer.from("inside") });
    for (const name of ["../../../x/secret.md", "notes/../notes/log.md", "secret.md", outside, ""]) expect(await open(name)).toBeNull();
    fs.rmSync(path.join(f.location, "notes/log.md"));
    fs.symlinkSync(outside, path.join(f.location, "notes/log.md"));
    expect(await open("notes/log.md")).toBeNull();
    fs.rmSync(path.join(f.location, "notes"), { recursive: true });
    fs.symlinkSync(path.dirname(outside), path.join(f.location, "notes"));
    fs.renameSync(outside, path.join(path.dirname(outside), "log.md"));
    expect(await open("notes/log.md")).toBeNull();
  });

  it("a folder without a page is a list of its files", async () => {
    const i = addItem(w.ctx, w.put("alpha/artifacts/live-check/run/shot 1.png"));
    expect(String((await get(`item/${i.id}`))!.body)).toMatch(/1 files\n\nshot 1\.png/);
  });
  it("a live check opens its review.html (t100)", async () => {
    const i = addItem(w.ctx, path.dirname(w.put("alpha/artifacts/live-check/run/review.html", "<p>the page</p>")));
    expect(String((await get(`item/${i.id}`))!.body)).toContain('srcdoc="&lt;p>the page&lt;/p>"');
  });
});

/** A piece of the page's script, run by itself with the names it reads. */
const run = (script: string, from: string, to: string, names: Record<string, unknown>, expr: string) =>
  vm.runInNewContext(script.slice(script.indexOf(from), script.indexOf(to)) + ";" + expr, names);

describe("page script", () => {
  const guess = (name: string) => run(ACTIONS_SCRIPT, "const featureList=", "const encode=", {
    D: { projects: ["app", "core"], features: { app: ["mo"], core: ["mo-rule"] } }, st: { projects: new Set() }, ITEMS: [],
  }, `guessProject(${JSON.stringify(name)})`);

  it("a dropped file goes to the project with the longest feature its name starts with", () => {
    expect(guess("mo-rule x.md")).toBe("core");
    expect(guess("mo x.md")).toBe("app");
  });

  const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  const few = (count: Record<string, number>, ticked: string[] = []) =>
    [...run(PAGE_SCRIPT, "const FEW=", "const total=", { names, count, ticked: new Set(ticked) }, "fewFeatures(names,count,ticked)") as string[]];

  it("the Feature filter shows the 8 with the most documents, in name order, and every ticked one", () => {
    expect(few({ j: 5, i: 4, b: 1 })).toEqual(["a", "b", "c", "d", "e", "f", "i", "j"]);
    expect(few({ j: 5, i: 4, b: 1 }, ["h"])).toEqual(["a", "b", "c", "d", "e", "f", "h", "i", "j"]);
  });
});

describe("the to sort tile", () => {
  it("says one waits and several wait", () => {
    const line = (n: number) => vm.runInNewContext(PAGE_SCRIPT.slice(PAGE_SCRIPT.indexOf("const newKindLine="), PAGE_SCRIPT.indexOf("function needs(")) + ";newKindLine(" + n + ")", {});
    expect([line(1), line(46)]).toEqual(["1 waits for a new kind", "46 wait for a new kind"]);
  });
});

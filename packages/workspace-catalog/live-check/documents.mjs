// The steps and the made-up world of the Documents page's live check. The command is tools/live-check/run.mjs.
// Everything here is invented: projects, documents, names. Nothing is read from a real workspace.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { Fail, sleep } from "../../../tools/live-check/browser.mjs";

export const title = "Documents page";
export const WIDE = "1440-light";
export const VARIANTS = [WIDE, "1440-dark", "390-light", "390-dark"];
export const AREAS = [["you", "For you"], ["general", "General"], ["list", "List"], ["drawer", "Drawer"], ["sort", "Sort and add"], ["settings", "Settings"], ["safety", "Safety"], ["shape", "Shape"], ["pairs", "Prototype pairs"]];

// ---------------------------------------------------------------- the made-up world

/** A small real picture: two bands of colour. */
function png(w, h, [r, g, b]) {
  const crc = (buf) => {
    let c = ~0;
    for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array(w).fill(y < h / 3 ? [r, g, b] : [230, 232, 236]).flat()])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** More features than the filter shows at once, each with more documents than "export", which so falls behind "Show all". */
const MORE_FEATURES = ["billing", "catalogue", "delivery", "invoices", "labels", "returns", "stock", "vendors"];

export const SCRIPT_TITLE = "<script>window.__pwned=1</script> release notes";

/**
 * Builds the workspace and its catalog under `dir`. The environment (HOME, SQUADRANT_WORKSPACE_DIR, SQUADRANT_CONFIG)
 * must already point into `dir`: the packages read it.
 */
export async function createWorld(dir, repo) {
  const ws = process.env.SQUADRANT_WORKSPACE_DIR;
  const cat = await import(path.join(repo, "packages/workspace-catalog/dist/index.js"));
  const projects = ["alpha", "beta", "gamma"];
  const { getDefaultConfig } = await import(path.join(repo, "packages/shared/dist/index.js"));
  fs.writeFileSync(process.env.SQUADRANT_CONFIG, JSON.stringify({
    ...getDefaultConfig(),
    projects: Object.fromEntries(projects.map((p) => [p, { path: path.join(dir, "code", p), captainName: p, spokeVault: path.join(ws, p), host: "local" }])),
  }), { mode: 0o600 });

  // Features and outside places exist from the page's "document shape" version on; an older one refuses the words.
  cat.loadKinds();
  let yaml = fs.readFileSync(cat.kindsFile(), "utf8");
  const shaped = yaml.includes("\nfeatures: {}");
  const outside = path.join(dir, "outside", "pocket-notes");
  if (shaped) {
    yaml = yaml.replace("\nfeatures: {}", () => `\nfeatures:\n  alpha: [search, export, checkout, ${MORE_FEATURES.join(", ")}]\n  beta: [calendar, export]`)
      // The newest default kinds hide a brief and let nothing be closed. A user's file may say otherwise, and this
      // world does, so that the delete list, its warning and "Close it" still have a kind to act on.
      .replace(/^  brief: .*retention: .*$/m, (l) => l.replace(/retention: .*/, "retention: { closed_days: 30, fallback_days: 60, then: delete } }"))
      .replace("\nroots: []", () => `\nroots:\n  - { path: ${JSON.stringify(outside)}, from: pocket-notes, project: alpha, kind: report }`);
    fs.writeFileSync(cat.kindsFile(), yaml);
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "travel-checklist.md"), "# Travel checklist\n\nPack the charger and the adapter.\n");
  }

  // Files a person could drag onto the page. Two have the same name; one is over the page's size limit.
  const incoming = path.join(dir, "incoming");
  const drop = (rel, body) => {
    const abs = path.join(incoming, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
    return abs;
  };
  const dropped = {
    first: drop("a/export-checklist.md", "# Export checklist\n\nCheck the totals before sending.\n"),
    again: drop("b/export-checklist.md", "# Export checklist\n\nA second one, with other words.\n"),
    other: drop("c/calendar-ideas.txt", "Show only the weeks with work.\n"),
    huge: drop("c/huge-scan.pdf", "%PDF-1.4\n"),
  };
  fs.truncateSync(dropped.huge, 30 * 1024 * 1024);

  const DAY = 86_400_000;
  const files = [];
  /** rel, content, age in days, what addItem is told */
  const file = (rel, body, age = 2, o = {}) => files.push({ rel, body, age, o });
  file("alpha/artifacts/specs/search-filters-design.md", "# Search filters\n\nThree filters work together: project, kind and date.\n", 1);
  file("alpha/artifacts/specs/export-format-design.md", "# Export format\n\nOne sheet per order, totals at the bottom.\n", 9);
  file("alpha/artifacts/specs/export-format-design-2.md", "# Export format, second version\n\nTotals move to the top.\n", 3);
  file("alpha/artifacts/research/colour-tokens.md", "# Colour tokens\n\nTwelve tokens cover every screen we measured.\n", 5);
  file("alpha/artifacts/proto/checkout-flow/index.html", "<!doctype html><p>Checkout flow prototype</p>", 6);
  file("alpha/artifacts/reports/login-fix-report.md", "# Login fix\n\nThe redirect loop is gone. Two tests added.\n", 12, { meta: { pr: "41", task: "TASK-7731" } });
  file("alpha/artifacts/reports/export-totals-report.md", "# Export totals\n\nThe totals match the sheet.\n", 6);
  file("beta/artifacts/specs/export-notes.md", "# Export notes\n\nBeta exports once a week.\n", 6);
  file("alpha/artifacts/proto/checkout-flow/screens/payment-step.html", "<!doctype html><p>Payment step</p>", 6);
  file("alpha/artifacts/proto/checkout-flow/notes/refund-wording.md", "# Refund wording\n\nSay when the money arrives.\n", 6);
  file("alpha/artifacts/briefs/old-importer-brief.md", "# Importer brief\n\nRead the sheet, skip blank rows.\n", 120);
  file("alpha/artifacts/briefs/payment-retry-brief.md", "# Payment retry\n\nRetry twice, then ask a person.\n", 4);
  file("beta/artifacts/meetings/monday-planning.md", "# Monday planning\n\nWe agreed to ship the calendar view first.\n", 7);
  file("beta/artifacts/research/release-notes.md", "# Release notes\n\nThis document tries to run <script>window.__pwned=1</script> when shown.\n", 1, { title: SCRIPT_TITLE });
  file("beta/artifacts/research/hostile-page.html", "<!doctype html><p>page</p><script>try{parent.parent.__pwned=1}catch(e){}try{parent.__pwned=1}catch(e){}</script>", 3);
  file("beta/artifacts/sources/price-list.csv", "item,unit,price\nwidget,piece,4.20\nbolt,box,9.00\n", 15, { kind: "source" });
  file("gamma/artifacts/live-check/home-screen.png", png(320, 200, [56, 120, 220]), 2);
  file("gamma/artifacts/specs/a-very-long-title-that-has-to-wrap-or-be-cut-on-a-narrow-screen-without-pushing-anything-out-of-its-card.md", "# Long title\n\nStill one card.\n", 8);
  if (shaped) for (const f of MORE_FEATURES) for (const n of [1, 2, 3, 4]) file(`alpha/artifacts/research/${f}-note-${n}.md`, `# ${f} ${n}\n\nWhat we know about ${f}.\n`, 20 + n);
  // Not sorted: one folder holds four, so the whole folder can be sorted at once.
  for (const n of [1, 2, 3, 4]) file(`gamma/artifacts/inbox-notes/note-${n}.md`, `# Note ${n}\n\nSomething to file away, number ${n}.\n`, n);
  file("alpha/artifacts/misc/loose-idea.md", "# Loose idea\n\nA calendar that shows only the weeks with work.\n", 2);
  file("alpha/artifacts/dumps/orders-sample.json", "{\"orders\": 3}\n", 2, { proposeKind: "dataset" });
  file("beta/artifacts/misc/to-go-missing.md", "# Gone\n\nThis file is removed after it is catalogued.\n", 30, { kind: "research" });
  // Enough daily logs that the list is longer than two pages of 120.
  for (let n = 1; n <= 250; n++) file(`beta/artifacts/daily-logs/day-${String(n).padStart(3, "0")}.md`, `# Day ${n}\n\nWorked on the calendar view.\n`, 10 + (n % 50));

  for (const f of files) {
    const abs = path.join(ws, f.rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.body);
    const at = new Date(Date.now() - f.age * DAY);
    fs.utimesSync(abs, at, at);
  }
  for (const d of fs.readdirSync(path.join(ws, "alpha/artifacts/proto"))) {
    const at = new Date(Date.now() - 6 * DAY);
    fs.utimesSync(path.join(ws, "alpha/artifacts/proto", d), at, at);
  }

  const kinds = cat.loadKinds();
  const store = cat.openStore();
  const ids = {};
  try {
    const ctx = { store, kinds, roots: cat.allRoots(kinds, projects), by: "user:check", now: () => new Date() };
    for (const f of files) {
      // A prototype is its folder, catalogued once; everything else is its file.
      const rel = f.rel.includes("/proto/") ? f.rel.split("/").slice(0, 4).join("/") : f.rel;
      if (ids[path.basename(rel)]) continue;
      ids[path.basename(rel)] = cat.addItem(ctx, path.join(ws, rel), f.o).id;
    }
    if (shaped) ids["travel-checklist.md"] = cat.addItem(ctx, path.join(outside, "travel-checklist.md")).id;
    cat.reconcile(ctx); // puts what is past its time on the delete list, as the daily check does
    cat.supersede(ctx, ids["export-format-design-2.md"], ids["export-format-design.md"]);
    ids.link = cat.addItem(ctx, "https://example.invalid/design-notes", { project: "alpha", title: "Design notes (link)" }).id;
    fs.rmSync(path.join(ws, "beta/artifacts/misc/to-go-missing.md"));
    store.update(ids["to-go-missing.md"], { missing: true }, "missing", "user:check");
  } finally {
    store.close();
  }

  const seed = path.join(dir, "seed");
  fs.cpSync(ws, seed, { recursive: true, preserveTimestamps: true });
  const items = () => {
    const s = cat.openStore(undefined, { readOnly: true });
    try { return s.list(); } finally { s.close(); }
  };
  return {
    cat, ids, items, ws, outside, dropped,
    item: (name) => items().find((i) => i.id === ids[name]),
    kindsYaml: () => fs.readFileSync(cat.kindsFile(), "utf8"),
    /** Back to the seeded state, so a check that saves leaves nothing for the next one. */
    reset() {
      fs.rmSync(ws, { recursive: true, force: true });
      fs.cpSync(seed, ws, { recursive: true, preserveTimestamps: true });
    },
    // As the dashboard does it: the reconcile runs in a process of its own, inside the made-up world.
    panel: cat.createWorkspacePanel(() => new Promise((resolve, reject) => {
      execFile(process.execPath, [path.join(repo, "dist/index.js"), "workspace", "reconcile", "--by", "dashboard"],
        { timeout: 60_000, env: { ...process.env, SQUADRANT_DAEMON_SKIP: "1" } }, (e) => (e ? reject(e) : resolve()));
    })),
  };
}

// ---------------------------------------------------------------- the steps

const ok = (cond, expected, found, where) => { if (!cond) throw new Fail(expected, String(found), where); };
const same = (got, want, what, where) => ok(JSON.stringify(got) === JSON.stringify(want), `${what} ${JSON.stringify(want)}`, JSON.stringify(got), where);
const text = (tab, sel) => tab.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`);
const count = (tab, sel) => tab.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const exists = async (tab, sel) => (await count(tab, sel)) > 0;
const drawerOpen = (tab) => exists(tab, "#drawer.open");
/** The catalog is written by the server after the click: give it a moment before calling it unsaved. */
async function saved(read, want, what, where) {
  let got;
  for (let i = 0; i < 40; i++, await sleep(100)) {
    got = read();
    if (JSON.stringify(got) === JSON.stringify(want)) return;
  }
  same(got, want, what, where);
}
const card = (world, name) => `#main [data-id="${world.ids[name]}"]`;
/** A feature's box in the filter, which may be behind "Show all N". */
async function tickFeature(tab, name) {
  if (!(await exists(tab, `#rail [data-ft="${name}"]`)) && (await exists(tab, "#rail [data-all-f]"))) await tab.click("#rail [data-all-f]");
  ok(await exists(tab, `#rail [data-ft="${name}"]`), `"${name}" in the feature filter`, "not offered", "#rail");
  await tab.click(`#rail [data-ft="${name}"]`);
}
async function onlyProject(tab, name) {
  await tab.click("#main .ddbtn");
  await tab.click(`#main [data-p="${name}"]`);
  await tab.click("#main .head, #totals");
}
async function tickKind(tab, group, kind) {
  if (!(await tab.eval(`document.querySelector('#rail [data-k="${kind}"]')?.offsetParent != null`))) await tab.click(`#rail [data-caret="${group}"]`);
  await tab.click(`#rail [data-k="${kind}"]`);
}
/** Every match, however many pages of the list it takes. */
async function allRows(tab) {
  for (let i = 0; i < 6 && (await exists(tab, "#main .more")); i++) await tab.click("#main .more");
  return (await rows(tab)).sort();
}
const chipsNow = (tab) => tab.eval("[...document.querySelectorAll('#main .chip')].map((c) => c.firstChild.textContent).sort()");
const filed = (world, project, folder) => fs.readdirSync(path.join(world.ws, project, "artifacts", folder));
/** A drag from outside the browser, dropped on the middle of the page; waits for the dialog. */
async function dropFiles(tab, files) {
  await tab.drop(files, 600, 500);
  await tab.waitFor("document.querySelector('.modal .drow') !== null", "the dialog for a dropped file");
  await tab.settle();
}
async function choose(tab, row, field, value) {
  await tab.eval(`(() => { const s = document.querySelectorAll('.drow')[${row}].querySelector('[data-v="${field}"]'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })) })()`);
  await tab.settle();
}

async function openDoc(tab, world, name) {
  await tab.eval(`location.hash = "item/${world.ids[name]}"`);
  await tab.waitFor("document.querySelector('#drawer.open') !== null", "the drawer to open");
  await tab.settle();
}
const settings = (tab) => tab.click('#views [data-v="settings"]');
const view = (tab, v) => tab.click(`#main [data-v="${v}"], #main [data-view="${v}"]`);
const search = async (tab, words) => {
  await tab.click("#main .search input");
  await tab.eval("document.querySelector('#main .search input').select()");
  await tab.type(words);
};
const rows = (tab) => tab.eval("[...document.querySelectorAll('#main .dc, #main .row')].map((e) => e.dataset.id)");

export const CHECKS = [
  { id: "list-cards", area: "list", title: "Cards: every live document, 120 at first",
    async run({ tab, world, snap }) {
      const live = world.items().filter((i) => i.status === "current").length;
      same(await count(tab, "#main .dc"), 120, "cards shown", "#main .dc");
      ok((await text(tab, "#totals")).startsWith(`${live} documents in 3 projects`), `a total of ${live} documents in 3 projects`, await text(tab, "#totals"), "#totals");
      await snap();
      return `120 of ${live} cards, total line right.`;
    } },
  { id: "list-more", area: "list", title: "Show more adds the rest",
    async run({ tab, world }) {
      const live = world.items().filter((i) => i.status === "current").length;
      await tab.click("#main .more");
      same(await count(tab, "#main .dc"), Math.min(live, 240), "cards after Show more", "#main .more");
      return `${Math.min(live, 240)} cards after one press.`;
    } },
  { id: "list-shown", area: "shape", title: "The list says how many are shown, and the button how many come next", eyes: true,
    async run({ tab, world, snap }) {
      const live = world.items().filter((i) => i.status === "current").length, n = (v) => v.toLocaleString("en-GB");
      const said = async (want) => ok((await text(tab, "#main")).includes(want), `"${want}" beside the list`, await text(tab, "#main .chips, #chips"), "#chips");
      await said(`120 of ${n(live)} shown`);
      const next = Math.min(120, live - 120);
      ok((await text(tab, "#main .more")).includes(String(next)), `the button to say ${next} come next`, await text(tab, "#main .more"), "#main .more");
      await tab.eval("document.querySelector('#main .more').scrollIntoView({ block: 'center' })");
      await snap();
      await tab.click("#main .more");
      await said(`${n(Math.min(live, 240))} of ${n(live)} shown`);
      return `"120 of ${n(live)} shown", then ${next} more.`;
    } },
  { id: "view-list", area: "list", title: "List view shows the same documents",
    async run({ tab, snap }) {
      await view(tab, "list");
      same(await count(tab, "#main .row"), 120, "rows in the list view", "#main .row");
      await snap();
      return "120 rows.";
    } },
  { id: "view-tree", area: "list", title: "Tree view groups the documents",
    // The long unbroken title is what has broken this view before: keep it at the top of the picture.
    frame: "[...document.querySelectorAll('.tree .leaf')].find((e) => e.textContent.includes('a-very-long-title'))?.scrollIntoView({ block: 'start' })",
    async run({ tab, snap }) {
      await view(tab, "tree");
      ok(await count(tab, "#main .tree details") >= 3, "the tree to have its projects", await count(tab, "#main .tree details"), "#main .tree");      await snap();
      return "Grouped tree shown.";
    } },
  { id: "list-search", area: "list", title: "Search narrows to the matching documents",
    async run({ tab, world }) {
      await search(tab, "export design");
      same((await rows(tab)).sort(), [world.ids["export-format-design-2.md"]].sort(), "documents for the words \"export design\"", "#main .search input");
      await search(tab, "zzzz-no-such-word");
      same(await rows(tab), [], "documents for a word nothing holds", "#main .search input");
      return "Two words narrow to one current document; nonsense finds none.";
    } },
  { id: "list-filters", area: "list", title: "Project and kind filter together, chips and clear",
    async run({ tab, world }) {
      await tab.click("#main .ddbtn");
      await tab.click('#main [data-p="alpha"]');
      await tab.click("#main .head, #totals");
      if (!(await tab.eval("document.querySelector('#rail [data-k=\"spec\"]')?.offsetParent != null"))) await tab.click('#rail [data-caret="before"]');
      await tab.click('#rail [data-k="spec"]');
      const want = world.items().filter((i) => i.project === "alpha" && i.kind === "spec" && i.status === "current").map((i) => i.id).sort();
      same((await rows(tab)).sort(), want, "documents for alpha + spec", "#rail");
      ok(await count(tab, "#main .chip") >= 2, "a chip for each filter", await count(tab, "#main .chip"), "#main .chips");
      await tab.click("#main .chips .clear");
      same(await count(tab, "#main .dc"), 120, "cards after clearing", "#main .chips .clear");
      return `alpha + spec gives ${want.length}; Clear brings the list back.`;
    } },
  { id: "list-needs", area: "list", title: "The three figures match the catalog and open their view",
    async run({ tab, world, snap }) {
      const all = world.items();
      same(await text(tab, '.need.sort .n'), String(all.filter((i) => i.inbox).length), "documents to sort", ".need.sort");
      same(await text(tab, '.need.del .n'), "1", "documents to delete", ".need.del");
      same(await text(tab, '.need.miss .n'), "1", "documents missing", ".need.miss");
      await tab.click(".need.miss");
      same(await rows(tab), [world.ids["to-go-missing.md"]], "the missing document", "#main .row");
      await tab.click(".need.del");
      same(await rows(tab), [world.ids["old-importer-brief.md"]], "the document past its time", "#main .row");
      await snap();
      return "Sort, delete and missing counts right; both views list their document.";
    } },

  { id: "drawer-open", area: "drawer", title: "A card opens the drawer with the document's facts",
    async run({ tab, world, snap }) {
      await tab.click(card(world, "search-filters-design.md"));
      ok(await drawerOpen(tab), "the drawer to open", "closed", "#drawer");
      const facts = await text(tab, "#drawer");
      for (const part of ["spec", "alpha", "Changed", "Created", "Size", "Path", "Id"]) ok(facts.includes(part), `"${part}" in the drawer`, "not there", "#drawer");
      await snap();
      return "Title, kind, project, facts and path shown.";
    } },
  { id: "drawer-rename", area: "drawer", title: "Title and note change where they are", mutates: true,
    async run({ tab, world }) {
      await openDoc(tab, world, "search-filters-design.md");
      await tab.click("#et");
      await tab.eval("getSelection().selectAllChildren(document.getElementById('et'))");
      await tab.type("Search filters, agreed");
      ok(!(await exists(tab, ".modal")), "no dialog", "a dialog opened", "#et");
      await tab.key("Enter");
      await saved(() => world.item("search-filters-design.md").title, "Search filters, agreed", "the saved title", "#et");
      await tab.waitFor("document.querySelector('#drawer.open #et')?.innerText === 'Search filters, agreed'", "the drawer to come back with the new title");
      await tab.settle();
      await tab.click("#en");
      await tab.type("Check the date filter again");
      await tab.key("Enter");
      await saved(() => world.item("search-filters-design.md").meta.note, "Check the date filter again", "the saved note", "#en");
      return "Title and note edited in place and saved.";
    } },
  { id: "drawer-kind-menu", area: "drawer", title: "The kind menu floats and pushes nothing down",
    async run({ tab, world, snap }) {
      await openDoc(tab, world, "search-filters-design.md");
      const at = () => tab.eval("Math.round(document.querySelector('#drawer .facts').getBoundingClientRect().top)");
      const before = await at();
      await tab.click("#kb");
      ok(await exists(tab, "#km:not([hidden])"), "the kind menu", "not open", "#kb");
      same(await at(), before, "the facts to stay at", "#km");
      await snap();
      return "Menu open over the drawer; nothing moved.";
    } },
  { id: "drawer-outside-click", area: "drawer", title: "First outside click closes only the menu, the second the drawer",
    async run({ tab, world }) {
      await openDoc(tab, world, "search-filters-design.md");
      await tab.click("#kb");
      await tab.click("#totals");
      ok(!(await exists(tab, "#km:not([hidden])")), "the menu closed", "still open", "#km");
      ok(await drawerOpen(tab), "the drawer still open after the first click", "it closed with the menu", "#drawer");
      await tab.click("#totals");
      ok(!(await drawerOpen(tab)), "the drawer closed after the second click", "still open", "#drawer");
      return "Menu first, drawer second.";
    } },
  { id: "drawer-kind-undo", area: "drawer", title: "Change the kind, then Undo", mutates: true,
    async run({ tab, world, snap }) {
      await openDoc(tab, world, "search-filters-design.md");
      await tab.click("#kb");
      await tab.click('#km [data-k="research"]');
      await saved(() => world.item("search-filters-design.md").kind, "research", "the saved kind", "#km");
      await tab.waitFor("document.querySelector('#undo') !== null", "Undo to be offered");
      await snap();
      await tab.click("#undo");
      await saved(() => world.item("search-filters-design.md").kind, "spec", "the kind after Undo", "#undo");
      return "spec to research and back.";
    } },
  { id: "drawer-delete-warning", area: "drawer", title: "A kind that deletes says so before saving", mutates: true,
    async run({ tab, world, snap }) {
      await openDoc(tab, world, "search-filters-design.md");
      await tab.click("#kb");
      await tab.click('#km [data-k="brief"]');
      const warn = await text(tab, "#drawer .confirm, #km .confirm, .confirm");
      ok(/delete list/i.test(warn ?? ""), "a warning that names the delete list", warn, ".confirm");
      await snap();
      same(world.item("search-filters-design.md").kind, "spec", "the kind while the warning is up", ".confirm");
      await tab.click("#no");
      same(world.item("search-filters-design.md").kind, "spec", "the kind after Cancel", "#no");
      return "Warned, cancelled, nothing saved.";
    } },
  { id: "drawer-replaced", area: "drawer", title: "Mark a document replaced by a newer one", mutates: true,
    async run({ tab, world, snap }) {
      await openDoc(tab, world, "colour-tokens.md");
      await tab.click("#drawer .fold summary");
      const label = await tab.eval(`[...document.querySelectorAll("#rl option")].map((o) => o.value).find((v) => v.includes(${JSON.stringify(world.ids["search-filters-design.md"])}))`);
      ok(label, "the newer document in the list", "not offered", "#rl");
      await tab.click("#ro");
      await tab.type(label);
      await tab.click("#rb");
      same(world.item("colour-tokens.md").status, "current", "status after one press", "#rb");
      await snap();
      await tab.click("#rb");
      await saved(() => world.item("colour-tokens.md").status, "superseded", "status after confirming", "#rb");
      return "Asked once, then marked replaced.";
    } },
  { id: "drawer-close-work", area: "drawer", title: "Close finished work", mutates: true,
    async run({ tab, world }) {
      await openDoc(tab, world, "payment-retry-brief.md");
      await tab.click("#drawer .fold summary");
      await tab.click("#cl");
      same(world.item("payment-retry-brief.md").closedAt, null, "closed after one press", "#cl");
      await tab.click("#cl");
      await saved(() => world.item("payment-retry-brief.md").closedAt !== null, true, "closed after confirming", "#cl");
      return "Asked once, then closed.";
    } },

  { id: "sort-one", area: "sort", title: "Sort one document from the dialog", mutates: true,
    async run({ tab, world, snap }) {
      await tab.click(".need.sort");
      ok(await exists(tab, ".modal.big"), "the sort dialog", "did not open", ".need.sort");
      await tab.click(`.qi:has([data-x="${world.ids["loose-idea.md"]}"]) span`);
      await tab.click('.kb[data-k="research"]');
      await snap();
      await tab.click("#sv");
      await saved(() => [world.item("loose-idea.md").kind, world.item("loose-idea.md").inbox], ["research", false], "kind and inbox", "#sv");
      return "One sorted as research.";
    } },
  { id: "sort-several", area: "sort", title: "Sort two ticked documents together", mutates: true,
    async run({ tab, world }) {
      await tab.click(".need.sort");
      for (const n of ["note-1.md", "note-2.md"]) await tab.click(`[data-x="${world.ids[n]}"]`);
      await tab.click('.kb[data-k="log"]');
      await tab.click("#sv");
      await saved(() => ["note-1.md", "note-2.md", "note-3.md"].map((n) => world.item(n).kind), ["log", "log", "unsorted"], "kinds of three notes", "#sv");
      return "The two ticked ones sorted, the third left.";
    } },
  { id: "sort-folder", area: "sort", title: "Sort a whole folder and add its rule", mutates: true,
    async run({ tab, world, snap }) {
      await tab.click(".need.sort");
      await tab.click(`.qi:has([data-x="${world.ids["note-1.md"]}"]) span`);
      await tab.click('.kb[data-k="log"]');
      await tab.click("#sa");
      await snap();
      await tab.click("#sv");
      await saved(() => [1, 2, 3, 4].map((n) => world.item(`note-${n}.md`).kind), ["log", "log", "log", "log"], "kinds of the folder", "#sv");
      ok(world.kindsYaml().includes("inbox-notes"), "a rule for the folder in kinds.yaml", "no rule", "kinds.yaml");
      return "Four sorted, rule written.";
    } },
  { id: "sort-drawer-undo", area: "sort", title: "Sort from the drawer, then Undo puts it back", mutates: true,
    async run({ tab, world }) {
      await openDoc(tab, world, "orders-sample.json");
      await tab.click('#drawer [data-pick="source"]');
      await saved(() => world.item("orders-sample.json").inbox, false, "inbox after sorting", "[data-pick]");
      await tab.waitFor("document.querySelector('#undo') !== null", "Undo to be offered");
      await tab.click("#undo");
      await saved(() => [world.item("orders-sample.json").inbox, world.item("orders-sample.json").meta.proposed_kind], [true, "dataset"], "inbox and guess after Undo", "#undo");
      return "Sorted, undone, the guess is back.";
    } },
  { id: "add-kind", area: "sort", title: "A new kind takes the documents that waited for it", mutates: true,
    async run({ tab, world, snap }) {
      await settings(tab);
      await tab.click("#main [data-nk]");
      await tab.click("#kn");
      await tab.type("dataset");
      await tab.click("#kd");
      await tab.type("Data files you work from");
      await snap();
      await tab.click("#kf .btn.primary");
      await saved(() => [world.item("orders-sample.json").kind, world.item("orders-sample.json").inbox], ["dataset", false], "the waiting document", "#kf");
      ok(world.kindsYaml().includes("dataset:"), "the kind in kinds.yaml", "not there", "kinds.yaml");
      return "Kind written, waiting document sorted.";
    } },
  { id: "add-link", area: "sort", title: "Add a link; nothing is fetched", mutates: true,
    async run({ tab, world }) {
      await tab.click("#al");
      await tab.click("#lu");
      await tab.type("https://example.invalid/from-the-page");
      await tab.click("#lp");
      await tab.eval("(() => { const s = document.getElementById('lp'); s.value = 'gamma'; s.dispatchEvent(new Event('change', { bubbles: true })) })()");
      await tab.click("#lf .btn.primary");
      await saved(() => world.items().some((i) => i.location === "https://example.invalid/from-the-page" && i.project === "gamma"), true, "the link in the catalog", "#lf");
      return "Link saved under gamma.";
    } },

  { id: "settings-view", area: "settings", title: "Settings lists every kind with its documents, and the rest to read",
    async run({ tab, world, snap }) {
      await settings(tab);
      const kinds = Object.keys(world.cat.loadKinds().kinds);
      const shown = await tab.eval("Object.fromEntries([...document.querySelectorAll('#main .kr')].map((r) => [r.querySelector('.kbg').textContent, r.querySelector('.n').firstChild.textContent]))");
      same(Object.keys(shown).sort(), kinds.sort(), "a row for each kind", "#main .kr");
      const live = (k) => world.items().filter((i) => i.kind === k && i.status !== "deleted").length.toLocaleString("en-GB");
      same(kinds.map((k) => shown[k]), kinds.map(live), "the document counts", "#main .kr .n");
      for (const fold of ["rules", "features", "roots"]) ok(await exists(tab, `#main [data-fold="${fold}"]`), `the "${fold}" part`, "not there", "#main .set");
      ok(await tab.eval("document.getElementById('needs').hidden"), "the document figures hidden", "shown", "#needs");
      await snap();
      return `${kinds.length} kinds with their counts; rules, features and folders to read.`;
    } },
  { id: "settings-edit-kind", area: "settings", title: "Editing a kind rewrites its line in kinds.yaml", mutates: true,
    async run({ tab, world, snap }) {
      await settings(tab);
      await tab.click('#main [data-ek="spec"] .pen');
      await tab.click("#kd");
      await tab.eval("document.getElementById('kd').select()");
      await tab.type("Designs agreed before the work");
      await snap();
      await tab.click("#kf .btn.primary");
      await saved(() => world.cat.loadKinds().kinds.spec.describe, "Designs agreed before the work", "the saved description", "#kf");
      return "New description saved.";
    } },
  { id: "settings-group", area: "settings", title: "A group can be added and removed while it is empty", mutates: true,
    async run({ tab, world }) {
      await settings(tab);
      const labels = () => Object.values(world.cat.loadKinds().groups).map((g) => g.label);
      const before = labels();
      await tab.click("#main [data-ng]");
      await tab.click("#gn");
      await tab.type("From customers");
      await tab.click("#gf .btn.primary");
      await saved(() => labels().includes("From customers"), true, "the new group in kinds.yaml", "#gf");
      const id = Object.entries(world.cat.loadKinds().groups).find(([, g]) => g.label === "From customers")[0];
      await tab.waitFor(`document.querySelector('#main [data-eg="${id}"]') !== null`, "the new group on the page");
      await tab.settle();
      await tab.click(`#main [data-eg="${id}"]`);
      await tab.click("#grm");
      await saved(labels, before, "the groups after Remove", "#grm");
      return "Added, then removed.";
    } },

  { id: "shape-feature-filter", area: "shape", title: "Feature badge; project, feature and kind filter together", eyes: true,
    async run({ tab, world, snap }) {
      const badged = async (sel, where) => ok(await tab.eval(`[...document.querySelectorAll(${JSON.stringify(sel + " *")})].some((e) => e.textContent.trim() === "search")`), `a "search" badge on the ${where}`, "none", sel);
      await badged(card(world, "search-filters-design.md"), "card");
      await view(tab, "list");
      await badged(card(world, "search-filters-design.md"), "list row");
      await view(tab, "cards");
      await onlyProject(tab, "alpha");
      const offered = () => count(tab, "#rail [data-ft]");
      const total = new Set(world.items().filter((i) => i.project === "alpha").flatMap((i) => world.cat.featuresOf(world.cat.loadKinds(), i))).size;
      same(await offered(), 8, "features shown before \"Show all\"", "#rail");
      ok((await text(tab, "#rail [data-all-f]"))?.includes(`Show all ${total}`), `"Show all ${total}"`, await text(tab, "#rail [data-all-f]"), "#rail");
      await snap("shape-feature-short");
      await tab.click("#rail [data-all-f]");
      same(await offered(), total, "features after \"Show all\"", "#rail");
      await tab.click("#rail [data-all-f]");
      await tickFeature(tab, "export");
      const match = (kind) => world.items().filter((i) => i.project === "alpha" && i.status === "current" && /^export-/.test(path.basename(i.location)) && (!kind || i.kind === kind)).map((i) => i.id).sort();
      same((await rows(tab)).sort(), match(), "documents for alpha + export", "#rail");
      await tickKind(tab, "before", "spec");
      same((await rows(tab)).sort(), match("spec"), "documents for alpha + export + spec", "#rail");
      ok(await count(tab, "#main .chip") >= 3, "a chip for each of the three filters", await count(tab, "#main .chip"), "#main .chips");
      await snap();
      await tab.click("#main .chips .clear");
      same(await count(tab, "#main .dc"), 120, "cards after clearing", "#main .chips .clear");
      return `alpha + export gives ${match().length}, with spec ${match("spec").length}; Clear brings the list back.`;
    } },
  { id: "shape-feature-drawer", area: "shape", title: "Add a feature in the drawer like the kind; the file keeps its name", mutates: true, eyes: true,
    async run({ tab, world, snap }) {
      const features = () => world.cat.featuresOf?.(world.cat.loadKinds(), world.item("colour-tokens.md")) ?? [];
      const before = world.item("colour-tokens.md").location;
      await openDoc(tab, world, "colour-tokens.md");
      ok(await exists(tab, "#fb"), "a way to add a feature in the drawer", "none", "#drawer");
      const at = () => tab.eval("Math.round(document.querySelector('#drawer .facts').getBoundingClientRect().top)");
      const top = await at();
      await tab.click("#fb");
      same(await at(), top, "the facts to stay at", "#km");
      await snap();
      await tab.click("#totals");
      ok(!(await exists(tab, "#km:not([hidden])")), "the menu closed by an outside click", "still open", "#km");
      ok(await drawerOpen(tab), "the drawer still open", "it closed with the menu", "#drawer");
      await tab.click("#fb");
      await tab.click('#km [data-ft="export"]');
      await saved(features, ["export"], "the saved features", "#km");
      same(world.item("colour-tokens.md").location, before, "the file to keep its path", "#km");
      await tab.waitFor("document.querySelector('#undo') !== null", "Undo to be offered");
      await tab.click("#undo");
      await saved(features, [], "the features after Undo", "#undo");
      return "Added, saved without renaming, taken back by Undo.";
    } },
  { id: "shape-from", area: "shape", title: "A document of an outside place says where it is from", eyes: true,
    async run({ tab, world, snap }) {
      ok(world.ids["travel-checklist.md"], "a catalog that knows outside places", "this version does not", "kinds.yaml");
      const file = path.join(world.outside, "travel-checklist.md"), was = fs.readFileSync(file, "utf8");
      await search(tab, "travel checklist");
      const badge = await tab.eval(`(()=>{const cov=document.querySelector('${card(world, "travel-checklist.md")} .cov');if(!cov)return null;
        const e=[...cov.querySelectorAll("*")].find(e=>e.textContent.trim()==="pocket-notes");if(!e)return null;const a=cov.getBoundingClientRect(),b=e.getBoundingClientRect();return {left:b.left+b.width/2<a.left+a.width/2,top:b.top+b.height/2<a.top+a.height/2}})()`);
      same(badge, { left: true, top: true }, "the badge \"pocket-notes\" at the top left of the coloured area", ".dc .cov");
      await snap();
      await search(tab, "export totals");
      ok((await text(tab, `${card(world, "export-totals-report.md")} .cov`))?.includes("Workspace"), "\"Workspace\" on a document of the workspace", await text(tab, `${card(world, "export-totals-report.md")} .cov`), ".dc .cov");
      await openDoc(tab, world, "travel-checklist.md");
      ok((await text(tab, "#drawer")).includes("pocket-notes"), "the place named in the drawer", "not there", "#drawer");
      same(fs.readFileSync(file, "utf8"), was, "the outside file unchanged", file);
      return "Badge on the card and in the drawer; the others say Workspace.";
    } },
  { id: "shape-from-filter", area: "shape", title: "From filter: only with more than one source, together with project, feature and kind", mutates: true, eyes: true,
    async run({ tab, world, open, snap }) {
      const items = world.items().filter((i) => i.status === "current");
      const outside = items.filter((i) => i.location.startsWith(world.outside)).map((i) => i.id).sort();
      ok(await exists(tab, '#rail [data-from="pocket-notes"]') && (await exists(tab, '#rail [data-from=""]')), "a From filter with Workspace and pocket-notes", "not there", "#rail");
      await tab.click('#rail [data-from=""]');
      same(await allRows(tab), outside, "documents with the workspace hidden", "#rail");
      ok((await chipsNow(tab)).includes("Hidden: Workspace"), "the chip \"Hidden: Workspace\"", (await chipsNow(tab)).join(", "), "#main .chips");
      await snap();
      await tab.click("#main .chips .clear");
      same(await count(tab, '#rail [data-from]:checked'), 2, "sources ticked after Clear all", "#main .chips .clear");
      await onlyProject(tab, "alpha");
      await tickKind(tab, "after", "report");
      await tab.click('#rail [data-from="pocket-notes"]');
      const reports = items.filter((i) => i.project === "alpha" && i.kind === "report" && !outside.includes(i.id)).map((i) => i.id).sort();
      same(await allRows(tab), reports, "alpha reports without pocket-notes", "#rail");
      await tickFeature(tab, "export");
      same(await rows(tab), [world.ids["export-totals-report.md"]], "alpha + export + report without pocket-notes", "#rail");
      ok((await chipsNow(tab)).includes("Hidden: pocket-notes"), "the chip \"Hidden: pocket-notes\"", (await chipsNow(tab)).join(", "), "#main .chips");
      await tab.click("#main .chips .clear");
      same(await chipsNow(tab), [], "chips after Clear all", "#main .chips");
      // With the outside place gone from kinds.yaml there is one source, and nothing to filter by.
      const file = world.cat.kindsFile();
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\nroots:\n  - .*\n/, "\nroots: []\n"));
      await open();
      same(await count(tab, "#rail [data-from]"), 0, "From boxes with one source", "#rail");
      return "Hides and shows with project, feature and kind; chip and Clear all work; gone with one source.";
    } },
  { id: "shape-filters-stay", area: "shape", title: "Filters stay when a change in the drawer reloads the page", mutates: true,
    async run({ tab, world, snap }) {
      await onlyProject(tab, "alpha");
      await tickKind(tab, "after", "report");
      await tab.click('#rail [data-from="pocket-notes"]');
      await tickFeature(tab, "export");
      const before = { chips: await chipsNow(tab), rows: await rows(tab) };
      await tab.click(card(world, "export-totals-report.md"));
      await tab.click("#fb");
      await tab.eval("window.__before = 1");
      await tab.click('#km [data-ft="search"]');
      await tab.waitFor("window.__before === undefined && document.querySelector('#drawer.open') !== null", "the page to reload with the drawer open");
      await tab.settle();
      same({ chips: await chipsNow(tab), rows: await rows(tab) }, before, "filters and documents after the reload", "#main .chips");
      await snap();
      return `Still ${before.chips.join(", ")}.`;
    } },
  { id: "shape-inside", area: "shape", title: "Search finds a file inside a folder, says which, and the drawer opens it", eyes: true,
    async run({ tab, world, snap }) {
      await search(tab, "refund-wording");
      same(await rows(tab), [world.ids["checkout-flow"]], "the folder that holds the file", "#main .search input");
      ok((await text(tab, card(world, "checkout-flow"))).includes("refund-wording.md"), "the card to name the file", await text(tab, card(world, "checkout-flow")), "#main .dc");
      await tab.click(card(world, "checkout-flow"));
      const listed = await tab.eval("[...document.querySelectorAll('#drawer a')].map((a) => ({ name: a.textContent.trim(), href: a.href }))");
      for (const name of ["refund-wording.md", "payment-step.html"]) ok(listed.some((a) => a.name.endsWith(name)), `${name} listed in the drawer`, listed.map((a) => a.name).join(", "), "#drawer");
      await snap();
      await tab.go(listed.find((a) => a.name.endsWith("refund-wording.md")).href);
      ok((await tab.eval("document.body.innerText")).includes("Say when the money arrives"), "the inner document to open", await tab.eval("document.body.innerText.slice(0, 80)"), "item/<id>?file=");
      return "Found by name, named on the card, listed and opened from the drawer.";
    } },
  { id: "shape-proof", area: "shape", title: "PR and task in the drawer, and search finds them", eyes: true,
    async run({ tab, world, snap }) {
      for (const words of ["#41", "TASK-7731"]) {
        await search(tab, words);
        same(await rows(tab), [world.ids["login-fix-report.md"]], `the document for "${words}"`, "#main .search input");
      }
      await tab.click(card(world, "login-fix-report.md"));
      const facts = await text(tab, "#drawer");
      for (const part of ["#41", "TASK-7731"]) ok(facts.includes(part), `"${part}" in the drawer`, "not there", "#drawer");
      await snap();
      return "#41 and TASK-7731 shown, and each finds the report.";
    } },

  { id: "drop-one", area: "shape", title: "Drop a file: guesses filled in, a copy saved in its place, the original untouched", mutates: true, eyes: true,
    async run({ tab, world, snap }) {
      const original = fs.readFileSync(world.dropped.first), when = fs.statSync(world.dropped.first).mtimeMs;
      await dropFiles(tab, [world.dropped.first]);
      const filled = () => tab.eval("Object.fromEntries([...document.querySelector('.drow').querySelectorAll('[data-v]')].map((e) => [e.dataset.v, e.value]))");
      const first = await filled();
      ok(first.kind && first.project && first.title === "export-checklist", "kind, project and the title filled in", JSON.stringify(first), ".modal");
      await choose(tab, 0, "project", "alpha");
      await choose(tab, 0, "kind", "report");
      same((await filled()).feature, "export", "the feature guessed from the name", ".modal [data-v=feature]");
      await tab.click('.drow [data-v="title"]');
      await tab.eval("document.querySelector('.drow [data-v=\"title\"]').select()");
      await tab.type("export-checklist");
      await tab.clickAt(6, 6);
      ok(await exists(tab, ".modal"), "the dialog to stay with typed text", "an outside click closed it", ".modal");
      await snap();
      await tab.click("#df .btn.primary");
      await saved(() => filed(world, "alpha", "reports").length, 3, "reports of alpha after Save", "#df");
      const [name] = filed(world, "alpha", "reports").filter((f) => f.startsWith("export-checklist"));
      ok(/^export-checklist-\d{4}-\d{2}-\d{2}\.md$/.test(name ?? ""), "artifacts/reports/export-checklist-<date>.md", name, "artifacts/reports");
      ok(fs.readFileSync(path.join(world.ws, "alpha/artifacts/reports", name)).equals(original), "the copy to hold the same bytes", "other bytes", name);
      ok(fs.readFileSync(world.dropped.first).equals(original) && fs.statSync(world.dropped.first).mtimeMs === when, "the original unchanged", "changed", world.dropped.first);
      await saved(() => world.items().some((i) => path.basename(i.location) === name && i.kind === "report" && !i.inbox), true, "the copy in the catalog", "#df");
      ok((await text(tab, ".modal")).includes(name), "the dialog to say where it went", await text(tab, ".modal"), ".modal");
      return `Saved as alpha/artifacts/reports/${name}; original untouched.`;
    } },
  { id: "drop-twice", area: "shape", title: "The same name twice gives -2, and Undo removes only that one", mutates: true, eyes: true,
    async run({ tab, world, snap }) {
      const names = () => filed(world, "alpha", "reports").filter((f) => f.startsWith("export-checklist")).sort((a, b) => a.length - b.length);
      for (const [n, file] of [world.dropped.first, world.dropped.again].entries()) {
        await dropFiles(tab, [file]);
        await choose(tab, 0, "project", "alpha");
        await choose(tab, 0, "kind", "report");
        await tab.click("#df .btn.primary");
        await saved(() => names().length, n + 1, "copies after Save", "#df");
        if (n === 0) await tab.click("#fx");
      }
      const [one, two] = names(), read = (f) => fs.readFileSync(path.join(world.ws, "alpha/artifacts/reports", f), "utf8");
      ok(two === one.replace(/\.md$/, "-2.md"), `a second file named ${one.replace(/\.md$/, "-2.md")}`, two, "artifacts/reports");
      same([read(one), read(two)], [world.dropped.first, world.dropped.again].map((f) => fs.readFileSync(f, "utf8")), "each copy to hold its own text", "artifacts/reports");
      await tab.waitFor("document.querySelector('.modal [data-undo]') !== null", "Undo to be offered");
      await snap();
      await tab.click(".modal [data-undo]");
      await saved(names, [one], "files after Undo", "[data-undo]");
      same(read(one), fs.readFileSync(world.dropped.first, "utf8"), "the first copy untouched", one);
      ok(fs.existsSync(world.dropped.again), "the original still there", "gone", world.dropped.again);
      return "Second copy got -2; Undo took back only it.";
    } },
  { id: "drop-several", area: "shape", title: "Several files: a refused one is named, the others are saved", mutates: true, eyes: true,
    async run({ tab, world, snap }) {
      const total = () => world.items().length, before = total();
      await dropFiles(tab, [world.dropped.first, world.dropped.other, world.dropped.huge]);
      same(await count(tab, ".drow"), 3, "a row for each file", ".modal");
      const huge = await tab.eval("[...document.querySelectorAll('.drow')].find((r) => r.innerText.includes('huge-scan.pdf'))?.innerText ?? ''");
      ok(/limit|too (big|large)|over/i.test(huge), "the oversized file named and refused", huge, ".drow");
      const ideas = await tab.eval("(() => { const r = [...document.querySelectorAll('.drow')].find((r) => r.innerText.includes('calendar-ideas.txt')); return Object.fromEntries([...r.querySelectorAll('[data-v]')].map((e) => [e.dataset.v, e.value])) })()");
      same([ideas.project, ideas.feature], ["beta", "calendar"], "the project and feature guessed from \"calendar-ideas.txt\"", ".drow");
      await snap();
      await tab.click("#df .btn.primary");
      await saved(total, before + 2, "documents in the catalog", "#df");
      ok(!world.items().some((i) => i.location.includes("huge-scan")), "nothing saved of the refused file", "it was saved", "catalog");
      return "Two saved, huge-scan.pdf refused by name.";
    } },
  { id: "drop-origin", area: "safety", title: "Another site cannot file a document", mutates: true,
    async run({ tab, world }) {
      const before = world.items().length;
      const r = await fetch(`${tab.own}/panel/workspace/act`, { method: "POST", headers: { Origin: "http://example.invalid", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "file", input: { name: "x.md", data: "eA==", kind: "report", project: "alpha" } }) });
      same(r.status, 403, "a request with another Origin answered", "POST act");
      same(world.items().length, before, "documents afterwards", "catalog");
      return "Refused with 403; nothing written.";
    } },
  { id: "web-starting", area: "shape", title: "The \"starting…\" page reloads itself until the dashboard is ready", once: true, eyes: true,
    async run({ tab, serve, snap }) {
      const s = await serve(9000), own = tab.own;
      tab.own = s.url.slice(0, -1); // this server is the check's own too
      try {
        await tab.go(s.url);
        ok((await tab.eval("document.body.innerText")).includes("starting"), "the starting page first", await tab.eval("document.body.innerText.slice(0, 80)"), "/");
        await snap();
        await tab.waitFor("!document.body.innerText.includes('starting…')", "the page to reload by itself", 20_000);
        return "Showed \"starting…\", then became the dashboard with nobody pressing anything.";
      } finally {
        tab.own = own;
        await s.close();
      }
    } },

  { id: "safety-script", area: "safety", title: "A document with a script stays text everywhere",
    async run({ tab, world, snap }) {
      await search(tab, "release notes");
      ok((await text(tab, "#main")).includes("<script>"), "the title shown as written", "not shown", "#main .dc");
      await openDoc(tab, world, "release-notes.md");
      await tab.waitFor("document.querySelector('#drawer .ov:not([hidden])') !== null", "the preview");
      await snap();
      ok(!(await tab.eval("window.__pwned === 1")), "no script run by the page", "the script ran", "#drawer");
      await tab.go(tab.own + "/panel/workspace/item/" + world.ids["hostile-page.html"]);
      await sleep(300);
      ok(!(await tab.eval("window.__pwned === 1")), "no script reaching the dashboard from a served page", "it did", "item/<id>");
      return "Title and preview shown as text; a served page cannot reach out of its sandbox.";
    } },
  { id: "safety-writes", area: "safety", title: "The page's server cannot write outside the temp folder", once: true,
    async run() {
      let code = "it wrote";
      try { fs.writeFileSync(path.join(os.userInfo().homedir, ".live-check-probe"), ""); } catch (e) { code = e.code; }
      same(code, "ERR_ACCESS_DENIED", "a write to the real home to be refused with", "the check's own process");
      return "Node refuses writes outside the temp and run folders; every save above went through under that rule.";
    } },
];

/** Checks a take leaves for later, as text. */
export const DEFERRED = [];

/** What no check can decide: put on the review page for the person, each with its pictures (by check id). */
export const ASKS = [
  { id: "ask-feel", title: "Do the cards, list, drawer and sort dialog feel like the prototype you approved?",
    text: "Each picture: the prototype on the left, the built page on the right.", pictures: ["pair-cards", "pair-list", "pair-drawer", "pair-sort"] },
  { id: "ask-words", title: "Are the words on the page clear: the delete warning, \"Replaced by a newer one?\", the drop dialog?",
    text: "Read them as if you had not asked for them.", pictures: ["drawer-delete-warning", "drawer-replaced", "drop-one", "drop-several"] },
  { id: "ask-phone", title: "Is the page usable at phone width, with the filters above the documents?",
    text: "Best tried on a real phone; these are 390 px pictures.", pictures: ["list-cards", "shape-feature-filter", "shape-from-filter", "drawer-open"], show: "390-light" },
];

export const NOT_COVERED = [
  "Real documents and a real workspace: every document here is made up.",
  "Browsers other than Chrome; touch screens; screen readers.",
  "Opening a document in another program, and copy to the clipboard.",
  "Whether the page is pleasant to use and the words are clear: a person judges that.",
  "The dashboard shell around the page, apart from what a step names.",
  "Scan, reconcile and sweep: they run in a terminal, not on this page.",
  "Dragging from the system's file manager: the drag events are Chrome's own, with real files. A dropped folder is not tried.",
];

/** Faults put into the served page on purpose. Each must turn its check FAIL. */
export const PLANTS = {
  "outside-click": { check: "drawer-outside-click", from: "e.preventDefault();e.stopPropagation();closeMenu()},true)", to: "closeMenu()},true)" },
  "search": { check: "list-search", from: "words.every(w=>i.hay.includes(w))", to: "words.some(w=>i.hay.includes(w))" },
};

/** Differences that are decided, so the judge does not count them. Add one only with the decision that made it. */
export const ACCEPTED = [
  'The built page has a "Feature" filter (the 8 biggest names, then "Show all N") that the prototype does not have: the page brief asks for it.',
  "The list of kinds and their shortcut keys comes from the user's kinds file, so both may differ.",
  "A document without a note shows the words \"Add a note\".",
];

/** Pairs against the prototype: how each state is reached in the built page and in the prototype's page. */
export const PAIRS = [
  { id: "pair-cards", title: "Cards match the prototype", built: async () => {}, proto: "cards" },
  { id: "pair-list", title: "List matches the prototype", built: async ({ tab }) => view(tab, "list"), proto: "list" },
  { id: "pair-drawer", title: "Drawer matches the prototype", built: async ({ tab, world }) => openDoc(tab, world, "search-filters-design.md"), proto: "drawer" },
  { id: "pair-sort", title: "Sort dialog matches the prototype", built: async ({ tab }) => tab.click(".need.sort"), proto: "sort" },
];

/** The prototype is a whole dashboard with the Documents page in a frame; these bring the frame to each state. */
const inProto = (js) => `(async()=>{document.querySelector('.sh-tab[data-go="panel:workspace"], .sh-tab[data-go*="doc" i]')?.click();await new Promise(r=>setTimeout(r,700));
  const f=document.querySelector('#frame');document.querySelector('header')?.remove();f.style.cssText="position:fixed;inset:0;width:100%;height:100%;border:0";
  await new Promise(r=>setTimeout(r,300));const d=f.contentDocument;d.querySelector('[data-view="cards"], [data-v="cards"]')?.click();${js}})()`;
export const PROTO_STATE = {
  cards: inProto(""),
  list: inProto("d.querySelector('[data-view=\"list\"], [data-v=\"list\"]').click()"),
  // A sorted document with a text, like the one the built side opens: an unsorted one has other parts.
  drawer: inProto("[...d.querySelectorAll('#main .dc')].find(c=>/\\bdecision\\b/.test(c.innerText)).click()"),
  sort: inProto("d.querySelector('.need.sort').click()"),
};

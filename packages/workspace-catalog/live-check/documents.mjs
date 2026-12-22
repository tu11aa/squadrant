// The steps and the made-up world of the Documents page's live check. The command is tools/live-check/run.mjs.
// Everything here is invented: projects, documents, names. Nothing is read from a real workspace.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { Fail, sleep } from "../../../tools/live-check/browser.mjs";

export const title = "Documents page";
export const WIDE = "1440-light";
export const VARIANTS = [WIDE, "1440-dark", "390-light", "390-dark"];
export const AREAS = [["general", "General"], ["list", "List"], ["drawer", "Drawer"], ["sort", "Sort and add"], ["safety", "Safety"], ["shape", "Shape"], ["pairs", "Prototype pairs"]];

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

  const DAY = 86_400_000;
  const files = [];
  /** rel, content, age in days, what addItem is told */
  const file = (rel, body, age = 2, o = {}) => files.push({ rel, body, age, o });
  file("alpha/artifacts/specs/search-filters-design.md", "# Search filters\n\nThree filters work together: project, kind and date.\n", 1);
  file("alpha/artifacts/specs/export-format-design.md", "# Export format\n\nOne sheet per order, totals at the bottom.\n", 9);
  file("alpha/artifacts/specs/export-format-design-2.md", "# Export format, second version\n\nTotals move to the top.\n", 3);
  file("alpha/artifacts/research/colour-tokens.md", "# Colour tokens\n\nTwelve tokens cover every screen we measured.\n", 5);
  file("alpha/artifacts/proto/checkout-flow/index.html", "<!doctype html><p>Checkout flow prototype</p>", 6);
  file("alpha/artifacts/reports/login-fix-report.md", "# Login fix\n\nThe redirect loop is gone. Two tests added.\n", 12, { meta: { pr: "41" } });
  file("alpha/artifacts/briefs/old-importer-brief.md", "# Importer brief\n\nRead the sheet, skip blank rows.\n", 120);
  file("alpha/artifacts/briefs/payment-retry-brief.md", "# Payment retry\n\nRetry twice, then ask a person.\n", 4);
  file("beta/artifacts/meetings/monday-planning.md", "# Monday planning\n\nWe agreed to ship the calendar view first.\n", 7);
  file("beta/artifacts/research/release-notes.md", "# Release notes\n\nThis document tries to run <script>window.__pwned=1</script> when shown.\n", 1, { title: SCRIPT_TITLE });
  file("beta/artifacts/research/hostile-page.html", "<!doctype html><p>page</p><script>try{parent.parent.__pwned=1}catch(e){}try{parent.__pwned=1}catch(e){}</script>", 3);
  file("beta/artifacts/sources/price-list.csv", "item,unit,price\nwidget,piece,4.20\nbolt,box,9.00\n", 15, { kind: "source" });
  file("gamma/artifacts/live-check/home-screen.png", png(320, 200, [56, 120, 220]), 2);
  file("gamma/artifacts/specs/a-very-long-title-that-has-to-wrap-or-be-cut-on-a-narrow-screen-without-pushing-anything-out-of-its-card.md", "# Long title\n\nStill one card.\n", 8);
  // Not sorted: one folder holds four, so the whole folder can be sorted at once.
  for (const n of [1, 2, 3, 4]) file(`gamma/artifacts/inbox-notes/note-${n}.md`, `# Note ${n}\n\nSomething to file away, number ${n}.\n`, n);
  file("alpha/artifacts/misc/loose-idea.md", "# Loose idea\n\nA calendar that shows only the weeks with work.\n", 2);
  file("alpha/artifacts/dumps/orders-sample.json", "{\"orders\": 3}\n", 2, { proposeKind: "dataset" });
  file("beta/artifacts/misc/to-go-missing.md", "# Gone\n\nThis file is removed after it is catalogued.\n", 30, { kind: "research" });
  // Enough daily logs that the list is longer than one page of 120.
  for (let n = 1; n <= 130; n++) file(`beta/artifacts/daily-logs/day-${String(n).padStart(3, "0")}.md`, `# Day ${n}\n\nWorked on the calendar view.\n`, 10 + (n % 50));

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
      // A prototype is its folder; everything else is its file.
      const rel = f.rel.includes("/proto/") ? path.dirname(f.rel) : f.rel;
      ids[path.basename(rel)] = cat.addItem(ctx, path.join(ws, rel), f.o).id;
    }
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
    cat, ids, items,
    item: (name) => items().find((i) => i.id === ids[name]),
    kindsYaml: () => fs.readFileSync(cat.kindsFile(), "utf8"),
    /** Back to the seeded state, so a check that saves leaves nothing for the next one. */
    reset() {
      fs.rmSync(ws, { recursive: true, force: true });
      fs.cpSync(seed, ws, { recursive: true, preserveTimestamps: true });
    },
    panel: cat.workspacePanel,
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

async function openDoc(tab, world, name) {
  await tab.eval(`location.hash = "item/${world.ids[name]}"`);
  await tab.waitFor("document.querySelector('#drawer.open') !== null", "the drawer to open");
  await tab.settle();
}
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
  { id: "view-list", area: "list", title: "List view shows the same documents",
    async run({ tab, snap }) {
      await view(tab, "list");
      same(await count(tab, "#main .row"), 120, "rows in the list view", "#main .row");
      await snap();
      return "120 rows.";
    } },
  { id: "view-tree", area: "list", title: "Tree view groups the documents",
    async run({ tab, snap }) {
      await view(tab, "tree");
      ok(await count(tab, "#main .tree details") >= 3, "the tree to have its projects", await count(tab, "#main .tree details"), "#main .tree");
      await snap();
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
      if (!(await tab.eval("document.querySelector('#rail [data-k=\"spec\"]')?.offsetParent != null"))) await tab.click('#rail [data-caret="plans"]');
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
    async run({ tab, world }) {
      await openDoc(tab, world, "colour-tokens.md");
      await tab.click("#drawer .fold summary");
      const label = await tab.eval(`[...document.querySelectorAll("#rl option")].map((o) => o.value).find((v) => v.includes(${JSON.stringify(world.ids["search-filters-design.md"])}))`);
      ok(label, "the newer document in the list", "not offered", "#rl");
      await tab.click("#ro");
      await tab.type(label);
      await tab.click("#rb");
      same(world.item("colour-tokens.md").status, "current", "status after one press", "#rb");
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
      await tab.click("#ak");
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

/** On the page's final version; this one does not have them yet. */
export const DEFERRED = [
  "Feature badge, and project + feature + kind filtering together",
  "From badge for documents of outside places",
  "Search finds files inside folders; the drawer lists them",
  "PR and task in the drawer",
  "\"120 of N shown\" beside the list",
  "The \"starting…\" page reloads by itself",
  "Drag and drop a file onto the page, with Undo",
];

export const NOT_COVERED = [
  "Real documents and a real workspace: every document here is made up.",
  "Browsers other than Chrome; touch screens; screen readers.",
  "Opening a document in another program, and copy to the clipboard.",
  "Whether the page is pleasant to use and the words are clear: a person judges that.",
  "The dashboard shell around the page, apart from what a step names.",
  "Scan, reconcile and sweep: they run in a terminal, not on this page.",
];

/** Faults put into the served page on purpose. Each must turn its check FAIL. */
export const PLANTS = {
  "outside-click": { check: "drawer-outside-click", from: "e.preventDefault();e.stopPropagation();closeMenu()},true)", to: "closeMenu()},true)" },
  "search": { check: "list-search", from: "words.every(w=>i.hay.includes(w))", to: "words.some(w=>i.hay.includes(w))" },
};

/** Differences that are decided, so the judge does not count them. Add one only with the decision that made it. */
export const ACCEPTED = [
  'No "From" filter and no "From" badge: they appear once documents come from more than one source (document shape design, points 5 and 13); this world has one.',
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

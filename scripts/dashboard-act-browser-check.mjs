#!/usr/bin/env node
// Browser check for POST /panel/<id>/act: can a file the dashboard serves reach a
// panel's act()? Needs Chrome, so it is not part of CI. Run after `pnpm build`:
//   node scripts/dashboard-act-browser-check.mjs
// CHROME=<path> picks the browser. Exits 1 if a check fails.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { subscribe } from "node:diagnostics_channel";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = [];
const seen = []; // every request that reached the dashboard
let dashboard = 0;
subscribe("http.server.request.start", ({ request: q }) => {
  if (q.socket.localPort === dashboard) seen.push({ method: q.method, url: q.url, origin: q.headers.origin, type: q.headers["content-type"] });
});

// The real Documents panel reads a made-up workspace and config. Set before the packages load: they read both once.
const dir = mkdtempSync(join(tmpdir(), "sq-act-browser-"));
process.env.SQUADRANT_WORKSPACE_DIR = join(dir, "workspace");
process.env.SQUADRANT_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SQUADRANT_CONFIG, JSON.stringify({ defaults: {}, projects: { alpha: { path: dir, captainName: "alpha", spokeVault: join(dir, "workspace", "alpha"), host: "local" } } }));
mkdirSync(join(dir, "workspace", "alpha", "x"), { recursive: true });
const { startWebServer } = await import("../packages/web/dist/web-server.js");
const { addItem, allRoots, loadKinds, openStore, scan, createWorkspacePanel } = await import("../packages/workspace-catalog/dist/index.js");

/** Every way a page can send something without being asked: fetch, beacon, form. */
const attack = (target, from) => `<!doctype html><body><iframe name="sink"></iframe>
<form id="f" method="post" enctype="text/plain" target="sink" action="${target}"><input name='{"action":"form-${from}","input":"' value='"}'></form>
<script>
const url = "${target}";
const body = (how) => JSON.stringify({ action: how + "-${from}" });
const tryIt = (how, run) => { try { const r = run(); if (r && r.catch) r.catch(() => {}); } catch {} console.log("tried " + how + " from ${from}"); };
tryIt("fetch-json", () => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body("fetch-json") }));
tryIt("fetch-no-cors", () => fetch(url, { method: "POST", mode: "no-cors", body: body("fetch-no-cors") }));
tryIt("beacon", () => navigator.sendBeacon(url, body("beacon")));
tryIt("beacon-json", () => navigator.sendBeacon(url, new Blob([body("beacon-json")], { type: "application/json" })));
tryIt("form", () => document.getElementById("f").submit());
</script>`;

/** A PDF that runs script and asks to submit a form as soon as it opens. */
function pdf(target) {
  const js = `app.alert("pdf-script-ran"); try { this.submitForm("${target}?from=pdf-submit"); } catch (e) {} try { app.launchURL("${target}?from=pdf-launch"); } catch (e) {}`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>",
    `<< /Type /Action /S /JavaScript /JS (${js.replace(/[()\\]/g, "\\$&")}) >>`,
  ];
  let out = "%PDF-1.7\n";
  const at = objects.map((o, i) => { const offset = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return offset; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + at.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  return out + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

let own = "";
const probe = {
  id: "probe", title: "Probe", order: 1,
  summary: () => ({ level: "ok", lines: [] }),
  page: () => `<!doctype html><html><body><iframe src="file.html"></iframe><iframe src="file.pdf"></iframe></body></html>`,
  get: (path) =>
    path === "file.html" ? { contentType: "text/html; charset=utf-8", body: attack(own + "/panel/probe/act", "file") }
    : path === "file.pdf" ? { contentType: "application/pdf", body: pdf(own + "/panel/probe/act") }
    : null,
  act: async (action) => { calls.push(action); return { ok: true, message: "Done." }; },
};

/** The same attack as a document of the catalog, aimed at the real panel with a request it would accept. */
const addLink = (how) => JSON.stringify({ action: "addLink", input: { url: "https://example.invalid/" + how, project: "alpha" } });
function catalogue(target) {
  const file = join(dir, "workspace", "alpha", "x", "attack.html");
  writeFileSync(file, `<!doctype html><body><script>
const url = "${target}";
for (const [how, run] of [["fetch", () => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: '${addLink("fetch")}' })],
  ["beacon", () => navigator.sendBeacon(url, new Blob(['${addLink("beacon")}'], { type: "application/json" }))],
  ["parent", () => parent.parent.document.querySelector("iframe").contentWindow.fetch("act", { method: "POST", headers: { "Content-Type": "application/json" }, body: '${addLink("parent")}' })]]) {
  try { const r = run(); if (r && r.catch) r.catch(() => {}); } catch {}
  console.log("tried " + how + " from catalog");
}
</script>`);
  const kinds = loadKinds();
  const ctx = { store: openStore(), kinds, roots: allRoots(kinds, ["alpha"]), by: "user:t", now: () => new Date() };
  const item = addItem(ctx, file, { kind: "research" });
  scan(ctx); // just checked, so the Documents page posts nothing of its own when it is opened
  ctx.store.close();
  return item.id;
}
const links = () => { const s = openStore(undefined, { readOnly: true }); try { return s.list({ kind: "link" }).map((i) => i.location); } finally { s.close(); } };

const handle = await startWebServer({
  port: 0, intervalMs: 60_000, sockPath: join(dir, "no.sock"), panels: [probe, createWorkspacePanel(async () => {})], prioritiesPath: join(dir, "priorities.md"),
  runners: { probeCmuxBin: async () => true, probeOnPath: async () => true, pathExists: () => true, loadConfig: () => { throw new Error("none"); }, loadSessionsHashes: () => [] },
});
dashboard = handle.port;
own = `http://127.0.0.1:${handle.port}`;

// Another local site with the same attack and no CSP, plain and inside a sandbox:
// proof the attack code does send, and that the server refuses what arrives.
const other = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(req.url === "/boxed"
    ? `<iframe sandbox="allow-scripts allow-forms" src="/inner"></iframe>`
    : attack(own + "/panel/probe/act", req.url === "/inner" ? "sandbox" : "other-site"));
});
await new Promise((r) => other.listen(0, "127.0.0.1", r));
const elsewhere = `http://127.0.0.1:${other.address().port}`;

const chrome = spawn(process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "chrome")}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
const failed = [];
const check = (name, ok, extra = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  [${extra}]` : ""}`); if (!ok) failed.push(name); };

try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try { port = readFileSync(join(dir, "chrome", "DevToolsActivePort"), "utf-8").split("\n")[0]; } catch { /* not up yet */ }
  }
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map(), logs = [], alerts = [];
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) waiting.get(d.id)?.(d);
    else if (d.method === "Runtime.consoleAPICalled") logs.push(d.params.args[0]?.value);
    else if (d.method === "Page.javascriptDialogOpening") { alerts.push(d.params.message); void send("Page.handleJavaScriptDialog", { accept: true }); }
  };
  await send("Runtime.enable");
  await send("Page.enable");
  const go = async (url, ms = 2500) => { await send("Page.navigate", { url }); await sleep(ms); };
  const posts = (from) => seen.filter((s) => s.method === "POST" && from(s));

  // 1. A catalogued HTML file opened on its own, then inside the panel page.
  await go(`${own}/panel/probe/file.html`);
  check("the HTML file's script ran", logs.filter((l) => / from file$/.test(l)).length === 5, logs.join("; "));
  await go(`${own}/panel/probe/`, 4000);
  check("HTML file: nothing reached act()", calls.length === 0, calls.join(","));
  check("HTML file: no POST reached the server at all", posts(() => true).length === 0, JSON.stringify(posts(() => true)));

  // 2. The PDF, served without a CSP so that the browser's viewer still opens it.
  seen.length = 0;
  alerts.length = 0;
  await go(`${own}/panel/probe/file.pdf`, 4000);
  const pdfRan = alerts.includes("pdf-script-ran");
  const fromPdf = seen.filter((s) => /from=pdf/.test(s.url));
  check("PDF: nothing reached act()", calls.length === 0, calls.join(","));
  console.log(`info PDF script ran: ${pdfRan}; requests it got to the server: ${JSON.stringify(fromPdf)}`);

  // 3. The same attack from another local site, and from a sandboxed frame.
  seen.length = 0;
  await go(`${elsewhere}/`);
  await go(`${elsewhere}/boxed`);
  const arrived = posts(() => true);
  check("control: the attack does send from a page without the CSP", arrived.length > 0, [...new Set(arrived.map((s) => `${s.origin} ${s.type?.split(";")[0]}`))].join(" | "));
  check("control: a sandboxed frame arrives with Origin null", arrived.some((s) => s.origin === "null"));
  check("other site and sandbox: nothing reached act()", calls.length === 0, calls.join(","));

  // 4. Positive control: the panel's own page, as the shell shows it.
  await go(`${own}/`, 1500);
  await send("Runtime.evaluate", { expression: 'document.querySelector(".sh-tab[data-go=\'panel:probe\']").click()' });
  await sleep(2000);
  calls.length = 0;
  const r = await send("Runtime.evaluate", {
    awaitPromise: true, returnByValue: true,
    expression: 'document.querySelector("iframe").contentWindow.fetch("act",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"from-panel-page"})}).then(r=>r.status+" "+r.url)',
  });
  check("panel page: its post reaches act()", calls.join() === "from-panel-page", `${r.result?.result?.value} ${calls.join()}`);

  // 5. The real Documents panel: a catalogued HTML file opened on its own and framed by the panel page.
  const doc = catalogue(`${own}/panel/workspace/act`);
  seen.length = 0;
  logs.length = 0;
  await go(`${own}/panel/workspace/item/${doc}`);
  check("catalogued HTML: its script ran", logs.filter((l) => / from catalog$/.test(l)).length === 3, logs.join("; "));
  await go(`${own}/`, 1500);
  await send("Runtime.evaluate", { expression: 'document.querySelector(".sh-tab[data-go=\'panel:workspace\']").click()' });
  await sleep(2000);
  const inPanel = (js) => send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async (d, w) => { ${js} })(document.querySelector("iframe").contentDocument, document.querySelector("iframe").contentWindow)` }).then((x) => x.result?.result?.value);
  await inPanel(`d.body.insertAdjacentHTML("beforeend", '<iframe src="item/${doc}"></iframe>')`);
  await sleep(2000);
  check("catalogued HTML: nothing posted, standalone or framed", posts(() => true).length === 0, JSON.stringify(posts(() => true)));
  check("catalogued HTML: the catalog is unchanged", links().length === 0, links().join());
  await inPanel(`d.getElementById("al").click(); d.getElementById("lu").value = "https://example.invalid/mine"; d.getElementById("lp").value = "alpha"; d.querySelector("#lf .btn.primary").click()`);
  await sleep(2000);
  check("Documents page: its own Add link reaches the catalog", links().join() === "https://example.invalid/mine", links().join());
  ws.close();
} finally {
  chrome.kill();
  await new Promise((r) => chrome.once("exit", r));
  other.close();
  other.closeAllConnections();
  await handle.close();
  // Chrome's helpers can still be writing for a moment after it exits; a temp folder left behind fails no check.
  await sleep(1000);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); } catch (e) { console.log("info left behind: " + dir + " (" + e.code + ")"); }
}
console.log(failed.length ? `${failed.length} failed` : "all checks passed");
process.exit(failed.length ? 1 : 0);

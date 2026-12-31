// Real Chrome over its DevTools port: one tab, the few actions the checks need, and what the tab said while they ran.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export class Fail extends Error {
  constructor(expected, found, where) {
    super(`expected ${expected}; found ${found}`);
    this.fail = { expected, found, where };
  }
}

export async function startChrome(dir) {
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "chrome")}`,
    "--no-first-run", "--use-mock-keychain", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let spawnError;
  proc.on("error", (e) => (spawnError = e));
  const close = async () => {
    if (proc.exitCode !== null) return;
    proc.kill();
    await new Promise((r) => proc.once("exit", r));
  };
  let port;
  for (let i = 0; i < 150 && !port && !spawnError; i++) {
    await sleep(100);
    try { port = readFileSync(join(dir, "chrome", "DevToolsActivePort"), "utf-8").split("\n")[0]; } catch { /* not up yet */ }
  }
  if (!port) { await close(); throw new Error(`Chrome did not start: ${spawnError?.message ?? CHROME}`); }
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const ws = new WebSocket(list.find((t) => t.type === "page").webSocketDebuggerUrl);
    await new Promise((r, no) => { ws.onopen = r; ws.onerror = () => no(new Error("no connection to Chrome")); });
    return { tab: await openTab(ws), close: async () => { ws.close(); await close(); } };
  } catch (e) {
    await close();
    throw e;
  }
}

async function openTab(ws) {
  let id = 0;
  const waiting = new Map(), inflight = new Map(), handlers = [];
  /** A command Chrome never answers must not hang the run: the step breaks, is reported, and the next one goes on. */
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id, timer = setTimeout(() => { waiting.delete(n); reject(new Error(`${method}: no answer from Chrome in 30 s`)); }, 30_000);
    waiting.set(n, { method, resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const tab = { send, log: [], own: "", debug: { console: [], network: [] } };
  /** Behind "Debug details" of the page: everything the tab said, 200 lines of a kind at most. */
  const keep = (kind, line) => { const l = tab.debug[kind]; if (l.length < 200) l.push(line.slice(0, 400)); };
  const note = (kind, text) => tab.log.push({ kind, text });
  const ownUrl = (url) => url.startsWith(tab.own) || /^(data:|blob:|about:|file:)/.test(url);
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) {
      const w = waiting.get(d.id);
      waiting.delete(d.id);
      if (d.error) w?.reject(new Error(`${w.method}: ${d.error.message}`)); else w?.resolve(d.result);
      return;
    }
    const p = d.params;
    if (d.method === "Runtime.exceptionThrown") keep("console", `! ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
    else if (d.method === "Runtime.consoleAPICalled") keep("console", `${p.type === "error" ? "! " : ""}[${p.type}] ${p.args.map((a) => a.value ?? a.description).join(" ")}`);
    else if (d.method === "Log.entryAdded") keep("console", `${p.entry.level === "error" ? "! " : ""}[${p.entry.source}] ${p.entry.text}`);
    else if (d.method === "Network.responseReceived") keep("network", `${p.response.status >= 400 ? "! " : ""}${p.response.status} ${p.response.url.slice(0, 200)}`);
    else if (d.method === "Network.loadingFailed" && !p.canceled) keep("network", `! ${p.errorText} ${inflight.get(p.requestId) ?? ""}`);
    if (d.method === "Runtime.exceptionThrown") note("error", p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
    else if (d.method === "Runtime.consoleAPICalled" && p.type === "error") note("error", p.args.map((a) => a.value ?? a.description).join(" "));
    else if (d.method === "Log.entryAdded") {
      // What the browser itself reports: a request the page's security policy refused to send ends up here.
      if (p.entry.level === "error" && !p.entry.url?.endsWith("/favicon.ico")) note(p.entry.source === "network" ? "request" : "error", p.entry.text);
    } else if (d.method === "Network.requestWillBeSent") {
      inflight.set(p.requestId, p.request.url);
      if (!ownUrl(p.request.url)) note("outside", p.request.url);
    } else if (d.method === "Network.responseReceived") {
      if (p.response.status >= 400 && !p.response.url.endsWith("/favicon.ico")) note("request", `${p.response.status} ${p.response.url}`);
    } else if (d.method === "Network.loadingFinished") inflight.delete(p.requestId);
    else if (d.method === "Network.loadingFailed") {
      const url = inflight.get(p.requestId);
      inflight.delete(p.requestId);
      if (!p.canceled && url) note("request", `${p.errorText} ${url}`);
    } else if (d.method === "Page.javascriptDialogOpening") {
      note("dialog", p.message);
      void send("Page.handleJavaScriptDialog", { accept: true });
    }
    for (const h of handlers) h(d);
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Network.enable");
  await send("Log.enable");
  await send("DOM.enable");

  /** Runs in the page. Awaits promises; the value comes back by value. */
  tab.eval = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  tab.settle = async () => {
    for (let quiet = 0, i = 0; quiet < 3 && i < 100; i++) {
      await sleep(60);
      quiet = inflight.size ? 0 : quiet + 1;
    }
  };
  tab.waitFor = async (expression, what, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) {
      try { if (await tab.eval(expression)) return; } catch { /* mid-reload */ }
    }
    throw new Fail(what, "it did not happen within " + ms / 1000 + " s", expression);
  };
  tab.variant = async (name) => {
    const [width, theme] = name.split("-");
    await send("Emulation.setDeviceMetricsOverride", { width: +width, height: +width < 600 ? 844 : 900, deviceScaleFactor: 1, mobile: +width < 600 });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
    await sleep(120);
  };
  tab.go = async (url) => {
    inflight.clear(); // a page left with a live stream open reports no end for it, and settle() would wait it out every time
    await send("Page.navigate", { url });
    await tab.waitFor("document.readyState === 'complete'", "the page to load");
    await tab.settle();
  };
  /** A real mouse press at the middle of the element, so pointerdown and outside-click handlers run as for a person. */
  tab.click = async (selector, at) => {
    const box = await tab.eval(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;
      e.scrollIntoView({block:"nearest",inline:"nearest"});const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x,y:r.y,w:r.width,h:r.height}:null})()`);
    if (!box) throw new Fail(`something to click at ${selector}`, "nothing visible there", selector);
    await tab.clickAt(box.x + box.w * (at?.[0] ?? 0.5), box.y + box.h * (at?.[1] ?? 0.5));
  };
  tab.clickAt = async (x, y) => {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    await tab.settle();
  };
  /** Files dragged in from outside the browser and dropped at (x, y). */
  tab.drop = async (files, x, y) => {
    const data = { items: [], files, dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"]) await send("Input.dispatchDragEvent", { type, x, y, data });
    await tab.settle();
  };
  tab.type = async (text) => { await send("Input.insertText", { text }); await tab.settle(); };
  tab.key = async (key) => {
    const code = { Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38, Tab: 9 }[key] ?? key.toUpperCase().charCodeAt(0);
    const text = key === "Enter" ? "\r" : key.length === 1 ? key : undefined;
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode: code, text });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode: code });
    await tab.settle();
  };
  tab.png = async () => Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64");
  tab.save = async (file) => writeFileSync(file, await tab.png());
  return tab;
}

/**
 * The checks every state gets, whatever the step was about. Returns [{check, found}].
 * Cards and rows must hold their own content; a text cut on purpose (ellipsis, line clamp) is not overflow.
 */
export const GENERAL = `(() => {
  const out = [], vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const name = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.classList.length ? "." + [...e.classList].join(".") : "");
  const bad = document.body.innerText.match(/\\b(undefined|NaN|null|Invalid Date)\\b|\\[object Object\\]|\\{\\{[^}]*\\}\\}/);
  if (bad) out.push({ check: "gen-placeholder", found: "the text " + bad[0] });
  const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (wide > 1) {
    const far = [...document.querySelectorAll("body *")].filter((e) => vis(e) && !e.closest("svg") && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1);
    const deepest = far.filter((e) => !far.some((o) => o !== e && e.contains(o)))[0];
    deepest?.scrollIntoView({ block: "center", inline: "end" }); // so that the picture shows it
    out.push({ check: "gen-overflow", found: "the page scrolls sideways by " + wide + " px" + (deepest ? " (" + name(deepest.parentElement) + " > " + name(deepest) + ")" : "") });
  }
  for (const box of document.querySelectorAll(".dc, .row, .need, .drawer.open, .modal, .kmenu:not([hidden]), .toast.on")) {
    if (!vis(box)) continue;
    const b = box.getBoundingClientRect();
    for (const e of box.querySelectorAll("*")) {
      if (!vis(e) || e.closest("svg") !== null && e.tagName !== "svg" || e.matches(".drawer-edge")) continue; // the resize handle straddles the edge on purpose
      let clipped = false;
      for (let p = e.parentElement; p && p !== box; p = p.parentElement) if (getComputedStyle(p).overflowX !== "visible") { clipped = true; break; }
      const r = e.getBoundingClientRect();
      if (!clipped && (r.right > b.right + 1 || r.left < b.left - 1)) { out.push({ check: "gen-overflow", found: name(e) + " sticks out of " + name(box) }); break; }
    }
  }
  // A small badge reads as one thing: one line, and no word cut in two.
  const lineCount = (rects) => rects.sort((a, b) => a.top - b.top).filter((r, i, all) => !i || r.top - all[i - 1].top > r.height / 2).length;
  for (const badge of document.querySelectorAll(".tag, .kbg, .feat, .src, .proj, .chip, .st")) {
    if (!vis(badge)) continue;
    const texts = document.createTreeWalker(badge, NodeFilter.SHOW_TEXT), rects = [], range = document.createRange();
    let cut = "";
    for (let node; (node = texts.nextNode()); ) for (const word of node.data.matchAll(/\\S+/g)) {
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      const of = [...range.getClientRects()].filter((r) => r.width > 0);
      if (lineCount([...of]) > 1) cut ||= word[0];
      rects.push(...of);
    }
    if (lineCount(rects) > 1) { badge.scrollIntoView({ block: "center" }); out.push({ check: "gen-wrap", found: name(badge) + ' "' + badge.innerText.trim().replace(/\\s+/g, " ") + '"' + (cut ? " breaks inside the word " + cut : " wraps onto a second line") }); break; }
  }
  for (const e of document.querySelectorAll(".facts dd, .need .n, .need .l, .row .t, .dc .t, td, .kbg, .proj, #totals"))
    // The read-only tables of Settings leave their first column empty where there is nothing to number.
    if (!e.matches(".ro td:first-child:empty") && vis(e.parentElement) && !e.innerText.trim() && !e.querySelector("[data-ph]")) { out.push({ check: "gen-blank", found: "an empty " + name(e) }); break; }
  return out;
})()`;

#!/usr/bin/env node
// One command for the live check: doctor, selftest, run, note, stats. Plan and checks: tools/live-check/README.md.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHROME, Fail, GENERAL, sleep, startChrome } from "./browser.mjs";
import { addTake, emptyData, folderBytes, readJson, saveRun, stats, TEMPLATE_MARK, writePage } from "./report.mjs";
import * as steps from "../../packages/workspace-catalog/live-check/documents.mjs";

const TOOL_VERSION = "2";
const TOOL = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(TOOL, "../..");
const RUNS = path.join(TOOL, "runs.jsonl");
const SELFTEST = path.join(TOOL, ".selftest.json");
const TEMPLATE = path.join(TOOL, "review.html");
const SKILL_TEMPLATE = path.join(REPO, "plugin/skills/live-check/templates/review.html");
const GENERAL_CHECKS = {
  "gen-errors": "No script error or console error in any state",
  "gen-requests": "No failed request and none leaving the machine",
  "gen-placeholder": "No placeholder text",
  "gen-overflow": "Nothing overflows the page, a card or a row",
  "gen-blank": "No blank cell",
  "gen-wrap": "No badge or chip wraps or breaks inside a word",
};
const USAGE = `usage: node tools/live-check/run.mjs <doctor [--setup] | selftest | run [--only <id>] [--plant <name>] | note <field>=<value>... | stats>
  run:  --out <run folder>   --proto <prototype page .html>   --no-judge   --pr <n>   --task <id>`;

const args = process.argv.slice(2);
const command = args.shift();
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const has = (name) => args.includes(name);
const outDir = () => path.resolve(flag("--out") ?? path.join(TOOL, "runs", `${new Date().toISOString().slice(0, 10)}-documents-page`));
const version = (file) => (fs.existsSync(file) ? (TEMPLATE_MARK.exec(fs.readFileSync(file, "utf8"))?.[1] ?? "none") : "missing");

// ---------------------------------------------------------------- doctor

function newest(dir) {
  let t = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name !== "__tests__") t = Math.max(t, e.isDirectory() ? newest(p) : fs.statSync(p).mtimeMs);
  }
  return t;
}

/** Read-only. Returns what blocks a run, one line each. */
function doctor() {
  const blocks = [];
  if (+process.versions.node.split(".")[0] < 22) blocks.push(`Node 22 or newer is needed, this is ${process.versions.node}`);
  if (!fs.existsSync(CHROME)) blocks.push(`no Chrome at ${CHROME}; set CHROME=<path>`);
  for (const p of ["shared", "workspace-catalog", "web"]) {
    const dist = path.join(REPO, "packages", p, "dist");
    if (!fs.existsSync(dist)) blocks.push(`packages/${p} is not built: pnpm build`);
    else if (newest(path.join(REPO, "packages", p, "src")) > newest(dist)) blocks.push(`packages/${p}/src is newer than its build: pnpm build`);
  }
  return blocks;
}

function setupRows(blocks) {
  const self = readJson(SELFTEST, null);
  return [
    ["Tool folder", fs.existsSync(path.join(TOOL, "README.md")), "tools/live-check/README.md; steps in packages/workspace-catalog/live-check/"],
    ["One command", blocks.length === 0, blocks[0] ?? "doctor reports nothing blocking"],
    ["Can fail", self?.ok === true && self.tool_version === TOOL_VERSION, self ? `selftest ${self.ok ? "passed" : "failed"} ${self.at}` : "selftest has not run"],
    ["Review page", version(TEMPLATE) === version(SKILL_TEMPLATE), `template ${version(TEMPLATE)}, skill ${version(SKILL_TEMPLATE)}`],
    ["Numbers", !fs.existsSync(RUNS) || Boolean(fs.statSync(RUNS).mode & 0o200), "tools/live-check/runs.jsonl"],
    ["Layers", fs.existsSync(path.join(REPO, "packages/workspace-catalog/live-check/documents.mjs")), "one layer: the web server with the Documents panel"],
  ];
}

// ---------------------------------------------------------------- the guarded process

/**
 * The server and the panel's actions run in this process, so it is started again under Node's permission rules:
 * it may write only inside its temp folder, the run folder and this tool's folder.
 */
async function guard() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sq-live-")));
  const run = outDir();
  fs.mkdirSync(path.join(run, "shots"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "home"), { recursive: true });
  const flags = [process.allowedNodeEnvironmentFlags.has("--permission") ? "--permission" : "--experimental-permission",
    "--allow-fs-read=*", "--allow-child-process", "--no-warnings",
    ...[tmp, run, TOOL].map((d) => `--allow-fs-write=${d}${path.sep}`), `--allow-fs-write=${run}`];
  const env = {
    ...process.env, LIVE_CHECK_TMP: tmp, LIVE_CHECK_REAL_HOME: os.homedir(),
    HOME: path.join(tmp, "home"), SQUADRANT_WORKSPACE_DIR: path.join(tmp, "workspace"), SQUADRANT_CONFIG: path.join(tmp, "config.json"),
  };
  const child = spawn(process.execPath, [...flags, fileURLToPath(import.meta.url), command, ...args], { stdio: "inherit", env });
  const code = await new Promise((r) => child.on("exit", (c) => r(c ?? 1)));
  await sleep(500); // Chrome's helpers can still be writing for a moment
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.log(`left behind: ${tmp} (${e.code})`); }
  process.exit(code);
}

// ---------------------------------------------------------------- the product and the page

async function start() {
  const tmp = process.env.LIVE_CHECK_TMP;
  const world = await steps.createWorld(tmp, REPO);
  const { startWebServer } = await import(path.join(REPO, "packages/web/dist/web-server.js"));
  const state = { plant: null };
  const panel = { ...world.panel, page: () => (state.plant ? world.panel.page().replace(state.plant.from, () => state.plant.to) : world.panel.page()) };
  const options = (port, probeCmuxBin = async () => true) => ({
    port, intervalMs: 60_000, sockPath: path.join(tmp, "no.sock"), panels: [panel], prioritiesPath: path.join(tmp, "priorities.md"),
    logPath: path.join(tmp, "daemon.log"),
    runners: { probeCmuxBin, probeOnPath: async () => true, pathExists: () => true, loadConfig: () => { throw new Error("none"); }, loadSessionsHashes: () => [] },
  });
  const server = await startWebServer(options(0));
  /** A second server whose first reading takes `slowMs`, for what a person sees right after a start. */
  const serve = async (slowMs) => {
    const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
    const started = startWebServer({ ...options(port, async () => { await sleep(slowMs); return true; }), probeTimeoutMs: slowMs * 2 });
    const url = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 50 && !(await fetch(url).catch(() => null)); i++) await sleep(100);
    // Chrome can open a connection it never uses, and Node's close() then waits for it for ever: do not wait long.
    return { url, close: async () => Promise.race([(await started).close(), sleep(3000)]) };
  };
  const chrome = await startChrome(tmp);
  const tab = chrome.tab;
  tab.own = `http://127.0.0.1:${server.port}`;
  const open = async (variant = steps.WIDE) => {
    await tab.variant(variant);
    await tab.go("about:blank");
    await tab.send("Storage.clearDataForOrigin", { origin: tab.own, storageTypes: "all" });
    tab.log = [];
    await tab.go(`${tab.own}/panel/workspace/`);
    await tab.waitFor("document.querySelector('#main')?.children.length > 0", "the Documents page");
  };
  const plant = (p) => {
    if (p && !world.panel.page().includes(p.from)) throw new Error(`the planted fault no longer finds its place: ${p.check}`);
    state.plant = p;
  };
  return { tmp, world, tab, open, plant, serve, close: async () => { await chrome.close(); await Promise.race([server.close(), sleep(3000)]); } };
}

/** What the general checks see in the page as it is now. */
async function sweep(tab, where, into) {
  const found = await tab.eval(GENERAL);
  for (const e of tab.log.splice(0)) {
    if (e.kind === "error") found.push({ check: "gen-errors", found: e.text.split("\n")[0] });
    else if (e.kind === "request" || e.kind === "outside") found.push({ check: "gen-requests", found: `${e.kind}: ${e.text}` });
  }
  for (const f of found) (into[f.check] ??= []).push(`${where}: ${f.found}`);
}

/** One check from a clean page. Returns its result; a broken tool step is "unsure", never a FAIL of the page. */
async function runCheck(ctx, check, takeId, out, general, counters) {
  const { world, tab, open, serve } = ctx;
  const started = Date.now();
  const result = { id: check.id, area: check.area, kind: "measured", title: check.title, ...(check.eyes ? { eyes: true } : {}) };
  const snap = async (label) => {
    const name = `${label ?? check.id}-${takeId}`;
    for (const v of steps.VARIANTS) {
      await tab.variant(v);
      await sweep(tab, `${check.id} ${v}`, general); // first: it scrolls an overflow into the picture
      if (check.frame) await tab.eval(check.frame); // what the picture must show, placed again at every width
      await tab.save(path.join(out, "shots", `${name}-${v}.png`));
      counters.shots++;
    }
    await tab.variant(steps.WIDE);
    result.shot = name;
  };
  if (process.env.LIVE_CHECK_TRACE) process.stderr.write(`> ${check.id}\n`);
  for (let attempt = 1; ; attempt++) {
    try {
      if (check.mutates) world.reset();
      tab.debug = { console: [], network: [] };
      if (!check.once) await open();
      result.text = await check.run({ tab, world, open, serve, snap: ctx.noShots ? async () => {} : snap });
      result.status = "pass";
    } catch (e) {
      if (e instanceof Fail) {
        result.status = "fail";
        result.fail = { ...e.fail, repeat: `node tools/live-check/run.mjs run --only ${check.id}` };
        result.text = e.message;
      } else if (attempt === 1) {
        counters.reruns++;
        continue;
      } else {
        counters.toolFailures++;
        result.status = "unsure";
        result.text = `the step broke, not judged: ${e.message.split("\n")[0]}`;
      }
    }
    break;
  }
  if (!check.once) {
    if (result.status === "fail") {
      if (!result.shot && !ctx.noShots) await snap(check.id).catch(() => {});
    }
    await sweep(tab, check.id, general);
  }
  // The server runs in this process and keeps no log, so that one stays empty.
  result.debug = { ...tab.debug, server: [], steps: [`node tools/live-check/run.mjs run --only ${check.id}`] };
  tab.debug = { console: [], network: [] }; // what comes after belongs to no check
  if (check.mutates) world.reset();
  result.secs = (Date.now() - started) / 1000;
  return result;
}

function generalResults(general, states, results) {
  return Object.entries(GENERAL_CHECKS).map(([id, title]) => {
    const found = [...new Set(general[id] ?? [])];
    const r = { id, area: "general", kind: "measured", title, status: found.length ? "fail" : "pass", secs: 0,
      text: found.length ? found.slice(0, 5).join("; ") + (found.length > 5 ? `; and ${found.length - 5} more` : "") : `Clean across ${states} checks and their pictures.` };
    if (found.length) {
      const where = found[0].split(":")[0];
      r.fail = { expected: "none", found: found[0], where, repeat: "node tools/live-check/run.mjs run" };
      // The picture of the first state it was seen in, opened at the widths and themes that show it.
      const check = where.split(" ")[0], shot = results.find((x) => x.id === check)?.shot;
      const bad = steps.VARIANTS.filter((v) => found.some((f) => f.startsWith(`${check} ${v}:`)));
      if (shot && bad.length) Object.assign(r, { shot, status_by_variant: Object.fromEntries(bad.map((v) => [v, "fail"])) });
    }
    return r;
  });
}

// ---------------------------------------------------------------- judged pairs

/** A small separate session on a cheap model: one picture, one question. */
function ask(picture, cwd) {
  const prompt = `Read the picture ${picture}. Its LEFT half is a design prototype, its RIGHT half is the built page. The two hold different made-up documents and counts: ignore the data. One question: does the built page show the same parts, in the same layout and visual style, as the prototype? Answer with exactly one line: PASS, FAIL or UNSURE, then " - ", then the differences a person would notice (or why unsure), in under 60 words. These differences are already decided and are not a FAIL: ${steps.ACCEPTED.join(" ")}`;
  const env = { ...process.env, HOME: process.env.LIVE_CHECK_REAL_HOME };
  for (const k of Object.keys(env)) if (/^(SQUADRANT|CMUX|CLAUDE_CODE|CLAUDECODE|LIVE_CHECK)/.test(k)) delete env[k];
  return new Promise((resolve) => {
    const p = spawn("claude", ["-p", "--model", "haiku", "--output-format", "json", "--setting-sources", "", "--strict-mcp-config", "--allowedTools", "Read"], { cwd, env });
    let out = "";
    const timer = setTimeout(() => p.kill(), 120_000);
    p.stdout.on("data", (d) => (out += d));
    p.on("error", (e) => resolve({ verdict: "unsure", text: `no judge: ${e.message}`, tokens: null }));
    p.on("close", () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out);
        const line = String(r.result).trim().split("\n").find((l) => /^(PASS|FAIL|UNSURE)/.test(l)) ?? `UNSURE - ${String(r.result).slice(0, 200)}`;
        const u = r.usage ?? {};
        resolve({ verdict: line.split(/\W/)[0].toLowerCase(), text: line, tokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) });
      } catch {
        resolve({ verdict: "unsure", text: "the judge gave no answer", tokens: null });
      }
    });
    p.stdin.end(prompt);
  });
}

/** How the prototype's own page is brought to each state. It is a whole dashboard with the Documents page in a frame. */
async function protoState(tab, proto, variant, state, size) {
  await tab.variant(variant);
  await size();
  await tab.go("about:blank");
  await tab.go(pathToFileURL(proto).href);
  await sleep(600);
  await tab.eval(steps.PROTO_STATE[state]);
  await sleep(600);
}

async function pairs(ctx, proto, takeId, out, counters, judge) {
  const results = [];
  for (const pair of steps.PAIRS) {
    const started = Date.now();
    const result = { id: pair.id, area: "pairs", kind: "judged", title: pair.title, pair: true, eyes: true };
    try {
      for (const v of steps.VARIANTS) {
        ctx.world.reset();
        await ctx.open(v);
        const width = +v.split("-")[0];
        // A desktop pair is taller than a screen, so that the whole side column is in it: a part that is only further down is not a missing part.
        const tall = () => (width < 600 ? null : ctx.tab.send("Emulation.setDeviceMetricsOverride", { width, height: 1500, deviceScaleFactor: 1, mobile: false }));
        await tall();
        await pair.built(ctx);
        await sleep(300);
        const built = (await ctx.tab.png()).toString("base64");
        await protoState(ctx.tab, proto, v, pair.proto, tall);
        const design = (await ctx.tab.png()).toString("base64");
        ctx.tab.log = [];
        await ctx.tab.send("Emulation.setDeviceMetricsOverride", { width: width * 2 + 8, height: width < 600 ? 844 : 1500, deviceScaleFactor: 1, mobile: false });
        await ctx.tab.go("about:blank");
        await ctx.tab.eval(`(async()=>{document.body.style="margin:0;display:flex;gap:8px;background:#e11d48";for(const src of ["${design}","${built}"]){const i=new Image();i.src="data:image/png;base64,"+src;await i.decode();document.body.appendChild(i)}})()`);
        await ctx.tab.save(path.join(out, "shots", `${pair.id}-${takeId}-${v}.png`));
        counters.shots++;
      }
      result.shot = `${pair.id}-${takeId}`;
      if (process.env.LIVE_CHECK_TRACE) process.stderr.write(`> judge ${pair.id} ${Math.round((Date.now() - started) / 1000)}s\n`);
      if (judge) {
        const a = await ask(path.join(out, "shots", `${result.shot}-${steps.WIDE}.png`), path.join(out, "shots"));
        result.status = a.verdict === "pass" ? "pass" : a.verdict === "fail" ? "fail" : "unsure";
        result.text = `Judged at 1440 light only. ${a.text}`;
        if (a.tokens !== null) counters.judgeTokens = (counters.judgeTokens ?? 0) + a.tokens;
      } else {
        result.status = "unsure";
        result.text = "Pictures taken; not judged.";
      }
    } catch (e) {
      counters.toolFailures++;
      result.status = "unsure";
      result.text = `the pair could not be made: ${e.message.split("\n")[0]}`;
    }
    result.secs = (Date.now() - started) / 1000;
    results.push(result);
  }
  return results;
}

/** The questions only a person can answer, each with the pictures this take made for it. */
function asks(results) {
  return steps.ASKS.flatMap((a) => {
    const [shot, ...more] = a.pictures.map((id) => results.find((r) => r.id === id)?.shot).filter(Boolean);
    return shot ? [{ id: a.id, area: "you", kind: "person", title: a.title, status: "ask", text: a.text, secs: 0, shot, more, ...(a.show ? { show: a.show } : {}) }] : [];
  });
}

// ---------------------------------------------------------------- commands

async function run() {
  const blocks = doctor();
  if (blocks.length) { console.log(blocks.join("\n")); return 1; }
  const only = flag("--only"), plantName = flag("--plant");
  const checks = steps.CHECKS.filter((c) => !only || c.id === only);
  const proto = flag("--proto") && path.resolve(flag("--proto"));
  const out = outDir();
  const secs = { doctor: null, setup: null, checks: null, report: null, cleanup: null };
  let mark = Date.now();
  const phase = (name) => { secs[name] = Math.round((Date.now() - mark) / 100) / 10; mark = Date.now(); };
  const startedAt = new Date();
  phase("doctor");
  const ctx = await start();
  phase("setup");

  // --only and --plant repeat a step while working on it: printed, not recorded as a take.
  const trial = Boolean(only || plantName);
  const data = readJson(path.join(out, "data.json"), emptyData(steps.title, steps.VARIANTS, steps.AREAS));
  const takeId = `t${data.takes.length + 1}`;
  const general = {}, counters = { shots: 0, reruns: 0, toolFailures: 0, judgeTokens: null };
  const results = [];
  let planted = 0, caught = 0;
  try {
    if (plantName) ctx.plant(steps.PLANTS[plantName] ?? (() => { throw new Error(`no planted fault called ${plantName}`); })());
    ctx.noShots = trial;
    for (const c of checks) results.push(await runCheck(ctx, c, takeId, out, general, counters));
    if (!trial) {
      if (proto) results.push(...(await pairs(ctx, proto, takeId, out, counters, !has("--no-judge"))));
      // Proof that this take's steps can fail: one known fault in the served page must turn its check FAIL.
      const fault = steps.PLANTS["outside-click"];
      ctx.world.reset();
      ctx.plant(fault);
      ctx.noShots = true;
      const r = await runCheck(ctx, steps.CHECKS.find((c) => c.id === fault.check), takeId, out, {}, { ...counters });
      ctx.plant(null);
      planted = 1;
      caught = r.status === "fail" ? 1 : 0;
      const target = results.find((x) => x.id === fault.check);
      if (caught && target) target.planted = true;
    }
  } finally {
    phase("checks");
    await ctx.close();
    phase("cleanup");
  }
  if (!results.length) { console.log("FAIL zero checks ran"); return 1; }

  if (!only) results.unshift(...generalResults(general, checks.length, results));
  if (!trial) results.unshift(...asks(results));
  if (trial) {
    for (const r of results) console.log(`${r.status.toUpperCase()} ${r.id}: ${r.text}`);
    return results.some((r) => r.status !== "pass") ? 1 : 0;
  }

  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO }).toString().trim() +
    (execFileSync("git", ["status", "--porcelain", "--", "packages/*/src/*"], { cwd: REPO }).toString().trim() ? "+" : "");
  const take = { id: takeId, name: `Take ${data.takes.length + 1}`, at: startedAt.toISOString().slice(0, 16).replace("T", " ") + " UTC", sha,
    // The commit the page under test was built from: the last one that changed a package's source.
    page: execFileSync("git", ["log", "-1", "--no-merges", "--format=%h", "--", "packages/*/src/*"], { cwd: REPO }).toString().trim() };
  Object.assign(data, { areas: steps.AREAS, variants: steps.VARIANTS }); // a later take can have areas the first did not
  addTake(data, take, results);
  data.deferred.push(...steps.DEFERRED.map((text) => ({ take: takeId, text })), ...(proto ? [] : [{ take: takeId, text: "Prototype pairs: no --proto was given" }]));
  data.not_covered = steps.NOT_COVERED;
  if (flag("--pr")) data.report.pr = flag("--pr");

  const statuses = data.checks.map((c) => c.runs.find((r) => r.take === takeId)).filter(Boolean);
  const n = (s) => statuses.filter((r) => r.status === s).length;
  const deferred = data.deferred.filter((d) => d.take === takeId).length;
  const metrics = {
    run: path.basename(out), take: takeId, tool_version: TOOL_VERSION, sha, pr: flag("--pr") ?? null, task: flag("--task") ?? null,
    started_at: startedAt.toISOString(), ended_at: null, phase_secs: secs,
    slowest: results.filter((r) => r.kind !== "person").sort((a, b) => b.secs - a.secs).slice(0, 3).map((r) => ({ id: r.id, secs: Math.round(r.secs * 10) / 10 })),
    results: { pass: n("pass"), fail: n("fail"), fixed: n("fixed"), unsure: n("unsure"), deferred, by_hand: n("ask"),
      measured: results.filter((r) => r.kind === "measured").length, judged: results.filter((r) => r.kind === "judged").length },
    findings_reported: data.findings.filter((f) => !f.fixed).length, defects_confirmed: null, false_fails: null, escaped: null,
    planted, planted_caught: caught, tool_failures: counters.toolFailures, reruns: counters.reruns, kit_fixes: null, handed_to_person: n("ask"),
    printed_chars: null, files_opened_chars: null, shots_opened: null, shots_taken: counters.shots, judge_tokens: counters.judgeTokens, tokens: null, run_dir_bytes: null,
  };
  const lines = statuses.length ? data.checks.flatMap((c) => c.runs.filter((r) => r.take === takeId && (r.status === "fail" || r.status === "unsure"))
    .map((r) => `${r.status.toUpperCase()} ${c.id}: ${r.text.length > 160 ? r.text.slice(0, 160) + "…" : r.text}`)) : [];
  if (!caught) lines.push("FAIL the planted fault was not caught: the checks cannot be trusted");
  lines.push(`${take.name} ${sha}: ${n("pass")} pass, ${n("fail")} fail, ${n("fixed")} fixed, ${n("unsure")} unsure, ${deferred} deferred, ${n("ask")} for a person; planted ${caught}/${planted}`);
  lines.push(`run folder: ${out}`);
  const digest = lines.join("\n");
  metrics.printed_chars = digest.length + 1;
  metrics.ended_at = new Date().toISOString();
  data.takes.at(-1).metrics = metrics;
  writePage(out, TEMPLATE, data);
  phase("report");
  metrics.run_dir_bytes = folderBytes(out);
  const left = writePage(out, TEMPLATE, data);
  fs.writeFileSync(path.join(out, "metrics.json"), JSON.stringify(metrics, null, 1));
  saveRun(RUNS, metrics);
  console.log(digest);
  if (left) console.log(`${left} pictures of older takes are not inside review.html, which would be too large for the board: they show only when it is opened from its folder. Start a new run folder.`);
  return n("fail") || !caught || !statuses.length ? 1 : 0;
}

/** Plants a fault for every general check and for two steps, and fails unless each is caught. */
async function selftest() {
  const ctx = await start();
  const failed = [];
  const say = (name, caught) => { console.log(`${caught ? "ok  " : "FAIL"} ${name}`); if (!caught) failed.push(name); };
  const inject = {
    "gen-errors": "setTimeout(()=>{throw new Error('planted')},0)",
    "gen-requests": "fetch('no-such-thing')",
    "gen-placeholder": "document.querySelector('#totals').textContent='undefined documents'",
    "gen-overflow": "document.querySelector('#main .dc .bd').insertAdjacentHTML('beforeend','<div style=\"width:900px\">wide</div>');document.querySelector('#main .dc').style.overflow='visible'",
    "gen-blank": "document.querySelector('#main .dc .t').textContent=''",
    "gen-wrap": "document.querySelector('#main .dc .kbg').style.cssText+=';width:34px;white-space:normal;overflow-wrap:anywhere'",
    "outside": "fetch('https://example.invalid/x').catch(()=>{})",
  };
  try {
    for (const [id, js] of Object.entries(inject)) {
      const general = {};
      await ctx.open();
      await sweep(ctx.tab, "before", general);
      const clean = !Object.keys(general).length;
      await ctx.tab.eval(js);
      await sleep(400);
      await sweep(ctx.tab, "after", general);
      // A request to another machine is refused by the page's own policy before it is sent: the browser logs an error.
      const caught = id === "outside" ? Boolean(general["gen-requests"] ?? general["gen-errors"]) : Boolean(general[id]);
      say(id === "outside" ? "a request leaving the machine is caught" : `${id} catches its planted fault`, clean && caught);
    }
    for (const [name, fault] of Object.entries(steps.PLANTS)) {
      ctx.noShots = true;
      const check = steps.CHECKS.find((c) => c.id === fault.check);
      ctx.plant(null);
      const before = await runCheck(ctx, check, "self", ctx.tmp, {}, { shots: 0, reruns: 0, toolFailures: 0 });
      ctx.plant(fault);
      const after = await runCheck(ctx, check, "self", ctx.tmp, {}, { shots: 0, reruns: 0, toolFailures: 0 });
      ctx.plant(null);
      say(`${fault.check} passes clean and fails with "${name}" planted`, before.status === "pass" && after.status === "fail");
    }
  } finally {
    await ctx.close();
  }
  fs.writeFileSync(SELFTEST, JSON.stringify({ ok: !failed.length, at: new Date().toISOString().slice(0, 16), tool_version: TOOL_VERSION }));
  console.log(failed.length ? `selftest: ${failed.length} failed` : "selftest: every check caught its fault");
  return failed.length ? 1 : 0;
}

function note() {
  const out = outDir();
  const file = path.join(out, "metrics.json");
  const metrics = readJson(file, null);
  const data = readJson(path.join(out, "data.json"), null);
  if (!metrics || !data) { console.log(`no take in ${out}; pass --out <run folder>`); return 1; }
  const set = args.filter((a, i) => a.includes("=") && args[i - 1] !== "--out");
  for (const a of set) {
    const [key, value] = a.split("=");
    if (!(key in metrics)) { console.log(`no field called ${key}`); return 1; }
    metrics[key] = value === "null" ? null : Number.isNaN(Number(value)) ? value : Number(value);
  }
  data.takes.at(-1).metrics = metrics;
  fs.writeFileSync(file, JSON.stringify(metrics, null, 1));
  writePage(out, TEMPLATE, data);
  saveRun(RUNS, metrics);
  console.log(`noted ${set.join(", ")} on ${metrics.run}/${metrics.take}`);
  return 0;
}

let code = 0;
if (command === "doctor") {
  const blocks = doctor();
  if (has("--setup")) for (const [row, yes, why] of setupRows(blocks)) console.log(`${yes ? "yes" : "NO "} ${row}: ${why}`);
  else console.log(blocks.join("\n") || "nothing blocks a run");
  code = blocks.length ? 1 : 0;
} else if (command === "stats") console.log(stats(RUNS));
else if (command === "note") code = note();
else if (command === "run" || command === "selftest") {
  if (!process.env.LIVE_CHECK_TMP) await guard();
  code = await (command === "run" ? run() : selftest());
} else { console.log(USAGE); code = 1; }
process.exit(code);

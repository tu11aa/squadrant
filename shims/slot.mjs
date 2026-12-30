#!/usr/bin/env node
// Test slots: heavy commands (test runs, builds) of all sessions wait for one of
// a few slots instead of starting together and filling the CPU (#570, t103).
//
//   node slot.mjs -- <command> [args...]                 take a slot, run, free it
//   node slot.mjs --shim <tool> -- <real tool> [args...]  the same, called by `_shim`
//   node slot.mjs --check <tool> [args...]                exit 10: this is heavy
//   node slot.mjs --open-packages [pnpm args...]          exit 10: nobody chose how many packages run at once
//
// State: one file per slot and one per waiting command in <state>/heavy-slots.
// `squadrant slots` and the dashboard read the same files
// (packages/shared/src/lib/heavy-slots.ts), so change both together.
//
// Plain Node with nothing to install or build: `npm test` of this repo runs it
// before any build, and it is copied to ~/.config/squadrant/shims/ as it is.
// When something in here breaks, the command runs without a slot: a test run
// must never fail because of the queue.
//
// Env: SQUADRANT_SLOT       set inside a run that has a slot: no second one
//      SQUADRANT_SLOT_WAIT  seconds to wait before giving up with exit code 75;
//                           0 = no limit (default: 90 through the shim, else 0)
//      SQUADRANT_HEAVY_MAX  number of slots, over the setting
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HEAVY = 10; // exit code of --check
export const BUSY = 75; // EX_TEMPFAIL: "try again later"
export const DEFAULT_COMMANDS = ["test", "build", "typecheck", "lint", "vitest", "tsc"];
/** Who waited this long goes next, whatever its level. */
export const OVERDUE_MS = 10 * 60_000;
/** A waiting command renews its file on every look; older than this, it is gone or paused. */
const WAIT_STALE_MS = 15_000;
const RECLAIM_STALE_MS = 10_000;
const SHIM_WAIT_S = 90;
const POLL_MS = Number(process.env.SQUADRANT_SLOT_POLL_MS) || 500;
const SAY_EVERY_MS = 30_000;
const LEVEL = { high: 0, normal: 1, low: 2 };

// ---- settings ----

const defaultConfig = () => join(homedir(), ".config", "squadrant", "config.json");
const isolatedDir = () => {
  const cfg = process.env.SQUADRANT_CONFIG;
  return cfg && resolve(cfg) !== defaultConfig() ? dirname(resolve(cfg)) : null;
};

/** The same folder as `heavySlotsDir()` in packages/shared. */
export function slotsDir() {
  const env = process.env;
  const isolated = isolatedDir();
  const root = env.SQUADRANT_STATE_DIR || (isolated ? join(isolated, "state") : join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "squadrant"));
  return join(root, "heavy-slots");
}

const count = (v, fallback) => (Number.isInteger(v) && v > 0 ? v : fallback);

/** `defaults.heavy` of the config; a missing or unreadable one gives the defaults. */
export function readSettings() {
  let heavy, projects;
  try {
    const config = JSON.parse(readFileSync(process.env.SQUADRANT_CONFIG || defaultConfig(), "utf8"));
    heavy = config.defaults?.heavy;
    projects = config.projects;
  } catch {
    // harmless: without a config the defaults hold; the CLI reports a broken config
  }
  heavy ??= {};
  return {
    mode: heavy.mode === "off" ? "off" : "on",
    slots: count(Number.parseInt(process.env.SQUADRANT_HEAVY_MAX, 10), count(heavy.slots, 2)),
    workers: count(heavy.workers, 4),
    commands: Array.isArray(heavy.commands) ? heavy.commands : DEFAULT_COMMANDS,
    // The level of a project that was removed would keep a slot free for nobody.
    priority: Object.fromEntries(Object.entries(heavy.priority ?? {}).filter(([p, l]) => l in LEVEL && l !== "normal" && projects && Object.hasOwn(projects, p))),
  };
}

// ---- which commands are heavy ----

// Options that take the next argument, so that its value is not read as the command.
const VALUE_FLAGS = new Set(["--filter", "-F", "--filter-prod", "-C", "--dir", "--prefix", "--workspace", "--workspace-concurrency", "--reporter", "--loglevel", "--cwd", "--package", "-p", "--config"]);
// Words before the script or tool that is really run.
const THROUGH = new Set(["run", "run-script", "exec", "x", "dlx", "recursive", "multi", "m", "workspaces", "foreach"]);
// The package manager's own work: what follows is a package name, not a command.
const OWN_WORK = new Set("add install i ci remove rm uninstall un update up upgrade why list ls ll view info show publish pack link ln unlink create init config c get set store audit outdated patch patch-commit deploy import env root bin cache docs repo bugs search help prune rebuild rb dedupe approve-builds doctor explain fund version login logout whoami owner team token access dist-tag fetch setup self-update licenses completion".split(" "));
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?(:\d+)?$/;
const INFO_FLAG = /^(--help|-h|--version|-v)$/;
const WATCH_FLAG = /^(--watch(=true)?|-w|--ui|--init|--showConfig)$/;
// Options without a value. After any other one the next argument may be its value (`--exclude a.test.ts`).
const PLAIN_FLAG = /^(--run|--coverage|--update|-u|--silent|--passWithNoTests|--globals|--no-.+|--.+=.*|--)$/;

/** The script or tool a command line really runs, and what comes after it. */
function target(tool, args) {
  if (tool === "vitest" || tool === "tsc") return { word: tool, rest: args, at: -1, recursive: false };
  let recursive = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-r" || a === "--recursive" || a === "recursive" || a === "workspaces" || a === "--workspaces") recursive = true;
    if (VALUE_FLAGS.has(a) || (a === "-w" && tool === "npm")) i++;
    else if (tool === "yarn" && a === "workspace") i++;
    else if (a.startsWith("-") || (tool !== "npx" && THROUGH.has(a))) continue;
    else return { word: a, rest: args.slice(i + 1), at: i, recursive };
  }
  return null;
}

/** npm keeps the options before a `--` for itself: there `-w` is a workspace, and `--watch` never reaches the script. */
const isLightFlag = (tool, rest) => {
  const own = tool === "npm" ? (rest.includes("--") ? rest.indexOf("--") : rest.length) : 0;
  return rest.some((a, i) => INFO_FLAG.test(a) || (i >= own && WATCH_FLAG.test(a)));
};

/** Only one to three test files are named, and nothing else that could match more. */
function namesFewFiles(rest, listed) {
  const words = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("-")) words.push(rest[i]);
    else if (!PLAIN_FLAG.test(rest[i]) && !rest[i + 1]?.startsWith("-")) i++;
  }
  while (words[0] === "run" || listed(words[0])) words.shift();
  return words.length >= 1 && words.length <= 3 && words.every((w) => TEST_FILE.test(w));
}

/**
 * Heavy: a tool or script of the list (`test`, also `test:unit`), or a tool told
 * to do one (`playwright test`, `turbo run build`). Not heavy: installs, watch
 * mode, --help, and a run that names one to three test files.
 */
export function isHeavy(tool, args, commands = DEFAULT_COMMANDS) {
  const listed = (w) => w !== undefined && commands.some((c) => (w === c || w.startsWith(`${c}:`)) && !/:(watch|dev)$/.test(w));
  const t = target(tool, args);
  if (!t || (tool !== "npx" && OWN_WORK.has(t.word))) return false;
  let word = t.word === "t" || t.word === "tst" ? "test" : t.word;
  if (!listed(word)) {
    if (word.includes(":")) return false;
    word = t.rest[0] === "run" ? t.rest[1] : t.rest[0];
    if (!listed(word)) return false;
  }
  if (isLightFlag(tool, t.rest)) return false;
  if (t.word === "vitest" && ["watch", "dev", "list", "init"].includes(t.rest[0])) return false;
  return t.recursive || word === "tsc" || !namesFewFiles(t.rest, listed);
}

/** The text of the nearest of these files, in `dir` or above it; null when there is none. */
function nearest(dir, names) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    for (const name of names) {
      try {
        return readFileSync(join(at, name), "utf8");
      } catch {
        // harmless: not here, so the next name or the folder above is tried
      }
    }
    if (dirname(at) === at) return null;
  }
}

const VITEST_CONFIGS = ["vitest", "vite"].flatMap((n) => ["ts", "mts", "cts", "js", "mjs", "cjs"].map((e) => `${n}.config.${e}`));
const PLAIN_IMPORT = /^(vitest|vite|node:|@vitejs\/|(path|url|fs|os)$)/;

/**
 * Whether the project leaves the number of workers open. Our flag would win over
 * its config, and a suite that shares a database may be held at 1 worker there.
 * So any sign of a choice, or a config that comes from elsewhere, is a no.
 */
function workersAreOpen(dir) {
  if (process.env.VITEST_MAX_WORKERS || nearest(dir, ["vitest.workspace.ts", "vitest.workspace.js", "vitest.workspace.json", "vitest.projects.ts"]) !== null) return false;
  const text = nearest(dir, VITEST_CONFIGS);
  if (text === null) return true;
  if (/worker|parallel|pool|fork|thread|sequen|concurren|projects|workspace|mergeConfig|extends|require\(|import\(/i.test(text)) return false;
  return [...text.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)].every((m) => PLAIN_IMPORT.test(m[1]));
}

/**
 * The arguments with a limit on vitest's workers. Only the flag, and only where
 * nobody chose a number: the variable VITEST_MAX_WORKERS also overrides
 * `fileParallelism: false`, which suites that share a database need.
 */
export function capWorkers(tool, args, workers, dir = process.cwd()) {
  const t = target(tool, args);
  if (tool === "npm") return args; // npm would keep the flag for itself
  if (t?.word !== "vitest") return args;
  // Only the plain ways to start it here. Anything else (`yarn workspace api vitest`, `pnpm -w exec vitest`) may run it
  // in another folder, whose config we would not read.
  if (args.slice(0, Math.max(0, t.at)).some((a) => !/^(exec|x|dlx|run|-y|--yes|--)$/.test(a))) return args;
  // Another config or folder, or a choice of the caller's own.
  if (t.rest.some((a) => /^(-[cr]|--(no-)?(max-?workers|min-?workers|pool|file-?parallelism|config|root|dir|project|workspace))/i.test(a)) || !workersAreOpen(dir)) return args;
  const end = t.rest.indexOf("--");
  const cut = end === -1 ? args.length : t.at + 1 + end;
  return [...args.slice(0, cut), `--maxWorkers=${workers}`, ...args.slice(cut)];
}

/** Whether nobody chose how many packages pnpm runs at once: our variable would win over a `.npmrc`. */
export function packagesAreOpen(args, dir = process.cwd()) {
  if (args.some((a) => /^-C./.test(a))) return false; // a folder written in a way we do not read
  const i = args.findIndex((a) => /^(-C|--dir)$/.test(a));
  const given = i >= 0 ? args[i + 1] : args.find((a) => a.startsWith("--dir="))?.slice(6);
  for (let at = resolve(dir, given ?? "."); ; at = dirname(at)) {
    for (const name of [".npmrc", "pnpm-workspace.yaml"]) {
      try {
        if (/workspace-?concurrency/i.test(readFileSync(join(at, name), "utf8"))) return false;
      } catch {
        // harmless: no such file here
      }
    }
    if (dirname(at) === at) return true;
  }
}

// ---- the waiting line ----

const levelOf = (project, s) => LEVEL[s.priority[project]] ?? LEVEL.normal;
const overdue = (w, now) => now - w.since >= OVERDUE_MS;

/** Who goes first: overdue ones, then the higher level, then who came first. */
export function inOrder(waiting, s, now = Date.now()) {
  const rank = (w) => (overdue(w, now) ? -1 : levelOf(w.project, s));
  return [...waiting].sort((a, b) => rank(a) - rank(b) || a.since - b.since || a.pid - b.pid);
}

/**
 * The highest level that is set may use every slot; all projects below it share
 * slot 0, so that the others are never held by them.
 */
export function mayUse(w, slot, s, now = Date.now()) {
  const top = Object.values(s.priority).includes("high") ? LEVEL.high : LEVEL.normal;
  return slot === 0 || overdue(w, now) || levelOf(w.project, s) <= top;
}

// ---- files ----

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null; // harmless: gone since the listing, which is the normal end of an entry
  }
};
const slotFile = (dir, n) => join(dir, `slot-${n}.json`);
const waitFile = (dir) => join(dir, `wait-${process.pid}.json`);

function replaceFile(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/** A busy Mac gives a number out again soon: a process younger than the entry is another one. */
function reused(pid, at) {
  try {
    const started = Date.parse(execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim());
    return started > at + 10_000;
  } catch {
    return false; // harmless: without an answer the slot counts as held
  }
}

/** A slot is held as long as the wrapper or the command it started lives. */
const held = (h, careful) => [h.pid, h.child].some((pid) => alive(pid) && !(careful && reused(pid, h.at)));

/** Frees a slot whose holder is dead. One at a time, and the holder is read again inside. */
function reclaim(dir, n, id) {
  const lock = join(dir, `reclaim-${n}`);
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs > RECLAIM_STALE_MS) rmSync(lock, { force: true });
    } catch {
      // harmless: the other one finished meanwhile
    }
    return;
  }
  try {
    if (readJson(slotFile(dir, n))?.id === id) rmSync(slotFile(dir, n), { force: true });
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Puts `me` into slot n. A link is made in one step with its content, or not at all. */
function take(dir, n, me) {
  const tmp = join(dir, `take-${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ ...me, at: Date.now() }));
  try {
    linkSync(tmp, slotFile(dir, n));
    return true;
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readWaiting(dir, now) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (!/^wait-\d+\.json$/.test(name)) continue;
    const w = readJson(join(dir, name));
    if (!w) continue;
    if (!alive(w.pid)) rmSync(join(dir, name), { force: true });
    else if (now - w.seen < WAIT_STALE_MS) out.push(w);
  }
  return out;
}

// ---- waiting and running ----

const say = (text) => console.error(`[squadrant] ${text}`);
const ago = (ms) => (ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

/** Every slot that has a file, also one above the limit: it was taken before the limit was lowered. */
const slotNumbers = (dir, limit) => {
  const there = readdirSync(dir).flatMap((f) => /^slot-(\d+)\.json$/.exec(f)?.[1] ?? []).map(Number);
  return [...new Set([...Array(limit).keys(), ...there])].sort((a, b) => a - b);
};

/** Resolves to the slot number, null when the wait limit is over, or "off" when the queue was switched off meanwhile. */
async function acquire(dir, me, limitMs) {
  let said = 0;
  let looks = 0;
  try {
    for (;;) {
      const now = Date.now();
      const s = readSettings();
      if (s.mode === "off") return "off";
      replaceFile(waitFile(dir), { ...me, seen: now });
      const careful = looks++ % 20 === 0; // asking `ps` costs a process
      const line = inOrder(readWaiting(dir, now), s, now);
      const busy = [];
      const free = [];
      for (const n of slotNumbers(dir, s.slots)) {
        const holder = readJson(slotFile(dir, n));
        if (holder && held(holder, careful)) {
          busy.push(holder);
          continue;
        }
        if (holder) reclaim(dir, n, holder.id);
        if (n < s.slots) free.push(n);
      }
      // As many as the limit still allows, always the same ones, so that two that look at once cannot both go over it.
      // From the last one down: slot 0 is the only one the lower levels may use.
      for (const n of free.slice(0, Math.max(0, s.slots - busy.length)).reverse()) {
        if (line.find((w) => mayUse(w, n, s, now))?.pid === process.pid && take(dir, n, me)) {
          if (said) say(`got a test slot after ${ago(now - me.since)}.`);
          return n;
        }
      }
      if (limitMs && now - me.since >= limitMs) return null;
      if (busy.length && now - said >= SAY_EVERY_MS) {
        const ahead = line.findIndex((w) => w.pid === process.pid);
        const running = busy.map((h) => `${h.project ?? "no project"}: ${h.command} (${ago(now - h.at)})`).join("; ");
        say(`waiting for a test slot, ${busy.length} of ${s.slots} in use, ${ahead > 0 ? `${ahead} ahead of this one` : "this one is next"}. Running: ${running}.`);
        if (!said && limitMs) say(`It stops waiting after ${ago(limitMs)}. For a long run, start it in the background with SQUADRANT_SLOT_WAIT=0 in front; it waits there as long as needed.`);
        said = now;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } finally {
    rmSync(waitFile(dir), { force: true });
  }
}

function run(command, args, env, started = () => {}) {
  const child = spawn(command, args, { stdio: "inherit", env });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
  started(child.pid);
  return new Promise((done) => {
    child.on("exit", (code, signal) => done(signal ? 128 + (constants.signals[signal] ?? 0) : (code ?? 1)));
    child.on("error", (err) => {
      say(`cannot start ${command}: ${err.message}`);
      done(err.code === "ENOENT" ? 127 : 126);
    });
  });
}

async function main(argv) {
  if (argv[0] === "--check") {
    const s = readSettings();
    return s.mode === "on" && isHeavy(argv[1], argv.slice(2), s.commands) ? HEAVY : 0;
  }
  if (argv[0] === "--open-packages") return packagesAreOpen(argv.slice(1)) ? HEAVY : 0;
  const shim = argv[0] === "--shim" ? argv[1] : null;
  const sep = argv.indexOf("--");
  const [command, ...given] = sep === -1 ? [] : argv.slice(sep + 1);
  if (!command) {
    console.error("usage: node slot.mjs [--shim <tool>] -- <command> [args...]");
    return 64;
  }

  const env = process.env;
  const s = readSettings();
  const tool = basename(command);
  const args = shim ? capWorkers(shim, given, s.workers) : given;
  // Without the shim nobody has looked yet: `npm test -- one.test.ts` comes here as it is.
  const light = !shim && ["vitest", "tsc"].includes(tool) && !isHeavy(tool, given, s.commands);
  if (env.SQUADRANT_SLOT || s.mode === "off" || light) return run(command, args, env);

  const dir = slotsDir();
  const me = {
    id: randomUUID(),
    pid: process.pid,
    project: env.SQUADRANT_SLOT_PROJECT || env.SQUADRANT_CREW_PROJECT || env.SQUADRANT_SIDE_PROJECT || env.SQUADRANT_THREAD_PROJECT || null,
    session: env.SQUADRANT_SLOT_SESSION || null,
    command: [shim ?? tool, ...given].join(" ").slice(0, 200),
    cwd: process.cwd(),
    since: Date.now(),
  };
  const childEnv = { ...env, SQUADRANT_SLOT: me.id };
  // pnpm starts vitest itself, so a flag cannot reach it: fewer packages at a time instead.
  if (shim === "pnpm" && packagesAreOpen(given)) childEnv.npm_config_workspace_concurrency ??= "2";

  const asked = Number(env.SQUADRANT_SLOT_WAIT);
  const limitS = env.SQUADRANT_SLOT_WAIT && asked >= 0 ? asked : shim ? SHIM_WAIT_S : 0;
  let slot;
  const stop = () => {
    rmSync(waitFile(dir), { force: true });
    process.exit(130);
  };
  try {
    mkdirSync(dir, { recursive: true });
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, stop);
    slot = await acquire(dir, me, limitS * 1000);
  } catch (err) {
    say(`the test slots do not work (${err.message}); running without one.`);
    // Only in a session of squadrant: this file cannot use reportFault, so the command tells Patrol.
    if (shim) spawn("squadrant", ["patrol", "report", `the test slots do not work: ${err.message}`, "--area", "commands"], { stdio: "ignore", detached: true }).on("error", () => { /* harmless: the line above has told the person */ }).unref();
    return run(command, args, env);
  } finally {
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(sig, stop);
  }
  if (slot === null) {
    say(`The machine is busy: no test slot in ${ago(limitS * 1000)}, so this command did NOT run. Run it again in the background with SQUADRANT_SLOT_WAIT=0 in front (SQUADRANT_SLOT_WAIT=0 ${me.command}); it waits there as long as needed.`);
    return BUSY;
  }

  if (slot === "off") return run(command, args, env);

  const file = slotFile(dir, slot);
  process.on("exit", () => {
    if (readJson(file)?.id === me.id) rmSync(file, { force: true });
  });
  return run(command, args, childEnv, (child) => {
    // The slot stays held when only this wrapper is killed and the tests run on.
    if (child) replaceFile(file, { ...readJson(file), child });
  });
}

const called = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false; // harmless: imported by a test, not started
  }
};
if (called()) process.exit(await main(process.argv.slice(2)));

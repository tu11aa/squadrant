// The test slots as they really run: shims/slot.mjs and shims/_shim started as processes (t103).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error plain JavaScript, shipped as it is
import * as slot from "../../../../shims/slot.mjs";

const shims = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../shims");
const SLOT = path.join(shims, "slot.mjs");
const { isHeavy, capWorkers, packagesAreOpen, inOrder, mayUse, HEAVY, BUSY, OVERDUE_MS } = slot as {
  isHeavy(tool: string, args: string[], commands?: string[]): boolean;
  capWorkers(tool: string, args: string[], workers: number, dir?: string): string[];
  packagesAreOpen(args: string[], dir?: string): boolean;
  inOrder(waiting: Waiter[], s: Settings, now?: number): Waiter[];
  mayUse(w: Waiter, n: number, s: Settings, now?: number): boolean;
  HEAVY: number; BUSY: number; OVERDUE_MS: number;
};
type Waiter = { project: string | null; since: number; pid: number };
type Settings = { priority: Record<string, string> };

let dir: string;
let children: ChildProcess[];
const slots = () => path.join(dir, "state", "heavy-slots");
const files = (re: RegExp) => { try { return fs.readdirSync(slots()).filter((f) => re.test(f)); } catch { return []; } };
const settings = (heavy: unknown) => fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ projects: { hi: {}, lo: {}, n: {} }, defaults: { heavy } }));

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env, SQUADRANT_CONFIG: path.join(dir, "config.json"), SQUADRANT_STATE_DIR: path.join(dir, "state"), SQUADRANT_SLOT_POLL_MS: "30" };
  // This test itself runs inside a slot, and may run in a session of squadrant.
  for (const k of Object.keys(base)) if (/^SQUADRANT_(SLOT|SLOT_WAIT|SLOT_PROJECT|SLOT_SESSION|HEAVY_MAX|CREW_.*|SIDE_.*|THREAD_.*)$|^npm_config_/i.test(k)) delete base[k];
  return { ...base, ...extra };
}
function start(args: string[], extra?: Record<string, string>): { child: ChildProcess; done: Promise<{ code: number | null; err: string; out: string }> } {
  const child = spawn(process.execPath, [SLOT, ...args], { env: env(extra) });
  children.push(child);
  let err = "", out = "";
  child.stderr!.on("data", (d) => { err += d; });
  child.stdout!.on("data", (d) => { out += d; });
  return { child, done: new Promise((r) => child.on("close", (code) => r({ code, err, out }))) };
}
async function until(ok: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 15))) if (ok()) return;
  throw new Error(`timed out: ${what}`);
}
/** A command that writes when it starts and ends, and ends when `<name>.go` is there. */
const job = (name: string) => ["--", process.execPath, "-e", `
  const fs = require("fs"), log = (e) => fs.appendFileSync(${JSON.stringify(path.join(dir, "log"))}, e + " ${name}\\n");
  log("start"); setInterval(() => { if (fs.existsSync(${JSON.stringify(path.join(dir, `${name}.go`))})) { log("end"); process.exit(0); } }, 10);`];
const go = (name: string) => fs.writeFileSync(path.join(dir, `${name}.go`), "");
const log = () => { try { return fs.readFileSync(path.join(dir, "log"), "utf8").trim().split("\n"); } catch { return []; } };

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadrant-slots-")); children = []; });
afterEach(async () => {
  for (const c of children) c.kill("SIGKILL");
  for (const f of files(/^slot-/)) {
    const { child } = JSON.parse(fs.readFileSync(path.join(slots(), f), "utf8"));
    try { process.kill(child, "SIGKILL"); } catch { /* harmless: it ended by itself */ }
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe("what is heavy", () => {
  const heavy: [string, string][] = [
    ["pnpm", "test"], ["pnpm", "-r test"], ["pnpm", "--filter api test"], ["pnpm", "-w run build"], ["pnpm", "test:unit"], ["pnpm", "recursive run typecheck"],
    ["pnpm", "exec vitest run"], ["pnpm", "vitest run src/lib"], ["pnpm", "exec tsc -b"], ["pnpm", "playwright test"], ["pnpm", "exec turbo run build"],
    ["npm", "t"], ["npm", "run build"], ["npm", "-w api test"], ["npm", "--prefix api run lint"], ["npx", "tsc --noEmit"], ["npx", "-y vitest run"], ["npx", "-p typescript tsc"],
    ["yarn", "test"], ["yarn", "workspace api test"], ["yarn", "workspaces foreach -A run test"],
    ["npm", "test -w api"], ["npm", "run build -w api"], ["npm", "test --workspace api a.test.ts b"], ["npm", "test --watch"],
    ["vitest", "run --exclude=a.test.ts"], ["vitest", "run --exclude a.test.ts"], ["pnpm", "test --exclude a.test.ts"], ["vitest", "run src a.test.ts"], ["vitest", "related a.ts"], ["vitest", ""], ["vitest", "run"], ["tsc", "-p ."],
    ["vitest", "run a.test.ts b.test.ts c.test.ts d.test.ts"], ["pnpm", "-r test a.test.ts"],
  ];
  const light: [string, string][] = [
    ["pnpm", "install"], ["pnpm", "add vitest"], ["pnpm", "--filter test add zod"], ["pnpm", "--filter build dev"], ["pnpm", "why tsc"], ["pnpm", ""], ["pnpm", "--version"], ["pnpm", "dev"],
    ["pnpm", "test --help"], ["pnpm", "test:watch"], ["pnpm", "test -- --watch"], ["pnpm", "build --watch"], ["npm", "ci"], ["npm", "install --save-dev tsc"], ["npm", "view vitest version"],
    ["npx", "prettier --check ."], ["vitest", "--version"], ["vitest", "watch"], ["vitest", "--ui"], ["tsc", "-w"], ["tsc", "--init"],
    ["vitest", "run src/a.test.ts"], ["pnpm", "exec vitest run a.test.ts b.spec.tsx"], ["npm", "test -- a.test.ts:12"], ["pnpm", "--filter api test a.test.ts"],
    ["npm", "test -- -w"], ["npm", "test -w api -- a.test.ts"], ["vitest", "--run a.test.ts -t name"], ["vitest", "run --exclude=b.test.ts a.test.ts"], ["pnpm", "playwright test a.spec.ts"],
  ];
  const words = (s: string) => s.split(" ").filter(Boolean);
  it.each(heavy)("%s %s waits for a slot", (tool, args) => expect(isHeavy(tool, words(args))).toBe(true));
  it.each(light)("%s %s runs at once", (tool, args) => expect(isHeavy(tool, words(args))).toBe(false));
  it("follows the list of the settings", () => {
    expect(isHeavy("pnpm", ["e2e"], ["e2e"])).toBe(true);
    expect(isHeavy("pnpm", ["test"], ["e2e"])).toBe(false);
  });

  it("limits the workers by the flag, once, and before a --", () => {
    const cap = (tool: string, args: string) => capWorkers(tool, words(args), 4, dir).join(" ");
    expect(cap("vitest", "run")).toBe("run --maxWorkers=4");
    for (const args of ["vitest run", "-y vitest run"]) expect(cap("npx", args)).toBe(`${args} --maxWorkers=4`);
    for (const args of ["vitest run", "run vitest", "exec vitest"]) expect(cap("yarn", args)).toBe(`${args} --maxWorkers=4`);
    expect(cap("pnpm", "exec vitest run -- x")).toBe("exec vitest run --maxWorkers=4 -- x");
    for (const [tool, args] of [["vitest", "run --maxWorkers=1"], ["vitest", "run --no-file-parallelism"], ["vitest", "run --config other.ts"], ["vitest", "run --root api"], ["pnpm", "test"], ["npm", "exec vitest"],
      ["vitest", "run --no-fileParallelism"], ["vitest", "run --fileParallelism=false"], ["vitest", "run --pool=forks"], ["vitest", "run -c=other.ts"], ["vitest", "run -r api"],
      // These run it in another folder, or may.
      ["pnpm", "--filter api exec vitest run"], ["pnpm", "--filter=api vitest run"], ["pnpm", "-w exec vitest run"], ["pnpm", "-r exec vitest run"], ["pnpm", "recursive exec vitest run"], ["pnpm", "-C api vitest run"],
      ["yarn", "workspace api vitest run"], ["yarn", "workspaces foreach -A run vitest"], ["yarn", "--cwd api vitest run"], ["npx", "--prefix api vitest run"], ["npx", "-p vitest vitest run"]]) expect(cap(tool, args)).toBe(args);
  });
  it.each([
    ["nothing about workers", `import { defineConfig } from "vitest/config";\nimport path from "node:path";\nexport default defineConfig({ test: { globals: true } });`, true],
    ["one worker", `export default { test: { maxWorkers: 1 } };`, false],
    ["no parallel files", `export default { test: { fileParallelism: false } };`, false],
    ["a single fork", `export default { test: { poolOptions: { forks: { singleFork: true } } } };`, false],
    ["a base from another file", `import base from "../base";\nexport default base;`, false],
    ["a base from another package", `import base from "@acme/vitest-config";\nexport default base;`, false],
  ])("leaves the workers alone where the project may have chosen: %s", (_name, text, capped) => {
    fs.mkdirSync(path.join(dir, "pkg", "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pkg", "vitest.config.ts"), text);
    // vitest looks in the folders above too.
    for (const at of ["pkg", "pkg/src"]) expect(capWorkers("vitest", ["run"], 4, path.join(dir, at))).toEqual(capped ? ["run", "--maxWorkers=4"] : ["run"]);
  });
  it("leaves the packages of pnpm alone where the project chose", () => {
    fs.mkdirSync(path.join(dir, "repo", "pkg"), { recursive: true });
    expect(packagesAreOpen(["-r", "test"], path.join(dir, "repo", "pkg"))).toBe(true);
    fs.writeFileSync(path.join(dir, "repo", ".npmrc"), "workspace-concurrency=1\n");
    expect(packagesAreOpen(["-r", "test"], path.join(dir, "repo", "pkg"))).toBe(false);
    expect(packagesAreOpen(["-C", "repo", "-r", "test"], dir)).toBe(false);
    fs.rmSync(path.join(dir, "repo", ".npmrc"));
    fs.writeFileSync(path.join(dir, "repo", "pnpm-workspace.yaml"), "workspaceConcurrency: 1\n");
    expect(packagesAreOpen(["-r", "test"], path.join(dir, "repo", "pkg"))).toBe(false);
  });
});

describe("who goes first", () => {
  const w = (project: string | null, since: number, pid = since): Waiter => ({ project, since, pid });
  const names = (l: Waiter[]) => l.map((x) => x.project);
  it("first come, first served while no level is set", () => {
    const s = { priority: {} };
    expect(names(inOrder([w("b", 2), w("a", 1), w(null, 3)], s, 10))).toEqual(["a", "b", null]);
    expect([0, 1].every((n) => mayUse(w("b", 2), n, s, 10))).toBe(true);
  });
  it("orders high, normal, low, and by time within a level", () => {
    const s = { priority: { hi: "high", lo: "low" } };
    expect(names(inOrder([w("lo", 1), w("n1", 2), w("hi", 4), w("n2", 3), w("hi", 5)], s, 10))).toEqual(["hi", "hi", "n1", "n2", "lo"]);
  });
  it("keeps every slot but the first for the highest level that is set", () => {
    const high = { priority: { hi: "high", lo: "low" } }, low = { priority: { lo: "low" } };
    expect(["hi", "n", "lo"].map((p) => [0, 1].map((n) => mayUse(w(p, 1), n, high, 10)))).toEqual([[true, true], [true, false], [true, false]]);
    expect(["n", "lo"].map((p) => mayUse(w(p, 1), 1, low, 10))).toEqual([true, false]);
  });
  it("lets a command that waited 10 minutes go next, whatever its level", () => {
    const s = { priority: { hi: "high", lo: "low" } }, now = OVERDUE_MS + 100;
    expect(names(inOrder([w("hi", 101), w("lo", 100)], s, now))).toEqual(["lo", "hi"]);
    expect(mayUse(w("lo", 100), 1, s, now)).toBe(true);
  });
});

describe("the slots", () => {
  it("runs at most 2 of 6 at once, all of them in the end, and leaves nothing behind", async () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    const runs = names.map((n) => start(job(n)));
    const of = (e: string) => log().filter((l) => l.startsWith(e)).map((l) => l.split(" ")[1]);
    for (let ended = 0; ended < names.length; ended++) {
      await until(() => of("start").length === Math.min(ended + 2, names.length), "two run");
      await new Promise((r) => setTimeout(r, 120)); // several looks of the others: a third must not start
      expect(of("start").length - of("end").length).toBeLessThanOrEqual(2);
      go(of("start")[ended]);
      await until(() => of("end").length === ended + 1, "one ends");
    }
    expect((await Promise.all(runs.map((r) => r.done))).map((r) => r.code)).toEqual(names.map(() => 0));
    let now = 0, most = 0;
    for (const l of log()) { now += l.startsWith("start") ? 1 : -1; most = Math.max(most, now); }
    expect(most).toBe(2);
    expect(files(/./)).toEqual([]);
  }, 30_000);

  it("gives the free slot to the higher level, and one slot to all below it", async () => {
    settings({ priority: { hi: "high", lo: "low" } });
    start(job("n1"), { SQUADRANT_SLOT_PROJECT: "n" });
    await until(() => log().includes("start n1"), "n1");
    const lo = start(job("lo"), { SQUADRANT_SLOT_PROJECT: "lo" });
    await until(() => files(/^wait-/).length === 1, "lo waits");
    start(job("n2"), { SQUADRANT_CREW_PROJECT: "n" });
    await until(() => files(/^wait-/).length === 2, "n2 waits");
    // One slot is free, but not for these two.
    start(job("hi"), { SQUADRANT_SLOT_PROJECT: "hi" });
    await until(() => log().includes("start hi"), "hi");
    go("n1");
    await until(() => log().includes("start n2"), "n2");
    expect(log()).toEqual(["start n1", "start hi", "end n1", "start n2"]);
    go("n2");
    await until(() => log().includes("start lo"), "lo");
    go("lo"); go("hi");
    expect((await lo.done).err).toMatch(/waiting for a test slot, 1 of 2 in use, this one is next. Running: n: node/);
  }, 30_000);

  it("keeps the exit code, also the one of a signal", async () => {
    const codes = await Promise.all([["-e", "process.exit(3)"], ["-e", "process.kill(process.pid, 'SIGTERM')"]].map((a) => start(["--", process.execPath, ...a]).done));
    expect(codes.map((c) => c.code)).toEqual([3, 143]);
    expect((await start(["--", "no-such-command-here"]).done).code).toBe(127);
    expect(files(/./)).toEqual([]);
  });

  it("stops waiting after the limit with exit code 75, and does not run", async () => {
    settings({ slots: 1 });
    start(job("a"));
    await until(() => log().includes("start a"), "a");
    const r = await start(job("b"), { SQUADRANT_SLOT_WAIT: "0.3" }).done;
    expect(r.code).toBe(BUSY);
    expect(r.err).toContain("SQUADRANT_SLOT_WAIT=0");
    expect(log()).toEqual(["start a"]);
    expect(files(/^wait-/)).toEqual([]);
  });

  it("lets waiting commands go when it is switched off", async () => {
    settings({ slots: 1 });
    start(job("a"));
    await until(() => log().includes("start a"), "a");
    const b = start(job("b"), { SQUADRANT_SLOT_WAIT: "10" });
    await until(() => files(/^wait-/).length === 1, "b waits");
    settings({ slots: 1, mode: "off" });
    await until(() => log().includes("start b"), "b");
    go("b");
    expect((await b.done).code).toBe(0);
    expect(files(/./)).toEqual(["slot-0.json"]);
  });

  it("counts a run in a slot above a limit that was lowered", async () => {
    settings({ slots: 3 });
    for (const n of ["a", "b"]) { start(job(n)); await until(() => log().includes(`start ${n}`), n); }
    expect(files(/^slot-/).sort()).toEqual(["slot-1.json", "slot-2.json"]); // from the last one down
    settings({ slots: 1 });
    start(job("c")); start(job("d"));
    await until(() => files(/^wait-/).length === 2, "two wait");
    go("a");
    await until(() => log().includes("end a"), "a ends");
    await new Promise((r) => setTimeout(r, 300));
    expect(log().filter((l) => l.startsWith("start"))).toEqual(["start a", "start b"]);
    go("b");
    await until(() => log().filter((l) => l.startsWith("start")).length === 3, "one more");
    await new Promise((r) => setTimeout(r, 300));
    expect(log().filter((l) => l.startsWith("start"))).toHaveLength(3);
    go("c"); go("d");
  }, 30_000);

  it("holds the slot while the tests run on after a kill -9 of the wrapper, and frees it when they end", async () => {
    settings({ slots: 1 });
    const a = start(job("a"));
    await until(() => log().includes("start a") && JSON.parse(fs.readFileSync(path.join(slots(), "slot-0.json"), "utf8")).child > 0, "a");
    a.child.kill("SIGKILL");
    start(job("b"));
    await until(() => files(/^wait-/).length === 1, "b waits");
    await new Promise((r) => setTimeout(r, 300));
    expect(log()).toEqual(["start a"]);
    go("a");
    await until(() => log().includes("start b"), "b");
    go("b");
  });

  it("frees a dead slot for one waiter only, and does not take a new process with the same number for the holder", async () => {
    settings({ slots: 1 });
    fs.mkdirSync(slots(), { recursive: true });
    // Alive, but started long after the slot was taken: another process got the number.
    fs.writeFileSync(path.join(slots(), "slot-0.json"), JSON.stringify({ id: "old", pid: process.pid, at: Date.now() - 86_400_000 }));
    const names = ["a", "b", "c", "d"];
    const runs = names.map((n) => start(job(n)));
    for (let i = 1; i <= names.length; i++) {
      await until(() => log().filter((l) => l.startsWith("start")).length === i, `start ${i}`);
      await new Promise((r) => setTimeout(r, 100));
      const started = log().filter((l) => l.startsWith("start"));
      expect(started).toHaveLength(i);
      go(started.at(-1)!.slice(6));
    }
    await Promise.all(runs.map((r) => r.done));
    expect(files(/./)).toEqual([]);
  }, 30_000);

  it("takes no second slot inside a run that has one", async () => {
    settings({ slots: 1 });
    const r = await start(["--", process.execPath, SLOT, "--", process.execPath, "-e", "console.log(process.env.SQUADRANT_SLOT ? 'in' : 'out')"], { SQUADRANT_SLOT_WAIT: "3" }).done;
    expect([r.code, r.out]).toEqual([0, "in\n"]);
  });

  it("runs without a slot when it is off, and when its folder cannot be used", async () => {
    settings({ mode: "off" });
    expect((await start(["--", process.execPath, "-e", "process.exit(4)"]).done).code).toBe(4);
    expect(fs.existsSync(slots())).toBe(false);
    settings({});
    fs.writeFileSync(path.join(dir, "state"), "a file, not a folder");
    const r = await start(["--", process.execPath, "-e", "process.exit(4)"]).done;
    expect(r.code).toBe(4);
    expect(r.err).toContain("running without one");
  });

  it("frees the slot after Ctrl-C", async () => {
    const a = start(job("a"));
    await until(() => log().includes("start a"), "a");
    a.child.kill("SIGINT");
    expect((await a.done).code).toBe(130);
    expect(files(/./)).toEqual([]);
  });
});

describe("the shim in front of a tool", () => {
  let bin: string, mine: string;
  /** A stand-in for the real tool that prints what it got. */
  const tool = (name: string, body = `echo "real $0 $* slot=\${SQUADRANT_SLOT:+yes} pkgs=$npm_config_workspace_concurrency max=$VITEST_MAX_WORKERS"`) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const sh = (cmd: string, extra: Record<string, string> = {}) =>
    spawnSync("sh", ["-c", cmd], { cwd: dir, encoding: "utf8", env: env({ PATH: `${mine}:${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, ...extra }) });
  beforeEach(() => {
    bin = path.join(dir, "bin"); mine = path.join(dir, "shims");
    fs.mkdirSync(bin); fs.mkdirSync(mine);
    for (const f of ["_shim", "slot.mjs"]) { fs.copyFileSync(path.join(shims, f), path.join(mine, f)); fs.chmodSync(path.join(mine, f), 0o755); }
    for (const n of ["pnpm", "npm", "vitest"]) fs.symlinkSync("_shim", path.join(mine, n));
  });

  it("sends heavy commands through a slot with the caps, and the rest straight on", () => {
    tool("pnpm"); tool("vitest");
    expect(sh("pnpm -r test").stdout).toBe(`real ${bin}/pnpm -r test slot=yes pkgs=2 max=\n`);
    expect(sh("vitest run").stdout).toBe(`real ${bin}/vitest run --maxWorkers=4 slot=yes pkgs= max=\n`);
    expect(sh("pnpm add zod").stdout).toBe(`real ${bin}/pnpm add zod slot= pkgs= max=\n`);
    expect(sh("vitest run a.test.ts").stdout).toBe(`real ${bin}/vitest run a.test.ts slot= pkgs= max=\n`);
    fs.writeFileSync(path.join(dir, ".npmrc"), "workspace-concurrency=1\n");
    expect(sh(`cd "${dir}" && pnpm -r test`).stdout).toContain("pkgs= ");
    expect(sh("pnpm -r test", { npm_config_workspace_concurrency: "1" }).stdout).toContain("pkgs=1 ");
  });
  it("reaches a call inside another command, keeps arguments and the exit code", () => {
    tool("pnpm", `for a in "$@"; do echo "[$a]"; done; exit 7`);
    const r = sh(`sh -c 'pnpm test "two words" "*"'`);
    expect([r.status, r.stdout]).toEqual([7, "[test]\n[two words]\n[*]\n"]);
  });
  it("runs a tool that calls another one in the same slot", () => {
    settings({ slots: 1 });
    tool("npm", "exec pnpm -r test"); tool("pnpm");
    expect(sh("npm test", { SQUADRANT_SLOT_WAIT: "3" }).stdout).toContain("pnpm -r test slot=yes pkgs=2");
  });
  it("goes straight to the tool when slot.mjs is broken, and says when there is no tool", () => {
    tool("pnpm");
    fs.writeFileSync(path.join(mine, "slot.mjs"), "syntax error here");
    const broken = sh("pnpm test");
    expect(broken.stdout).toContain("pnpm test slot= ");
    expect(broken.stderr).toContain("running pnpm without one");
    const none = sh("vitest run");
    expect([none.status, none.stderr]).toEqual([127, "vitest: command not found\n"]);
  });
  it("answers --check with its own exit code", () => {
    expect(spawnSync(process.execPath, [SLOT, "--check", "pnpm", "test"], { env: env() }).status).toBe(HEAVY);
    settings({ mode: "off" });
    expect(spawnSync(process.execPath, [SLOT, "--check", "pnpm", "test"], { env: env() }).status).toBe(0);
  });
});

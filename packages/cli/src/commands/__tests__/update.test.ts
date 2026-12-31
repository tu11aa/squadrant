import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { changeUpdateState, readUpdateState } from "@squadrant/patrol";
import type { ComponentHealth } from "@squadrant/patrol";
import type { SwapDeps } from "../../lib/daemon-job.js";
import { previousFolder, stagedPackage, takeBack, versionIn } from "../../lib/swap-install.js";
import { planUpdate, runUpdate, isGlobalInstall, type UpdateDeps } from "../update.js";

const GLOBAL = "/usr/local/lib/node_modules/squadrant/dist/index.js";
const DEV = "/Users/me/code/squadrant/dist/index.js";

const COMMIT = "4f74d16fb23c5a0d0e1f2a3b4c5d6e7f80910111";
const DEV_VERSION = "0.38.0-dev.g4f74d16f";

const h = (kind: "crew" | "captain", project: string, ref: string, state: ComponentHealth["state"]): ComponentHealth =>
  ({ kind, project, ref, state, lastSeenMs: null });

function deps(over: Partial<UpdateDeps> = {}): UpdateDeps & { lines: string[]; errs: string[]; ran: string[][] } {
  const lines: string[] = [];
  const errs: string[] = [];
  const ran: string[][] = [];
  let clock = 0;
  return {
    modulePath: GLOBAL,
    current: "0.38.0",
    manager: "npm",
    fetchRelease: async () => ({ version: "0.39.0", level: "important", reason: "fix", minSafe: "0.38.5" }),
    health: async () => [],
    exec: (argv: string[]) => { ran.push(argv); return argv[1] === "--version" ? "0.39.0\n" : ""; },
    out: (l: string) => lines.push(l),
    err: (l: string) => errs.push(l),
    sleep: async (ms: number) => { clock += ms; },
    now: () => clock,
    develop: { newest: () => COMMIT, tarball: (v: string) => `/b/squadrant-${v}.tgz`, build: () => DEV_VERSION, packInstalled: () => "/b/squadrant-0.38.0.tgz", stage: () => {} },
    ...over,
    lines, errs, ran,
  } as never;
}

describe("planUpdate", () => {
  it("refuses a dev/linked/git checkout", () => {
    expect(isGlobalInstall(DEV)).toBe(false);
    expect(isGlobalInstall("/x/.pnpm/squadrant@0.38.0/node_modules/squadrant/dist/index.js")).toBe(true);
    const p = planUpdate({ modulePath: DEV, manager: "npm", liveCrews: [], force: true });
    expect(p).toMatchObject({ ok: false });
  });
  it("refuses with live crews unless --force", () => {
    expect(planUpdate({ modulePath: GLOBAL, manager: "npm", liveCrews: ["p/c1"], force: false })).toMatchObject({ ok: false });
    expect(planUpdate({ modulePath: GLOBAL, manager: "npm", liveCrews: ["p/c1"], force: true })).toMatchObject({ ok: true });
  });
  it("uses the detected manager and --to", () => {
    const p = planUpdate({ modulePath: GLOBAL, manager: "pnpm", to: "0.30.0", liveCrews: [], force: false });
    expect(p).toMatchObject({ ok: true, install: ["pnpm", "add", "-g", "squadrant@0.30.0"] });
  });
});

describe("runUpdate", () => {
  it("--check reports latest/level/reason/minSafe and runs nothing", async () => {
    const d = deps();
    expect(await runUpdate({ check: true }, d)).toBe(0);
    const text = d.lines.join("\n");
    expect(text).toMatch(/latest:\s+0.39.0/);
    expect(text).toMatch(/level:\s+important/);
    expect(text).toMatch(/reason:\s+fix/);
    expect(text).toMatch(/minSafe:\s+0.38.5\s+← you are BELOW/);
    expect(d.ran).toEqual([]);
  });

  it("--dry-run prints the three commands and runs none", async () => {
    const d = deps();
    expect(await runUpdate({ dryRun: true }, d)).toBe(0);
    expect(d.lines.join("\n")).toMatch(/npm i -g squadrant@latest[\s\S]*squadrant --version[\s\S]*squadrant heal daemon/);
    expect(d.ran).toEqual([]);
  });

  it("refuses with a live crew, and on a dev checkout", async () => {
    const crew = deps({ health: async () => [h("crew", "p", "c1", "alive")] });
    expect(await runUpdate({}, crew)).toBe(1);
    expect(crew.errs.join()).toMatch(/live crew/);
    expect(crew.ran).toEqual([]);
    const review = deps({ health: async () => [{ ...h("crew", "p", "c1", "alive"), detail: "review", provider: "claude" }] });
    expect(await runUpdate({}, review)).toBe(0);
    const dev = deps({ modulePath: DEV });
    expect(await runUpdate({}, dev)).toBe(1);
    expect(dev.errs.join()).toMatch(/dev\/linked\/git/);
  });

  it("installs, verifies, heals, then lists live captains to relaunch", async () => {
    const d = deps({ health: async () => [h("captain", "alpha", "cap", "alive"), h("crew", "alpha", "old", "gone")] });
    expect(await runUpdate({}, d)).toBe(0);
    expect(d.ran).toEqual([["npm", "i", "-g", "squadrant@latest"], ["squadrant", "--version"], ["squadrant", "heal", "daemon"]]);
    expect(d.lines.join("\n")).toMatch(/\/squadrant:restart[\s\S]*alpha/);
  });

  it("does not heal the daemon when the installed version is not the expected one", async () => {
    const d = deps({ exec: vi.fn((argv: string[]) => (argv[1] === "--version" ? "0.38.0\n" : "")) });
    expect(await runUpdate({}, d)).toBe(1);
    expect(d.errs.join()).toMatch(/expected 0.39.0/);
    expect((d.exec as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0][1] === "heal")).toBe(false);
  });

  it("says already up to date before refusing on live crews", async () => {
    const d = deps({ current: "0.39.0", health: async () => [h("crew", "p", "c1", "alive")] });
    expect(await runUpdate({}, d)).toBe(0);
    expect(d.lines.join()).toMatch(/already up to date/);
    expect(d.errs).toEqual([]);
  });

  it("is a no-op when already current", async () => {
    const d = deps({ current: "0.39.0" });
    expect(await runUpdate({}, d)).toBe(0);
    expect(d.ran).toEqual([]);
  });
});

describe("runUpdate --develop with pnpm", () => {
  const INSTALL = ["pnpm", "add", "-g", `squadrant@file:/b/squadrant-${DEV_VERSION}.tgz`];
  const BACK = ["pnpm", "add", "-g", "squadrant@file:/b/squadrant-0.38.0.tgz"];
  const VERSION = ["squadrant", "--version"];
  const HEAL = ["squadrant", "heal", "daemon"];

  /** `squadrant --version` answers with what was installed last. */
  function develop(over: Partial<UpdateDeps> = {}, fail: (argv: string[]) => boolean = () => false) {
    const built: string[] = [];
    let installed = "0.38.0";
    const d = deps({
      manager: "pnpm",
      exec: (argv: string[]) => {
        d.ran.push(argv);
        if (fail(argv)) throw new Error("boom");
        if (argv[1] === "add") installed = argv[3].replace(/^.*squadrant-|\.tgz$/g, "");
        return argv[1] === "--version" ? `${installed}\n` : "";
      },
      ...over,
    });
    const build = d.develop.build;
    d.develop = { ...d.develop, build: (c) => { built.push(c); return build(c); } };
    return Object.assign(d, { built });
  }

  it("builds the newest develop, installs it, restarts the daemon and says how to go back", async () => {
    const d = develop({ health: async () => [h("captain", "alpha", "cap", "alive")] });
    expect(await runUpdate({ develop: true }, d)).toBe(0);
    expect(d.built).toEqual([COMMIT]);
    expect(d.ran).toEqual([INSTALL, VERSION, HEAL]);
    const text = d.lines.join("\n");
    expect(text).toMatch(/squadrant update --to 0\.38\.0$/m);
    expect(text).toMatch(/\/squadrant:restart[\s\S]*alpha/);
  });

  it("names the release, not the develop build, as the way back from a develop build", async () => {
    const d = develop({ current: "0.38.0-dev.g11111111" });
    expect(await runUpdate({ develop: true }, d)).toBe(0);
    expect(d.lines.join("\n")).toMatch(/squadrant update --to 0\.38\.0$/m);
  });

  it("does nothing when this commit is installed already, also with live crews", async () => {
    const d = develop({ current: DEV_VERSION, health: async () => [h("crew", "p", "c1", "alive")] });
    expect(await runUpdate({ develop: true }, d)).toBe(0);
    expect(d.lines.join()).toMatch(/already on develop 4f74d16f/);
    expect([d.built, d.ran, d.errs]).toEqual([[], [], []]);
  });

  it("refuses before it builds: linked checkout, live crews, --to, --check", async () => {
    const live = async () => [h("crew", "p", "c1", "alive")];
    for (const [opts, over, why] of [
      [{}, { modulePath: DEV }, /dev\/linked\/git/],
      [{}, { health: live }, /live crew/],
      [{ to: "0.30.0" }, {}, /--to/],
      [{ check: true }, {}, /--check/],
    ] as const) {
      const d = develop(over);
      expect(await runUpdate({ develop: true, ...opts }, d)).toBe(1);
      expect(d.errs.join()).toMatch(why);
      expect([d.built, d.ran]).toEqual([[], []]);
    }
    const forced = develop({ health: live });
    expect(await runUpdate({ develop: true, force: true }, forced)).toBe(0);
  });

  it("installs nothing when a crew started during the build", async () => {
    let asked = 0;
    const d = develop({ health: async () => (asked++ === 0 ? [] : [h("crew", "p", "c1", "alive")]) });
    expect(await runUpdate({ develop: true }, d)).toBe(1);
    expect(d.errs.join()).toMatch(/live crew/);
    expect(d.ran).toEqual([]);
  });

  it("--dry-run names the commit and builds nothing", async () => {
    const d = develop();
    expect(await runUpdate({ develop: true, dryRun: true }, d)).toBe(0);
    expect(d.lines.join("\n")).toMatch(/4f74d16f[\s\S]*pnpm add -g [\s\S]*squadrant heal daemon/);
    expect([d.built, d.ran]).toEqual([[], []]);
  });

  it("changes nothing when develop cannot be reached or does not build", async () => {
    for (const broken of ["newest", "build", "packInstalled"] as const) {
      const d = develop();
      d.develop = { ...d.develop, [broken]: () => { throw new Error("no network"); } };
      expect(await runUpdate({ develop: true }, d)).toBe(1);
      expect(d.errs.join()).toMatch(/no network[\s\S]*nothing was installed/);
      expect(d.ran).toEqual([]);
    }
  });

  it("puts the previous build back when the daemon does not answer", async () => {
    let healed = 0;
    const d = develop({}, (argv) => { if (argv[1] === "heal") healed++; return false; });
    d.health = async () => (healed === 1 ? null : []);
    expect(await runUpdate({ develop: true }, d)).toBe(1);
    expect(d.ran).toEqual([INSTALL, VERSION, HEAL, BACK, VERSION, HEAL]);
    expect(d.errs.join("\n")).toMatch(/did not answer/);
    expect(d.lines.join("\n")).toMatch(/back on 0\.38\.0/);
  });

  it("puts the previous build back when the install, the check or the restart fails", async () => {
    for (const step of ["add", "--version", "heal"]) {
      let failed = false;
      const d = develop({}, (argv) => argv[1] === step && !failed && (failed = true));
      expect(await runUpdate({ develop: true }, d)).toBe(1);
      expect(d.ran.slice(-3)).toEqual([BACK, VERSION, HEAL]);
      expect(d.lines.join("\n")).toMatch(/back on 0\.38\.0/);
    }
  });

  it("says what to run by hand when going back fails too", async () => {
    const d = develop({}, (argv) => argv[1] === "heal");
    expect(await runUpdate({ develop: true }, d)).toBe(1);
    expect(d.errs.at(-1)).toContain(`${BACK.join(" ")} && ${HEAL.join(" ")}`);
  });
});

describe("runUpdate --develop with npm: the folder is swapped", () => {
  const OLD = "0.38.0-dev.g11111111", HOUR = 3_600_000;
  let root: string, pkgRoot: string, now: number;
  let quiet: Awaited<ReturnType<SwapDeps["quiet"]>>;
  let did: string[];
  /** What the daemon runs: the file that was installed at its last start. */
  let daemon: string;

  const put = (dir: string, version: string, code: string, more: object = {}) => {
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version, bin: { squadrant: "dist/index.js" }, dependencies: { chalk: "^5" }, ...more }));
    fs.writeFileSync(path.join(dir, "dist", "squadrantd.js"), code);
  };
  const live = () => fs.readFileSync(path.join(pkgRoot, "dist", "squadrantd.js"), "utf-8");
  const state = () => readUpdateState(root);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "swap-"));
    pkgRoot = path.join(root, "lib", "node_modules", "squadrant");
    now = Date.parse("2027-01-10T12:00:00Z");
    quiet = { crews: [], steps: [] };
    did = [];
    daemon = "old daemon";
    put(pkgRoot, OLD, "old daemon");
  });

  /** `code`: the daemon file of the new build. */
  function npm(code: string, over: Partial<UpdateDeps> & { more?: object; on?: boolean; broken?: boolean; says?: string } = {}) {
    const d = deps({
      modulePath: path.join(pkgRoot, "dist", "index.js"), current: versionIn(pkgRoot), now: () => now, sleep: async (ms: number) => { now += ms; },
      health: async () => (over.broken && daemon === code ? null : [h("captain", "alpha", "cap", "alive")]),
      exec: (argv: string[]) => { did.push(argv.slice(2).join(" ")); return `${over.says ?? versionIn(pkgRoot)}\n`; },
      develop: { newest: () => COMMIT, tarball: (v) => v, build: () => { did.push("build"); return DEV_VERSION; }, packInstalled: () => { throw new Error("not for npm"); }, stage: (v) => put(stagedPackage(pkgRoot), v, code, over.more) },
      swap: { pkgRoot, stateRoot: root, quiet: async () => quiet, restart: () => { did.push("restart"); daemon = live(); }, notify: (t) => { did.push(`notify ${t}`); }, on: () => over.on ?? true },
      ...over,
    });
    return d;
  }

  it("the same daemon: installed while crews are live, without a restart, and the build before is kept", async () => {
    quiet = { crews: ["p/c1"], steps: ["p/t1"] };
    const d = npm("old daemon");
    expect(await runUpdate({ develop: true, auto: true }, d)).toBe(0);
    expect(did).toEqual(["build", "--version"]);
    expect([versionIn(pkgRoot), versionIn(previousFolder(pkgRoot))]).toEqual([DEV_VERSION, OLD]);
    expect(state()).toMatchObject({ last: { from: OLD, to: DEV_VERSION, daemon: false, captains: ["alpha"] }, newest: COMMIT });
    expect(state().restartedAt).toBeUndefined();
    expect(state().log!.at(-1)!.text).toMatch(/develop 4f74d16f was installed without a restart/);
    expect(d.lines.join("\n")).toMatch(/squadrant patrol back[\s\S]*alpha/);
  });

  it("a daemon with other packages below it counts as another one", async () => {
    expect(await runUpdate({ develop: true, auto: true }, npm("old daemon", { more: { dependencies: { chalk: "^6" } } }))).toBe(0);
    expect(did).toEqual(["build", "--version", "restart"]);
  });

  it("another daemon: waits for live crews and running steps, then restarts it", async () => {
    quiet = { crews: ["p/c1"], steps: [] };
    expect(await runUpdate({ develop: true, auto: true }, npm("new daemon"))).toBe(0);
    expect([versionIn(pkgRoot), daemon]).toEqual([OLD, "old daemon"]);
    expect(state().waits).toEqual({ commit: COMMIT, since: now, why: "1 crew is live (p/c1)" });
    const since = now;
    now += HOUR;
    quiet = { crews: [], steps: ["p/t1"] };
    await runUpdate({ develop: true, auto: true }, npm("new daemon"));
    expect(state().waits).toEqual({ commit: COMMIT, since, why: "steps run for p/t1" });
    expect(state().log).toHaveLength(1);
    quiet = { crews: [], steps: [] };
    expect(await runUpdate({ develop: true, auto: true }, npm("new daemon"))).toBe(0);
    expect([versionIn(pkgRoot), daemon]).toEqual([DEV_VERSION, "new daemon"]);
    expect(state().waits).toBeUndefined();
    expect(state().restartedAt).toBeGreaterThanOrEqual(now - 1000);
  });

  it("from Patrol at most one restart in 4 hours; by hand and with --force there is no such wait", async () => {
    changeUpdateState(root, (s) => { s.restartedAt = now - 3 * HOUR; });
    await runUpdate({ develop: true, auto: true }, npm("new daemon"));
    expect(state().waits!.why).toMatch(/was restarted for an update/);
    expect(await runUpdate({ develop: true }, npm("new daemon"))).toBe(0);
    expect(daemon).toBe("new daemon");
    expect(state().waits).toBeUndefined();
  });

  it("by hand it refuses while something would be cut off, and --force goes on", async () => {
    quiet = { crews: ["p/c1"], steps: [] };
    const d = npm("new daemon");
    expect(await runUpdate({ develop: true }, d)).toBe(1);
    expect(d.errs.join()).toMatch(/changes the daemon, and 1 crew is live.*--force/);
    expect(versionIn(pkgRoot)).toBe(OLD);
    expect(await runUpdate({ develop: true, force: true }, npm("new daemon"))).toBe(0);
    expect(daemon).toBe("new daemon");
  });

  it("a daemon that does not answer: by hand the update goes on, from Patrol it waits", async () => {
    quiet = null;
    await runUpdate({ develop: true, auto: true }, npm("new daemon"));
    expect(state().waits!.why).toBe("the daemon does not answer");
    expect(await runUpdate({ develop: true }, npm("new daemon"))).toBe(0);
  });

  it("from Patrol nothing on a release, with the setting off, after a stop, or to the build that was taken back", async () => {
    for (const [name, over, change] of [
      ["release", { current: "0.38.0" }, () => {}],
      ["off", { on: false }, () => {}],
      ["stopped", {}, (s) => { s.stopped = { at: 1, bad: "x", back: OLD, why: "" }; }],
      ["taken back", {}, (s) => { s.bad = "4f74d16f"; }],
    ] as [string, Partial<UpdateDeps> & { on?: boolean }, Parameters<typeof changeUpdateState>[1]][]) {
      changeUpdateState(root, (s) => { delete s.stopped; delete s.bad; change(s); });
      const d = npm("new daemon", over);
      expect(await runUpdate({ develop: true, auto: true }, d)).toBe(0);
      expect(d.lines.join()).toContain(name);
    }
    expect(did).toEqual([]);
    expect(await runUpdate({ auto: true }, npm("x"))).toBe(1);
  });

  it("a daemon that does not answer on the new build: the build before is back, nothing is updated any more, the operator is told", async () => {
    const failed: string[] = [];
    const d = npm("new daemon", { broken: true, failed: (w, e, local) => { failed.push(`${w} | ${(e as Error).message} | ${local}`); } });
    expect(await runUpdate({ develop: true, auto: true }, d)).toBe(1);
    expect([versionIn(pkgRoot), daemon, live()]).toEqual([OLD, "old daemon", "old daemon"]);
    expect(did.at(-1)).toMatch(/^notify squadrant 0\.38\.0-dev\.g4f74d16f does not work here: the daemon did not answer.*g11111111 runs again/);
    expect(state()).toMatchObject({ stopped: { bad: DEV_VERSION, back: OLD }, bad: "4f74d16f" });
    expect(failed).toEqual([`an update was taken back: the daemon did not answer | the daemon did not answer within 15 s of the restart. ${DEV_VERSION} was installed, ${OLD} is back | local`]);
    expect(fs.existsSync(previousFolder(pkgRoot))).toBe(false);
  });

  it("a build that says another version is taken back without a restart when the daemon is the same", async () => {
    const d = npm("old daemon", { says: "9.9.9", health: async () => null });
    expect(await runUpdate({ develop: true }, d)).toBe(1);
    expect(d.lines.at(-1)).toMatch(/back on/);
    expect(did).not.toContain("restart");
    expect(versionIn(pkgRoot)).toBe(OLD);
  });

  it("a swap that cannot be done leaves the installed one and its record as they were", async () => {
    changeUpdateState(root, (s) => { s.last = { at: 1, from: "a", to: OLD, daemon: false, captains: [] }; });
    const d = npm("old daemon", { more: { bin: { other: "x.js" } } });
    expect(await runUpdate({ develop: true, auto: true }, d)).toBe(1);
    expect(d.errs.join()).toMatch(/installed by npm once.*is still installed/);
    expect([versionIn(pkgRoot), state().last!.to]).toEqual([OLD, OLD]);
  });

  it("a build that fails installs nothing", async () => {
    const d = npm("x");
    d.develop.stage = () => { throw new Error("no space left"); };
    expect(await runUpdate({ develop: true, auto: true }, d)).toBe(1);
    expect(d.errs.join()).toMatch(/no space left.*nothing was installed/);
    expect(live()).toBe("old daemon");
  });

  it("--dry-run says what it would do and does nothing", async () => {
    const d = npm("new daemon");
    expect(await runUpdate({ develop: true, dryRun: true }, d)).toBe(0);
    expect(d.lines.join("\n")).toMatch(/4f74d16f[\s\S]*restart the daemon if the new build changes it/);
    expect(did).toEqual([]);
  });

  describe("taken back later", () => {
    const back = (o: Parameters<typeof takeBack>[1] = { recent: true, always: true }) =>
      takeBack("the daemon kept crashing", o, { pkgRoot, stateRoot: root, now: () => now, restart: () => { did.push("restart"); daemon = live(); }, answers: async () => true });

    it("the build before is back with a restart, once; what is broken in the new one does not matter", async () => {
      await runUpdate({ develop: true, auto: true }, npm("new daemon"));
      fs.writeFileSync(path.join(pkgRoot, "package.json"), "{ broken");
      fs.rmSync(path.join(pkgRoot, "dist"), { recursive: true });
      expect(await back()).toEqual({ bad: DEV_VERSION, back: OLD, answers: true });
      expect([versionIn(pkgRoot), daemon]).toEqual([OLD, "old daemon"]);
      expect(state()).toMatchObject({ stopped: { bad: DEV_VERSION, back: OLD, why: "the daemon kept crashing" }, bad: "4f74d16f" });
      expect(fs.readdirSync(path.dirname(pkgRoot)).filter((f) => f !== ".squadrant-next")).toEqual(["squadrant"]);
      expect(await back()).toBeUndefined();
    });

    it("by Patrol not an update of more than a day ago; by the operator it is", async () => {
      await runUpdate({ develop: true, auto: true }, npm("old daemon"));
      now += 25 * HOUR;
      did = [];
      expect(await back()).toBeUndefined();
      expect(await back({})).toMatchObject({ back: OLD });
      expect(did).toEqual([]);
    });

    it("not when something else was installed since", async () => {
      await runUpdate({ develop: true, auto: true }, npm("new daemon"));
      put(pkgRoot, "0.39.0", "release");
      expect(await back()).toBeUndefined();
      expect(live()).toBe("release");
    });
  });
});

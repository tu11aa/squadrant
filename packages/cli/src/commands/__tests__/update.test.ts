import { describe, it, expect, vi } from "vitest";
import type { ComponentHealth } from "@squadrant/core";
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
    develop: { newest: () => COMMIT, tarball: (v: string) => `/b/squadrant-${v}.tgz`, build: () => DEV_VERSION, packInstalled: () => "/b/squadrant-0.38.0.tgz" },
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

describe("runUpdate --develop", () => {
  const INSTALL = ["npm", "i", "-g", `squadrant@file:/b/squadrant-${DEV_VERSION}.tgz`];
  const BACK = ["npm", "i", "-g", "squadrant@file:/b/squadrant-0.38.0.tgz"];
  const VERSION = ["squadrant", "--version"];
  const HEAL = ["squadrant", "heal", "daemon"];

  /** `squadrant --version` answers with what was installed last. */
  function develop(over: Partial<UpdateDeps> = {}, fail: (argv: string[]) => boolean = () => false) {
    const built: string[] = [];
    let installed = "0.38.0";
    const d = deps({
      exec: (argv: string[]) => {
        d.ran.push(argv);
        if (fail(argv)) throw new Error("boom");
        if (argv[1] === "i") installed = argv[3].replace(/^.*squadrant-|\.tgz$/g, "");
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
    expect(d.lines.join("\n")).toMatch(/4f74d16f[\s\S]*npm i -g [\s\S]*squadrant heal daemon/);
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
    for (const step of ["i", "--version", "heal"]) {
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

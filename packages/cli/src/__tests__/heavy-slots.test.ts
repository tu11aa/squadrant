// The parts around the test slots: settings, `squadrant slots`, and the PATH line of a session (t103).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changeHeavy, getDefaultConfig, heavySettings, readHeavySlots, type SquadrantConfig } from "@squadrant/shared";
import { parsePriority, runSlotsSet, slotsText } from "../commands/slots.js";
import { putShimsOnPath, slotSession } from "../lib/shims-on-path.js";
// @ts-expect-error plain JavaScript, shipped as it is
import { inOrder, readSettings } from "../../../../shims/slot.mjs";

const SLOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../shims/slot.mjs");
let dir: string, file: string;
const config = (heavy?: SquadrantConfig["defaults"]["heavy"]): SquadrantConfig => {
  const c = getDefaultConfig();
  for (const p of ["web", "api", "docs"]) c.projects[p] = { path: path.join(dir, p), captainName: p, spokeVault: "", host: "local" };
  if (heavy) c.defaults.heavy = heavy;
  return c;
};
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadrant-heavy-")); file = path.join(dir, "config.json"); });
afterEach(() => { delete process.env.SQUADRANT_CONFIG; fs.rmSync(dir, { recursive: true, force: true }); });

describe("the settings", () => {
  it("start with 2 slots, on, all projects equal", () => {
    expect(heavySettings(config())).toEqual({ mode: "on", slots: 2, workers: 4, priority: {} });
  });
  it("are written by `slots set`, a level at a time, and normal takes the entry away", () => {
    fs.writeFileSync(file, JSON.stringify(config()));
    runSlotsSet({ slots: "3", priority: ["web=high", "docs=Low"] }, file);
    runSlotsSet({ priority: ["docs=normal"], workers: "2" }, file);
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as SquadrantConfig;
    expect(saved.defaults.heavy).toEqual({ slots: 3, workers: 2, priority: { web: "high" } });
    expect(Object.keys(saved.projects)).toEqual(["web", "api", "docs"]);
  });
  it.each([[{ slots: "0" }, "slots"], [{ slots: "two" }, "slots"], [{ workers: "99" }, "workers"], [{ mode: "maybe" }, "on"], [{ priority: ["nope=high"] }, "unknown project 'nope'"], [{ priority: ["web=first"] }, "high, normal or low"], [{ priority: ["web"] }, "<project>="], [{}, "nothing to set"]])("refuse %j and change nothing", (o, words) => {
    fs.writeFileSync(file, JSON.stringify(config()));
    const before = fs.readFileSync(file, "utf8");
    expect(() => runSlotsSet(o, file)).toThrow(words);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });
  it("are read the same way by the queue and by squadrant", () => {
    process.env.SQUADRANT_CONFIG = file;
    const all: SquadrantConfig["defaults"]["heavy"][] = [undefined, {}, { mode: "off" }, { slots: 5, workers: 1, priority: { web: "high" } }, { slots: -1, workers: 1.5 }, { priority: { gone: "high", api: "normal", docs: "low" } }];
    for (const heavy of all) {
      fs.writeFileSync(file, JSON.stringify(config(heavy)));
      const { commands, ...rest } = readSettings();
      expect(rest).toEqual(heavySettings(config(heavy)));
      expect(commands).toContain("vitest");
    }
    // A project that was removed keeps no slot free.
    expect(readSettings().priority).toEqual({ docs: "low" });
  });
  it("read a priority as project=level", () => expect(parsePriority(["a=b=high"])).toEqual({ "a=b": "high" }));
  it("take no change half way", () => {
    const c = config();
    expect(() => changeHeavy(c, { slots: 3, priority: { nope: "high" } })).toThrow();
    expect(c.defaults.heavy).toBeUndefined();
  });
});

describe("what runs and waits", () => {
  it("reads what the real queue writes, in the order it goes", async () => {
    const settings = heavySettings(config({ slots: 1, priority: { web: "high" } }));
    fs.writeFileSync(file, JSON.stringify(config({ slots: 1, priority: { web: "high" } })));
    const state = path.join(dir, "state"), slots = path.join(state, "heavy-slots");
    const env: NodeJS.ProcessEnv = { ...process.env, SQUADRANT_CONFIG: file, SQUADRANT_STATE_DIR: state, SQUADRANT_SLOT_POLL_MS: "30" };
    delete env.SQUADRANT_SLOT;
    const start = (project: string) => spawn(process.execPath, [SLOT, "--", process.execPath, "-e", "setInterval(()=>{},1000)"], { env: { ...env, SQUADRANT_SLOT_PROJECT: project, SQUADRANT_SLOT_SESSION: "crew x" }, stdio: "ignore" });
    const until = async (ok: () => boolean) => { for (const end = Date.now() + 10_000; !ok(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("timed out"); };
    const all = [start("docs")];
    try {
      await until(() => readHeavySlots(settings, slots).running.length === 1);
      all.push(start("api"));
      await until(() => readHeavySlots(settings, slots).waiting.length === 1);
      all.push(start("web"));
      await until(() => readHeavySlots(settings, slots).waiting.length === 2);
      const now = readHeavySlots(settings, slots);
      expect(now.running.map((e) => [e.project, e.session, e.cwd])).toEqual([["docs", "crew x", process.cwd()]]);
      expect(now.waiting.map((e) => e.project)).toEqual(["web", "api"]);
      const raw = fs.readdirSync(slots).filter((f) => f.startsWith("wait-")).map((f) => JSON.parse(fs.readFileSync(path.join(slots, f), "utf8")));
      expect(inOrder(raw, settings).map((w: { project: string }) => w.project)).toEqual(["web", "api"]);
      const text = slotsText(settings, now);
      expect(text).toContain("1 of 1 test slots in use, 2 waiting");
      expect(text).toMatch(/next 1\s+web · crew x/);
      expect(text).toContain("web high, all others normal");
    } finally {
      for (const c of all) c.kill("SIGTERM");
      await until(() => all.every((c) => c.exitCode !== null || c.signalCode !== null));
    }
    expect(readHeavySlots(settings, slots)).toEqual({ running: [], waiting: [] });
  }, 20_000);
  it("shows nothing when nothing ran, and leaves out what is dead", () => {
    expect(readHeavySlots(heavySettings(config()), path.join(dir, "none"))).toEqual({ running: [], waiting: [] });
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    fs.writeFileSync(path.join(dir, "slot-0.json"), JSON.stringify({ pid: gone, child: gone, at: 1 }));
    fs.writeFileSync(path.join(dir, "wait-1.json"), JSON.stringify({ pid: process.pid, since: 1, seen: 1 }));
    expect(readHeavySlots(heavySettings(config()), dir)).toEqual({ running: [], waiting: [] });
  });
});

describe("the PATH line of a session", () => {
  const crew = { SQUADRANT_CREW_TASK_ID: "x", SQUADRANT_CREW_PROJECT: "web" };
  const shims = () => { const d = path.join(dir, "it's shims"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "_shim"), ""); return d; };
  const envFile = () => path.join(dir, "env.sh");
  const put = (env: NodeJS.ProcessEnv, c = config()) => putShimsOnPath({ CLAUDE_ENV_FILE: envFile(), ...env }, () => c, shims());

  it("puts the shims first and names the project, also in a folder with a quote in its name", () => {
    expect(put(crew)).toBe(true);
    const r = spawnSync("sh", ["-c", `. "$1"; echo "$PATH|$SQUADRANT_SLOT_PROJECT|$SQUADRANT_SLOT_SESSION"`, "sh", envFile()], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    expect(r.stdout).toBe(`${path.join(dir, "it's shims")}:/usr/bin:/bin|web|crew\n`);
  });
  it("is written once while Claude keeps the file, and again when it was emptied", () => {
    put(crew);
    const once = fs.readFileSync(envFile(), "utf8");
    expect(put(crew)).toBe(false);
    expect(fs.readFileSync(envFile(), "utf8")).toBe(once);
    fs.writeFileSync(envFile(), "export OTHER=1\n");
    expect(put(crew)).toBe(true);
    expect(fs.readFileSync(envFile(), "utf8")).toBe(`export OTHER=1\n${once}`);
  });
  it("is not written for an ordinary session, when off, without shims, or without the file of Claude", () => {
    expect(put({})).toBe(false);
    expect(put(crew, config({ mode: "off" }))).toBe(false);
    expect(putShimsOnPath({ CLAUDE_ENV_FILE: envFile(), ...crew }, () => config(), path.join(dir, "none"))).toBe(false);
    expect(putShimsOnPath(crew, () => config(), shims())).toBe(false);
    expect(fs.existsSync(envFile())).toBe(false);
  });
  it("knows every kind of session of squadrant", () => {
    const who = (env: NodeJS.ProcessEnv, cwd = "/w/web-fix-login") => slotSession(env, () => config(), cwd);
    expect(who(crew)).toEqual({ project: "web", session: "crew fix-login" });
    expect(who({ SQUADRANT_SIDE_PROJECT: "api", SQUADRANT_SIDE_NAME: "t7-x", SQUADRANT_PLANNER_TASK: "t7", SQUADRANT_PLANNER_ROLE: "captain" })).toEqual({ project: "api", session: "captain t7" });
    expect(who({ SQUADRANT_SIDE_PROJECT: "api", SQUADRANT_SIDE_NAME: "look" })).toEqual({ project: "api", session: "side session look" });
    expect(who({ SQUADRANT_ROLE: "thread", SQUADRANT_THREAD_PROJECT: "docs" })).toEqual({ project: "docs", session: "thread" });
    expect(who({ SQUADRANT_ROLE: "captain" })).toMatchObject({ session: "captain" });
    expect(who({})).toBeUndefined();
  });
});

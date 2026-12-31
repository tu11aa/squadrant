// t35: what the Settings tab changes: the numbers in the config and the operator's done.yaml.
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SquadrantConfig } from "@squadrant/shared";
import { createPlanner, type PlannerHost } from "../runtime.js";
import { plannerSettings, withSettings } from "../settings.js";
import { CMD, OP, WED } from "./helpers.js";

const REVIEWED = "# mine\npre-done:\n  - name: Review\n    run: \"true\"\n    review: true\ndone:\n  - run: \"true\"\n";
const cfg = (planner?: object) => ({ projects: {}, defaults: { maxCrew: 5, ...(planner ? { planner } : {}) } }) as unknown as SquadrantConfig;

function setup() {
  const root = mkdtempSync(join(tmpdir(), "settings-"));
  const s = { config: { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true } }, defaults: { maxCrew: 5, planner: { morningAt: "07:00" } } } as unknown as SquadrantConfig, now: WED };
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => s.config, now: () => (s.now += 1000), log: () => {}, crew: () => undefined, activity: () => undefined, bind: () => {}, host: () => ({ sessions: () => [] }) as unknown as PlannerHost, intoRole: () => {},
    toCommander: async () => {}, toOperator: () => {}, morning: () => {}, crewTier: () => "alert_only", saveConfig: (c) => { s.config = c; }, power: { can: true, keep: () => {}, read: async () => ({ onBattery: true, percent: 40 }) },
  });
  const file = join(root, "docs/alpha/done.yaml");
  const write = (t: string) => { mkdirSync(join(root, "docs/alpha"), { recursive: true }); writeFileSync(file, t); };
  const act = (a: object, by: object = OP) => planner.act("alpha", a, by);
  const last = () => planner.events("alpha").at(-1)!;
  return { s, planner, file, write, act, last };
}

describe("the numbers", () => {
  it("have their defaults, also for a value that makes no sense", () => {
    expect(plannerSettings(cfg())).toEqual({ sessions: 3, waitMinutes: 15, keepAwake: true, patrolMinutes: 30 });
    expect(plannerSettings(cfg({ automatic: { sessions: 0, waitMinutes: "x" }, patrol: { everyMinutes: 0 } }))).toEqual({ sessions: 3, waitMinutes: 15, keepAwake: true, patrolMinutes: 30 });
  });
  it("are written beside everything else, and only in their range", () => {
    const was = cfg({ morningAt: "07:00", automatic: { sessions: 2 }, patrol: { limitSeconds: 60 } });
    expect(withSettings(was, { waitMinutes: 20, patrolMinutes: 45 }).defaults).toEqual({ maxCrew: 5, patrolEveryMinutes: 45, planner: { morningAt: "07:00", automatic: { sessions: 2, waitMinutes: 20 }, patrol: { limitSeconds: 60 } } });
    expect(was.defaults.planner!.automatic).toEqual({ sessions: 2 });
    for (const bad of [{ sessions: 0 }, { sessions: 2.5 }, { waitMinutes: 999 }, { patrolMinutes: 1 }]) expect(() => withSettings(was, bad)).toThrow(/whole number from/);
  });
  it("are the operator's to change, and in the history", async () => {
    const x = setup();
    expect(() => x.act({ type: "settings.set", sessions: 5 }, CMD)).toThrow(/operator's decision/);
    expect(x.act({ type: "settings.set", sessions: 5, keepAwake: false }).message).toBe("Saved. sessions at work at once: 5, keep the machine awake: off.");
    expect(x.last()).toMatchObject({ kind: "settings.changed", by: { role: "operator" } });
    expect(await x.planner.settings("alpha")).toMatchObject({ settings: { sessions: 5, keepAwake: false }, mac: true, power: { onBattery: true, percent: 40 } });
    expect(() => x.act({ type: "settings.set", sessions: 99 })).toThrow(/from 1 to 12/);
    expect(() => x.act({ type: "settings.set" })).toThrow(/which setting/);
  });
});

describe("done.yaml", () => {
  it("is shown with its steps, or with the reason why it cannot be used", async () => {
    const x = setup();
    expect((await x.planner.settings("alpha")).file).toMatchObject({ path: x.file, text: "", pre: [], done: [] });
    x.write(REVIEWED);
    expect((await x.planner.settings("alpha")).file).toEqual({ path: x.file, text: REVIEWED, pre: [{ name: "Review", review: true }], done: [{ name: "true" }] });
    x.write("pre-done:\n  - runs: x\n");
    expect((await x.planner.settings("alpha")).file.error).toBe("done.yaml: pre-done step 1: does not know 'runs'. Known: name, run, session, check, timeout, review, stack");
  });
  it("is checked without being written", () => {
    const x = setup();
    expect(x.planner.checkWorkflow("alpha", REVIEWED).message).toBe("The file can be used: 1 step before review, 1 step of Done.");
    expect(x.planner.checkWorkflow("alpha", "done:\n  - run: x\n").message).toMatch(/no review step, so Automatic would go back to Manual/);
    expect(() => x.planner.checkWorkflow("alpha", "done: 1")).toThrow("done.yaml: 'done:' must be a list");
    expect(existsSync(x.file)).toBe(false);
  });
  it("is saved byte for byte with one backup, and a text that cannot be used never", () => {
    const x = setup();
    x.act({ type: "workflow.save", text: REVIEWED, was: "" });
    expect(readFileSync(x.file, "utf-8")).toBe(REVIEWED); expect(existsSync(`${x.file}.bak`)).toBe(false);
    const next = REVIEWED.replace("# mine", "# mine, changed");
    expect(x.act({ type: "workflow.save", text: next, was: REVIEWED }).message).toBe("Saved. 1 step before review, 1 step of Done.");
    expect(readFileSync(`${x.file}.bak`, "utf-8")).toBe(REVIEWED);
    expect(() => x.act({ type: "workflow.save", text: "done:\n  - runs: x\n", was: next })).toThrow(/does not know 'runs'/);
    expect(readFileSync(x.file, "utf-8")).toBe(next);
    expect(x.last()).toMatchObject({ kind: "workflow.saved" });
  });
  it("is not written over when it changed on disk meanwhile", () => {
    const x = setup();
    x.write("done:\n  - run: by hand\n");
    expect(() => x.act({ type: "workflow.save", text: REVIEWED, was: "done:\n  - run: old\n" })).toThrow(/changed on disk/);
    expect(readFileSync(x.file, "utf-8")).toContain("by hand");
  });
  it("without its review step takes Automatic back to Manual", () => {
    const x = setup();
    x.write(REVIEWED); x.act({ type: "mode.set", mode: "automatic" });
    const without = "done:\n  - run: \"true\"\n";
    expect(x.act({ type: "workflow.save", text: without, was: REVIEWED }).message).toMatch(/went back to Manual/);
    expect(x.planner.board().projects[0].mode).toBeUndefined();
  });
  it("is the operator's: no session changes it", () => {
    const x = setup();
    expect(() => x.act({ type: "workflow.save", text: REVIEWED, was: "" }, CMD)).toThrow(/operator's decision/);
    expect(() => x.act({ type: "workflow.save", text: REVIEWED, was: "" }, { role: "session", via: "mcp" })).toThrow("refused");
  });
});

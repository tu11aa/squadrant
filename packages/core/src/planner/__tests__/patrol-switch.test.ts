// Patrol's switch and the two modes, as the daemon keeps them.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SquadrantConfig } from "@squadrant/shared";
import { createPlanner, type PlannerHost } from "../runtime.js";
import { createPlannerStore } from "../store.js";
import { OP, WED } from "./helpers.js";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "patrol-switch-"));
  const s = { now: WED, config: { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true } }, defaults: {} } as unknown as SquadrantConfig };
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => s.config, now: () => (s.now += 1000), log: () => {}, crew: () => undefined, activity: () => undefined, bind: () => {},
    host: () => ({ sessions: () => [], patrolNow: () => {} }) as unknown as PlannerHost, intoRole: () => {}, toCommander: async () => {}, toOperator: () => {}, morning: () => {}, crewTier: () => "alert_only",
  });
  mkdirSync(join(root, "docs/alpha"), { recursive: true });
  writeFileSync(join(root, "docs/alpha/done.yaml"), "pre-done:\n  - run: 'true'\n    review: true\n");
  const act = (a: object) => planner.act("alpha", a, OP);
  const mode = () => planner.board().projects[0].mode?.is ?? "manual";
  const off = () => { s.config.defaults.patrol = "off"; };
  return { s, root, planner, act, mode, off };
}

describe("the modes", () => {
  it("are two", () => {
    const x = setup();
    expect(() => x.act({ type: "mode.set", mode: "patrol" })).toThrow(/manual, automatic/);
  });
  it("reads a stored Patrol as Manual", () => {
    const x = setup();
    createPlannerStore({ stateRoot: join(x.root, "state"), docsRoot: join(x.root, "docs") }).patchMeta("alpha", { mode: { is: "patrol" as never, at: 1, by: OP as never } });
    expect(x.mode()).toBe("manual");
  });
  it("refuses Automatic and Run now while Patrol is off, and says so on the board", () => {
    const x = setup();
    x.off();
    expect(() => x.act({ type: "mode.set", mode: "automatic" })).toThrow(/Patrol is off/);
    expect(() => x.act({ type: "patrol.run" })).toThrow(/Patrol is off/);
    expect(x.planner.board().patrolOff).toBe(true);
    expect(x.planner.patrolFacts().projects).toEqual([]);
  });
  it("puts an Automatic project on Manual when Patrol was switched off by hand", () => {
    const x = setup();
    x.act({ type: "mode.set", mode: "automatic" });
    x.planner.tick();
    expect(x.mode()).toBe("automatic");
    x.off();
    x.planner.tick();
    expect(x.mode()).toBe("manual");
  });
});

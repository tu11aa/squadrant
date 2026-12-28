import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createPatrolWatch } from "../patrol-watch.js";

const MIN = 60_000;

describe("the daemon watching Patrol", () => {
  const setup = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-watch-"));
    const s = { now: 1000 * MIN, lastRun: 1000 * MIN as number | undefined, on: true, registered: true, started: 0 };
    const watch = createPatrolWatch({ stateRoot: root, now: () => s.now, on: () => s.on, registered: () => s.registered, start: () => { s.started++; }, lastRunAt: () => s.lastRun });
    const run = (minutes: number) => { for (let i = 0; i < minutes; i++) { s.now += MIN; watch.tick(); } };
    const faults = () => { try { return fs.readdirSync(path.join(root, "patrol", "inbox")).length; } catch { return 0; } };
    return { s, watch, run, faults };
  };
  it("starts it once after ten minutes without a run, and records a fault", () => {
    const x = setup();
    x.run(30);
    expect(x.s.started).toBe(1);
    expect(x.faults()).toBe(1);
  });
  it("leaves a running one alone, and one that is off or not registered", () => {
    for (const over of [{ on: false }, { registered: false }]) {
      const x = setup();
      Object.assign(x.s, over);
      x.run(30);
      expect(x.s.started).toBe(0);
    }
    const x = setup();
    for (let i = 0; i < 30; i++) { x.s.lastRun = x.s.now; x.run(1); }
    expect(x.s.started).toBe(0);
  });
  it("says that it is off at every tick while off, so that the gap is not counted", () => {
    let off = 0, on = false;
    const watch = createPatrolWatch({ stateRoot: "/nowhere", now: () => MIN, on: () => on, off: () => { off++; }, registered: () => true, start: () => {}, lastRunAt: () => undefined });
    watch.tick();
    watch.tick();
    on = true;
    watch.tick();
    expect(off).toBe(2);
  });
  it("counts from the wake, not from before the machine slept", () => {
    const x = setup();
    x.run(2);
    x.s.now += 600 * MIN;
    x.run(5);
    expect(x.s.started).toBe(0);
  });
});

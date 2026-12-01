import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePowerState, isLight, createLightModeWatcher, lightFromSnapshot, readLightMode, type PowerState } from "../daemon/power-mode.js";
import { createStatusObserver } from "../daemon/status-observer.js";

const IO = (v: string) => `  |   "AppleClamshellCausesSleep" = Yes\n  |   "AppleClamshellState" = ${v}`;
const PM = (s: string) => `Now drawing from '${s}'\n -InternalBattery-0 (id=1)\t50%; discharging`;

describe("parsePowerState", () => {
  it("reads lid + source from real macOS output", () => {
    expect(parsePowerState(IO("Yes"), PM("Battery Power"))).toEqual({ lidClosed: true, onBattery: true });
    expect(parsePowerState(IO("No"), PM("AC Power"))).toEqual({ lidClosed: false, onBattery: false });
    expect(parsePowerState(IO("Yes"), PM("AC Power"))).toEqual({ lidClosed: true, onBattery: false });
  });
  it("is null when a fact is missing (desktop Mac, odd output)", () => {
    expect(parsePowerState("", PM("AC Power"))).toBeNull();
    expect(parsePowerState(IO("Yes"), "")).toBeNull();
  });
  it("light only for lid closed AND battery", () => {
    expect(isLight({ lidClosed: true, onBattery: true })).toBe(true);
    expect(isLight({ lidClosed: true, onBattery: false })).toBe(false);
    expect(isLight({ lidClosed: false, onBattery: true })).toBe(false);
    expect(isLight(null)).toBe(false);
  });
});

function harness(samples: (PowerState | null)[], opts: { initialLight?: boolean } = {}) {
  const calls: boolean[] = [];
  const observer = { setPowerMode: vi.fn() };
  let i = 0;
  const w = createLightModeWatcher({
    observer, read: async () => samples[Math.min(i++, samples.length - 1)], onChange: (l) => { calls.push(l); }, ...opts,
  });
  return { w, calls, observer };
}
const LIGHT: PowerState = { lidClosed: true, onBattery: true };
const OPEN: PowerState = { lidClosed: false, onBattery: true };

describe("createLightModeWatcher", () => {
  it("debounces: one light sample is not enough, two are; notifies once", async () => {
    const { w, calls, observer } = harness([LIGHT, LIGHT, LIGHT, LIGHT]);
    await w.tick(true);
    expect(w.isLight()).toBe(false);
    await w.tick(true);
    expect(w.isLight()).toBe(true);
    await w.tick(true); await w.tick(true);
    expect(calls).toEqual([true]);
    expect(observer.setPowerMode).toHaveBeenCalledTimes(1);
  });
  it("a single flicker does not flip", async () => {
    const { w, calls } = harness([LIGHT, OPEN, LIGHT, OPEN]);
    for (let n = 0; n < 4; n++) await w.tick(true);
    expect(calls).toEqual([]);
  });
  it("leaves light mode after two normal samples and notifies", async () => {
    const { w, calls } = harness([OPEN, OPEN], { initialLight: true });
    await w.tick(true); await w.tick(true);
    expect(w.isLight()).toBe(false);
    expect(calls).toEqual([false]);
  });
  it("disabled counts as normal, so turning the feature off ends light mode", async () => {
    const read = vi.fn(async () => LIGHT);
    const calls: boolean[] = [];
    const w = createLightModeWatcher({ observer: { setPowerMode() {} }, read, onChange: (l) => { calls.push(l); }, initialLight: true });
    await w.tick(false); await w.tick(false);
    expect(read).not.toHaveBeenCalled();
    expect(calls).toEqual([false]);
  });
  it("unknown power state never enters light mode", async () => {
    const { w, calls } = harness([null, null, null]);
    for (let n = 0; n < 3; n++) await w.tick(true);
    expect(calls).toEqual([]);
  });
  it("a failing onChange is logged, not thrown", async () => {
    const log = vi.fn();
    const w = createLightModeWatcher({ observer: { setPowerMode() {} }, read: async () => LIGHT, onChange: () => { throw new Error("boom"); }, log });
    await w.tick(true);
    await expect(w.tick(true)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });
});

describe("status observer: machine.PowerMode", () => {
  const mk = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-"));
    let t = 1_000_000;
    const obs = createStatusObserver({ dir, suspensions: () => [], now: () => t });
    return { dir, obs, advance: (ms: number) => { t += ms; }, now: () => t };
  };
  it("opens an incident and a False condition, then closes both; idempotent", () => {
    const { obs } = mk();
    expect(lightFromSnapshot(obs.snapshot())).toBe(false);
    obs.setPowerMode(true, "light"); obs.setPowerMode(true, "light");
    expect(lightFromSnapshot(obs.snapshot())).toBe(true);
    expect(obs.snapshot().incidents.filter((i) => i.key === "machine:light-mode" && i.closedAt == null)).toHaveLength(1);
    obs.setPowerMode(false, "full");
    expect(lightFromSnapshot(obs.snapshot())).toBe(false);
    expect(obs.snapshot().incidents.find((i) => i.key === "machine:light-mode")?.closedAt).toBeTypeOf("number");
  });
  it("readLightMode reads the flushed file, and fails open when stale or missing", () => {
    const { dir, obs, now } = mk();
    const root = path.dirname(dir);
    expect(readLightMode(path.join(dir, "nope"))).toBe(false);
    obs.setPowerMode(true, "light");
    // dir is <root>/<mkdtemp>; readLightMode expects <stateRoot>/status/current.json
    const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pm-root-"));
    fs.mkdirSync(path.join(stateRoot, "status"));
    fs.copyFileSync(path.join(dir, "current.json"), path.join(stateRoot, "status", "current.json"));
    expect(readLightMode(stateRoot, now())).toBe(true);
    expect(readLightMode(stateRoot, now() + 121_000)).toBe(false);
    fs.writeFileSync(path.join(stateRoot, "status", "current.json"), "{not json");
    expect(readLightMode(stateRoot, now())).toBe(false);
    void root;
  });
});

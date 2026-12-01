// Lid-closed "light mode": a laptop with the lid closed and no charger (in a bag) must not run
// builds, full test suites or live checks. Coding and research are fine (inference is remote).
//
// This file only DETECTS and RECORDS. The state lives in the status observer as condition
// machine.PowerMode (no second status file); the host messages the captains on a change, and a
// PreToolUse hook reads the same condition (readLightMode) to deny heavy Bash commands.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { StatusObserver, StatusSnapshot } from "./status-observer.js";

export interface PowerState { lidClosed: boolean; onBattery: boolean }

/** Pure. null when either fact is missing (desktop Mac, non-macOS, odd output): unknown never means light. */
export function parsePowerState(ioregOut: string, pmsetOut: string): PowerState | null {
  const lid = /"AppleClamshellState"\s*=\s*(Yes|No)/.exec(ioregOut)?.[1];
  const src = /Now drawing from '(AC Power|Battery Power|UPS Power)'/.exec(pmsetOut)?.[1];
  if (!lid || !src) return null;
  return { lidClosed: lid === "Yes", onBattery: src === "Battery Power" };
}

export const runTool = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 2000, encoding: "utf8" }, (_e, out) => resolve(out ?? "")));

/** Reads lid + power source with the stock macOS tools (~0.3s together). */
export async function readPowerState(): Promise<PowerState | null> {
  if (process.platform !== "darwin") return null;
  const [io, pm] = await Promise.all([runTool("ioreg", ["-r", "-k", "AppleClamshellState", "-d", "4"]), runTool("pmset", ["-g", "batt"])]);
  return parsePowerState(io, pm);
}

export const isLight = (s: PowerState | null): boolean => !!s && s.lidClosed && s.onBattery;

export const LIGHT_MESSAGE =
  "Machine is in LIGHT MODE: the lid is closed and the laptop is on battery (likely in a bag, so heat matters). " +
  "Keep coding, reading, writing and researching. Do NOT start heavy work: builds, full test suites, live checks, " +
  "docker, long-running servers. Commit and push, let CI run it, and queue the heavy step for when the lid opens or " +
  "power returns. Pass this on to your crews. In Claude sessions heavy Bash commands are also denied by a guard.";
export const NORMAL_MESSAGE =
  "Machine is back to FULL POWER (lid open or charger connected). Light mode is off: builds, tests and live checks " +
  "are allowed again. Resume anything you deferred.";

export interface LightModeWatcherOpts {
  observer: Pick<StatusObserver, "setPowerMode">;
  read?: () => Promise<PowerState | null>;
  /** Called once per transition (after the observer is updated). Errors are logged, never thrown. */
  onChange: (light: boolean) => Promise<void> | void;
  log?: (m: string) => void;
  /** Consecutive agreeing samples needed to flip (debounce against a brief unplug or lid bump). Default 2. */
  samples?: number;
  initialLight?: boolean;
}

export interface LightModeWatcher {
  /** One poll. enabled=false counts as a normal sample, so turning the feature off ends light mode. */
  tick(enabled: boolean): Promise<void>;
  isLight(): boolean;
}

export function createLightModeWatcher(opts: LightModeWatcherOpts): LightModeWatcher {
  const read = opts.read ?? readPowerState;
  const need = Math.max(1, opts.samples ?? 2);
  const log = opts.log ?? (() => {});
  let light = opts.initialLight ?? false;
  let streak = 0;
  return {
    isLight: () => light,
    async tick(enabled) {
      let sample = false;
      if (enabled) {
        try { sample = isLight(await read()); } catch (e) { log(`power read failed: ${(e as Error).message}`); }
      }
      if (sample === light) { streak = 0; return; }
      if (++streak < need) return;
      streak = 0;
      light = sample;
      opts.observer.setPowerMode(light, light ? "lid closed on battery: light mode" : "lid open or charging: full power");
      log(`light mode ${light ? "ON" : "OFF"}`);
      try { await opts.onChange(light); } catch (e) { log(`light mode notify failed: ${(e as Error).message}`); }
    },
  };
}

/** Pure: is machine.PowerMode False in this snapshot. */
export function lightFromSnapshot(snap: Pick<StatusSnapshot, "conditions"> | undefined): boolean {
  return !!snap?.conditions.some((c) => c.subject === "machine" && c.type === "PowerMode" && c.status === "False");
}

/** Hook-side read of status/current.json. Missing, corrupt or stale (daemon gone) ⇒ false: fail open. */
export function readLightMode(stateRoot: string, now: number = Date.now(), maxAgeMs = 120_000): boolean {
  try {
    const snap = JSON.parse(readFileSync(join(stateRoot, "status", "current.json"), "utf8")) as StatusSnapshot;
    if (!Array.isArray(snap.conditions) || typeof snap.updatedAt !== "number" || now - snap.updatedAt > maxAgeMs) return false;
    return lightFromSnapshot(snap);
  } catch { return false; }
}

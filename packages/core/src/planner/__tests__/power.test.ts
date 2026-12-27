import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createPower, parsePower } from "../power.js";

describe("what pmset says", () => {
  it("on the charger, on battery, and on a Mac without one", () => {
    expect(parsePower("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t83%; charging; 0:40 remaining present: true\n")).toEqual({ onBattery: false, percent: 83 });
    expect(parsePower("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t12%; discharging; 0:40 remaining present: true\n")).toEqual({ onBattery: true, percent: 12 });
    expect(parsePower("Now drawing from 'AC Power'\n")).toEqual({ onBattery: false, percent: 100 });
    expect(parsePower("")).toBeUndefined();
  });
});

describe("keeping the machine awake", () => {
  const played = () => { const all: (EventEmitter & { kill: ReturnType<typeof vi.fn> })[] = []; const start = vi.fn(() => { const c = Object.assign(new EventEmitter(), { kill: vi.fn() }); all.push(c); return c as never; }); return { all, start }; };
  it("runs one caffeinate that ends with the daemon, and ends it when nothing is left", () => {
    const { all, start } = played();
    const p = createPower({ platform: "darwin", pid: 42, start });
    p.keep(false); expect(start).not.toHaveBeenCalled();
    p.keep(true); p.keep(true);
    expect(start.mock.calls).toEqual([["caffeinate", ["-is", "-w", "42"]]]);
    p.keep(false); p.keep(false); expect(all[0].kill).toHaveBeenCalledTimes(1);
    p.keep(true); expect(start).toHaveBeenCalledTimes(2);
  });
  it("starts another when it was ended from outside", () => {
    const { all, start } = played();
    const p = createPower({ platform: "darwin", start });
    p.keep(true); all[0].emit("exit"); p.keep(true);
    expect(start).toHaveBeenCalledTimes(2);
  });
  it("does nothing on another system", async () => {
    const { start } = played();
    const p = createPower({ platform: "linux", start });
    p.keep(true); expect(start).not.toHaveBeenCalled(); expect(await p.read()).toBeUndefined();
  });
});

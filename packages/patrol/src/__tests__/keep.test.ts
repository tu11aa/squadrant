import { describe, expect, it } from "vitest";
import { keepRunning, type KeepState, type KeepSeen } from "../index.js";

const MIN = 60_000;
/** Runs a minute apart; each step says what is seen. */
function play(steps: (Partial<KeepSeen> & { after?: number })[]) {
  let state: KeepState | undefined;
  let now = 1_000 * MIN;
  return steps.map((s) => {
    now += s.after ?? MIN;
    const out = keepRunning(state, { registered: true, answers: true, busy: false, runs: 1, ...s, now });
    state = out.state;
    return out.do.join("+") || "-";
  });
}
const down = { answers: false };

describe("keeping the daemon running", () => {
  it("restarts it after two silent runs, at most twice, then tells the operator once", () => {
    expect(play([{}, down, down, down, down, down, down])).toEqual(["-", "-", "restart", "restart", "tell", "-", "-"]);
  });
  it("says that a restart helped, and starts over for the next time", () => {
    expect(play([{}, down, down, {}, down, down])).toEqual(["-", "-", "restart", "repaired", "-", "restart"]);
  });
  it("one silent run is nothing", () => {
    expect(play([{}, down, {}, down, {}])).toEqual(["-", "-", "-", "-", "-"]);
  });
  it("three starts in five minutes: one notice and no restarts", () => {
    expect(play([{ runs: 1 }, { runs: 4, answers: false }, { runs: 9, answers: false }, { runs: 15, answers: false }])).toEqual(["-", "tell", "-", "-"]);
  });
  it("its own two restarts are not a crash loop", () => {
    expect(play([{ runs: 1 }, { ...down, runs: 1 }, { ...down, runs: 1 }, { ...down, runs: 2 }, { ...down, runs: 3 }])).toEqual(["-", "-", "restart", "restart", "tell"]);
  });
  it("leaves alone a daemon that is not registered, or while an update or restart is under way", () => {
    expect(play([{}, { ...down, registered: false }, { ...down, registered: false }, { ...down, registered: false }])).toEqual(["-", "-", "-", "-"]);
    expect(play([{}, { ...down, busy: true }, { ...down, busy: true }, { ...down, busy: true }])).toEqual(["-", "-", "-", "-"]);
  });
  it("counts nothing from before the machine slept or was off", () => {
    expect(play([{}, down, { ...down, after: 60 * MIN }, down])).toEqual(["-", "-", "-", "restart"]);
  });
});

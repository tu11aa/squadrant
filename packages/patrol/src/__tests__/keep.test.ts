import { describe, expect, it } from "vitest";
import { keepRunning, OVERLOADED_RUNS, type KeepState, type KeepSeen } from "../index.js";

const MIN = 60_000;
/** Runs a minute apart; each step says what is seen. */
function play(steps: (Partial<KeepSeen> & { after?: number })[]) {
  let state: KeepState | undefined;
  let now = 1_000 * MIN;
  return steps.map((s) => {
    now += s.after ?? MIN;
    const out = keepRunning(state, { registered: true, answers: true, busy: false, runs: 1, pid: 7, ...s, now });
    state = out.state;
    return out.do.join("+") || "-";
  });
}
const down = { answers: false };
const slow = { answers: false, timedOut: true, overloaded: true };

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
  it("does not restart a daemon that is only slow on a full machine, and says so once", () => {
    expect(play([{}, slow, slow, slow, {}, slow])).toEqual(["-", "slow", "-", "-", "-", "slow"]);
  });
  it("needs the same process as in the run before to call it slow", () => {
    expect(play([{}, { ...slow, pid: 8 }])).toEqual(["-", "-"]);
    expect(play([{}, { ...slow, pid: undefined }, { ...slow, pid: undefined }])).toEqual(["-", "-", "restart"]);
  });
  it("restarts it after more than 10 slow runs in a row: then it hangs", () => {
    const out = play([{}, ...Array.from({ length: OVERLOADED_RUNS + 1 }, () => slow)]);
    expect(out.filter((x) => x === "restart")).toHaveLength(1);
    expect(out.indexOf("restart")).toBe(OVERLOADED_RUNS + 1);
  });
  it("gives a restarted daemon on a full machine the same time again", () => {
    const out = play([{}, ...Array.from({ length: OVERLOADED_RUNS + 1 }, () => slow), ...Array.from({ length: OVERLOADED_RUNS + 1 }, () => ({ ...slow, pid: 8 })), { ...slow, pid: 9 }]);
    expect(out.flatMap((x, i) => (x.includes("restart") ? [i] : []))).toEqual([OVERLOADED_RUNS + 1, 2 * (OVERLOADED_RUNS + 1)]);
    expect(out).not.toContain("tell");
  });
  it("does not count a second look within a minute as another silent run", () => {
    expect(play([{}, down, { ...down, after: 2000 }, { ...down, after: 2000 }, { ...down, after: MIN }])).toEqual(["-", "-", "-", "-", "restart"]);
    expect(play([{}, down, down, { ...down, after: 2000 }, down])).toEqual(["-", "-", "restart", "-", "restart"]);
  });
  it("tells of a daemon that keeps dying, also when it answers at each look", () => {
    expect(play([{ runs: 1 }, { runs: 2 }, { runs: 3 }, { runs: 4 }, { runs: 5 }])).toEqual(["-", "-", "-", "tell", "-"]);
  });
  it("does not count a start after an end somebody asked for: a restart by hand, an update", () => {
    expect(play([{ runs: 1 }, { runs: 2, asked: true }, { runs: 4, asked: true }, { runs: 5, asked: true }, { runs: 7 }])).toEqual(["-", "-", "-", "-", "-"]);
  });
  it("counts quick looks on a full machine as one", () => {
    expect(play([{}, ...Array.from({ length: 13 }, () => ({ ...slow, after: 2000 }))]).filter((x) => x !== "-")).toEqual([]);
  });
  it("restarts at once as usual when the load is gone and it still does not answer", () => {
    expect(play([{}, slow, slow, down, down])).toEqual(["-", "slow", "-", "-", "restart"]);
  });
  it("counts a run whose own probe was late neither as silent nor as answered", () => {
    const late = { answers: false, late: true };
    expect(play([{}, late, late, late])).toEqual(["-", "-", "-", "-"]);
    expect(play([{}, down, late, down])).toEqual(["-", "-", "-", "restart"]);
    expect(play([{}, down, down, { answers: true, late: true }, {}])).toEqual(["-", "-", "restart", "-", "repaired"]);
  });
  it("holds a restart back for an update at most 15 minutes", () => {
    const busy = { ...down, busy: true };
    const out = play([{}, ...Array.from({ length: 19 }, () => busy)]);
    expect(out.indexOf("restart")).toBe(17);
  });
  it("counts nothing from before the machine slept or was off", () => {
    expect(play([{}, down, { ...down, after: 60 * MIN }, down])).toEqual(["-", "-", "-", "restart"]);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { changeUpdateState, followDevelop, isRecent, readUpdateState, takesBack, updateSays, updateView, whyWait, type FollowDeps, type Installed, type Quiet } from "../index.js";

const MIN = 60_000, HOUR = 60 * MIN;
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const dev = (commit: string) => `0.50.0-dev.g${commit.slice(0, 8)}`;

let root: string;
let now: number;
let installed: Installed | undefined;
let on: boolean;
let newest: string;
let quiet: Quiet;
let asked: number;
let started: number;
let told: string[];
let deps: FollowDeps;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-update-"));
  now = Date.parse("2027-01-10T12:00:00Z");
  installed = { version: dev(A), npm: true };
  on = true;
  newest = B;
  quiet = { crews: [], steps: [] };
  asked = started = 0;
  told = [];
  deps = {
    stateRoot: root, now: () => now, installed: () => installed, on: () => on,
    newest: async () => { asked++; return newest; }, quiet: async () => quiet, start: () => { started++; },
  };
});
const step = (o: { able?: boolean; after?: number } = {}) => { now += o.after ?? MIN; return followDevelop(deps, o.able ?? true, (t) => { told.push(t); }); };
const state = () => readUpdateState(root);
/** What the update command writes when the new build changes the daemon and something is in the way. */
const waits = (commit = B) => changeUpdateState(root, (s) => { s.waits = { commit, since: s.waits?.since ?? now, why: "1 crew is live (p/c1)" }; delete s.tried; });

describe("following develop", () => {
  it("starts the update once for a new commit, and nothing when it is installed", async () => {
    expect(await step()).toBe("started the update to develop bbbbbbbb");
    expect(started).toBe(1);
    installed = { version: dev(B), npm: true };
    await step();
    expect(state().tried).toBeUndefined();
    for (let i = 0; i < 20; i++) await step();
    expect(started).toBe(1);
  });

  it("asks for the newest commit every 5 minutes, not in every run", async () => {
    newest = A;
    for (let i = 0; i < 20; i++) await step();
    expect(asked).toBe(4);
  });

  it("never updates a release, another package manager, or with the setting off", async () => {
    for (const [i, o] of [[{ version: "0.50.0", npm: true }, true], [{ version: "0.50.0-rc.1", npm: true }, true], [{ version: dev(A), npm: false }, true], [{ version: dev(A), npm: true }, false], [undefined, true]] as const) {
      installed = i; on = o;
      await step({ after: HOUR });
    }
    expect([asked, started]).toEqual([0, 0]);
  });

  it("does nothing while the machine is not able to", async () => {
    await step({ able: false });
    expect([asked, started]).toEqual([0, 0]);
  });

  it("tries a commit that was not installed again after an hour, three times at most, and a newer one at once", async () => {
    for (let i = 0; i < 10 * 60; i++) await step();
    expect(started).toBe(3);
    newest = C;
    for (let i = 0; i < 6; i++) await step();
    expect(started).toBe(4);
  });

  it("while an update waits nothing is built again; when all is clear the newest goes in at once", async () => {
    await step();
    waits();
    quiet = { crews: ["p/c1"], steps: [] };
    newest = C;
    for (let i = 0; i < 120; i++) await step();
    expect(started).toBe(1);
    expect(state().waits).toMatchObject({ commit: C, why: "1 crew is live (p/c1)" });
    quiet = { crews: [], steps: ["p/t3"] };
    await step();
    expect(state().waits!.why).toBe("steps run for p/t3");
    quiet = { crews: [], steps: [] };
    expect(await step()).toBe("started the update to develop cccccccc");
  });

  it("restarts the daemon for an update at most once in 4 hours", async () => {
    changeUpdateState(root, (s) => { s.restartedAt = now; });
    waits();
    for (let i = 0; i < 239; i++) await step();
    expect(started).toBe(0);
    expect(state().waits!.why).toMatch(/^the daemon was restarted for an update at \d\d:\d\d/);
    await step();
    expect(started).toBe(1);
  });

  it("tells the operator once when an update has waited for a day, also when nothing can be looked up", async () => {
    waits();
    quiet = { crews: ["p/c1"], steps: [] };
    for (let i = 0; i < 23; i++) await step({ after: HOUR });
    expect(told).toEqual([]);
    for (let i = 0; i < 5; i++) await step({ after: HOUR, able: false });
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/waited for a day: 1 crew is live.*--force/);
    // The command writes it down again when it still waits: told stays with the same wait.
    expect(state().waits!.told).toBe(true);
  });

  it("when nothing is in the way any more, what waits does not go on naming it", async () => {
    waits();
    quiet = { crews: ["p/c1"], steps: [] };
    await step();
    quiet = { crews: [], steps: [] };
    expect(await step()).toMatch(/^started/);
    expect(state().waits!.why).toBe("it is being installed");
    // The build failed: the command leaves the state alone.
    await step();
    expect(state().waits!.why).toMatch(/develop bbbbbbbb could not be built or installed \(tried once\)/);
    changeUpdateState(root, (s) => { s.waits!.since -= 25 * HOUR; });
    await step();
    expect(told).toEqual([expect.stringMatching(/waited for a day: develop bbbbbbbb could not be built/)]);
  });

  it("a commit that cannot be looked up is left for the next look", async () => {
    deps.newest = async () => { asked++; throw new Error("exit 128"); };
    for (let i = 0; i < 4; i++) await step();
    expect([asked, started]).toEqual([1, 0]);
  });

  it("after a take back nothing is updated until the operator says so, and never to the same commit", async () => {
    changeUpdateState(root, (s) => { s.stopped = { at: now, bad: dev(B), back: dev(A), why: "the daemon kept crashing" }; s.bad = B.slice(0, 8); });
    for (let i = 0; i < 10; i++) await step();
    expect([asked, started]).toEqual([0, 0]);
    changeUpdateState(root, (s) => { delete s.stopped; });
    for (let i = 0; i < 10; i++) await step();
    expect(started).toBe(0);
    newest = C;
    for (let i = 0; i < 6; i++) await step();
    expect(started).toBe(1);
  });
});

describe("what is in the way of a restart", () => {
  it("crews, running steps, and the last restart, in that order", () => {
    expect(whyWait({ crews: [], steps: [] }, now)).toBeUndefined();
    expect(whyWait({ crews: ["a/1", "a/2", "b/3", "b/4"], steps: ["a/t1"] }, now, now)).toBe("4 crews are live (a/1, a/2, b/3 and 1 more)");
    expect(whyWait({ crews: [], steps: [] }, now, now - 4 * HOUR)).toBeUndefined();
  });
});

describe("taking a build back", () => {
  const last = { at: 0, from: "0.50.0", to: dev(B), daemon: true, captains: [] };
  it("only the last update, only the build before it, only once", () => {
    expect(takesBack({ last }, dev(B), "0.50.0")).toBe(last);
    // Too broken to say its version.
    expect(takesBack({ last }, undefined, "0.50.0")).toBe(last);
    expect(takesBack({ last }, dev(C), "0.50.0")).toBeUndefined();
    expect(takesBack({ last }, dev(B), "0.49.0")).toBeUndefined();
    expect(takesBack({ last }, dev(B), undefined)).toBeUndefined();
    expect(takesBack({ last, stopped: { at: 1, bad: dev(B), back: "0.50.0", why: "" } }, dev(B), "0.50.0")).toBeUndefined();
    expect(takesBack({}, dev(B), "0.50.0")).toBeUndefined();
    expect([isRecent(last, 23 * HOUR), isRecent(last, 24 * HOUR)]).toEqual([true, false]);
  });
});

describe("what the operator sees", () => {
  const T = new Date(2027, 0, 10, 12, 30).getTime();
  const view = (version: string, s: Parameters<typeof updateView>[0]["state"] = {}, o: { on?: boolean; npm?: boolean; before?: string } = {}) =>
    updateView({ installed: { version, npm: o.npm ?? true }, on: o.on ?? true, state: s, ...(o.before ? { before: o.before } : {}), stale: (p) => p === "old" });
  const says = (v: ReturnType<typeof view>) => { const s = updateSays(v, T + HOUR); return `${s.runs} ${s.more}`; };
  const last = { at: T, from: "0.50.0", to: dev(B), daemon: true, captains: ["old", "new"] };

  it("which build runs, since when, who still has the old code, and what can be put back", () => {
    const v = view(dev(B), { last }, { before: "0.50.0" });
    expect(v).toMatchObject({ is: "yes", before: "0.50.0", captains: ["old"] });
    expect(says(v)).toBe("This Mac runs develop bbbbbbbb since 12:30. It follows develop by itself. Captains to restart for the new code: old.");
  });
  it("waiting, off, a release, another package manager", () => {
    expect(says(view(dev(B), { waits: { commit: C, since: T - 24 * HOUR, why: "1 crew is live (p/c1)" } }))).toMatch(/A newer build waits since 9 Jan 12:30: 1 crew is live/);
    expect(says(view(dev(B), {}, { on: false }))).toMatch(/does not update itself/);
    expect(says(view("0.50.0"))).toBe("This Mac runs 0.50.0. A release does not follow develop.");
    expect(says(view(dev(B), {}, { npm: false }))).toMatch(/Only an npm install/);
  });
  it("stopped after a take back, also back on a release, with how to go on", () => {
    const stopped = (back: string) => ({ last, stopped: { at: T, bad: dev(B), back, why: "the daemon kept crashing" } });
    expect(says(view(dev(A), stopped(dev(A))))).toBe("This Mac runs develop aaaaaaaa. develop bbbbbbbb was taken back at 12:30: the daemon kept crashing. Nothing is updated until you say so.");
    expect(says(view("0.50.0", stopped("0.50.0")))).toMatch(/until you say so: squadrant update --develop\.$/);
    // Another build was installed by hand since.
    expect(view(dev(C), stopped(dev(A))).is).toBe("yes");
  });
});

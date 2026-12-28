import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { installPatrolJob, removePatrolJob, renderPatrolPlist, type JobTarget } from "../index.js";

let dir: string;
let calls: string[];
let loaded: boolean;
const job = (over: Partial<JobTarget> = {}): JobTarget => ({
  label: "com.squadrant.patrol-test", dir, nodeBin: "/bin/node", script: "/opt/s&q/dist/patrol.js", env: { PATH: "/bin" }, log: path.join(dir, "logs", "patrol.log"),
  launchctl: (args) => {
    calls.push(args[0]);
    if (args[0] === "print" && !loaded) throw new Error("not loaded");
    if (args[0] === "bootstrap") loaded = true;
    if (args[0] === "bootout") loaded = false;
  },
  ...over,
});
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-launchd-")); calls = []; loaded = false; });

describe("the launchd job", () => {
  it("runs the one script every minute, under its own label, with the paths escaped", () => {
    const xml = renderPatrolPlist(job());
    expect(xml).toContain("<string>com.squadrant.patrol-test</string>");
    expect(xml).toContain("<string>/opt/s&amp;q/dist/patrol.js</string>");
    expect(xml).toMatch(/<key>StartInterval<\/key><integer>60<\/integer>/);
    expect(xml).not.toContain("KeepAlive");
    expect(xml).not.toContain("ProcessType");
  });
  it("is written and loaded once; the same again touches nothing", () => {
    installPatrolJob(job());
    expect(calls).toContain("bootstrap");
    calls = [];
    installPatrolJob(job());
    expect(calls).toEqual(["print"]);
  });
  it("is loaded again when something in it changed", () => {
    installPatrolJob(job());
    calls = [];
    installPatrolJob(job({ script: "/opt/other/patrol.js" }));
    expect(calls.filter((c) => c !== "print")).toEqual(["bootout", "bootstrap"]);
  });
  it("keeps the PATH it has and is not loaded again when only the PATH differs", () => {
    installPatrolJob(job());
    calls = [];
    installPatrolJob(job({ env: { PATH: "/another/terminal" } }));
    expect(calls).toEqual(["print"]);
    expect(fs.readFileSync(path.join(dir, "com.squadrant.patrol-test.plist"), "utf-8")).toContain("<key>PATH</key><string>/bin</string>");
  });
  it("writes what else changed without loading it again", () => {
    installPatrolJob(job());
    fs.appendFileSync(path.join(dir, "com.squadrant.patrol-test.plist"), "<!-- stale -->");
    calls = [];
    installPatrolJob(job());
    expect(calls).toEqual(["print"]);
    expect(fs.readFileSync(path.join(dir, "com.squadrant.patrol-test.plist"), "utf-8")).not.toContain("stale");
  });
  it("is taken away with its file, and that is fine when it was never there", () => {
    removePatrolJob(job());
    installPatrolJob(job());
    removePatrolJob(job());
    expect(fs.existsSync(path.join(dir, "com.squadrant.patrol-test.plist"))).toBe(false);
    expect(loaded).toBe(false);
  });
});

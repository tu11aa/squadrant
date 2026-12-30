import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectHealth } from "@squadrant/patrol";
import { daemonJobLabel, installedBuild, liveCrewsFrom, readJob } from "../daemon-job.js";
import { playedLoad, updating, hasNetwork } from "../patrol-host.js";

describe("the network", () => {
  it("is there when a name is found", async () => {
    expect(await hasNetwork(async () => "1.2.3.4")).toBe(true);
    expect(await hasNetwork(async () => { throw new Error("getaddrinfo ENOTFOUND"); })).toBe(false);
  });
  it("is not there without an answer in 3 seconds", async () => {
    vi.useFakeTimers();
    try { const p = hasNetwork(() => new Promise(() => {})); await vi.advanceTimersByTimeAsync(3000); expect(await p).toBe(false); } finally { vi.useRealTimers(); }
  });
});

describe("what launchd says of the daemon's job", () => {
  it("tells an end somebody asked for from a crash", () => {
    const says = (last: string) => readJob(`com.x = {\n\truns = 3\n\tpid = 42\n\t${last}\n}`);
    expect(says("last exit code = 0")).toEqual({ registered: true, runs: 3, pid: 42, asked: true });
    expect(says("last terminating signal = Terminated: 15")).toMatchObject({ asked: true });
    for (const last of ["last exit code = 1", "last terminating signal = Killed: 9", "last exit code = (never exited)"]) expect(says(last)).toEqual({ registered: true, runs: 3, pid: 42 });
  });
});

describe("the build that is installed", () => {
  it("is read from the job, whatever program asks", () => {
    const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "job-")), "lib", "node_modules", "squadrant"), script = path.join(root, "dist", "squadrantd.js");
    const job = readJob(`gui/501/com.x = {\n\tprogram = /n/bin/node\n\targuments = {\n\t\t/n/bin/node\n\t\t${script}\n\t}\n\n\tpid = 4\n}`);
    expect(job).toMatchObject({ nodeBin: "/n/bin/node", script });
    expect(installedBuild(job)).toBeUndefined();
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), '{"version":"1.0.0-dev.gaaaaaaaa"}');
    fs.writeFileSync(script, "");
    expect(installedBuild(job)).toMatchObject({ version: "1.0.0-dev.gaaaaaaaa", npm: true, pkgRoot: root, nodeBin: "/n/bin/node" });
    expect(installedBuild(undefined)).toBeUndefined();
    const pnpm = path.join(root, "..", "..", "pnpm", "squadrant");
    fs.cpSync(root, pnpm, { recursive: true });
    expect(installedBuild({ ...job, script: path.join(pnpm, "dist", "squadrantd.js") })).toMatchObject({ npm: false });
  });
  it("a crew that waits for its review does not hold a restart back", () => {
    const crew = (ref: string, state: "alive" | "stale" | "gone", detail: string, provider = "claude") => ({ kind: "crew" as const, project: "p", ref, state, detail, provider, lastSeenMs: 0 });
    expect(liveCrewsFrom([crew("a", "alive", "working"), crew("b", "stale", "blocked"), crew("c", "alive", "review"), crew("d", "gone", "working")])).toEqual(["p/a", "p/b"]);
    // Only claude was tried with a restart under it while it waits for its review.
    expect(liveCrewsFrom([crew("e", "alive", "review", "codex"), crew("f", "stale", "review", "opencode")])).toEqual(["p/e", "p/f"]);
    // Also after 30 quiet minutes, when its health says gone: it still waits, and would still lose the next message.
    expect(liveCrewsFrom([crew("g", "gone", "review", "codex"), crew("h", "gone", "review", "opencode"), crew("i", "gone", "review"), crew("j", "gone", "blocked", "codex")])).toEqual(["p/g", "p/h"]);
    expect(liveCrewsFrom(null)).toEqual([]);
  });
});

describe("a crew that waits for its review, as the daemon's health lists it", () => {
  // A codex crew's first turn is never confirmed, so after 5 quiet minutes its row reads "undelivered (review)".
  const rows = (provider: string, quietMin: number) => projectHealth({
    project: "p", now: quietMin * 60_000, captainName: "c", captainStopped: false, commandPresent: null,
    crews: [{ id: "c1", name: "x", state: "review", mode: "interactive", provider, lastHeartbeat: 0, heartbeatBudgetMs: 5 * 60_000 }],
  });
  it.each([1, 10, 90])("holds an update back when it is a codex or opencode one, after %i quiet minutes", (min) => {
    expect(liveCrewsFrom(rows("codex", min))).toEqual(["p/x"]);
    expect(liveCrewsFrom(rows("opencode", min))).toEqual(["p/x"]);
  });
});

describe("the daemon a run may restart", () => {
  it("is the machine's, or the one a test names; a dev state without a name has none", () => {
    expect(daemonJobLabel({}, false)).toBe("com.squadrant.daemon");
    expect(daemonJobLabel({}, true)).toBeUndefined();
    expect(daemonJobLabel({ SQUADRANT_PATROL_DAEMON_LABEL: "com.squadrant.test" }, true)).toBe("com.squadrant.test");
  });
});

describe("an update or a restart under way", () => {
  it("is squadrant's own program running update or heal, in any of its phases", () => {
    for (const c of [
      "node /usr/local/bin/squadrant update",
      "node /opt/homebrew/bin/squadrant update --develop",
      "/usr/local/bin/node /usr/local/lib/node_modules/squadrant/dist/index.js heal daemon",
      "squadrant heal daemon",
      "npm i -g squadrant@latest",
      "npm install -g file:/tmp/builds/squadrant-1.2.3-dev.gabc.tgz",
      "node /usr/local/bin/pnpm add -g squadrant@latest",
      "node /usr/local/lib/node_modules/npm/bin/npm-cli.js install --global squadrant",
      "yarn global add squadrant@1.0.0",
    ]) expect([c, updating(`/sbin/launchd\n${c}\n`)]).toEqual([c, true]);
  });
  it("is not those words inside a shell line, a prompt, or another install", () => {
    for (const c of [
      "/bin/zsh -c echo squadrant update",
      "sh -c sleep 60 # squadrant heal",
      "claude --model opus run squadrant update and npm i -g squadrant",
      "bash -c cd /x/squadrant-worktree && pnpm install",
      "pnpm install",
      "npm i -g typescript",
      "npm install -g squadrant-helper",
      "node /x/dist/squadrantd.js",
      "squadrant patrol list",
    ]) expect([c, updating(c)]).toEqual([c, false]);
  });
});

describe("the load a test plays", () => {
  it("is taken only in an isolated state", () => {
    expect(playedLoad({ SQUADRANT_PATROL_LOAD: "60" }, true)).toBe(60);
    expect(playedLoad({ SQUADRANT_PATROL_LOAD: "60" }, false)).toBeUndefined();
    expect(playedLoad({}, true)).toBeUndefined();
  });
});

// #589, #744: how the daemon before this one ended, and the notice the captains get.
import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitMarkerPath, writeExitMarker, writeRunningMarker } from "../exit-marker.js";
import { downNoticeText, readLastExit } from "../down-notice.js";

const T0 = Date.parse("2026-12-30T08:00:00.000Z");
const MIN = 60_000;
const at = (ms: number) => new Date(ms).toISOString();
const state = () => mkdtempSync(join(tmpdir(), "last-exit-"));
const exited = (dir: string, ms: number) => writeExitMarker(dir, { ts: at(ms), pid: 1, reason: "SIGTERM", ppid: 1, uptimeMs: 1, inFlightDelivery: null }, () => {});
const ran = (dir: string, ms: number) => writeRunningMarker(dir, { pid: 1, bootTs: at(ms), lastHeartbeatTs: at(ms) }, () => {});

describe("readLastExit", () => {
  it("nothing on disk is a first boot: a line, no sign of life, no notice", () => {
    expect(readLastExit(state(), T0)).toEqual({ log: "previous exit: none (clean or first boot)" });
  });

  it("a short restart is logged, and nobody is told", () => {
    const dir = state();
    exited(dir, T0 - 5_000);
    expect(readLastExit(dir, T0)).toEqual({ lastSignMs: T0 - 5_000, log: `previous exit ts=${at(T0 - 5_000)} reason=SIGTERM gap=5.0s` });
    expect(existsSync(exitMarkerPath(dir))).toBe(false);
  });

  it("exactly a minute is still a restart, a moment more is told", () => {
    const dir = state();
    exited(dir, T0 - MIN);
    expect(readLastExit(dir, T0).notice).toBeUndefined();
    exited(dir, T0 - MIN - 1);
    expect(readLastExit(dir, T0).notice).toMatch(/^⚠️ daemon was down .*, 1 min \(last exit reason=SIGTERM\)$/);
  });

  it("a running marker alone means that the daemon died without a word", () => {
    const dir = state();
    ran(dir, T0 - 25 * MIN);
    const last = readLastExit(dir, T0);
    expect(last.lastSignMs).toBe(T0 - 25 * MIN);
    expect(last.log).toBe(`previous exit: UNCLEAN (no marker; last heartbeat ${at(T0 - 25 * MIN)}, gap=1500.0s)`);
    expect(last.notice).toContain("25 min (last exit reason=unclean/unknown");
  });

  it("the exit marker wins over the running marker", () => {
    const dir = state();
    ran(dir, T0 - 25 * MIN);
    exited(dir, T0 - 10 * MIN);
    expect(readLastExit(dir, T0)).toMatchObject({ lastSignMs: T0 - 10 * MIN, notice: expect.stringContaining("10 min (last exit reason=SIGTERM)") });
  });

  it("a torn exit marker counts as none", () => {
    const dir = state();
    writeFileSync(exitMarkerPath(dir), "{torn");
    expect(readLastExit(dir, T0).log).toContain("previous exit: none");
  });
});

describe("downNoticeText (#744a)", () => {
  it("bakes the outage window, minute count, and tz offset into the text", () => {
    // Fix the environment's tz to +07 for a deterministic offset string.
    const prevTz = process.env.TZ;
    process.env.TZ = "Asia/Bangkok";
    try {
      expect(downNoticeText({
        start: new Date("2026-09-02T16:16:00.000Z"), // 23:16 +07
        end: new Date("2026-09-02T23:25:00.000Z"), // 06:25 +07 next day
        reason: "SIGTERM",
      })).toBe("⚠️ daemon was down 2026-09-02 23:16 → 2026-09-03 06:25 (+07), 429 min (last exit reason=SIGTERM)");
    } finally {
      if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
    }
  });
});

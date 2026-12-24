import { describe, it, expect } from "vitest";
import { captainIndicator, formatProjectRow, activityRow, type ActivityRow } from "../status.js";

// #538: default `squadrant status` used to derive the ●/○ indicator from
// status.md's `captain_session` frontmatter, which nothing in the codebase
// writes — so it always rendered offline regardless of true liveness. The
// indicator must come from the daemon's registry-derived HealthState instead.
describe("captainIndicator (#538)", () => {
  it("alive → green filled circle", () => {
    expect(captainIndicator("alive")).toContain("●");
  });

  it("stale → still green filled circle (degrading but not dead)", () => {
    expect(captainIndicator("stale")).toContain("●");
  });

  it("gone → dim empty circle (a fault — the captain crashed)", () => {
    expect(captainIndicator("gone")).toContain("○");
  });

  it("unknown state → dim '?' (never asserts offline on missing data)", () => {
    expect(captainIndicator("unknown")).toContain("?");
  });

  it("no entry at all (daemon unreachable) → dim '?', not offline", () => {
    expect(captainIndicator(undefined)).toContain("?");
  });
});

// #549 follow-up: 'stopped' (clean, deliberate shutdown) and 'gone' (crashed /
// dark past the gone window) used to render identically (both dim ○), so an
// operator who deliberately closed a captain could not tell that apart from
// one that died on them. liveness.ts already separates the two states (#324:
// "clean close — magenta, not a fault") — the CLI must reflect that distinction
// instead of collapsing both into the same fault-looking glyph.
describe("captainIndicator — stopped vs gone (#549)", () => {
  it("stopped renders a distinct glyph from gone", () => {
    expect(captainIndicator("stopped")).not.toBe(captainIndicator("gone"));
  });

  it("stopped is NOT the fault-looking empty circle", () => {
    expect(captainIndicator("stopped")).not.toContain("○");
  });
});

// #549: a project without status.md used to be dropped from the table entirely
// ("no status.md", no health marker), hiding a captain that was demonstrably
// alive in the daemon's liveness registry. Captain liveness must show
// regardless of status.md.
// #630: status.md/write-status.sh are dead (the script doesn't exist, nothing
// writes the file) — formatProjectRow no longer reads it at all, so there's
// no "ok"/"missing"/"unreadable" distinction left to render.
describe("formatProjectRow (#549, #630)", () => {
  it("renders a live captain indicator", () => {
    const row = formatProjectRow("friendslop-factory", "friendslop-factory-captain", "alive");
    expect(row).toContain("friendslop-factory");
    expect(row).toContain("●");
  });

  it("renders a dead captain indicator when captain is gone", () => {
    const row = formatProjectRow("bet2fun-app", "bet2fun-app-captain", "gone");
    expect(row).toContain("○");
  });

  it("renders the unknown-liveness glyph when the daemon has no entry", () => {
    const row = formatProjectRow("p", "p-captain", undefined);
    expect(row).toContain("?");
  });
});

describe("activityRow (#1178)", () => {
  const base: ActivityRow = {
    paneKey: "captain:p", agent: "claude", project: "p", role: "captain", label: "captain", sessionId: "S1",
    pid: 1, procStart: "T", activity: "waiting", waitingFor: "permission prompt", source: "session-file", at: 1000,
  };
  it("shows activity, its source, age and what it is waiting for", () => {
    const row = activityRow(base, 6000);
    expect(row).toContain("waiting");
    expect(row).toContain("(session-file)");
    expect(row).toContain("5s ago");
    expect(row).toContain("waiting for permission prompt");
  });
  it("names the slot by who sits there and a task's session by its tab", () => {
    expect(activityRow({ ...base, label: "commander" }, 6000)).toMatch(/^ {2}p +commander +waiting/);
    expect(activityRow({ ...base, role: "task", label: "⚓ p:t1-fix-login" }, 6000)).toMatch(/^ {2}p +⚓ p:t1-fix-login +waiting/);
  });
  it("paints only the activity cell, never a project or label with the same word (#1186 review)", () => {
    const row = activityRow({ ...base, project: "busy", activity: "busy", waitingFor: undefined }, 6000, (s) => `<${s}>`);
    expect(row.startsWith("  busy ")).toBe(true);
    expect(row).toContain("<busy>");
    expect(row.split("<busy>")).toHaveLength(2);
  });

  it("shows no age for a restored session that has had no signal yet", () => {
    expect(activityRow({ ...base, activity: "unknown", source: "restored", at: 0, waitingFor: undefined }, 1e12)).toContain("—");
  });
  it("names a crew by its label and surfaces the fallback source and last error", () => {
    const row = activityRow({ ...base, role: "crew", label: "status-1178", activity: "idle", waitingFor: undefined, source: "hook", lastError: "529" }, 1000);
    expect(row).toContain("crew:status-1178");
    expect(row).toContain("(hook)");
    expect(row).toContain("last error: 529");
  });
  it("#1179: shows a captain restart in progress, and restart-failed with its reason", () => {
    const ok = activityRow({ ...base, activity: "ended", waitingFor: undefined, restart: { mode: "quick", phase: "relaunching", since: 1 } }, 1000);
    expect(ok).toContain("restarting (quick, relaunching)");
    const bad = activityRow({ ...base, activity: "ended", waitingFor: undefined, restart: { mode: "quick", phase: "failed", since: 1, error: "no new captain session within 120s of the launch" } }, 1000);
    expect(bad).toContain("restart-failed: no new captain session within 120s");
  });
});

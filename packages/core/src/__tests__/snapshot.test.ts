import { describe, it, expect } from "vitest";
import {
  buildFreshness,
  assembleDaemonSnapshot,
  type DaemonSnapshotInputs,
} from "../snapshot.js";
import type { ComponentHealth } from "@squadrant/patrol";

// ── buildFreshness ────────────────────────────────────────────────────────────
describe("buildFreshness", () => {
  it("is fresh when the process started after the dist was built", () => {
    expect(buildFreshness(2000, 1000)).toBe("fresh");
  });
  it("is stale when the process started before the dist was built (running old code)", () => {
    expect(buildFreshness(1000, 2000)).toBe("stale");
  });
  it("treats an exactly-equal boundary as fresh", () => {
    expect(buildFreshness(1500, 1500)).toBe("fresh");
  });
});

// ── assembleDaemonSnapshot ────────────────────────────────────────────────────
const HEALTH: ComponentHealth[] = [
  { kind: "captain", project: "squadrant", ref: "squadrant-captain", state: "alive", lastSeenMs: 900 },
];

function inputs(over: Partial<DaemonSnapshotInputs> = {}): DaemonSnapshotInputs {
  return {
    pid: 4821,
    processStartedAt: 1_000,
    version: "0.6.1",
    distBuiltAt: 500,
    lastSweepAt: 9_000,
    sweepCadenceMs: 30_000,
    log: { errorCount: 0, sizeBytes: 1234, windowMs: 3_600_000 },
    telegram: { configured: false, polling: false, lastSuccessfulPollAt: null, lastError: null, lastErrorAt: null },
    lifecycleSources: [],
    health: HEALTH,
    projects: [
      {
        project: "squadrant",
        mailbox: { maxSeq: 12, sizeBytes: 1300, oldestEntryAgeMs: 60_000, rotationCount: 0 },
        lastAckedSeq: 12,
        storeByState: { working: 3, blocked: 1 },
        corruptCount: 0,
      },
    ],
    results: { fileCount: 294, totalBytes: 18_000_000 },
    ...over,
  };
}

describe("assembleDaemonSnapshot", () => {
  const NOW = 10_000;

  it("assembles Tier 0 daemon self-health with uptime, freshness and sweep age", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    expect(snap.tier0.pid).toBe(4821);
    expect(snap.tier0.uptimeMs).toBe(NOW - 1_000);
    expect(snap.tier0.version).toBe("0.6.1");
    expect(snap.tier0.build).toEqual({ state: "fresh", processStartedAt: 1_000, distBuiltAt: 500 });
    expect(snap.tier0.sweep).toEqual({ lastSweepAt: 9_000, ageMs: 1_000, cadenceMs: 30_000 });
    expect(snap.tier0.log).toEqual({ errorCount: 0, sizeBytes: 1234, windowMs: 3_600_000 });
  });

  it("flags a stale build in Tier 0", () => {
    const snap = assembleDaemonSnapshot(inputs({ processStartedAt: 100, distBuiltAt: 9_999 }), NOW);
    expect(snap.tier0.build.state).toBe("stale");
  });

  it("reports a null sweep age when the daemon has not yet swept", () => {
    const snap = assembleDaemonSnapshot(inputs({ lastSweepAt: null }), NOW);
    expect(snap.tier0.sweep.lastSweepAt).toBeNull();
    expect(snap.tier0.sweep.ageMs).toBeNull();
  });

  it("passes Tier 1 component health through verbatim", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    expect(snap.tier1).toEqual(HEALTH);
  });

  it("assembles Tier 2 per-project mailbox, delivery lag and store counts", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    const p = snap.tier2.projects[0];
    expect(p.project).toBe("squadrant");
    expect(p.mailbox).toEqual({ maxSeq: 12, sizeBytes: 1300, oldestEntryAgeMs: 60_000, rotationCount: 0 });
    expect(p.delivery).toEqual({ maxSeq: 12, lastAckedSeq: 12, behind: 0 });
    expect(p.store).toEqual({ byState: { working: 3, blocked: 1 }, corruptCount: 0 });
  });

  it("computes delivery lag as maxSeq minus lastAckedSeq", () => {
    const snap = assembleDaemonSnapshot(
      inputs({
        projects: [
          {
            project: "pact",
            mailbox: { maxSeq: 10, sizeBytes: 200, oldestEntryAgeMs: 3 * 86_400_000, rotationCount: 1 },
            lastAckedSeq: 6,
            storeByState: {},
            corruptCount: 2,
          },
        ],
      }),
      NOW,
    );
    expect(snap.tier2.projects[0].delivery.behind).toBe(4);
    expect(snap.tier2.projects[0].store.corruptCount).toBe(2);
  });

  it("never reports negative delivery lag (cursor ahead of max seq)", () => {
    const snap = assembleDaemonSnapshot(
      inputs({
        projects: [
          {
            project: "x",
            mailbox: { maxSeq: 5, sizeBytes: 0, oldestEntryAgeMs: 0, rotationCount: 0 },
            lastAckedSeq: 9,
            storeByState: {},
            corruptCount: 0,
          },
        ],
      }),
      NOW,
    );
    expect(snap.tier2.projects[0].delivery.behind).toBe(0);
  });

  it("passes global _results artifact stats through", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    expect(snap.tier2.results).toEqual({ fileCount: 294, totalBytes: 18_000_000 });
  });

  it("B1: defaults deferral stats to zero/not-stuck when the caller has none yet", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    expect(snap.tier2.projects[0].deferral).toEqual({ maxDeferCount: 0, stuck: false });
  });

  it("B1: passes per-project deferral stats through when the caller supplies them", () => {
    const snap = assembleDaemonSnapshot(
      inputs({
        projects: [
          {
            project: "squadrant",
            mailbox: { maxSeq: 12, sizeBytes: 1300, oldestEntryAgeMs: 60_000, rotationCount: 0 },
            lastAckedSeq: 12,
            storeByState: { working: 3 },
            corruptCount: 0,
            deferral: { maxDeferCount: 47, stuck: false },
          },
        ],
      }),
      NOW,
    );
    expect(snap.tier2.projects[0].deferral).toEqual({ maxDeferCount: 47, stuck: false });
  });

  it("B3: passes telegram bridge health through to Tier 0 verbatim", () => {
    const snap = assembleDaemonSnapshot(
      inputs({ telegram: { configured: true, polling: true, lastSuccessfulPollAt: 9500, lastError: null, lastErrorAt: null } }),
      NOW,
    );
    expect(snap.tier0.telegram).toEqual({ configured: true, polling: true, lastSuccessfulPollAt: 9500, lastError: null, lastErrorAt: null });
  });

  it("B3: reports not-configured when telegram isn't set up", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    expect(snap.tier0.telegram).toEqual({ configured: false, polling: false, lastSuccessfulPollAt: null, lastError: null, lastErrorAt: null });
  });

  it("B4: passes per-source LifecycleSource health through to Tier 0 verbatim", () => {
    const snap = assembleDaemonSnapshot(
      inputs({ lifecycleSources: [{ name: "cmux-store", active: true, error: null }, { name: "native-hook", active: false, error: "boom" }] }),
      NOW,
    );
    expect(snap.tier0.lifecycleSources).toEqual([
      { name: "cmux-store", active: true, error: null },
      { name: "native-hook", active: false, error: "boom" },
    ]);
  });

  it("B4: defaults to an empty list when no sources are registered", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    expect(snap.tier0.lifecycleSources).toEqual([]);
  });

  it("U5: passes per-project router usage through when the caller supplies it", () => {
    const routerUsage = {
      project: "squadrant",
      requests: 3,
      costUsd: 0.05,
      models: { "deepseek/deepseek-chat": { requests: 3, costUsd: 0.05, inputTokens: 10, outputTokens: 5 } },
    };
    const snap = assembleDaemonSnapshot(
      inputs({
        projects: [
          {
            project: "squadrant",
            mailbox: { maxSeq: 12, sizeBytes: 1300, oldestEntryAgeMs: 60_000, rotationCount: 0 },
            lastAckedSeq: 12,
            storeByState: { working: 3 },
            corruptCount: 0,
            routerUsage,
          },
        ],
      }),
      NOW,
    );
    expect(snap.tier2.projects[0].routerUsage).toEqual(routerUsage);
  });

  it("U5: omits router usage when the caller has none (project never routed)", () => {
    const snap = assembleDaemonSnapshot(inputs(), NOW);
    expect(snap.tier2.projects[0].routerUsage).toBeUndefined();
  });
});

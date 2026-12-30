// src/control/snapshot.ts
//
// PURE Tier 0/1/2 snapshot assembly (no I/O, no clock) for the read-only
// `snapshot` socket verb — the observability-dashboard counterpart to
// health.ts in @squadrant/patrol. Every derived value comes from already-gathered inputs + an
// explicit `now`, so the whole module is trivially unit-testable. squadrantd.ts
// performs the I/O (dist stat, log read, mailbox/store/results reads) and feeds
// the gathered numbers in here; this module never touches the filesystem.
import type { ComponentHealth } from "@squadrant/patrol";
import type { MailboxStats } from "./mailbox.js";
import type { CaptainDeliveryStats } from "./delivery/captain-delivery.js";
import type { TelegramBridgeHealth } from "./telegram/bridge.js";
import type { ProjectUsage } from "./router/usage-ledger.js";
export type { MailboxStats };

/** B3: Telegram bridge status. `configured: false` when no bridge is set up
 *  (v.s. `configured: true` with a dead poll loop — a distinct, worse state). */
export interface TelegramHealth extends TelegramBridgeHealth {
  configured: boolean;
}

/** B4: one registered LifecycleSource's health (cmux-store/native-hook/codex-appserver). */
export interface LifecycleSourceHealth {
  name: string;
  active: boolean;
  error: string | null;
}

export type BuildState = "fresh" | "stale";

/**
 * Pure. The deploy-hygiene check: a daemon whose process started BEFORE the
 * current `dist/` build is running stale code (the recurring footgun). Fresh
 * requires the process to have started at or after the last build.
 *   processStartedAt >= distBuiltAt → "fresh"  (boundary inclusive)
 *   else                            → "stale"
 */
export function buildFreshness(processStartedAt: number, distBuiltAt: number): BuildState {
  return processStartedAt >= distBuiltAt ? "fresh" : "stale";
}

// ── Tier 0: daemon root ───────────────────────────────────────────────────────
export interface DaemonRoot {
  pid: number;
  uptimeMs: number;
  version: string;
  build: { state: BuildState; processStartedAt: number; distBuiltAt: number };
  /** lastSweepAt/ageMs are null until the first sweep has run. */
  sweep: { lastSweepAt: number | null; ageMs: number | null; cadenceMs: number };
  log: { errorCount: number; sizeBytes: number; windowMs: number };
  telegram: TelegramHealth;
  lifecycleSources: LifecycleSourceHealth[];
}

// ── Tier 2: per-project data plane + global results ───────────────────────────

export interface DeliveryLag {
  maxSeq: number;
  lastAckedSeq: number;
  /** maxSeq − lastAckedSeq, clamped at 0 — "captain N behind". */
  behind: number;
}

export interface StoreStats {
  byState: Record<string, number>;
  corruptCount: number;
}

export interface ResultArtifacts {
  fileCount: number;
  totalBytes: number;
}

export interface ProjectDataPlane {
  project: string;
  mailbox: MailboxStats;
  delivery: DeliveryLag;
  store: StoreStats;
  /** B1: read-only captain-delivery deferral visibility (#484/#466-class stalls). */
  deferral: CaptainDeliveryStats;
  /** U5: routed model+cost accumulated for the project (absent when never routed). */
  routerUsage?: ProjectUsage;
}

export interface DaemonSnapshot {
  tier0: DaemonRoot;
  /** Tier 1 — per-component liveness across all projects (reuses projectHealth). */
  tier1: ComponentHealth[];
  tier2: {
    projects: ProjectDataPlane[];
    /** _results/ is a single global directory keyed by task id. */
    results: ResultArtifacts;
  };
}

/** Already-gathered (I/O-resolved) inputs the pure assembler turns into a DaemonSnapshot. */
export interface DaemonSnapshotInputs {
  pid: number;
  processStartedAt: number;
  version: string;
  distBuiltAt: number;
  lastSweepAt: number | null;
  sweepCadenceMs: number;
  log: { errorCount: number; sizeBytes: number; windowMs: number };
  telegram: TelegramHealth;
  lifecycleSources: LifecycleSourceHealth[];
  health: ComponentHealth[];
  projects: Array<{
    project: string;
    mailbox: MailboxStats;
    lastAckedSeq: number;
    storeByState: Record<string, number>;
    corruptCount: number;
    /** Omitted when the caller has no CaptainDelivery instance for this project yet. */
    deferral?: CaptainDeliveryStats;
    /** U5: routed model+cost accumulated for the project. */
    routerUsage?: ProjectUsage;
  }>;
  results: ResultArtifacts;
}

/**
 * Pure. Derive the full DaemonSnapshot from gathered inputs and an explicit now.
 */
export function assembleDaemonSnapshot(input: DaemonSnapshotInputs, now: number): DaemonSnapshot {
  return {
    tier0: {
      pid: input.pid,
      uptimeMs: now - input.processStartedAt,
      version: input.version,
      build: {
        state: buildFreshness(input.processStartedAt, input.distBuiltAt),
        processStartedAt: input.processStartedAt,
        distBuiltAt: input.distBuiltAt,
      },
      sweep: {
        lastSweepAt: input.lastSweepAt,
        ageMs: input.lastSweepAt == null ? null : now - input.lastSweepAt,
        cadenceMs: input.sweepCadenceMs,
      },
      log: input.log,
      telegram: input.telegram,
      lifecycleSources: input.lifecycleSources,
    },
    tier1: input.health,
    tier2: {
      projects: input.projects.map((p) => ({
        project: p.project,
        mailbox: p.mailbox,
        delivery: {
          maxSeq: p.mailbox.maxSeq,
          lastAckedSeq: p.lastAckedSeq,
          behind: Math.max(0, p.mailbox.maxSeq - p.lastAckedSeq),
        },
        store: { byState: p.storeByState, corruptCount: p.corruptCount },
        deferral: p.deferral ?? { maxDeferCount: 0, stuck: false },
        ...(p.routerUsage ? { routerUsage: p.routerUsage } : {}),
      })),
      results: input.results,
    },
  };
}

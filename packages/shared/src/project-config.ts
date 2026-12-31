// Per-project layered config override file. Pure, file-backed, no daemon
// knowledge. Resolved as built-in → global config.json → projects/<name>.json.
// See docs/superpowers/specs/2026-06-23-per-project-layered-config-design.md.
import fs from "node:fs";
import path from "node:path";
import type { ModelRoutingConfig, ContextBudget, VerifyGatePolicy } from "./config.js";
import { DEFAULT_CONTEXT_BUDGET } from "./config.js";
import { readConfigFileSync, writeConfigFileSync } from "./lib/config-io.js";
import { reportDamaged } from "./patrol.js";
import { runtimeDir } from "./lib/state-paths.js";

export type CrewTier = "all" | "alert_only" | "done_only" | "none";

export interface NotifyConfig {
  active: boolean;
  cap: boolean;
  crew: CrewTier;
}

/** Per-project override layer. Every key optional; mirrors the global settings. */
export interface ProjectOverrideConfig {
  telegram?: { notify?: Partial<NotifyConfig> };
  /** #1017: crew-event tier for the captain pane (same CrewTier model as Telegram). */
  captain?: { notify?: { crew?: CrewTier } };
  // Reserved future tenants (resolver is already generic; consumers not yet wired):
  effort?: "max" | "balance" | "low";
  models?: Partial<ModelRoutingConfig>;
  /** #1015 per-project context thresholds. */
  contextBudget?: Partial<ContextBudget>;
  /** #1136: per-project override of defaults.verifyGate. */
  verifyGate?: VerifyGatePolicy;
  /** Reactor subscriptions: per-project enable and extra topics per source id. */
  reactor?: { enabled?: boolean; subscribe?: Record<string, string[]> };
}

export function projectConfigPath(name: string, root = runtimeDir()): string {
  return path.join(root, "projects", `${name}.json`);
}

export function loadProjectOverride(name: string, root = runtimeDir()): ProjectOverrideConfig {
  try {
    return JSON.parse(readConfigFileSync(projectConfigPath(name, root))) as ProjectOverrideConfig;
  } catch (e) {
    reportDamaged("config", projectConfigPath(name, root), e, { project: name });
    return {};
  }
}

/** Deep-merge a generic plain-object tree. Arrays/primitives in `patch` replace. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return (patch as T) ?? base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    out[k] = deepMerge(out[k], v);
  }
  return out as T;
}

export function saveProjectOverride(name: string, patch: ProjectOverrideConfig, root = runtimeDir()): void {
  const file = projectConfigPath(name, root);
  let current: ProjectOverrideConfig = {};
  try {
    current = JSON.parse(readConfigFileSync(file)) as ProjectOverrideConfig;
  } catch (e) {
    // #1276: only a missing file is empty; saving over any other would lose what is in it
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      reportDamaged("config", file, e, { project: name });
      const why = e instanceof SyntaxError ? "parsed" : "read";
      throw new Error(`${file} cannot be ${why}, so nothing was saved: ${(e as Error).message}. Fix or move the file, then try again.`);
    }
  }
  const merged = deepMerge(current, patch);
  writeConfigFileSync(file, JSON.stringify(merged, null, 2) + "\n");
}

export const DEFAULT_NOTIFY: NotifyConfig = { active: false, cap: true, crew: "alert_only" };

/** #1017: the captain pane defaults to actionable-only; `all` adds informational digests. */
export const DEFAULT_CAPTAIN_CREW_TIER: CrewTier = "alert_only";

export function resolveCaptainCrewTier(override: ProjectOverrideConfig): CrewTier {
  return override.captain?.notify?.crew ?? DEFAULT_CAPTAIN_CREW_TIER;
}

const CREW_RANK: Record<CrewTier, number> = { none: 0, done_only: 1, alert_only: 2, all: 3 };
export function crewRank(tier: CrewTier): number {
  return CREW_RANK[tier];
}

export function isQuieter(
  before: NotifyConfig,
  after: NotifyConfig,
): { quieter: boolean; dim: "active" | "cap" | "crew" | null } {
  if (before.active && !after.active) return { quieter: true, dim: "active" };
  if (before.cap && !after.cap) return { quieter: true, dim: "cap" };
  if (crewRank(after.crew) < crewRank(before.crew)) return { quieter: true, dim: "crew" };
  return { quieter: false, dim: null };
}

/** Built-in → global → project, per-key. Does NOT apply live state (bridge's job). */
export function resolveNotify(
  globalNotify: Partial<NotifyConfig> | undefined,
  override: ProjectOverrideConfig,
): NotifyConfig {
  let n: NotifyConfig = { ...DEFAULT_NOTIFY };
  if (globalNotify) n = deepMerge(n, globalNotify);
  if (override.telegram?.notify) n = deepMerge(n, override.telegram.notify);
  return n;
}

/** #1015: built-in → global defaults.contextBudget → projects/<name>.json, per-key.
 *  Non-numeric/negative threshold values are ignored so a typo can't disable a limit silently. */
export function resolveContextBudget(
  globalBudget: Partial<ContextBudget> | undefined,
  override: ProjectOverrideConfig,
): ContextBudget {
  const out: ContextBudget = { ...DEFAULT_CONTEXT_BUDGET };
  for (const layer of [globalBudget, override.contextBudget]) {
    if (!layer) continue;
    if (typeof layer.enabled === "boolean") out.enabled = layer.enabled;
    if (typeof layer.warmNudge === "boolean") out.warmNudge = layer.warmNudge;
    for (const k of ["captainSoft", "captainHard", "crewSoft", "crewGate", "warmNudgeIdleMin", "warmNudgeCtx"] as const) {
      const v = layer[k];
      if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = v;
    }
  }
  return out;
}

export const DEFAULT_VERIFY_GATE: VerifyGatePolicy = "warn";

/** #1136: built-in (warn) → global defaults.verifyGate → projects/<name>.json. An invalid value is ignored, never silently "off". */
export function resolveVerifyGate(globalPolicy: unknown, override: ProjectOverrideConfig): VerifyGatePolicy {
  const ok = (v: unknown): v is VerifyGatePolicy => v === "off" || v === "warn" || v === "refuse";
  if (ok(override.verifyGate)) return override.verifyGate;
  if (ok(globalPolicy)) return globalPolicy;
  return DEFAULT_VERIFY_GATE;
}

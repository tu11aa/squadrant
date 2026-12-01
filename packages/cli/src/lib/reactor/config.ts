import type { SquadrantConfig, ProjectOverrideConfig } from "@squadrant/shared";

export const DEFAULT_REACTOR_INTERVAL_MS = 120_000;
const MIN_REACTOR_INTERVAL_MS = 30_000;

export function reactorIntervalMs(config: SquadrantConfig): number {
  const ms = config.reactor?.intervalMs ?? config.githubReactor?.intervalMs ?? DEFAULT_REACTOR_INTERVAL_MS;
  return Math.max(ms, MIN_REACTOR_INTERVAL_MS);
}

export function reactorEnabledFor(config: SquadrantConfig, override: ProjectOverrideConfig): boolean {
  return override.reactor?.enabled ?? config.reactor?.enabled ?? config.githubReactor?.enabled ?? false;
}

/** Own topic first (github only), then the project's subscriptions, deduped. */
export function projectTopics(
  sourceId: string,
  ownTopic: string | undefined,
  override: ProjectOverrideConfig,
): string[] {
  const own = sourceId === "github" && ownTopic ? [ownTopic] : [];
  return [...new Set([...own, ...(override.reactor?.subscribe?.[sourceId] ?? [])])];
}

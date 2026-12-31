import * as fs from "node:fs/promises";
import { projectConfigPath, type SquadrantConfig, type ProjectOverrideConfig } from "@squadrant/shared";

export const DEFAULT_REACTOR_INTERVAL_MS = 120_000;
const MIN_REACTOR_INTERVAL_MS = 30_000;

export function reactorIntervalMs(config: SquadrantConfig): number {
  const ms = config.reactor?.intervalMs ?? config.githubReactor?.intervalMs ?? DEFAULT_REACTOR_INTERVAL_MS;
  return Math.max(ms, MIN_REACTOR_INTERVAL_MS);
}

export function reactorEnabledFor(config: SquadrantConfig, override: ProjectOverrideConfig): boolean {
  return override.reactor?.enabled ?? config.reactor?.enabled ?? config.githubReactor?.enabled ?? false;
}

/**
 * The reactor's read of projects/<name>.json: missing is {}; unreadable, unparseable or not a JSON object is
 * "invalid" (the tick then keeps the project's last-known state instead of reading it as an empty file).
 * root defaults as in projectConfigPath.
 */
export async function loadReactorOverride(name: string, root?: string): Promise<ProjectOverrideConfig | "invalid"> {
  let text: string;
  try {
    text = await fs.readFile(root === undefined ? projectConfigPath(name) : projectConfigPath(name, root), "utf8");
  } catch (err) {
    // harmless: the reactor logs it and keeps what it knew
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? {} : "invalid";
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ProjectOverrideConfig) : "invalid";
  } catch {
    // harmless: the reactor logs it and keeps what it knew
    return "invalid";
  }
}

/** Own topic first (github only), then the project's subscriptions (string entries only), lowercased and deduped. */
export function projectTopics(
  sourceId: string,
  ownTopic: string | undefined,
  override: ProjectOverrideConfig,
): string[] {
  const own = sourceId === "github" && ownTopic ? [ownTopic] : [];
  const sub: unknown = override.reactor?.subscribe?.[sourceId];
  const subscribed = Array.isArray(sub) ? sub.filter((t): t is string => typeof t === "string") : [];
  return [...new Set([...own, ...subscribed].map((t) => t.toLowerCase()))];
}

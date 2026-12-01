import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SourceError, SourceEvent } from "./types.js";

export const HEALTH_ALERT_AFTER_MS = 30 * 60 * 1000;

export interface TopicHealth {
  since: string;
  lastError: string;
  kind?: "rate_limit";
  alerted: boolean;
}

export interface SourceHealth {
  /** Key is a topic, or "*" for the whole source. */
  topics: Record<string, TopicHealth>;
  pausedUntil?: string;
}

const healthPath = (stateRoot: string, source: string) =>
  path.join(stateRoot, "reactor", "sources", `${source}.health.json`);

export async function readHealth(stateRoot: string, source: string): Promise<SourceHealth> {
  try {
    return JSON.parse(await fs.readFile(healthPath(stateRoot, source), "utf8")) as SourceHealth;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { topics: {} };
    throw err;
  }
}

export async function writeHealth(stateRoot: string, source: string, h: SourceHealth): Promise<void> {
  const file = healthPath(stateRoot, source);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(h));
  await fs.rename(`${file}.tmp`, file);
}

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** Pure: fold one run's errors into the health record and return the captain-facing health events. */
export function updateHealth(
  prev: SourceHealth,
  live: string[],
  errors: SourceError[],
  runFailed: string | undefined,
  now: Date,
  ctx: { source: string; label: string; intervalMs: number; liveCount: number },
): { next: SourceHealth; events: SourceEvent[] } {
  const next: SourceHealth = { topics: { ...prev.topics } };
  const events: SourceEvent[] = [];
  const name = (topic: string) => (topic === "*" ? "its topics" : topic);
  const event = (topic: string, state: "down" | "up", since: string, summary: string) =>
    events.push({ id: `reactor:${ctx.source}:${topic}:${state}:${since}`, topic, kind: "reactor.health", summary });

  const failed = new Map<string, SourceError>();
  for (const e of errors) failed.set(e.topic ?? "*", e);
  if (runFailed !== undefined) failed.set("*", { message: runFailed });

  for (const [topic, err] of failed) {
    const old = next.topics[topic];
    const h: TopicHealth = {
      since: old?.since ?? now.toISOString(),
      lastError: err.message,
      ...(err.kind ? { kind: err.kind } : {}),
      alerted: old?.alerted ?? false,
    };
    if (err.kind === "rate_limit" && err.retryAfter) {
      if (!next.pausedUntil || err.retryAfter > next.pausedUntil) next.pausedUntil = err.retryAfter;
    }
    const due = err.kind === "rate_limit" || now.getTime() - Date.parse(h.since) >= HEALTH_ALERT_AFTER_MS;
    if (!h.alerted && due) {
      h.alerted = true;
      event(
        topic,
        "down",
        h.since,
        err.kind === "rate_limit"
          ? `⚠️ ${ctx.label} reactor hit the ${ctx.label} API rate limit${err.retryAfter ? ` (resets ${hhmm(err.retryAfter)})` : ""}. It polls ${ctx.liveCount} repo(s) every ${Math.round(ctx.intervalMs / 1000)}s; to poll less, raise reactor.intervalMs in the squadrant config.`
          : `⚠️ ${ctx.label} reactor cannot read ${name(topic)} since ${hhmm(h.since)}: ${err.message}. Its events are delayed until it recovers.`,
      );
    }
    next.topics[topic] = h;
  }

  // Only a run that reached its topics says anything about them.
  if (!failed.has("*")) {
    for (const topic of ["*", ...live]) {
      const old = next.topics[topic];
      if (!old || failed.has(topic)) continue;
      if (old.alerted) event(topic, "up", old.since, `✅ ${ctx.label} reactor reads ${name(topic)} again (was failing since ${hhmm(old.since)}).`);
      delete next.topics[topic];
    }
  }
  return { next, events };
}

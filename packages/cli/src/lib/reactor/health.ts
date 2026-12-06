import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SourceError, SourceEvent } from "./types.js";

export const HEALTH_ALERT_AFTER_MS = 30 * 60 * 1000;
/** An outage with the machine offline is mentioned (once, on recovery) only when it lasted this long: events from a shorter one were delayed by minutes, not worth a captain turn. */
export const OFFLINE_NOTICE_AFTER_MS = 2 * 60 * 60 * 1000;
/** Longest wait between retries while offline. */
export const OFFLINE_BACKOFF_MAX_MS = 10 * 60 * 1000;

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
  /** The machine had no network (DNS for the source failed) since this time; `attempts` failed polls so far. Not a reactor failure: never alerted while it lasts. */
  offline?: { since: string; attempts: number };
  /** A sleep, wake or outage cut the last run short: when the source is reachable again, an unannounced failure's 30-minute clock restarts, so that time never counts toward it. */
  interrupted?: boolean;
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

/** An error as a captain line shows it: its first non-empty line (skipping a "Command failed: …" line when more follows), at most 200 chars. */
function brief(message: string): string {
  const lines = message.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1 && lines[0].startsWith("Command failed:")) lines.shift();
  return (lines[0] ?? "").slice(0, 200);
}

/** Pure: the health record while offline, and the wait before the next poll (doubling from the tick interval, capped). */
export function markOffline(prev: SourceHealth, now: Date, intervalMs: number): SourceHealth {
  const attempts = (prev.offline?.attempts ?? 0) + 1;
  const wait = Math.min(intervalMs * 2 ** attempts, OFFLINE_BACKOFF_MAX_MS);
  return {
    topics: prev.topics,
    interrupted: true,
    offline: { since: prev.offline?.since ?? now.toISOString(), attempts },
    pausedUntil: new Date(now.getTime() + wait).toISOString(),
  };
}

/** Pure: after an interruption, restart the 30-minute clock of every failure not yet announced (an announced one keeps its `since`: its recovery line is keyed on it). */
export function restartClocks(prev: SourceHealth, now: Date): SourceHealth {
  if (!prev.interrupted) return prev;
  return {
    ...prev,
    topics: Object.fromEntries(
      Object.entries(prev.topics).map(([k, t]) => [k, t.alerted ? t : { ...t, since: now.toISOString() }]),
    ),
  };
}

/** Pure: the one line after an outage that lasted at least OFFLINE_NOTICE_AFTER_MS; undefined for a short one. */
export function offlineRecoveryEvent(prev: SourceHealth, now: Date, ctx: { source: string; label: string }): SourceEvent | undefined {
  if (!prev.offline || now.getTime() - Date.parse(prev.offline.since) < OFFLINE_NOTICE_AFTER_MS) return undefined;
  return {
    id: `reactor:${ctx.source}:*:offline:${prev.offline.since}`,
    topic: "*",
    kind: "reactor.health",
    summary: `ℹ️ Machine offline from ${hhmm(prev.offline.since)} to ${hhmm(now.toISOString())}: ${ctx.label} events from that time were delayed and are delivered now.`,
  };
}

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** Pure: fold one run's errors into the health record and return the captain-facing health events. */
export function updateHealth(
  prev: SourceHealth,
  topics: string[],
  live: string[],
  errors: SourceError[],
  runFailed: string | undefined,
  now: Date,
  ctx: { source: string; label: string; intervalMs: number; liveCount: number },
): { next: SourceHealth; events: SourceEvent[] } {
  const wanted = new Set(["*", ...topics]);
  const next: SourceHealth = {
    topics: Object.fromEntries(Object.entries(prev.topics).filter(([topic]) => wanted.has(topic))),
  };
  const events: SourceEvent[] = [];
  const name = (topic: string) => (topic === "*" ? "its topics" : topic);
  const event = (topic: string, state: "down" | "up", since: string, summary: string) =>
    events.push({ id: `reactor:${ctx.source}:${topic}:${state}:${since}`, topic, kind: "reactor.health", summary });

  // A rate limit is per account: fold it into "*" so a subscriber hears it once.
  const failed = new Map<string, SourceError>();
  for (const e of errors) {
    const key = e.kind === "rate_limit" ? "*" : (e.topic ?? "*");
    if (!failed.has(key) || e.kind === "rate_limit") failed.set(key, e);
    if (e.kind === "rate_limit" && e.retryAfter && (!next.pausedUntil || e.retryAfter > next.pausedUntil)) {
      next.pausedUntil = e.retryAfter;
    }
  }
  if (runFailed !== undefined) failed.set("*", { message: runFailed });

  for (const [topic, err] of failed) {
    // Turning into a rate limit is a new outage: announced at once, with its own id.
    const old = err.kind === "rate_limit" && next.topics[topic]?.kind !== "rate_limit" ? undefined : next.topics[topic];
    const h: TopicHealth = {
      since: old?.since ?? now.toISOString(),
      lastError: err.message,
      ...(err.kind ? { kind: err.kind } : {}),
      alerted: old?.alerted ?? false,
    };
    const due = err.kind === "rate_limit" || now.getTime() - Date.parse(h.since) >= HEALTH_ALERT_AFTER_MS;
    if (!h.alerted && due) {
      h.alerted = true;
      event(
        topic,
        "down",
        h.since,
        err.kind === "rate_limit"
          ? `⚠️ ${ctx.label} reactor hit the ${ctx.label} API rate limit${err.retryAfter ? ` (resets ${hhmm(err.retryAfter)})` : ""}. It polls ${ctx.liveCount} repo(s) every ${Math.round(ctx.intervalMs / 1000)}s; to poll less, raise reactor.intervalMs in the squadrant config.`
          : `⚠️ ${ctx.label} reactor cannot read ${name(topic)} since ${hhmm(h.since)}: ${brief(err.message)}. Its events are delayed until it recovers.`,
      );
    }
    next.topics[topic] = h;
  }

  // Only a run that reached its topics says anything about them (with nothing live, nothing was proven).
  if (!failed.has("*") && live.length > 0) {
    for (const topic of ["*", ...live]) {
      const old = next.topics[topic];
      if (!old || failed.has(topic)) continue;
      if (old.alerted) event(topic, "up", old.since, `✅ ${ctx.label} reactor reads ${name(topic)} again (was failing since ${hhmm(old.since)}).`);
      delete next.topics[topic];
    }
  }
  return { next, events };
}

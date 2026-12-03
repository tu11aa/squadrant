import { lookup as dnsLookup } from "node:dns/promises";

/**
 * Wall time minus monotonic time beyond this means the machine slept inside the span. The monotonic
 * clock (process.hrtime) stops during macOS sleep while Date.now() keeps going, so ordinary timer
 * jitter stays far below it and a real sleep (a lid-closed DarkWake is already seconds) is above it.
 */
export const SLEEP_SLACK_MS = 30_000;

export interface SpanClock {
  /** Wall clock, ms (default Date.now). */
  wall(): number;
  /** Monotonic clock that does not run during sleep, ms (default process.hrtime). */
  mono(): number;
}

export const realSpanClock: SpanClock = {
  wall: () => Date.now(),
  mono: () => Number(process.hrtime.bigint() / 1_000_000n),
};

/** Pure: did a span with these two elapsed times contain a sleep? */
export function sleptDuring(wallMs: number, monoMs: number, slackMs: number = SLEEP_SLACK_MS): boolean {
  return wallMs - monoMs > slackMs;
}

/** Run `fn` and say whether the machine slept while it ran. A throw from `fn` is returned, not thrown. */
export async function measureSpan<T>(
  fn: () => Promise<T>,
  clock: SpanClock = realSpanClock,
): Promise<{ slept: boolean; result: { ok: true; value: T } | { ok: false; error: unknown } }> {
  const w0 = clock.wall();
  const m0 = clock.mono();
  let result: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await fn() };
  } catch (error) {
    result = { ok: false, error };
  }
  return { slept: sleptDuring(clock.wall() - w0, clock.mono() - m0), result };
}

/** Cheap reachability check: can `host` be resolved within `timeoutMs`? Never throws. */
export async function isOnline(
  host: string = "api.github.com",
  opts: { timeoutMs?: number; lookup?: (host: string) => Promise<unknown> } = {},
): Promise<boolean> {
  const look = opts.lookup ?? dnsLookup;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      look(host),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("dns timeout")), opts.timeoutMs ?? 3000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

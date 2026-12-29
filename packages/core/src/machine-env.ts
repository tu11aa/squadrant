import { execFile } from "node:child_process";
import { connect } from "node:net";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/** Wall time minus monotonic time beyond this means the monotonic clock stopped during a sleep. */
export const SLEEP_SLACK_MS = 30_000;
/** A failure this soon after the machine woke is the wake's doing (network, DNS, gh not up yet), not the source's. */
export const JUST_WOKE_MS = 60_000;

export interface SpanClock {
  /** Wall clock, ms (default Date.now). */
  wall(): number;
  /** Monotonic clock, ms (default process.hrtime). */
  mono(): number;
}

/**
 * NOTE: process.hrtime is uv_hrtime. On Linux (CLOCK_MONOTONIC) it stops during suspend, so wall-vs-mono
 * reveals a sleep. On darwin libuv 1.51 (Node 22) uses mach_continuous_time, which keeps running through
 * sleep (src/unix/darwin.c, uv__hrtime), so there the gap is always ~0 and kern.waketime is the real signal.
 */
export const realSpanClock: SpanClock = {
  wall: () => Date.now(),
  mono: () => Number(process.hrtime.bigint() / 1_000_000n),
};

/** Pure: did a span with these two elapsed times contain a sleep (stopping-monotonic-clock platforms only)? */
export function sleptDuring(wallMs: number, monoMs: number, slackMs: number = SLEEP_SLACK_MS): boolean {
  return wallMs - monoMs > slackMs;
}

/** Pure: parse `sysctl -n kern.waketime` ("{ sec = 1796304626, usec = 94428 } Thu ...") into epoch ms. */
export function parseWakeTime(out: string): number | undefined {
  const m = /sec\s*=\s*(\d+)/.exec(out);
  return m ? Number(m[1]) * 1000 : undefined;
}

/** Epoch ms of the last wake (a DarkWake counts) on darwin; undefined elsewhere or when unreadable. Never throws. */
export async function lastWakeMs(): Promise<number | undefined> {
  if (process.platform !== "darwin") return undefined;
  try {
    return parseWakeTime((await execFileP("sysctl", ["-n", "kern.waketime"], { timeout: 2000 })).stdout);
  } catch {
    // harmless: a system that does not say when it woke
    return undefined;
  }
}

/**
 * Run `fn` and say whether the machine slept or only just woke around it. A throw from `fn` is returned.
 * The wake time is read only when the run failed (threw, or `failed(value)`) or took longer than the slack: a quick success is never second-guessed.
 */
export async function measureSpan<T>(
  fn: () => Promise<T>,
  opts: { clock?: SpanClock; wakeMs?: () => Promise<number | undefined>; failed?: (value: T) => boolean } = {},
): Promise<{ slept: boolean; result: { ok: true; value: T } | { ok: false; error: unknown } }> {
  const clock = opts.clock ?? realSpanClock;
  const w0 = clock.wall();
  const m0 = clock.mono();
  let result: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await fn() };
  } catch (error) {
    result = { ok: false, error };
  }
  const w1 = clock.wall();
  if (sleptDuring(w1 - w0, clock.mono() - m0)) return { slept: true, result };
  if (result.ok && !opts.failed?.(result.value) && w1 - w0 <= SLEEP_SLACK_MS) return { slept: false, result };
  const wake = await (opts.wakeMs ?? lastWakeMs)();
  // Wake times have 1 s resolution: a wake in the poll's first second counts as inside it.
  const justWoke = wake !== undefined && (wake >= w0 - 1000 || w1 - wake < JUST_WOKE_MS);
  return { slept: justWoke, result };
}

/** Cheap reachability check: can a TCP connection to host:443 open within `timeoutMs`? Never throws. A cached DNS answer proves nothing. */
export function isOnline(
  host: string = "api.github.com",
  opts: { timeoutMs?: number; port?: number; connect?: typeof connect } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = (opts.connect ?? connect)({ host, port: opts.port ?? 443 });
    const done = (ok: boolean) => {
      clearTimeout(timer);
      sock.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), opts.timeoutMs ?? 3000);
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

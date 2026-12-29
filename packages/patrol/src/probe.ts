// Asking the daemon whether it is there. On a full machine it is slow, and so may this run be: a time-out of ours
// that fires late says nothing about the daemon, so a timer of our own is watched while we ask.

export type DaemonAnswer = "answered" | "silent" | "timeout";
export interface Probe { answer: DaemonAnswer; late: boolean }

const TICK_MS = 500;
export const LATE_TIMER_MS = 2000;
/** Above this load per core the machine is overloaded. */
export const OVERLOAD_PER_CORE = 2;

export const isOverloaded = (m: { load: number; cores: number }): boolean => m.load > OVERLOAD_PER_CORE * m.cores;

export async function probeDaemon(ping: () => Promise<DaemonAnswer>, now: () => number = () => Date.now()): Promise<Probe> {
  let due = now() + TICK_MS, worst = 0;
  const look = () => { worst = Math.max(worst, now() - due); due = now() + TICK_MS; };
  const timer = setInterval(look, TICK_MS);
  try {
    const answer = await ping();
    look();
    return { answer, late: worst > LATE_TIMER_MS };
  } finally {
    clearInterval(timer);
  }
}

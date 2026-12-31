import { promises as fs } from "node:fs";

/** A lock older than this is left over from a dead writer and is taken over. */
const LOCK_STALE_MS = 10_000;

const isStale = async (dir: string) => {
  const st = await fs.stat(dir).catch(() => /* harmless: it is gone already */ null);
  return !!st && Date.now() - st.mtimeMs > LOCK_STALE_MS;
};

/**
 * Cross-process lock (a mkdir lock: atomic on every platform). `lock` is the lock directory; its parent must
 * exist. Takeover of a dead writer's lock is itself guarded, so two waiters cannot both remove it — the second
 * would delete the first one's fresh lock.
 */
export async function withFileLock<T>(lock: string, fn: () => Promise<T>): Promise<T> {
  for (;;) {
    try { await fs.mkdir(lock); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (await isStale(lock)) {
        const takeover = `${lock}.takeover`;
        if (await fs.mkdir(takeover).then(() => true, () => /* harmless: somebody else takes it over */ false)) {
          if (await isStale(lock)) await fs.rmdir(lock).catch(() => { /* harmless: somebody else removed it first */ });
          await fs.rmdir(takeover).catch(() => { /* harmless: somebody else removed it first */ });
          continue;
        }
        if (await isStale(takeover)) await fs.rmdir(takeover).catch(() => { /* harmless: somebody else removed it first */ });
      }
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  try { return await fn(); } finally { await fs.rmdir(lock).catch(() => { /* harmless: a lock that stays is taken over when it is old */ }); }
}

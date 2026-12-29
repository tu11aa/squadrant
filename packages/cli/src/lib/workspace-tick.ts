// `squadrant workspace reconcile` in a process of its own: the daemon's daily run (#1268) and the dashboard's check (#1337).
import { execFile, spawn } from "node:child_process";
import { catalogExists, openStore, RECONCILE_STATE_KEY } from "@squadrant/workspace-catalog";
import { reportFault } from "@squadrant/shared";

export const RECONCILE_EVERY_MS = 24 * 60 * 60 * 1000;

/** The dashboard's check: waits for the result, and rejects with the line the command printed. */
export function runWorkspaceReconcile(cli: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [cli, "workspace", "reconcile", "--by", "dashboard"], { timeout: 60_000, env: { ...process.env, FORCE_COLOR: "0", SQUADRANT_DAEMON_SKIP: "1" } },
      (e, _out, stderr) => (e ? reject(new Error(stderr.trim().split("\n").pop() || e.message)) : resolve()));
  });
}

/** Starts a reconcile when there is a catalog and the last run is over a day old. Never creates a catalog, never throws. */
export function maybeSpawnWorkspaceReconcile(d: {
  now: () => number; catalogExists: () => boolean; lastRun: () => number | null; spawn: () => void; log: (m: string) => void;
}): boolean {
  try {
    if (!d.catalogExists()) return false;
    const last = d.lastRun();
    if (last !== null && d.now() - last <= RECONCILE_EVERY_MS) return false;
    d.spawn();
    return true;
  } catch (e) {
    d.log(`workspace reconcile skipped: ${(e as Error).message}`);
    return false;
  }
}

function lastReconcile(): number | null {
  const store = openStore(undefined, { readOnly: true });
  try {
    const at = Date.parse(store.getState(RECONCILE_STATE_KEY) ?? "");
    return Number.isNaN(at) ? null : at;
  } finally { store.close(); }
}

/** The host's tick. Remembers its own last start, so a run that fails is not started again every minute. */
export function createWorkspaceTick(cli: string, log: (m: string) => void): () => void {
  let started: number | null = null;
  let said = ""; // a failure that repeats every tick (a Node without node:sqlite) is logged once
  const once = (m: string) => { if (m !== said) log((said = m)); };
  return () => {
    const now = Date.now();
    if (started !== null && now - started <= RECONCILE_EVERY_MS) return;
    const ran = maybeSpawnWorkspaceReconcile({
      now: () => now, catalogExists, lastRun: lastReconcile, log: once,
      spawn: () => {
        const child = spawn(process.execPath, [cli, "workspace", "reconcile"], { stdio: "ignore", detached: true });
        child.on("error", (e) => log(`workspace reconcile did not start: ${e.message}`));
        child.on("exit", (code) => {
          if (!code) return;
          log(`workspace reconcile failed (exit ${code}); run it by hand to see why: squadrant workspace reconcile`);
          reportFault({ area: "documents", what: "the daily look at the documents failed; run it by hand to see why: squadrant workspace reconcile", first: true });
        });
        child.unref();
      },
    });
    if (ran) started = now;
  };
}

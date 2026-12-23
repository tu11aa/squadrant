// The daemon's daily `squadrant workspace reconcile`, in a process of its own (#1268).
import { spawn } from "node:child_process";
import { catalogExists, openStore, RECONCILE_STATE_KEY } from "@squadrant/workspace-catalog";

export const RECONCILE_EVERY_MS = 24 * 60 * 60 * 1000;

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
        child.on("exit", (code) => { if (code) log(`workspace reconcile failed (exit ${code}); run it by hand to see why: squadrant workspace reconcile`); });
        child.unref();
      },
    });
    if (ran) started = now;
  };
}

// Patrol runs from a copy of its own, outside the installed package: a build that breaks Patrol leaves the copy of
// before at work, and that one takes the build back. It is taken from a build only after that ran well, and after a trial.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ownPatrolPath, RUNS_ALONE } from "@squadrant/patrol";

const TRIAL_MS = 30_000;

/** One run in an empty state of its own, which knows no daemon and no install. Gives what was wrong. */
function tryPatrol(script: string, nodeBin: string): string | undefined {
  const dir = mkdtempSync(join(tmpdir(), "squadrant-patrol-trial-"));
  try {
    writeFileSync(join(dir, "config.json"), "{}");
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("SQUADRANT_")));
    const r = spawnSync(nodeBin, [script], { cwd: dir, encoding: "utf-8", timeout: TRIAL_MS, env: { ...env, SQUADRANT_CONFIG: join(dir, "config.json") } });
    if (r.status !== 0) return `${r.error?.message ?? (r.signal ? `ended by ${r.signal}` : `exit code ${r.status}`)}\n${r.stderr ?? ""}`.trim();
    return existsSync(join(dir, "state", "patrol", "run-state.json")) ? undefined : "it ended without having looked";
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Take the Patrol of the installed build. Gives what was wrong with it; the copy of before stays then. */
export function adoptPatrol(o: { from: string; nodeBin: string; stateRoot: string }): string | undefined {
  if (!existsSync(o.from)) return `${o.from} is missing`;
  const script = readFileSync(o.from), own = ownPatrolPath(o.stateRoot);
  if (!script.includes(RUNS_ALONE) || (existsSync(own) && readFileSync(own).equals(script))) return undefined;
  mkdirSync(dirname(own), { recursive: true });
  const next = join(dirname(own), "next.mjs");
  writeFileSync(next, script);
  const wrong = tryPatrol(next, o.nodeBin);
  if (wrong) rmSync(next, { force: true });
  else renameSync(next, own);
  return wrong;
}

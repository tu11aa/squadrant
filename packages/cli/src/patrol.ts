// The entry launchd runs every minute (dist/patrol.js): one look, the workarounds, then it ends.
import "./lib/suppress-sqlite-warning.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runPatrol } from "@squadrant/patrol";
import { reportFault } from "@squadrant/shared";
import { patrolDeps } from "./lib/patrol-host.js";

/** A run that hangs must not hold the next ones off. */
const LIMIT_MS = 120_000;

async function main(): Promise<void> {
  const limit = setTimeout(() => {
    reportFault({ area: "patrol", what: "a run of Patrol took too long and was ended", first: true });
    process.exit(1);
  }, LIMIT_MS);
  let version: string | undefined;
  try { version = (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf-8")) as { version?: string }).version; } catch { /* harmless: a copy on its own */ }
  await runPatrol(patrolDeps({ ...(version ? { version } : {}) }), { now: process.argv.includes("--now") });
  clearTimeout(limit);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    reportFault({ area: "patrol", what: "a run of Patrol failed", error: e, first: true });
    process.stderr.write(`patrol: ${(e as Error).message}\n`);
    process.exit(1);
  },
);

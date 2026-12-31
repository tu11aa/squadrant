// Daemon-side capabilities for the Telegram control surfaces (#402/#403). The
// CLI layer owns process spawning + socket access; the core bridge only sees the
// injected closures. EVERYTHING that shells out uses async execFile (promisified)
// with an argv array — never *Sync on the daemon poll path (event-loop
// starvation, learning #2) and never a shell string (argv already validated by
// parseCommand).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sendRequest } from "../protocol.js";
import type { ComponentHealth } from "@squadrant/patrol";

const pExecFile = promisify(execFile);

// Telegram message hard limit is 4096 chars; cap below it with headroom for the
// truncation marker + any reply framing.
const MAX_OUTPUT = 3500;

/** Combine a command's stdout/stderr into one capped, human-readable reply. */
export function capOutput(stdout: string, stderr: string, max = MAX_OUTPUT): string {
  const out = stdout.trim();
  const err = stderr.trim();
  let combined = out;
  if (err) combined = combined ? `${combined}\n[stderr] ${err}` : `[stderr] ${err}`;
  if (!combined) combined = "(no output)";
  if (combined.length > max) combined = combined.slice(0, max) + "\n…[truncated]";
  return combined;
}

const COMMAND_TIMEOUT_MS = 60_000;

/** Run a curated squadrant CLI argv via async execFile, returning capped output.
 *  argv is the validated vector from parseCommand — passed as an array (no shell). */
export function createRunCommand(cliBin: string): (argv: string[]) => Promise<string> {
  return async (argv: string[]) => {
    try {
      const { stdout, stderr } = await pExecFile(
        process.execPath,
        [cliBin, ...argv],
        { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      );
      return capOutput(stdout ?? "", stderr ?? "");
    } catch (e) {
      // execFile rejects on non-zero exit / timeout; surface its captured output.
      const err = e as { stdout?: string; stderr?: string; message?: string };
      return capOutput(err.stdout ?? "", err.stderr ?? err.message ?? "command failed");
    }
  };
}

/** Pure tri-state captain liveness (#834). `unknown` is NOT the same as dead:
 *  a transient miss (e.g. the window after a daemon restart while the opencode
 *  address re-resolves) must never be reported to the operator as unreachable. */
export type CaptainAliveState = "alive" | "dead" | "unknown";

/** Pure: classify a project's captain row.
 *   - "alive"   — state "alive"
 *   - "dead"    — state "gone" (crash) or "stopped" (workspace closed): definitively down
 *   - "unknown" — missing row, or state "unknown"/"stale": no signal, treat as transient */
export function captainAliveStateFromHealth(rows: ComponentHealth[], project: string): CaptainAliveState {
  const row = rows.find((h) => h.kind === "captain" && h.project === project);
  if (!row) return "unknown";
  if (row.state === "alive") return "alive";
  if (row.state === "gone" || row.state === "stopped") return "dead";
  return "unknown";
}

/** Boolean view: a captain counts alive ONLY in state "alive" — stopped (closed),
 *  gone (crashed), and unknown/missing all mean "not alive" → boot (#517). */
export function isCaptainAliveFromHealth(rows: ComponentHealth[], project: string): boolean {
  return captainAliveStateFromHealth(rows, project) === "alive";
}

/** Liveness probe via the daemon health endpoint (mirrors group.ts isCaptainAlive).
 *  A probe failure is `unknown`, not `dead` — no signal is not evidence of death (#834). */
export function createIsCaptainAlive(sock: string): (project: string) => Promise<CaptainAliveState> {
  return async (project: string) => {
    try {
      const health = (await sendRequest(sock, { kind: "health", project }, 5000)) as ComponentHealth[];
      return captainAliveStateFromHealth(health ?? [], project);
    } catch {
      // harmless: unknown is an answer of the probe
      return "unknown";
    }
  };
}

/** Boot a captain via async execFile (NEVER execSync on the daemon hot path).
 *  --headless (#520): the daemon has no CMUX_WORKSPACE_ID and no terminal, so
 *  a plain `squadrant launch` would open the cmux GUI app and exit 0 without
 *  ever creating a workspace. --headless makes launch drive runtime.spawn
 *  directly instead. `log`, when given, records the subprocess's captured
 *  output (or failure) so a broken launch leaves a diagnostic trail instead
 *  of failing silently while ensureCaptainAlive polls to a timeout. */
export function createLaunch(cliBin: string, log?: (m: string) => void): (project: string) => Promise<void> {
  return (project: string) =>
    new Promise<void>((resolve, reject) => {
      execFile(
        process.execPath,
        [cliBin, "launch", project, "--headless"],
        { timeout: 30_000 },
        (err, stdout, stderr) => {
          const output = capOutput(stdout ?? "", stderr ?? "");
          if (err) {
            log?.(`launch ${project} failed: ${output}`);
            reject(err);
            return;
          }
          if (output !== "(no output)") log?.(`launch ${project}: ${output}`);
          resolve();
        },
      );
    });
}

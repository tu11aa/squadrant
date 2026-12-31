// src/control/launchd.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync, openSync, writeSync, closeSync, unlinkSync, statSync, constants } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { daemonLogPath, logsRoot, isolatedConfigDir, loadConfig, patrolOn, reportFault, stateRoot, writeFileAtomicSync } from "@squadrant/shared";
import { installPatrolJob, ownPatrolPath, PATROL_LABEL, removePatrolJob, RUNS_ALONE } from "@squadrant/patrol";
import { logRestartTrigger } from "./restart-trigger.js";

export const LABEL = "com.squadrant.daemon";

export function plistPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
}

/**
 * Canonical path to the compiled daemon entrypoint, resolved relative to THIS
 * module (squadrantd.js is a sibling of the bundled entry in <dist>/). This is
 * the single source of truth — callers must NOT recompute it (a hardcoded
 * ~/.config/squadrant/dist path crash-loops the agent with MODULE_NOT_FOUND
 * because runtime-sync never mirrors compiled output there).
 */
export function daemonEntryPath(): string {
  const p = join(dirname(fileURLToPath(import.meta.url)), "squadrantd.js");
  if (!existsSync(p)) {
    throw new Error(
      `daemonEntryPath: compiled entry not found at '${p}'; ` +
      `run 'npm run build' — a src-tree or missing path in the launchd plist causes a MODULE_NOT_FOUND crash-loop (#259)`,
    );
  }
  return p;
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function xmlUnescape(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/**
 * Extract the [nodeBin, daemonEntry] pair from a plist's ProgramArguments
 * array (the exact shape renderPlist emits). Returns null for anything that
 * doesn't match — a missing key, a hand-edited plist, or garbage.
 */
export function parseProgramArgs(plistXml: string): { nodeBin: string; daemonEntry: string } | null {
  const m = plistXml.match(/<key>ProgramArguments<\/key>\s*<array><string>([^<]*)<\/string><string>([^<]*)<\/string><\/array>/);
  if (!m) return null;
  return { nodeBin: xmlUnescape(m[1]), daemonEntry: xmlUnescape(m[2]) };
}

export interface ForeignInstall {
  /** The squadrantd.js path currently registered in the on-disk plist. */
  registeredEntry: string;
  /** This process's own daemonEntryPath(). */
  thisEntry: string;
  /**
   * #752: true when registeredEntry/thisEntry look like the SAME install
   * manager's path for two different versions (a routine upgrade), false
   * when they look like genuinely different installs (the real #670 case).
   */
  isUpgrade: boolean;
}

/**
 * #752: "same install manager, new version" (e.g. pnpm's per-version store
 * path `.pnpm/squadrant@0.19.2/...` -> `.pnpm/squadrant@0.19.3/...`) is a
 * normal upgrade, not a hijack — the #670 guard must not cry wolf on every
 * routine `pnpm add -g squadrant@latest`. Structural check: every path
 * segment is identical except exactly one, and that one segment differs only
 * in a `<name>@<version>` suffix sharing the same `<name>`. A genuinely
 * different install (npm vs pnpm, a repo checkout, an unrelated nvm path)
 * either differs in more than one segment or isn't shaped like
 * `<name>@<version>` at all, so it stays classified as a hijack.
 */
export function isVersionUpgrade(registeredEntry: string, thisEntry: string): boolean {
  const a = registeredEntry.split("/");
  const b = thisEntry.split("/");
  if (a.length !== b.length) return false;

  let diffIndex = -1;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      if (diffIndex !== -1) return false; // more than one differing segment
      diffIndex = i;
    }
  }
  if (diffIndex === -1) return false; // identical paths — not handled here

  const versionedSegment = /^(.+)@([^@]+)$/;
  const ma = a[diffIndex].match(versionedSegment);
  const mb = b[diffIndex].match(versionedSegment);
  return ma !== null && mb !== null && ma[1] === mb[1] && ma[2] !== mb[2];
}

/**
 * #670: two different squadrant installs (e.g. an accidental pnpm + npm
 * duplicate) each resolve their OWN daemonEntryPath() and, absent this
 * check, will happily overwrite each other's plist registration — the
 * flip-flop that caused the production crash-loop. A registered entry only
 * counts as "foreign" (unsafe to overwrite) when it differs from this
 * install's own entry AND the file it points at still exists; a registered
 * entry that's gone is not foreign — but ensureDaemon still never reclaims it
 * implicitly (it may be mid `npm i -g`); only `heal daemon` does.
 */
export function detectForeignInstall(
  parsed: { daemonEntry: string } | null,
  thisEntry: string,
  registeredEntryExists: boolean,
): ForeignInstall | null {
  if (!parsed) return null;
  if (parsed.daemonEntry === thisEntry) return null;
  if (!registeredEntryExists) return null;
  return {
    registeredEntry: parsed.daemonEntry,
    thisEntry,
    isUpgrade: isVersionUpgrade(parsed.daemonEntry, thisEntry),
  };
}

/**
 * Strip per-shell ephemeral PATH entries (Claude Code plugin cache dirs, cmux
 * per-pane shim dirs, fnm per-shell dirs) and
 * dedupe so the plist content is stable across squadrant invocations from
 * different shells. Without this, a captain shell (PATH includes
 * ~/.claude/plugins/cache/* bin dirs) vs a fresh login shell would each
 * rewrite the plist and kickstart -k the daemon, killing in-flight tasks
 * (incident 2026-05-21, observations 8704/8707/8711).
 */
export function sanitizePathForPlist(path: string): string {
  const seen = new Set<string>();
  const stable: string[] = [];
  for (const p of path.split(":")) {
    if (!p) continue;
    if (p.includes("/.claude/plugins/")) continue;
    // cmux's per-pane shim dir (~/.cmuxterm/cmux-cli-shims/<panel-uuid>) differs
    // in every pane, and pins the daemon to one pane's shims.
    if (p.includes("/.cmuxterm/cmux-cli-shims/")) continue;
    // fnm's per-shell dir (~/.local/state/fnm_multishells/<pid>_<ts>/bin) differs
    // in every shell and is deleted when that shell exits.
    if (p.includes("/fnm_multishells/")) continue;
    if (seen.has(p)) continue;
    seen.add(p);
    stable.push(p);
  }
  return stable.join(":");
}

export const AGENT_BINS = ["cmux", "claude", "opencode", "codex", "gemini", "node"];

/**
 * Resolve absolute directories for known agent + tool binaries via `which`, so
 * the launchd daemon's PATH includes them regardless of the install-time shell.
 * Missing binaries are skipped silently.
 */
export function resolveAgentBinDirs(): string[] {
  const dirs: string[] = [];
  for (const bin of AGENT_BINS) {
    try {
      const out = execFileSync("which", [bin], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
      const resolved = out.trim();
      if (resolved) dirs.push(dirname(resolved));
    } catch {
      // harmless: binary not found on this machine — skip
    }
  }
  const seen = new Set<string>();
  return dirs.filter(d => {
    if (seen.has(d)) return false;
    seen.add(d);
    return true;
  });
}

/**
 * Compose a stable daemon PATH by prepending resolved agent bin dirs to the
 * sanitized install-shell PATH.  Agent dirs take priority (prepended) and are
 * deduped against the sanitized entries so the output is deterministic.
 */
export function buildDaemonPath(shellPath: string): string {
  // Sanitize the agent dirs too: inside cmux, `which claude` resolves to the
  // pane's shim dir.
  return sanitizePathForPlist([...resolveAgentBinDirs(), shellPath].join(":"));
}

/**
 * Red-team #3 (High): launchd starts the daemon with a minimal PATH that does
 * NOT include where `claude`/`codex`/`opencode` live (nvm/cmux dirs), so every
 * headless `spawn` failed `ENOENT` in the real deployment (shell tests + fake
 * spawn hid it). We bake the installing process's PATH into the plist so the
 * daemon and its spawned crew children resolve the provider binaries.
 *
 * ProcessType (t47): unset means "Standard", which launchd runs at a lower CPU
 * priority than anything started from a terminal. While tests and builds filled
 * the machine the daemon answered later than its callers wait, and looked down.
 */
export function renderPlist(nodeBin: string, daemonEntry: string, pathEnv = ""): string {
  const logPath = daemonLogPath(); // #983 6a: XDG state, was ~/.config/squadrant
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xmlEscape(nodeBin)}</string><string>${xmlEscape(daemonEntry)}</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xmlEscape(pathEnv)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardErrorPath</key><string>${xmlEscape(logPath)}</string>
  <key>StandardOutPath</key><string>${xmlEscape(logPath)}</string>
</dict>
</plist>
`;
}

/**
 * Semantic fingerprint of the <array> block inside the rendered plist. Used by
 * ensureDaemon to distinguish program-argument changes (merit a full restart)
 * from PATH-only changes (write updated plist, don't bounce the daemon).
 */
export function programArgsBlock(nodeBin: string, daemonEntry: string): string {
  return `<array><string>${xmlEscape(nodeBin)}</string><string>${xmlEscape(daemonEntry)}</string></array>`;
}

/**
 * Pure: which kickstart argv to use. `-k` (kill-then-restart) ONLY when the
 * plist changed. A plain `kickstart` starts a down daemon and is a no-op for a
 * healthy one — so a routine CLI call never bounces a running daemon (this was
 * a real bug: ensureDaemon ran on every `squadrant` invocation and `kickstart -k`
 * killed+restarted the daemon each time, orphaning in-flight headless crew).
 */
export function kickstartArgv(target: string, plistChanged: boolean): string[] {
  return plistChanged ? ["kickstart", "-k", target] : ["kickstart", target];
}

/**
 * True when the daemon entry belongs to a LINKED git worktree (`git worktree add` writes `.git`
 * as a file at the worktree root; entry is <root>/dist/squadrantd.js). Same structural signal
 * squadrantd.ts uses to refuse starting from one.
 */
export function isLinkedWorktreeEntry(entry: string): boolean {
  try { return statSync(join(dirname(entry), "..", ".git")).isFile(); }
  catch { /* harmless: no such file: no linked worktree */ return false; }
}

// `npm i -g` deletes the old package dir before writing the new one; a registered entry that is
// missing for a moment is usually that gap, so ensureDaemon re-checks before deciding.
let entryWait = { polls: 20, delayMs: 150 };

/** @internal — tests only */
export function _setEntryWaitForTest(polls: number, delayMs: number): void {
  entryWait = { polls, delayMs };
}

// In-process dedup: JS is single-threaded and ensureDaemon is synchronous, so
// true re-entrancy is impossible; this flag prevents sequential re-calls within
// the same process (e.g. index.ts + crew-control.ts) from re-running the
// bootout/bootstrap pair needlessly.
let restartInFlight = false;

/** @internal — reset only in tests; never call from production code */
export function _resetRestartInFlightForTest(): void {
  restartInFlight = false;
}

export function daemonLockPath(): string {
  return join(homedir(), ".config", "squadrant", "daemon.lock");
}

/**
 * Acquire a cross-process filesystem lock at ~/.config/squadrant/daemon.lock.
 * Uses O_EXCL for atomic, race-free creation. Cleans up stale locks (dead PID)
 * before the acquisition loop. Retries with a ~50 ms synchronous sleep up to
 * 20 times (~1 s total) before giving up.
 * Returns true on success, false if another live process holds the lock.
 */
export function tryAcquireDaemonLock(): boolean {
  const lp = daemonLockPath();

  // Stale-lock cleanup: if the owning PID is no longer alive, remove the file
  // so the next O_EXCL attempt succeeds.
  if (existsSync(lp)) {
    try {
      const pid = parseInt(readFileSync(lp, "utf-8").trim(), 10);
      if (!Number.isFinite(pid) || pid <= 0) {
        unlinkSync(lp);
      } else {
        try { process.kill(pid, 0); }
        catch { /* harmless: its process is gone, so the lock is taken over */ unlinkSync(lp); }
      }
    } catch { /* harmless: read/parse/unlink error — fall through to O_EXCL attempt */ }
  }

  // Atomic acquisition: O_EXCL guarantees only one process creates the file.
  for (let i = 0; i < 20; i++) {
    try {
      const fd = openSync(lp, constants.O_EXCL | constants.O_CREAT | constants.O_WRONLY);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      // harmless: somebody holds it; tried twenty times, then the answer is no
      if (i < 19) {
        // Synchronous sleep: gives the lock-holder time to finish and release.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  }
  return false; // another live process held the lock for > ~1 s — skip restart
}

/** Release the lock written by tryAcquireDaemonLock. */
export function releaseDaemonLock(): void {
  try { unlinkSync(daemonLockPath()); } catch { /* harmless: the lock is gone already */ }
}

interface DaemonDrift {
  plistPath: string;
  target: string;
  thisEntry: string;
  desired: string;
  current: string | null;
  changed: boolean;
  programChanged: boolean;
  foreignInstall: ForeignInstall | null;
  /** The plist names a different squadrantd.js whose file is gone (e.g. mid `npm i -g`). */
  missingRegisteredEntry: string | null;
}

/**
 * Read-only: render what the plist SHOULD look like for this environment and
 * diff it against what's on disk. Never writes and never touches launchctl —
 * safe to call from any role purely to detect and report drift. Throws if the
 * compiled daemon entry can't be resolved (see daemonEntryPath).
 */
function computeDaemonDrift(nodeBin: string): DaemonDrift {
  const p = plistPath();
  const entry = daemonEntryPath();
  const desired = renderPlist(nodeBin, entry, buildDaemonPath(process.env.PATH ?? ""));
  const current = existsSync(p) ? readFileSync(p, "utf-8") : null;
  const uid = process.getuid?.() ?? 0;
  const target = `gui/${uid}/${LABEL}`;

  const changed = current !== desired;
  // Semantic comparison: was the program-arg block itself different (not just
  // PATH)?  Program-arg changes are rare (rebuild/reinstall) and merit a full
  // bootout+reload; PATH varies across terminals so it must NOT trigger a
  // bounce (would orphan in-flight RPCs).
  const programChanged = current !== null && changed
    && !current.includes(programArgsBlock(nodeBin, entry));

  const parsedCurrent = current !== null ? parseProgramArgs(current) : null;
  // One existence check feeds both verdicts, so they can't disagree mid-install.
  const registeredEntryExists = parsedCurrent !== null && existsSync(parsedCurrent.daemonEntry);
  const foreignInstall = detectForeignInstall(parsedCurrent, entry, registeredEntryExists);

  const missingRegisteredEntry = parsedCurrent !== null && parsedCurrent.daemonEntry !== entry
    && !registeredEntryExists ? parsedCurrent.daemonEntry : null;

  return { plistPath: p, target, thisEntry: entry, desired, current, changed, programChanged, foreignInstall, missingRegisteredEntry };
}

/**
 * Pure: why the plist drifted, for the restart attribution line. `version` =
 * same install path with a different `<name>@<version>` segment, `path` = a
 * different daemon entry or node binary, `plist` = anything else in it (PATH, priority).
 */
export function describeDrift(drift: Pick<DaemonDrift, "current" | "desired" | "changed" | "programChanged">): string {
  if (!drift.changed) return "none";
  if (drift.current === null) return "plist missing";
  if (!drift.programChanged) return "plist (settings only)";
  const was = parseProgramArgs(drift.current);
  const now = parseProgramArgs(drift.desired);
  if (!was || !now) return "path (program args unparseable)";
  if (was.daemonEntry !== now.daemonEntry) {
    const kind = isVersionUpgrade(was.daemonEntry, now.daemonEntry) ? "version" : "path";
    return `${kind} (entry ${was.daemonEntry} -> ${now.daemonEntry})`;
  }
  return `path (node ${was.nodeBin} -> ${now.nodeBin})`;
}

/**
 * What launchd runs as Patrol: its own copy. Only a missing one is made here, from the patrol.js beside the daemon;
 * after that Patrol replaces it itself, once a new build has run well. A build that cannot run on its own is run in place.
 */
export function patrolScript(beside: string, root: string): string | undefined {
  const own = ownPatrolPath(root);
  if (existsSync(own)) return own;
  if (!existsSync(beside)) return undefined;
  const script = readFileSync(beside);
  if (!script.includes(RUNS_ALONE)) return beside;
  mkdirSync(dirname(own), { recursive: true });
  writeFileAtomicSync(own, script.toString("utf-8"));
  return own;
}

/**
 * Patrol's job goes where the daemon's goes: its copy is made from the patrol.js beside the registered squadrantd.js, so
 * a worktree or a second install never takes it over. No daemon registered, or Patrol off: no job.
 */
export function syncPatrolJob(): void {
  if (process.platform !== "darwin" || isolatedConfigDir()) return;
  const dir = dirname(plistPath());
  let on = true;
  try { on = patrolOn(loadConfig()); } catch { /* harmless: an unreadable config leaves it on */ }
  const daemon = existsSync(plistPath()) ? readFileSync(plistPath(), "utf-8") : "";
  const program = parseProgramArgs(daemon);
  const script = on && program ? patrolScript(join(dirname(program.daemonEntry), "patrol.js"), stateRoot()) : undefined;
  if (!program || !script) return removePatrolJob({ dir, label: PATROL_LABEL });
  const path = /<key>PATH<\/key><string>([^<]*)<\/string>/.exec(daemon)?.[1];
  installPatrolJob({ dir, label: PATROL_LABEL, nodeBin: program.nodeBin, script, env: { PATH: xmlUnescape(path ?? "") }, log: join(logsRoot(), "patrol.log") });
}

/** After the daemon is registered: a failure here must not stop the daemon from being looked after. */
function patrolWithDaemon(): void {
  try {
    syncPatrolJob();
  } catch (e) {
    process.stderr.write(`[squadrant] Patrol's job could not be set up: ${(e as Error).message}\n`);
    reportFault({ area: "patrol", what: "Patrol's launchd job could not be set up", error: e, first: true });
  }
}

/**
 * Write the plist (if changed), bootout on program-arg drift, and bootstrap.
 * Shared by applyDaemonDrift (implicit, cautious path) and reregisterDaemon
 * (explicit heal path) — both need the plist/service reconciled, they only
 * differ on how they kickstart afterward.
 */
function reconcilePlistAndService(drift: DaemonDrift): void {
  if (drift.changed) {
    mkdirSync(dirname(drift.plistPath), { recursive: true });
    // launchd won't create the log's parent dir; without it stderr is dropped.
    mkdirSync(logsRoot(), { recursive: true });
    writeFileSync(drift.plistPath, drift.desired);
  }

  if (drift.programChanged) {
    // unload the old instance so bootstrap picks up the new program args
    try { execFileSync("launchctl", ["bootout", drift.target], { stdio: "ignore" }); }
    catch { /* harmless: it was not loaded */ }
  }

  const uid = process.getuid?.() ?? 0;
  try { execFileSync("launchctl", ["bootstrap", `gui/${uid}`, drift.plistPath], { stdio: "ignore" }); }
  catch { /* harmless: it was loaded already; the health check sees a daemon that does not come up */ }
}

/**
 * The dangerous part: reconcile the plist/service, then a plain kickstart
 * (never -k, to avoid racing bootout's exit handler — see the comment at the
 * call site). Callers MUST already be authorized to mutate the shared daemon:
 * only ensureDaemon's captain-gated branch calls this.
 */
function applyDaemonDrift(drift: DaemonDrift): void {
  reconcilePlistAndService(drift);

  // Plain kickstart (never -k): no-op on a healthy daemon, starts one that
  // was booted-out above or that stopped for other reasons.  -k is avoided
  // because it races with bootout's exit handler and produces exit-113 when
  // the service hasn't finished unloading.
  execFileSync("launchctl", ["kickstart", drift.target], { stdio: "ignore" });
}

/**
 * #983 6a: the stderr path launchd loaded for the service, from `launchctl
 * print` output. Rewriting the plist does not change it — launchd only re-reads
 * StandardErrorPath on bootstrap (`squadrant heal daemon`, or next login).
 */
export function parseLaunchctlStderrPath(printOutput: string): string | null {
  const m = printOutput.match(/^\s*stderr path = (.+)$/m);
  return m ? m[1].trim() : null;
}

/** What launchd made of ProcessType when it loaded the service: `daemon` (none set), `interactive`, … */
export function parseLaunchctlSpawnType(printOutput: string): string | null {
  const m = printOutput.match(/^\s*spawn type = (\S+)/m);
  return m ? m[1] : null;
}

/** `launchctl print` of the service, or "" if not loaded. */
function printLoadedService(target: string): string {
  try {
    return execFileSync("launchctl", ["print", target], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    // harmless: an error is the answer: it is not loaded
    return "";
  }
}

/** The daemon log path launchd is currently writing, or null if not loaded. */
export function loadedDaemonLogPath(target: string): string | null {
  return parseLaunchctlStderrPath(printLoadedService(target));
}

/**
 * Read the live pid of the launchd service, or null if it isn't loaded/running.
 * `launchctl print <target>` prints a `pid = N` line while the job is up and
 * exits non-zero (throws) when the job isn't loaded — both are valid states,
 * not errors.
 */
export function getDaemonPid(target: string): number | null {
  try {
    const out = execFileSync("launchctl", ["print", target], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
    const m = out.match(/\bpid\s*=\s*(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  } catch {
    // harmless: an error is the answer: it is not loaded
    return null;
  }
}

export interface DaemonKickstartResult {
  target: string;
  pidBefore: number | null;
  pidAfter: number | null;
  restarted: boolean;
  /** Set when the restart was confirmed by pid change despite `kickstart -k` itself failing (see below). */
  note?: string;
}

/**
 * #729: `launchctl kickstart <target>` (no `-k`) is a no-op on an already
 * healthy daemon, and neither `bootstrap` nor a plain `kickstart` returning
 * without error means the daemon actually restarted. This is the explicit
 * operator bounce: always `kickstart -k` (kill-then-restart, unconditional —
 * unlike applyDaemonDrift's cautious plain kickstart used on every routine CLI
 * invocation) and poll the pid until it changes before reporting success.
 *
 * Code-review follow-up (#737): reregisterDaemon calls this right after a
 * bootout+bootstrap on program-arg drift — exactly the race the plain-kickstart
 * comment above warns about (`-k` racing bootout's exit handler → exit-113
 * while the old instance is still unloading). Retry the `kickstart -k` call
 * itself a bounded number of times before giving up.
 *
 * #741: on this same drift path, all `kickstart -k` retries can still lose
 * the race and exhaust — but by then launchd's own `bootstrap` (RunAtLoad)
 * may have already started the new instance. Exhausting retries is therefore
 * not proof of failure: before throwing, fall through to the same pid-change
 * poll used on the success path. If a new pid shows up, the daemon did
 * restart (just not via `-k`) — report `restarted: true` with a `note`
 * instead of a false FAILED. Only throw when polling also finds no new pid.
 *
 * #751: `pidBefore` defaults to a fresh `getDaemonPid` query, which is only
 * correct when nothing has touched the daemon between "before" and this call.
 * On the program-arg drift path, `reconcilePlistAndService`'s bootout+bootstrap
 * runs BEFORE this function and can itself already start the new instance
 * (RunAtLoad) — so a same-call `getDaemonPid` would capture the ALREADY-new
 * pid as the baseline, and a `kickstart -k` that keeps losing the race can
 * never show a "change" against it even though the daemon is already healthy.
 * Callers that reconcile first (reregisterDaemon) must pass the pid captured
 * BEFORE that reconcile so the poll compares against the true prior state.
 */
export function forceKickstartAndVerify(
  target: string,
  opts: { pollAttempts?: number; pollDelayMs?: number; kickstartRetries?: number; kickstartRetryDelayMs?: number; pidBefore?: number | null } = {},
): DaemonKickstartResult {
  const pollAttempts = opts.pollAttempts ?? 15;
  const pollDelayMs = opts.pollDelayMs ?? 300;
  const kickstartRetries = opts.kickstartRetries ?? 10;
  const kickstartRetryDelayMs = opts.kickstartRetryDelayMs ?? 300;

  const pidBefore = opts.pidBefore !== undefined ? opts.pidBefore : getDaemonPid(target);

  let kickstartError: unknown = null;
  for (let i = 0; i < kickstartRetries; i++) {
    try {
      execFileSync("launchctl", ["kickstart", "-k", target], { stdio: "ignore" });
      kickstartError = null;
      break;
    } catch (e) {
      kickstartError = e;
      if (i < kickstartRetries - 1) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, kickstartRetryDelayMs);
      }
    }
  }

  let pidAfter: number | null = null;
  for (let i = 0; i < pollAttempts; i++) {
    pidAfter = getDaemonPid(target);
    if (pidAfter !== null && pidAfter !== pidBefore) break;
    if (i < pollAttempts - 1) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pollDelayMs);
    }
  }

  const restarted = pidAfter !== null && pidAfter !== pidBefore;
  if (kickstartError && !restarted) throw kickstartError;

  return {
    target,
    pidBefore,
    pidAfter,
    restarted,
    ...(kickstartError ? { note: "kickstart -k refused; daemon restarted by bootstrap" } : {}),
  };
}

/**
 * #636: commands where a human's own act of typing them is itself the
 * authorization to reconcile/start the daemon — distinct from a captain
 * marker, but equally deliberate (never inferred, never incidental):
 *   - `launch`: boots a captain from a bare terminal. It never touches the
 *     daemon socket itself (cmux only), so without this the daemon would
 *     only get registered "one hop later" once the freshly-launched captain
 *     (now SQUADRANT_ROLE=captain-marked) runs its own first command — fine
 *     once a captain exists, but a needless extra step on a fresh install.
 *   - `init`: first-run scaffolding. Doesn't touch the daemon itself either,
 *     but authorizing it means the daemon can be registered as early as the
 *     very first `squadrant` invocation on a new machine.
 * `heal daemon` is deliberately NOT here: it calls reregisterDaemon()
 * directly (see heal.ts), bypassing this gate entirely, so it needs no
 * allowlist entry and works even for an unmarked/pre-upgrade process.
 * Nothing else is on this list on purpose — a crew, a side-session, the
 * dashboard, or cron are incidental, not operator-initiated, and must stay
 * fail-closed even though they too are "a human's system doing something".
 */
export const OPERATOR_INITIATED_COMMANDS = new Set(["launch", "init"]);

/** Pure: was this process's top-level subcommand one of the operator-initiated ones above? */
export function isOperatorInitiatedCommand(topLevelArg: string | undefined): boolean {
  return topLevelArg !== undefined && OPERATOR_INITIATED_COMMANDS.has(topLevelArg);
}

/**
 * #752: read-only `crew` subcommands never need the daemon reconciled to do
 * their job (they just read over the socket), so they must never trigger —
 * and never print — the #670/#752 foreign-install banner or notice either.
 * Deliberately the small, explicit set the issue names; not a general
 * "read-only" classifier for every subcommand.
 */
export const READ_ONLY_CREW_SUBCOMMANDS = new Set(["list", "read", "tasks"]);

/** Pure: is this invocation one of the read-only `crew` subcommands above? */
export function isReadOnlyCrewCommand(argv: readonly string[]): boolean {
  return argv[2] === "crew" && argv[3] !== undefined && READ_ONLY_CREW_SUBCOMMANDS.has(argv[3]);
}

/**
 * #669: read-only, file-backed introspection commands. They read the state
 * root / agent registries and must work with the daemon down — so, like the
 * read-only crew subcommands, they must never trigger a daemon reconcile or
 * print the foreign-install banner.
 *
 * #782: `gate` is a hook-driven command (Claude invokes it on every permission
 * prompt). It must be as cheap as possible and must never reconcile the daemon;
 * its ask path only best-effort-sends to an already-running daemon.
 *
 * #1029: `mcp` is started by every Claude session on the machine (user-scope registration), so with
 * SQUADRANT_ROLE=captain a reconcile here would restart the daemon under live crews on a session start.
 * Its tools reach the daemon through requireDaemon / squadrantdCall and report when it is down.
 *
 * `hooks` fires on every tool call of every session, captains included, so it is the same case as `gate`.
 *
 * #1268: `workspace` works on the document catalog only, and the daemon itself starts its daily reconcile.
 * t100: `live-check` writes a page into the folder it is given, nothing else.
 */
export const READ_ONLY_TOP_LEVEL_COMMANDS = new Set(["sessions", "whoami", "gate", "mcp", "hooks", "workspace", "patrol", "live-check"]);

/** Pure: is this process a Claude hook? Those skip every startup step (they run on every tool call). */
export function isHookInvocation(argv: readonly string[]): boolean {
  return argv[2] === "hooks" || argv[2] === "gate" || (argv[2] === "crew" && argv[3] === "_hook");
}

/** Pure: is this invocation one of the read-only top-level commands above? */
export function isReadOnlyTopLevelCommand(argv: readonly string[]): boolean {
  return argv[2] !== undefined && READ_ONLY_TOP_LEVEL_COMMANDS.has(argv[2]);
}

/**
 * Idempotent & cheap. Never throws fatally. Writes/reloads the plist ONLY when
 * its content actually changed, and ONLY when authorized (see below).
 *
 * #636: fail-CLOSED, not fail-open. Absence of authorization must never grant
 * permission to mutate a daemon shared by 26 projects — that was the shape of
 * the original bug (crew-marker absent → act), and it's the same class as
 * #499 (marker-absence treated as a positive signal). So the gate checks
 * POSITIVELY for one of two deliberate signals:
 *   - SQUADRANT_ROLE=captain, set at exactly one place (the captain-launch
 *     choke point in launch-workspace.ts) and nowhere else; or
 *   - opts.operatorInitiated, true only when index.ts resolves the running
 *     subcommand against isOperatorInitiatedCommand (a human explicitly typed
 *     `squadrant launch` or `squadrant init` at a terminal).
 * Any invocation with neither — a claude or codex-shaped crew (codex crews
 * never get SQUADRANT_CREW_TASK_ID either, see crew-control.ts's
 * buildSignalRequest), a side-session, the dashboard, cron, or any other bare
 * CLI subcommand — defaults to "do not touch the daemon", not "go ahead".
 * Drift is still detected and surfaced (stderr note) from every unauthorized
 * call; only the apply step is gated. Real drift stays fixable on purpose via
 * the explicit `squadrant heal daemon` path (reregisterDaemon below), which
 * works regardless of role or authorization.
 *
 * Concurrency guards:
 *   - restartInFlight flag: prevents sequential re-calls within this process
 *     from doing repeat work — including a repeat diagnostic print, since
 *     index.ts's unconditional call and crew-control.ts's on-failure fallback
 *     call can both fire in one process; a second identical stderr note adds
 *     no information, so the flag intentionally covers both the apply path
 *     and the warn-only path, not just the apply path.
 *   - tryAcquireDaemonLock: serialises concurrent SEPARATE squadrant processes
 *     via a filesystem lock so only one runs bootout/bootstrap at a time.
 */
export function ensureDaemon(
  nodeBin: string = process.execPath,
  opts: { operatorInitiated?: boolean; caller?: string } = {},
): void {
  if (restartInFlight) return;
  restartInFlight = true;
  // #1046: an isolated SQUADRANT_CONFIG talks to its own (dev) daemon, never launchd's.
  if (isolatedConfigDir()) return;

  const authorized = process.env.SQUADRANT_ROLE === "captain" || opts.operatorInitiated === true;

  if (!authorized) {
    // Read-only diagnostic path: never acquires the lock, never writes,
    // never calls launchctl — just tells a human real drift exists.
    try {
      if (computeDaemonDrift(nodeBin).changed) {
        process.stderr.write(
          "[squadrant] note: this machine's registered squadrant daemon config is out " +
          "of date for the version/PATH running right now (common right after an `npm " +
          "update -g squadrant`) — NOT applying it automatically because this command " +
          "isn't the captain and isn't `launch`/`init`. This is usually harmless: the " +
          "next captain command reconciles it on its own. If something looks stale or " +
          "broken right now, run `squadrant heal daemon` to fix it immediately.\n",
        );
      }
    } catch { /* harmless: only a hint about another version */ }
    return;
  }

  if (!tryAcquireDaemonLock()) {
    // Another process is handling the restart; it will be done by the time the
    // CLI tries to reach the daemon socket.
    return;
  }

  try {
    let drift = computeDaemonDrift(nodeBin);
    for (let i = 0; drift.missingRegisteredEntry && i < entryWait.polls; i++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, entryWait.delayMs);
      drift = computeDaemonDrift(nodeBin);
    }
    if (drift.missingRegisteredEntry) {
      // Never reclaim it implicitly: in the `npm i -g` gap that would hand the global
      // launchd entry to whatever install this call happened to run from.
      process.stderr.write(
        `[squadrant] not touching the daemon: its registered entry ${drift.missingRegisteredEntry} is missing ` +
        `(an install in progress?). If it stays missing, run \`squadrant heal daemon\` to register this install.\n`,
      );
      return;
    }
    if ((drift.current === null || drift.programChanged) && isLinkedWorktreeEntry(drift.thisEntry)) {
      process.stderr.write(
        `[squadrant] not registering a git worktree build as the daemon: ${drift.thisEntry}. ` +
        "Only `squadrant heal daemon` may do that, explicitly.\n",
      );
      return;
    }
    if (drift.foreignInstall) {
      const decision = decideForeignInstall(drift.foreignInstall);
      process.stderr.write(decision.message);
      if (!decision.proceed) return;
    }
    // A no-drift call only bootstraps/kickstarts without -k: a no-op for a running
    // daemon, so it is not attributed (it would log on every captain CLI call).
    if (drift.changed) {
      logRestartTrigger(
        drift.programChanged ? "bootout+bootstrap" : "plist-write (no restart)",
        `ensureDaemon ${opts.caller ?? "cli"}; drift=${describeDrift(drift)}`,
      );
    }
    applyDaemonDrift(drift);
    patrolWithDaemon();
  } catch (e) {
    // daemon ensure is best-effort (still don't throw); CLI fails loud on socket miss
    process.stderr.write(`[squadrant] warn: ensureDaemon failed (${e instanceof Error ? e.message : e})\n`);
  } finally {
    releaseDaemonLock();
  }
}

export interface ForeignInstallDecision {
  /** true when it's safe to proceed with the normal reconcile+restart. */
  proceed: boolean;
  /** stderr message to print — the #670 refusal banner or the #752 upgrade notice. */
  message: string;
}

/**
 * Pure: given a detected foreign install, decide whether it's safe to
 * reconcile and what to tell the human. #752: a same-manager version bump
 * proceeds with a one-line notice; a genuine hijack (#670) refuses and prints
 * the full banner.
 */
export function decideForeignInstall(foreign: ForeignInstall): ForeignInstallDecision {
  if (foreign.isUpgrade) {
    return { proceed: true, message: printVersionUpgradeNotice(foreign) };
  }
  return { proceed: false, message: printForeignInstallError(foreign) };
}

/** Pure: the legible refuse-to-seize error message for a detected foreign install (#670). */
export function printForeignInstallError(foreign: ForeignInstall): string {
  return (
    "[squadrant] refusing to restart the daemon: the registered launchd config belongs to a " +
    "DIFFERENT squadrant install than this one.\n" +
    `  registered install: ${foreign.registeredEntry}\n` +
    `  this install:        ${foreign.thisEntry}\n` +
    "  Two squadrant installs on this machine will keep fighting over the daemon (#670). " +
    "Uninstall the one you don't use, then run `squadrant heal daemon` to reconcile.\n"
  );
}

/** Pure: the one-line notice printed when a foreign install is classified as a routine upgrade (#752). */
export function printVersionUpgradeNotice(foreign: ForeignInstall): string {
  return `[squadrant] upgraded plist: ${foreign.registeredEntry} -> ${foreign.thisEntry}\n`;
}

/**
 * Explicit operator path for #636: `squadrant heal daemon` calls this
 * directly, regardless of role, to intentionally reconcile the plist against
 * the current environment (PATH drift, entry-path drift) and apply it. This
 * is the opt-in the issue asks for — a deliberate human action, never an
 * implicit side effect of an arbitrary CLI invocation.
 *
 * #729: unlike ensureDaemon's cautious applyDaemonDrift, this ALWAYS forces a
 * verified `kickstart -k` and throws if the pid never changed — the whole
 * point of typing `heal daemon` is "make the daemon actually restart", so a
 * no-op (plist already matched → old plain-kickstart path did nothing) must
 * never be reported as success.
 */
export function reregisterDaemon(
  nodeBin: string = process.execPath,
  kickstartOpts: Parameters<typeof forceKickstartAndVerify>[1] = {},
): DaemonKickstartResult {
  if (!tryAcquireDaemonLock()) {
    throw new Error("could not acquire the daemon lock — another squadrant process is already restarting the daemon");
  }
  try {
    const drift = computeDaemonDrift(nodeBin);
    // #751: snapshot the pid BEFORE reconcile (bootout+bootstrap) can itself
    // already start the new instance — see forceKickstartAndVerify's #751 note.
    const pidBeforeReconcile = getDaemonPid(drift.target);
    // #983 6a: launchd only re-reads StandardErrorPath on bootstrap, so a
    // service still logging to the pre-move path needs the bootout too. The
    // same goes for ProcessType (t47).
    const loaded = printLoadedService(drift.target);
    const loadedLog = parseLaunchctlStderrPath(loaded);
    const logMoved = loadedLog !== null && loadedLog !== daemonLogPath();
    const loadedType = parseLaunchctlSpawnType(loaded);
    const typeChanged = loadedType !== null && loadedType !== "interactive";
    logRestartTrigger(
      "reregister+kickstart-k",
      `heal daemon; drift=${describeDrift(drift)}${logMoved ? `; log moved ${loadedLog} -> ${daemonLogPath()}` : ""}${typeChanged ? `; process type ${loadedType} -> interactive` : ""}`,
    );
    reconcilePlistAndService({ ...drift, programChanged: drift.programChanged || logMoved || typeChanged });
    const result = forceKickstartAndVerify(drift.target, { ...kickstartOpts, pidBefore: pidBeforeReconcile });
    if (!result.restarted) {
      throw new Error(
        `daemon did not restart (pid before=${result.pidBefore ?? "none"}, after=${result.pidAfter ?? "none"}) — ` +
        `\`launchctl kickstart -k ${drift.target}\` ran but the pid never changed`,
      );
    }
    patrolWithDaemon();
    return result;
  } finally {
    releaseDaemonLock();
  }
}

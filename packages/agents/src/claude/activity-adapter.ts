// packages/agents/src/claude/activity-adapter.ts
//
// Claude adapter for the native session-activity layer (#1178). Claude Code writes its own
// status to ~/.claude/sessions/<pid>.json (`status`, `waitingFor`, `sessionId`, `procStart`).
// That file is the activity AUTHORITY — squadrant hooks fill the gaps (SessionStart binds the
// pane, SessionEnd/StopFailure/PermissionRequest are reported for captains too).
//
// The file format is undocumented, so it is VERSION-GATED: a file from a Claude older than
// MIN_SESSION_FILE_VERSION, with an unknown `status`, or with no `status` at all (sdk-cli) is
// not used, and activity falls back to hook reports. Never guess `idle` from an unreadable file.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { projectForPath } from "@squadrant/core";
import { reportFault } from "@squadrant/shared";
import type { ActivitySink, FileSignal, FloorVerdict, IdentitySignal, SessionActivityAdapter } from "@squadrant/core";
import type { RuntimeLivenessRecord } from "@squadrant/shared";
import { CLAUDE_SESSIONS_DIR } from "./registry.js";

/** First Claude Code release whose session file shape this adapter was written against. */
export const MIN_SESSION_FILE_VERSION = "2.1.0";

function versionAtLeast(v: string, min: string): boolean {
  const a = v.split(".").map((n) => parseInt(n, 10));
  const b = min.split(".").map((n) => parseInt(n, 10));
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (Number.isNaN(x)) return false;
    if (x !== y) return x > y;
  }
  return true;
}

export type SessionFileParse =
  | { ok: true; signal: FileSignal; cwd?: string }
  /** `identity`: the status can't be trusted, but the pid + start time still serve the floor (#1186 F5). */
  | { ok: false; reason: string; identity?: IdentitySignal };

/** Not a gate failure: a file in the sessions dir that is not a Claude session (e.g. squadrantd's own peer entry). */
export const NOT_A_SESSION = "not a session";

const safeRealpath = (p: string): string => { try { return realpathSync(p); } catch { /* harmless: a path that is not there is used as it is */ return p; } };


/**
 * Pure. Parse one session file's text into a FileSignal, or say why it can't be trusted. The pid
 * comes from the FILENAME (authoritative; the body can be stale). `now` stamps a file with no
 * `statusUpdatedAt`.
 */
export function parseClaudeSessionFile(fileName: string, raw: string, now: number): SessionFileParse {
  const m = /^(\d+)\.json$/.exec(fileName);
  if (!m) return { ok: false, reason: "not a <pid>.json file" };
  let j: Record<string, unknown>;
  try { j = JSON.parse(raw) as Record<string, unknown>; } catch { /* harmless: Claude may be writing it now; poll() tells of one that stays so */ return { ok: false, reason: "torn write" }; }
  if (j.kind === "daemon" || j.kind === "daemon-worker") return { ok: false, reason: NOT_A_SESSION };
  const identity = typeof j.sessionId === "string" && typeof j.procStart === "string"
    ? { agent: "claude", sessionId: j.sessionId, pid: parseInt(m[1], 10), procStart: normStart(j.procStart) }
    : undefined;
  const version = typeof j.version === "string" ? j.version : "";
  if (!version || !versionAtLeast(version, MIN_SESSION_FILE_VERSION)) {
    return { ok: false, reason: `claude version ${version || "unknown"} below ${MIN_SESSION_FILE_VERSION}`, identity };
  }
  if (!identity) return { ok: false, reason: "missing sessionId/procStart" };
  let activity: FileSignal["activity"];
  let backgroundWork: boolean | undefined;
  switch (j.status) {
    case "busy": activity = "busy"; break;
    case "shell": activity = "busy"; backgroundWork = true; break;
    case "idle": activity = "idle"; break;
    case "waiting": activity = "waiting"; break;
    default: return { ok: false, reason: `unrecognised status ${JSON.stringify(j.status ?? null)}`, identity };
  }
  return {
    ok: true,
    cwd: typeof j.cwd === "string" ? j.cwd : undefined,
    signal: {
      kind: "file", agent: "claude",
      at: typeof j.statusUpdatedAt === "number" ? j.statusUpdatedAt : now,
      sessionId: identity.sessionId, pid: identity.pid, procStart: identity.procStart,
      activity,
      waitingFor: activity === "waiting" && typeof j.waitingFor === "string" ? j.waitingFor : undefined,
      backgroundWork,
    },
  };
}

/** `ps -o lstart=` pads single-digit days with two spaces; Claude's `procStart` may not. */
const normStart = (s: string) => s.trim().replace(/\s+/g, " ");

/** Role from the real argv of a live pid — the launch template is the ground truth. */
export function roleFromArgv(argv: string): "captain" | "crew" | undefined {
  // The commander holds the project's captain slot (#1298).
  const m = /--append-system-prompt-file\s+\S*\/(captain|commander|crew)[^/\s]*/.exec(argv);
  return m ? (m[1] === "crew" ? "crew" : "captain") : undefined;
}

function psField(field: "lstart" | "command", pid: number): string | undefined {
  try {
    // Claude writes `procStart` in UTC; `ps` prints lstart in local time unless told otherwise (found live in #1178:
    // a +07:00 machine read every live captain as "reused"). TZ=UTC makes the two comparable.
    const out = execFileSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000, env: { ...process.env, TZ: "UTC" } }).trim();
    return out || undefined;
  } catch { /* harmless: a process that has ended has no such field */ return undefined; }
}

function pidExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { /* harmless: an error is the answer: the process is gone */ return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Two `lstart`-style strings (both UTC) name the same process instance. Unparsable ⇒ "same": never invent a death. */
export function sameProcessStart(a: string, b: string): boolean {
  const ta = Date.parse(`${a} UTC`), tb = Date.parse(`${b} UTC`);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return true;
  return Math.abs(ta - tb) <= 2000; // lstart has 1 s resolution; allow rounding between the two writers
}

/**
 * The floor: pid + process start time. `kill(pid,0)` every pass; the start time is re-verified with `ps`
 * at most every `verifyEveryMs` per pid (a reused pid is a different process, so it must read gone).
 */
export function makeFloorProbe(
  o: { exists?: (pid: number) => boolean; startOf?: (pid: number) => string | undefined; now?: () => number; verifyEveryMs?: number } = {},
): (pid: number, procStart: string | null) => FloorVerdict {
  const exists = o.exists ?? pidExists;
  const startOf = o.startOf ?? ((pid) => psField("lstart", pid));
  const now = o.now ?? Date.now;
  const every = o.verifyEveryMs ?? 15_000;
  const verifiedAt = new Map<number, number>();
  return (pid, procStart) => {
    if (!exists(pid)) { verifiedAt.delete(pid); return "dead"; }
    if (!procStart) return "alive";
    const t = now();
    if (t - (verifiedAt.get(pid) ?? -Infinity) < every) return "alive";
    const actual = startOf(pid);
    if (actual === undefined) return "alive"; // ps failed — don't invent a death
    verifiedAt.set(pid, t);
    return sameProcessStart(normStart(actual), procStart) ? "alive" : "reused";
  };
}

export interface ClaudeActivityAdapterDeps {
  projects: () => Record<string, { path: string }>;
  readdir?: () => string[];
  readFile?: (name: string) => string;
  probe?: (pid: number, procStart: string | null) => FloorVerdict;
  argvOf?: (pid: number) => string | undefined;
  /** Live interactive crews, to bind a crew no SessionStart reported (started before an upgrade, report dropped). */
  crews?: () => Array<{ id: string; project: string; cwd?: string }>;
  now?: () => number;
  /** Poll interval ms; 0 disables the timer (tests drive `poll()`). */
  pollMs?: number;
  log?: (m: string) => void;
}

export class ClaudeActivityAdapter implements SessionActivityAdapter {
  readonly agent = "claude";
  private sink?: ActivitySink;
  private timer?: NodeJS.Timeout;
  private lastError: string | null = null;
  private gateReasons = new Map<string, string>();
  /** The text that could not be parsed at the last poll, by file. */
  private torn = new Map<string, string>();
  /** `<pid>:<procStart>` → role from argv. A process's argv never changes, so ps runs once per process. */
  private roles = new Map<string, "captain" | "crew" | undefined>();
  private readonly d: Required<Omit<ClaudeActivityAdapterDeps, "log">> & { log?: (m: string) => void };

  constructor(deps: ClaudeActivityAdapterDeps) {
    this.d = {
      projects: deps.projects,
      readdir: deps.readdir ?? (() => readdirSync(CLAUDE_SESSIONS_DIR)),
      readFile: deps.readFile ?? ((n) => readFileSync(join(CLAUDE_SESSIONS_DIR, n), "utf8")),
      probe: deps.probe ?? makeFloorProbe(),
      argvOf: deps.argvOf ?? ((pid) => psField("command", pid)),
      crews: deps.crews ?? (() => []),
      now: deps.now ?? Date.now,
      pollMs: deps.pollMs ?? 2000,
      log: deps.log,
    };
  }

  start(sink: ActivitySink): void {
    this.sink = sink;
    if (this.d.pollMs > 0) {
      this.timer = setInterval(() => this.poll(), this.d.pollMs);
      this.timer.unref?.();
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.sink = undefined;
  }

  health(): { active: boolean; error: string | null } {
    const gate = [...this.gateReasons.values()][0];
    return { active: !!this.sink, error: this.lastError ?? (gate ? `status file not used (hook fallback): ${gate}` : null) };
  }

  /** One pass: file readings → tracker, discovery for unbound captains, then the floor. Public for tests. */
  poll(): void {
    const sink = this.sink;
    if (!sink) return;
    let files: string[];
    try { files = this.d.readdir(); } catch (e) { this.lastError = (e as Error).message; sink.sweep(this.d.now(), this.d.probe); return; }
    this.lastError = null;
    const now = this.d.now();
    const pids = new Set<number>();
    for (const f of files) {
      if (!/^\d+\.json$/.test(f)) continue;
      let raw: string;
      try { raw = this.d.readFile(f); } catch { /* harmless: its session ended since the folder was listed */ continue; }
      const parsed = parseClaudeSessionFile(f, raw, now);
      const pid = parseInt(f, 10);
      pids.add(pid);
      // A dead process's leftover file says nothing live, and must not lend its pid to a pane (cheap kill(pid,0)).
      if (this.d.probe(pid, null) === "dead") continue;
      if (!parsed.ok) {
        // Damaged for good when the same text is there at the next poll.
        if (parsed.reason === "torn write" && this.torn.get(f) === raw) reportFault({ area: "agents", what: "a session file of Claude cannot be parsed", first: false, once: f });
        if (parsed.reason === "torn write") this.torn.set(f, raw);
        // A session of the SDK has no status at all, and that is no news.
        if (parsed.reason.startsWith('unrecognised status "')) reportFault({ area: "agents", what: `a session file of Claude has an ${parsed.reason}`, first: true, once: parsed.reason });
        if (parsed.reason !== "torn write" && parsed.reason !== NOT_A_SESSION) this.gateReasons.set(f, parsed.reason);
        // Hook fallback keeps the floor: the pid + start time are still good when the status is not (#1186 F5).
        if (parsed.identity) sink.applyIdentity(parsed.identity);
        continue;
      }
      this.gateReasons.delete(f);
      this.torn.delete(f);
      if (sink.applyFile(parsed.signal) === "unbound") this.discover(parsed.signal, parsed.cwd);
    }
    for (const f of [...this.gateReasons.keys()]) if (!files.includes(f)) this.gateReasons.delete(f);
    for (const f of [...this.torn.keys()]) if (!files.includes(f)) this.torn.delete(f);
    for (const k of [...this.roles.keys()]) if (!pids.has(parseInt(k, 10))) this.roles.delete(k);
    sink.sweep(now, this.d.probe);
  }

  private roleOf(sig: FileSignal): "captain" | "crew" | undefined {
    const k = `${sig.pid}:${sig.procStart}`;
    if (!this.roles.has(k)) {
      const argv = this.d.argvOf(sig.pid);
      if (argv === undefined) return undefined; // ps failed — try again next poll
      this.roles.set(k, roleFromArgv(argv));
    }
    return this.roles.get(k);
  }

  /**
   * A live captain or crew no hook has reported yet (daemon upgraded under it, or its SessionStart report was
   * dropped). A captain is matched by project path, a crew by its task's working dir (ambiguous ⇒ nothing).
   */
  private discover(sig: FileSignal, cwd: string | undefined): void {
    if (!cwd || !this.sink) return;
    const role = this.roleOf(sig);
    if (!role) return;
    let paneKey: string, project: string;
    if (role === "captain") {
      const p = projectForPath(cwd, this.d.projects());
      if (!p) return;
      paneKey = `captain:${p}`; project = p;
    } else {
      const real = safeRealpath(cwd);
      const hits = this.d.crews().filter((c) => c.cwd && (c.cwd === cwd || safeRealpath(c.cwd) === real));
      if (hits.length !== 1) return;
      paneKey = `crew:${hits[0].id}`; project = hits[0].project;
    }
    if (this.d.probe(sig.pid, sig.procStart) !== "alive") return;
    if (this.sink.discover({ paneKey, agent: "claude", project, role, sig })) {
      this.d.log?.(`activity: discovered ${role} ${paneKey} pid=${sig.pid}`);
    }
  }
}

/**
 * Native replacement for the old cmux-store liveness read: every live Claude captain/crew session found
 * through its own session file. Used by `squadrant heal captain` (no daemon needed). Throws only when the
 * sessions directory cannot be listed, so a transient read failure never looks like "zero captains".
 */
export function readClaudeLiveness(
  projects: Record<string, { path: string }>,
  d: Pick<ClaudeActivityAdapterDeps, "readdir" | "readFile" | "probe" | "argvOf" | "now"> = {},
): RuntimeLivenessRecord[] {
  const readdir = d.readdir ?? (() => readdirSync(CLAUDE_SESSIONS_DIR));
  const readFile = d.readFile ?? ((n: string) => readFileSync(join(CLAUDE_SESSIONS_DIR, n), "utf8"));
  const probe = d.probe ?? makeFloorProbe();
  const argvOf = d.argvOf ?? ((pid: number) => psField("command", pid));
  let files: string[];
  try { files = readdir(); } catch (e) { throw new Error(`liveness: could not read ${CLAUDE_SESSIONS_DIR}: ${(e as Error).message}`); }
  const out: RuntimeLivenessRecord[] = [];
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue;
    let raw: string;
    try { raw = readFile(f); } catch { /* harmless: its session ended since the folder was listed */ continue; }
    let j: { cwd?: unknown; sessionId?: unknown; procStart?: unknown };
    try { j = JSON.parse(raw); } catch { /* harmless: Claude may be writing it now; the poll above tells of one that stays so */ continue; }
    if (typeof j.cwd !== "string" || typeof j.sessionId !== "string") continue;
    const pid = parseInt(f, 10);
    if (probe(pid, typeof j.procStart === "string" ? normStart(j.procStart) : null) !== "alive") continue;
    const project = projectForPath(j.cwd, projects);
    const role = project ? roleFromArgv(argvOf(pid) ?? "") : undefined;
    if (!project || !role) continue;
    out.push({ role, project, pid, sessionId: j.sessionId, present: true });
  }
  return out;
}

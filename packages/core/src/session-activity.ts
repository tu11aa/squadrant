// packages/core/src/session-activity.ts
//
// Native session status (#1178, phase 1 of epic #1180; D2 of the Status Observer spec).
//
// squadrant owns each agent session's *activity* from the agent's own report. This
// module is pure state: an ActivityTracker keyed by PANE (squadrant's own key), fed by
// per-agent adapters through three signal kinds. It never reads cmux state, the clock
// (always an explicit `at`/`now`), or the filesystem except its own persisted file.
//
//   hook  — a squadrant hook the agent ran (SessionStart/SessionEnd/StopFailure/...)
//   file  — the agent's own status file (Claude: ~/.claude/sessions/<pid>.json)
//   floor — process liveness: pid + process start time (reuse-safe)
//
// Rules (see docs/specs/2026-11-10-status-observer-design.md, "Session activity"):
//   1. Identity = `<agent>:<sessionId>` + pid/procStart + the pane key squadrant injects
//      into the launch env. A pane (re)binds ONLY on SessionStart startup|clear|resume.
//   2. Last signal wins by its own timestamp (file wins a tie). That is what lets the
//      session file clear a state a missing hook left stuck (Esc-interrupt, a rejected
//      permission prompt fire no hook).
//   3. The floor only ever says ended/gone — never idle. A dead process is never idle.
//   4. After a daemon restart every session reads `unknown` until a fresh signal;
//      only `waiting` and the last error are restored.
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { reportFault, reportDamaged } from "@squadrant/shared";

export type Activity = "starting" | "busy" | "idle" | "waiting" | "ended" | "gone" | "unknown";
export type ActivitySource = "session-file" | "hook" | "pid-floor" | "restored";
/** `task`: a session that holds a task record and is neither (#1298), or a captain without a task (#1317). */
export type SessionRole = "captain" | "crew" | "task";

/** One tracked session — the current occupant of one pane. */
export interface SessionActivity {
  /** squadrant's own pane key (`captain:<project>` / `crew:<taskId>` / `task:<project>/<id>` / `side:<project>/<name>`); never a cmux id. */
  paneKey: string;
  agent: string;
  project: string;
  role: SessionRole;
  /** Native session id, `null` until a SessionStart binds the pane. */
  sessionId: string | null;
  pid: number | null;
  /** Process start time token (Claude: `ps lstart` text). Pins the pid to one process instance. */
  procStart: string | null;
  activity: Activity;
  /** Only with `waiting`, e.g. "permission prompt". */
  waitingFor?: string;
  /** A background shell/task is running (Claude status "shell"). */
  backgroundWork?: boolean;
  /** Last StopFailure / error text — restored across a daemon restart. */
  lastError?: string;
  source: ActivitySource;
  /** Timestamp of the signal that set `activity` (epoch ms). */
  at: number;
  /** A SessionEnd was seen for the current session (distinguishes ended from gone). */
  endSeen?: boolean;
}

/** `<agent>:<sessionId>` — the session identity (distinct from the pane that hosts it). */
export function sessionKey(s: Pick<SessionActivity, "agent" | "sessionId">): string | null {
  return s.sessionId ? `${s.agent}:${s.sessionId}` : null;
}

export type HookEvent =
  | "SessionStart" | "SessionEnd" | "StopFailure" | "PermissionRequest" | "UserPromptSubmit" | "Stop";

export interface HookSignal {
  kind: "hook";
  at: number;
  paneKey: string;
  agent: string;
  project: string;
  role: SessionRole;
  event: HookEvent;
  sessionId: string;
  /** SessionStart `source` (startup|clear|resume|compact). */
  source?: string;
  /** SessionEnd `reason`, StopFailure error text, PermissionRequest tool and what it is asked to do. */
  detail?: string;
}

export interface FileSignal {
  kind: "file";
  /** Time the agent last changed the status (its own `statusUpdatedAt`). */
  at: number;
  agent: string;
  sessionId: string;
  pid: number;
  procStart: string;
  activity: "busy" | "idle" | "waiting";
  waitingFor?: string;
  backgroundWork?: boolean;
}

export type FloorVerdict = "alive" | "dead" | "reused";

/** Reconcile result for a file signal — `unbound` lets the adapter try discovery. */
export type FileResult = "applied" | "ignored" | "unbound";

/** The contract every per-agent adapter implements (codex/opencode/gemini: contract only for now). */
export interface SessionActivityAdapter {
  /** Agent id used in `<agent>:<sessionId>`: "claude" | "codex" | "opencode" | "gemini". */
  readonly agent: string;
  start(sink: ActivitySink): void;
  stop(): void;
  /** Read-only adapter health (e.g. version gate failing → falling back to hooks). */
  health?(): { active: boolean; error: string | null };
}

/** A process identity from a status file whose `status` can't be trusted (version-gated): enough for the floor. */
export interface IdentitySignal { agent: string; sessionId: string; pid: number; procStart: string }

/** What an adapter reports into. The tracker implements it. */
export interface ActivitySink {
  applyHook(sig: HookSignal): void;
  applyFile(sig: FileSignal): FileResult;
  /** Hook-fallback mode: arm the floor for a pane bound to this session without touching its activity. */
  applyIdentity(sig: IdentitySignal): void;
  /** Bind a live session no hook has reported yet to a pane with no live occupant. */
  discover(d: { paneKey: string; agent: string; project: string; role: SessionRole; sig: FileSignal }): boolean;
  /** One floor pass — see ActivityTracker.sweep. */
  sweep(now: number, probe: (pid: number, procStart: string | null) => FloorVerdict): void;
}

export interface TrackerOpts {
  path?: string;
  readFile?: (p: string) => string | undefined;
  writeFile?: (p: string, content: string) => void;
  /** Fallback mode (no usable status file): a `busy` older than this with no new signal reads `unknown`. */
  busyStaleMs?: number;
  /** Called when the pid floor ends a session (SIGKILL / crash / pid reuse) — e.g. so a crew can be reaped. */
  onGone?: (s: SessionActivity) => void;
}

export const DEFAULT_BUSY_STALE_MS = 30 * 60_000;
const REBIND_SOURCES = new Set(["startup", "clear", "resume"]);

export class ActivityTracker implements ActivitySink {
  private readonly panes = new Map<string, SessionActivity>();
  /** Sessions ended by a rebind or a pid/session mismatch, most recent last (bounded). */
  private readonly endedKeys: string[] = [];
  /** Panes whose status file is driving activity (so the stale-busy fallback must not apply). */
  private readonly fileDriven = new Set<string>();
  private readonly path?: string;
  private readonly readFile: (p: string) => string | undefined;
  private readonly writeFile: (p: string, c: string) => void;
  private readonly busyStaleMs: number;
  /** Set by the host after construction; see TrackerOpts.onGone. */
  onGone?: (s: SessionActivity) => void;
  /** #1312: the session's status file went from waiting to busy: a dialog was answered and its turn goes on. */
  onAnswered?: (s: SessionActivity) => void;

  constructor(opts: TrackerOpts = {}) {
    this.path = opts.path;
    this.readFile = opts.readFile ?? ((p) => { try { return readFileSync(p, "utf-8"); } catch { /* harmless: nothing was saved yet */ return undefined; } });
    this.writeFile = opts.writeFile ?? ((p, c) => { writeFileSync(`${p}.tmp`, c); renameSync(`${p}.tmp`, p); });
    this.busyStaleMs = opts.busyStaleMs ?? DEFAULT_BUSY_STALE_MS;
    this.onGone = opts.onGone;
  }

  // ── restart rule ──────────────────────────────────────────────────────────

  /**
   * Daemon boot: identities come back, activity does not. Everything reads `unknown` until a fresh
   * signal; only `waiting` (+ its reason) and the last error are restored. Ended/gone sessions drop.
   */
  load(): void {
    if (!this.path) return;
    const raw = this.readFile(this.path);
    if (!raw) return;
    try {
      for (const r of JSON.parse(raw) as SessionActivity[]) {
        if (r.activity === "ended" || r.activity === "gone") continue;
        const waiting = r.activity === "waiting";
        this.panes.set(r.paneKey, {
          ...r,
          activity: waiting ? "waiting" : "unknown",
          waitingFor: waiting ? r.waitingFor : undefined,
          backgroundWork: undefined,
          source: "restored",
          // Restored identity must accept any fresh reading, however old its own timestamp.
          at: waiting ? r.at : 0,
        });
      }
    } catch (e) { reportDamaged("agents", this.path, e); /* corrupt file: start empty */ }
  }

  private persist(): void {
    if (!this.path) return;
    try { this.writeFile(this.path, JSON.stringify([...this.panes.values()])); } catch (error) { reportFault({ area: "agents", what: "what the sessions do could not be saved", error, once: this.path }); }
  }

  // ── reads ─────────────────────────────────────────────────────────────────

  get(paneKey: string): SessionActivity | undefined { return this.panes.get(paneKey); }
  all(): SessionActivity[] { return [...this.panes.values()]; }
  recentlyEnded(): readonly string[] { return this.endedKeys; }

  /**
   * Captain presence for the liveness registry, from the agent's own report. A cleanly ended session
   * (SessionEnd seen) is omitted so the registry can mark it stopped once its pid is gone; a session
   * killed without SessionEnd stays listed (pid dead) so the registry reads it as gone (crash).
   */
  livenessRecords(): Array<{ role: "captain"; project: string; pid: number | null; sessionId: string; present: true; source: "agent"; pidAlive?: false }> {
    const out = [];
    for (const p of this.panes.values()) {
      if (p.role !== "captain" || !p.sessionId || p.activity === "ended") continue;
      out.push({
        role: "captain" as const, project: p.project, pid: p.pid, sessionId: p.sessionId, present: true as const, source: "agent" as const,
        // The floor already decided (pid + start time): a reused pid is alive to kill(pid,0) but not this session.
        ...(p.activity === "gone" ? { pidAlive: false as const } : {}),
      });
    }
    return out;
  }

  // ── hook signals ──────────────────────────────────────────────────────────

  applyHook(sig: HookSignal): void {
    const prev = this.panes.get(sig.paneKey);

    if (sig.event === "SessionStart") {
      if (!REBIND_SOURCES.has(sig.source ?? "")) return; // compact etc.: not a (re)bind, not activity
      this.rebind(sig, prev);
      return;
    }

    // Every other hook must come from the session the pane is currently bound to; a stale or
    // foreign session's event (an old process finishing late) must not move the pane.
    if (!prev || prev.sessionId !== sig.sessionId) return;
    if (prev.activity === "ended" || prev.activity === "gone") return;
    if (sig.at < prev.at) return;

    const next: SessionActivity = { ...prev, source: "hook", at: sig.at, waitingFor: undefined, backgroundWork: undefined };
    switch (sig.event) {
      case "UserPromptSubmit": next.activity = "busy"; break;
      case "Stop": next.activity = "idle"; break;
      case "StopFailure": next.activity = "idle"; next.lastError = sig.detail ?? "turn failed"; break;
      case "PermissionRequest": next.activity = "waiting"; next.waitingFor = sig.detail ? `permission prompt (${sig.detail})` : "permission prompt"; break;
      case "SessionEnd": next.activity = "ended"; next.endSeen = true; break;
    }
    this.panes.set(sig.paneKey, next);
    this.persist();
  }

  private rebind(sig: HookSignal, prev: SessionActivity | undefined): void {
    if (prev?.sessionId && prev.sessionId !== sig.sessionId) this.noteEnded(prev);
    const sameSession = prev?.sessionId === sig.sessionId;
    this.fileDriven.delete(sig.paneKey);
    // A session holds one task at a time (#1269): bound to the next one, it leaves the one before.
    for (const p of this.panes.values()) {
      if (p.role === "task" && p.paneKey !== sig.paneKey && p.agent === sig.agent && p.sessionId === sig.sessionId) this.panes.delete(p.paneKey);
    }
    // Only /clear is guaranteed to be the same process. startup/resume may be a relaunch with a new pid, and
    // carrying the old one would let the floor mark the new session gone before its file names the new pid.
    const sameProcess = sig.source === "clear";
    this.panes.set(sig.paneKey, {
      paneKey: sig.paneKey, agent: sig.agent, project: sig.project, role: sig.role,
      sessionId: sig.sessionId,
      pid: sameProcess ? prev?.pid ?? null : null, procStart: sameProcess ? prev?.procStart ?? null : null,
      activity: "starting", source: "hook", at: sig.at,
      lastError: sameSession ? prev?.lastError : undefined,
    });
    this.persist();
  }

  private noteEnded(s: SessionActivity): void {
    const k = sessionKey(s);
    if (!k) return;
    this.endedKeys.push(k);
    if (this.endedKeys.length > 50) this.endedKeys.shift();
  }

  // ── file signals ──────────────────────────────────────────────────────────

  applyFile(sig: FileSignal): FileResult {
    const pane = this.findByProcess(sig) ?? this.findBySession(sig);
    if (!pane) return "unbound";

    // Same process, different session id: the old session is over. The pane stays `starting`
    // until the SessionStart hook binds the new session — never rebind from a file.
    if (pane.sessionId && pane.sessionId !== sig.sessionId && pane.pid === sig.pid && pane.procStart === sig.procStart) {
      this.noteEnded(pane);
      this.fileDriven.delete(pane.paneKey);
      this.panes.set(pane.paneKey, {
        ...pane, sessionId: null, activity: "starting", waitingFor: undefined, backgroundWork: undefined,
        source: "session-file", at: sig.at, endSeen: false,
      });
      this.persist();
      return "applied";
    }
    // Same pid but a different process instance (pid reuse): not this pane's session.
    if (pane.pid === sig.pid && pane.procStart && pane.procStart !== sig.procStart) return "ignored";
    if (pane.sessionId !== sig.sessionId) return "ignored";
    if (pane.activity === "ended" || pane.activity === "gone") return "ignored";

    // Adopt the process identity the first time the file shows it.
    const identity = { pid: sig.pid, procStart: sig.procStart };
    this.fileDriven.add(pane.paneKey);
    // `starting`/`unknown` hold no real reading yet, so any file reading (however old) replaces them.
    if (sig.at < pane.at && pane.activity !== "starting" && pane.activity !== "unknown") {
      // An older reading may still give a pane with no pid its process, but never replaces a known one:
      // it can be a dead process's leftover file for the same session.
      if (pane.pid == null) { this.panes.set(pane.paneKey, { ...pane, ...identity }); this.persist(); }
      return "ignored"; // an older reading than the hook that set the state
    }
    // Claude's file says only that a permission prompt is open; the hook that reported this one said for what.
    const named = pane.activity === "waiting" && pane.waitingFor?.startsWith("permission prompt (") && sig.waitingFor?.startsWith("permission prompt");
    const next: SessionActivity = {
      ...pane, ...identity,
      activity: sig.activity, waitingFor: sig.activity === "waiting" ? (named ? pane.waitingFor : sig.waitingFor) : undefined,
      backgroundWork: sig.backgroundWork || undefined,
      source: "session-file", at: sig.at,
    };
    // The adapter re-reads every file each poll: an unchanged reading must not rewrite activity.json.
    const same = (["pid", "procStart", "activity", "waitingFor", "backgroundWork", "source", "at"] as const).every((k) => next[k] === pane[k]);
    if (!same) { this.panes.set(pane.paneKey, next); this.persist(); }
    if (pane.activity === "waiting" && next.activity === "busy") {
      try { this.onAnswered?.(next); } catch (error) { reportFault({ area: "agents", what: "a session's answer was not taken in", error }); /* observer must never break a file signal */ }
    }
    return "applied";
  }

  applyIdentity(sig: IdentitySignal): void {
    const pane = this.findBySession({ agent: sig.agent, sessionId: sig.sessionId });
    if (!pane || pane.activity === "ended" || pane.activity === "gone") return;
    if (pane.pid === sig.pid && pane.procStart === sig.procStart) return;
    this.panes.set(pane.paneKey, { ...pane, pid: sig.pid, procStart: sig.procStart });
    this.persist();
  }

  private findByProcess(sig: FileSignal): SessionActivity | undefined {
    for (const p of this.panes.values()) {
      if (p.agent === sig.agent && p.pid === sig.pid && p.procStart === sig.procStart) return p;
    }
    return undefined;
  }
  private findBySession(sig: Pick<FileSignal, "agent" | "sessionId">): SessionActivity | undefined {
    for (const p of this.panes.values()) {
      if (p.agent === sig.agent && p.sessionId === sig.sessionId) return p;
    }
    return undefined;
  }

  /**
   * Adapter discovery for a pane that has no live occupant (boot after an upgrade, or a captain
   * launched before hooks reported). Refuses when the pane already has a live session: a rebind
   * is the SessionStart hook's job.
   */
  discover(d: { paneKey: string; agent: string; project: string; role: SessionRole; sig: FileSignal }): boolean {
    const prev = this.panes.get(d.paneKey);
    if (prev && prev.activity !== "ended" && prev.activity !== "gone") return false;
    this.panes.set(d.paneKey, {
      paneKey: d.paneKey, agent: d.agent, project: d.project, role: d.role,
      sessionId: d.sig.sessionId, pid: d.sig.pid, procStart: d.sig.procStart,
      activity: d.sig.activity, waitingFor: d.sig.waitingFor, backgroundWork: d.sig.backgroundWork || undefined,
      source: "session-file", at: d.sig.at,
    });
    this.fileDriven.add(d.paneKey);
    this.persist();
    return true;
  }

  // ── floor ─────────────────────────────────────────────────────────────────

  /**
   * One floor pass. `probe(pid, procStart)` returns the process verdict; a dead or reused pid ends the
   * session (`ended` if SessionEnd was seen, else `gone` — SIGKILL fires no SessionEnd). Also expires a
   * hook-only `busy` that has gone quiet (Esc-interrupt fires no hook and there is no status file).
   */
  sweep(now: number, probe: (pid: number, procStart: string | null) => FloorVerdict): void {
    let changed = false;
    for (const p of this.panes.values()) {
      if (p.activity === "ended" || p.activity === "gone") continue;
      if (p.pid != null && probe(p.pid, p.procStart) !== "alive") {
        const dead: SessionActivity = {
          ...p, activity: p.endSeen ? "ended" : "gone", waitingFor: undefined, backgroundWork: undefined,
          source: "pid-floor", at: now,
        };
        this.panes.set(p.paneKey, dead);
        changed = true;
        try { this.onGone?.(dead); } catch (error) { reportFault({ area: "agents", what: "the end of a session was not taken in", error }); /* observer must never break the floor */ }
        continue;
      }
      if (p.activity === "busy" && p.source === "hook" && !this.fileDriven.has(p.paneKey) && now - p.at > this.busyStaleMs) {
        this.panes.set(p.paneKey, { ...p, activity: "unknown", source: "hook", at: now });
        changed = true;
      }
    }
    if (changed) this.persist();
  }
}

// packages/agents/src/opencode/http-channel.ts
//
// ControlChannel over opencode's embedded HTTP server (#667 slice 2).
//
// Interactive opencode crews already launch as `opencode --port <N>` and the port
// is persisted on the TaskRecord (rec.serverPort, crew-spawn.ts:400), so there is
// no discovery and no race — the daemon knows the address before it needs it.
//
// Verified live 2026-08-13 against opencode 1.18.18:
//   POST /session/{id}/prompt_async  → 204
//   POST /session/ses_bogus/…        → 404 {"name":"NotFoundError"}
//
// prompt_async is preferred over /tui/append-prompt + /tui/submit-prompt (both of
// which also work) because /tui/* targets whichever session the TUI has FOCUSED.
// Under operator takeover (#649) the operator may have switched sessions and the
// message would land in the wrong one with nothing to indicate it. prompt_async is
// addressed by session id and 404s on a wrong id — prefer the detectable failure.
import type { ControlChannel, DeliveryOutcome, ProbeResult } from "@squadrant/core";
import { newestSessionInDirectory } from "@squadrant/core";

export interface OpencodeHttpChannelDeps {
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** taskId → the crew's opencode server port, or undefined if unknown. */
  portFor: (taskId: string) => number | undefined;
  /** Optional deterministic session id for this task. Captains supply one from the
   *  captain-address record; without it the channel falls back to resolveSession's
   *  project-wide "newest" heuristic, which is unsafe across worktrees (#786 §2). */
  sessionFor?: (taskId: string) => string | undefined;
  /** taskId → the directory the crew runs in (TaskRecord.cwd). When supplied,
   *  resolveSession restricts candidates to sessions open in that exact directory
   *  (realpath-normalized) instead of the project-wide newest (#787). */
  directoryFor?: (taskId: string) => string | undefined;
  /** taskId → the crew's createdAt (TaskRecord.createdAt). When supplied,
   *  resolveSession additionally requires a candidate session to have been CREATED
   *  at/after this time, so a reused worktree dir cannot resolve a prior crew's
   *  session the live TUI is not showing (#787 + #789 semantics). */
  createdAfterFor?: (taskId: string) => number | undefined;
  /** Per-request timeout (ms). Default 5000. */
  timeoutMs?: number;
  log?: (msg: string) => void;
}

interface OpencodeSession {
  id: string;
  directory?: string;
  time?: { created?: number; updated?: number };
}

export class OpencodeHttpChannel implements ControlChannel {
  readonly name = "opencode-http" as const;
  readonly agent = "opencode";

  /** taskId → resolved session id. Invalidated on 404 (see send()). */
  private sessionByTask = new Map<string, string>();

  private readonly fetchImpl: typeof fetch;
  private readonly portFor: (taskId: string) => number | undefined;
  private readonly sessionFor?: (taskId: string) => string | undefined;
  private readonly directoryFor?: (taskId: string) => string | undefined;
  private readonly createdAfterFor?: (taskId: string) => number | undefined;
  private readonly timeoutMs: number;
  private readonly log?: (msg: string) => void;

  constructor(deps: OpencodeHttpChannelDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.portFor = deps.portFor;
    this.sessionFor = deps.sessionFor;
    this.directoryFor = deps.directoryFor;
    this.createdAfterFor = deps.createdAfterFor;
    this.timeoutMs = deps.timeoutMs ?? 5000;
    this.log = deps.log;
  }

  async send(taskId: string, message: string): Promise<DeliveryOutcome> {
    const port = this.portFor(taskId);
    if (port == null) return { status: "unsupported" };

    const sessionId = this.sessionFor?.(taskId) ?? await this.resolveSession(taskId, port);
    if (!sessionId) return { status: "gone" };

    let res: Response;
    try {
      res = await this.request(
        `http://127.0.0.1:${port}/session/${sessionId}/prompt_async`,
        { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ parts: [{ type: "text", text: message }] }) },
      );
    } catch (e) {
      // Transport failure. Report gone so the caller falls back to the pane ONCE,
      // logged. Never loop here — the retry policy lives at the call site.
      this.log?.(`opencode-http send transport error for ${taskId}: ${(e as Error).message}`);
      return { status: "gone" };
    }

    if (res.status === 204 || res.status === 200) {
      return { status: "accepted", via: this.name };
    }
    if (res.status === 404) {
      // The session id is stale (crew restarted, session closed). Drop the cache
      // so the NEXT send re-resolves rather than 404ing forever against a dead id.
      this.sessionByTask.delete(taskId);
      this.log?.(`opencode-http: session ${sessionId} for ${taskId} is gone (404)`);
      return { status: "gone" };
    }
    this.log?.(`opencode-http: unexpected status ${res.status} for ${taskId}`);
    return { status: "gone" };
  }

  /**
   * Non-mutating reachability check. MUST NOT deliver anything — shadow mode
   * calls this alongside a real pane send, and a POST here would deliver the
   * message twice.
   */
  async probe(taskId: string): Promise<ProbeResult> {
    const port = this.portFor(taskId);
    if (port == null) return { status: "unsupported" };
    const sessionId = this.sessionFor?.(taskId) ?? await this.resolveSession(taskId, port);
    return sessionId ? { status: "reachable", via: this.name } : { status: "gone" };
  }

  // ── private ───────────────────────────────────────────────────────────────

  /**
   * Resolve (and cache) the crew's session id.
   *
   * opencode 1.18.18 is mid-migration from /session/* to /api/session/*, so both
   * are tried. This is a capability probe, NOT a version comparison — the honest
   * check is "does this route answer", and neither path is a promised-stable
   * contract. Re-run the smoke suite when opencode is upgraded.
   *
   * #787: when the crew's directory is known, resolve by EXACT directory
   * (realpath-normalized) and never fall back to the project-wide newest.
   * GET /session is project-scoped (shared by every worktree of the repo), so
   * "newest" can be a sibling crew's — prompt_async at that id would run the
   * message in the wrong session.
   *
   * #789: opencode creates a session lazily (nothing exists until the first turn),
   * so a reused worktree dir can hold a prior crew's session. When the crew's
   * createdAt is known, also require the candidate to have been created at/after
   * it — otherwise a send resolves a stale session the live TUI is not showing.
   */
  private async resolveSession(taskId: string, port: number): Promise<string | undefined> {
    const cached = this.sessionByTask.get(taskId);
    if (cached) return cached;

    const directory = this.directoryFor?.(taskId);
    const createdAfterMs = this.createdAfterFor?.(taskId);
    for (const path of ["/session?", "/api/session?"]) {
      let res: Response;
      try {
        res = await this.request(`http://127.0.0.1:${port}${path}`, { method: "GET" });
      } catch {
        return undefined; // harmless: server unreachable — caller maps this to gone
      }
      if (!res.ok) continue;
      let sessions: OpencodeSession[];
      try {
        sessions = (await res.json()) as OpencodeSession[];
      } catch {
        // harmless: another version answers at the other address, which is asked next
        continue;
      }
      if (!Array.isArray(sessions) || sessions.length === 0) continue;
      // With a known directory: the newest session IN that directory (optionally
      // gated on created-after), or none. Without one: the project-wide newest,
      // the one the operator is looking at.
      const resolved = directory
        ? newestSessionInDirectory(sessions, directory, createdAfterMs)
        : sessions.reduce((a, b) =>
            (b.time?.updated ?? 0) > (a.time?.updated ?? 0) ? b : a).id;
      if (!resolved) continue;
      this.sessionByTask.set(taskId, resolved);
      return resolved;
    }
    return undefined;
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: ac.signal });
    } finally {
      clearTimeout(t);
    }
  }
}
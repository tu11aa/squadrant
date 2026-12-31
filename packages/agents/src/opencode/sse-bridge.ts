// src/control/opencode/sse-bridge.ts
// Daemon-side bridge from an opencode crew's HTTP event bus to squadrant
// ControlEvents. Interactive opencode crews launch as `opencode --port <N>`,
// which binds a local HTTP server exposing an SSE stream at GET /event. The TUI
// itself is just one client of that server; the daemon is another. We subscribe
// once per crew and translate the documented `session.idle` event (emitted when
// a turn finishes) into `task.turn.completed`, which the state-machine reduces
// to `awaiting-input`. This gives opencode the same reliable turn-end signal
// codex gets from its app-server — WITHOUT the crew shelling out to squadrant.
//
// `session.idle` is liveness, NOT completion (anti-#2576): a finished turn is
// not a finished task. Terminal state still comes from the explicit
// `squadrant crew signal done` in the crew template; the reducer absorbs any
// session.idle that arrives after the task is already terminal.
import type { ControlEvent } from "@squadrant/shared";

// High-frequency opencode bus traffic that carries no lifecycle meaning.
// message.part.* fires per streaming chunk; routing it into the fact
// pipeline costs a store walk + an I5 log line per token.
const IGNORED_FRAME = /^(message|storage|file|lsp|installation)\./;

export interface OpencodeSseBridgeDeps {
  /** Ingress into the daemon's event pipeline (resolves project + handles). */
  emit: (ev: ControlEvent) => void;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable backoff for tests; defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Backoff between reconnect attempts (ms, default 500). */
  reconnectMs?: number;
  /** Attempts to reach the server before giving up the boot wait (default 240
   *  ≈ 120s). Must comfortably outlast the crew's own first-turn delivery
   *  budget (SEND_FIRST_TURN_TIMEOUT_MS = 90s in crew-pane.ts) — #504:
   *  otherwise the bridge can give up and permanently stop watching a crew
   *  (both turn-end AND permission-gate detection) while the CLI's own
   *  pane-polling delivery mechanism is still patiently retrying and
   *  eventually succeeds, leaving the daemon silently, irrecoverably blind
   *  for the rest of that crew's life. Live-reproduced 2026-07-02: opencode's
   *  embedded HTTP server took >30s to bind under concurrent crew-spawn load,
   *  the bridge gave up at 60 attempts, and the crew's later permission gate
   *  (which fires correctly once subscribed — verified live) was never seen. */
  maxBootAttempts?: number;
  log?: (msg: string) => void;
  /**
   * When supplied, lifecycle frames are routed here instead of being emitted
   * directly as ControlEvents. Side-effect bookkeeping (pendingPermByTask)
   * still happens in this class — see spec §5.
   */
  ingest?: (raw: unknown, taskId: string) => void;
  /**
   * #828: true when the task is wrapped by auto-gate (its opencode config asks
   * for bash/edit so the watcher can answer). Every such prompt would otherwise
   * surface as CREW BLOCKED even though auto-gate answers within ~0.5s, so a
   * gated task's permission.asked is held for `graceMs`; only a prompt still
   * unanswered after that surfaces. Absent/false ⇒ surfaced immediately (CP3).
   */
  isGateWrapped?: (taskId: string) => boolean;
  /** Grace window before a gate-wrapped prompt surfaces (default 5000ms). */
  graceMs?: number;
  /** Injectable timers for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

/**
 * One long-lived SSE subscription per opencode crew. Keyed by taskId so the
 * daemon can stop it when the crew closes. Self-stops when the server's stream
 * ends (crew CLI exited) — at that point terminal state has already been
 * recorded via signal, or the watchdog/close path will reconcile.
 */
export class OpencodeSseBridge {
  private controllers = new Map<string, AbortController>();
  /** taskId → the crew's opencode server port (for permission-reply POSTs). */
  private portByTask = new Map<string, number>();
  /** taskId → the last unresolved permission on the bus (for answer()). */
  private pendingPermByTask = new Map<string, { permID: string; sessionID: string }>();
  /** Synthetic monotonic request id. opencode has no numeric id on the bus, but
   *  task.approval.requested carries one (codex parity) to key gate promotion. */
  private nextRequestId = 1;
  /** #828: gate-wrapped prompts inside their grace window (key `taskId:permID`). */
  private held = new Map<string, unknown>();
  /** #828: permissions already surfaced as blocked (key `taskId:permID`). */
  private surfaced = new Set<string>();
  private deps: OpencodeSseBridgeDeps;

  constructor(deps: OpencodeSseBridgeDeps) {
    this.deps = deps;
  }

  /** Begin subscribing to the crew's /event stream. Idempotent per task. */
  start(o: { taskId: string; port: number }): void {
    if (this.controllers.has(o.taskId)) return;
    this.portByTask.set(o.taskId, o.port);
    const ac = new AbortController();
    this.controllers.set(o.taskId, ac);
    void this.run(o.taskId, o.port, ac);
  }

  /** Stop subscribing for a task (crew closed / terminal). */
  stop(taskId: string): void {
    const ac = this.controllers.get(taskId);
    if (ac) { ac.abort(); this.controllers.delete(taskId); }
    this.portByTask.delete(taskId);
    this.pendingPermByTask.delete(taskId);
    for (const k of [...this.held.keys()]) {
      if (k.startsWith(`${taskId}:`)) { this.clearTimer(this.held.get(k)); this.held.delete(k); }
    }
    for (const k of [...this.surfaced]) if (k.startsWith(`${taskId}:`)) this.surfaced.delete(k);
  }

  private clearTimer(h: unknown): void {
    (this.deps.clearTimer ?? ((x) => clearTimeout(x as ReturnType<typeof setTimeout>)))(h);
  }

  /**
   * Resolve a pending opencode permission by POSTing the captain's decision to
   * the crew's server (live-verified, opencode 1.15.13: POST
   * /session/{sessionID}/permissions/{permissionID} with
   * { response: "once" | "reject" } → 200, fires permission.replied). Mirrors
   * codex's driver.answer(). Returns true if there WAS a pending permission (so
   * the caller knows the answer was an approval, not a reply to a plain `signal
   * blocked` question); false if nothing was pending (already resolved on the
   * bus, or no gate). Throws when the server does not take the answer; the
   * permission then stays pending, so it can be answered again.
   */
  async answer(taskId: string, decision: "approve" | "deny"): Promise<boolean> {
    const pend = this.pendingPermByTask.get(taskId);
    const port = this.portByTask.get(taskId);
    if (!pend || port == null) return false;
    this.pendingPermByTask.delete(taskId);
    const heldKey = `${taskId}:${pend.permID}`;
    if (this.held.has(heldKey)) { this.clearTimer(this.held.get(heldKey)); this.held.delete(heldKey); }
    this.surfaced.delete(heldKey);
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    const response = decision === "approve" ? "once" : "reject";
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/session/${pend.sessionID}/permissions/${pend.permID}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ response }),
      });
      if (!res.ok) throw new Error(`opencode answered ${res.status}`);
    } catch (e) {
      // A newer question may have arrived meanwhile: that one stays.
      if (!this.pendingPermByTask.has(taskId)) this.pendingPermByTask.set(taskId, pend);
      throw new Error((e as Error).message);
    }
    // Clear blocked → working; the crew continues (or aborts) the turn, and a
    // later session.idle settles it back to awaiting-input.
    this.deps.emit({ type: "task.started", id: taskId });
    return true;
  }

  private async run(taskId: string, port: number, ac: AbortController): Promise<void> {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const reconnectMs = this.deps.reconnectMs ?? 500;
    const maxBoot = this.deps.maxBootAttempts ?? 240;
    const url = `http://127.0.0.1:${port}/event`;
    let booted = false;
    let bootAttempts = 0;

    while (!ac.signal.aborted) {
      try {
        const res = await fetchImpl(url, {
          signal: ac.signal,
          headers: { accept: "text/event-stream" },
        });
        if (!res.ok || !res.body) throw new Error(`status ${res.status}`);
        booted = true;
        await this.consume(taskId, res.body, ac);
        // Stream ended cleanly: the opencode server closed (crew CLI exited).
        // Nothing more to subscribe to — stop without reconnecting.
        break;
      } catch (e) {
        if (ac.signal.aborted) return;
        if (!booted) {
          bootAttempts++;
          if (bootAttempts >= maxBoot) {
            this.deps.log?.(
              `opencode SSE bridge: gave up connecting to ${url} after ${bootAttempts} attempts: ${(e as Error).message}`,
            );
            this.controllers.delete(taskId);
            return;
          }
        }
        await sleep(reconnectMs);
      }
    }
    this.controllers.delete(taskId);
  }

  private async consume(
    taskId: string,
    body: ReadableStream<Uint8Array>,
    ac: AbortController,
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (!ac.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          this.handleLine(taskId, line);
        }
      }
    } finally {
      try { await reader.cancel(); } catch { /* harmless: the stream is closed already */ }
    }
  }

  private handleLine(taskId: string, rawLine: string): void {
    let line = rawLine.trim();
    if (!line) return;
    // SSE field form `data: {json}`; opencode also emits bare JSON lines.
    if (line.startsWith("data:")) line = line.slice(5).trim();
    if (!line.startsWith("{")) return;
    let json:
      | {
          type?: string;
          properties?: {
            id?: string;
            sessionID?: string;
            requestID?: string;
            permission?: string;
            patterns?: string[];
          };
        }
      | undefined;
    try {
      json = JSON.parse(line);
    } catch {
      return; // harmless: partial/non-JSON keepalive line
    }
    if (json?.type === "session.idle") {
      // turnId is informational for opencode (no per-turn id on the bus); use
      // the session id so the ledger attempt carries a stable correlation key.
      if (this.deps.ingest) { this.deps.ingest(json, taskId); return; }
      this.deps.emit({
        type: "task.turn.completed",
        id: taskId,
        turnId: json.properties?.sessionID ?? "opencode",
      });
    } else if (json?.type === "permission.asked") {
      // A gated tool (e.g. bash, when --approval set bash:"ask") needs approval.
      // Live-verified payload (opencode 1.15.13): properties = PermissionRequest
      // { id:"per_…", sessionID:"ses_…", permission:"bash", patterns:[cmd], … }.
      // Record the pending request so answer() can POST the decision, and surface
      // it as task.approval.requested (codex parity) — the reducer turns it into
      // blocked and the relay renders CREW BLOCKED with the tool + command.
      const p = json.properties;
      if (p?.id && p?.sessionID) {
        // Bookkeeping happens on BOTH paths — answer() depends on it.
        this.pendingPermByTask.set(taskId, { permID: p.id, sessionID: p.sessionID });
        const gated = this.deps.isGateWrapped?.(taskId) === true;
        const surface = (): void => {
          if (gated) this.surfaced.add(`${taskId}:${p.id}`);
          if (this.deps.ingest) { this.deps.ingest(json, taskId); return; }
          const tool = p.permission ?? "a tool";
          const cmd = Array.isArray(p.patterns) && p.patterns.length ? `: ${p.patterns.join(" ")}` : "";
          this.deps.emit({
            type: "task.approval.requested",
            id: taskId,
            requestId: this.nextRequestId++,
            question: `opencode requests permission to run ${tool}${cmd}`,
            kind: tool,
          });
        };
        if (gated) {
          // #828: give auto-gate's watcher a grace window to answer first.
          const key = `${taskId}:${p.id}`;
          const setT = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
          this.held.set(key, setT(() => {
            this.held.delete(key);
            if (this.pendingPermByTask.get(taskId)?.permID === p.id) surface();
          }, this.deps.graceMs ?? 5000));
        } else {
          surface();
        }
      } else if (this.deps.ingest) {
        this.deps.ingest(json, taskId);
      }
    } else if (json?.type === "permission.replied") {
      // The permission was resolved on the bus (by us or another client) — clear
      // pending state so a later captain answer is a no-op rather than a stale POST.
      this.pendingPermByTask.delete(taskId);
      const rid = json.properties?.requestID ?? json.properties?.id;
      const key = `${taskId}:${rid}`;
      if (this.held.has(key)) {
        // #828: answered inside the grace window — the operator never sees it.
        this.clearTimer(this.held.get(key));
        this.held.delete(key);
      } else if (this.surfaced.delete(key)) {
        // Already surfaced as blocked, then answered elsewhere (auto-gate/TUI):
        // return blocked → working; a later session.idle settles it.
        this.deps.emit({ type: "task.started", id: taskId });
      }
      this.deps.ingest?.(json, taskId);
    } else if (!IGNORED_FRAME.test(json?.type ?? "")) {
      // Previously fell through silently — now recorded (spec §1, problem 5).
      this.deps.ingest?.(json, taskId);
    }
  }

  /** Test seam: exercise handleLine without an SSE stream. */
  handleLineForTest(rawLine: string, taskId: string): void {
    this.handleLine(taskId, rawLine);
  }

  /** Test seam: read pendingPermByTask without exposing it publicly. */
  pendingPermForTest(taskId: string): { permID: string; sessionID: string } | undefined {
    return this.pendingPermByTask.get(taskId);
  }
}

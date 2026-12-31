// src/control/protocol.ts
import { createServer, createConnection, type Server, type Socket } from "node:net";
import { existsSync, unlinkSync, chmodSync } from "node:fs";

// Bump this on any change to the request/reply wire shape.
// v1 is the first versioned release. Clients treat an absent _v as compatible
// (pre-v1 rollout grace period); future bumps hard-fail on mismatch.
export const PROTOCOL_VERSION = 1;

export function encodeMsg(obj: unknown): string {
  return JSON.stringify(obj) + "\n";
}

export function createDecoder(onParseError?: (line: string) => void) {
  let buf = "";
  return {
    push(chunk: string): unknown[] {
      buf += chunk;
      const out: unknown[] = [];
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          // Silently discard keepalive frames (#94) — never surface to any consumer.
          if (typeof parsed === "object" && parsed !== null && (parsed as any).type === "_keepalive") continue;
          out.push(parsed);
        } catch {
          // harmless: the caller is told of the line
          // #87: notify caller of malformed lines so the server can reply with a
          // structured error instead of silently dropping the frame.
          onParseError?.(line);
        }
      }
      return out;
    },
    // #87: exposes the unprocessed buffer content — bytes received but not yet
    // terminated with a newline. The server checks this on connection end to
    // detect newline-less input and reply with a fast structured error.
    remainder(): string {
      return buf;
    },
  };
}

export type Handler = (msg: any) => Promise<unknown>;

/** NetConn is the raw socket for a single client connection. */
export type NetConn = Socket;

/** Injectable clock for startServer — lets tests drive keepalive timers without real timers. */
export interface ServerDeps {
  setInterval?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (id: ReturnType<typeof setInterval>) => void;
}

/**
 * Optional callbacks for long-lived attach connections (spec §4.5/§4.6).
 * When a connection sends {op:"attach",taskId} the socket is "claimed" by
 * the attach path and all subsequent frames on that socket are routed to
 * onAttachInbound rather than through the normal request/response handler.
 */
export interface ServerCallbacks {
  /** Normal request/response handler (required). */
  handler: Handler;
  /** Called once when a connection sends the {op:"attach",taskId} frame. */
  onAttach?: (conn: NetConn, frame: { op: "attach"; taskId: string }) => void;
  /** Called for every subsequent inbound frame on a claimed attach connection. */
  onAttachInbound?: (conn: NetConn, frame: AttachInbound) => void;
  /** Called when a claimed attach connection closes. */
  onAttachClose?: (conn: NetConn) => void;
}

/**
 * Red-team #2 (High): an unhandled server `error` (e.g. listen EADDRINUSE when
 * a second daemon races in) became an uncaughtException → process died →
 * launchd KeepAlive (no ThrottleInterval) tight-respawned = the crash-loop.
 * Default: log with timestamp and exit non-zero so launchd's ThrottleInterval
 * paces the restart instead of tight-looping. Tests inject a spy.
 */
export function defaultListenError(e: Error): void {
  process.stderr.write(`[squadrantd] ${new Date().toISOString()} server error: ${e.message}\n`);
  process.exit(1);
}

export function startServer(
  sockPath: string,
  handlerOrCallbacks: Handler | ServerCallbacks,
  onListenError: (e: Error) => void = defaultListenError,
  deps: ServerDeps = {},
): Server {
  // Back-compat: accept a plain function as well as a ServerCallbacks object.
  const callbacks: ServerCallbacks =
    typeof handlerOrCallbacks === "function"
      ? { handler: handlerOrCallbacks }
      : handlerOrCallbacks;
  const { handler, onAttach, onAttachInbound, onAttachClose } = callbacks;
  const setIntervalFn = deps.setInterval ?? setInterval;
  const clearIntervalFn = deps.clearInterval ?? clearInterval;

  if (existsSync(sockPath)) {
    try { unlinkSync(sockPath); } catch { /* harmless: there was no old socket */ }
  }
  const server = createServer((conn) => {
    conn.setEncoding("utf-8");
    let claimType: "none" | "attach" = "none";
    let keepaliveId: ReturnType<typeof setInterval> | undefined;

    // #87: reply with a structured error when a newline-terminated line fails to
    // parse as JSON, so the client gets a fast error instead of a silent drop.
    const dec = createDecoder((badLine) => {
      if (claimType !== "attach") {
        try {
          conn.write(encodeMsg({ ok: false, error: `malformed request: invalid JSON`, _v: PROTOCOL_VERSION }));
        } catch { /* harmless: the client is gone already */ }
      }
    });

    conn.on("data", async (chunk: string) => {
      for (const msg of dec.push(chunk)) {
        // If already claimed by attach, route all frames to the inbound handler.
        if (claimType === "attach") {
          onAttachInbound?.(conn, msg as AttachInbound);
          continue;
        }
        // Check for attach-claim frame BEFORE falling through to req/res.
        if (
          onAttach &&
          msg != null &&
          typeof msg === "object" &&
          (msg as any).op === "attach" &&
          typeof (msg as any).taskId === "string"
        ) {
          claimType = "attach";
          onAttach(conn, msg as { op: "attach"; taskId: string });
          // Start keepalive heartbeat for held-open attach connections (#94).
          keepaliveId = setIntervalFn(() => {
            try { conn.write(encodeFrame({ type: "_keepalive" })); } catch { /* harmless: the client is gone already */ }
          }, 10_000);
          continue;
        }
        // Normal request/response path.
        // #259: both writes are wrapped — a destroyed socket can throw synchronously
        // (write-after-end); that throw would escape the async data handler and become
        // an unhandled rejection, killing the daemon. Client-gone writes are silently
        // swallowed; the conn.on("error") handler above covers the emitted error event.
        try {
          const reply = await handler(msg);
          try { conn.write(encodeMsg({ ok: true, reply, _v: PROTOCOL_VERSION })); } catch { /* harmless: the client is gone already */ }
        } catch (e) {
          const errMsg = e instanceof Error ? e.message : String(e);
          try { conn.write(encodeMsg({ ok: false, error: errMsg, _v: PROTOCOL_VERSION })); } catch { /* harmless: the client is gone already */ }
        }
      }
    });
    conn.on("error", () => { /* client vanished; ignore */ });
    // #87: when the client half-closes (done sending) with bytes still in the
    // decoder buffer, the message had no newline terminator — send a fast error
    // instead of silently leaving the client to hit the 5s sendRequest timeout.
    conn.on("end", () => {
      if (claimType !== "attach" && dec.remainder().trim()) {
        try {
          conn.write(encodeMsg({ ok: false, error: `malformed request: missing newline terminator`, _v: PROTOCOL_VERSION }));
        } catch { /* harmless: the client is gone already */ }
      }
    });
    conn.on("close", () => {
      if (keepaliveId !== undefined) clearIntervalFn(keepaliveId);
      if (claimType === "attach") onAttachClose?.(conn);
    });
  });
  server.on("error", onListenError); // never let a server error become uncaughtException
  server.on("listening", () => {
    try { chmodSync(sockPath, 0o600); } catch { /* harmless: its folder lets only the owner in */ }
  });
  server.listen(sockPath);
  return server;
}

// #360: probe whether a live daemon owns this socket. Resolves true only when
// a connection is accepted; false on ENOENT (no file) or ECONNREFUSED (stale
// file / dead listener). Callers check this BEFORE startServer to avoid
// unlink-then-bind stealing a live daemon's socket inode.
export function isDaemonSocketLive(sockPath: string, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    if (!existsSync(sockPath)) { resolve(false); return; }
    const conn = createConnection(sockPath);
    const finish = (v: boolean) => { try { conn.destroy(); } catch { /* harmless: the connection is closed already */ } resolve(v); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    conn.on("connect", () => { clearTimeout(timer); finish(true); });
    conn.on("error", () => { clearTimeout(timer); finish(false); });
  });
}

const SOCKET_UNREACHABLE = "control plane unavailable: cannot reach squadrantd socket";

/** The connection failed after the request was written: the daemon may already have acted on it. */
const MAYBE_DELIVERED =
  "control plane: connection lost after the request was sent — it may or may not have been delivered; " +
  "check (e.g. `squadrant crew list`) before retrying";

/** True only for sendRequest's connect failure — the request never reached the daemon. */
export function isSocketUnreachableError(e: unknown): boolean {
  return e instanceof Error && e.message === SOCKET_UNREACHABLE;
}

const TIMED_OUT = "control plane unavailable: request timed out";

/** #1246: the request was sent but no reply came (timeout, or the connection was lost): the daemon may have acted on it. */
export function isDeliveryUnknownError(e: unknown): boolean {
  return e instanceof Error && (e.message === TIMED_OUT || e.message.startsWith(MAYBE_DELIVERED));
}

export function sendRequest(sockPath: string, msg: unknown, timeoutMs = 5000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(sockPath);
    const dec = createDecoder();
    let written = false;
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      conn.destroy();
      reject(new Error(TIMED_OUT));
    }, timeoutMs);
    conn.setEncoding("utf-8");
    conn.on("connect", () => {
      written = true;
      conn.write(encodeMsg({ ...(msg as Record<string, unknown>), _v: PROTOCOL_VERSION }));
    });
    conn.on("data", (chunk: string) => {
      for (const m of dec.push(chunk) as any[]) {
        settled = true;
        clearTimeout(timer);
        conn.destroy();
        if (m._v !== undefined && m._v !== PROTOCOL_VERSION) {
          reject(new Error(`squadrantd protocol v${m._v}, this client expects v${PROTOCOL_VERSION} — upgrade squadrantd or this CLI`));
        } else if (m.ok) {
          resolve(m.reply);
        } else {
          reject(new Error(m.error));
        }
        return;
      }
    });
    conn.on("error", (e: Error & { code?: string }) => {
      clearTimeout(timer);
      settled = true;
      reject(new Error(written ? `${MAYBE_DELIVERED} (${e.code ?? e.message})` : SOCKET_UNREACHABLE));
    });
    // The daemon closed the connection without a reply: same as an error after the write.
    conn.on("close", () => {
      if (settled || !written) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${MAYBE_DELIVERED} (closed without a reply)`));
    });
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Streaming-subscribe frames for `squadrant crew chat / attach` (spec §4.5).
// Additive; existing request/response verbs untouched. Cooperates with #87.

export type AttachFrame =
  | { type: "delta"; taskId: string; text: string }
  | { type: "turn-started"; taskId: string }
  | { type: "turn-completed"; taskId: string }
  | { type: "input-requested"; taskId: string; requestId: number; question: string }
  | { type: "approval-requested"; taskId: string; requestId: number; question: string; kind: string }
  | { type: "gate-promoted"; taskId: string; gateId: string }
  /**
   * The first one on a connection answers the attach; a later one says that the agent resumed its thread.
   * `receipts`: this daemon answers a numbered line with `taken` or `refused`; an older one says nothing.
   */
  | { type: "reattached"; taskId: string; receipts?: true }
  /** The agent accepted line `n` of this tab. */
  | { type: "taken"; taskId: string; n: number }
  | { type: "refused"; taskId: string; n: number; reason: string }
  | { type: "closed"; taskId: string; reason: string }
  | { type: "_keepalive" };

export type AttachInbound =
  | { op: "attach"; taskId: string }
  | { op: "say"; taskId: string; text: string; n?: number }
  | { op: "steer"; taskId: string; text: string }
  | { op: "interrupt"; taskId: string }
  | { op: "answer"; taskId: string; requestId: number; payload: unknown; n?: number };

export function encodeFrame(f: AttachFrame): string {
  return JSON.stringify(f) + "\n";
}

export function decodeFrames(wire: string): AttachFrame[] {
  const out: AttachFrame[] = [];
  for (const line of wire.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as AttachFrame;
      if (parsed.type === "_keepalive") continue; // discard keepalive frames (#94)
      out.push(parsed);
    } catch { /* harmless: a frame that cannot be read says nothing */ }
  }
  return out;
}

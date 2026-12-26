// packages/agents/src/claude/peer-channel.ts
//
// #667 slice 3: ControlChannel over claude's UDS session inbox.
//
// The hard part is NOT sending — it is knowing what happened. Claude's accept
// path is silent (verified: no receipt after 20 s for a message that demonstrably
// arrived). So this composes three signals:
//
//   1. the wire result      -> did a process accept our bytes?
//   2. a receipt, if any    -> held/denied/delivered/expired (authoritative)
//   3. the T1 status flip   -> idle -> busy means a turn actually started
//
// Precedence: a receipt beats everything. Then a flip means confirmed. Then
// "accepted but unconfirmed", recorded honestly rather than guessed.
//
// RETRY: never here. accepted/queued/held are never retried (30 s byte-identical
// dedup would silently swallow it and manufacture a false negative). A transport
// failure surfaces as `gone` so the caller falls back to the pane exactly once.

import { wrapClaudeEnvelope, type ControlChannel, type DeliveryOutcome, type LateReceipt, type ProbeResult, type ChannelName } from "@squadrant/core";
import { buildUserEnvelope, type WireResult } from "./peer-wire.js";
import type { PeerReceipt } from "./receipt-listener.js";

/** Claude's registry `status` values (slice 1's registry.ts maps these). */
export type ClaudeStatus = "idle" | "busy" | "shell" | "waiting" | undefined;

import type { ClaudeStatusInfo, MovedSession } from "./registry.js";

export interface ClaudePeerChannelDeps {
  /** Where this task's session listens. undefined ⇒ this crew was not launched with the flag. */
  socketPathFor: (taskId: string) => string | undefined;
  /** Receiver's own session id — the pid-reuse guard. */
  sessionIdFor: (taskId: string) => string | undefined;
  /** Current registry status, from slice 1's ClaudePeerRegistrySource view. */
  statusFor: (taskId: string) => ClaudeStatusInfo | undefined;
  /** #1266: where the conversation of the session at this socket continues, when it was moved to the background. */
  movedTo?: (socketPath: string) => MovedSession | undefined;
  wire: (socketPath: string, envelope: object) => Promise<WireResult>;
  receipts: { address: string; waitFor: (msgId: string, timeoutMs: number) => Promise<PeerReceipt | undefined>; onLate?: (cb: (r: PeerReceipt) => void) => void };
  newMsgId: () => string;
  sleep: (ms: number) => Promise<void>;
  /** How long to watch for a receipt and a status flip. */
  confirmWindowMs?: number;
  log?: (m: string) => void;
}

const DEFAULT_CONFIRM_WINDOW_MS = 4_000;

export class ClaudePeerChannel implements ControlChannel {
  readonly name: ChannelName = "claude-peer";
  readonly agent = "claude";

  constructor(private readonly deps: ClaudePeerChannelDeps) {}

  async send(taskId: string, message: string): Promise<DeliveryOutcome> {
    const launched = this.deps.socketPathFor(taskId);
    if (!launched) return { status: "unsupported" };

    // #1266: the process left behind still listens, but it holds every message and its status is frozen.
    const to = this.deps.movedTo?.(launched);
    const unreachable = (): DeliveryOutcome => ({ status: "held", via: this.name, reason: `the session was moved to the background (job ${to!.jobId}) and has no running process there` });
    if (to && !to.socketPath) return unreachable();
    const socketPath = to?.socketPath ?? launched;
    const statusNow = () => (to ? this.deps.movedTo!(launched) : this.deps.statusFor(taskId));
    const sessionId = to ? to.sessionId : this.deps.sessionIdFor(taskId);
    const moved = to ? { moved: to.sessionId ?? to.jobId } : {};

    const statusBeforeInfo = to ?? this.deps.statusFor(taskId);
    const statusBefore = statusBeforeInfo?.status;
    const updatedAtBefore = statusBeforeInfo?.statusUpdatedAt;
    
    const msgId = this.deps.newMsgId();
    const envelope = buildUserEnvelope({
      // Claude-only cosmetic: the TUI shows `› Message from @<name>` for a framed message (#1029 atname).
      content: wrapClaudeEnvelope(message),
      msgId,
      from: this.deps.receipts.address,
      ...(sessionId ? { sessionId } : {}),
    });

    const window = this.deps.confirmWindowMs ?? DEFAULT_CONFIRM_WINDOW_MS;
    // Arm the receipt wait BEFORE writing, or a fast hold receipt races past us.
    const receiptP = this.deps.receipts.waitFor(msgId, window);

    const w = await this.deps.wire(socketPath, envelope);
    if (!w.ok) {
      // Both "gone" and "transport" surface as gone: the caller falls back to the
      // pane once. Retrying here is what the 30 s dedup punishes.
      this.deps.log?.(`claude-peer: write failed (${w.reason}): ${w.error}`);
      // Never "gone" for a moved session: its tab may show Claude Code's session list, where typed text starts a new one.
      return to ? unreachable() : { status: "gone" };
    }

    const receipt = await receiptP;
    if (receipt) {
      if (receipt.status === "held") {
        return { status: "held", via: this.name, reason: receipt.reason, msgId };
      }
      if (receipt.status === "denied" || receipt.status === "expired") {
        // The user refused it or it aged out. It did NOT reach the session, but
        // re-sending would re-prompt a human who already said no. `gone` is the
        // honest branch: the caller logs and falls back exactly once.
        this.deps.log?.(`claude-peer: ${receipt.status} — ${receipt.reason}`);
        return { status: "gone" };
      }
      if (receipt.status === "delivered") {
        return { status: "accepted", via: this.name, confirmed: true, ...moved };
      }
    }

    // No receipt: the silent-accept path. Use T1 to confirm T0.
    //
    // A session that was ALREADY busy (or in a shell) before the send has no
    // idle→busy flip left to observe. But claude queues peer messages behind the
    // running turn, so the bytes are accepted and will be seen next turn. Report
    // that honestly as `queued` instead of the alarming `accepted + unconfirmed`,
    // which callers render as "no turn was observed yet" (#769).
    if (statusBefore === "busy" || statusBefore === "shell") {
      return { status: "queued", via: this.name, ...moved };
    }

    // We capture statusUpdatedAt before writing. After the window, if it advanced,
    // a transition definitively occurred (even if status is back to idle now).
    if (statusBefore === "idle") {
      await this.deps.sleep(window);
      const afterInfo = statusNow();
      const after = afterInfo?.status;
      const updatedAtAfter = afterInfo?.statusUpdatedAt;
      
      const advanced = (updatedAtBefore !== undefined && updatedAtAfter !== undefined && updatedAtAfter > updatedAtBefore);
      if (advanced || after === "busy" || after === "shell") {
        return { status: "accepted", via: this.name, confirmed: true, ...moved };
      }
    }
    return { status: "accepted", via: this.name, confirmed: false, ...moved };
  }

  onLateReceipt(cb: (r: LateReceipt) => void): void {
    this.deps.receipts.onLate?.((r) => cb({ msgId: r.origMsgId, status: r.status }));
  }

  /** Non-mutating. Registry presence only — never writes a byte. */
  async probe(taskId: string): Promise<ProbeResult> {
    if (!this.deps.socketPathFor(taskId)) return { status: "unsupported" };
    return this.deps.statusFor(taskId)?.status === undefined
      ? { status: "gone" }
      : { status: "reachable", via: this.name };
  }
}

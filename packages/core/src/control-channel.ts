// packages/core/src/control-channel.ts
//
// ControlChannel port (#667 slice 2) — runtime control of a live agent session
// over its own native API, replacing terminal-pixel inference.
//
// AgentDriver is a LAUNCH-time interface (probe / buildCommand / parseOutput /
// stop) with no place for runtime control, so this is a separate port following
// exactly the shape LifecycleSource established. Implementations live in
// @squadrant/agents; core may not import them (one-way package DAG).

import type { ControlChannelMode } from "@squadrant/shared";

/** Which wire an outcome came from. */
export type ChannelName = "claude-peer" | "opencode-http";

// ControlChannelMode is defined ONCE, in @squadrant/shared alongside the config
// schema that carries it (Task 3), and re-exported here for callers that only
// import the port. The package DAG allows core → shared, never the reverse.
export type { ControlChannelMode };

/**
 * The result of a delivery attempt.
 *
 * NEVER a boolean. confirmedSendToPane collapses this five-branch reality into
 * true/false, and that collapse is where the false negatives come from — on
 * 2026-08-13 `crew send` reported "not delivered" twice for messages that had
 * arrived and were visible with a QUEUED marker.
 *
 * `gone` and `unsupported` are the ONLY two branches that fall back to the pane,
 * and both must be logged. A silent fallback reintroduces the ambiguity this
 * port exists to remove.
 */
export type DeliveryOutcome =
  // `confirmed` exists because claude's accept path is SILENT (verified: a
  // delivered message produced no receipt after 20 s). `confirmed: false` means
  // "the bytes were accepted by a listening process, but no turn was observed".
  // It is NOT a failure and MUST NOT fall back to the pane. opencode omits the
  // field entirely — its 204 is a real server-side accept.
  // `moved` (#1266): the operator sent the session to the background; this is the id of the session the
  // conversation continues in, and the one the message went to.
  | { status: "accepted"; via: ChannelName; confirmed?: boolean; moved?: string }
  | { status: "queued"; via: ChannelName; moved?: string }
  // `held` is NOT a delivery (#1266): a person must approve it, and an unanswered hold is dropped. `msgId`
  // matches a late receipt; without one nothing was sent (a moved session with no running process).
  | { status: "held"; via: ChannelName; reason: string; msgId?: string }
  | { status: "gone" }
  | { status: "unsupported" };

/** What became of a held message, after the send had returned (#1266). */
export interface LateReceipt { msgId: string; status: "held" | "denied" | "delivered" | "expired" }

/** Is this a "the message is held" error of `crew send` or `deliverToSession`? It crosses a process boundary as text. */
export const isHeldError = (e: unknown): boolean => /\bis held: /.test((e as Error)?.message ?? "");

/** What a non-mutating reachability probe can conclude. Used by shadow mode. */
export type ProbeResult =
  | { status: "reachable"; via: ChannelName }
  | { status: "gone" }
  | { status: "unsupported" };

/**
 * One channel per agent that has a native control API.
 *
 * Capabilities are TIERED, not reduced to their intersection — designing to the
 * common denominator would discard opencode's most valuable endpoints. T2
 * members are optional; an agent that lacks them simply does not implement them.
 *
 *   T0 send     — send()            claude ✅  opencode ✅
 *   T1 observe  — probe()           claude ✅  opencode ✅
 *   T2 interact — interrupt(), …    claude ❌  opencode ✅
 */
export interface ControlChannel {
  /** Identifies the channel in logs and outcomes. */
  readonly name: ChannelName;
  /** The provider string on a TaskRecord this channel serves ("opencode"|"claude"). */
  readonly agent: string;
  /** T0. Deliver one message into a live session. */
  send(taskId: string, message: string): Promise<DeliveryOutcome>;
  /** T1. Non-mutating liveness check. MUST NOT deliver anything. */
  probe(taskId: string): Promise<ProbeResult>;
  /** Optional. One subscriber: told what became of a held message. */
  onLateReceipt?(cb: (r: LateReceipt) => void): void;
  /** T2 (optional). Abort the running turn. */
  interrupt?(taskId: string): Promise<boolean>;
}

/**
 * Only a dead session or a missing channel returns to the pane.
 *
 * accepted / queued mean the message REACHED the agent, held that it sits at the
 * recipient's approval gate, which the pane must never go around. Retrying any
 * of them at once manufactures a duplicate — and for claude, a byte-identical retry
 * inside 30 s is silently dropped, producing exactly the false negative this
 * port removes.
 */
export function fallsBackToPane(o: DeliveryOutcome): boolean {
  return o.status === "gone" || o.status === "unsupported";
}

/** Human-readable one-liner. Every fallback and disagreement is logged with this. */
export function describeOutcome(o: DeliveryOutcome): string {
  switch (o.status) {
    case "accepted":
      return o.confirmed === false
        ? `accepted via ${o.via} (unconfirmed — no turn observed)`
        : `accepted via ${o.via}`;
    case "queued":   return `queued via ${o.via} (agent mid-turn)`;
    case "held":     return `held via ${o.via}: ${o.reason}`;
    case "gone":     return "session gone — falling back to pane";
    case "unsupported": return "no control channel for this agent — falling back to pane";
  }
}
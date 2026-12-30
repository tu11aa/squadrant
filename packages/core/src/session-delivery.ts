// #1096: captain → side session / thread delivery.
//
// A claude side session or thread is launched with a socket path squadrant
// chose (like the captain's), so a message reaches it over the Claude peer
// channel as a <cross-session-message>, not as a pasted user turn. When there
// is no live socket (opencode/codex, or a claude that has exited) the message
// goes through the confirmed-submit pane chokepoint (#1087). Never a silent
// paste: a failed fallback throws.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PaneRef } from "@squadrant/shared";
import { isolatedTag } from "./captain-channel.js";
import { CC_SOCKS_DIR, ensureSocksDir } from "./crew-spawn.js";
import { describeOutcome, fallsBackToPane, type ControlChannel, type DeliveryOutcome } from "./control-channel.js";

// A hash, not the names: project and side/thread names are free text, and a
// unix socket path is capped near 104 bytes on macOS.
function socketPathFor(kind: "side" | "thread", project: string, id: string, dir: string): string {
  const tag = isolatedTag();
  const h = createHash("sha1").update(`${tag && `${tag}\0`}${project}\0${id}`).digest("hex").slice(0, 16);
  return `${dir}/squadrant-${kind}-${h}.sock`;
}

export const sideSocketPath = (project: string, name: string, dir: string = CC_SOCKS_DIR): string =>
  socketPathFor("side", project, name, dir);

export const threadSocketPath = (project: string, id: string, dir: string = CC_SOCKS_DIR): string =>
  socketPathFor("thread", project, id, dir);

/** Before launching into `socketPath`: private dir (claude refuses otherwise) and no stale socket from a dead session. */
export function prepareSessionSocket(socketPath: string): void {
  ensureSocksDir(socketPath.slice(0, socketPath.lastIndexOf("/")));
  fs.rmSync(socketPath, { force: true });
}

const PINNED_MARKER = "socket";

/** Side sessions: record next to init.md that a socket was pinned at launch. */
export function markSidePinned(sideDir: string, socketPath: string): void {
  fs.mkdirSync(sideDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(sideDir, PINNED_MARKER), socketPath, { mode: 0o600 });
}

export const isSidePinned = (sideDir: string): boolean => fs.existsSync(path.join(sideDir, PINNED_MARKER));

export interface SessionDeliveryDeps {
  /** Claude peer channel keyed by socket path. Absent ⇒ pane only. */
  channel?: ControlChannel;
  /** The #1087 confirmed-submit chokepoint. */
  sendToPane: (pane: PaneRef, text: string) => Promise<{ delivered: boolean; blockedByModal?: boolean; reason?: "no-agent" }>;
  /** #1246: offer the text to the session's in-session module; true when it took it. Bound per session, claude only. */
  pluginSubmit?: (text: string) => Promise<boolean>;
  log?: (m: string) => void;
}

export interface SessionDelivery {
  via: "peer" | "pane" | "plugin";
  /** One-line description for the CLI success line. */
  detail: string;
}

const MOVED = " (the session was moved to the background; the message went there)";

function peerDetail(o: DeliveryOutcome): string {
  switch (o.status) {
    case "accepted": return `peer channel, accepted${o.confirmed === false ? ", no turn observed yet" : ""}${o.moved ? MOVED : ""}`;
    case "queued": return `peer channel, queued behind the running turn${o.moved ? MOVED : ""}`;
    default: return "peer channel";
  }
}

/**
 * `pinned`: a socket was pinned when this session launched (recorded at spawn).
 * A pinned session is only ever reached over its socket: when claude exits it
 * removes the socket and the pane is a bare shell, so a pane paste would run the
 * message as shell commands. Only unpinned sessions (non-claude, or launched
 * before #1096) use the pane.
 */
export async function deliverToSession(
  pane: PaneRef,
  socketPath: string,
  pinned: boolean,
  text: string,
  deps: SessionDeliveryDeps,
): Promise<SessionDelivery> {
  const viaPlugin = async (): Promise<SessionDelivery | undefined> =>
    (await deps.pluginSubmit?.(text)) ? { via: "plugin", detail: "in-session module" } : undefined;
  if (pinned) {
    if (!deps.channel) {
      const p = await viaPlugin();
      if (p) return p;
      throw new Error("not delivered: the peer channel is unavailable (receipt listener could not start); the session was not touched.");
    }
    const outcome: DeliveryOutcome = await deps.channel.send(socketPath, text);
    deps.log?.(`session-delivery ${pane.surfaceId}: ${fallsBackToPane(outcome) ? outcome.status : describeOutcome(outcome)}`);
    // #1266: held is not delivered. Not tried another way: a person decides in that session (or it must be opened again).
    if (outcome.status === "held") throw new Error(`not delivered: the message is held: ${outcome.reason}. ${outcome.msgId ? "Approve it in the session's tab and it arrives by itself; do not send it again." : "Open the session in its tab, or restart it."}`);
    // accepted / queued reached the session.
    if (!fallsBackToPane(outcome)) return { via: "peer", detail: peerDetail(outcome) };
    const p = await viaPlugin();
    if (p) return p;
    throw new Error("not delivered: the session is no longer running (its claude exited, or the message was denied or expired). Relaunch it (`thread resume`, or `side spawn`).");
  }
  const viaModule = await viaPlugin();
  if (viaModule) return viaModule;
  const r = await deps.sendToPane(pane, text);
  if (r.delivered) return { via: "pane", detail: "pane, submit confirmed" };
  if (r.reason === "no-agent") throw new Error("not delivered: no agent input box is visible in that pane — the agent has exited or is showing a screen squadrant does not recognise (nothing was typed).");
  throw new Error(
    r.blockedByModal
      ? "not delivered: an open dialog in the session's pane is waiting for an answer."
      : "not delivered: the session's pane has a draft in its input box, or the submit was not confirmed.",
  );
}

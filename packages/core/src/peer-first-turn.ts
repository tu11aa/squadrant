// #917: deliver a claude crew's first turn over the claude peer channel, gated on
// the session registry's own `idle` self-report instead of screen-scraping.
//
// Pure orchestration over injected deps (core cannot import @squadrant/agents or
// any runtime). Three outcomes, chosen so the caller never double-delivers:
//   delivered   — a turn was observed (confirmed accept, or the hook receipt)
//   fallback    — nothing was sent (not ready in time / socket gone); the caller
//                 uses the existing pane path unchanged
//   unconfirmed — bytes were accepted but no receipt arrived; the caller must NOT
//                 paste again (claude would run the brief twice)

import { fallsBackToPane, type DeliveryOutcome } from "./control-channel.js";

export interface PeerFirstTurnDeps {
  /** Registry status for this crew's socket; undefined ⇒ no registry entry yet
   *  (booting, or the folder-trust panel is open). */
  statusOf(): { status?: string } | undefined;
  readScreen(): Promise<string>;
  /** Press one key in the crew pane (used only to accept the folder-trust panel). */
  pressKey(key: string): Promise<void>;
  send(message: string): Promise<DeliveryOutcome>;
  /** Has the daemon stamped firstTurnConfirmedAt (UserPromptSubmit receipt)? */
  isConfirmed(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  now(): number;
  readyTimeoutMs?: number;
  pollMs?: number;
  confirmGraceMs?: number;
}

export type PeerFirstTurnResult = { kind: "delivered" } | { kind: "fallback" } | { kind: "unconfirmed" };

const DEFAULT_READY_TIMEOUT_MS = 90_000;
const DEFAULT_POLL_MS = 250;
const DEFAULT_CONFIRM_GRACE_MS = 10_000;
/** Don't re-press Enter on a trust panel that is still repainting. */
const TRUST_ANSWER_COOLDOWN_MS = 5_000;

/** Claude Code 2.1.356 and later: the question alone on its line, with its own "Yes" below it. A question that
 *  grants more ("... and your home folder?") does not match and is left to a person. */
const TRUST_PANEL = /^\s*Trust this (folder|repository)\?\s*$[\s\S]*^\s*(?:❯\s*)?(?:\d\.\s*)?Yes, I trust this \1\s*$/m;

/** The folder-trust panel: no registry entry exists while it is open. */
export function screenShowsTrustPanel(screen: string): boolean {
  return TRUST_PANEL.test(screen) || /do you trust the files in this folder|is this a project you created or one you trust|is this a project you trust/i.test(screen);
}

/** The next key that accepts the panel. Newer panels default the cursor to "No, exit" — a bare Enter would quit
 *  claude — so it steps to "Yes" first. One key per look: claude draws the panel a second time about 150 ms after the
 *  first, with the cursor back on "No", so Enter is pressed only once ❯ was seen to have left it. */
export function trustPanelKey(screen: string): "Down" | "Enter" {
  return /❯\s*(\d\.\s*)?No\b/.test(screen) ? "Down" : "Enter";
}

export type TrustWatchDeps = Pick<PeerFirstTurnDeps, "statusOf" | "readScreen" | "pressKey" | "sleep" | "now" | "readyTimeoutMs" | "pollMs">;

/** Polls until `ready()`, answering the folder-trust panel whenever claude has
 *  no registry entry yet. False on timeout. Shared by the peer send (ready =
 *  registry `idle`) and the launch-arg init prompt (ready = registry entry
 *  exists — claude submits the queued prompt itself once past the panel). */
export async function waitPastTrustPanel(deps: TrustWatchDeps, ready: () => boolean): Promise<boolean> {
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const deadline = deps.now() + (deps.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
  let lastTrustAnswer = -Infinity;

  for (;;) {
    if (ready()) return true;
    if (deps.now() >= deadline) return false;
    if (!deps.statusOf() && deps.now() - lastTrustAnswer >= TRUST_ANSWER_COOLDOWN_MS) {
      const screen = await deps.readScreen().catch(() => /* harmless: an empty screen is looked at again */ "");
      if (screenShowsTrustPanel(screen)) {
        const key = trustPanelKey(screen);
        if (key === "Enter") lastTrustAnswer = deps.now();
        await deps.pressKey(key).catch(() => { /* harmless: the screen is looked at again, and the panel is still there */ });
      }
    }
    await deps.sleep(pollMs);
  }
}

export async function deliverFirstTurnViaPeer(message: string, deps: PeerFirstTurnDeps): Promise<PeerFirstTurnResult> {
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  if (!(await waitPastTrustPanel(deps, () => deps.statusOf()?.status === "idle"))) return { kind: "fallback" };

  const outcome = await deps.send(message);
  if (fallsBackToPane(outcome)) return { kind: "fallback" };
  if (outcome.status === "accepted" && outcome.confirmed) return { kind: "delivered" };

  // Accepted/queued/held without an observed turn: wait for the hook receipt.
  const confirmDeadline = deps.now() + (deps.confirmGraceMs ?? DEFAULT_CONFIRM_GRACE_MS);
  for (;;) {
    if (await deps.isConfirmed().catch(() => /* harmless: not known to be confirmed; the next way is tried */ false)) return { kind: "delivered" };
    if (deps.now() >= confirmDeadline) return { kind: "unconfirmed" };
    await deps.sleep(pollMs);
  }
}

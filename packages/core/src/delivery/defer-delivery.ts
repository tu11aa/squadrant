/** #617: the classification sendToSurface already decides at each throw site —
 *  surfaced so callers can log *why* a send deferred, not just that it did.
 *  "no-box": read-screen succeeded but the input box was not confirmed
 *            visible (overlay/menu/scrolled, #268).
 *  "modal": an AskUserQuestion/permission selection modal is open (#484).
 *  "draft": a real (or not-yet-disambiguated) draft is present in the input box.
 *  "probe-failed": the screen probe itself failed (dead surface, cmux down,
 *  bad ref, #714) — an infrastructure failure, never a UI condition.
 *  "no-channel" (#786): this captain's delivery transport is missing — no launch
 *  record / no control channel for its agent. Distinct from every UI condition:
 *  no amount of pane probing can clear it, so it alerts instead of scraping. */
export type DeferReason = "no-box" | "modal" | "draft" | "probe-failed" | "no-channel";

/** Thrown by sendToSurface when the captain has a draft — delivery defers (#258/#302). */
export class DeferDelivery extends Error {
  constructor(
    public readonly draft: string | null = null,
    public readonly reason: DeferReason = "draft",
  ) {
    super("deferred: captain composing");
    this.name = "DeferDelivery";
  }
}

/** Polls a byte-identical draft must survive before a pane writer escalates to the liveness probe. */
export const STABLE_PROBE_POLLS = 3;

/**
 * Probe escalation for pane writers other than the mailbox delivery loop (crew/captain compact). A
 * screen-parsed draft cannot tell a typed draft from a Claude Code prompt suggestion (dim ghost text
 * after the prompt glyph); the backspace probe can. Same rule as CaptainDelivery (#302): probe only
 * once the same non-empty draft has been seen for STABLE_PROBE_POLLS polls — an actively changing
 * draft never is. A native verdict (draft = null) is never probed.
 */
export class DraftStability {
  private last: string | null = null;
  private stable = 0;
  /** Send option for the next attempt. */
  get probe(): boolean { return this.stable >= STABLE_PROBE_POLLS; }
  /** Record a deferral. */
  note(e: DeferDelivery): void {
    if (e.draft && e.draft === this.last) this.stable++;
    else this.stable = 0;
    this.last = e.draft;
  }
  reset(): void { this.last = null; this.stable = 0; }
}

/** #1087: thrown by sendToSurface when the paste + Enter retries exhausted without the
 *  input box emptying — the text may be stranded in the pane. Distinct from DeferDelivery
 *  (the pane was never touched): the write is NOT reported as sent, and never re-pasted. */
export class SubmitUnconfirmed extends Error {
  constructor() {
    super("submit unconfirmed: input box still holds the text after Enter retries");
    this.name = "SubmitUnconfirmed";
  }
}

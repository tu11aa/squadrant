import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { sendFirstTurnWhenReady, confirmedSendToPane, resendCrewFirstTurn, paneHasOpenModal, readModalOptions } from "../crew-pane.js";
import type { PaneRef, WorkspaceRef } from "@squadrant/shared";

// Realistic Claude-Code-style screen: the live input box is the region between the
// last two horizontal rules. parseDraftFromScreen reads exactly that region, so the
// #339 fix can use box-empty (submitted) vs box-holds-draft (stranded) as its
// confirmation signal instead of the fragile "screen changed" heuristic.
const HR = "─".repeat(60);
const box = (content: string) =>
  `…transcript…\n${HR}\n❯ ${content}\n${HR}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;
const EMPTY_BOX = box("");                 // parseDraftFromScreen → "" (submitted)
const DRAFT_BOX = box("[Pasted text #1]"); // parseDraftFromScreen → draft  (stranded)

describe("sendFirstTurnWhenReady — claude/codex first-turn (#339)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // #339: the submit CR must be a SEPARATE keystroke issued after the paste settles —
  // never bundled into the paste send (which is how the CR gets absorbed as a newline
  // inside the [Pasted text] placeholder). The whole task is pasted exactly once.
  it("pastes the task once, then submits with a separate Enter — never via send+Enter", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 3) return EMPTY_BOX;  // readiness polls + preSend snapshot
      if (n <= 5) return DRAFT_BOX;  // settle: paste rendered, box holds the draft
      return EMPTY_BOX;              // post-Enter: box empty → submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "do the big thing", "$ launch");
    await vi.advanceTimersByTimeAsync(6000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(pasteToPane).toHaveBeenCalledWith(pane, "do the big thing");
    expect(sendKeyToPane).toHaveBeenCalledWith(pane, "Enter");
    expect(sendToPane).not.toHaveBeenCalled();
    // cmux 0.65 (B2): only crew answer may bypass the dialog guard.
    for (const c of [...pasteToPane.mock.calls, ...sendKeyToPane.mock.calls]) expect(c[2]?.force).toBeFalsy();
  });

  // #339 core regression: when the first Enter is absorbed as a newline (box still
  // holds the paste), the retry re-issues ONLY the Enter — it must NOT re-paste the
  // task (re-pasting is what stacks [Pasted text #1][#2][#3] and never submits).
  it("re-issues ONLY Enter when the first submit is stranded — never re-pastes", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 3) return EMPTY_BOX;  // readiness + preSend
      if (n <= 5) return DRAFT_BOX;  // settle after paste
      if (n === 6) return DRAFT_BOX; // post-Enter#1: STILL holds draft → stranded
      if (n <= 8) return DRAFT_BOX;  // re-settle before Enter#2
      return EMPTY_BOX;              // post-Enter#2: submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "do the big thing", "$ launch");
    await vi.advanceTimersByTimeAsync(8000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1); // paste exactly ONCE, ever
    expect(sendKeyToPane).toHaveBeenCalledTimes(2); // Enter, then re-Enter
    expect(sendKeyToPane).toHaveBeenCalledWith(pane, "Enter");
    expect(sendToPane).not.toHaveBeenCalled();
  });

  // Submission is confirmed by the input box going empty, NOT by "screen changed" —
  // the paste itself changes the screen, so screen-changed would falsely report a
  // stranded paste as submitted.
  it("does not treat the paste landing in the box as a successful submit", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 3) return EMPTY_BOX;  // readiness + preSend
      return DRAFT_BOX;              // paste landed but box NEVER empties → never submits
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "do the big thing", "$ launch");
    await vi.advanceTimersByTimeAsync(20000);
    await promise;

    // Box never empties, so the retry loop keeps re-issuing Enter (≥2) and still
    // never re-pastes. The point: it did not early-return on the paste-changed screen.
    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(sendKeyToPane.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(sendToPane).not.toHaveBeenCalled();
  });
});

describe("sendFirstTurnWhenReady — post-send acceptance retry", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // #235: confirm-on-delivery — when the splash persists, sendFirstTurnWhenReady
  // polls every 750ms but re-sends only every 4 checks (≈3s de-dup guard).
  // Over a 15s window (SPLASH_MAX_CHECKS=20), at most 4 re-sends are issued on
  // top of the initial send (at check 3, 7, 11, 15 → 5 total sends).
  it("uses time-bounded confirm-on-delivery when opencode splash persists", async () => {
    readPaneScreen.mockResolvedValue("Ask anything…");

    const promise = sendFirstTurnWhenReady(
      rt(),
      pane,
      "do the thing",
      "$ opencode",
      { splashMarker: "Ask anything…" },
    );

    // Floor (1500) + 2 stability polls (1500) + 20 confirm checks (15000) = 18000ms
    await vi.advanceTimersByTimeAsync(18500);
    await promise;

    // 1 initial send + 4 re-sends at checks 3, 7, 11, 15 = 5 total
    expect(sendToPane).toHaveBeenCalledTimes(5);
    expect(sendToPane).toHaveBeenCalledWith(pane, "do the thing");
  }, 15000);

  it("exits early on acceptance instead of exhausting the confirm window", async () => {
    let callCount = 0;
    readPaneScreen.mockImplementation(async () => {
      callCount++;
      if (callCount <= 1) return "booting…";        // preLaunchScreen
      if (callCount <= 3) return "Ask anything…";    // poll 1-2 (stabilizing)
      if (callCount === 4) return "Ask anything…";   // preSend snapshot
      return "> do the thing";                        // after-send: accepted
    });

    const promise = sendFirstTurnWhenReady(
      rt(),
      pane,
      "do the thing",
      "booting…",
      { splashMarker: "Ask anything…" },
    );

    await vi.advanceTimersByTimeAsync(5000);
    await promise;

    // 1 send only: acceptance detected on first confirm check
    expect(sendToPane).toHaveBeenCalledTimes(1);
  });

  // #235: slow boot — opencode accepts after 6s (8 checks × 750ms). The
  // confirm-on-delivery loop must keep trying until splash clears, not give up
  // after a fixed count as the old retryLimit:3 path did.
  it("confirms delivery after slow boot (splash clears after 6s of checks)", async () => {
    let checkCount = 0;
    readPaneScreen.mockImplementation(async () => {
      checkCount++;
      // stability reads 1-2: both "Ask anything…" → stable detected
      if (checkCount <= 2) return "Ask anything…";
      if (checkCount === 3) return "Ask anything…";  // preSend snapshot
      // 8 post-send checks (8 × 750ms = 6s) with splash still showing
      if (checkCount <= 11) return "Ask anything…";
      return "> processing your task";               // accepted!
    });

    const promise = sendFirstTurnWhenReady(
      rt(),
      pane,
      "do the thing",
      "$ opencode",
      { splashMarker: "Ask anything…" },
    );

    // Floor(1500) + 2 polls(1500) + 9 checks(6750) = ~9750ms
    await vi.advanceTimersByTimeAsync(12000);
    await promise;

    // Initial send + 2 re-sends (at checks 3 and 7), then accepted at check 8
    expect(sendToPane).toHaveBeenCalledTimes(3);
    expect(sendToPane).toHaveBeenCalledWith(pane, "do the thing");
  });
});

// ─── #499: splash-marker drift — sawSplash latch fails closed ────────────────

describe("sendFirstTurnWhenReady — splash-marker drift fails closed (#499)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // The core #499 regression: a marker that never matches the real screen (text
  // drift, wrong wording) used to make isTurnAccepted return true on the FIRST
  // post-send check, before any keystroke landed — a false-positive delivered:true.
  // With the sawSplash latch, "marker absent" only counts as acceptance once the
  // marker was actually observed first. A marker that's never observed must fail
  // closed: delivered:false, so the caller surfaces a non-delivery warning instead
  // of silently confirming a turn that was never sent.
  it("never returns delivered:true when the splash marker never matches the real screen", async () => {
    // Screen never contains "Ask anything" at all — simulates the exact #499
    // drift scenario (real opencode text vs a stale/wrong hardcoded marker).
    readPaneScreen.mockResolvedValue("> some other unrelated prompt");

    const promise = sendFirstTurnWhenReady(
      rt(),
      pane,
      "do the thing",
      "$ opencode",
      { splashMarker: "totally-wrong-marker" },
    );

    await vi.advanceTimersByTimeAsync(120000);
    const result = await promise;

    expect(result.delivered).toBe(false);
  });

  it("readiness gate does not stabilize on a screen that never shows the marker", async () => {
    readPaneScreen.mockResolvedValue("$ opencode booting up, no splash yet");

    const promise = sendFirstTurnWhenReady(
      rt(),
      pane,
      "do the thing",
      "$ opencode booting up, no splash yet",
      { splashMarker: "Ask anything" },
    );

    await vi.advanceTimersByTimeAsync(120000);
    await promise;

    // Never "ready" per the positive gate, but the splash branch still attempts
    // the send unconditionally — confirm it doesn't falsely report delivered.
    expect(sendToPane).toHaveBeenCalled();
  });

  // Real drift as reported in #499: opencode's actual placeholder uses three
  // ASCII dots and rotates through example text, not the old U+2026 hardcode.
  // The normalized "ask anything" substring match must still confirm delivery
  // once the (correctly matching) splash clears.
  it("confirms delivery once the drift-tolerant marker clears from the real placeholder text", async () => {
    let callCount = 0;
    readPaneScreen.mockImplementation(async () => {
      callCount++;
      if (callCount <= 3) return 'Ask anything... "Fix a TODO in the codebase"';
      if (callCount === 4) return 'Ask anything... "Fix a TODO in the codebase"';
      return "> processing your task";
    });

    const promise = sendFirstTurnWhenReady(
      rt(),
      pane,
      "do the thing",
      "$ opencode",
      { splashMarker: "Ask anything" },
    );

    await vi.advanceTimersByTimeAsync(6000);
    const result = await promise;

    expect(result.delivered).toBe(true);
  });
});

// ─── confirmedSendToPane (#448 follow-up send hardening) ─────────────────────

describe("confirmedSendToPane — follow-up crew send (#448)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Core contract: same as first-turn — paste once, separate Enter, no bundled CR.
  it("pastes the message once and submits with a separate Enter — never via send+Enter", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");           // preSendScreen capture
      if (n <= 3) return DRAFT_BOX;          // settle: paste landed
      return EMPTY_BOX;                       // post-Enter: submitted
    });

    const promise = confirmedSendToPane(rt(), pane, "follow-up message");
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(pasteToPane).toHaveBeenCalledWith(pane, "follow-up message");
    expect(sendKeyToPane).toHaveBeenCalledWith(pane, "Enter");
    // cmux 0.65 (B2): only crew answer may bypass the dialog guard.
    for (const c of [...pasteToPane.mock.calls, ...sendKeyToPane.mock.calls]) expect(c[2]?.force).toBeFalsy();
  });

  // #916: the runtime's native input state short-circuits the screen-scrape
  // pre-check. dialog/draft → no pane mutation; anything else → today's path.
  describe("native inputState (#916)", () => {
    const withState = (inputState: () => Promise<unknown>) => ({ ...rt(), inputState } as unknown as Parameters<typeof confirmedSendToPane>[0]);

    it("dialog → blockedByModal without touching the pane", async () => {
      readPaneScreen.mockResolvedValue(EMPTY_BOX); // screen alone would NOT flag a modal
      const r = await confirmedSendToPane(withState(async () => "dialog"), pane, "hi");
      expect(r).toEqual({ delivered: false, blockedByModal: true });
      expect(pasteToPane).not.toHaveBeenCalled();
      expect(sendKeyToPane).not.toHaveBeenCalled();
    });

    it("draft → not delivered, pane untouched", async () => {
      readPaneScreen.mockResolvedValue(EMPTY_BOX);
      const r = await confirmedSendToPane(withState(async () => "draft"), pane, "hi");
      expect(r).toEqual({ delivered: false });
      expect(pasteToPane).not.toHaveBeenCalled();
      expect(sendKeyToPane).not.toHaveBeenCalled();
    });

    it.each([
      ["empty", async () => "empty"],
      ["unknown", async () => "unknown"],
      ["undefined", async () => undefined],
      ["throw", async () => { throw new Error("rpc"); }],
    ])("%s → today's path (paste + Enter)", async (_n, inputState) => {
      let n = 0;
      readPaneScreen.mockImplementation(async () => {
        n++;
        if (n === 1) return box("");
        if (n <= 3) return DRAFT_BOX;
        return EMPTY_BOX;
      });
      const promise = confirmedSendToPane(withState(inputState), pane, "hi");
      await vi.advanceTimersByTimeAsync(3000);
      expect((await promise).delivered).toBe(true);
      expect(pasteToPane).toHaveBeenCalledTimes(1);
    });
  });

  // #448 regression: when the first Enter is absorbed (box still holds draft),
  // re-issue ONLY Enter — never re-paste the message.
  it("re-issues ONLY Enter when the first submit is stranded — never re-pastes", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");           // preSendScreen
      if (n <= 3) return DRAFT_BOX;          // settle
      if (n === 4) return DRAFT_BOX;         // post-Enter#1: stranded
      if (n <= 6) return DRAFT_BOX;          // re-settle
      return EMPTY_BOX;                       // post-Enter#2: submitted
    });

    const promise = confirmedSendToPane(rt(), pane, "big message");
    await vi.advanceTimersByTimeAsync(5000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(sendKeyToPane).toHaveBeenCalledTimes(2);
    expect(sendKeyToPane).toHaveBeenCalledWith(pane, "Enter");
  });

  // Short sends must not block waiting for the settle window. For short content CC
  // renders the text directly in the box (no [Pasted text] placeholder), so settle
  // sees actual content and sawDraft is set; empty box after Enter = submitted.
  it("submits a short message on the first confirmation check", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");         // preSendScreen: idle box
      if (n <= 3) return box("hi");        // settle: short text rendered immediately (no placeholder)
      return EMPTY_BOX;                    // post-Enter: submitted
    });

    const promise = confirmedSendToPane(rt(), pane, "hi");
    await vi.advanceTimersByTimeAsync(2000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(sendKeyToPane).toHaveBeenCalledTimes(1);
  });
});

// ─── #516: modal-aware crew send ──────────────────────────────────────────────
// The delivery-path guard (sendToSurface, #484) already refuses to keystroke
// into an open AskUserQuestion/permission SELECTION MODAL. confirmedSendToPane
// — the primitive behind captain `crew send` — has no equivalent guard: it
// pastes the captain's message and unconditionally fires Enter, which the
// modal reads as "confirm the highlighted (Recommended) option". The captain's
// message is dropped with no error, and the crew commits to the wrong choice
// (#516 production incidents on friendslop-factory).
const MODAL_SCREEN = `…transcript…
${HR}
 ☐ Color

Which color do you prefer?

❯ 1. Red
     Red
  2. Blue
     Blue
  3. Green
     Green
  4. Type something.
${HR}
  5. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel`;

describe("confirmedSendToPane — modal-aware crew send (#516)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never keystrokes into an open AskUserQuestion modal — fails loudly instead of confirming the default", async () => {
    readPaneScreen.mockResolvedValue(MODAL_SCREEN);

    const promise = confirmedSendToPane(rt(), pane, "pick option 2");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await promise;

    // The modal's highlighted default must never be auto-confirmed by our Enter.
    expect(sendKeyToPane).not.toHaveBeenCalled();
    // The message must never be typed into the picker either.
    expect(pasteToPane).not.toHaveBeenCalled();
    // Non-delivery must be distinguishable from an ordinary retry-exhausted
    // failure so the caller can warn the captain LOUDLY (not the generic
    // "use crew send to re-send" message).
    expect(result).toEqual({ delivered: false, blockedByModal: true });
  });
});

// #516 review follow-up: runCrewSend needs a side-effect-free precheck it can
// run BEFORE its daemon-state emit block, so a modal-blocked send never flips
// task state either. paneHasOpenModal is that precheck — a single read, no
// pane touch — reusing the same hasModalOptionList detection as the guard above.
// #1223: Claude Code 2.1.337 draws a rule between "4. Type something." and
// "5. Chat about this", and the session-named input-box rule under the footer
// (captured live from a dev-daemon crew). The last two rules then bound only
// "5. Chat about this", and crew answer could not see options 1-4.
const MODAL_SCREEN_NAMED = `…transcript…
${HR}
 ☐ Colour

Which colour should the banner use?

❯ 1. Red
     Use red for the banner.
  2. Blue
     Use blue for the banner.
  3. Green
     Use green for the banner.
  4. Type something.
${HR}
  5. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
${"─".repeat(40)} squadrant-crew-devtest-probe ─`;

describe("readModalOptions (#1223)", () => {
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const read = (screen: string) => readModalOptions({ readPaneScreen: vi.fn().mockResolvedValue(screen) }, pane);

  it("reads every option when the footer sits under a session-named rule", async () => {
    const modal = await read(MODAL_SCREEN_NAMED);
    expect(modal?.axis).toBe("vertical");
    expect(modal?.options.map((o) => `${o.index}. ${o.label}`)).toEqual([
      "1. Red", "2. Blue", "3. Green", "4. Type something.", "5. Chat about this",
    ]);
    expect(modal?.options.find((o) => o.highlighted)?.index).toBe(1);
  });

  it("keeps the older frame (no rule under the footer) unchanged", async () => {
    const modal = await read(MODAL_SCREEN);
    expect(modal?.options.map((o) => o.index)).toEqual([1, 2, 3, 4]);
  });

  it("does not pull a numbered list from the transcript above the modal", async () => {
    const screen = MODAL_SCREEN_NAMED.replace("…transcript…", `${HR}\n  1. step one\n  2. step two\n`);
    const modal = await read(screen);
    expect(modal?.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("paneHasOpenModal (#516)", () => {
  it("returns true when the pane shows an open selection modal", async () => {
    const readPaneScreen = vi.fn().mockResolvedValue(MODAL_SCREEN);
    const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
    await expect(paneHasOpenModal({ readPaneScreen }, pane)).resolves.toBe(true);
  });

  it("returns false for an ordinary idle pane", async () => {
    const readPaneScreen = vi.fn().mockResolvedValue(EMPTY_BOX);
    const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
    await expect(paneHasOpenModal({ readPaneScreen }, pane)).resolves.toBe(false);
  });
});

// ─── #455: large-paste race — empty box before paste renders ─────────────────

describe("sendFirstTurnWhenReady — large paste race (#455)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // #455 core regression: for a large paste the [Pasted text] placeholder may not
  // have rendered by the time settleInputBox first polls — the box appears stable-
  // empty. The pre-fix code treats that as "submitted" and returns; the paste then
  // lands in an unsubmitted state (strand). The fix: only accept empty-box-means-
  // submitted after the draft was observed non-empty at least once.
  it("does not declare submitted on leading empties before paste renders (#455 race)", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 3) return EMPTY_BOX;  // stability polls + preSend snapshot
      if (n <= 5) return EMPTY_BOX;  // settle: paste NOT rendered yet (stable-empty bug)
      if (n === 6) return EMPTY_BOX; // post-Enter#1: still empty (paste in flight)
      if (n <= 9) return DRAFT_BOX;  // paste finally renders during retry settle
      return EMPTY_BOX;              // post-Enter#2: box empty → actually submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "very large task", "$ launch");
    await vi.advanceTimersByTimeAsync(8000);
    await promise;

    // Must NOT have returned on the leading empty reads before paste rendered.
    // Paste issued exactly once; Enter issued at least twice (initial no-op + retry).
    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(sendKeyToPane.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(sendToPane).not.toHaveBeenCalled();
  });

  // When the paste NEVER renders (e.g. paste-buffer loss), the function re-pastes
  // once in the first path, then falls back to confirmedSendToPane which also
  // re-pastes once — total 4 paste calls when the box never populates (#466).
  it("re-pastes in first path then falls back to confirmedSendToPane when paste never renders (#455/#466)", async () => {
    readPaneScreen.mockResolvedValue(EMPTY_BOX);

    const promise = sendFirstTurnWhenReady(rt(), pane, "very large task", "$ launch");
    await vi.advanceTimersByTimeAsync(18000); // first path (~7s) + confirmedSendToPane fallback (~5s)
    await promise;

    // First path: 1 initial paste + 1 repaste when sawDraft stays false.
    // confirmedSendToPane fallback: 1 initial paste + 1 repaste = 4 total.
    expect(pasteToPane.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(pasteToPane).toHaveBeenCalledWith(pane, "very large task");
    expect(sendToPane).not.toHaveBeenCalled();
  });
});

// ─── #745: double-prompt — re-paste after the turn already landed ─────────────
// Live regression (0.19.3, 2026-09-03): every claude crew spawned today had its
// first turn submitted TWICE. Under a cold CC boot the paste is accepted and
// submitted before settleInputBox ever observes the [Pasted text] draft, so
// sawDraft stays false while the box is legitimately empty. The #455 rule
// ("paste never rendered → re-paste once") then fires and re-submits the whole
// first turn. The distinguishing evidence is the SCREEN: a paste that never
// landed leaves the pane exactly as it was pre-send; a paste that landed and was
// submitted has moved the transcript. Never re-paste onto a screen that moved.

describe("first-turn delivery — never re-paste onto a moved screen (#745)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  // Box empty (submitted), but the transcript above it now holds the prompt —
  // i.e. the screen has MOVED since the pre-send snapshot.
  const SUBMITTED = `…transcript…\n> the whole task\n${HR}\n❯ \n${HR}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("confirmedSendToPane: does not re-paste when the box is empty but the screen moved", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 3) return EMPTY_BOX;  // preSend snapshot + settle: draft never observed
      return SUBMITTED;              // post-Enter: prompt landed, box empty again
    });

    const promise = confirmedSendToPane(rt(), pane, "the whole task");
    await vi.advanceTimersByTimeAsync(20000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1);
  });

  it("sendFirstTurnWhenReady: does not re-paste or fall back after the turn already landed", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 5) return EMPTY_BOX;  // readiness polls + preSend + settle (no draft seen)
      return SUBMITTED;              // post-Enter: prompt landed, box empty again
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "the whole task", "$ launch");
    await vi.advanceTimersByTimeAsync(30000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1);
  });
});

// ─── #466: boot-gate requires parseable input box ─────────────────────────────

describe("sendFirstTurnWhenReady — boot gate requires parseable box (#466)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  // A stable screen with NO HR-bounded box — e.g. the claude-mem boot banner.
  const BANNER_ONLY = "=== claude-mem: loading memories ===\n(0 memories loaded)";

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  // Core regression fix: the boot gate must NOT declare ready when the screen is
  // stable but has no HR-bounded input box. Under load the claude-mem banner
  // stabilises before the CC input box renders, causing paste into the wrong spot.
  // After the box appears the paste renders immediately and confirms delivery.
  it("does not paste while screen is stable but has no parseable input box", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 4) return BANNER_ONLY;   // banner stable, no box — must NOT trigger paste
      if (n <= 6) return EMPTY_BOX;     // CC box appeared, stabilises → triggers readiness
      if (n <= 8) return DRAFT_BOX;     // paste renders in box during settle
      return EMPTY_BOX;                 // box empties after Enter → submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "task text", "$ launch");
    await vi.advanceTimersByTimeAsync(10000);
    await promise;

    // Paste must only happen AFTER the input box appeared — never during banner.
    // Exactly one paste: the box was ready when we pasted, draft rendered, submitted.
    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(pasteToPane).toHaveBeenCalledWith(pane, "task text");
  });

  // When the box appears, delivery succeeds normally.
  it("returns { delivered: true } once the box appears and submission is confirmed", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 3) return BANNER_ONLY;   // banner stable, no box yet
      if (n <= 5) return EMPTY_BOX;     // box appeared + stability poll
      if (n <= 7) return DRAFT_BOX;     // paste settled in box
      return EMPTY_BOX;                 // box emptied after Enter → submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "task text", "$ launch");
    await vi.advanceTimersByTimeAsync(10000);
    const result = await promise;

    expect(result).toEqual({ delivered: true });
    expect(pasteToPane).toHaveBeenCalledTimes(1);
  });
});

// ─── #466: delivery status + self-heal fallback ───────────────────────────────

describe("sendFirstTurnWhenReady — delivery status and self-heal (#466)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  // Happy path: normal delivery returns { delivered: true }.
  it("returns { delivered: true } on normal paste-then-submit delivery", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 3) return EMPTY_BOX;  // readiness + preSend
      if (n <= 5) return DRAFT_BOX;  // settle: paste rendered
      return EMPTY_BOX;              // post-Enter: submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "do the thing", "$ launch");
    await vi.advanceTimersByTimeAsync(6000);
    const result = await promise;

    expect(result).toEqual({ delivered: true });
  });

  // Self-heal: paste path exhausts (sawDraft=false → box never populated), but the
  // confirmedSendToPane fallback succeeds. The outcome is { delivered: true }.
  // This is the key #466 scenario: paste went into a not-yet-ready box (no HR),
  // but by fallback time the box has settled and accepts the task.
  it("returns { delivered: true } when fallback confirmedSendToPane succeeds (#466 self-heal)", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      // Boot: stable box from the start
      if (n <= 2) return EMPTY_BOX;
      // preSend + first paste attempt: paste never renders (race — box not ready)
      if (n <= 10) return EMPTY_BOX;
      // Fallback (confirmedSendToPane): box now ready, paste renders, then empties
      if (n <= 12) return DRAFT_BOX;  // fallback settle: paste rendered
      return EMPTY_BOX;               // fallback confirm: submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "do the thing", "$ launch");
    await vi.advanceTimersByTimeAsync(18000);
    const result = await promise;

    expect(result).toEqual({ delivered: true });
    // At least 2 pastes: one in the first path (which failed), one in the fallback
    expect(pasteToPane.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  // Hard drop: paste path exhausts with sawDraft=false, AND the fallback also
  // fails (box never populates). Returns { delivered: false }.
  it("returns { delivered: false } when both paste path and fallback fail (#466 hard drop)", async () => {
    readPaneScreen.mockResolvedValue(EMPTY_BOX);

    const promise = sendFirstTurnWhenReady(rt(), pane, "do the thing", "$ launch");
    await vi.advanceTimersByTimeAsync(18000);
    const result = await promise;

    expect(result).toEqual({ delivered: false });
  });
});

// ─── #466: confirmedSendToPane delivery status ────────────────────────────────

describe("confirmedSendToPane — delivery status (#466)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("returns { delivered: true } when box empties after draft seen", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");     // preSendScreen
      if (n <= 3) return DRAFT_BOX;   // settle: paste rendered
      return EMPTY_BOX;               // post-Enter: submitted
    });

    const promise = confirmedSendToPane(rt(), pane, "message");
    await vi.advanceTimersByTimeAsync(3000);
    const result = await promise;

    expect(result).toEqual({ delivered: true });
  });

  it("returns { delivered: false } when retry exhausts without confirmation", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");   // preSendScreen
      return EMPTY_BOX;              // paste never renders, box stays empty
    });

    const promise = confirmedSendToPane(rt(), pane, "message");
    await vi.advanceTimersByTimeAsync(8000);
    const result = await promise;

    expect(result).toEqual({ delivered: false });
  });
});

describe("confirmedSendToPane — large paste race (#455)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Same race as sendFirstTurnWhenReady: settle sees stable-empty, Enter fires into
  // empty box (no-op), retry-check sees empty → pre-fix BUG declares submitted.
  it("does not declare submitted on leading empties before paste renders (#455 race)", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");   // preSendScreen
      if (n <= 3) return EMPTY_BOX;  // settle: paste not rendered yet
      if (n === 4) return EMPTY_BOX; // post-Enter#1: still empty
      if (n <= 7) return DRAFT_BOX;  // paste renders during retry settle
      return EMPTY_BOX;              // post-Enter#2: submitted
    });

    const promise = confirmedSendToPane(rt(), pane, "big follow-up");
    await vi.advanceTimersByTimeAsync(6000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(1);
    expect(sendKeyToPane.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  // Exactly ONE submit detected: the moment the box empties AFTER the draft was seen.
  it("submits exactly once — no double-submit after seeing non-empty then empty", async () => {
    let returned = false;
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");   // preSendScreen
      if (n <= 3) return EMPTY_BOX;  // settle: paste not rendered
      if (n === 4) return EMPTY_BOX; // post-Enter#1: empty (no-op)
      if (n <= 7) return DRAFT_BOX;  // paste renders during retry settle
      return EMPTY_BOX;              // post-Enter#2: submitted
    });

    const promise = confirmedSendToPane(rt(), pane, "big follow-up");
    promise.then(() => { returned = true; });
    await vi.advanceTimersByTimeAsync(6000);
    await promise;

    // Function returned exactly once (no double-submit loop).
    expect(returned).toBe(true);
    expect(pasteToPane).toHaveBeenCalledTimes(1);
  });

  // When paste never renders: re-paste once rather than silently returning on an
  // empty box that was never populated.
  it("re-pastes once when paste never renders (never-populated box)", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return box("");  // preSendScreen
      return EMPTY_BOX;             // everything else: paste never appears
    });

    const promise = confirmedSendToPane(rt(), pane, "big follow-up");
    await vi.advanceTimersByTimeAsync(6000);
    await promise;

    expect(pasteToPane).toHaveBeenCalledTimes(2);
    expect(pasteToPane).toHaveBeenCalledWith(pane, "big follow-up");
  });
});

// ─── #466-single DEFECT 2: boot gate must reject HR-bounded banner (no ❯ prompt) ──

describe("sendFirstTurnWhenReady — boot gate rejects HR banner without ❯ (#466-single defect 2)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  // The claude-mem banner that triggers the bug: has two HR lines but NO ❯ prompt
  // between them. parseDraftFromScreen returns "" (≠ null) → old code treated this
  // as "box present", boot gate fired, paste went into the banner and was lost.
  // hasCCInputBox (new gate) requires a ❯ inside the box → correctly defers.
  const HR = "─".repeat(60);
  const BANNER_WITH_HR = `${HR}\nclaude-mem: initializing\nLoaded 42 memories\n${HR}`;
  const EMPTY_BOX_LOCAL = `…transcript…\n${HR}\n❯ \n${HR}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;
  const DRAFT_BOX_LOCAL = `…transcript…\n${HR}\n❯ [Pasted text #1]\n${HR}\n   Model: Sonnet 4.6`;

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  // Core regression: paste must NOT fire while the HR banner (no ❯) is stable.
  // We track which readPaneScreen call# triggered the first paste — it must be
  // AFTER the banner period (n<=4). Before the fix the first paste fires at n=3
  // (preSend captured during BANNER), which fails the > 4 assertion.
  it("first paste fires AFTER banner period, not during HR banner stabilisation (#466-single defect 2)", async () => {
    let firstPasteN = -1;
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 4) return BANNER_WITH_HR;   // n=1..4: banner stable, no ❯
      if (n <= 9) return EMPTY_BOX_LOCAL;  // n=5..9: CC box (has ❯) appears and stays
      if (n <= 11) return DRAFT_BOX_LOCAL; // n=10..11: paste rendered
      return EMPTY_BOX_LOCAL;              // n>=12: submitted
    });
    pasteToPane.mockImplementation(() => {
      if (firstPasteN < 0) firstPasteN = n;
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "task text", "$ launch");
    await vi.advanceTimersByTimeAsync(15000);
    await promise;

    // BEFORE fix: firstPasteN = 3 (paste during banner at n=3, ≤ 4) → fails
    // AFTER fix:  firstPasteN = 7 (paste deferred to n=7, CC box stable) → passes
    expect(firstPasteN).toBeGreaterThan(4);
    expect(sendToPane).not.toHaveBeenCalled();
  });

  it("returns { delivered: true } when paste deferred until CC box is stable (#466-single defect 2)", async () => {
    let firstPasteN = -1;
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 4) return BANNER_WITH_HR;
      if (n <= 9) return EMPTY_BOX_LOCAL;
      if (n <= 11) return DRAFT_BOX_LOCAL;
      return EMPTY_BOX_LOCAL;
    });
    pasteToPane.mockImplementation(() => {
      if (firstPasteN < 0) firstPasteN = n;
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "task text", "$ launch");
    await vi.advanceTimersByTimeAsync(15000);
    const result = await promise;

    expect(result).toEqual({ delivered: true });
    expect(firstPasteN).toBeGreaterThan(4);
  });
});

// ─── #466-single DEFECT 3: screen-changed must not declare delivery without sawDraft ─

describe("sendFirstTurnWhenReady — screen change without sawDraft is NOT delivery (#466-single defect 3)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  // Defect 3 scenario: paste is issued into the ready box, the box becomes
  // non-parseable (CC TUI transitions mid-boot), and the screen changes — but the
  // draft was never seen. The old code returned { delivered: true } on the screen-
  // changed branch without requiring sawDraft. After the fix, it must return false.
  it("returns { delivered: false } when screen changes but paste never rendered in box (#466-single defect 3)", async () => {
    const NON_PARSEABLE = "CC transitioning — no HR box visible";
    const HR = "─".repeat(60);
    const EMPTY_BOX_LOCAL = `…transcript…\n${HR}\n❯ \n${HR}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 2) return EMPTY_BOX_LOCAL;  // readiness: stable CC box
      if (n === 3) return EMPTY_BOX_LOCAL; // preSend snapshot
      return NON_PARSEABLE;                 // post-paste: non-parseable, screen changed (boot transition)
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "big task", "$ launch");
    await vi.advanceTimersByTimeAsync(25000);
    const result = await promise;

    // Screen changed but draft never rendered — NOT a delivery confirmation.
    expect(result).toEqual({ delivered: false });
    expect(sendToPane).not.toHaveBeenCalled();
  });
});

// ─── #466 RESIDUAL: gate on CC-initialized (not just ❯ box) + realistic budget ──
// The prod repro (ci-indexer-38): the ❯ input box renders during cold-init while
// claude-mem's MCP server is still loading — a window where keystrokes are silently
// dropped (#235/#292). The old gate (hasCCInputBox = just a ❯ between two HRs)
// declares "ready" in that window and pastes into a box that drops the keystrokes,
// so the first turn never lands (firstTurnConfirmedAt was stamped 60s later, on the
// operator's manual `crew send`). The captain startup path already solved this by
// gating on CC_INITIALIZED_RE (Ctx Used / ⏵⏵ / for shortcuts / accept edits) via
// classifyStartupSurface. The crew first-turn path must adopt the same contract.

describe("sendFirstTurnWhenReady — gate requires CC initialized, not just ❯ box (#466 residual)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let sendToPane: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, sendToPane, pasteToPane, sendKeyToPane });

  const HR2 = "─".repeat(60);
  // ❯ box present but CC NOT initialized — no Ctx Used / ⏵⏵ / shortcuts / accept-edits.
  // This is the cold-init window (claude-mem MCP loading) where keystrokes are dropped.
  const COLD_BOX = `…booting…\n${HR2}\n❯ \n${HR2}`;
  // CC fully initialized: the persistent bottom status block is present.
  const READY_BOX = `…transcript…\n${HR2}\n❯ \n${HR2}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;
  const DRAFT_READY = `…transcript…\n${HR2}\n❯ [Pasted text #1]\n${HR2}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    sendToPane = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  // Core root-cause regression: paste must NOT fire while the ❯ box is up but CC
  // has not yet rendered its initialized status block (keystrokes are dropped here).
  it("does not paste while the ❯ box is up but CC is not yet initialized (cold-init drop window)", async () => {
    let firstPasteN = -1;
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 6) return COLD_BOX;     // ❯ visible but NOT initialized — keystrokes dropped
      if (n <= 9) return READY_BOX;    // CC initialized (Ctx Used) — input accepted
      if (n <= 11) return DRAFT_READY; // paste rendered in box
      return READY_BOX;                // box empties after Enter → submitted
    });
    pasteToPane.mockImplementation(() => { if (firstPasteN < 0) firstPasteN = n; });

    const promise = sendFirstTurnWhenReady(rt(), pane, "task text", "$ launch");
    await vi.advanceTimersByTimeAsync(20000);
    const result = await promise;

    // BEFORE fix: firstPasteN = 3 (pasted into the cold box) → fails ( ≤ 6 ).
    // AFTER fix:  paste deferred until CC initialized (firstPasteN > 6).
    expect(firstPasteN).toBeGreaterThan(6);
    expect(result).toEqual({ delivered: true });
    expect(sendToPane).not.toHaveBeenCalled();
  });

  // Realistic budget: a slow boot under load reaches the initialized state only
  // after the old 20s/24-poll window. The gated readiness wait must give it time
  // instead of timing out and blind-firing into a still-cold box.
  it("waits past the old 20s window for a slow boot to initialize (realistic budget)", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 28) return COLD_BOX;     // long cold-init (~24s of polls): box up, not initialized
      if (n <= 31) return READY_BOX;    // finally initialized
      if (n <= 33) return DRAFT_READY;  // paste rendered
      return READY_BOX;                 // submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "task text", "$ launch");
    await vi.advanceTimersByTimeAsync(40000);
    const result = await promise;

    // BEFORE fix: 20s budget times out into the cold box → blind fallback → dropped.
    // AFTER fix:  extended budget reaches the initialized box → delivered.
    expect(result).toEqual({ delivered: true });
  });

  // pact-network's ACTUAL case: crews cold-init UNDER LOAD, so CC can take 30–60s to
  // become input-ready (captains boot unloaded in 5–15s — captain parity is too short
  // here). CC initializes at ~60s of polls. The readiness wait must reach it BEFORE
  // the confirmedSendToPane fallback blind-fires into a still-cold box. The strong
  // CC-initialized gate makes a long budget safe: it only waits as long as CC actually
  // needs, and a crashed/never-ready CC still caps out at the budget.
  it("delivers when a slow-under-load crew becomes CC-initialized at ~60s (#466 pact-network case)", async () => {
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n <= 78) return COLD_BOX;     // ~60s of cold-init under load: box up, NOT initialized
      if (n <= 81) return READY_BOX;    // CC finally initialized (Ctx Used) → readiness + preSend
      if (n <= 83) return DRAFT_READY;  // paste rendered in box
      return READY_BOX;                 // box empties after Enter → submitted
    });

    const promise = sendFirstTurnWhenReady(rt(), pane, "task text", "$ launch");
    await vi.advanceTimersByTimeAsync(95000);
    const result = await promise;

    // BEFORE fix: 30s budget times out at ~poll 38 → confirmedSendToPane fires while
    //             CC is still cold → keystrokes dropped → delivered:false.
    // AFTER fix:  90s budget reaches the initialized box at ~poll 80 → delivered.
    expect(result).toEqual({ delivered: true });
  });
});

describe("confirmedSendToPane — screen change without sawDraft is NOT delivery (#466-single defect 3)", () => {
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rt = () => ({ readPaneScreen, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    readPaneScreen = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("returns { delivered: false } when paste never rendered but screen changed (#466-single defect 3)", async () => {
    const HR = "─".repeat(60);
    const IDLE_BOX = `…transcript…\n${HR}\n❯ \n${HR}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;
    const NON_PARSEABLE = "CC transitioning — no HR box visible";
    let n = 0;
    readPaneScreen.mockImplementation(async () => {
      n++;
      if (n === 1) return IDLE_BOX;   // preSendScreen
      return NON_PARSEABLE;            // after paste: no box, screen changed — draft never rendered
    });

    const promise = confirmedSendToPane(rt(), pane, "message");
    await vi.advanceTimersByTimeAsync(8000);
    const result = await promise;

    expect(result).toEqual({ delivered: false });
  });
});

// #466 daemon self-heal: resendCrewFirstTurn is the pane-touching primitive the
// daemon's sweep-loop resend hook calls. It must find the crew's own pane (not
// blind-send anywhere), RE-CHECK TUI readiness itself (never blind-paste into a
// still-booting box), and only then submit via the same paste-settle-Enter path
// as a manual `crew send`.
describe("resendCrewFirstTurn — #466 daemon self-heal", () => {
  const HR = "─".repeat(60);
  const box = (content: string) =>
    `…transcript…\n${HR}\n❯ ${content}\n${HR}\n   Model: Sonnet 4.6  Ctx Used: 0.0%`;
  const READY_EMPTY_BOX = box(""); // hasCCInputBox ✓ + classifyStartupSurface === "idle"
  const BOOTING_SCREEN = "claude-mem: loading MCP server…\n(no input box yet)";

  const captainPane: WorkspaceRef = { id: "w:captain", name: "p-captain", status: "running" };
  const crewPane: PaneRef = { workspaceId: "w:captain", surfaceId: "s:crew1" };
  const crewTitle = "🔧 p:crew1";

  let status: ReturnType<typeof vi.fn>;
  let listSurfaces: ReturnType<typeof vi.fn>;
  let readPaneScreen: ReturnType<typeof vi.fn>;
  let pasteToPane: ReturnType<typeof vi.fn>;
  let sendKeyToPane: ReturnType<typeof vi.fn>;
  const rt = () => ({ status, listSurfaces, readPaneScreen, pasteToPane, sendKeyToPane });

  beforeEach(() => {
    vi.useFakeTimers();
    status = vi.fn();
    listSurfaces = vi.fn();
    readPaneScreen = vi.fn();
    pasteToPane = vi.fn();
    sendKeyToPane = vi.fn();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("delivers when the crew pane is found and its box is CC-initialized-ready", async () => {
    status.mockResolvedValue(captainPane);
    listSurfaces.mockResolvedValue([{ ...crewPane, title: crewTitle }]);
    // confirmedSendToPane needs to observe the draft rendered before it can
    // confirm submission — simulate paste rendering then the box clearing.
    let readCount = 0;
    readPaneScreen.mockImplementation(async () => {
      readCount++;
      if (readCount === 1) return READY_EMPTY_BOX;              // resendCrewFirstTurn's own readiness check
      if (readCount === 2) return READY_EMPTY_BOX;              // confirmedSendToPane preSendScreen
      if (readCount <= 4) return box("[Pasted text #1]");       // settle: draft rendered
      return READY_EMPTY_BOX;                                    // post-Enter: box empty → submitted
    });

    const promise = resendCrewFirstTurn(rt(), "p-captain", "p", "crew1", "the task");
    await vi.advanceTimersByTimeAsync(8000);
    const result = await promise;

    expect(result).toEqual({ delivered: true });
    expect(pasteToPane).toHaveBeenCalledWith({ ...crewPane, title: crewTitle }, "the task");
  });

  it("returns delivered:false without touching the pane when the captain workspace can't be found", async () => {
    status.mockResolvedValue(null);

    const result = await resendCrewFirstTurn(rt(), "p-captain", "p", "crew1", "the task");

    expect(result).toEqual({ delivered: false });
    expect(pasteToPane).not.toHaveBeenCalled();
    expect(sendKeyToPane).not.toHaveBeenCalled();
  });

  it("returns delivered:false without touching the pane when no surface matches the crew's title", async () => {
    status.mockResolvedValue(captainPane);
    listSurfaces.mockResolvedValue([{ workspaceId: "w:captain", surfaceId: "s:other", title: "🔧 p:someone-else" }]);

    const result = await resendCrewFirstTurn(rt(), "p-captain", "p", "crew1", "the task");

    expect(result).toEqual({ delivered: false });
    expect(pasteToPane).not.toHaveBeenCalled();
  });

  // CRITICAL SAFETY (#466): never blind-send into a still-booting pane. If the
  // re-check finds the box not yet CC-initialized-ready, resendCrewFirstTurn
  // must return delivered:false WITHOUT pasting anything — the daemon retries
  // on a later sweep tick instead.
  it("returns delivered:false without pasting when the pane is still not ready (never blind-sends)", async () => {
    status.mockResolvedValue(captainPane);
    listSurfaces.mockResolvedValue([{ ...crewPane, title: crewTitle }]);
    readPaneScreen.mockResolvedValue(BOOTING_SCREEN);

    const result = await resendCrewFirstTurn(rt(), "p-captain", "p", "crew1", "the task");

    expect(result).toEqual({ delivered: false });
    expect(pasteToPane).not.toHaveBeenCalled();
    expect(sendKeyToPane).not.toHaveBeenCalled();
  });
});

describe("sendFirstTurnWhenReady — agent never started (#892)", () => {
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const SHELL = "$ opencode\nzsh: command not found: opencode\nuser@host repo %";

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  for (const [label, cfg] of [["claude path", undefined], ["opencode splash path", { splashMarker: "Ask anything" }]] as const) {
    it(`${label}: a bare shell is never sent the brief`, async () => {
      const readPaneScreen = vi.fn().mockResolvedValue(SHELL);
      const sendToPane = vi.fn();
      const pasteToPane = vi.fn();
      const sendKeyToPane = vi.fn();
      const p = sendFirstTurnWhenReady(
        { readPaneScreen, sendToPane, pasteToPane, sendKeyToPane }, pane, "the brief", "$ launch", cfg,
      );
      await vi.advanceTimersByTimeAsync(100000);
      await expect(p).resolves.toEqual({ delivered: false, agentNotStarted: true });
      expect(sendToPane).not.toHaveBeenCalled();
      expect(pasteToPane).not.toHaveBeenCalled();
      expect(sendKeyToPane).not.toHaveBeenCalled();
    });
  }
});

// ─── #1098: never type into a pane whose agent is not running ────────────────

describe("confirmedSendToPane — no agent in the pane (#1098)", () => {
  const pane: PaneRef = { workspaceId: "w:1", surfaceId: "s:1" };
  const rule = "─".repeat(40);
  const shapes: Record<string, string> = {
    "bare zsh prompt": "tu@mac squadrant % ",
    "bare zsh after a message ran as a command": "zsh: command not found: 📨\ntu@mac squadrant % ",
    "bare bash prompt": "bash-5.2$ ",
    "blank pane": "",
    // codex draws a bare "›" composer with no rules; the box can't be recognised, so refuse.
    "codex composer (unrecognised)": "  › Ask Codex to do something\n\n  ? for shortcuts",
  };
  const sends = (screen: string) => {
    const readPaneScreen = vi.fn(async () => screen);
    const pasteToPane = vi.fn();
    const sendKeyToPane = vi.fn();
    return { readPaneScreen, pasteToPane, sendKeyToPane };
  };

  it.each(Object.entries(shapes))("%s: refuses with no-agent and types nothing", async (_n, screen) => {
    const rt = sends(screen);
    const r = await confirmedSendToPane(rt, pane, "x $(touch /tmp/PWNED)");
    expect(r).toEqual({ delivered: false, reason: "no-agent" });
    expect(rt.pasteToPane).not.toHaveBeenCalled();
    expect(rt.sendKeyToPane).not.toHaveBeenCalled();
  });

  it("refuses a bare shell even when the native input state says empty", async () => {
    const rt = { ...sends("tu@mac squadrant % "), inputState: vi.fn(async () => "empty" as const) };
    expect(await confirmedSendToPane(rt as never, pane, "hi")).toEqual({ delivered: false, reason: "no-agent" });
    expect(rt.pasteToPane).not.toHaveBeenCalled();
  });

  describe("a live agent box is not refused", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const claudeBox = `${rule}\n❯ \n${rule}\n  ⏵⏵ bypass permissions on`;
    const opencodeBox = "  ┃\n  ┃  Ask anything…\n  ┃  Build · Model · high\n  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n";
    it.each([["claude", claudeBox], ["opencode", opencodeBox]])("%s box: reaches the paste", async (_n, screen) => {
      const rt = sends(screen);
      const p = confirmedSendToPane(rt, pane, "hi");
      await vi.advanceTimersByTimeAsync(20000);
      await p;
      expect(rt.pasteToPane).toHaveBeenCalledWith(pane, "hi");
    });
  });
});

// #1177: forward-only receipt stages, generation fencing, re-offer verdicts, legacy tolerance.
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startupHold, STARTUP_HOLD_MS,
  recordReceipt, foldReceipts, ackReceipt, setGeneration, setCaptainBusy, readGeneration, offerVerdict, compactReceipts,
  extractFramedSeqs, recordCaptainHook, captainBusy, MAX_HANDOFFS, REOFFER_AFTER_MS, BUSY_CAP_MS, type Receipt,
} from "../receipts.js";
import { readUndelivered, writeCursor, appendCaptainMessage } from "../mailbox.js";
import { frameMessage } from "../squadrant-message.js";

const root = () => mkdtempSync(join(tmpdir(), "receipts-"));
const P = "p";

describe("receipt stages only move forward", () => {
  it("a late lower stage never regresses a higher one", async () => {
    const stateRoot = root();
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "handed", gen: "g1", now: 1 });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "acked", gen: "g1", now: 2 });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "handed", gen: "g1", now: 3 }); // stale duplicate
    expect((await foldReceipts(stateRoot, P)).get(1)?.stage).toBe("acked");
  });

  it("expired never overwrites a delivery, and a later ack settles an expired entry (#1218)", async () => {
    const stateRoot = root();
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "handed", now: 1 });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "acked", now: 2 });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "expired", now: 3 });
    expect((await foldReceipts(stateRoot, P)).get(1)?.stage).toBe("acked");
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "handed", now: 1 });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "expired", now: 2 });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "acked", now: 3 });
    expect((await foldReceipts(stateRoot, P)).get(2)?.stage).toBe("acked");
  });
});

describe("#1218: a delivered entry is never recorded expired", () => {
  it("a late ack from the current session settles an entry that expired after MAX_HANDOFFS", async () => {
    const stateRoot = root();
    await setGeneration(stateRoot, P, "g1");
    for (let i = 0; i < MAX_HANDOFFS; i++) await recordReceipt({ stateRoot, project: P, seq: 1, stage: "handed", gen: "g1", now: i });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "expired", now: 10 });
    expect(await ackReceipt({ stateRoot, project: P, seq: 1, gen: "g1", now: 11 })).toBe(true);
    expect((await foldReceipts(stateRoot, P)).get(1)?.stage).toBe("acked");
    expect(await ackReceipt({ stateRoot, project: P, seq: 1, gen: "old", now: 12 })).toBe(false); // the fence still holds
  });
});

describe("a timeout never counts as delivered", () => {
  const handed = (over: Partial<Receipt> = {}): Receipt => ({ seq: 1, stage: "handed", gen: "g1", handedAt: 0, handoffs: 1, ...over });

  it("waits inside the window, re-offers after it", () => {
    expect(offerVerdict(handed(), "g1", REOFFER_AFTER_MS - 1)).toBe("wait");
    expect(offerVerdict(handed(), "g1", REOFFER_AFTER_MS)).toBe("offer");
  });

  it("gives up as expired after MAX_HANDOFFS — never as acked", () => {
    expect(offerVerdict(handed({ handoffs: MAX_HANDOFFS }), "g1", REOFFER_AFTER_MS * 10)).toBe("expire");
  });

  it("never re-offers while the captain is mid-turn (the message waits in its input queue) — fenced or not", () => {
    expect(offerVerdict(handed(), "g1", REOFFER_AFTER_MS * 5, REOFFER_AFTER_MS, true)).toBe("wait");
    // #1209: a handoff that beat the new session's SessionStart carries the old generation but sits in the new session's queue.
    expect(offerVerdict(handed(), "g2", REOFFER_AFTER_MS * 5, REOFFER_AFTER_MS, true)).toBe("wait");
    expect(offerVerdict(handed(), "g2", REOFFER_AFTER_MS * 5, REOFFER_AFTER_MS, false)).toBe("offer");
  });

  it("queued/absent is offered; settled stages are done", () => {
    expect(offerVerdict(undefined, "g1", 0)).toBe("offer");
    expect(offerVerdict(handed({ stage: "acked" }), "g1", 1e12)).toBe("done");
    expect(offerVerdict(handed({ stage: "expired" }), "g1", 1e12)).toBe("done");
  });
});

describe("generation fencing", () => {
  it("an entry handed to the old generation is offered again at once to the new one", () => {
    const r: Receipt = { seq: 1, stage: "handed", gen: "old", handedAt: Date.now(), handoffs: 1 };
    expect(offerVerdict(r, "old", Date.now())).toBe("wait");
    expect(offerVerdict(r, "new", Date.now())).toBe("offer");
  });

  it("setGeneration is idempotent for the same session id and reports a change for a new one", async () => {
    const stateRoot = root();
    expect(await setGeneration(stateRoot, P, "s1")).toBe(true);
    expect(await setGeneration(stateRoot, P, "s1")).toBe(false);
    expect(await setGeneration(stateRoot, P, "s2")).toBe(true);
    expect((await readGeneration(stateRoot, P))?.generation).toBe("s2");
  });

  it("a late ack from the old generation is refused; the new generation's ack lands", async () => {
    const stateRoot = root();
    await setGeneration(stateRoot, P, "s1");
    await recordReceipt({ stateRoot, project: P, seq: 7, stage: "handed", gen: "s1" });
    await setGeneration(stateRoot, P, "s2");
    expect(await ackReceipt({ stateRoot, project: P, seq: 7, gen: "s1" })).toBe(false);
    expect((await foldReceipts(stateRoot, P)).get(7)?.stage).toBe("handed");
    // handed under s1, but the CURRENT session's prompt carried it: it saw it (first-delivery race — the handoff
    // landed before the new session's SessionStart wrote its generation), so its ack lands and nothing is re-offered.
    expect(await ackReceipt({ stateRoot, project: P, seq: 7, gen: "s2" })).toBe(true);
    expect((await foldReceipts(stateRoot, P)).get(7)?.stage).toBe("acked");
  });

  it("busy marks only an existing generation, clears on idle, and a new session starts idle", async () => {
    const stateRoot = root();
    await setCaptainBusy(stateRoot, P, true);
    expect(await readGeneration(stateRoot, P)).toBeNull(); // no session seen → nothing invented
    await setGeneration(stateRoot, P, "s1");
    await setCaptainBusy(stateRoot, P, true, 5000);
    expect((await readGeneration(stateRoot, P))?.busyAt).toBe(5000);
    await setCaptainBusy(stateRoot, P, false);
    expect((await readGeneration(stateRoot, P))?.busyAt).toBeUndefined();
    await setCaptainBusy(stateRoot, P, true, 6000);
    await setGeneration(stateRoot, P, "s2");
    expect((await readGeneration(stateRoot, P))).toMatchObject({ generation: "s2" });
    expect((await readGeneration(stateRoot, P))?.busyAt).toBeUndefined();
  });

  it("an ack that lands before the daemon records handed is kept, and the late handed line cannot undo it (E1)", async () => {
    const stateRoot = root();
    await setGeneration(stateRoot, P, "s1");
    // the hook fires as soon as the typed prompt is submitted; the daemon writes handed only after it confirmed the submit
    expect(await ackReceipt({ stateRoot, project: P, seq: 3, gen: "s1" })).toBe(true);
    await recordReceipt({ stateRoot, project: P, seq: 3, stage: "handed", gen: "s1" });
    const r = (await foldReceipts(stateRoot, P)).get(3);
    expect(r?.stage).toBe("acked");
    expect(offerVerdict(r, "s1", Date.now() + REOFFER_AFTER_MS * 10)).toBe("done");
  });

  it("ack is refused for an entry that is already acked (an expired one is settled by it, #1218)", async () => {
    const stateRoot = root();
    await setGeneration(stateRoot, P, "s1");
    await recordReceipt({ stateRoot, project: P, seq: 3, stage: "acked", gen: "s1" });
    expect(await ackReceipt({ stateRoot, project: P, seq: 3, gen: "s1" })).toBe(false);
    expect((await foldReceipts(stateRoot, P)).get(3)?.stage).toBe("acked");
  });
});

describe("startup hold (#1209): the launch prompt is the captain's first turn", () => {
  const start = (stateRoot: string, source: string, sid = "s1", now = 1000) =>
    recordCaptainHook({ stateRoot, project: P, sub: "session-start", payload: { session_id: sid, source }, now });

  it("a startup or resumed session is held until its first Stop; compact and clear are not", async () => {
    for (const source of ["startup", "resume"]) {
      const stateRoot = root();
      await start(stateRoot, source);
      expect(startupHold(await readGeneration(stateRoot, P), 1000)).toBe("held");
      await recordCaptainHook({ stateRoot, project: P, sub: "prompt-submit", payload: { session_id: "s1", prompt: "go" }, now: 1100 });
      expect(startupHold(await readGeneration(stateRoot, P), 1100)).toBe("held"); // busy does not end it
      await recordCaptainHook({ stateRoot, project: P, sub: "stop", payload: { session_id: "s1" }, now: 1200 });
      expect(startupHold(await readGeneration(stateRoot, P), 1200)).toBe("none");
    }
    for (const source of ["compact", "clear"]) {
      const stateRoot = root();
      await start(stateRoot, source);
      expect(startupHold(await readGeneration(stateRoot, P), 1000)).toBe("none");
    }
  });

  it("the idle prompt and a failed turn also end it; another session's Stop does not", async () => {
    const stateRoot = root();
    await start(stateRoot, "startup");
    await recordCaptainHook({ stateRoot, project: P, sub: "stop", payload: { session_id: "other" }, now: 1100 });
    expect(startupHold(await readGeneration(stateRoot, P), 1100)).toBe("held");
    await recordCaptainHook({ stateRoot, project: P, sub: "stop-failure", payload: { session_id: "s1" }, now: 1200 });
    expect(startupHold(await readGeneration(stateRoot, P), 1200)).toBe("none");
    await start(stateRoot, "startup", "s2", 2000);
    await recordCaptainHook({ stateRoot, project: P, sub: "notification", payload: { session_id: "s2", notification_type: "idle_prompt" }, now: 2100 });
    expect(startupHold(await readGeneration(stateRoot, P), 2100)).toBe("none");
  });

  it("is bounded: past STARTUP_HOLD_MS it reads lapsed, so a first turn that never ends cannot block delivery", async () => {
    const stateRoot = root();
    await start(stateRoot, "startup");
    const g = await readGeneration(stateRoot, P);
    expect(startupHold(g, 1000 + STARTUP_HOLD_MS - 1)).toBe("held");
    expect(startupHold(g, 1000 + STARTUP_HOLD_MS)).toBe("lapsed");
  });

  it("every SessionStart stamps startedAt, a resumed session included; busy marks keep it", async () => {
    const stateRoot = root();
    await start(stateRoot, "resume", "s1", 1000);
    await start(stateRoot, "resume", "s1", 7000);
    await setCaptainBusy(stateRoot, P, true, 7100, "s1");
    expect((await readGeneration(stateRoot, P))?.startedAt).toBe(7000);
  });

  it("a new session replaces the old session's hold", async () => {
    const stateRoot = root();
    await start(stateRoot, "startup", "s1");
    await start(stateRoot, "startup", "s2", 5000);
    const g = await readGeneration(stateRoot, P);
    expect(g?.generation).toBe("s2");
    expect(g?.startupAt).toBe(5000);
  });
});

describe("legacy mailbox data stays readable", () => {
  it("a log with a cursor and no receipts file reads exactly as before", async () => {
    const stateRoot = root();
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });
    const lines = [1, 2, 3].map((seq) => JSON.stringify({ seq, ts: new Date().toISOString(), kind: "captain.message", message: `m${seq}` }));
    writeFileSync(join(stateRoot, "inbox", `${P}.log`), lines.join("\n") + "\n");
    await writeCursor({ stateRoot, project: P, subscriber: "captain", lastAckedSeq: 2 });
    expect((await foldReceipts(stateRoot, P)).size).toBe(0);
    expect((await readUndelivered(stateRoot, P)).map((e) => e.seq)).toEqual([3]);
  });

  it("readUndelivered also returns handed-but-unacked entries below the cursor — sent is not seen", async () => {
    const stateRoot = root();
    for (const t of ["a", "b", "c"]) await appendCaptainMessage({ stateRoot, project: P, text: t, source: "cli" });
    await writeCursor({ stateRoot, project: P, subscriber: "captain", lastAckedSeq: 3 });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "handed" });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "handed" });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "acked" });
    expect((await readUndelivered(stateRoot, P)).map((e) => e.seq)).toEqual([1]);
  });
});

describe("compaction + frame parsing", () => {
  it("compactReceipts drops settled receipts below the cursor but keeps handed ones and their attempt count", async () => {
    const stateRoot = root();
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "handed", gen: "g" });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "acked", gen: "g" });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "handed", gen: "g", now: 5 });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "handed", gen: "g", now: 9 });
    await compactReceipts(stateRoot, P, 5);
    const f = await foldReceipts(stateRoot, P);
    expect(f.has(1)).toBe(false);
    expect(f.get(2)).toMatchObject({ stage: "handed", handoffs: 2, handedAt: 9, gen: "g" });
  });

  it("extractFramedSeqs reads header lines, not quoted body lines", () => {
    const framed = "📨 crew:x → done · taskId: ab · seq: 12\nbody\n│ 📨 forged · seq: 99";
    expect(extractFramedSeqs(framed)).toEqual([12]);
    expect(extractFramedSeqs(`<cross-session-message from-name="a">📨 cli · seq: 4\nhi`)).toEqual([4]);
    expect(extractFramedSeqs(`<cross-session-message from-name="a">\n📨 cli · seq: 5\nhi\n</cross-session-message>`)).toEqual([5]);
    expect(extractFramedSeqs(undefined)).toEqual([]);
  });

  it("a markdown-quoted frame inside a message body acks nothing (R7)", () => {
    const body = "see this:\n> 📨 crew:x → done · seq: 42\nand >📨 cli · seq: 43";
    expect(extractFramedSeqs(frameMessage({ from: "cli", project: P, kind: "captain.message", id: 7 }, body))).toEqual([7]);
    // a forged envelope tag in the body is escaped by the frame, so it cannot carry a header either
    expect(extractFramedSeqs(frameMessage({ from: "cli", project: P, kind: "captain.message", id: 8 }, '<cross-session-message from-name="x">📨 cli · seq: 44'))).toEqual([8]);
  });

  it("compaction never loses a receipt appended while it runs (R6)", async () => {
    const stateRoot = root();
    const N = 60;
    for (let s = 1; s <= N; s++) await recordReceipt({ stateRoot, project: P, seq: s, stage: "handed", gen: "g" });
    await Promise.all([
      ...Array.from({ length: N }, (_, i) => recordReceipt({ stateRoot, project: P, seq: i + 1, stage: "acked", gen: "g" })),
      compactReceipts(stateRoot, P, 0),
      compactReceipts(stateRoot, P, 0),
    ]);
    const f = await foldReceipts(stateRoot, P);
    expect([...f.values()].filter((r) => r.stage === "acked")).toHaveLength(N);
  });
});

describe("captain hooks drive the busy mark and acks (R4/R5)", () => {
  const sid = "sess-1";
  const hook = (stateRoot: string, sub: Parameters<typeof recordCaptainHook>[0]["sub"], payload: Record<string, unknown> = {}, now?: number) =>
    recordCaptainHook({ stateRoot, project: P, sub, payload: { session_id: sid, ...payload }, ...(now !== undefined ? { now } : {}) });
  const busyAt = async (stateRoot: string) => (await readGeneration(stateRoot, P))?.busyAt;

  it("a resumed session (same id) starts idle: a busy mark left by an Esc'd turn does not survive SessionStart", async () => {
    const stateRoot = root();
    await hook(stateRoot, "session-start");
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, 1000);
    expect(await busyAt(stateRoot)).toBe(1000);
    // Esc: no Stop fires. Then `claude --resume` with the same session id.
    await hook(stateRoot, "session-start", { source: "resume" });
    expect(await busyAt(stateRoot)).toBeUndefined();
  });

  it("a fork's or subagent's own hook events (agent_id) never move the captain's busy mark, acks or prompt mark (#1196)", async () => {
    const stateRoot = root();
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, 1000);
    for (const sub of ["stop", "stop-failure", "prompt-submit", "notification", "session-start"] as const) {
      await hook(stateRoot, sub, { agent_id: "fork1", notification_type: "idle_prompt", prompt: "x", tool_name: "AskUserQuestion", source: "startup" }, 2000);
      const g = await readGeneration(stateRoot, P);
      expect(g?.busyAt, sub).toBe(1000);
      expect(g?.promptAt, sub).toBeUndefined();
    }
    // PreToolUse keeps refreshing busy but never opens the prompt mark.
    await hook(stateRoot, "pre-tool-use", { agent_id: "fork1", tool_name: "AskUserQuestion" }, 3000);
    const g = await readGeneration(stateRoot, P);
    expect(g?.busyAt).toBe(3000);
    expect(g?.promptAt).toBeUndefined();
  });

  it("a subagent's permission dialog still opens the captain's prompt mark: it shows on the captain's screen (#1218, #1196)", async () => {
    const stateRoot = root();
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, 1000);
    await hook(stateRoot, "permission-request", { agent_id: "sub1", tool_name: "Bash" }, 2000);
    const g = await readGeneration(stateRoot, P);
    expect(g?.busyAt).toBe(2000);
    expect(g?.promptAt).toBe(2000);
  });

  it("an empty or non-string agent_id is the main session, as decideSubagentCrewSignal reads it (#1196)", async () => {
    const stateRoot = root();
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, 1000);
    await hook(stateRoot, "stop", { agent_id: "" }, 2000);
    expect((await readGeneration(stateRoot, P))?.busyAt).toBeUndefined();
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, 3000);
    await hook(stateRoot, "pre-tool-use", { agent_id: 7, tool_name: "AskUserQuestion" }, 4000);
    expect((await readGeneration(stateRoot, P))?.promptAt).toBe(4000);
  });

  it("the idle-prompt notification clears a stuck busy mark; other notifications do not", async () => {
    const stateRoot = root();
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, 1000);
    await hook(stateRoot, "notification", { notification_type: "permission_prompt" });
    expect(await busyAt(stateRoot)).toBe(1000);
    await hook(stateRoot, "notification", { notification_type: "idle_prompt" });
    expect(await busyAt(stateRoot)).toBeUndefined();
  });

  it("every tool call refreshes the mark, so a turn longer than the cap still reads busy", async () => {
    const stateRoot = root();
    const t0 = 1_000_000;
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, t0);
    await hook(stateRoot, "pre-tool-use", { tool_name: "Bash" }, t0 + 29 * 60_000);
    const now = t0 + 35 * 60_000;
    const b = await busyAt(stateRoot);
    expect(b !== undefined && now - b < BUSY_CAP_MS).toBe(true);
  });

  it("another session's hooks (a child claude, an old session) never touch the captain's busy mark", async () => {
    const stateRoot = root();
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, 1000);
    await recordCaptainHook({ stateRoot, project: P, sub: "stop", payload: { session_id: "child" } });
    expect(await busyAt(stateRoot)).toBe(1000);
  });

  it("Stop acks the frames the turn received mid-turn (queued_command attachments fire no UserPromptSubmit)", async () => {
    const stateRoot = root();
    await hook(stateRoot, "prompt-submit", { prompt: "go" });
    await recordReceipt({ stateRoot, project: P, seq: 11, stage: "handed", gen: sid });
    const transcript = join(stateRoot, "t.jsonl");
    const queued = { type: "attachment", attachment: { type: "queued_command", prompt: `<cross-session-message from-name="crew-a">\n📨 crew:a → done · seq: 11\nok\n</cross-session-message>` } };
    const other = { type: "user", message: { content: "📨 cli · seq: 12\nnot a queued delivery" } };
    writeFileSync(transcript, ["{cut", JSON.stringify(other), JSON.stringify(queued)].join("\n") + "\n");
    await hook(stateRoot, "stop", { transcript_path: transcript });
    const f = await foldReceipts(stateRoot, P);
    expect(f.get(11)?.stage).toBe("acked");
    expect(f.has(12)).toBe(false);
    expect(await busyAt(stateRoot)).toBeUndefined();
  });

  it("#1218: an open AskUserQuestion reads busy past the cap until the main session's next tool call; a subagent's does not close it", async () => {
    const stateRoot = root();
    const t0 = 1_000_000;
    await hook(stateRoot, "prompt-submit", { prompt: "go" }, t0);
    await hook(stateRoot, "pre-tool-use", { tool_name: "AskUserQuestion" }, t0 + 1000);
    expect(captainBusy(await readGeneration(stateRoot, P), t0 + 60 * 60_000)).toBe(true);
    await hook(stateRoot, "pre-tool-use", { tool_name: "Bash", agent_id: "sub-1" }, t0 + 2000); // a background subagent
    expect(captainBusy(await readGeneration(stateRoot, P), t0 + 60 * 60_000)).toBe(true);
    await hook(stateRoot, "pre-tool-use", { tool_name: "Bash" }, t0 + 3000); // answered: the turn goes on
    const g = await readGeneration(stateRoot, P);
    expect(g?.promptAt).toBeUndefined();
    expect(captainBusy(g, t0 + 3000 + BUSY_CAP_MS - 1)).toBe(true);
    expect(captainBusy(g, t0 + 3000 + BUSY_CAP_MS)).toBe(false); // the cap is back
  });

  it("#1218: a permission dialog that stays up is an open prompt; Stop, the idle prompt and SessionStart each close it", async () => {
    for (const close of [
      (s: string) => hook(s, "stop"),
      (s: string) => hook(s, "notification", { notification_type: "idle_prompt" }),
      (s: string) => hook(s, "session-start", { source: "resume" }),
    ]) {
      const stateRoot = root();
      await hook(stateRoot, "session-start");
      await hook(stateRoot, "pre-tool-use", { tool_name: "Bash" }, 1000);
      await hook(stateRoot, "permission-request", { tool_name: "Bash" }, 1100);
      expect(captainBusy(await readGeneration(stateRoot, P), 1100 + 5 * BUSY_CAP_MS)).toBe(true);
      await hook(stateRoot, "notification", { notification_type: "permission_prompt" }); // not a close
      expect((await readGeneration(stateRoot, P))?.promptAt).toBe(1100);
      await close(stateRoot);
      const g = await readGeneration(stateRoot, P);
      expect(captainBusy(g, 1200)).toBe(false);
      expect(g?.promptAt).toBeUndefined();
    }
  });

  it("#1218: another session's PermissionRequest never opens the captain's prompt mark", async () => {
    const stateRoot = root();
    await hook(stateRoot, "session-start");
    await recordCaptainHook({ stateRoot, project: P, sub: "permission-request", payload: { session_id: "child" }, now: 1000 });
    expect(await readGeneration(stateRoot, P)).not.toHaveProperty("promptAt");
  });
});

describe("held (#1266)", () => {
  it("is kept through later stages and compaction, and can be acked", async () => {
    const root = mkdtempSync(join(tmpdir(), "rcpt-held-"));
    await recordReceipt({ stateRoot: root, project: "p", seq: 3, stage: "held" });
    expect((await foldReceipts(root, "p")).get(3)).toMatchObject({ stage: "held", held: true, handoffs: 0 });
    expect(await ackReceipt({ stateRoot: root, project: "p", seq: 3, gen: "g" })).toBe(true);
    await compactReceipts(root, "p", 2);
    expect((await foldReceipts(root, "p")).get(3)).toMatchObject({ stage: "acked", held: true });
  });
});

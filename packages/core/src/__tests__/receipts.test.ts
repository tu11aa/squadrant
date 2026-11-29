// #1177: forward-only receipt stages, generation fencing, re-offer verdicts, legacy tolerance.
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  recordReceipt, foldReceipts, ackReceipt, setGeneration, setCaptainBusy, readGeneration, offerVerdict, compactReceipts,
  extractFramedSeqs, MAX_HANDOFFS, REOFFER_AFTER_MS, type Receipt,
} from "../receipts.js";
import { readUndelivered, writeCursor, appendCaptainMessage } from "../mailbox.js";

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

  it("expired never overwrites a delivery, and a delivery never un-expires", async () => {
    const stateRoot = root();
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "handed", now: 1 });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "acked", now: 2 });
    await recordReceipt({ stateRoot, project: P, seq: 1, stage: "expired", now: 3 });
    expect((await foldReceipts(stateRoot, P)).get(1)?.stage).toBe("acked");
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "handed", now: 1 });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "expired", now: 2 });
    await recordReceipt({ stateRoot, project: P, seq: 2, stage: "acked", now: 3 });
    expect((await foldReceipts(stateRoot, P)).get(2)?.stage).toBe("expired");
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

  it("never re-offers while the captain is mid-turn (the message waits in its input queue) — except when fenced", () => {
    expect(offerVerdict(handed(), "g1", REOFFER_AFTER_MS * 5, REOFFER_AFTER_MS, true)).toBe("wait");
    expect(offerVerdict(handed(), "g2", REOFFER_AFTER_MS * 5, REOFFER_AFTER_MS, true)).toBe("offer");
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
    // handed under s1, so even the new generation cannot ack it until it is re-offered under s2
    expect(await ackReceipt({ stateRoot, project: P, seq: 7, gen: "s2" })).toBe(false);
    await recordReceipt({ stateRoot, project: P, seq: 7, stage: "handed", gen: "s2" });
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

  it("ack is refused for an entry that was never handed over", async () => {
    const stateRoot = root();
    await setGeneration(stateRoot, P, "s1");
    expect(await ackReceipt({ stateRoot, project: P, seq: 3, gen: "s1" })).toBe(false);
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
    expect(extractFramedSeqs(undefined)).toEqual([]);
  });
});

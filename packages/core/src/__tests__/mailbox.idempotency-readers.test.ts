// #1177: idempotent sends, and one independent cursor per reader.
import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendCaptainMessage, readNewForReader, commitReaderCursor, readFromCursor } from "../mailbox.js";
import { recordReceipt } from "../receipts.js";

const root = () => mkdtempSync(join(tmpdir(), "mbx-1177-"));
const P = "p";

describe("idempotency keys", () => {
  it("a retried send with the same key appends once and returns the first seq", async () => {
    const stateRoot = root();
    const a = await appendCaptainMessage({ stateRoot, project: P, text: "hello", source: "cli", idempotencyKey: "k1" });
    const b = await appendCaptainMessage({ stateRoot, project: P, text: "hello", source: "cli", idempotencyKey: "k1" });
    const c = await appendCaptainMessage({ stateRoot, project: P, text: "other", source: "cli", idempotencyKey: "k2" });
    expect(b).toBe(a);
    expect(c).toBe(a + 1);
    const all: number[] = [];
    for await (const e of readFromCursor({ stateRoot, project: P, fromSeq: 0 })) all.push(e.seq);
    expect(all).toEqual([a, c]);
  });

  it("a retry after the first entry expired unseen is queued again, not reported as the expired seq", async () => {
    const stateRoot = root();
    const a = await appendCaptainMessage({ stateRoot, project: P, text: "hello", source: "cli", idempotencyKey: "k1" });
    await recordReceipt({ stateRoot, project: P, seq: a, stage: "handed" });
    await recordReceipt({ stateRoot, project: P, seq: a, stage: "expired" });
    const b = await appendCaptainMessage({ stateRoot, project: P, text: "hello", source: "cli", idempotencyKey: "k1" });
    expect(b).toBe(a + 1);
    expect(await appendCaptainMessage({ stateRoot, project: P, text: "hello", source: "cli", idempotencyKey: "k1" })).toBe(b);
  });

  it("concurrent retries with one key still append once", async () => {
    const stateRoot = root();
    const seqs = await Promise.all([1, 2, 3, 4].map(() => appendCaptainMessage({ stateRoot, project: P, text: "x", source: "cli", idempotencyKey: "dup" })));
    expect(new Set(seqs).size).toBe(1);
  });

  it("without a key every send is its own entry (unchanged behaviour)", async () => {
    const stateRoot = root();
    const a = await appendCaptainMessage({ stateRoot, project: P, text: "x", source: "cli" });
    const b = await appendCaptainMessage({ stateRoot, project: P, text: "x", source: "cli" });
    expect(b).toBe(a + 1);
  });
});

describe("a cursor per reader", () => {
  it("captain, telegram and dashboard each track their own progress", async () => {
    const stateRoot = root();
    for (const t of ["a", "b", "c"]) await appendCaptainMessage({ stateRoot, project: P, text: t, source: "cli" });
    await commitReaderCursor(stateRoot, P, "captain", 3);
    await commitReaderCursor(stateRoot, P, "telegram", 1);
    expect((await readNewForReader(stateRoot, P, "captain")).map((e) => e.seq)).toEqual([]);
    expect((await readNewForReader(stateRoot, P, "telegram")).map((e) => e.seq)).toEqual([2, 3]);
    expect((await readNewForReader(stateRoot, P, "dashboard")).map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("a reader's cursor never moves backwards", async () => {
    const stateRoot = root();
    for (const t of ["a", "b"]) await appendCaptainMessage({ stateRoot, project: P, text: t, source: "cli" });
    await commitReaderCursor(stateRoot, P, "telegram", 2);
    await commitReaderCursor(stateRoot, P, "telegram", 1);
    expect(await readNewForReader(stateRoot, P, "telegram")).toEqual([]);
  });
});

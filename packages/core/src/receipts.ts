// #1177: per-entry delivery receipts + generation fencing for the captain mailbox.
//
// "Sent" is not "seen". The delivery cursor (mailbox.ts) only says the daemon HANDED an entry to a transport;
// receipts say how far each entry actually got. They live in a sidecar `<project>.receipts.jsonl` so the
// mailbox log itself is untouched (legacy logs stay readable — no migration):
//
//   queued → handed → acked → replied | expired      (stages only move forward)
//
// - queued:   no receipt line. An entry above the delivery cursor.
// - handed:   a transport took it (pane typed / peer socket / HTTP), but nothing proves the captain saw it.
// - acked:    the captain's session proved it saw it. The ack source per path is documented in docs/reference.md.
// - replied:  the captain answered it (reserved — nothing writes it yet).
// - expired:  deliberately dropped (stale/superseded) or gave up after MAX attempts. NEVER counts as delivered.
//
// A legacy entry (at or below the cursor, no receipt) reads as acked: it was delivered before receipts existed.
//
// Generation fencing: each captain session is a new generation, keyed on the agent session id (claude: the
// SessionStart hook; opencode: the launch record's session). A `handed` receipt is only valid for the generation it
// was written under — after a new generation starts, an unacked entry is offered again, and the old session's late
// ack is refused.

import { promises as fs } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export type ReceiptStage = "queued" | "handed" | "acked" | "replied" | "expired";

const RANK: Record<ReceiptStage, number> = { queued: 0, handed: 1, acked: 2, replied: 3, expired: 3 };

/** Re-offer a handed-but-unacked entry after this long (reason-network prior art: 90 s). */
export const REOFFER_AFTER_MS = 90_000;
/** Give up (expired — never "delivered") after this many handoffs without an ack. */
export const MAX_HANDOFFS = 5;

export interface Receipt {
  seq: number;
  stage: ReceiptStage;
  /** Generation the latest handoff was made under. */
  gen?: string;
  /** Time of the latest handoff (ms). */
  handedAt?: number;
  /** How many times the entry was handed over. */
  handoffs: number;
}

interface ReceiptLine {
  seq: number;
  stage: ReceiptStage;
  ts: number;
  gen?: string;
}

const inbox = (stateRoot: string) => join(stateRoot, "inbox");
const receiptsPath = (stateRoot: string, project: string) => join(inbox(stateRoot), `${project}.receipts.jsonl`);
const generationPath = (stateRoot: string, project: string) => join(inbox(stateRoot), `${project}.generation.json`);

/** Append one receipt line. The caller decides the stage; `foldReceipts` enforces forward-only on read. */
export async function recordReceipt(o: { stateRoot: string; project: string; seq: number; stage: Exclude<ReceiptStage, "queued">; gen?: string; now?: number }): Promise<void> {
  await fs.mkdir(inbox(o.stateRoot), { recursive: true });
  const line: ReceiptLine = { seq: o.seq, stage: o.stage, ts: o.now ?? Date.now(), ...(o.gen ? { gen: o.gen } : {}) };
  await fs.appendFile(receiptsPath(o.stateRoot, o.project), JSON.stringify(line) + "\n", "utf-8");
}

/** Fold the receipt log into one state per seq. Stages only move forward; a later, lower stage line is ignored. */
export async function foldReceipts(stateRoot: string, project: string): Promise<Map<number, Receipt>> {
  const out = new Map<number, Receipt>();
  let buf: string;
  try { buf = await fs.readFile(receiptsPath(stateRoot, project), "utf-8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return out; throw e; }
  for (const raw of buf.split("\n")) {
    if (!raw.trim()) continue;
    let l: ReceiptLine;
    try { l = JSON.parse(raw) as ReceiptLine; } catch { continue; }
    if (typeof l.seq !== "number" || !(l.stage in RANK)) continue;
    const cur = out.get(l.seq) ?? { seq: l.seq, stage: "queued" as ReceiptStage, handoffs: 0 };
    if (l.stage === "handed") {
      if (RANK[cur.stage] >= RANK.acked) continue; // a late handed line never un-acks
      out.set(l.seq, { ...cur, stage: "handed", gen: l.gen, handedAt: l.ts, handoffs: cur.handoffs + 1 });
    } else if (l.stage === "expired" && RANK[cur.stage] >= RANK.acked) {
      continue; // expiry is a failure outcome — it can never overwrite a delivery
    } else if (RANK[l.stage] > RANK[cur.stage]) {
      out.set(l.seq, { ...cur, stage: l.stage, ...(l.gen && !cur.gen ? { gen: l.gen } : {}) });
    }
  }
  return out;
}

/** A captain turn that has been running longer than this is not treated as busy (a missed Stop must not wedge re-offers). */
export const BUSY_CAP_MS = 30 * 60_000;

export interface Generation {
  generation: string;
  since: string;
  /** Set (ms) while the captain session is mid-turn: prompt submitted, Stop not yet seen. */
  busyAt?: number;
}

export async function readGeneration(stateRoot: string, project: string): Promise<Generation | null> {
  try {
    const g = JSON.parse(await fs.readFile(generationPath(stateRoot, project), "utf-8")) as Generation;
    return typeof g.generation === "string" && g.generation ? g : null;
  } catch { return null; }
}

/** Start a new generation (a new captain session id). Idempotent for the same id; returns whether it changed. */
export async function setGeneration(stateRoot: string, project: string, generation: string): Promise<boolean> {
  if (!generation) return false;
  if ((await readGeneration(stateRoot, project))?.generation === generation) return false;
  await fs.mkdir(inbox(stateRoot), { recursive: true });
  const dest = generationPath(stateRoot, project);
  const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ generation, since: new Date().toISOString() } satisfies Generation), "utf-8");
  await fs.rename(tmp, dest);
  return true;
}

/**
 * Mark the current captain session mid-turn (UserPromptSubmit) or idle (Stop). A message typed into a busy captain
 * waits in its input queue until the turn ends, so an unacked entry must not be re-offered meanwhile — that would
 * stack duplicates behind a long turn. Only touches an existing generation; the session id is never changed here.
 */
export async function setCaptainBusy(stateRoot: string, project: string, busy: boolean, now = Date.now()): Promise<void> {
  const g = await readGeneration(stateRoot, project);
  if (!g || (busy ? g.busyAt !== undefined && now - g.busyAt < 1000 : g.busyAt === undefined)) return;
  const next: Generation = { generation: g.generation, since: g.since, ...(busy ? { busyAt: now } : {}) };
  const dest = generationPath(stateRoot, project);
  const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next), "utf-8");
  await fs.rename(tmp, dest);
}

/**
 * Ack an entry for a generation. Refused (false) when the generation is not the current one — a message handed to
 * the old session must not be confirmed by a late hook from it — or when the entry was never handed under it.
 */
export async function ackReceipt(o: { stateRoot: string; project: string; seq: number; gen: string; now?: number }): Promise<boolean> {
  const current = await readGeneration(o.stateRoot, o.project);
  if (current && current.generation !== o.gen) return false;
  const r = (await foldReceipts(o.stateRoot, o.project)).get(o.seq);
  if (!r || r.stage !== "handed" || (r.gen && r.gen !== o.gen)) return false;
  await recordReceipt({ stateRoot: o.stateRoot, project: o.project, seq: o.seq, stage: "acked", gen: o.gen, now: o.now });
  return true;
}

export type OfferVerdict = "offer" | "wait" | "expire" | "done";

/**
 * What the delivery loop should do with a HANDED entry (queued entries are simply offered; terminal ones are done).
 * Fenced (handed under another generation) → offer again at once. Otherwise wait REOFFER_AFTER_MS (and while the
 * captain is mid-turn), re-offer, and
 * after MAX_HANDOFFS give up as expired.
 */
export function offerVerdict(r: Receipt | undefined, currentGen: string | null, now: number, reofferMs = REOFFER_AFTER_MS, busy = false): OfferVerdict {
  if (!r || r.stage === "queued") return "offer";
  if (r.stage !== "handed") return "done";
  if (currentGen && r.gen && r.gen !== currentGen) return "offer";
  if (busy || now - (r.handedAt ?? 0) < reofferMs) return "wait"; // mid-turn: the message sits in the input queue
  return r.handoffs >= MAX_HANDOFFS ? "expire" : "offer";
}

/** Handed-but-unacked seqs (the not-yet-seen set), for readers that must not treat "sent" as "seen". */
export async function unackedHandedSeqs(stateRoot: string, project: string): Promise<number[]> {
  return [...(await foldReceipts(stateRoot, project)).values()].filter((r) => r.stage === "handed").map((r) => r.seq).sort((a, b) => a - b);
}

/** Drop settled receipts at or below the delivery cursor — they read as acked/legacy anyway. Keeps the fold cheap. */
export async function compactReceipts(stateRoot: string, project: string, cursorSeq: number): Promise<void> {
  const folded = await foldReceipts(stateRoot, project);
  const keep = [...folded.values()].filter((r) => r.stage === "handed" || r.seq > cursorSeq);
  const dest = receiptsPath(stateRoot, project);
  const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
  const lines = keep.flatMap((r) => {
    const out: ReceiptLine[] = [];
    // Re-emit `handoffs` handed lines so the fold keeps the attempt count; the last one carries gen/time.
    for (let i = 0; i < r.handoffs; i++) out.push({ seq: r.seq, stage: "handed", ts: r.handedAt ?? 0, ...(r.gen ? { gen: r.gen } : {}) });
    if (r.stage !== "handed" && r.stage !== "queued") out.push({ seq: r.seq, stage: r.stage, ts: r.handedAt ?? 0, ...(r.gen ? { gen: r.gen } : {}) });
    return out.map((l) => JSON.stringify(l));
  });
  await fs.writeFile(tmp, lines.length ? lines.join("\n") + "\n" : "", "utf-8");
  await fs.rename(tmp, dest);
}

/**
 * The mailbox seqs a prompt carries: every delivered entry opens with a `📨 … · seq: N` header line (the sender
 * frame). Only a header at the start of a line counts — frames quote a body line that starts with the mark, so
 * message text cannot pose as one. Claude's UserPromptSubmit hook acks these.
 */
export function extractFramedSeqs(prompt: unknown): number[] {
  if (typeof prompt !== "string") return [];
  const out: number[] = [];
  for (const m of prompt.matchAll(/(?:^|>)[ \t]*\u{1F4E8}[^\n]*?\bseq: (\d+)/gmu)) out.push(Number(m[1]));
  return out;
}

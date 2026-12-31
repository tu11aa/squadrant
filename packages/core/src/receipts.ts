// #1177: per-entry delivery receipts + generation fencing for the captain mailbox.
//
// "Sent" is not "seen". The delivery cursor (mailbox.ts) only says the daemon HANDED an entry to a transport;
// receipts say how far each entry actually got. They live in a sidecar `<project>.receipts.jsonl` so the
// mailbox log itself is untouched (legacy logs stay readable — no migration):
//
//   queued → handed → acked → replied | expired      (stages only move forward)
//
// - queued:   no receipt line. An entry above the delivery cursor.
// - held:     (#1266) it waits at an approval prompt in the captain's session: not handed over, still above the cursor.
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
import { withFileLock } from "./file-lock.js";
import { reportDamaged } from "@squadrant/shared";

export type ReceiptStage = "queued" | "held" | "handed" | "acked" | "replied" | "expired";

const RANK: Record<ReceiptStage, number> = { queued: 0, held: 0.5, handed: 1, acked: 2, replied: 3, expired: 3 };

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
  /** #1266: it was held for approval at some point. Only such an entry may be settled before the cursor reaches it. */
  held?: true;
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

/**
 * Cross-process lock on the receipts log. The daemon and the captain's hook processes both append, and compaction
 * rewrites the file — an append landing between compaction's read and its rename would be lost (a lost ack
 * re-offers a seen entry; a lost handed line reads as legacy-acked).
 */
async function withReceiptsLock<T>(stateRoot: string, project: string, fn: () => Promise<T>): Promise<T> {
  await fs.mkdir(inbox(stateRoot), { recursive: true });
  return withFileLock(`${receiptsPath(stateRoot, project)}.lock`, fn);
}

/** Append one receipt line. The caller decides the stage; `foldReceipts` enforces forward-only on read. */
export async function recordReceipt(o: { stateRoot: string; project: string; seq: number; stage: Exclude<ReceiptStage, "queued">; gen?: string; now?: number }): Promise<void> {
  const line: ReceiptLine = { seq: o.seq, stage: o.stage, ts: o.now ?? Date.now(), ...(o.gen ? { gen: o.gen } : {}) };
  await withReceiptsLock(o.stateRoot, o.project, () => fs.appendFile(receiptsPath(o.stateRoot, o.project), JSON.stringify(line) + "\n", "utf-8"));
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
    try { l = JSON.parse(raw) as ReceiptLine; } catch { /* harmless: a message without a receipt is offered again */ continue; }
    if (typeof l.seq !== "number" || !(l.stage in RANK)) continue;
    const cur = out.get(l.seq) ?? { seq: l.seq, stage: "queued" as ReceiptStage, handoffs: 0 };
    if (l.stage === "held") cur.held = true;
    if (l.stage === "handed") {
      if (RANK[cur.stage] >= RANK.acked) continue; // a late handed line never un-acks
      out.set(l.seq, { ...cur, stage: "handed", gen: l.gen, handedAt: l.ts, handoffs: cur.handoffs + 1 });
    } else if (l.stage === "expired" && RANK[cur.stage] >= RANK.acked) {
      continue; // expiry is a failure outcome — it can never overwrite a delivery
    } else if (l.stage === "acked" && cur.stage === "expired") {
      // #1218: an ack proves the session saw it — a delivered entry is never left recorded as expired.
      out.set(l.seq, { ...cur, stage: "acked", ...(l.gen && !cur.gen ? { gen: l.gen } : {}) });
    } else if (RANK[l.stage] > RANK[cur.stage]) {
      out.set(l.seq, { ...cur, stage: l.stage, ...(l.gen && !cur.gen ? { gen: l.gen } : {}) });
    }
  }
  return out;
}

/**
 * A busy mark older than this is not treated as busy (a missed Stop must not wedge re-offers). The mark is refreshed
 * by every tool call of the turn (PreToolUse), so this measures the time since the turn's last sign of life, not the
 * turn's length. An open question or permission prompt (`promptAt`) is not capped: it makes no tool calls while it
 * waits for the human (#1218).
 */
export const BUSY_CAP_MS = 10 * 60_000;

export interface Generation {
  generation: string;
  since: string;
  /** Set (ms) while the captain session is mid-turn: prompt submitted, Stop not yet seen. */
  busyAt?: number;
  /**
   * #1218: set (ms) while the turn waits on an open AskUserQuestion or permission dialog. Busy for as long as it is set,
   * past BUSY_CAP_MS: the next tool call, Stop, SessionStart or the idle-prompt Notification clears it.
   */
  promptAt?: number;
  /**
   * #1209: set (ms) when the session starts (SessionStart startup|resume), cleared when its first turn ends. The launch
   * prompt is that first turn: nothing may be delivered ahead of it, or startup runs twice.
   */
  startupAt?: number;
  /**
   * #1209: set (ms) at every SessionStart of the current session, a resumed one included (which keeps its id and
   * `since`). A live peer socket created after it belongs to a session that has not reported SessionStart yet.
   */
  startedAt?: number;
}

/** #1209: the longest the first turn may hold captain delivery. Past it the backlog goes out anyway (logged by the loop). */
export const STARTUP_HOLD_MS = 5 * 60_000;

/** #1209: is the session still in its startup turn (held), and is that hold past its bound (lapsed)? */
export function startupHold(g: Generation | null, now: number): "held" | "lapsed" | "none" {
  if (g?.startupAt === undefined) return "none";
  return now - g.startupAt < STARTUP_HOLD_MS ? "held" : "lapsed";
}

export async function readGeneration(stateRoot: string, project: string): Promise<Generation | null> {
  try {
    const g = JSON.parse(await fs.readFile(generationPath(stateRoot, project), "utf-8")) as Generation;
    return typeof g.generation === "string" && g.generation ? g : null;
  } catch (e) { reportDamaged("messages", generationPath(stateRoot, project), e, { project, stateRoot }); return null; }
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
 * Mark the current captain session mid-turn (UserPromptSubmit, refreshed by PreToolUse) or idle (Stop, SessionStart,
 * the idle-prompt Notification). A message typed into a busy captain waits in its input queue until the turn ends, so
 * an unacked entry must not be re-offered meanwhile — that would stack duplicates behind a long turn. Only touches an
 * existing generation, and only for its own session when `sessionId` is given; the session id is never changed here.
 * `prompt` (busy only) opens (true) or closes (false) the open-prompt mark; undefined keeps it. Idle clears both.
 */
export async function setCaptainBusy(stateRoot: string, project: string, busy: boolean, now = Date.now(), sessionId?: string, prompt?: boolean): Promise<void> {
  const g = await readGeneration(stateRoot, project);
  if (!g || (sessionId && g.generation !== sessionId)) return;
  const promptOpen = busy && (prompt ?? g.promptAt !== undefined);
  if (busy ? g.busyAt !== undefined && now - g.busyAt < 1000 && promptOpen === (g.promptAt !== undefined) : g.busyAt === undefined && g.promptAt === undefined) return;
  const { busyAt: _b, promptAt: _p, ...rest } = g;
  await writeGeneration(stateRoot, project, { ...rest, ...(busy ? { busyAt: now } : {}), ...(promptOpen ? { promptAt: g.promptAt ?? now } : {}) });
}

/** Is the captain session mid-turn? A busy mark counts for `capMs`; an open prompt counts for as long as it is open (#1218). */
export function captainBusy(g: Generation | null, now: number, capMs = BUSY_CAP_MS): boolean {
  return g?.promptAt !== undefined || (g?.busyAt !== undefined && now - g.busyAt < capMs);
}

async function writeGeneration(stateRoot: string, project: string, next: Generation): Promise<void> {
  const dest = generationPath(stateRoot, project);
  const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next), "utf-8");
  await fs.rename(tmp, dest);
}

/** #1209: stamp the current session's SessionStart. Only for the current generation's own session. */
export async function setCaptainStarted(stateRoot: string, project: string, now: number, sessionId: string): Promise<void> {
  const g = await readGeneration(stateRoot, project);
  if (!g || g.generation !== sessionId) return;
  await writeGeneration(stateRoot, project, { ...g, startedAt: now });
}

/** #1209: open (`on`) or close the session's startup hold. Only for the current generation's own session. */
export async function setCaptainStartup(stateRoot: string, project: string, on: boolean, now: number, sessionId: string): Promise<void> {
  const g = await readGeneration(stateRoot, project);
  if (!g || g.generation !== sessionId || (on ? false : g.startupAt === undefined)) return;
  const { startupAt: _drop, ...rest } = g;
  await writeGeneration(stateRoot, project, on ? { ...rest, startupAt: now } : rest);
}

/**
 * Ack an entry for a generation. Refused (false) when the generation is not the current one — a message handed to
 * the old session must not be confirmed by a late hook from it — or when the entry is already settled.
 * Accepted for an entry with no receipt yet: the hook's ack can land before the daemon writes `handed` (the daemon
 * writes it only after the pane submit is confirmed), and a later handed line never regresses an ack. Accepted, too,
 * for an entry handed under an older generation: the current session's prompt carried it, so it saw it. And for an
 * expired entry (#1218): it was delivered after all, so it must not stay recorded as expired.
 */
export async function ackReceipt(o: { stateRoot: string; project: string; seq: number; gen: string; now?: number }): Promise<boolean> {
  const current = await readGeneration(o.stateRoot, o.project);
  if (current && current.generation !== o.gen) return false;
  const r = (await foldReceipts(o.stateRoot, o.project)).get(o.seq);
  if (r && r.stage !== "held" && r.stage !== "handed" && r.stage !== "expired") return false;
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
  // #1209: a fenced entry waits while the current session is mid-turn too. Its handoff may have beaten the session's own
  // SessionStart hook (so it carries the previous generation) and sit in this session's input queue — the turn's Stop acks
  // it from the transcript, and a re-offer now would deliver it twice. Never a drop: once the turn ends it is offered.
  if (currentGen && r.gen && r.gen !== currentGen) return busy ? "wait" : "offer";
  if (busy || now - (r.handedAt ?? 0) < reofferMs) return "wait"; // mid-turn: the message sits in the input queue
  return r.handoffs >= MAX_HANDOFFS ? "expire" : "offer";
}

/** Handed-but-unacked seqs (the not-yet-seen set), for readers that must not treat "sent" as "seen". */
export async function unackedHandedSeqs(stateRoot: string, project: string): Promise<number[]> {
  return [...(await foldReceipts(stateRoot, project)).values()].filter((r) => r.stage === "handed").map((r) => r.seq).sort((a, b) => a - b);
}

/** Drop settled receipts at or below the delivery cursor — they read as acked/legacy anyway. Keeps the fold cheap. */
export async function compactReceipts(stateRoot: string, project: string, cursorSeq: number): Promise<void> {
  await withReceiptsLock(stateRoot, project, async () => {
    const folded = await foldReceipts(stateRoot, project);
    const keep = [...folded.values()].filter((r) => r.stage === "handed" || r.seq > cursorSeq);
    const dest = receiptsPath(stateRoot, project);
    const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
    const lines = keep.flatMap((r) => {
      const out: ReceiptLine[] = [];
      if (r.held) out.push({ seq: r.seq, stage: "held", ts: r.handedAt ?? 0 });
      // Re-emit `handoffs` handed lines so the fold keeps the attempt count; the last one carries gen/time.
      for (let i = 0; i < r.handoffs; i++) out.push({ seq: r.seq, stage: "handed", ts: r.handedAt ?? 0, ...(r.gen ? { gen: r.gen } : {}) });
      if (r.stage !== "handed" && r.stage !== "queued" && r.stage !== "held") out.push({ seq: r.seq, stage: r.stage, ts: r.handedAt ?? 0, ...(r.gen ? { gen: r.gen } : {}) });
      return out.map((l) => JSON.stringify(l));
    });
    await fs.writeFile(tmp, lines.length ? lines.join("\n") + "\n" : "", "utf-8");
    await fs.rename(tmp, dest);
  });
}

/**
 * The mailbox seqs a prompt carries: every delivered entry opens with a `📨 … · seq: N` header line (the sender
 * frame). Only a header at the start of a line counts (or right after a cross-session envelope tag that opens the
 * line) — frames quote a body line that starts with the mark and escape envelope tags, so message text cannot pose
 * as one. Claude's UserPromptSubmit hook acks these.
 */
export function extractFramedSeqs(prompt: unknown): number[] {
  if (typeof prompt !== "string") return [];
  const out: number[] = [];
  for (const m of prompt.matchAll(/^(?:<cross-session-message\b[^>\n]*>)?[ \t]*\u{1F4E8}[^\n]*?\bseq: (\d+)/gmu)) out.push(Number(m[1]));
  return out;
}

/** How much of the transcript's end the Stop hook scans for mid-turn deliveries. */
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

/**
 * Seqs framed in the mid-turn deliveries of a claude transcript's tail. A message that reaches a busy session (peer
 * `queued`, or typed into the pane mid-turn) is attached to the running turn as a `queued_command` — it is never
 * submitted as a prompt, so no UserPromptSubmit fires for it. The Stop hook acks these instead. Best-effort: an
 * unreadable transcript or an unknown line shape yields nothing.
 */
export async function queuedFramedSeqs(transcriptPath: unknown): Promise<number[]> {
  if (typeof transcriptPath !== "string" || !transcriptPath) return [];
  let buf: string;
  try {
    const fh = await fs.open(transcriptPath, "r");
    try {
      const { size } = await fh.stat();
      const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
      const b = Buffer.alloc(size - start);
      await fh.read(b, 0, b.length, start);
      buf = b.toString("utf-8");
    } finally { await fh.close(); }
  } catch { /* harmless: without a transcript nothing is known to wait in it */ return []; }
  const out: number[] = [];
  for (const raw of buf.split("\n")) {
    if (!raw.includes('"queued_command"')) continue;
    try {
      const a = (JSON.parse(raw) as { attachment?: { type?: unknown; prompt?: unknown } }).attachment;
      if (a?.type === "queued_command") out.push(...extractFramedSeqs(a.prompt));
    } catch { /* harmless: a line cut by the tail window, or not JSON */ }
  }
  return out;
}

export type CaptainHook = "session-start" | "prompt-submit" | "pre-tool-use" | "permission-request" | "notification" | "stop" | "stop-failure";

/**
 * One claude captain hook → generation, busy mark and acks (#1177). SessionStart opens the generation and starts it
 * idle (a resumed session keeps its id, and Esc fires no Stop, so a stale busy mark must not survive a restart);
 * UserPromptSubmit opens it too (a missed SessionStart cannot fence acks out), marks it busy and acks the prompt's
 * frames; PreToolUse refreshes the busy mark; the idle-prompt Notification and Stop clear it — Stop after acking the
 * turn's mid-turn deliveries. Busy changes only ever apply to the current generation's own session.
 * #1218: an AskUserQuestion call (PreToolUse) or a permission dialog that stays up (PermissionRequest) opens the
 * open-prompt mark; the main session's next tool call closes it (a subagent's tool call leaves it as is).
 */
export async function recordCaptainHook(o: { stateRoot: string; project: string; sub: CaptainHook; payload: unknown; now?: number; calledAt?: number }): Promise<void> {
  const p = o.payload as { session_id?: unknown; prompt?: unknown; transcript_path?: unknown; notification_type?: unknown; source?: unknown; tool_name?: unknown; agent_id?: unknown } | null;
  const sid = typeof p?.session_id === "string" && p.session_id ? p.session_id : null;
  if (!sid) return;
  const { stateRoot, project } = o;
  const now = o.now ?? Date.now();
  // #1196: a fork's or subagent's own events carry agent_id and are not the captain's turn; only its tool calls
  // (below) keep refreshing busy. Its permission dialog is the exception: it shows on the captain's screen (#1218).
  // A non-empty string, as decideSubagentCrewSignal reads it.
  const isSubagent = typeof p?.agent_id === "string" && p.agent_id !== "";
  if (isSubagent && o.sub !== "pre-tool-use" && o.sub !== "permission-request") return;
  switch (o.sub) {
    case "session-start":
      await setGeneration(stateRoot, project, sid);
      await setCaptainBusy(stateRoot, project, false, now, sid);
      await setCaptainStarted(stateRoot, project, now, sid);
      // #1209: a fresh or resumed session runs its launch prompt as its first turn; compact/clear start no new startup.
      if (p?.source === "startup" || p?.source === "resume") await setCaptainStartup(stateRoot, project, true, now, sid);
      return;
    case "prompt-submit":
      await setGeneration(stateRoot, project, sid);
      await setCaptainBusy(stateRoot, project, true, now, sid);
      for (const seq of extractFramedSeqs(p?.prompt)) await ackReceipt({ stateRoot, project, seq, gen: sid, now });
      return;
    case "pre-tool-use":
      {
        // t104: the module's word of a call may come after the dialog that this very call opened. It does not close it.
        const opened = o.calledAt === undefined ? undefined : (await readGeneration(stateRoot, project))?.promptAt;
        const own = opened !== undefined && opened >= o.calledAt!;
        await setCaptainBusy(stateRoot, project, true, now, sid, isSubagent || own ? undefined : p?.tool_name === "AskUserQuestion");
      }
      return;
    case "permission-request":
      await setCaptainBusy(stateRoot, project, true, now, sid, true);
      return;
    case "notification":
      if (p?.notification_type === "idle_prompt") {
        await setCaptainBusy(stateRoot, project, false, now, sid);
        await setCaptainStartup(stateRoot, project, false, now, sid);
      }
      return;
    case "stop":
    case "stop-failure":
      for (const seq of await queuedFramedSeqs(p?.transcript_path)) await ackReceipt({ stateRoot, project, seq, gen: sid, now });
      await setCaptainBusy(stateRoot, project, false, now, sid);
      await setCaptainStartup(stateRoot, project, false, now, sid);
      return;
  }
}

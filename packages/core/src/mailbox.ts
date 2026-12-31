import { promises as fs } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { reportDamaged, reportFault, boundForCaptain, type TaskRecord, type ControlEvent } from "@squadrant/shared";
import { foldReceipts, compactReceipts } from "./receipts.js";
import { withFileLock } from "./file-lock.js";

export interface MailboxEntry {
  seq: number;
  ts: string;
  /** Absent on external (captain.message) entries — they have no task. */
  taskId?: string;
  /** Optional human-readable name carried from TaskRecord. Absent on legacy
   *  records — readers must fall back to shortId(taskId). */
  name?: string;
  /** "captain.message" is an external (non-ControlEvent) message injected for the
   *  captain — e.g. an inbound Telegram reply. */
  kind: ControlEvent["type"] | "captain.message" | "task.dispatched";
  /** Absent on external entries — no originating agent provider. */
  provider?: TaskRecord["provider"];
  /** Absent/free-form on external entries. */
  payload?: Record<string, unknown>;
  /** Daemon-rendered captain-facing message (unified-formatter, #214/#210).
   *  The daemon's formatMessage is the single source of truth; the relay
   *  delivers this verbatim and skips entries where it is null/empty.
   *  `null` on entries the daemon chose not to surface (and legacy records). */
  message?: string | null;
  /** #1177: caller-supplied idempotency key — a retried append with the same key returns the first entry's seq. */
  key?: string;
}

interface AppendOpts {
  stateRoot: string;
  project: string;
  taskRecord: TaskRecord;
  event: ControlEvent;
  /** Captain-facing message rendered by the daemon (daemon.ts formatMessage). */
  message?: string | null;
}

function inboxDir(stateRoot: string): string {
  return join(stateRoot, "inbox");
}

function logPath(stateRoot: string, project: string): string {
  return join(inboxDir(stateRoot), `${project}.log`);
}

function extractPayload(event: ControlEvent): Record<string, unknown> {
  const { type: _type, id: _id, ...payload } = event as Record<string, unknown> & { type: string; id: string };
  return payload;
}

async function listRotatedOldestFirst(stateRoot: string, project: string): Promise<string[]> {
  const dir = inboxDir(stateRoot);
  let entries: string[];
  try { entries = await fs.readdir(dir); }
  catch { /* harmless: there is no mailbox yet */ return []; }
  const prefix = `${project}.log.`;
  return entries
    .filter((e) => e.startsWith(prefix) && /^\d+$/.test(e.slice(prefix.length)))
    .map((e) => ({ name: e, n: Number(e.slice(prefix.length)) }))
    .sort((a, b) => b.n - a.n) // .3 first (oldest), .1 last (newest rotated)
    .map((e) => join(dir, e.name));
}

async function readMaxSeqFromFile(file: string): Promise<number> {
  try {
    const buf = await fs.readFile(file, "utf-8");
    if (!buf.trim()) return 0;
    const lines = buf.trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const obj = JSON.parse(lines[i]) as MailboxEntry;
        return obj.seq;
      } catch { /* harmless: the delivery tells of a damaged line; the one before it is read */ continue; }
    }
    return 0;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
}

async function readMaxSeq(stateRoot: string, project: string): Promise<number> {
  let max = 0;
  const files = [
    logPath(stateRoot, project),
    ...(await listRotatedOldestFirst(stateRoot, project)),
  ];
  for (const file of files) {
    const seq = await readMaxSeqFromFile(file);
    if (seq > max) max = seq;
  }
  return max;
}

// Per-project lock. The daemon, the crew CLI, ping, runtime, knowledge and effort commands all append from
// their own processes, so the mkdir lock serializes across processes; the promise chain keeps one process's
// appends in call order and stops them polling against each other.
const projectLocks = new Map<string, Promise<unknown>>();

function withProjectLock<T>(stateRoot: string, project: string, fn: () => Promise<T>): Promise<T> {
  const key = logPath(stateRoot, project);
  const locked = async () => {
    await fs.mkdir(inboxDir(stateRoot), { recursive: true });
    return withFileLock(`${key}.lock`, fn);
  };
  const prev = projectLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => /* harmless: whoever waited for it got the failure */ undefined).then(locked);
  // Store a tail that does not reject so the chain never breaks on caller failure
  projectLocks.set(key, next.catch(() => /* harmless: whoever waited for it got the failure */ undefined));
  return next;
}

/** Resolves when the appends this process has under way for `stateRoot` are written or have failed. */
export async function mailboxSettled(stateRoot: string): Promise<void> {
  const inbox = join(inboxDir(stateRoot), "/");
  await Promise.all([...projectLocks].filter(([key]) => key.startsWith(inbox)).map(([, tail]) => tail));
}

/** Assign a monotonic seq under the per-project lock and append the built entry. */
function appendEntry(
  stateRoot: string,
  project: string,
  build: (seq: number) => MailboxEntry,
  key?: string,
): Promise<number> {
  return withProjectLock(stateRoot, project, async () => {
    const file = logPath(stateRoot, project);
    // #1177: a retried send with the same key is applied once — return the entry the first attempt wrote. An entry
    // that expired (gave up unseen) does not count: the retry is queued again rather than reported as delivered.
    if (key) {
      let hit: number | undefined;
      for await (const e of readFromCursor({ stateRoot, project, fromSeq: 0 })) if (e.key === key) hit = e.seq;
      if (hit !== undefined && (await foldReceipts(stateRoot, project)).get(hit)?.stage !== "expired") return hit;
    }
    const lastSeq = await readMaxSeq(stateRoot, project);
    const seq = lastSeq + 1;
    const entry = key ? { ...build(seq), key } : build(seq);
    await fs.appendFile(file, JSON.stringify(entry) + "\n", { encoding: "utf-8" });
    return seq;
  });
}

export async function appendToMailbox(opts: AppendOpts): Promise<number> {
  return appendEntry(opts.stateRoot, opts.project, (seq) => ({
    seq,
    ts: new Date().toISOString(),
    taskId: opts.taskRecord.id,
    ...(opts.taskRecord.name !== undefined ? { name: opts.taskRecord.name } : {}),
    kind: opts.event.type,
    provider: opts.taskRecord.provider,
    // fromProject: a cross-project delegation report-back is delivered to the ORIGIN project's mailbox.
    payload: { ...extractPayload(opts.event), ...(opts.taskRecord.project !== opts.project ? { fromProject: opts.taskRecord.project } : {}) },
    // #1030: the payload keeps the crew's full text; only the captain-facing render is bounded.
    message: opts.message == null ? null : boundForCaptain(opts.message, opts.project, seq),
  }));
}

/**
 * Record what a task was asked: one `task.dispatched` entry per dispatch with the
 * full brief in its payload. `message: null` — the captain wrote it, so it is
 * never delivered back to the captain pane; read it with `squadrant crew msg`.
 */
export async function appendDispatchEntry(opts: { stateRoot: string; project: string; taskRecord: TaskRecord }): Promise<number> {
  const r = opts.taskRecord;
  return appendEntry(opts.stateRoot, opts.project, (seq) => ({
    seq,
    ts: new Date().toISOString(),
    taskId: r.id,
    ...(r.name !== undefined ? { name: r.name } : {}),
    kind: "task.dispatched",
    provider: r.provider,
    payload: { brief: r.task, ...(r.sessionId ? { sessionId: r.sessionId } : {}), ...(r.originProject ? { fromProject: r.originProject } : {}) },
    message: null,
  }));
}

/**
 * Append an external message destined for the captain pane (#65 Telegram inbound).
 * `text` is the already-rendered captain-facing message; it is delivered verbatim
 * by the #332 delivery loop (deliverable() returns it, defer-protected). The entry
 * carries no taskId/provider — it is not tied to a crew task.
 */
export async function appendCaptainMessage(opts: {
  stateRoot: string;
  project: string;
  text: string;
  source: "telegram" | "daemon" | "cli";
  /** Sender shown in the delivery frame (thread:<id>, side:<name>, …); defaults to `source`. */
  from?: string;
  /** #1177: a retried call with the same key appends once and returns the first seq. */
  idempotencyKey?: string;
}): Promise<number> {
  return appendEntry(opts.stateRoot, opts.project, (seq) => ({
    seq,
    ts: new Date().toISOString(),
    kind: "captain.message",
    payload: { source: opts.source, ...(opts.from ? { from: opts.from } : {}) },
    message: opts.text,
  }), opts.idempotencyKey);
}

function cursorPath(stateRoot: string, project: string, subscriber: string): string {
  return join(inboxDir(stateRoot), `${project}.${subscriber}.cursor`);
}

interface CursorOpts {
  stateRoot: string;
  project: string;
  subscriber: string;
}

export interface CursorState {
  lastAckedSeq: number;
  subscriber: string;
  updatedAt: string;
}

export async function readCursor(opts: CursorOpts): Promise<CursorState | null> {
  let buf: string;
  try {
    buf = await fs.readFile(cursorPath(opts.stateRoot, opts.project, opts.subscriber), "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  // A 0-byte or corrupt cursor (e.g. an interrupted write) must be treated the
  // same as a missing one — return null so the caller starts fresh from seq 0
  // rather than crashing the relay boot / delivery loop (#332 storm BUG 1).
  if (!buf.trim()) return null;
  try {
    return JSON.parse(buf) as CursorState;
  } catch (e) {
    reportDamaged("messages", cursorPath(opts.stateRoot, opts.project, opts.subscriber), e, { project: opts.project, stateRoot: opts.stateRoot });
    return null;
  }
}

export interface WaitForCaptainDeliveryOpts {
  stateRoot: string;
  project: string;
  /** The seq returned by appendCaptainMessage/appendToMailbox for the entry to confirm. */
  seq: number;
  /** Delivery cursor subscriber to poll (default "captain" — the only current subscriber). */
  subscriber?: string;
  timeoutMs: number;
  pollMs: number;
}

/**
 * Poll the delivery cursor until it has acked `seq` (the delivery loop drained
 * the entry) or the timeout elapses (#566). A CLI-originated send only knows
 * its message reached the pane once the cursor advances past its own seq —
 * appending to the mailbox alone proves nothing about delivery.
 */
export async function waitForCaptainDelivery(opts: WaitForCaptainDeliveryOpts): Promise<boolean> {
  const subscriber = opts.subscriber ?? "captain";
  const deadline = Date.now() + opts.timeoutMs;
  for (;;) {
    const cursor = await readCursor({ stateRoot: opts.stateRoot, project: opts.project, subscriber });
    if (cursor && cursor.lastAckedSeq >= opts.seq) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, opts.pollMs));
  }
}

export async function writeCursor(opts: CursorOpts & { lastAckedSeq: number }): Promise<void> {
  await fs.mkdir(inboxDir(opts.stateRoot), { recursive: true });
  const dest = cursorPath(opts.stateRoot, opts.project, opts.subscriber);
  // Unique tmp per call so overlapping writes never share a tmp path. A shared
  // `dest + ".tmp"` let one rename consume the tmp the other expected → ENOENT
  // on rename, leaving a 0-byte/corrupt cursor (#332 storm BUG 2).
  const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
  const data: CursorState = {
    lastAckedSeq: opts.lastAckedSeq,
    subscriber: opts.subscriber,
    updatedAt: new Date().toISOString(),
  };
  const handle = await fs.open(tmp, "w");
  try {
    await handle.writeFile(JSON.stringify(data), { encoding: "utf-8" });
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tmp, dest);
  } catch (e) {
    // Best-effort cleanup so a failed rename doesn't leave the unique tmp behind.
    await fs.unlink(tmp).catch(() => { /* harmless: only the temporary file; the failure is thrown below */ });
    throw e;
  }
}

interface ReadFromCursorOpts {
  stateRoot: string;
  project: string;
  fromSeq: number;
}

const damaged = new Set<string>();

export async function* readFromCursor(opts: ReadFromCursorOpts): AsyncIterable<MailboxEntry> {
  // Order: oldest rotated first (.3 → .2 → .1), then current.
  const rotated = await listRotatedOldestFirst(opts.stateRoot, opts.project);
  const files = [...rotated, logPath(opts.stateRoot, opts.project)];
  for (const file of files) {
    let buf: string;
    try {
      buf = await fs.readFile(file, "utf-8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    for (const line of buf.split("\n")) {
      if (!line.trim()) continue;
      let entry: MailboxEntry;
      try {
        entry = JSON.parse(line) as MailboxEntry;
      } catch (error) {
        // The same line is read again and again: told once by each process.
        const key = `${file}\n${line}`;
        if (!damaged.has(key)) {
          damaged.add(key);
          reportFault({ area: "messages", what: "a damaged line in the mailbox was skipped", error, project: opts.project, first: true }, { stateRoot: opts.stateRoot });
        }
        continue;
      }
      if (entry.seq >= opts.fromSeq) yield entry;
    }
  }
}

/** #1030: one entry by seq, searching the current log and rotated segments. */
export async function readMailboxEntry(stateRoot: string, project: string, seq: number): Promise<MailboxEntry | null> {
  for await (const e of readFromCursor({ stateRoot, project, fromSeq: seq })) {
    if (e.seq === seq) return e;
    if (e.seq > seq) break;
  }
  return null;
}

/** #1030: the entry's full text — the crew's own words when it has them, else the rendered message. */
export function fullEntryText(e: MailboxEntry): string {
  const p = e.payload ?? {};
  const own = e.kind === "task.turn.completed" ? p.lastMessage : e.kind === "task.blocked" ? p.question : e.kind === "task.done" ? p.message : e.kind === "task.dispatched" ? p.brief : undefined;
  return (typeof own === "string" && own.trim() ? own : e.message ?? "").trim();
}

/**
 * #1015: the captain's durable backlog — entries above its delivery cursor, plus (#1177) entries that were handed
 * over but never acked: "sent" is not "seen".
 */
export async function readUndelivered(stateRoot: string, project: string): Promise<MailboxEntry[]> {
  const cursor = await readCursor({ stateRoot, project, subscriber: "captain" });
  const after = cursor?.lastAckedSeq ?? 0;
  const handed = new Set([...(await foldReceipts(stateRoot, project)).values()].filter((r) => r.stage === "handed").map((r) => r.seq));
  const out: MailboxEntry[] = [];
  for await (const e of readFromCursor({ stateRoot, project, fromSeq: 0 })) if (e.seq > after || handed.has(e.seq)) out.push(e);
  return out;
}

/**
 * #1177: one cursor per reader (captain delivery, telegram, dashboard, …) — `readCursor`/`writeCursor` already
 * key on `subscriber`. These two helpers are the reader's whole API: what is new for me, and I have seen up to N.
 * The cursor only moves forward, so a stale or duplicated commit can never rewind a reader.
 */
export async function readNewForReader(stateRoot: string, project: string, reader: string): Promise<MailboxEntry[]> {
  const cursor = await readCursor({ stateRoot, project, subscriber: reader });
  const out: MailboxEntry[] = [];
  for await (const e of readFromCursor({ stateRoot, project, fromSeq: (cursor?.lastAckedSeq ?? 0) + 1 })) out.push(e);
  return out;
}

export async function commitReaderCursor(stateRoot: string, project: string, reader: string, seq: number): Promise<void> {
  const cursor = await readCursor({ stateRoot, project, subscriber: reader });
  if (seq > (cursor?.lastAckedSeq ?? 0)) await writeCursor({ stateRoot, project, subscriber: reader, lastAckedSeq: seq });
}

/** Read-only Tier 2 observability stats for one project's mailbox (#44 dashboard). */
export interface MailboxStats {
  /** Highest seq across the current log + rotated segments (0 when empty). */
  maxSeq: number;
  /** Size in bytes of the current (un-rotated) log file. */
  sizeBytes: number;
  /** Age of the oldest entry in the current log (0 when empty/missing). */
  oldestEntryAgeMs: number;
  /** Number of rotated segments on disk (<project>.log.1, .2, …). */
  rotationCount: number;
}

/**
 * Read-only stats for the dashboard's Tier 2 data-plane view. Never mutates;
 * tolerates a missing inbox (returns zeros). The daemon gathers this and passes
 * it to the pure snapshot assembler.
 */
export async function mailboxStats(stateRoot: string, project: string): Promise<MailboxStats> {
  const file = logPath(stateRoot, project);
  const rotated = await listRotatedOldestFirst(stateRoot, project);
  let sizeBytes = 0;
  for (const f of [file, ...rotated]) {
    try { sizeBytes += (await fs.stat(f)).size; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  // Oldest entry lives in the oldest rotated archive when one exists (listRotatedOldestFirst
  // returns oldest-first), otherwise it's the current file.
  const oldestFile = rotated[0] ?? file;
  return {
    maxSeq: await readMaxSeq(stateRoot, project),
    sizeBytes,
    oldestEntryAgeMs: await oldestEntryAgeMs(oldestFile),
    rotationCount: rotated.length,
  };
}

interface RotateOpts {
  stateRoot: string;
  project: string;
  maxBytes: number;
  maxAgeMs: number;
  keepCount: number;
}

export interface RotateResult {
  rotated: boolean;
  from?: string;
  to?: string;
}

async function oldestEntryAgeMs(file: string): Promise<number> {
  try {
    const buf = await fs.readFile(file, "utf-8");
    const firstLine = buf.split("\n").find((l) => l.trim());
    if (!firstLine) return 0;
    const entry = JSON.parse(firstLine) as MailboxEntry;
    return Date.now() - new Date(entry.ts).getTime();
  } catch {
    // harmless: no age without a first line; the delivery tells of a damaged one
    return 0;
  }
}

export async function rotateIfNeeded(opts: RotateOpts): Promise<RotateResult> {
  return withProjectLock(opts.stateRoot, opts.project, async () => {
    const file = logPath(opts.stateRoot, opts.project);
    let size = 0;
    try { size = (await fs.stat(file)).size; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { rotated: false };
      throw e;
    }
    const age = await oldestEntryAgeMs(file);
    if (size < opts.maxBytes && age < opts.maxAgeMs) return { rotated: false };

    // Shift existing .N files down (.N → .N+1), deleting anything beyond keepCount.
    // Process highest N first so we don't clobber.
    // Find the existing max N.
    const existing = await listRotatedOldestFirst(opts.stateRoot, opts.project);
    // existing is sorted by N desc (oldest first). Extract numbers.
    const nums = existing.map((p) => Number(p.slice(p.lastIndexOf(".") + 1))).sort((a, b) => b - a);
    for (const n of nums) {
      const src = `${file}.${n}`;
      const dst = `${file}.${n + 1}`;
      if (n + 1 > opts.keepCount) {
        try { await fs.unlink(src); } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
      } else {
        try { await fs.rename(src, dst); } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
      }
    }
    // current → .1
    await fs.rename(file, `${file}.1`);
    // create fresh empty current
    await fs.writeFile(file, "", { encoding: "utf-8" });
    // #1177: settled receipts below the cursor read as legacy-acked; drop them so the fold stays small.
    const cur = await readCursor({ stateRoot: opts.stateRoot, project: opts.project, subscriber: "captain" });
    await compactReceipts(opts.stateRoot, opts.project, cur?.lastAckedSeq ?? 0).catch((error) => reportFault({ area: "messages", what: "the receipts of read messages could not be tidied", error, project: opts.project }));
    return { rotated: true, from: file, to: `${file}.1` };
  });
}

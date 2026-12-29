// The catalog's SQLite file: items, an append-only event log, and a small key/value state table.
import { randomInt } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { reportFault, workspaceRoot } from "@squadrant/shared";
import type { CatalogEvent, EventType, Item, ItemFilter } from "./types.js";

/**
 * node:sqlite, loaded on first use: the CLI is one bundle, and a Node without it must still run everything else.
 * createRequire, not a static import: esbuild strips the "node:" prefix of this builtin in the bundle.
 */
export function requireSqlite(): typeof import("node:sqlite") {
  try {
    return createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  } catch {
    throw new Error(`the document catalog needs Node 22.13 or newer (running ${process.version})`);
  }
}

export interface Store {
  /** Item row and its "created" event, in one transaction. */
  insert(item: Item, by: string): void;
  /** Patch and event in one transaction. updatedAt moves only when the patch carries hash or size. */
  update(id: string, patch: Partial<Item>, type: EventType, by: string, detail?: Record<string, unknown>): Item;
  get(id: string): Item | undefined;
  /** Ignores items with status "deleted". */
  byLocation(location: string): Item | undefined;
  list(filter?: ItemFilter): Item[];
  /** One item's events, or every event. Oldest first. */
  events(id?: string): CatalogEvent[];
  getState(key: string): string | undefined;
  setState(key: string, value: string): void;
  /** All or nothing; takes the write lock up front. Nested calls join the outer one. */
  transaction<T>(fn: () => T): T;
  close(): void;
}

export const catalogDir = () => path.join(workspaceRoot(), ".catalog");
/** Beside catalog.db, append only: time, what, id, kind, place, and the old place or kind, separated by tabs. */
export const FILING_LOG = "filing.log";
const FILED: Partial<Record<EventType, string>> = { created: "filed", reclassified: "sorted", moved: "moved" };
export const catalogExists = (dir = catalogDir()) => fs.existsSync(path.join(dir, "catalog.db"));

const COLUMNS = ["id", "kind", "project", "title", "location", "mode", "unit", "hash", "size", "status", "missing", "inbox",
  "supersedes", "createdAt", "updatedAt", "closedAt", "meta"] as const;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, project TEXT NOT NULL, title TEXT NOT NULL, location TEXT NOT NULL,
  mode TEXT NOT NULL, unit TEXT NOT NULL, hash TEXT, size INTEGER, status TEXT NOT NULL,
  missing INTEGER NOT NULL, inbox INTEGER NOT NULL, supersedes TEXT,
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, closedAt TEXT, meta TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS items_live_location ON items(location) WHERE status <> 'deleted';
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, detail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_item ON events(item);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

type Row = Record<string, string | number | null>;

const toRow = (i: Item): Row => ({ ...i, missing: i.missing ? 1 : 0, inbox: i.inbox ? 1 : 0, meta: JSON.stringify(i.meta) });
const toItem = (r: Row): Item => ({ ...r, missing: r.missing === 1, inbox: r.inbox === 1, meta: JSON.parse(r.meta as string) }) as unknown as Item;

/** SQLite's own words for a file that is damaged (11) or is no database (26). */
function tellDamaged(dir: string, e: unknown): void {
  const { errcode } = e as { errcode?: number };
  if (errcode !== undefined && [11, 26].includes(errcode & 0xff)) reportFault({ area: "documents", what: "the catalog of the documents is damaged", error: e, first: true, once: dir });
}

/** Two processes that create the catalog together: SQLite refuses this switch at once, without honouring busy_timeout. */
function useWal(db: DatabaseSyncType, busyMs: number): void {
  const until = Date.now() + busyMs;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode=WAL");
      return;
    } catch (e) {
      if ((e as { errcode?: number }).errcode !== 5 || Date.now() >= until) throw e; // 5: SQLITE_BUSY
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

/** `dir` defaults to <workspaceRoot()>/.catalog; ":memory:" keeps everything off the disk. readOnly throws when there is no catalog. */
export function openStore(dir: string = catalogDir(), o: { readOnly?: boolean; busyMs?: number } = {}): Store {
  const { DatabaseSync } = requireSqlite(); // before anything is created on disk
  const memory = dir === ":memory:";
  if (!memory && !o.readOnly) fs.mkdirSync(dir, { recursive: true });
  const db: DatabaseSyncType = new DatabaseSync(memory ? dir : path.join(dir, "catalog.db"), { readOnly: o.readOnly ?? false });
  db.exec(`PRAGMA busy_timeout=${o.busyMs ?? 5000}`);

  // One line per document that was filed, sorted or moved, for people to read; written once the change is in the database.
  const filed: string[] = [];
  const flush = () => {
    const lines = filed.splice(0);
    if (memory || !lines.length) return;
    try { fs.appendFileSync(path.join(dir, FILING_LOG), lines.join("")); } catch { /* harmless: the event log in the database has it too */ }
  };

  let inTx = false;
  const transaction = <T>(fn: () => T): T => {
    if (inTx) return fn();
    db.exec("BEGIN IMMEDIATE");
    inTx = true;
    try {
      const out = fn();
      db.exec("COMMIT");
      flush();
      return out;
    } catch (e) {
      filed.length = 0;
      db.exec("ROLLBACK");
      throw e;
    } finally {
      inTx = false;
    }
  };

  try {
    if (o.readOnly) db.exec("SELECT 1 FROM sqlite_master");
    else {
      useWal(db, o.busyMs ?? 5000);
      db.exec("PRAGMA synchronous=NORMAL");
      transaction(() => db.exec(SCHEMA));
    }
  } catch (e) {
    tellDamaged(dir, e);
    throw e;
  }

  const insertItem = o.readOnly ? null : db.prepare(`INSERT INTO items (${COLUMNS.join(",")}) VALUES (${COLUMNS.map((c) => ":" + c).join(",")})`);
  const updateItem = o.readOnly ? null : db.prepare(`UPDATE items SET ${COLUMNS.slice(1).map((c) => `${c}=:${c}`).join(",")} WHERE id=:id`);
  const insertEvent = o.readOnly ? null : db.prepare("INSERT INTO events (item, type, at, by, detail) VALUES (?, ?, ?, ?, ?)");
  const byId = db.prepare("SELECT * FROM items WHERE id = ?");
  const byLoc = db.prepare("SELECT * FROM items WHERE location = ? AND status <> 'deleted'");
  const record = (id: string, type: EventType, by: string, detail: Record<string, unknown>) => {
    const at = new Date().toISOString();
    insertEvent!.run(id, type, at, by, JSON.stringify(detail));
    const what = FILED[type], i = what && get(id);
    if (i) filed.push([at, what, i.id, i.kind, i.location, ...(detail.from ? [`from ${detail.from}`] : []), `by ${by}`].map((f) => f.replace(/[\t\n]/g, " ")).join("\t") + "\n");
  };

  const get = (id: string) => {
    const r = byId.get(id) as Row | undefined;
    return r && toItem(r);
  };

  return {
    insert: (item, by) => transaction(() => {
      insertItem!.run(toRow(item));
      record(item.id, "created", by, {});
    }),
    update: (id, patch, type, by, detail = {}) => transaction(() => {
      const old = get(id);
      if (!old) throw new Error(`no item ${id}`);
      const next: Item = { ...old, ...patch, id };
      if (("hash" in patch || "size" in patch) && !patch.updatedAt) next.updatedAt = new Date().toISOString();
      updateItem!.run(toRow(next));
      record(id, type, by, detail);
      return next;
    }),
    get,
    byLocation: (location) => {
      const r = byLoc.get(location) as Row | undefined;
      return r && toItem(r);
    },
    list: (f = {}) => {
      const where: string[] = [];
      const args: (string | number)[] = [];
      if (f.kind !== undefined) { where.push("kind = ?"); args.push(f.kind); }
      if (f.project !== undefined) { where.push("project = ?"); args.push(f.project); }
      if (f.status) { where.push(`status IN (${f.status.map(() => "?").join(",")})`); args.push(...f.status); }
      if (f.inbox !== undefined) { where.push("inbox = ?"); args.push(f.inbox ? 1 : 0); }
      if (f.missing !== undefined) { where.push("missing = ?"); args.push(f.missing ? 1 : 0); }
      const sql = `SELECT * FROM items${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updatedAt DESC, id`;
      return (db.prepare(sql).all(...args) as Row[]).map(toItem);
    },
    events: (id) => {
      const rows = (id === undefined
        ? db.prepare("SELECT * FROM events ORDER BY seq").all()
        : db.prepare("SELECT * FROM events WHERE item = ? ORDER BY seq").all(id)) as Row[];
      return rows.map((r) => ({ ...r, detail: JSON.parse(r.detail as string) }) as unknown as CatalogEvent);
    },
    getState: (key) => (db.prepare("SELECT value FROM state WHERE key = ?").get(key) as { value: string } | undefined)?.value,
    setState: (key, value) => {
      db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    },
    transaction,
    close: () => db.close(),
  };
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
/** "w" + 7 characters. Never reused: it is the identity other modules cite. */
export const mintId = () => "w" + Array.from({ length: 7 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** Who made a change: the crew task, else the session, else the user. */
export function actor(env: NodeJS.ProcessEnv = process.env, sessionId?: string): string {
  if (env.SQUADRANT_CREW_TASK_ID) return `crew:${env.SQUADRANT_CREW_TASK_ID}`;
  if (sessionId) return `session:${sessionId}`;
  return `user:${env.USER ?? "unknown"}`;
}

// How long items are kept: expiry, the daily reconcile, the delete list, and the numbers for status.
import fs from "node:fs";
import path from "node:path";
import { locate, type Ctx } from "./catalog.js";
import { fingerprint } from "./fingerprint.js";
import type { Kinds } from "./kinds.js";
import { writePage } from "./page.js";
import { scan, type ScanReport } from "./scan.js";
import type { Item } from "./types.js";

export const RECONCILE_STATE_KEY = "last_reconcile";
const SUMMARY_KEY = "summary";
const DAY = 86_400_000;

const retentionOf = (kinds: Kinds, kind: string) => (Object.hasOwn(kinds.kinds, kind) ? kinds.kinds[kind].retention : "keep");

/** When an item's time is up. null = kept for good. */
export function expiresAt(item: Item, kinds: Kinds): Date | null {
  const r = retentionOf(kinds, item.kind);
  if (r === "keep") return null;
  if (item.closedAt && r.closed_days !== undefined) return new Date(Date.parse(item.closedAt) + r.closed_days * DAY);
  return new Date(countsFrom(item) + r.fallback_days * DAY);
}

/** When an item gets on the delete list. null = never. */
export function deletesAt(item: Item, kinds: Kinds): Date | null {
  const r = retentionOf(kinds, item.kind);
  if (r === "keep") return null;
  if (r.then === "delete") return expiresAt(item, kinds);
  if (r.delete_days === undefined) return null;
  const from = item.closedAt && r.closed_days !== undefined ? Date.parse(item.closedAt) : countsFrom(item);
  return new Date(from + r.delete_days * DAY);
}

/** The moment an item that was never closed counts its days from. */
export const countsFrom = (item: Item) => Math.max(Date.parse(item.createdAt), Date.parse(item.updatedAt));

/** Past its time, and not touched since: someone who edits an expired document still wants it. */
function isOver(ctx: Ctx, item: Item): boolean {
  const end = expiresAt(item, ctx.kinds);
  return end !== null && end <= ctx.now() && Date.parse(item.updatedAt) <= end.getTime();
}

function isDue(ctx: Ctx, item: Item): boolean {
  const at = deletesAt(item, ctx.kinds);
  return at !== null && at <= ctx.now() && isOver(ctx, item);
}

/** On the delete list as far as the catalog knows; sweep looks at the disk again before it acts. */
export function isDeletable(ctx: Ctx, i: Item): boolean {
  return i.status === "expired" && i.mode === "managed" && !i.missing && isDue(ctx, i);
}

export function formatSize(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${Math.round(b / 1024)} KB`;
  if (b < 1024 ** 3) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${(b / 1024 ** 3).toFixed(1)} GB`;
}

export interface CatalogStatus {
  byKind: Record<string, Record<string, number>>;
  inbox: number;
  proposedKinds: Record<string, number>;
  deletable: { count: number; bytes: number };
  /** Ids of current files with identical content. */
  duplicates: string[][];
  lastReconcile: string | null;
  summary: string | null;
  /** A sentence when the inbox is worth a tidy. */
  tidy: string | null;
}

function tidyHint(inbox: Item[]): string | null {
  const folders = new Map<string, number>();
  for (const i of inbox) if (i.mode !== "url") folders.set(path.dirname(i.location), (folders.get(path.dirname(i.location)) ?? 0) + 1);
  const most = Math.max(0, ...folders.values());
  if (inbox.length < 25 && most < 5) return null;
  return `Worth a tidy: ${inbox.length} to sort${most < 5 ? "" : `, ${most} of them in one folder`}. Ask a session to use the workspace-tidy skill.`;
}

export function status(ctx: Ctx): CatalogStatus {
  const byKind: Record<string, Record<string, number>> = {};
  const proposedKinds: Record<string, number> = {};
  const deletable = { count: 0, bytes: 0 };
  const same = new Map<string, string[]>();
  const inbox: Item[] = [];
  for (const i of ctx.store.list()) {
    (byKind[i.kind] ??= {})[i.status] = (byKind[i.kind][i.status] ?? 0) + 1;
    if (i.status === "deleted") continue;
    if (i.inbox) {
      inbox.push(i);
      if (i.meta.proposed_kind) proposedKinds[i.meta.proposed_kind] = (proposedKinds[i.meta.proposed_kind] ?? 0) + 1;
    }
    if (isDeletable(ctx, i)) { deletable.count++; deletable.bytes += i.size ?? 0; }
    if (i.status === "current" && !i.missing && i.size && i.hash?.startsWith("sha256:")) same.set(i.hash, [...(same.get(i.hash) ?? []), i.id]);
  }
  return {
    byKind, inbox: inbox.length, tidy: tidyHint(inbox), proposedKinds, deletable, duplicates: [...same.values()].filter((g) => g.length > 1),
    lastReconcile: ctx.store.getState(RECONCILE_STATE_KEY) ?? null, summary: ctx.store.getState(SUMMARY_KEY) || null,
  };
}

/** The daily pass: scan, then expire or restore, then refresh the page on disk. Deletes nothing. */
export function reconcile(ctx: Ctx): { scan: ScanReport; expired: number; restored: number; summary: string | null } {
  // First, so a second caller that checks the time does not start another run beside this one.
  ctx.store.setState(RECONCILE_STATE_KEY, ctx.now().toISOString());
  const report = scan(ctx);
  let expired = 0, restored = 0;
  const summary = ctx.store.transaction(() => {
    for (const i of ctx.store.list({ status: ["current", "expired"] })) {
      const over = isOver(ctx, i);
      if (over && i.status === "current") { ctx.store.update(i.id, { status: "expired" }, "expired", ctx.by); expired++; }
      if (!over && i.status === "expired") { ctx.store.update(i.id, { status: "current" }, "updated", ctx.by, { restored: true }); restored++; }
    }
    const s = status(ctx);
    const kinds = Object.keys(s.proposedKinds).length;
    const line = [s.inbox && `${s.inbox} in inbox`, kinds && `${kinds} kinds proposed`, s.deletable.count && `${formatSize(s.deletable.bytes)} ready to delete`].filter(Boolean).join(", ");
    ctx.store.setState(SUMMARY_KEY, line);
    return line || null;
  });
  writePage(ctx);
  return { scan: report, expired, restored, summary };
}

/** Lists what may go; with apply, in a terminal, deletes it (only: just these ids, the ones the operator saw). With deleteItem, the only code in the package that removes a catalogued file. */
export function sweep(ctx: Ctx, o: { apply: boolean; isTTY: boolean; only?: ReadonlySet<string> }): { items: Item[]; bytes: number; deleted: number } {
  if (o.apply && !o.isTTY) throw new Error("sweep --apply must be run by the operator in a terminal");
  const live = ctx.store.list({ status: ["current", "superseded", "expired"] });
  const holdsAnother = (i: Item) => i.unit === "folder" && live.some((x) => x.id !== i.id && x.location.startsWith(i.location + path.sep));
  const items = live.filter((i) => (!o.only || o.only.has(i.id)) && isDeletable(ctx, i) && !holdsAnother(i) && untouchedOnDisk(ctx, i));
  let deleted = 0;
  if (o.apply) {
    for (const i of items) {
      if (!untouchedOnDisk(ctx, i)) continue;
      fs.rmSync(i.location, { recursive: true });
      ctx.store.update(i.id, { status: "deleted" }, "deleted", ctx.by, { bytes: i.size ?? 0 });
      deleted++;
    }
  }
  return { items, bytes: items.reduce((a, i) => a + (i.size ?? 0), 0), deleted };
}

/**
 * The operator's Delete on one document, whatever its kind or age: what is on disk is removed for good, outside the
 * workspace too. A link, or a document whose file is already gone, only leaves the catalog.
 */
export function deleteItem(ctx: Ctx, i: Item): void {
  if (i.mode !== "url" && fs.lstatSync(i.location, { throwIfNoEntry: false })) {
    const at = locate(ctx, i.location);
    if (at?.location !== i.location || at.rel === at.root.project) throw new Error(`${i.location} is not a document inside a known folder; delete it by hand`);
    if (at.root.files) throw new Error("A squadrant module keeps this file; it can only be read here");
    const inside = ctx.store.list({ status: ["current", "superseded", "expired"] })
      .filter((x) => x.id !== i.id && x.location.startsWith(i.location + path.sep)).length;
    if (inside) throw new Error(`This folder holds ${inside} other document${inside === 1 ? "" : "s"}; delete ${inside === 1 ? "it" : "them"} first`);
    fs.rmSync(i.location, { recursive: true });
  }
  ctx.store.update(i.id, { status: "deleted", inbox: false }, "deleted", ctx.by, { bytes: i.size ?? 0 });
}

/** The disk may know more than the catalog: still at its own place under a root, and not modified after it expired. */
function untouchedOnDisk(ctx: Ctx, i: Item): boolean {
  const at = locate(ctx, i.location);
  if (!fs.existsSync(i.location) || at?.location !== i.location || at.mode !== "managed" || at.rel === at.root.project) return false;
  const mtime = fingerprint(i.location).mtime.toISOString();
  return isDue(ctx, mtime > i.updatedAt ? { ...i, updatedAt: mtime } : i);
}

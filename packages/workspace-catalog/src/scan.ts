// Brings the catalog in line with what is on disk. Reads files, never changes one.
import fs from "node:fs";
import path from "node:path";
import { workspaceRoot } from "@squadrant/shared";
import { changedAt, diskSpelling, freshItem, isSkipped, isWhole, locate, rememberInner, rootMode, unscanned, type Ctx, type Typed } from "./catalog.js";
import { fingerprint, listFiles, type Fingerprint } from "./fingerprint.js";
import { classify, SKIP_NAMES, type Root } from "./kinds.js";
import { deletesAt } from "./retention.js";
import { openStore } from "./store.js";
import type { Item } from "./types.js";

export interface ScanReport {
  created: number; updated: number; moved: number; missing: number; found: number; reclassified: number;
  /** Totals after the scan, not changes. */
  inbox: number; byKind: Record<string, number>;
  /** Folders at the workspace root that belong to no configured project. */
  unknownDirs: string[];
  unreadable: string[];
}

/** State key: JSON of the last scan's time and change counts. */
export const SCAN_STATE_KEY = "last_scan";

interface Seen { location: string; project: string; mode: "managed" | "linked"; root: Root; kind: string; inbox: boolean; fp: Fingerprint; }

export function scan(ctx: Ctx, o: { dryRun?: boolean; project?: string } = {}): ScanReport {
  if (o.dryRun) {
    const store = openStore(":memory:");
    try {
      store.transaction(() => {
        for (const i of ctx.store.list()) {
          store.insert(i, ctx.by);
          store.setState(unscanned(i.id), ctx.store.getState(unscanned(i.id)) ?? "");
        }
      });
      return scan({ ...ctx, store }, { project: o.project });
    } finally {
      store.close();
    }
  }
  const roots = ctx.roots.filter((r) => o.project === undefined || r.project === o.project);
  if (o.project !== undefined && !roots.length) throw new Error(`unknown project "${o.project}"`);

  // Read the disk first, without holding the write lock; compare and write in one transaction after.
  const { seen, unreadable, opened, empty } = look(ctx, roots);
  const n = { created: 0, updated: 0, moved: 0, missing: 0, found: 0, reclassified: 0 };
  return ctx.store.transaction(() => {
    n.moved += respell(ctx);
    const live = ctx.store.list({ status: ["current", "superseded", "expired"] });
    const byLocation = new Map(live.map((i) => [i.location, i]));
    const fresh = [...seen.values()].filter((s) => !byLocation.has(s.location));
    // Places that a hook or `add` listed since the last scan: to this scan they are as new as the fresh ones.
    const listedSince = [...seen.values()].filter((s) => {
      const i = byLocation.get(s.location);
      return i && ctx.store.getState(unscanned(i.id));
    });

    for (const s of seen.values()) {
      let i = byLocation.get(s.location);
      if (!i) continue;
      if (i.missing) { i = ctx.store.update(i.id, { missing: false }, "found", ctx.by); n.found++; }
      if (i.hash !== s.fp.hash) {
        ctx.store.update(i.id, { hash: s.fp.hash, size: s.fp.size, unit: s.fp.unit, updatedAt: changedAt(ctx, s.fp, i) }, "updated", ctx.by);
        n.updated++;
      }
    }

    const mine = (i: Item) => i.mode !== "url" && (o.project === undefined || i.project === o.project) && !seen.has(i.location);
    const gone = live.filter((i) => mine(i) && !unreadable.some((u) => i.location === u || i.location.startsWith(u + path.sep)) && (empty.has(i.location) || !fs.existsSync(i.location)));
    const arrived = [...fresh, ...listedSince];
    const moved = matchMoves(gone, arrived);
    const within = matchInside(gone.filter((i) => !moved.has(i)), arrived, byLocation, unreadable);
    for (const i of gone) {
      const to = moved.get(i) ?? within.get(i);
      const listed = to && byLocation.get(to.location);
      // One that was added as the newer version of the old one is not the old one moved.
      if (to && listed?.supersedes !== i.id) {
        const said = listed && takeOver(ctx, i.id, listed.id);
        ctx.store.update(i.id, { ...said, location: to.location, project: to.project, mode: to.mode, missing: false }, "moved", ctx.by, { from: i.location, to: to.location });
        n.moved++;
      } else {
        if (!i.missing) { ctx.store.update(i.id, { missing: true }, "missing", ctx.by); n.missing++; }
        // Nobody sorted it and nothing is left of it: kept, it would stay in the inbox for good.
        if (i.inbox && !i.meta.proposed_kind) ctx.store.update(i.id, { status: "deleted", inbox: false }, "deleted", ctx.by, { reason: "gone from disk before it was sorted" });
      }
    }
    const taken = new Set(moved.values());
    for (const s of fresh) {
      if (taken.has(s)) continue;
      ctx.store.insert(freshItem(s, s.kind, s.inbox, s.fp), ctx.by);
      n.created++;
    }
    for (const s of seen.values()) if (s.fp.inner) rememberInner(ctx.store, ctx.store.byLocation(s.location)!.id, s.fp.inner);
    for (const s of listedSince) ctx.store.setState(unscanned(byLocation.get(s.location)!.id), "");

    dropLeftOut(ctx, live.filter((i) => mine(i) && !gone.includes(i)));
    n.reclassified = unsortGone(ctx) + sortInbox(ctx, seen);
    foldIntoFolders(ctx, [...live.filter((i) => mine(i) && !gone.includes(i)), ...within.keys()], seen);
    // An unsorted folder the current rules opened: what is in it has its own entries now.
    for (const i of live) {
      if (!i.inbox || !mine(i) || gone.includes(i) || !opened.has(i.location)) continue;
      ctx.store.update(i.id, { status: "deleted", inbox: false }, "deleted", ctx.by, { reason: "the rules now cover these files with other items; nothing was removed from disk" });
    }

    const byKind: Record<string, number> = {};
    let inbox = 0;
    for (const i of ctx.store.list({ status: ["current", "superseded", "expired"] })) {
      byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
      if (i.inbox) inbox++;
    }
    ctx.store.setState(SCAN_STATE_KEY, JSON.stringify({ at: ctx.now().toISOString(), ...n }));
    return { ...n, inbox, byKind, unknownDirs: unknownDirs(ctx), unreadable };
  });
}

export interface Place { location: string; rel: string; isDir: boolean; root: Root; mode: "managed" | "linked"; kind: string; inbox: boolean; }

/** Visits everything on disk that is one document, and says which folders it walked into. Reads names only. */
export function eachPlace(ctx: Ctx, roots: Root[], visit: (p: Place) => void): { opened: Set<string>; unreadable: string[] } {
  const seen = new Set<string>(), opened = new Set<string>();
  const unreadable: string[] = [];
  // Also under the spelling on disk, so a folder renamed only in case is still one document.
  const whole = new Map(ctx.store.list({ status: ["current", "superseded", "expired"] }).filter(isWhole)
    .flatMap((i) => [[i.location, i], [diskSpelling(ctx, i.location) ?? i.location, i]]));
  const rootSet = new Set(ctx.roots.map((r) => r.path));
  for (const root of roots) {
    const mode = rootMode(root);
    const walk = (dir: string, rel: string): void => {
      opened.add(dir);
      for (const e of attempt(unreadable, dir, () => fs.readdirSync(dir, { withFileTypes: true })) ?? []) {
        const isDir = e.isDirectory();
        const location = path.join(dir, e.name), r = `${rel}/${e.name}`;
        if ((!isDir && !e.isFile()) || isSkipped(r, mode, root, isDir) || rootSet.has(location) || seen.has(location)) continue;
        const cls = (isDir && whole.get(location)) || classify(r, isDir, ctx.kinds, root);
        if (!cls) { walk(location, r); continue; }
        seen.add(location);
        visit({ location, rel: r, isDir, root, mode, kind: cls.kind, inbox: cls.inbox });
      }
    };
    walk(root.path, root.project);
  }
  return { opened, unreadable };
}

function attempt<T>(unreadable: string[], p: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (e) {
    // harmless: what cannot be read goes back to the caller in `unreadable`
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unreadable.push(p); // ENOENT: gone while we looked
    return undefined;
  }
}

/** Every document under these roots with its fingerprint, plus the folders walked into and the unsorted ones with no file. */
function look(ctx: Ctx, roots: Root[]): { seen: Map<string, Seen>; opened: Set<string>; empty: Set<string>; unreadable: string[] } {
  const seen = new Map<string, Seen>(), empty = new Set<string>(), unread: string[] = [];
  const { opened, unreadable } = eachPlace(ctx, roots, ({ location, root, mode, kind, inbox }) => {
    const fp = attempt(unread, location, () => fingerprint(location));
    if (!fp) return;
    // A folder tree with no file is no document to sort. One with a proposed kind waits for the operator.
    const bare = inbox && fp.unit === "folder" && !fp.size && !listFiles(location).length && !ctx.store.byLocation(location)?.meta.proposed_kind;
    if (bare) empty.add(location);
    else seen.set(location, { location, project: root.project, mode, root, kind, inbox, fp });
  });
  return { seen, opened, empty, unreadable: [...unreadable, ...unread] };
}

/**
 * An entry whose path is spelled otherwise than the disk has it (case, form of an accent) is for the same file: it takes the
 * disk's spelling. Where the file has an entry under that spelling too, that one stays, with what was set only on the other.
 * Every entry, also one the walk does not visit: a file listed inside a folder that is one document.
 */
function respell(ctx: Ctx): number {
  let moved = 0;
  for (const i of ctx.store.list({ status: ["current", "superseded", "expired"] })) {
    const to = i.mode === "url" ? null : diskSpelling(ctx, i.location);
    if (!to) continue;
    const kept = ctx.store.byLocation(to);
    if (!kept) {
      ctx.store.update(i.id, { location: to }, "moved", ctx.by, { from: i.location, to });
      moved++;
      continue;
    }
    const meta = { ...i.meta, ...kept.meta };
    const sorted = kept.inbox && !i.inbox;
    if (sorted) delete meta.proposed_kind;
    ctx.store.update(kept.id, { meta, ...(sorted ? { kind: i.kind, inbox: false } : {}) }, sorted ? "reclassified" : "updated", ctx.by, { same: i.id });
    ctx.store.update(i.id, { status: "deleted", inbox: false }, "deleted", ctx.by, { reason: "a second entry for one file, spelled otherwise; nothing was removed from disk", same: kept.id });
  }
  return moved;
}

/**
 * A hook or `add` gave the new place of a moved document an entry before this scan. That entry goes, and what was said
 * there goes to the old entry: its version links are made here, the rest is returned.
 */
function takeOver(ctx: Ctx, oldId: string, listedId: string): Partial<Item> {
  const old = ctx.store.get(oldId)!, listed = ctx.store.get(listedId)!;
  const typed = JSON.parse(ctx.store.getState(unscanned(listedId)) || "{}") as Typed;
  // Said between the two entries, it was said of one document about itself: such a link goes, not over to the old entry.
  if (old.supersedes === listedId) ctx.store.update(oldId, { supersedes: null }, "updated", ctx.by, { same: listedId });
  const pointing = ctx.store.list().filter((i) => i.supersedes === listedId && i.id !== oldId);
  const newer = pointing.filter((i) => i.status !== "deleted");
  ctx.store.update(listedId, { status: "deleted", inbox: false, supersedes: null }, "deleted", ctx.by, { reason: "the moved document keeps its old entry; nothing was removed from disk", same: oldId });
  if (listed.supersedes) putAbove(ctx, oldId, listed.supersedes);
  for (const n of newer) {
    ctx.store.update(n.id, { supersedes: null }, "updated", ctx.by, { same: listedId });
    // On top of the versions the old entry already has, so that no version has two newer ones.
    let top = oldId;
    for (let i: Item | undefined; (i = ctx.store.list().find((x) => x.supersedes === top)); ) top = i.id;
    putAbove(ctx, n.id, top);
  }
  // A newer one that was deleted since: the old entry stays replaced by it, unless another is above by now.
  for (const n of pointing.filter((i) => i.status === "deleted")) {
    const free = !ctx.store.list().some((x) => x.supersedes === oldId) && !lineFrom(ctx, oldId).some((i) => i.id === n.id);
    ctx.store.update(n.id, { supersedes: free ? oldId : null }, "updated", ctx.by, { same: listedId });
    if (free) ctx.store.update(oldId, { status: "superseded" }, "superseded", ctx.by, { by_item: n.id });
  }
  if (listed.supersedes === oldId && !newer.length) ctx.store.update(oldId, { status: "current" }, "updated", ctx.by, { same: listedId });
  const meta = { ...old.meta, ...listed.meta };
  if (typed.kind ? !listed.meta.proposed_kind : !old.inbox) delete meta.proposed_kind;
  return {
    meta,
    ...(typed.kind ? { kind: listed.kind, inbox: listed.inbox } : {}),
    ...(typed.title ? { title: listed.title } : {}),
    closedAt: old.closedAt ?? listed.closedAt,
  };
}

/** A document and the versions under it, newest first. */
function lineFrom(ctx: Ctx, id: string): Item[] {
  const line: Item[] = [];
  for (let i = ctx.store.get(id); i; i = i.supersedes ? ctx.store.get(i.supersedes) : undefined) line.push(i);
  return line;
}

/**
 * Makes one document the newer version of another, without a loop: what it replaced itself stays below in the line.
 * A deleted one keeps its place in a line and stays deleted. The copy a check works on does not hold it at all.
 */
function putAbove(ctx: Ctx, newerId: string, olderId: string): void {
  // Already so, or one and the same: a link made now would close a loop.
  if (lineFrom(ctx, newerId).some((i) => i.id === olderId)) return;
  const line = lineFrom(ctx, olderId);
  const below = ctx.store.get(newerId)!.supersedes;
  const above = line.find((i) => i.supersedes === newerId);
  // It was an older version of that one: it leaves its old spot and goes on top, where nothing replaces it.
  if (above) {
    ctx.store.update(above.id, { supersedes: below }, "updated", ctx.by, { supersedes: below });
    ctx.store.update(newerId, { status: "current" }, "updated", ctx.by, { restored: true });
  } else if (below && line.length) ctx.store.update(line.at(-1)!.id, { supersedes: below }, "updated", ctx.by, { supersedes: below });
  ctx.store.update(newerId, { supersedes: olderId }, "updated", ctx.by, { supersedes: olderId });
  if (line.length && line[0].status !== "deleted") ctx.store.update(olderId, { status: "superseded" }, "superseded", ctx.by, { by_item: newerId });
}

/** Entries for files an outside root now leaves out (a `skip` line added later) go; the files stay. */
function dropLeftOut(ctx: Ctx, unseen: Item[]): void {
  const narrow = ctx.roots.filter((r) => r.skip || r.files);
  for (const i of unseen.filter((i) => narrow.some((r) => i.location.startsWith(r.path + path.sep)))) {
    const at = locate(ctx, i.location);
    if (!at || !isSkipped(at.rel, at.mode, at.root, i.unit === "folder")) continue;
    ctx.store.update(i.id, { status: "deleted", inbox: false }, "deleted", ctx.by, { reason: "its place leaves it out; nothing was removed from disk" });
  }
}

/**
 * A folder that is one document takes over the entries of what is in it. Each old entry stays in the database with its
 * title, notes, kind and history, and both sides say where it went.
 * One with a kind that is never on the delete list stays beside a folder that can be: sweep keeps a folder that holds it.
 */
function foldIntoFolders(ctx: Ctx, items: Item[], seen: Map<string, Seen>): void {
  for (const { id } of items) {
    const i = ctx.store.get(id)!;
    const parent = i.status === "deleted" ? undefined : seenParent(i.location, seen);
    if (!parent) continue;
    const folder = ctx.store.byLocation(parent.location)!;
    if (!i.inbox && (locate(ctx, i.location)?.root !== parent.root || (deletesAt(folder, ctx.kinds) && !deletesAt(i, ctx.kinds)))) continue;
    ctx.store.update(i.id, { status: "deleted", inbox: false }, "deleted", ctx.by, { reason: "its folder is one document now; nothing was removed from disk", into: folder.id });
    ctx.store.update(folder.id, {}, "updated", ctx.by, { folded: i.id, title: i.title, kind: i.kind });
  }
}

const sure = (hash: string | null, size: number | null) => (hash && size && !hash.startsWith("meta:") ? hash : null);

/** Pairs a vanished item with a new path of the same content, only when there is exactly one of each. */
function matchMoves(gone: Item[], fresh: Seen[]): Map<Item, Seen> {
  const group = <T>(list: T[], key: (t: T) => string | null) => {
    const m = new Map<string, T[]>();
    for (const t of list) { const k = key(t); if (k) m.set(k, [...(m.get(k) ?? []), t]); }
    return m;
  };
  const to = group(fresh, (s) => sure(s.fp.hash, s.fp.size));
  const out = new Map<Item, Seen>();
  for (const [hash, items] of group(gone, (i) => sure(i.hash, i.size))) {
    const targets = to.get(hash);
    if (items.length === 1 && targets?.length === 1) out.set(items[0], targets[0]);
  }
  return out;
}

type Target = Pick<Seen, "location" | "project" | "mode">;

/**
 * A vanished file whose content is now in exactly one place, inside a folder that no scan has seen
 * as one document: the folder was moved by hand. The entry follows its file there, and the folder takes it over as it does any other.
 */
function matchInside(gone: Item[], fresh: Seen[], taken: Map<string, Item>, unreadable: string[]): Map<Item, Target> {
  const wanted = gone.filter((i) => sure(i.hash, i.size));
  const out = new Map<Item, Target>();
  if (!wanted.length) return out;
  const sizes = new Set(wanted.map((i) => i.size));
  const found = new Map<string, Target[]>();
  const add = (hash: string, t: Target) => found.set(hash, [...(found.get(hash) ?? []), t]);
  for (const s of fresh) {
    if (s.fp.unit === "file") { add(s.fp.hash, s); continue; }
    for (const rel of attempt(unreadable, s.location, () => listFiles(s.location)) ?? []) {
      const location = path.join(s.location, rel);
      const hash = attempt(unreadable, location, () => (sizes.has(fs.statSync(location).size) ? fingerprint(location).hash : undefined));
      if (hash && !taken.has(location)) add(hash, { location, project: s.project, mode: s.mode });
    }
  }
  for (const i of wanted) {
    const targets = found.get(i.hash!);
    if (targets?.length === 1 && wanted.filter((x) => x.hash === i.hash).length === 1) out.set(i, targets[0]);
  }
  return out;
}

/** Items whose kind is no longer in the file go back to the inbox with the old name as the proposal, so they return when it does. */
function unsortGone(ctx: Ctx): number {
  const gone = ctx.store.list({ status: ["current", "superseded", "expired"] }).filter((i) => !Object.hasOwn(ctx.kinds.kinds, i.kind));
  for (const i of gone) {
    ctx.store.update(i.id, { kind: "unsorted", inbox: true, meta: { ...i.meta, proposed_kind: i.kind } }, "reclassified", ctx.by, { from: i.kind, to: "unsorted" });
  }
  return gone.length;
}

/** Inbox items whose proposed kind now exists, or (with no proposal) that a rule now recognises. */
function sortInbox(ctx: Ctx, seen: Map<string, Seen>): number {
  let count = 0;
  for (const i of ctx.store.list({ inbox: true, status: ["current", "superseded", "expired"] })) {
    const { proposed_kind: proposed, ...meta } = i.meta;
    const kind = proposed ? (Object.hasOwn(ctx.kinds.kinds, proposed) ? proposed : undefined) : seen.get(i.location)?.kind;
    if (!kind || kind === "unsorted") continue;
    ctx.store.update(i.id, { kind, inbox: false, meta }, "reclassified", ctx.by, { from: i.kind, to: kind });
    count++;
  }
  return count;
}

function seenParent(location: string, seen: Map<string, Seen>): Seen | undefined {
  for (let d = path.dirname(location); d !== path.dirname(d); d = path.dirname(d)) if (seen.has(d)) return seen.get(d);
  return undefined;
}

function unknownDirs(ctx: Ctx): string[] {
  const top = workspaceRoot();
  if (!fs.existsSync(top)) return [];
  const known = new Set(ctx.roots.map((r) => path.resolve(r.path)));
  return fs.readdirSync(top, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !SKIP_NAMES.has(e.name) && !known.has(path.resolve(top, e.name))).map((e) => e.name).sort();
}

// Everything a session or the operator does to one item: add, find, show, supersede, close, snapshot, new path.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, workspaceRoot } from "@squadrant/shared";
import { fingerprint, innerOf, listFiles, type Fingerprint, type Inner } from "./fingerprint.js";
import { classify, CORE_OWNED, decide, featureOf, folderOf, isFolderKind, leftOut, SKIP_NAMES, STAGING, unitOf, type Kinds, type Root } from "./kinds.js";
import { movedOutOf, movedTo } from "./move.js";
import { catalogDir, mintId, type Store } from "./store.js";
import type { CatalogEvent, Item } from "./types.js";

export interface Ctx { store: Store; kinds: Kinds; roots: Root[]; by: string; now: () => Date; }
export interface Located { root: Root; rel: string; mode: "managed" | "linked"; location: string; }

const inside = (dir: string, p: string) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
/** Equal for two ways to write one path on a disk that ignores case or the form of an accent. */
export const loose = (p: string) => p.normalize("NFC").toLowerCase();

/** True for what is inside the folder, however the two paths are spelled: the guard before a folder is removed. */
export const holds = (folder: string, p: string) => loose(p).startsWith(loose(folder) + path.sep);

/**
 * Resolves symlinks and gives the spelling on disk, so one file has one path on a disk that ignores case or the form of an accent
 * (only the native realpath does). For a path that does not exist, the same for its nearest existing parent.
 */
const real = (p: string): string => {
  try { return fs.realpathSync.native(p); } catch { /* harmless: a path that is not there yet; its parent is resolved */ return path.dirname(p) === p ? p : path.join(real(path.dirname(p)), path.basename(p)); }
};

/** A root of kinds.yaml is linked wherever it is: nothing in it is ever on the delete list. */
export const rootMode = (root: Root): "managed" | "linked" => (!root.listed && inside(path.resolve(workspaceRoot()), path.resolve(root.path)) ? "managed" : "linked");

/** The root a path belongs to (the deepest one). Symlinks are resolved, so a link that leads out of a root is not under it. */
export function locate(ctx: Pick<Ctx, "roots">, abs: string): Located | null {
  const target = real(abs);
  let best: { root: Root; base: string } | null = null;
  for (const root of ctx.roots) {
    const base = real(root.path);
    if (inside(base, target) && (!best || base.length > best.base.length)) best = { root, base };
  }
  if (!best) return null;
  const sub = path.relative(best.base, target);
  const rel = sub ? `${best.root.project}/${sub.split(path.sep).join("/")}` : best.root.project;
  return { root: best.root, rel, mode: rootMode(best.root), location: path.join(best.root.path, sub) };
}

/** The path as the disk spells it, when only the spelling differs; null for a path that is right, or one that leads elsewhere (a symlink). */
export function diskSpelling(ctx: Pick<Ctx, "roots">, p: string): string | null {
  const at = locate(ctx, p);
  return at && at.location !== p && loose(at.location) === loose(p) ? at.location : null;
}

/** True for what the catalog leaves alone: tool folders anywhere, squadrant's own state directly under a project, and what the root leaves out. */
export const isSkipped = (rel: string, mode: "managed" | "linked", root: Root, isDir = false) => {
  const segs = rel.split("/").slice(1);
  return segs.some((s) => SKIP_NAMES.has(s) || s.startsWith(STAGING)) || (mode === "managed" && segs.length > 0 && CORE_OWNED.has(segs[0]))
    || (segs.length > 0 && leftOut(root, segs.join("/"), isDir));
};

/** When a change noticed now really happened: the file's own time if that is plausible. */
export function changedAt(ctx: Ctx, fp: Fingerprint, item: Item): string {
  const now = ctx.now();
  return (fp.mtime.toISOString() > item.updatedAt && fp.mtime <= now ? fp.mtime : now).toISOString();
}

export function freshItem(at: { location: string; project: string; mode: "managed" | "linked"; root?: Root }, kind: string, inbox: boolean, fp: Fingerprint): Item {
  const t = fp.mtime.toISOString();
  return {
    id: mintId(), kind, project: at.project, title: (at.root?.files && headingOf(at.location)) || titleFrom(at.location, fp.unit), location: at.location, mode: at.mode, unit: fp.unit,
    hash: fp.hash, size: fp.size, status: "current", missing: false, inbox, supersedes: null, createdAt: t, updatedAt: t, closedAt: null, meta: {},
  };
}

/** A module names its files alike (result.md), so the document's own heading says what it is. */
function headingOf(location: string): string | undefined {
  try { return /^# +(.+?)\s*$/m.exec(fs.readFileSync(location, "utf8"))?.[1]; } catch { /* harmless: without a heading the file name is the title */ return undefined; }
}

function titleFrom(location: string, unit: "file" | "folder"): string {
  const base = path.basename(location);
  const bare = (unit === "file" ? base.slice(0, base.length - path.extname(base).length) : base).replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/-\d{4}-\d{2}-\d{2}(?=(-\d+)?$)/, "");
  return (bare || base) + (unit === "folder" && hasFileTwin(location) ? " (files)" : "");
}

/** A report and the folder with its screenshots often share one name. */
function hasFileTwin(folder: string): boolean {
  try {
    return fs.readdirSync(path.dirname(folder), { withFileTypes: true }).some((e) => e.isFile() && path.parse(e.name).name === path.basename(folder));
  } catch { /* harmless: only a title; never worth failing a scan */ return false; }
}

function checkKind(kinds: Kinds, kind: string): void {
  if (!Object.hasOwn(kinds.kinds, kind)) throw new Error(`unknown kind "${kind}"; kinds: ${Object.keys(kinds.kinds).sort().join(", ")}`);
}

export interface AddOptions { kind?: string; project?: string; title?: string; meta?: Record<string, string>; supersedes?: string; proposeKind?: string;
  /** More features for it, beside the ones it has. */
  features?: string[];
  /** More projects it is also for; a group name means the others of that group. */
  also?: string[]; }

function checkFeature(kinds: Kinds, project: string, feature: string): void {
  const known = Object.hasOwn(kinds.features, project) ? kinds.features[project] : [];
  if (known.includes(feature)) return;
  throw new Error(`no feature "${feature}" in ${project}; ${known.length ? `features: ${known.join(", ")}` : "kinds.yaml lists none for it, so leave the feature out"}`);
}

/** The features of a document: those someone set for it, else the one its file name starts with. */
export function featuresOf(kinds: Kinds, i: Pick<Item, "project" | "location" | "mode" | "meta">): string[] {
  if (i.meta.features !== undefined) return i.meta.features.split(" ").filter(Boolean);
  const f = i.mode === "url" ? null : featureOf(kinds, i.project, path.basename(i.location));
  return f ? [f] : [];
}

/** Replaces the features of a document; an empty list means it has none. The file keeps its name. */
export function setFeatures(ctx: Ctx, id: string, features: string[]): Item {
  const i = must(ctx, id);
  for (const f of features) checkFeature(ctx.kinds, i.project, f);
  return ctx.store.update(id, { meta: { ...i.meta, features: [...new Set(features)].join(" ") } }, "updated", ctx.by, { features });
}

/** The projects a document is also for, besides its home project (meta.also). */
export function alsoOf(i: Pick<Item, "project" | "meta">): string[] {
  return (i.meta.also ?? "").split(" ").filter((p) => p && p !== i.project);
}

/** The projects of the workspace; an outside place of kinds.yaml is not one a document can be for. */
const projectsOf = (ctx: Pick<Ctx, "roots">) => [...new Set(ctx.roots.filter((r) => !r.listed).map((r) => r.project))].sort();

/** Project name to its group, as the config has it. */
export const projectGroups = (): Record<string, string> =>
  Object.fromEntries(Object.entries(loadConfig().projects).flatMap(([name, p]) => (p.group ? [[name, p.group]] : [])));

/** Replaces the projects a document is also for. The file stays in its home project. */
export function setAlso(ctx: Ctx, id: string, projects: string[]): Item {
  const i = must(ctx, id);
  // One already there stays allowed, so a project that left the config does not block the other changes.
  const known = projectsOf(ctx), had = alsoOf(i);
  for (const p of projects) if (!known.includes(p) && !had.includes(p)) throw new Error(`no project "${p}"; projects: ${known.join(", ")}`);
  const also = [...new Set(projects)].filter((p) => p !== i.project);
  return ctx.store.update(id, { meta: { ...i.meta, also: also.join(" ") } }, "updated", ctx.by, { also });
}

/** What `--also` means: a project by its name, else every project of a group. */
function alsoNames(ctx: Ctx, names: string[]): string[] {
  const projects = projectsOf(ctx), groups = projectGroups();
  return names.flatMap((n) => {
    if (projects.includes(n)) return [n];
    const members = projects.filter((p) => groups[p] === n);
    if (members.length) return members;
    const known = [...new Set(Object.values(groups))].sort();
    throw new Error(`no project or group "${n}"; projects: ${projects.join(", ")}; groups: ${known.join(", ") || "none"}`);
  });
}

/** The outside place a document is in ("from" of its root, or that folder's name); null for the workspace and for links. */
export function fromOf(roots: Root[], i: Pick<Item, "location" | "mode">): string | null {
  if (i.mode === "url") return null;
  const root = roots.filter((r) => r.listed && inside(r.path, i.location)).sort((a, b) => b.path.length - a.path.length)[0];
  return root ? root.from ?? path.basename(root.path) : null;
}

/** State key: an entry made outside a scan, which no scan has seen yet. The value says what was typed for it (Typed). */
export const unscanned = (id: string) => `unscanned:${id}`;

/** True for what someone gave to `add`: equal to what the path says, it is still their word. */
export interface Typed { kind?: true; title?: true; }

/** Kept in the state table, so the page and find read no disk and the schema stays as it was. */
export function rememberInner(store: Store, id: string, inner: Inner | undefined): void {
  const next = inner && JSON.stringify(inner);
  if (next && next !== store.getState(`inner:${id}`)) store.setState(`inner:${id}`, next);
}

/** The documents inside a folder item, as of the last scan. One not scanned since this list exists is read from the disk. */
export function innerDocuments(ctx: Pick<Ctx, "store">, i: Item): Inner {
  if (i.unit !== "folder") return { files: [], total: 0 };
  const kept = ctx.store.getState(`inner:${i.id}`);
  if (kept) return JSON.parse(kept) as Inner;
  try { return innerOf(listFiles(i.location)); } catch { /* harmless: the folder is gone since the last scan */ return { files: [], total: 0 }; }
}

/**
 * The entries each folder took over (scan.ts, foldIntoFolders), as they would be today, with the path of their file in the folder.
 * Not those that were an old version or expired by then: a search left them out before, too.
 */
export function foldedFiles(ctx: Pick<Ctx, "store">): Map<string, { file: string; item: Item }[]> {
  const folds = new Map<string, CatalogEvent>(), moves = new Map<string, CatalogEvent[]>(), out = new Map<string, { file: string; item: Item }[]>();
  const past = new Set<string>();
  for (const e of ctx.store.events()) {
    if (e.type === "superseded" || e.type === "expired") past.add(e.item);
    else if (e.detail.restored) past.delete(e.item);
    else if (e.type === "deleted" && typeof e.detail.into === "string") folds.set(e.item, e);
    else if (e.type === "moved" && typeof e.detail.from === "string") moves.set(e.item, [...(moves.get(e.item) ?? []), e]);
  }
  for (const [id, first] of folds) {
    if (past.has(id)) continue;
    const item = ctx.store.get(id)!;
    let folder = item, location = item.location;
    // The folder may have moved since, and a larger one may have taken it over in turn.
    for (let fold: CatalogEvent | undefined = first; fold; fold = folds.get(folder.id)) {
      const { seq, detail } = fold;
      folder = ctx.store.get(detail.into as string)!;
      const then = (moves.get(folder.id)?.find((m) => m.seq > seq)?.detail.from as string | undefined) ?? folder.location;
      location = path.join(folder.location, path.relative(then, location));
    }
    if (!fs.existsSync(location)) continue;
    out.set(folder.id, [...(out.get(folder.id) ?? []), { file: path.relative(folder.location, location), item: { ...item, location, project: folder.project } }]);
  }
  return out;
}

/** Registers a file, folder or URL, or updates the item already there. A path inside a folder item means that folder. */
export function addItem(ctx: Ctx, target: string, o: AddOptions = {}): Item {
  if (o.kind !== undefined) checkKind(ctx.kinds, o.kind);
  const kind = o.proposeKind !== undefined ? "unsorted" : o.kind;
  const sorted = kind === undefined ? {} : { kind, inbox: kind === "unsorted" };

  const isUrl = /^https?:\/\//i.test(target);
  const at = isUrl ? null : resolvePath(ctx, target, kind !== undefined, o.project);
  const fp = at && fingerprint(at.location);
  const location = at ? at.location : target;

  return ctx.store.transaction(() => {
    const old = ctx.store.byLocation(location);
    let item: Item;
    if (!old) {
      if (fp && at) {
        item = freshItem(at, at.kind ?? "unsorted", at.kind === undefined || at.kind === "unsorted", fp);
      } else {
        if (!o.project) throw new Error("a URL needs --project");
        const t = ctx.now().toISOString();
        const known = Object.hasOwn(ctx.kinds.kinds, "link");
        item = { id: mintId(), kind: known ? "link" : "unsorted", project: o.project, title: target, location, mode: "url", unit: "url", hash: null, size: null, status: "current",
          missing: false, inbox: !known, supersedes: null, createdAt: t, updatedAt: t, closedAt: null, meta: {} };
      }
      item = { ...item, ...sorted, title: o.title ?? item.title, meta: nextMeta(item.meta, o) };
      checkKind(ctx.kinds, item.kind);
      ctx.store.insert(item, ctx.by);
    } else {
      item = old;
      const patch: Partial<Item> = { ...sorted };
      if (o.title !== undefined) patch.title = o.title;
      if (isUrl && o.project !== undefined) patch.project = o.project;
      const meta = nextMeta(old.meta, o);
      if (JSON.stringify(meta) !== JSON.stringify(old.meta)) patch.meta = meta;
      const changed = fp !== null && fp.hash !== old.hash;
      if (changed) Object.assign(patch, { hash: fp.hash, size: fp.size, updatedAt: changedAt(ctx, fp, old) });
      if (old.missing) item = ctx.store.update(old.id, { missing: false }, "found", ctx.by);
      const differs = (Object.keys(patch) as (keyof Item)[]).some((k) => k !== "meta" && patch[k] !== old[k]) || patch.meta !== undefined;
      if (differs) {
        const rekind = patch.kind !== undefined && patch.kind !== old.kind;
        item = ctx.store.update(old.id, patch, rekind ? "reclassified" : "updated", ctx.by, rekind ? { from: old.kind, to: patch.kind } : {});
      }
    }
    rememberInner(ctx.store, item.id, fp?.inner);
    // It may be one moved by hand: the next scan still pairs it with what vanished.
    const mark = unscanned(item.id), said = ctx.store.getState(mark);
    if (fp && (!old || said)) {
      const typed: Typed = { ...(said ? JSON.parse(said) as Typed : {}), ...(kind !== undefined ? { kind: true } : {}), ...(o.title !== undefined ? { title: true } : {}) };
      ctx.store.setState(mark, JSON.stringify(typed));
    }
    if (o.features?.length) item = setFeatures(ctx, item.id, [...featuresOf(ctx.kinds, item), ...o.features]);
    if (o.also?.length) item = setAlso(ctx, item.id, [...alsoOf(item), ...alsoNames(ctx, o.also)]);
    if (o.supersedes !== undefined) {
      supersede(ctx, item.id, o.supersedes);
      item = ctx.store.get(item.id)!;
    }
    return item;
  });
}

/** `--kind` answers a proposal, so the proposal goes. */
function nextMeta(old: Record<string, string>, o: AddOptions): Record<string, string> {
  const meta = { ...old, ...o.meta };
  if (o.proposeKind !== undefined) meta.proposed_kind = o.proposeKind;
  else if (o.kind !== undefined) delete meta.proposed_kind;
  return meta;
}

function resolvePath(ctx: Ctx, target: string, kindGiven: boolean, project?: string) {
  const abs = path.resolve(target);
  const at = locate(ctx, abs);
  if (!at) throw new Error("not under a workspace root; add it to roots in kinds.yaml");
  if (!fs.existsSync(at.location)) throw new Error(`no such file: ${abs}`);
  if (at.rel === at.root.project) throw new Error(`${abs} is a workspace root, not a document`);
  if (isSkipped(at.rel, at.mode, at.root, fs.statSync(at.location).isDirectory())) throw new Error(`${abs} is not catalogued: squadrant or a tool owns it, or its root leaves it out`);
  if (project !== undefined && project !== at.root.project) throw new Error(`${abs} belongs to project ${at.root.project}, not ${project}`);

  const segs = at.rel.split("/");
  for (let n = 2; n < segs.length; n++) {
    const location = path.join(at.root.path, ...segs.slice(1, n));
    const hit = folderAt(ctx, location, segs.slice(0, n).join("/"), at.root);
    if (hit) return { location, project: at.root.project, mode: at.mode, root: at.root, kind: hit.kind as string | undefined };
  }
  const isDir = fs.statSync(at.location).isDirectory();
  const hit = isDir ? folderAt(ctx, at.location, at.rel, at.root) : classify(at.rel, false, ctx.kinds, at.root);
  if (!hit && !kindGiven) throw new Error(`${abs} is a folder of documents, not one document; pass --kind to register it as a whole`);
  return { location: at.location, project: at.root.project, mode: at.mode, root: at.root, kind: hit?.kind };
}

/** A folder someone gave a kind, or proposed one for, stays one item whatever the rules say now. */
export const isWhole = (i: Item) => i.unit === "folder" && (!i.inbox || Boolean(i.meta.proposed_kind));

/** Is this directory one item? Someone's explicit choice in the catalog wins over the rules. */
export function folderAt(ctx: Ctx, location: string, rel: string, root?: Root): { kind: string; inbox: boolean } | null {
  const known = ctx.store.byLocation(location);
  if (known && isWhole(known)) return known;
  return classify(rel, true, ctx.kinds, root);
}

const norm = (s: string) => s.normalize("NFC").toLowerCase();
const TEXT_EXT = new Set([".md", ".html", ".txt", ".json", ".csv", ".yaml"]);
const BODY_MAX = 2 * 1024 * 1024;

/** inner: for a folder item found by documents in it, which ones: by their names, or by the entries they had before the folder was one document. */
export function findItems(ctx: Ctx, words: string[], o: { kind?: string; project?: string; feature?: string; all?: boolean; body?: boolean } = {}):
  { items: Item[]; inner: Record<string, string[]>; hidden: { superseded: number; expired: number; missing: number } } {
  const want = words.map(norm);
  const has = (text: string) => { const t = norm(text); return want.every((x) => t.includes(x)); };
  const fits = (i: Item) => (o.kind === undefined || i.kind === o.kind) && (o.project === undefined || i.project === o.project || alsoOf(i).includes(o.project))
    && (o.feature === undefined || featuresOf(ctx.kinds, i).includes(o.feature));
  const fieldsOf = (i: Item) => [i.title, i.location, i.kind, i.project, ...Object.values(i.meta)].join("\n");
  const folded = foldedFiles(ctx);
  const inner: Record<string, string[]> = {};
  const matches = (i: Item) => {
    const fields = fieldsOf(i), fit = fits(i);
    if (fit && has(fields)) return true;
    if (i.missing || i.status === "deleted") return false;
    if (i.unit === "folder") {
      const byName = fit ? innerDocuments(ctx, i).files.filter((f) => has(fields + "\n" + f)) : [];
      const byEntry = (folded.get(i.id) ?? []).filter((f) => (fit || fits(f.item)) && has(fields + "\n" + fieldsOf(f.item))).map((f) => f.file);
      const hits = [...new Set([...byName, ...byEntry])];
      if (hits.length) inner[i.id] = hits;
      return hits.length > 0;
    }
    if (!fit) return false;
    try {
      return Boolean(o.body) && i.unit === "file" && i.status === "current" && (i.size ?? 0) <= BODY_MAX
        && TEXT_EXT.has(path.extname(i.location).toLowerCase()) && has(fs.readFileSync(i.location, "utf8"));
    } catch {
      return false; // harmless: gone or unreadable since the last scan
    }
  };
  // A path from before a move, in full or from the workspace root on, still finds the document.
  const asPath = words.length === 1 && words[0].includes("/") ? path.resolve(workspaceRoot(), words[0]) : null;
  // A file that is there and has no entry of its own is found by the folder that holds it.
  const now = asPath && (movedTo(ctx, asPath) ?? (fs.existsSync(asPath) ? asPath : null)), cameFrom = asPath ? movedOutOf(ctx, asPath) : new Set<string>();
  const movedHere = (i: Item) => i.mode !== "url" && (cameFrom.has(i.id) || (now !== null && inside(i.location, now)));
  const items: Item[] = [];
  const hidden = { superseded: 0, expired: 0, missing: 0 };
  for (const i of ctx.store.list()) {
    if (!matches(i) && !(fits(i) && movedHere(i))) continue;
    if (o.all || (i.status === "current" && !i.missing)) items.push(i);
    else if (i.missing) hidden.missing++;
    else if (i.status !== "deleted" && i.status !== "current") hidden[i.status]++;
  }
  return { items, inner, hidden };
}

const must = (ctx: Ctx, id: string): Item => {
  const i = ctx.store.get(id);
  if (!i) throw new Error(`no item ${id}`);
  return i;
};

/** The id of what was named on the command line: an id, or the path of a catalogued document. */
export function itemId(ctx: Ctx, ref: string): string {
  if (ctx.store.get(ref)) return ref;
  // As given, else from the workspace root on, as find and move take it.
  for (const abs of [path.resolve(ref), path.resolve(workspaceRoot(), ref)]) {
    const at = locate(ctx, abs), item = at && ctx.store.byLocation(at.location);
    if (item) return item.id;
  }
  if (!/[/\\.]/.test(ref)) throw new Error(`no item with id ${ref}`);
  throw new Error(`no document at ${path.resolve(ref)}`);
}

export function showItem(ctx: Ctx, id: string): { item: Item; events: CatalogEvent[]; chain: Item[] } {
  const item = must(ctx, id);
  const newer = new Map(ctx.store.list().filter((i) => i.supersedes).map((i) => [i.supersedes!, i]));
  const chain = [item];
  for (let p = item.supersedes; p; p = chain[0].supersedes) chain.unshift(must(ctx, p));
  for (let n = newer.get(id); n; n = newer.get(n.id)) chain.push(n);
  return { item, events: ctx.store.events(id), chain };
}

export function supersede(ctx: Ctx, newId: string, oldId: string): void {
  ctx.store.transaction(() => {
    if (newId === oldId) throw new Error("an item cannot supersede itself");
    const next = must(ctx, newId), old = must(ctx, oldId);
    if (next.supersedes === oldId) return;
    if (next.supersedes) throw new Error(`${newId} already supersedes ${next.supersedes}`);
    if (old.status === "superseded") throw new Error(`${oldId} is already superseded by another item`);
    for (let p = old.supersedes; p; p = must(ctx, p).supersedes) if (p === newId) throw new Error(`${newId} is an older version of ${oldId}`);
    ctx.store.update(newId, { supersedes: oldId }, "updated", ctx.by, { supersedes: oldId });
    ctx.store.update(oldId, { status: "superseded" }, "superseded", ctx.by, { by_item: newId });
  });
}

/** Starts the retention clock. Closing twice keeps the first date. Returns every item the selector matched. */
export function closeItems(ctx: Ctx, sel: { id?: string; pr?: string; task?: string }): Item[] {
  const bare = (s: string | undefined) => s?.replace(/^#/, "");
  return ctx.store.transaction(() => {
    const hits = sel.id !== undefined ? [must(ctx, sel.id)] : ctx.store.list().filter((i) => i.status !== "deleted"
      && (sel.pr !== undefined ? bare(i.meta.pr) === bare(sel.pr) : sel.task !== undefined && i.meta.task === sel.task));
    return hits.map((i) => (i.closedAt ? i : ctx.store.update(i.id, { closedAt: ctx.now().toISOString() }, "closed", ctx.by)));
  });
}

/** Keeps a copy of the current content under .catalog/versions/. On macOS an APFS clone: no extra disk until the file changes. */
export function snapshot(ctx: Ctx, id: string): string {
  const i = must(ctx, id);
  if (i.mode === "url") throw new Error(`${id} is a URL; save its content as a file first`);
  if (!fs.existsSync(i.location)) throw new Error(`${i.location} is missing`);
  const dir = path.join(catalogDir(), "versions", id);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${ctx.now().toISOString().replace(/[-:.]/g, "")}-${path.basename(i.location)}`);
  if (process.platform === "darwin") execFileSync("/bin/cp", ["-cR", i.location, dest]);
  else fs.cpSync(i.location, dest, { recursive: true });
  ctx.store.update(id, {}, "snapshot", ctx.by, { path: dest });
  return dest;
}

const slugOf = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Where a new document should be written: <project>/artifacts/<folder>/<feature>-<title>-<date>.<ext>. Creates the folder
 * only, and never answers a path that exists. date: false is for a document that stays alive (a plan, a decision log).
 * A title that holds a date gets no second one.
 */
export function newPath(ctx: Pick<Ctx, "kinds" | "roots" | "now">, o: { kind: string; project: string; title: string; feature?: string; ext?: string; date?: boolean }): string {
  checkKind(ctx.kinds, o.kind);
  if (o.kind === "link") throw new Error("a link has no file; save it with: squadrant workspace add <url> --project <project>");
  const root = ctx.roots.find((r) => r.project === o.project && !r.listed);
  if (!root) throw new Error(`unknown project "${o.project}"; projects: ${[...new Set(ctx.roots.filter((r) => !r.listed).map((r) => r.project))].join(", ")}`);
  if (o.feature !== undefined) checkFeature(ctx.kinds, o.project, o.feature);
  if (o.ext && !/^\.?[A-Za-z0-9]+$/.test(o.ext)) throw new Error(`bad --ext "${o.ext}"`);
  const ext = o.ext !== undefined ? o.ext && "." + o.ext.replace(/^\./, "") : unitOf(ctx.kinds, o.kind) === "folder" ? "" : ".md";
  const title = slugOf(o.title) || "untitled", d = ctx.now(), two = (n: number) => String(n).padStart(2, "0");
  const dated = /(^|-)\d{4}-\d{2}-\d{2}(-|$)/.test(title);
  const parts = [o.feature && featureOf(ctx.kinds, o.project, title) !== o.feature && o.feature, title,
    o.date !== false && !dated && `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`];
  const folder = folderOf(ctx.kinds, o.kind), base = path.join(root.path, "artifacts", folder, parts.filter(Boolean).join("-"));
  const got = decide(`${o.project}/artifacts/${folder}/${path.basename(base)}${ext}`, ext === "" && isFolderKind(ctx.kinds, o.kind), ctx.kinds);
  if (got?.kind !== o.kind) throw new Error(`a rule in kinds.yaml says artifacts/${folder}/ is ${got?.kind ?? "no kind"}, not ${o.kind}; the operator should change that rule`);
  fs.mkdirSync(path.dirname(base), { recursive: true });
  let p = base + ext;
  for (let n = 2; fs.existsSync(p); n++) p = `${base}-${n}${ext}`;
  return p;
}

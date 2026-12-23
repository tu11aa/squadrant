// Changing kinds.yaml with its documents: what a draft would do, and putting it in place.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "./catalog.js";
import { listFiles } from "./fingerprint.js";
import { classify, decide, DEFAULT_KINDS_YAML, folderOf, isFolderKind, kindsFile, parseKinds, type Kinds, type Retention, type Rule } from "./kinds.js";
import { keptText } from "./page.js";
import { expiresAt } from "./retention.js";
import { scan } from "./scan.js";
import { catalogDir, openStore } from "./store.js";
import type { Item } from "./types.js";

/** Old kind → the kind its documents get. A rename, a merge and a removal (→ unsorted) are the same thing. */
export type Replace = Record<string, string>;
export interface Tally { documents: number; sorted: number; files: number; sortedFiles: number; }
export interface KindsCheck {
  /** Stands for this kinds.yaml, this draft and this --replace; applyKinds wants it back. */
  code: string;
  before: Tally; after: Tally;
  added: string[]; removed: string[];
  changes: { from: string; to: string; count: number }[];
  /** Documents that get a delete date they did not have, or an earlier one. */
  toDelete: Item[];
  /** Those of them the next daily pass would list. */
  dueNow: number;
}

const live = (ctx: Ctx) => ctx.store.list({ status: ["current", "superseded", "expired"] });

function readLive(): string {
  try { return fs.readFileSync(kindsFile(), "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return DEFAULT_KINDS_YAML;
  }
}

function readDraft(ctx: Ctx, file: string, replace: Replace) {
  const now = readLive(), text = fs.readFileSync(file, "utf8"), kinds = parseKinds(text, file);
  for (const [from, to] of Object.entries(replace)) {
    if (!Object.hasOwn(ctx.kinds.kinds, from)) throw new Error(`no kind "${from}" in kinds.yaml`);
    if (Object.hasOwn(kinds.kinds, from)) throw new Error(`the draft still has kind "${from}"; take it out, or leave out --replace`);
    if (!Object.hasOwn(kinds.kinds, to)) throw new Error(`the draft has no kind "${to}"`);
    if (to !== "unsorted") checkOldFolder(ctx, kinds, from, to);
  }
  const code = createHash("sha256").update(JSON.stringify([now, text, replace])).digest("hex").slice(0, 8);
  return { now, text, kinds, code };
}

/** The two homes of a kind counted without a rule. Where such a folder exists, the draft must still say the same of it. */
function checkOldFolder(ctx: Ctx, kinds: Kinds, from: string, to: string): void {
  const folders = isFolderKind(ctx.kinds, from);
  for (const home of [from, `artifacts/${folderOf(ctx.kinds, from)}`]) for (const r of ctx.roots.filter((x) => !x.kind && fs.existsSync(path.join(x.path, home)))) {
    const at = `${r.project}/${home}`;
    const ok = classify(`${at}/a.md`, false, kinds)?.kind === to && (folders ? classify(`${at}/a`, true, kinds)?.kind === to
      : classify(`${at}/a/b.md`, false, kinds)?.kind === to && !classify(`${at}/a/b`, true, kinds)?.inbox);
    if (ok) continue;
    const lines = [...(folders ? [`- { kind: ${to}, unit: folder, match: "*/${home}/*" }`] : []), `- { kind: ${to}, match: "*/${home}/**" }`];
    throw new Error(`new files in ${path.join(r.path, home)} would not count as ${to}; add to the draft's rules, above the general ones:\n  ${lines.join("\n  ")}`);
  }
}

/** The same workspace under another kinds.yaml. */
const under = (ctx: Ctx, kinds: Kinds): Ctx => ({ ...ctx, kinds, roots: [...ctx.roots.filter((r) => !ctx.kinds.roots.includes(r)), ...kinds.roots] });

/** Documents of a removed kind that nothing replaces are left to the scan: it sends them to the inbox. */
function carry(ctx: Ctx, replace: Replace): void {
  for (const i of live(ctx)) {
    const to = Object.hasOwn(replace, i.kind) ? replace[i.kind] : "unsorted";
    if (to !== "unsorted") ctx.store.update(i.id, { kind: to, inbox: false }, "reclassified", ctx.by, { from: i.kind, to });
  }
}

/** Runs fn on the catalog as it would be after a scan under these kinds, in memory. */
function pretend<T>(ctx: Ctx, kinds: Kinds, replace: Replace, fn: (c: Ctx) => T): T {
  const store = openStore(":memory:");
  try {
    const c = { ...under(ctx, kinds), store };
    store.transaction(() => { for (const i of live(ctx)) store.insert(i, ctx.by); carry(c, replace); });
    scan(c);
    return fn(c);
  } finally { store.close(); }
}

export function tally(ctx: Ctx): Tally {
  const t = { documents: 0, sorted: 0, files: 0, sortedFiles: 0 };
  for (const i of live(ctx)) {
    let files = 1;
    if (i.unit === "folder") try { files = listFiles(i.location).length; } catch { files = 0; } // gone since
    t.documents++; t.files += files;
    if (!i.inbox) { t.sorted++; t.sortedFiles += files; }
  }
  return t;
}

/** When an item may be deleted; Infinity = never. */
function deleteDate(i: Item, kinds: Kinds): number {
  const r = kinds.kinds[i.kind].retention;
  return r === "keep" || r.then !== "delete" || i.mode !== "managed" || i.missing || i.status === "superseded" ? Infinity : expiresAt(i, kinds)!.getTime();
}

/** Writes nothing. Both sides are scanned, so files the catalog has not seen yet do not look like an effect of the draft. */
export function checkKinds(ctx: Ctx, file: string, replace: Replace = {}): KindsCheck {
  const { kinds, code } = readDraft(ctx, file, replace);
  const look = (c: Ctx) => ({ tally: tally(c), items: new Map(live(c).map((i) => [i.location, i])) });
  const a = pretend(ctx, ctx.kinds, {}, look), b = pretend(ctx, kinds, replace, look);
  const moved = new Map<string, { from: string; to: string; count: number }>();
  const toDelete: Item[] = [];
  let dueNow = 0;
  for (const [location, i] of b.items) {
    const old = a.items.get(location);
    if (old && old.kind !== i.kind) {
      const key = `${old.kind} ${i.kind}`;
      moved.set(key, { from: old.kind, to: i.kind, count: (moved.get(key)?.count ?? 0) + 1 });
    }
    const at = deleteDate(i, kinds);
    if (at < (old ? deleteDate(old, ctx.kinds) : Infinity)) { toDelete.push(i); if (at <= ctx.now().getTime()) dueNow++; }
  }
  const names = [Object.keys(ctx.kinds.kinds), Object.keys(kinds.kinds)];
  return {
    code, before: a.tally, after: b.tally, added: names[1].filter((k) => !names[0].includes(k)), removed: names[0].filter((k) => !names[1].includes(k)),
    changes: [...moved.values()].sort((x, y) => y.count - x.count), toDelete, dueNow,
  };
}

/** Checks again, keeps the old file, puts the draft in its place together with its documents, and scans. */
export function applyKinds(ctx: Ctx, file: string, o: { replace?: Replace; checked: string; allowDelete?: number }): { backup: string; after: Tally } {
  const replace = o.replace ?? {};
  const { now, text, kinds, code } = readDraft(ctx, file, replace);
  if (code !== o.checked) throw new Error("kinds.yaml, the draft or --replace changed since that check; run --check again");
  const n = checkKinds(ctx, file, replace).toDelete.length;
  if (n !== (o.allowDelete ?? 0)) throw new Error(`${n} document${n === 1 ? "" : "s"} would go to the delete list; that needs its own yes, then --allow-delete ${n}`);

  const dir = path.join(catalogDir(), "kinds-backup");
  fs.mkdirSync(dir, { recursive: true });
  const backup = path.join(dir, `${ctx.now().toISOString().replace(/[-:.]/g, "")}.yaml`);
  fs.writeFileSync(backup, now);
  const next = under(ctx, kinds);
  const target = fs.existsSync(kindsFile()) ? fs.realpathSync(kindsFile()) : kindsFile();
  // One transaction, the file last: a scan in another process sees the old file with the old kinds, or both new.
  ctx.store.transaction(() => {
    carry(next, replace);
    if (readLive() !== now) throw new Error("kinds.yaml changed just now; run --check again");
    fs.writeFileSync(target + ".tmp", text);
    fs.renameSync(target + ".tmp", target);
  });
  scan(next);
  return { backup, after: tally(next) };
}

const HAND = "kinds.yaml is written in a way this page cannot add to; add it by hand";

/** One line put into the live text before the first line that matches; every other line stays as it is. */
function insertBefore(text: string, section: string, at: RegExp, line: (indent: string) => string): string {
  const lines = text.split("\n"), top = lines.findIndex((l) => l.startsWith(section + ":"));
  const n = top < 0 ? -1 : lines.findIndex((l, i) => i > top && at.test(l));
  if (n < 0) throw new Error(HAND);
  lines.splice(n, 0, line(at.exec(lines[n])![1]));
  return lines.join("\n");
}

/** The new text goes the same way as a draft of the operator's: parsed, backed up, put in place, scanned. */
function put(ctx: Ctx, text: string): void {
  fs.mkdirSync(catalogDir(), { recursive: true });
  const draft = path.join(catalogDir(), "kinds-draft.yaml");
  fs.writeFileSync(draft, text);
  try {
    const check = checkKinds(ctx, draft);
    applyKinds(ctx, draft, { checked: check.code, allowDelete: check.toDelete.length });
  } finally { fs.rmSync(draft, { force: true }); }
}

/** Adds one kind, above "unsorted". Documents that proposed it are sorted into it by the scan that follows. */
export function addKind(ctx: Ctx, name: string, def: { group: string; describe: string; retention: Retention }): void {
  const r = def.retention;
  const kept = r === "keep" ? "keep" : `{ fallback_days: ${r.fallback_days}, then: ${r.then} }`;
  const text = insertBefore(readLive(), "kinds", /^( +)unsorted:/, (i) => `${i}${name}: { group: ${def.group}, describe: ${JSON.stringify(def.describe)}, retention: ${kept} }`);
  put(ctx, text);
}

/**
 * Adds a file rule above the first "unsorted" rule. false: nothing was written, because an earlier rule
 * would still decide `rel`, a file the new rule is meant for.
 */
export function addRule(ctx: Ctx, kind: string, match: string, rel: string): boolean {
  const text = insertBefore(readLive(), "rules", /^( *)- *\{? *kind: *["']?unsorted\b/, (i) => `${i}- { kind: ${kind}, match: ${JSON.stringify(match)} }`);
  if (classify(rel, false, parseKinds(text, kindsFile()))?.kind !== kind) return false;
  put(ctx, text);
  return true;
}

/** Documents per kind, and how many each rule decides. byFolder: those in their home folder or in a root with a kind, which need no rule. */
export function kindsUse(ctx: Ctx): { file: string; tally: Tally; kinds: { name: string; documents: number; group: string | null; kept: string; describe: string }[]; rules: (Rule & { hits: number })[]; byFolder: number } {
  const items = live(ctx), hits = ctx.kinds.rules.map(() => 0);
  const roots = [...ctx.roots].sort((a, b) => b.path.length - a.path.length);
  let byFolder = 0;
  for (const i of items) {
    const root = i.mode === "url" ? undefined : roots.find((r) => i.location.startsWith(r.path + path.sep));
    if (root?.kind) { byFolder++; continue; }
    const d = root && decide(`${root.project}/${path.relative(root.path, i.location).split(path.sep).join("/")}`, i.unit === "folder", ctx.kinds);
    if (d?.rule !== undefined) hits[d.rule]++;
    else if (d && d.kind !== "unsorted") byFolder++;
  }
  return {
    file: kindsFile(), tally: tally(ctx),
    kinds: Object.entries(ctx.kinds.kinds).map(([name, k]) => ({ name, documents: items.filter((i) => i.kind === name).length, group: k.group ?? null, kept: keptText(k.retention), describe: k.describe })),
    rules: ctx.kinds.rules.map((r, n) => ({ ...r, hits: hits[n] })), byFolder,
  };
}

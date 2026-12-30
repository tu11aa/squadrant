// What the dashboard's Documents page may do. It calls the functions the CLI calls; only "delete" removes a file.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { addItem, closeItems, locate, setAlso, setFeatures, supersede, type AddOptions, type Ctx } from "./catalog.js";
import { fileDocument, undoFiling } from "./filing.js";
import { live } from "./kinds-change.js";
import { addKind, addRule, editKind, NeedsYes, removeGroup, kindsMark, removeKind, saveGroup, useDefaults, type KindEdit, type Yes } from "./kinds-edit.js";
import { folderOf, kindsFile, type GroupDef, type KindUnit, type Retention } from "./kinds.js";
import { deleteItem } from "./retention.js";
import { workspaceRoot } from "@squadrant/shared";
import type { Item } from "./types.js";

/**
 * deletes: refused until the request says yes to this many documents getting a delete date (allowDelete).
 * mark: the kinds.yaml as it is after this change, for a page that goes on without a reload.
 */
export interface ActResult { ok: boolean; message: string; id?: string; deletes?: number; mark?: string; }

/** The largest dropped file the page files. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Shows a file or folder in the file manager of this machine. */
export function revealFile(file: string): void {
  if (process.platform === "darwin") execFileSync("open", ["-R", file]);
  else execFileSync("xdg-open", [path.dirname(file)]);
}

/** The pattern "everything directly in this folder" for a file, or null when a pattern cannot say it. */
export function folderRule(ctx: Pick<Ctx, "roots">, item: Item): { match: string; rel: string } | null {
  if (item.unit !== "file") return null;
  const at = locate(ctx, item.location);
  if (!at || at.root.kind || at.root.files) return null; // where the place names the kind, a rule would change nothing
  const dir = path.posix.dirname(at.rel);
  return dir === "." || /[*?{}[\],]/.test(dir) ? null : { match: `${dir}/*`, rel: at.rel };
}

class Refused extends Error {}
const refuse = (message: string): never => { throw new Refused(message); };
type Input = Record<string, unknown>;

const text = (input: Input, key: string): string | undefined => {
  const v = input[key];
  return v === undefined || v === null ? undefined : typeof v === "string" ? v.trim() : refuse("That request is not one this page sends");
};
const need = (input: Input, key: string, message = "That request is not one this page sends") => text(input, key) || refuse(message);

const kindOf = (ctx: Ctx, kind: string) =>
  kind !== "unsorted" && Object.hasOwn(ctx.kinds.kinds, kind) ? kind : refuse(`No kind called ${kind}`);

const NAME = /^[a-z0-9][a-z0-9_-]*$/;
const wholeDays = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

function retentionIn(v: unknown): Retention {
  if (v === "keep") return "keep";
  const { fallback_days, closed_days, then, delete_days } = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  if (!wholeDays(fallback_days) || (then !== "hide" && then !== "delete") || ![closed_days, delete_days].every((d) => d === undefined || wholeDays(d))) return refuse("Say how long to keep it: a whole number of days");
  if (delete_days !== undefined) {
    const first = Math.max(fallback_days, (closed_days as number | undefined) ?? 0);
    if (then !== "hide") refuse("Only a kind that is hidden first goes on the delete list later");
    if ((delete_days as number) <= first) refuse(`The delete list comes after the hiding: more than ${first} days`);
  }
  return { fallback_days, then, ...(closed_days === undefined ? {} : { closed_days: closed_days as number }), ...(delete_days === undefined ? {} : { delete_days: delete_days as number }) };
}

/** What the kind form sends, for a new kind or for the one called `was`. */
function kindIn(ctx: Ctx, input: Input, was?: string): KindEdit {
  const name = need(input, "name", "Give the kind a name");
  if (!NAME.test(name)) refuse("Name: lowercase letters, digits, - and _");
  if (name !== was && Object.hasOwn(ctx.kinds.kinds, name)) refuse(`There is already a kind called ${name}`);
  const describe = need(input, "describe", "Write one line saying what it is"), group = need(input, "group", "Pick a group");
  if (!Object.hasOwn(ctx.kinds.groups, group)) refuse(`No group called ${group}`);
  return { name, describe, group, retention: retentionIn(input.retention) };
}

const groupOf = (ctx: Ctx, id: string) => (id !== "unsorted" && Object.hasOwn(ctx.kinds.groups, id) ? id : refuse(`No group called ${id} that can change`));
function groupIn(ctx: Ctx, input: Input, id?: string): GroupDef {
  const label = need(input, "label", "Give the group a name"), color = need(input, "color", "Pick a colour"), icon = need(input, "icon", "Pick an icon");
  if (Object.entries(ctx.kinds.groups).some(([k, g]) => k !== id && g.label.toLowerCase() === label.toLowerCase())) refuse("There is already a group with that name");
  return { label, color, icon };
}

/** The kinds.yaml the page showed, and how many documents may get a delete date. */
const yes = (input: Input): Yes => ({ seen: need(input, "seen"), ...(typeof input.allowDelete === "number" ? { allowDelete: input.allowDelete } : {}) });

function itemOf(ctx: Ctx, id: string): Item {
  const item = ctx.store.get(id);
  return item && item.status !== "deleted" ? item : refuse("That document is not in the catalog any more; refresh the page");
}

/** A change to an item that is already there, through the same door as `squadrant workspace add`. */
function change(ctx: Ctx, item: Item, o: AddOptions): void {
  if (item.missing || (item.mode !== "url" && !fs.existsSync(item.location))) refuse("The file is missing, so it cannot be changed");
  addItem(ctx, item.location, o);
}

const ACTIONS: Record<string, (ctx: Ctx, input: Input) => string | Omit<ActResult, "ok">> = {
  sort(ctx, input) {
    const ids = Array.isArray(input.ids) && input.ids.length && input.ids.every((x) => typeof x === "string") ? (input.ids as string[]) : refuse("Pick at least one document");
    const kind = kindOf(ctx, need(input, "kind", "Pick a kind"));
    const one = ids.length === 1, title = text(input, "title"), note = text(input, "note");
    const items = ctx.store.transaction(() => ids.map((id) => {
      const item = itemOf(ctx, id);
      change(ctx, item, { kind, ...(one && title ? { title } : {}), ...(one && note ? { meta: { note } } : {}) });
      return item;
    }));
    const done = one ? `Sorted as ${kind}` : `${ids.length} sorted as ${kind}`;
    const rule = input.rule === true ? folderRule(ctx, items[0]) : null;
    if (!rule) return done;
    const current = input.seen === kindsMark(); // a page that was old stays old
    try {
      return addRule(ctx, kind, rule.match, rule.rel) ? { message: `${done}. Rule added for this folder`, ...(current ? { mark: kindsMark() } : {}) } : `${done}. No rule added: an earlier rule in kinds.yaml already covers this folder`;
    } catch (e) {
      return `${done}. No rule added: ${(e as Error).message}`;
    }
  },

  newKind(ctx, input) {
    const { name, ...def } = kindIn(ctx, input), folder = text(input, "folder"), unit = text(input, "unit") || "file";
    if (folder && !NAME.test(folder)) refuse("Folder: one name in lowercase letters, digits, - and _");
    if (unit !== "file" && unit !== "folder" && unit !== "file-or-folder") refuse("Say what one document is");
    const taken = Object.keys(ctx.kinds.kinds).find((k) => folderOf(ctx.kinds, k) === (folder || name));
    if (taken) refuse(`The folder ${folder || name} is already the one of ${taken}`);
    const waiting = ctx.store.list({ inbox: true }).filter((i) => i.status !== "deleted" && i.meta.proposed_kind === name).length;
    addKind(ctx, name, { ...def, ...(folder && folder !== name ? { folder } : {}), unit: unit as KindUnit }, yes(input));
    return { message: `Kind ${name} added${waiting ? `. ${waiting} waiting document${waiting === 1 ? "" : "s"} sorted` : ""}`, mark: kindsMark() };
  },

  editKind(ctx, input) {
    const was = kindOf(ctx, need(input, "was")), to = kindIn(ctx, input, was);
    editKind(ctx, was, to, yes(input));
    return to.name === was ? `${was} saved` : `${was} is now ${to.name}`;
  },

  removeKind(ctx, input) {
    const name = kindOf(ctx, need(input, "name")), to = text(input, "to") || null;
    if (to === name) refuse("Pick another kind for its documents");
    if (to) kindOf(ctx, to);
    const n = live(ctx).filter((i) => i.kind === name).length;
    removeKind(ctx, name, to, yes(input));
    return `Kind ${name} removed${n ? `. ${n} document${n === 1 ? " is" : "s are"} now ${to}` : ""}`;
  },

  newGroup(ctx, input) {
    const def = groupIn(ctx, input), id = def.label.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (!id) refuse("The name needs a letter from a to z or a digit");
    if (Object.hasOwn(ctx.kinds.groups, id)) refuse("There is already a group like that");
    saveGroup(ctx, id, def, yes(input));
    return `Group ${def.label} added`;
  },

  editGroup(ctx, input) {
    const id = groupOf(ctx, need(input, "id")), def = groupIn(ctx, input, id);
    saveGroup(ctx, id, def, yes(input));
    return `Group ${def.label} saved`;
  },

  removeGroup(ctx, input) {
    const id = groupOf(ctx, need(input, "id")), { label } = ctx.kinds.groups[id];
    removeGroup(ctx, id, yes(input));
    return `Group ${label} removed`;
  },

  /** One difference from the default kinds, or with all: true every one. */
  useDefault(ctx, input) {
    useDefaults(ctx, input.all === true ? null : { label: need(input, "label"), name: need(input, "name") }, yes(input));
    return input.all === true ? "Your kinds are as in the defaults" : `${need(input, "name")} is as in the defaults`;
  },

  revealKinds() {
    if (!fs.existsSync(kindsFile())) refuse("There is no kinds.yaml yet; the first change makes it");
    revealFile(kindsFile());
    return "Shown in its folder";
  },

  addLink(ctx, input) {
    const url = text(input, "url") ?? "";
    if (!/^https?:\/\/\S+$/i.test(url)) refuse("A link starts with http:// or https://");
    const project = need(input, "project", "Pick a project");
    if (!ctx.roots.some((r) => r.project === project)) refuse(`No project called ${project}`);
    const had = ctx.store.byLocation(url), title = text(input, "title"), note = text(input, "note");
    addItem(ctx, url, { project, ...(title ? { title } : {}), ...(note ? { meta: { note } } : {}) });
    return had ? "That link was already saved; updated it" : "Link saved. Nothing was downloaded";
  },

  /** Title, note and kind; only what is given changes. kind "unsorted" with proposed puts a guess back (Undo). */
  edit(ctx, input) {
    const item = itemOf(ctx, need(input, "id"));
    const title = text(input, "title"), note = text(input, "note"), kind = text(input, "kind"), proposed = text(input, "proposed");
    if (title === "") refuse("A document needs a title");
    const o: AddOptions = { ...(title ? { title } : {}), ...(note !== undefined ? { meta: { note } } : {}) };
    if (kind !== undefined && kind !== item.kind) {
      if (kind !== "unsorted") o.kind = kindOf(ctx, kind);
      else if (proposed) o.proposeKind = proposed;
      else o.kind = kind;
    }
    change(ctx, item, o);
    return "Saved";
  },

  replace(ctx, input) {
    const old = itemOf(ctx, need(input, "old"));
    const next = itemOf(ctx, need(input, "by", "Pick the newer document from the list"));
    supersede(ctx, next.id, old.id);
    return `Replaced by ${next.title}`;
  },

  features(ctx, input) {
    const item = itemOf(ctx, need(input, "id"));
    const names = Array.isArray(input.features) && input.features.every((x) => typeof x === "string")
      ? (input.features as string[]) : refuse("That request is not one this page sends");
    setFeatures(ctx, item.id, names);
    return names.length ? `Features: ${names.join(", ")}` : "No feature";
  },

  also(ctx, input) {
    const item = itemOf(ctx, need(input, "id"));
    const names = Array.isArray(input.projects) && input.projects.every((x) => typeof x === "string")
      ? (input.projects as string[]) : refuse("That request is not one this page sends");
    setAlso(ctx, item.id, names);
    return names.length ? `Also for: ${names.join(", ")}` : `Only for ${item.project}`;
  },

  /** One dropped file, as base64: a copy goes to its place; the original is not on this machine's side of the request. */
  file(ctx, input) {
    const name = need(input, "name"), data = typeof input.data === "string" ? input.data : refuse("That request is not one this page sends");
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > MAX_FILE_BYTES) refuse(`${name} is over the limit of ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    const item = fileDocument(ctx, {
      from: { name, bytes }, kind: need(input, "kind", "Pick a kind"), project: need(input, "project", "Pick a project"),
      feature: text(input, "feature") || undefined, title: text(input, "title") || undefined,
    });
    return { id: item.id, message: `Saved to ${path.relative(workspaceRoot(), item.location)}` };
  },

  unfile(ctx, input) {
    undoFiling(ctx, need(input, "id"));
    return "Taken back. The copy is in .catalog/undone/";
  },

  /** Shows the file in the file manager of the machine the dashboard runs on. */
  reveal(ctx, input) {
    const item = itemOf(ctx, need(input, "id"));
    if (item.mode === "url" || !fs.existsSync(item.location)) refuse("There is no file to show");
    revealFile(item.location);
    return "Shown in its folder";
  },

  delete(ctx, input) {
    const item = itemOf(ctx, need(input, "id"));
    deleteItem(ctx, item);
    return item.mode === "url" ? "Link removed" : `Deleted ${item.title}`;
  },

  close(ctx, input) {
    const item = itemOf(ctx, need(input, "id"));
    closeItems(ctx, { id: item.id });
    const r = ctx.kinds.kinds[item.kind]?.retention;
    return r && r !== "keep" && r.closed_days ? `Closed. The ${r.closed_days}-day clock started` : "Closed";
  },
};

/** One request of the page. A refused one is ok:false with one plain sentence. */
export function runAction(ctx: Ctx, action: string, input: unknown): ActResult {
  try {
    if (!Object.hasOwn(ACTIONS, action) || typeof input !== "object" || input === null) refuse("That request is not one this page sends");
    const done = ACTIONS[action](ctx, input as Input);
    return { ok: true, ...(typeof done === "string" ? { message: done } : done) };
  } catch (e) {
    return { ok: false, message: (e as Error).message, ...(e instanceof NeedsYes ? { deletes: e.deletes } : {}) };
  }
}

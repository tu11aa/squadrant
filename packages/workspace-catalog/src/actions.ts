// What the dashboard's Documents page may do. It calls the functions the CLI calls; only "delete" removes a file.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { addItem, closeItems, locate, setAlso, setFeatures, supersede, type AddOptions, type Ctx } from "./catalog.js";
import { fileDocument, undoFiling } from "./filing.js";
import { addKind, addRule } from "./kinds-change.js";
import type { Retention } from "./kinds.js";
import { deleteItem } from "./retention.js";
import { workspaceRoot } from "@squadrant/shared";
import type { Item } from "./types.js";

export interface ActResult { ok: boolean; message: string; id?: string; }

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
    try {
      return addRule(ctx, kind, rule.match, rule.rel) ? `${done}. Rule added for this folder` : `${done}. No rule added: an earlier rule in kinds.yaml already covers this folder`;
    } catch (e) {
      return `${done}. No rule added: ${(e as Error).message}`;
    }
  },

  newKind(ctx, input) {
    const name = need(input, "name", "Give the kind a name");
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) refuse("Name: lowercase letters, digits, - and _");
    if (Object.hasOwn(ctx.kinds.kinds, name)) refuse(`There is already a kind called ${name}`);
    const describe = need(input, "describe", "Write one line saying what it is");
    const group = need(input, "group");
    if (!Object.hasOwn(ctx.kinds.groups, group)) refuse(`No group called ${group}`);
    const r = input.retention as { fallback_days?: unknown; then?: unknown } | "keep" | undefined;
    const retention: Retention = r === "keep" ? "keep"
      : typeof r === "object" && r !== null && Number.isInteger(r.fallback_days) && (r.fallback_days as number) > 0 && (r.then === "hide" || r.then === "delete")
        ? { fallback_days: r.fallback_days as number, then: r.then }
        : refuse("Say how long to keep it: a whole number of days");
    const waiting = ctx.store.list({ inbox: true }).filter((i) => i.status !== "deleted" && i.meta.proposed_kind === name).length;
    addKind(ctx, name, { group, describe, retention });
    return `Kind ${name} added${waiting ? `. ${waiting} waiting document${waiting === 1 ? "" : "s"} sorted` : ""}`;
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
    return { ok: false, message: (e as Error).message };
  }
}

// Filing a document someone hands over (dropped on the page, or named by path): a copy goes to its place, and back out on Undo.
import fs from "node:fs";
import path from "node:path";
import { addItem, newPath, type Ctx } from "./catalog.js";
import { fingerprint } from "./fingerprint.js";
import { STAGING, unitOf } from "./kinds.js";
import { catalogDir } from "./store.js";
import type { Item } from "./types.js";

export interface FileRequest {
  /** What to file: its bytes under the name it had, or the path of a local file or folder. The original stays where it is. */
  from: { name: string; bytes: Uint8Array } | { path: string };
  kind: string; project: string; feature?: string; title?: string; date?: boolean;
}

/** Copies the document into the place `workspace new` answers and catalogues it. Overwrites nothing. */
export function fileDocument(ctx: Ctx, o: FileRequest): Item {
  const source = "path" in o.from ? path.resolve(o.from.path) : null;
  const name = source ? path.basename(source) : path.basename((o.from as { name: string }).name.replaceAll("\\", "/"));
  if (!name || name === "." || name === "..") throw new Error("the document needs a file name");
  if (source && !fs.existsSync(source)) throw new Error(`no such file: ${source}`);
  const isDir = source !== null && fs.statSync(source).isDirectory(), ext = isDir ? "" : path.extname(name);
  const unit = Object.hasOwn(ctx.kinds.kinds, o.kind) ? unitOf(ctx.kinds, o.kind) : "file"; // newPath refuses an unknown kind
  if (isDir && unit === "file") throw new Error(`one ${o.kind} is a file, not a folder; pick another kind or file its documents one by one`);
  // A kind whose documents are folders gets one around a single file.
  const wrap = !isDir && unit === "folder";
  const title = o.title?.trim() || (isDir ? name : path.basename(name, ext));
  for (;;) {
    const place = newPath(ctx, { kind: o.kind, project: o.project, feature: o.feature, title, date: o.date, ext: wrap ? "" : ext });
    // The copy is made beside its place and moved there whole, so a copy that fails leaves nothing under the name.
    const stage = fs.mkdtempSync(path.join(path.dirname(place), STAGING));
    try {
      const made = path.join(stage, "copy");
      if (wrap) fs.mkdirSync(made);
      const dest = wrap ? path.join(made, name) : made;
      // The destination of cpSync must not exist yet: some Node versions refuse even an empty folder.
      if (isDir) fs.cpSync(fs.realpathSync(source), made, { recursive: true });
      else if (source) fs.copyFileSync(source, dest);
      else fs.writeFileSync(dest, (o.from as { bytes: Uint8Array }).bytes);
      // Claim the name, which throws when it is taken, then put the copy over our own empty claim.
      if (wrap || isDir) fs.mkdirSync(place);
      else fs.writeFileSync(place, "", { flag: "wx" });
      fs.renameSync(made, place);
    } catch (e) {
      if (["EEXIST", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException).code ?? "")) continue; // someone took the name just now
      throw e;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    const item = addItem(ctx, place, { kind: o.kind, title });
    return ctx.store.update(item.id, {}, "updated", ctx.by, { filed: source ?? name });
  }
}

/** Takes back what fileDocument did, while the copy is still as it was filed. The copy moves to .catalog/undone/; nothing is deleted. */
export function undoFiling(ctx: Ctx, id: string): string {
  const i = ctx.store.get(id);
  if (!i || i.status === "deleted" || !ctx.store.events(id).some((e) => e.detail.filed !== undefined)) throw new Error("that document was not filed from here, so it stays");
  if (!fs.existsSync(i.location) || fingerprint(i.location).hash !== i.hash) throw new Error("the document changed since it was filed, so it stays");
  const dest = path.join(catalogDir(), "undone", `${id}-${path.basename(i.location)}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(i.location, dest);
  ctx.store.update(id, { status: "deleted", inbox: false }, "deleted", ctx.by, { reason: "filing undone", kept: dest });
  return dest;
}

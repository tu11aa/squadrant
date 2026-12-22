// How the catalog recognises a file or folder again after a move, and when it last changed.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SKIP_NAMES } from "./kinds.js";

export interface Fingerprint { hash: string; size: number; mtime: Date; unit: "file" | "folder"; inner?: Inner; }
/** The documents inside a folder item, for search and for the page: no pictures, code or data. total counts them all. */
export interface Inner { files: string[]; total: number; }

/** Names kept per folder item; those nearest the top first. */
export const INNER_MAX = 300;
const DOCUMENT = /\.(md|html?|txt|pdf|docx?|xlsx?|pptx?|csv)$/i;
const depth = (rel: string) => rel.split("/").length;

export function innerOf(files: string[]): Inner {
  const docs = files.filter((f) => DOCUMENT.test(f)).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));
  return { files: docs.slice(0, INNER_MAX), total: docs.length };
}

const CONTENT_HASH_MAX = 8 * 1024 * 1024;

/** Every regular file below a folder. Symlinks are not followed. */
export function listFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    if (SKIP_NAMES.has(e.name)) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** File: hash of the content, or of size and mtime above 8 MB. Folder: hash of its file names and sizes; mtime = the newest file's. */
export function fingerprint(p: string): Fingerprint {
  const st = fs.statSync(p);
  const sha = createHash("sha256");
  if (!st.isDirectory()) {
    const hash = st.size <= CONTENT_HASH_MAX ? "sha256:" + sha.update(fs.readFileSync(p)).digest("hex") : `meta:${st.size}:${st.mtimeMs}`;
    return { hash, size: st.size, mtime: st.mtime, unit: "file" };
  }
  let size = 0, newest = 0;
  const files = listFiles(p).sort();
  for (const rel of files) {
    const f = fs.lstatSync(path.join(p, rel));
    size += f.size;
    newest = Math.max(newest, f.mtimeMs);
    sha.update(`${rel}\t${f.size}\n`);
  }
  return { hash: "tree:" + sha.digest("hex"), size, mtime: newest ? new Date(newest) : st.mtime, unit: "folder", inner: innerOf(files) };
}

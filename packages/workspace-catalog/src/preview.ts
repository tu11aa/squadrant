// A glance at a document for the drawer and the sort dialog: never the whole text, nothing when there is nothing useful.
import fs from "node:fs";
import path from "node:path";
import { listFiles } from "./fingerprint.js";
import type { Item } from "./types.js";

export interface Preview {
  /** The first real paragraph of a document. */
  para?: string;
  /** The first rows of a table. */
  rows?: string[][];
  /** The first lines as they are. */
  head?: string;
  image?: true;
  files?: string[];
  total?: number;
}

const READ_BYTES = 32 * 1024, IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const PROSE = new Set([".md", ".txt", ""]);
const DATA = new Set([".json", ".jsonl", ".yaml", ".yml", ".toml", ".xml", ".log", ".sql", ".sh", ".py", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".css", ".diff", ".patch"]);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

/** The start of the file, or null when it is not text. */
function start(file: string): string | null {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(READ_BYTES);
    const read = buf.subarray(0, fs.readSync(fd, buf, 0, READ_BYTES, 0));
    return read.includes(0) ? null : read.toString("utf8");
  } finally { fs.closeSync(fd); }
}

/** Skips front matter, headings, code, tables, lists, quotes and comments. */
function paragraph(body: string): string | null {
  const lines = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const out: string[] = [];
  let fenced = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("```") || t.startsWith("~~~")) { fenced = !fenced; if (out.length) break; continue; }
    if (fenced) continue;
    if (!t || /^(#|>|\||<|[-*+] |\d+[.)] |(-{3,}|={3,})$)/.test(t)) { if (out.length) break; continue; }
    out.push(t);
  }
  const plain = out.join(" ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "");
  return plain ? cut(plain, 400) : null;
}

/** Enough of CSV for a glance: quoted cells, doubled quotes; one row per line. */
function cells(line: string, sep: string): string[] {
  const out = [""];
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' && quoted && line[i + 1] === '"') out[out.length - 1] += line[++i];
    else if (c === '"') quoted = !quoted;
    else if (c === sep && !quoted) out.push("");
    else out[out.length - 1] += c;
  }
  return out.slice(0, 6).map((v) => cut(v.trim(), 40));
}

export function preview(item: Item): Preview {
  if (item.mode === "url" || item.status === "deleted") return {};
  try {
    const st = fs.lstatSync(item.location);
    if (st.isDirectory()) {
      const files = listFiles(item.location).sort();
      return files.length ? { files: files.slice(0, 8), total: files.length } : {};
    }
    if (!st.isFile()) return {};
    const ext = path.extname(item.location).toLowerCase();
    if (IMAGES.has(ext)) return st.size <= IMAGE_BYTES ? { image: true } : {};
    const table = ext === ".csv" || ext === ".tsv";
    if (!table && !PROSE.has(ext) && !DATA.has(ext)) return {};
    const body = start(item.location);
    if (!body?.trim()) return {};
    const head = cut(body.split(/\r?\n/).slice(0, 12).join("\n"), 1200);
    if (table) return { head, rows: body.split(/\r?\n/).filter(Boolean).slice(0, 4).map((l) => cells(l, ext === ".tsv" ? "\t" : ",")) };
    const para = PROSE.has(ext) ? paragraph(body) : null;
    return { head, ...(para ? { para } : {}) };
  } catch {
    return {}; // harmless: gone or unreadable since the last scan
  }
}

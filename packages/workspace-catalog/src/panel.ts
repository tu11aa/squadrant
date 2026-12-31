// The dashboard's Documents tab. Reading never creates the catalog; only act() writes, to one that exists.
import fs from "node:fs";
import path from "node:path";
import { loadConfig, runDir, type DashboardPanel, type DocumentRootsExport, type PanelNeed, type PanelResponse, type PanelSummary } from "@squadrant/shared";
import { MAX_FILE_BYTES, runAction, type ActResult } from "./actions.js";
import { foldedFiles, innerDocuments, type Ctx } from "./catalog.js";
import { listFiles } from "./fingerprint.js";
import { allRoots, groupOf, loadKinds, type Kinds, type Root } from "./kinds.js";
import { renderPage } from "./page.js";
import { preview } from "./preview.js";
import { formatSize, status } from "./retention.js";
import { catalogExists, openStore, requireSqlite } from "./store.js";
import type { Item } from "./types.js";

const rootsOf = (declared: DocumentRootsExport) => (kinds: Kinds): Root[] => {
  const projects = Object.keys(loadConfig().projects);
  return allRoots(kinds, projects, declared(projects));
};

/** Opened per call and closed again, so a scan in another process is seen at once. ctx is null when there is no catalog. */
function read<T>(fn: (ctx: Ctx | null, kinds: Kinds) => T): T {
  requireSqlite(); // the tab and the Home card say why, even before there is a catalog
  const kinds = loadKinds(undefined, { create: false });
  if (!catalogExists()) return fn(null, kinds);
  const store = openStore(undefined, { readOnly: true });
  try {
    return fn({ store, kinds, roots: [], by: "", now: () => new Date() }, kinds);
  } finally {
    store.close();
  }
}

function summary(ctx: Ctx | null, kinds: Kinds): PanelSummary {
  if (!ctx) return { level: "ok", lines: ["No catalog yet.", "Look first: squadrant workspace scan --dry-run", "Then fill it: squadrant workspace reconcile"] };
  const live = ctx.store.list({ status: ["current"] });
  const s = status(ctx);
  const missing = ctx.store.list({ missing: true }).filter((i) => i.status !== "deleted").length;
  const parts = new Map<string, { label: string; value: number; color: string }>();
  for (const k of [...Object.keys(kinds.kinds), ...live.map((i) => i.kind)]) {
    const g = groupOf(kinds, k);
    if (!parts.has(g.id)) parts.set(g.id, { label: g.label, value: 0, color: g.color });
  }
  for (const i of live) parts.get(groupOf(kinds, i.kind).id)!.value++;
  const waiting = Object.values(s.proposedKinds).reduce((a, n) => a + n, 0);
  const needs: PanelNeed[] = [];
  if (s.inbox) needs.push({ level: "attention", text: "Documents to sort", detail: waiting ? `${waiting} ${waiting === 1 ? "waits" : "wait"} for a new kind` : "No kind yet", count: s.inbox, path: "sort" });
  if (s.deletable.count) needs.push({ level: "attention", text: "Documents to delete", detail: `${formatSize(s.deletable.bytes)} you can free`, count: s.deletable.count, path: "del" });
  if (missing) needs.push({ level: "error", text: "Documents missing", detail: "Gone from where they were", count: missing, path: "miss" });
  return {
    level: needs.length ? "attention" : "ok",
    badge: s.inbox + s.deletable.count + missing || undefined,
    lines: s.lastReconcile ? [] : ["Nothing expires before the first: squadrant workspace reconcile"],
    figures: [
      { label: "Documents", value: live.length },
      { label: "On disk", value: formatSize(live.reduce((a, i) => a + (i.size ?? 0), 0)) },
      { label: "Projects", value: new Set(live.map((i) => i.project)).size },
    ],
    parts: [...parts.values()],
    needs,
  };
}

/** `workspace reconcile`, as the page asks for it. The host runs it in a process of its own: this one serves the dashboard. */
async function check(reconcileOutside: () => Promise<void>): Promise<ActResult> {
  try {
    await reconcileOutside();
    return { ok: true, message: "Checked" };
  } catch (e) {
    const { message } = e as Error;
    return { ok: false, message: message.includes("database is locked") ? "The catalog is busy with another change. Try again in a moment." : `Could not check: ${message}` };
  }
}

const MAX_SERVED = 64 * 1024 * 1024;
const TEXT = "text/plain; charset=utf-8";
const HTML = "text/html; charset=utf-8";
/** Types a browser shows without running anything in them. */
const PASSIVE: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".pdf": "application/pdf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
};
const TEXT_EXT = new Set(["", ".md", ".txt", ".json", ".jsonl", ".csv", ".tsv", ".yaml", ".yml", ".toml", ".xml", ".log", ".sql", ".sh", ".py",
  ".js", ".mjs", ".ts", ".tsx", ".jsx", ".css", ".diff", ".patch"]);

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const wrap = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${attr(title)}</title>
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style></head><body>${body}</body></html>`;

/**
 * One catalogued file. A document's script must never run with the dashboard's origin, whatever headers the server
 * adds: HTML sits in a sandboxed frame without allow-same-origin, and SVG is shown as an image.
 */
function serve(i: Pick<Item, "mode" | "status" | "location" | "title">): PanelResponse | null {
  if (i.mode === "url" || i.status === "deleted") return null;
  let file = i.location;
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st?.isDirectory()) {
    // The page of a live check is review.html (t100), first as on the planner board.
    const index = ["review.html", "index.html"].map((f) => path.join(runDir(i.location), f)).find((f) => fs.lstatSync(f, { throwIfNoEntry: false })?.isFile());
    if (!index) {
      const names = listFiles(file).sort();
      return { contentType: TEXT, body: `${file}\n${names.length} files\n\n${names.slice(0, 2000).join("\n")}${names.length > 2000 ? "\n…" : ""}\n` };
    }
    file = index;
  } else if (!st?.isFile()) {
    return null;
  }
  const size = fs.statSync(file).size;
  if (size > MAX_SERVED) return { contentType: TEXT, body: `${file}\n${formatSize(size)}: too large to show here. Open it from its folder.\n` };
  const ext = path.extname(file).toLowerCase();
  if (ext === ".html" || ext === ".htm") {
    return { contentType: HTML, body: wrap(i.title, `<iframe sandbox="allow-scripts allow-popups" title="${attr(i.title)}" srcdoc="${attr(fs.readFileSync(file, "utf8"))}"></iframe>`) };
  }
  if (ext === ".svg") return { contentType: HTML, body: wrap(i.title, `<img alt="${attr(i.title)}" src="data:image/svg+xml;base64,${fs.readFileSync(file).toString("base64")}">`) };
  return { contentType: PASSIVE[ext] ?? (TEXT_EXT.has(ext) ? TEXT : "application/octet-stream"), body: fs.readFileSync(file) };
}

/**
 * One document inside a folder item. Only a name the catalog lists or once had an entry for, and only if, links
 * followed, it is still inside the folder: a file or a directory on the way can have been swapped for a link since.
 */
function serveInner(ctx: Ctx, i: Item, name: string): PanelResponse | null {
  if (!innerDocuments(ctx, i).files.includes(name) && !foldedFiles(ctx).get(i.id)?.some((f) => f.file === name)) return null;
  let file: string, folder: string;
  try {
    file = fs.realpathSync(path.join(i.location, name));
    folder = fs.realpathSync(i.location);
  } catch {
    // harmless: no such file, and the reader gets a 404
    return null;
  }
  return file.startsWith(folder + path.sep) ? serve({ ...i, location: file, title: name }) : null;
}

/** The documents these writers made, newest first (`crew:<task>`, `session:<id>`), for the card of their task (#1269). */
export function documentsBy(by: string[]): { id: string; title: string; kind: string; location: string; at: number }[] {
  return read((ctx) => {
    if (!ctx) return [];
    const made = new Set(ctx.store.events().filter((e) => e.type === "created" && by.includes(e.by)).map((e) => e.item));
    return ctx.store.list({ status: ["current"] }).filter((i) => made.has(i.id) && !i.missing)
      .map((i) => ({ id: i.id, title: i.title, kind: i.kind, location: i.location, at: Date.parse(i.updatedAt) })).sort((a, b) => b.at - a.at);
  });
}

/** The catalog's record of this file or folder, when there is one (#1269). */
export function documentAt(location: string): { kind: string } | undefined {
  return read((ctx) => ctx?.store.byLocation(location));
}

/** declared: the folders the modules own (#1336), which the CLI host lists. */
export const createWorkspacePanel = (reconcileOutside: () => Promise<void>, declared: DocumentRootsExport = () => []): DashboardPanel => {
  const roots = rootsOf(declared);
  return {
    id: "workspace",
    title: "Documents",
    order: 10,
    summary: () => read(summary),
    page: () => read((ctx, kinds) => renderPage(ctx && { ...ctx, roots: roots(kinds) }, kinds, "panel")),
    get: (p, query) => {
      const [, what, id] = /^(item|preview)\/(w[a-z0-9]+)$/.exec(p) ?? [];
      if (!id) return null;
      return read((ctx) => {
        const i = ctx?.store.get(id);
        if (!i) return null;
        if (what === "preview") return { contentType: "application/json", body: JSON.stringify(preview(i)) };
        const inner = query.get("file");
        return inner === null ? serve(i) : serveInner(ctx!, i, inner);
      });
    },
    maxActBytes: Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64 * 1024, // a dropped file, as base64
    act: async (action, input) => {
      if (!catalogExists()) return { ok: false, message: "No catalog yet. Start it in a terminal: squadrant workspace reconcile" };
      if (action === "check") return check(reconcileOutside);
      const kinds = loadKinds(undefined, { create: false });
      const store = openStore();
      try {
        return runAction({ store, kinds, roots: roots(kinds), by: "dashboard", now: () => new Date() }, action, input);
      } finally {
        store.close();
      }
    },
  };
};

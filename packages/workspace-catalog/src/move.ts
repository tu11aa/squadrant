// Moving documents on disk together with their entries, with a list that puts everything back.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { workspaceRoot } from "@squadrant/shared";
import { isSkipped, locate, type Ctx } from "./catalog.js";
import { listFiles } from "./fingerprint.js";
import { classify } from "./kinds.js";
import { catalogDir } from "./store.js";
import type { Item } from "./types.js";

export interface Move { from: string; to: string; }
export interface PlannedMove extends Move { documents: number; problem: string | null; }

/** A file changed this recently may still be open in a session. */
export const RECENT_MINUTES = 10;

const under = (dir: string, p: string) => p === dir || p.startsWith(dir + path.sep);
const live = (ctx: Ctx) => ctx.store.list({ status: ["current", "superseded", "expired"] });

/** Absolute, ~, or relative to the workspace root ("demo/artifacts/reports/a.md"). A trailing slash on `to` means: into that folder. */
export function toMove(from: string, to: string): Move {
  const abs = (p: string) => path.resolve(workspaceRoot(), p.replace(/^~(?=\/|$)/, os.homedir()));
  return { from: abs(from), to: to.endsWith("/") ? path.join(abs(to), path.basename(from)) : abs(to) };
}

/** One move per line: old path, a tab, new path. Empty lines and lines that start with # are skipped. */
export function readMoves(file: string): Move[] {
  return fs.readFileSync(file, "utf8").split("\n").flatMap((line, n) => {
    if (!line.trim() || line.startsWith("#")) return [];
    const parts = line.split("\t").map((p) => p.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error(`${file}:${n + 1}: expected <old path><tab><new path>`);
    return [toMove(parts[0], parts[1])];
  });
}

/** What each move would do, and why it cannot be done. Changes nothing. */
export function planMoves(ctx: Ctx, moves: Move[], o: { recent?: boolean } = {}): PlannedMove[] {
  const items = live(ctx);
  return moves.map((m, n) => ({
    ...m, documents: items.filter((i) => under(m.from, i.location)).length,
    problem: problemWith(ctx, m, o.recent ?? false) ?? clash(m, moves.filter((_, k) => k !== n)) ?? (items.some((i) => under(m.to, i.location)) ? "the catalog still has a missing document at the new place" : null),
  }));
}

const clash = (m: Move, others: Move[]) => (others.some((x) => under(x.from, m.from) || under(m.from, x.from)) ? "another line moves this too"
  : others.some((x) => under(x.to, m.to) || under(m.to, x.to)) ? "another line moves to the same place" : null);

function problemWith(ctx: Ctx, m: Move, recent: boolean): string | null {
  if (!fs.lstatSync(m.from, { throwIfNoEntry: false })) return "no such file";
  if (fs.lstatSync(m.to, { throwIfNoEntry: false })) return "there is something at the new place already";
  if (under(m.from, m.to)) return "the new place is inside the old one";
  for (const p of [m.from, m.to]) {
    const at = locate(ctx, p), segs = at?.rel.split("/") ?? [];
    const loose = (s: string) => s.normalize("NFC").toLowerCase();
    if (at && at.location !== p && loose(at.location) === loose(p)) return `write it as it is spelled on disk: ${at.location}`;
    if (!at || at.mode !== "managed" || at.location !== p) return `${p} is not in a project of the workspace`;
    if (segs.length < 2 || (segs.length === 2 && segs[1] === "artifacts") || isSkipped(at.rel, at.mode, at.root)) return `${p} is not a document; squadrant or a tool owns it`;
  }
  if (recent) return null;
  const files = fs.statSync(m.from).isDirectory() ? listFiles(m.from).map((f) => path.join(m.from, f)) : [m.from];
  const age = (ctx.now().getTime() - Math.max(0, ...files.map((f) => fs.lstatSync(f).mtimeMs))) / 60_000;
  return age < RECENT_MINUTES ? `changed ${Math.max(0, Math.floor(age))} minutes ago (limit ${RECENT_MINUTES}); a session may still write to it` : null;
}

/** Moves all of them, or none when one has a problem. list: the file that puts them back. */
export function applyMoves(ctx: Ctx, moves: Move[], o: { recent?: boolean } = {}): { list: string; moved: number; documents: number } {
  const plan = planMoves(ctx, moves, o), bad = plan.filter((p) => p.problem);
  if (bad.length) throw new Error(`nothing was moved:\n${bad.map((p) => `  ${p.from}: ${p.problem}`).join("\n")}`);
  const dir = path.join(catalogDir(), "moves");
  fs.mkdirSync(dir, { recursive: true });
  const list = path.join(dir, `undo-${ctx.now().toISOString().replace(/[-:.]/g, "")}.txt`);
  fs.writeFileSync(list, "# Puts these back: squadrant workspace move --undo <this file>\n", { flag: "wx" });
  let documents = 0;
  for (const m of plan) {
    fs.appendFileSync(list, `${m.to}\t${m.from}\n`); // before the move: undo skips a line that never happened
    documents += moveOne(ctx, m);
  }
  return { list, moved: plan.length, documents };
}

function moveOne(ctx: Ctx, m: Move): number {
  return ctx.store.transaction(() => {
    fs.mkdirSync(path.dirname(m.to), { recursive: true });
    fs.renameSync(m.from, m.to);
    try {
      const items = live(ctx).filter((i) => under(m.from, i.location));
      for (const i of items) relocate(ctx, i, m.to + i.location.slice(m.from.length));
      removeEmpty(ctx, path.dirname(m.from));
      return items.length;
    } catch (e) {
      fs.mkdirSync(path.dirname(m.from), { recursive: true });
      fs.renameSync(m.to, m.from);
      throw e;
    }
  });
}

/** The entry follows its file. One that waited to be sorted takes the kind of its new place. */
function relocate(ctx: Ctx, i: Item, location: string): void {
  const at = locate(ctx, location)!;
  ctx.store.update(i.id, { location, project: at.root.project, mode: at.mode }, "moved", ctx.by, { from: i.location, to: location });
  const place = i.inbox && !i.meta.proposed_kind && classify(at.rel, i.unit === "folder", ctx.kinds, at.root);
  if (place && !place.inbox) ctx.store.update(i.id, { kind: place.kind, inbox: false }, "reclassified", ctx.by, { from: i.kind, to: place.kind });
}

function removeEmpty(ctx: Ctx, dir: string): void {
  for (let d = dir; !ctx.roots.some((r) => under(d, r.path)) && !fs.readdirSync(d).length; d = path.dirname(d)) fs.rmdirSync(d);
}

/** Runs an undo list backwards. A move that never happened, or was undone, is skipped; anything else in the way stops all of it. */
export function undoMoves(ctx: Ctx, file: string): { list: string; moved: number; documents: number; skipped: number } {
  const all = readMoves(file).reverse(), todo = all.filter((m) => fs.existsSync(m.from) || !fs.existsSync(m.to));
  return { ...applyMoves(ctx, todo, { recent: true }), skipped: all.length - todo.length };
}

/** Where a path that is gone leads now, after the moves the catalog knows; null when it exists, or was never moved. */
export function movedTo(ctx: Pick<Ctx, "store">, abs: string): string | null {
  if (fs.existsSync(abs)) return null;
  const moves = ctx.store.events().filter((e) => e.type === "moved" && typeof e.detail.from === "string").reverse();
  let p = abs;
  for (let hop = 0; hop < 20; hop++) {
    const m = moves.find((e) => under(e.detail.from as string, p));
    if (!m) return null;
    p = (m.detail.to as string) + p.slice((m.detail.from as string).length);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** The documents that were once below a folder that is gone, and the folders that have since taken over their entries. */
export function movedOutOf(ctx: Pick<Ctx, "store">, dir: string): Set<string> {
  if (fs.existsSync(dir)) return new Set();
  const out = new Set<string>();
  for (const e of ctx.store.events()) {
    if (e.type === "moved" && typeof e.detail.from === "string" && under(dir, e.detail.from)) out.add(e.item);
    if (e.type === "deleted" && typeof e.detail.into === "string" && out.has(e.item)) out.add(e.detail.into);
  }
  return out;
}

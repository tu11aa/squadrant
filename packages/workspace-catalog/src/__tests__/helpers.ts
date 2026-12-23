// A throwaway workspace with one project "alpha" (and "demo"), wired the way the CLI wires the real one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Ctx } from "../catalog.js";
import { allRoots, DEFAULT_KINDS_YAML, parseKinds, type Kinds } from "../kinds.js";
import { openStore } from "../store.js";

export interface World { ws: string; ctx: Ctx; put(rel: string, body?: string, ageDays?: number): string; at(iso: string | Date): void; dispose(): void; }

export const DAY = 86_400_000;

/** The kinds.yaml of the first build: an operator may still have it, with kinds the defaults have dropped since (evidence). */
export const firstReleaseKinds = () => parseKinds(fs.readFileSync(new URL("./fixtures/kinds-first-release.yaml", import.meta.url), "utf8"), "x");

export function world(o: { kinds?: Kinds; memory?: boolean } = {}): World {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-ws-"));
  const before = process.env.SQUADRANT_WORKSPACE_DIR;
  process.env.SQUADRANT_WORKSPACE_DIR = ws;
  fs.mkdirSync(path.join(ws, "alpha"));
  fs.mkdirSync(path.join(ws, "demo"));
  let now: Date | null = null;
  const kinds = o.kinds ?? parseKinds(DEFAULT_KINDS_YAML, "kinds.yaml");
  const ctx: Ctx = { store: openStore(o.memory ? ":memory:" : undefined), kinds, roots: allRoots(kinds, ["alpha", "demo"]), by: "user:t", now: () => now ?? new Date() };
  return {
    ws, ctx,
    put(rel, body = rel, ageDays) {
      const p = path.isAbsolute(rel) ? rel : path.join(ws, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body);
      if (ageDays !== undefined) { const t = new Date(Date.now() - ageDays * DAY); fs.utimesSync(p, t, t); }
      return p;
    },
    at(t) { now = new Date(t); },
    dispose() { ctx.store.close(); process.env.SQUADRANT_WORKSPACE_DIR = before; fs.rmSync(ws, { recursive: true, force: true }); },
  };
}

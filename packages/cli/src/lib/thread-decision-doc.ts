// #1292: a parked thread's decision as a document, where `squadrant workspace new --kind decision` would put it.
import fs from "node:fs";
import { loadConfig } from "@squadrant/shared";
import { allRoots, loadKinds, newPath } from "@squadrant/workspace-catalog";

/** Writes a new document and returns its path; an existing one is never overwritten. The catalog picks it up on its next scan. */
export function saveDecisionDocument(project: string, title: string, body: string): string {
  const kinds = loadKinds(undefined, { create: false });
  const ctx = { kinds, roots: allRoots(kinds, Object.keys(loadConfig().projects)), now: () => new Date() };
  for (;;) {
    const file = newPath(ctx, { kind: "decision", project, title });
    try {
      fs.writeFileSync(file, body, { flag: "wx" });
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; // someone took the name just now
    }
  }
}

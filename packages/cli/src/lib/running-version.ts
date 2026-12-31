// Which build this daemon is. An update that does not change the daemon is installed while it runs on (Patrol, part 4):
// the same file, so the installed build is the one that runs, and a merged fix in it counts as being here.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export function codeOf(file: string): string | undefined {
  try { return createHash("sha1").update(readFileSync(file)).digest("hex"); } catch { /* harmless: not there for a moment, or a source run: then the version at the start counts */ return undefined; }
}

let looked: { at: string; code: string | undefined } | undefined;
/** `atStart`: the version this daemon was started as, `code`: its file then. Read again only when the file is another one. */
export function runningVersion(atStart: string, installed: () => string, code: string | undefined, file: string): string {
  let at: string;
  try { const s = statSync(file); at = `${file} ${s.ino} ${s.ctimeMs}`; } catch { /* harmless: gone for a moment while it is swapped */ return atStart; }
  if (looked?.at !== at) looked = { at, code: codeOf(file) };
  return code !== undefined && looked.code === code ? installed() : atStart;
}

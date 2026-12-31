import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

/** Follow a symlink chain (dangling included) so a rename replaces the file, not the link. */
function linkTarget(filePath: string): string {
  let current = filePath;
  for (let i = 0; i < 32; i++) {
    let link: string;
    try { link = fs.readlinkSync(current); } catch { /* harmless: no link, so this is the file itself */ return current; }
    current = path.resolve(path.dirname(current), link);
  }
  return current;
}

/**
 * Write via a temp file in the same directory, then rename, so a reader never sees a torn file. An existing
 * file keeps its mode (and a symlink stays a symlink); a new one gets `newMode`.
 */
export function writeFileAtomicSync(filePath: string, content: string, newMode?: number): void {
  const target = linkTarget(filePath);
  let mode = newMode;
  try { mode = fs.statSync(target).mode & 0o7777; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode: mode ?? 0o666, flag: "wx" });
    if (mode !== undefined) fs.chmodSync(tmp, mode); // the umask may have narrowed it
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

// #1295: fail any test that writes into the operator's real squadrant folders.
// setup-env points HOME at a temp dir; this catches what gets around that (a
// hardcoded path, a restored HOME). os.userInfo() ignores HOME.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";

const home = os.userInfo().homedir;
const guarded = [".local/state/squadrant", ".config/squadrant", "squadrant"].map((p) => path.join(home, p));

/** Refused writes. Code often swallows a failed write, so setup-env also fails the test from this list. */
export const violations: string[] = [];

function check(fn: string, target: unknown): void {
  if (typeof target !== "string" && !(target instanceof URL) && !Buffer.isBuffer(target)) return;
  const file = path.resolve(target instanceof URL ? target.pathname : String(target));
  if (!guarded.some((dir) => file === dir || file.startsWith(dir + path.sep))) return;
  violations.push(`${fn} ${file}`);
  throw new Error(`test wrote into a real operator folder: ${fn} ${file}`);
}

// name -> the argument positions that are written to
const writers: Record<string, number[]> = {
  writeFile: [0], appendFile: [0], mkdir: [0], mkdtemp: [0], rm: [0], rmdir: [0], unlink: [0], truncate: [0],
  chmod: [0], utimes: [0], rename: [0, 1], copyFile: [1], cp: [1], link: [1], symlink: [1], createWriteStream: [0], open: [0],
};
const readOnly = (flags: unknown) => flags === undefined || flags === "r" || flags === 0 || typeof flags === "function";

for (const target of [fs, fs.promises] as unknown as Record<string, unknown>[]) {
  for (const [name, positions] of Object.entries(writers)) {
    for (const fn of [name, `${name}Sync`]) {
      const original = target[fn] as ((...args: unknown[]) => unknown) | undefined;
      if (!original) continue;
      target[fn] = function (this: unknown, ...args: unknown[]) {
        if (name !== "open" || !readOnly(args[1])) for (const i of positions) check(fn, args[i]);
        return original.apply(this, args);
      };
    }
  }
}
syncBuiltinESMExports();

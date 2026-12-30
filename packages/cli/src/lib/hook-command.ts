// How a hook in a Claude settings file starts squadrant.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { shellQuote } from "@squadrant/core";

/** The dist/ this build runs from; from source there is no hook.js there. */
const DIST = dirname(fileURLToPath(import.meta.url));

/**
 * The start of a hook command, before `hooks`, `gate` or `crew _hook`: node, the small hook file and the CLI.
 * Older builds know their own entries by the CLI path at the end. Without a hook.js it is node and the CLI.
 */
export function hookCliCmd(dist: string = DIST, node: string = process.execPath): string {
  const hook = join(dist, "hook.js");
  return [node, ...(existsSync(hook) ? [hook] : []), join(dist, "index.js")].map(shellQuote).join(" ");
}

/** The command of a crew's own hooks. Undefined without a hook.js: then the bare `squadrant crew _hook` is written. */
export function crewHookCmd(dist: string = DIST): string | undefined {
  return existsSync(join(dist, "hook.js")) ? `${hookCliCmd(dist)} crew _hook` : undefined;
}

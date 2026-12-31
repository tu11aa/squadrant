// How a hook in a Claude settings file starts squadrant.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { shellQuote } from "@squadrant/core";

/** The dist/ this build runs from; from source there is no hook.js there. */
const DIST = dirname(fileURLToPath(import.meta.url));

const files = (dist: string) => ({ hook: join(dist, "hook.js"), cli: join(dist, "index.js") });

/**
 * The start of a global hook command, before `hooks` or `gate`. The shell looks for hook.js each time: after a swap
 * back to a build without it, node and the CLI still run, so no safety check goes silent. Older builds know their
 * own entries by the CLI path at the end. Without a hook.js in this build it is node and the CLI.
 */
export function hookCliCmd(dist: string = DIST, node: string = process.execPath): string {
  const { hook, cli } = files(dist);
  if (!existsSync(hook)) return [node, cli].map(shellQuote).join(" ");
  return `H=${shellQuote(hook)}; [ -e "$H" ] || H=; ${shellQuote(node)} \${H:+"$H"} ${shellQuote(cli)}`;
}

/**
 * The command of a crew's own hook for one event: the small file when it is there, else the bare command, which
 * survives a build that moved (pnpm and yarn have the version in the path). Undefined without a hook.js: then only
 * the bare `squadrant crew _hook` is written.
 */
export function crewHookCmd(dist: string = DIST, node: string = process.execPath): ((event: string) => string) | undefined {
  const { hook, cli } = files(dist);
  if (!existsSync(hook)) return undefined;
  const run = [node, hook, cli].map(shellQuote).join(" ");
  return (event) => `[ -e ${shellQuote(hook)} ] && exec ${run} crew _hook ${event}; squadrant crew _hook ${event}`;
}

#!/usr/bin/env node
// dist/hook.js: the way in of every Claude hook. The whole CLI costs about 120 ms of CPU to load and a hook runs on
// every tool call, so this file holds what a hook needs and no more. It is called as
//   node dist/hook.js <dist/index.js> hooks|gate|crew _hook ...
// The path of the CLI is there so that older builds still know these entries of settings.json as their own, and so
// that anything else than a hook can be handed to the CLI, which answers it as it always did.
import "./lib/suppress-sqlite-warning.js";
import { pathToFileURL } from "node:url";
import { runAgentHook, runClaudeHook, RULES_ONLY_AGENTS } from "./commands/hooks.js";
import { runGateHook } from "./lib/gate-request.js";
import { runCrewHook } from "./lib/crew-hook.js";
import { cliFailure } from "./lib/cli-failure.js";

const [cli] = process.argv.splice(2, 1);

/** The run that answers these words; undefined for words the CLI has to read. */
function hookRun([command, what, name, ...rest]: string[]): (() => Promise<void>) | undefined {
  if (!name) return undefined;
  if (command === "hooks" && (what === "claude" || RULES_ONLY_AGENTS.includes(what))) {
    if (name.startsWith("-") || !(rest.length === 0 || (rest.length === 2 && rest[0] === "--project"))) return undefined;
    const opts = { project: rest[1] };
    return what === "claude" ? () => runClaudeHook(name, opts) : () => runAgentHook(what, name, opts);
  }
  if (rest.length || name.startsWith("-")) return undefined;
  if (command === "gate" && what === "claude") return () => runGateHook(name);
  if (command === "crew" && what === "_hook") return () => runCrewHook(name);
  return undefined;
}

// Without a path: `node dist/hook.js --help`, the check that a new build loads.
if (cli && cli !== "--help") {
  const run = hookRun(process.argv.slice(2));
  (run ? run() : import(pathToFileURL(cli).href)).catch((e: unknown) => {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(cliFailure(process.argv, e));
  });
}

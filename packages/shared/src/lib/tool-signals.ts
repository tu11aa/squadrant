// Who says that a Claude session called a tool: squadrant's module inside the session, or a hook process (t104).
// The daemon keeps a mark (an empty file) for each session whose module reports its tools. The hooks that report the
// same look for it first and leave at once, without a process of ours. The checks that may refuse a call never look.
import { join } from "node:path";
import { stateRoot } from "./state-paths.js";

/** The built-in tools whose end the module reports. Mirrored in plugin/hooks/register.ts; never a web or MCP tool: a module that hears those turns off their running in the background and their live output. */
export const MODULE_TOOLS: readonly string[] = ["Read", "Grep", "Glob", "Bash", "Edit", "Write", "NotebookEdit"];

/** What the PreToolUse hook must see itself: calls it may refuse, a prompt the session schedules, and an open question. */
const ALWAYS_HOOKED = ["Bash", "Write", "Edit", "MultiEdit", "NotebookEdit", "AskUserQuestion", "CronCreate", "ScheduleWakeup", "mcp__squadrant__crew_signal_.*"];

const only = (tools: readonly string[]) => `^(?:${tools.join("|")})$`;
const allBut = (tools: readonly string[]) => `^(?!(?:${tools.join("|")})$)`;

/** Matchers of the hook entries in Claude's settings. */
export const TOOL_MATCHERS = {
  always: only(ALWAYS_HOOKED),
  notAlways: allBut(ALWAYS_HOOKED),
  module: only(MODULE_TOOLS),
  /** The global Read hook has the end of a Read. */
  moduleButRead: only(MODULE_TOOLS.filter((t) => t !== "Read")),
  notModule: allBut(MODULE_TOOLS),
} as const;

/** The folder of the marks. */
export const toolMarksDir = (root: string = stateRoot()): string => join(root, "plugin-control", "tools");

/** A session's mark in that folder: a crew's task id, else the pane key. Undefined for a name that is no such key. */
export function toolMarkName(s: { taskId?: string; paneKey?: string }): string | undefined {
  const name = s.taskId || s.paneKey;
  return name && /^[\w.:@ -]+(?:\/[\w.:@ -]+)?$/.test(name) && !/(^|\/)\.+(\/|$)/.test(name) ? name : undefined;
}

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Shell, before a hook's command: leave when the module of this session reports its tools. A background session has the
 * environment of another one (#1266) and no module: the mark it would find is not its own.
 */
export const moduleGuard = (dir: string): string =>
  `K="\${SQUADRANT_CREW_TASK_ID:-$SQUADRANT_PANE_KEY}"; [ -n "$K" ] && [ "$CLAUDE_CODE_SESSION_KIND" != bg ] && [ -e ${q(dir)}/"$K" ] && exit 0; `;

/** Shell, before a hook that has nothing to do in a session that is neither a crew nor a captain. */
export const ROLE_GUARD = `[ -z "$SQUADRANT_CREW_TASK_ID$SQUADRANT_ROLE" ] && exit 0; `;

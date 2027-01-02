// packages/cli/src/lib/captain-own-session.ts
//
// #1199: a child `claude` started from the captain's Bash (`claude -p "…"`) inherits SQUADRANT_ROLE=captain and the
// cwd, so its global hooks look like the captain's. Only the captain's own Claude process may move the mailbox
// generation, busy mark and acks. Identity by process ancestry: the captain claude is launched by the shell/cmux
// (no claude above it); a child claude has the captain's claude above it. The native-activity tracker cannot answer
// this: the child's SessionStart rebinds the same pane key to the child (session-activity.ts `rebind`).
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

export interface ProcInfo { pid: number; ppid: number; command: string }

/** Reads one process; undefined when it is unknown. */
export type ProcReader = (pid: number) => ProcInfo | undefined;

/** A Claude Code process: the `claude` binary, or node running its cli. A `sh -c "squadrant hooks claude …"` is not. */
export function isClaudeCommand(command: string): boolean {
  const argv0 = command.trim().split(/\s+/)[0] ?? "";
  return basename(argv0) === "claude" || /@anthropic-ai\/claude-code\//.test(command);
}

/** One `ps -A` snapshot of the whole process table, as a reader. Empty (so: fail open) when ps fails. */
export function snapshotProcReader(): ProcReader {
  const table = new Map<number, ProcInfo>();
  try {
    const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000, maxBuffer: 64 * 1024 * 1024 });
    for (const line of out.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (m) table.set(parseInt(m[1], 10), { pid: parseInt(m[1], 10), ppid: parseInt(m[2], 10), command: m[3] });
    }
  } catch { /* harmless: without the list of processes the session counts as its own */ }
  return (pid) => table.get(pid);
}

/**
 * True when this hook runs under a Claude process that itself sits under another Claude process (a child session of
 * the captain). Fails open: an unreadable chain says "not a child", so the real captain is never locked out.
 */
export function isChildClaudeHook(startPid: number, read: ProcReader, maxDepth = 32): boolean {
  let claudeSeen = 0;
  let pid = startPid;
  for (let i = 0; i < maxDepth && pid > 1; i++) {
    const p = read(pid);
    if (!p) return false;
    if (isClaudeCommand(p.command) && ++claudeSeen >= 2) return true;
    pid = p.ppid;
  }
  return false;
}

/**
 * `claude -p` (or an SDK app). Claude sets this itself, whatever it inherited, and squadrant opens only interactive
 * sessions with a role: so it is a child, also when it was detached and no claude is left above it (#1460). Costs nothing.
 */
export const isHeadlessClaude = (env: NodeJS.ProcessEnv): boolean => !!env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk");

let cached: boolean | undefined;
/** This hook process is a child session's hook (#1199). One `ps` snapshot per process, shared by every gate. */
export function thisHookIsChildClaude(): boolean {
  return (cached ??= isHeadlessClaude(process.env) || isChildClaudeHook(process.ppid, snapshotProcReader()));
}

const ROLE_ENV = ["SQUADRANT_CREW_TASK_ID", "SQUADRANT_PLANNER_TASK", "SQUADRANT_SIDE_NAME", "SQUADRANT_ROLE"];
/**
 * Must this hook stay silent, because the role in its environment is its parent's? `everyTool`: it runs on every tool
 * call, where the process list (about 30 ms) is too much. A session without a role is never asked about.
 */
export const speaksForParent = (everyTool: boolean): boolean =>
  ROLE_ENV.some((k) => process.env[k]) && (everyTool ? isHeadlessClaude(process.env) : thisHookIsChildClaude());

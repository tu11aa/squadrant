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

/** Reads one process (`ps -o ppid=,command=`); undefined when it is gone or ps fails. */
export type ProcReader = (pid: number) => ProcInfo | undefined;

/** A Claude Code process: the `claude` binary, or node running its cli. A `sh -c "squadrant hooks claude …"` is not. */
export function isClaudeCommand(command: string): boolean {
  const argv0 = command.trim().split(/\s+/)[0] ?? "";
  return basename(argv0) === "claude" || /@anthropic-ai\/claude-code\//.test(command);
}

export const defaultProcReader: ProcReader = (pid) => {
  try {
    const out = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }).trim();
    const m = /^(\d+)\s+(.*)$/s.exec(out);
    return m ? { pid, ppid: parseInt(m[1], 10), command: m[2] } : undefined;
  } catch { return undefined; }
};

/**
 * True when this hook runs under a Claude process that itself sits under another Claude process (a child session of
 * the captain). Fails open: an unreadable chain says "not a child", so the real captain is never locked out.
 */
export function isChildClaudeHook(startPid: number, read: ProcReader = defaultProcReader, maxDepth = 32): boolean {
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

// The last catch of every command. A hook stays fail-open and every error counts, as nobody reads it there; of a
// command only a programming or system error is a fault, a plain sentence is an answer to the person.
import { resolve } from "node:path";
import { isDeliveryUnknownError, isHookInvocation, isSocketUnreachableError } from "@squadrant/core";
import { isCrash, reportFault } from "@squadrant/shared";

/** The daemon is down or restarting: a fault of its own, which Patrol's run notices. */
const isDaemonAway = (e: unknown) => isSocketUnreachableError(e) || isDeliveryUnknownError(e) || (e as NodeJS.ErrnoException | undefined)?.syscall === "connect";

/**
 * What a hook could not tell the daemon. With the daemon away for a moment (a restart) the signal is lost all the
 * same: that is kept as one thing for all signals, and counts when it keeps happening.
 */
export function reportLostSignal(r: Parameters<typeof reportFault>[0], report: (r: Parameters<typeof reportFault>[0]) => unknown = reportFault): void {
  if (!isDaemonAway(r.error)) { report(r); return; }
  report({ area: r.area, what: "a signal of a hook was lost while the daemon was away", ...(r.project ? { project: r.project } : {}), ...(r.task ? { task: r.task } : {}) });
}

const parses = (s: string) => { try { JSON.parse(s); return true; } catch { return false; } };
/** The person's own JSON or file name, or a reader of the output that went away. */
function isWrongArgument(argv: readonly string[], error: unknown): boolean {
  const args = argv.slice(2).flatMap((a) => (/^--[\w-]+=/.test(a) ? [a.slice(a.indexOf("=") + 1)] : [a]));
  if (error instanceof SyntaxError) return args.some((a) => /^\s*[[{]/.test(a) && !parses(a));
  const { code, path } = error as NodeJS.ErrnoException;
  return code === "EPIPE" || (typeof path === "string" && args.some((a) => resolve(a) === resolve(path)));
}

/** Gives the exit code. */
export function cliFailure(argv: readonly string[], error: unknown, report: typeof reportFault = reportFault): number {
  const words = argv.slice(2, 4).join(" ");
  if (isHookInvocation(argv) && !(argv[2] === "gate" && argv[3] !== "claude")) {
    reportLostSignal({ area: "hooks", what: `a hook failed: squadrant ${words}`, error, first: true }, report);
    return 0;
  }
  // A daemon that is down is noticed by Patrol's own run.
  if (isCrash(error) && !isWrongArgument(argv, error) && (error as NodeJS.ErrnoException).syscall !== "connect") {
    report({ area: "commands", what: `squadrant ${argv[2] ?? ""} crashed`, error, first: true });
  }
  return 1;
}

// The last catch of every command. A hook stays fail-open and every error counts, as nobody reads it there; of a
// command only a programming or system error is a fault, a plain sentence is an answer to the person.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeliveryUnknownError, isHookInvocation, isSocketUnreachableError } from "@squadrant/core";
import { ConfigUnreadableError, isCrash, reportFault, type FaultArea } from "@squadrant/shared";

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

/**
 * A part that failed while the hook or the command goes on without it. A daemon that is away and a config that cannot
 * be read are told elsewhere.
 */
export function reportPart(area: FaultArea, what: string, error: unknown, more: { first?: boolean; project?: string } = {}): void {
  if (!isDaemonAway(error) && !(error instanceof ConfigUnreadableError)) reportFault({ area, what, error, ...more });
}

/** What JSON.parse says of a text; undefined when it is fine. */
const jsonError = (s: string) => { try { JSON.parse(s); return undefined; } catch (e) { return (e as Error).message; } };
const contentOf = (file: string) => { try { return readFileSync(file, "utf-8"); } catch { /* harmless: the word is no name of a file */ return undefined; } };
/** The person's own JSON or file name, or a reader of the output that went away. */
function isWrongArgument(argv: readonly string[], error: unknown): boolean {
  const args = argv.slice(2).flatMap((a) => (/^--[\w-]+=/.test(a) ? [a.slice(a.indexOf("=") + 1)] : [a]));
  // The same words about the argument, or about the file it names: then squadrant's own files are fine.
  if (error instanceof SyntaxError) return args.some((a) => jsonError(a) === error.message || jsonError(contentOf(a) ?? "0") === error.message);
  const { code, path } = error as NodeJS.ErrnoException;
  return code === "EPIPE" || (typeof path === "string" && args.some((a) => resolve(a) === resolve(path)));
}

/** Gives the exit code. */
export function cliFailure(argv: readonly string[], error: unknown, report: typeof reportFault = reportFault): number {
  const words = argv.slice(2, 4).join(" ");
  if (isHookInvocation(argv) && !(argv[2] === "gate" && argv[3] !== "claude")) {
    reportLostSignal({ area: argv[2] === "gate" ? "gate" : "hooks", what: `a hook failed: squadrant ${words}`, error, first: true }, report);
    return 0;
  }
  // A daemon that is down is noticed by Patrol's own run.
  if (isCrash(error) && !isWrongArgument(argv, error) && (error as NodeJS.ErrnoException).syscall !== "connect") {
    report({ area: "commands", what: `squadrant ${argv[2] ?? ""} crashed`, error, first: true });
  }
  return 1;
}

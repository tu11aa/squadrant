// The last catch of every command. A hook stays fail-open and every error counts, as nobody reads it there; of a
// command only a programming or system error is a fault, a plain sentence is an answer to the person.
import { isDeliveryUnknownError, isHookInvocation, isSocketUnreachableError } from "@squadrant/core";
import { isCrash, reportFault } from "@squadrant/shared";

/** The daemon is down or restarting: a fault of its own, which Patrol's run notices. */
const isDaemonAway = (e: unknown) => isSocketUnreachableError(e) || isDeliveryUnknownError(e) || (e as NodeJS.ErrnoException | undefined)?.syscall === "connect";

/** What a hook could not tell the daemon, unless the daemon was not there. */
export function reportLostSignal(r: Parameters<typeof reportFault>[0], report: typeof reportFault = reportFault): void {
  if (!isDaemonAway(r.error)) report(r);
}

/** Gives the exit code. */
export function cliFailure(argv: readonly string[], error: unknown, report: typeof reportFault = reportFault): number {
  const words = argv.slice(2, 4).join(" ");
  if (isHookInvocation(argv) && !(argv[2] === "gate" && argv[3] !== "claude")) {
    reportLostSignal({ area: "hooks", what: `a hook failed: squadrant ${words}`, error, first: true }, report);
    return 0;
  }
  // A daemon that is down is noticed by Patrol's own run.
  if (isCrash(error) && (error as NodeJS.ErrnoException).syscall !== "connect") {
    report({ area: "commands", what: `squadrant ${argv[2] ?? ""} crashed`, error, first: true });
  }
  return 1;
}

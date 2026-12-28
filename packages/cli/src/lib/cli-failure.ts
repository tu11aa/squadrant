// The last catch of every command. A hook stays fail-open and every error counts, as nobody reads it there; of a
// command only a programming or system error is a fault, a plain sentence is an answer to the person.
import { isHookInvocation } from "@squadrant/core";
import { isCrash, reportFault } from "@squadrant/shared";

/** Gives the exit code. */
export function cliFailure(argv: readonly string[], error: unknown, report: typeof reportFault = reportFault): number {
  const words = argv.slice(2, 4).join(" ");
  if (isHookInvocation(argv) && !(argv[2] === "gate" && argv[3] !== "claude")) {
    report({ area: "hooks", what: `a hook failed: squadrant ${words}`, error, first: true });
    return 0;
  }
  // A daemon that is down is noticed by Patrol's own run.
  if (isCrash(error) && (error as NodeJS.ErrnoException).syscall !== "connect") {
    report({ area: "commands", what: `squadrant ${argv[2] ?? ""} crashed`, error, first: true });
  }
  return 1;
}

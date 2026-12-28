// What is no fault of squadrant, and what counts at the first time.
import type { FaultEntry } from "@squadrant/shared";

/** The machine asleep or offline, the model API, GitHub's limits, a feature that is off, a wrong argument, a red test. */
export const NOT_A_FAULT = new RegExp([
  "(?<![\\w/#+-])(?:529|429)\\b", "(?<!machine is )overloaded", "rate.?limit", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "ECONNRESET",
  "fetch failed", "network is unreachable", "\\boffline\\b", "asleep", "\\bis (?:turned |switched )?off\\b", "not enabled",
  "no project '", "no such project", "unknown (?:command|option|project)", "not a registered", "\\btests? failed\\b", "\\d+ failed tests?",
].join("|"), "i");

const CRASHES = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "EvalError", "URIError"]);

/** The words decide only where a program told: a person means it, a lost message is lost whatever its text, and a crash is one (but for how fetch says "offline"). */
export const notAFault = (e: FaultEntry): boolean => {
  if (e.said || (e.area === "messages" && e.first)) return false;
  if (CRASHES.has(e.error?.name ?? "")) return /fetch failed/i.test(e.error!.message);
  return NOT_A_FAULT.test(`${e.what} ${e.error?.code ?? ""} ${e.error?.message ?? ""}`);
};
export const countsAtOnce = (e: FaultEntry): boolean => !!e.first || CRASHES.has(e.error?.name ?? "");

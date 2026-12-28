// What is no fault of squadrant, by its words, and what counts at the first time.
import type { FaultEntry } from "@squadrant/shared";

/** The machine asleep or offline, the model API, GitHub's limits, a feature that is off, a wrong argument, a red test. */
const NOT_A_FAULT = new RegExp([
  "(?<![\\w/#+-])(?:529|429)\\b", "overloaded", "rate.?limit", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "ECONNRESET",
  "fetch failed", "network is unreachable", "\\boffline\\b", "asleep", "\\bis (?:turned |switched )?off\\b", "not enabled",
  "no project '", "no such project", "unknown (?:command|option|project)", "not a registered", "\\btests? failed\\b", "\\d+ failed tests?",
].join("|"), "i");

const CRASHES = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "EvalError", "URIError"]);

/**
 * Only for text that was read: a log line, an event, an incident. What code or a person reported with reportFault was
 * meant, and is never judged by its words: a daemon that crashed on ECONNRESET crashed.
 */
export const notAFault = (text: string): boolean => NOT_A_FAULT.test(text);
export const countsAtOnce = (e: FaultEntry): boolean => !!e.first || CRASHES.has(e.error?.name ?? "");

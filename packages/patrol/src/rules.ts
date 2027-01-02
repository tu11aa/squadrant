// What is no fault of squadrant, by its words, and what counts at the first time.
import type { FaultEntry } from "@squadrant/shared";

/** The machine asleep, the model API, a rate limit. */
const MODEL_AWAY = new RegExp(["(?<![\\w/#+-])(?:529|429)\\b", "overloaded", "rate.?limit", "\\boffline\\b", "asleep"].join("|"), "i");
/** A feature that is off, a wrong argument, a red test. */
const NOT_A_FAULT = new RegExp([
  "\\bis (?:turned |switched )?off\\b", "not enabled",
  "no project '", "no such project", "unknown (?:command|option|project)", "not a registered", "\\btests? failed\\b", "\\d+ failed tests?",
].join("|"), "i");
/** The network or GitHub away, in the words of Node, git, ssh, curl, gh and the agents. */
const NETWORK_AWAY = new RegExp([
  "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "ECONNRESET", "fetch failed",
  "network is unreachable", "could not resolve host", "no such host", "no route to host", "error connecting to", "failed to connect to", "unable to connect",
  "\\bconnection error\\b", "connection (?:timed out|reset by peer)", "operation timed out", "i/o timeout", "TLS handshake timeout", "SSL_ERROR_SYSCALL",
  "\\bHTTP 5\\d\\d\\b", "returned error: 5\\d\\d\\b", "API Error: 5\\d\\d\\b", "\\bupstream 5\\d\\d\\b", "\\bfailed \\(5\\d\\d\\)",
].join("|"), "i");
/** How Go, and so gh, writes a request that got no answer at all: its method, its address and any reason. An answer that says no looks different. */
const NO_ANSWER = /\b(?:Get|Head|Post|Put|Patch|Delete) "https?:\/\/(?:[^"\/@]*@)?([^"\/]+)[^"]*": ([^\n]{1,160})/;
/** The same words about something on this machine are ours. */
const LOCAL = /\.sock\b|\blocalhost\b|\b127\.0\.0\.1\b|\[::1\]|\bsquadrantd\b(?!\])|\bcmux\b/i;

const CRASHES = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "EvalError", "URIError"]);

const knownAway = (text: string): boolean => MODEL_AWAY.test(text) || (NETWORK_AWAY.test(text) && !LOCAL.test(text));
/**
 * A request that got no answer, for a reason no list above knows: a certificate, a connection cut off. No fault of ours,
 * but worth a look, as it can also be a setting of this Mac. In words that are the same for each request.
 */
export function noAnswer(text: string): string | undefined {
  const m = NO_ANSWER.exec(text);
  return m && !knownAway(text) && !LOCAL.test(text) ? `a request to ${m[1]} got no answer: ${m[2].trim()}` : undefined;
}
/** The other side was not there: nothing of ours broke. */
export const isAway = (text: string): boolean => knownAway(text) || !!noAnswer(text);
/**
 * Only for text that was read: a log line, an event, an incident. What code or a person reported with reportFault was
 * meant, and is never judged by its words: a daemon that crashed on ECONNRESET crashed.
 */
export const notAFault = (text: string): boolean => NOT_A_FAULT.test(text) || isAway(text);
export const countsAtOnce = (e: FaultEntry): boolean => e.first ?? CRASHES.has(e.error?.name ?? "");

/** What else an outage says of a call that left this Mac: our own time-out, any 5xx, nobody listening, a used-up quota. */
const OUTSIDE_AWAY = new RegExp([
  "ECONNREFUSED", "ENETDOWN", "EPIPE", "socket hang up", "network", "\\babort(?:ed|error)?\\b", "time(?:d|out)?[- ]?out",
  "\\b(?:HTTP|status|error|code)\\W{0,3}5\\d\\d\\b", "bad gateway", "service unavailable", "internal server error", "(?:usage|quota|secondary) limit", "quota exceeded", "too many requests",
].join("|"), "i");
export const wordsOf = (e: FaultEntry): string => [e.what, e.error?.name, e.error?.code, e.error?.message, e.error?.cause].filter(Boolean).join(" ");
/** A call to the outside that failed because the other side was not there. A wrong token or a bad request stays a fault. */
export function outsideAway(e: FaultEntry): boolean {
  if (!e.outside) return false;
  const text = wordsOf(e);
  return MODEL_AWAY.test(text) || NETWORK_AWAY.test(text) || OUTSIDE_AWAY.test(text) || !!noAnswer(text);
}

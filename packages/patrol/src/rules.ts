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
  "\\bHTTP 5\\d\\d\\b", "returned error: 5\\d\\d\\b", "API Error: 5\\d\\d\\b",
].join("|"), "i");
/** The same words about something on this machine are ours. */
const LOCAL = /\.sock\b|\blocalhost\b|\b127\.0\.0\.1\b|\[::1\]|\bsquadrantd\b(?!\])|\bcmux\b/i;

const CRASHES = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "EvalError", "URIError"]);

/** The other side was not there: nothing of ours broke. */
export const isAway = (text: string): boolean => MODEL_AWAY.test(text) || (NETWORK_AWAY.test(text) && !LOCAL.test(text));
/**
 * Only for text that was read: a log line, an event, an incident. What code or a person reported with reportFault was
 * meant, and is never judged by its words: a daemon that crashed on ECONNRESET crashed.
 */
export const notAFault = (text: string): boolean => NOT_A_FAULT.test(text) || isAway(text);
export const countsAtOnce = (e: FaultEntry): boolean => !!e.first || CRASHES.has(e.error?.name ?? "");

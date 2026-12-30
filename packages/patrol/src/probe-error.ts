// What kind of error an agent shows in its pane, or its turn ended with. Used by the
// probe (core/src/daemon/interactive-probe.ts) and by the status observer.

// #1112: Claude's own progress line (`✻ API error · Retrying in 0s · attempt 1/10`)
// is the agent recovering, not an error. It must never become the error line.
export const RETRYING_RE = /\bRetrying\b/i;

// #1112: coarse, regex-level class used ONLY to dedup pane-scraped warnings per
// (taskId, class). P1's adapter mapping (StopFailure fields) replaces this.
// `retrying` is never alerted (see RETRYING_RE); it exists so the class is total.
export type ProbeErrorClass = "retrying" | "network" | "sleep" | "other";
export function classifyProbeError(text: string): ProbeErrorClass {
  if (RETRYING_RE.test(text)) return "retrying";
  if (/went to sleep/i.test(text)) return "sleep";
  if (/\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH)\b|went offline|can'?t reach the API server|check your internet|\bDNS\b|connection (?:failed|error|refused)/i.test(text)) return "network";
  return "other";
}

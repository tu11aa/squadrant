// Daemon interactive-block probe: moved from commands/notify-relay.ts so
// daemon/probes.ts (core) can import it without a core→commands back-edge.
import type { TaskRecord, ControlEvent } from "@squadrant/shared";
import { reportFault } from "@squadrant/shared";

// Entries older than this at session-start time are silently acked without
// delivery — stale events from a prior session or dead crews.
export const STALE_THRESHOLD_MS = 5 * 60 * 1000;

// A working interactive task with no heartbeat for this long is a probe
// candidate: PostToolUse never fires while a permission prompt is up.
export const PROBE_QUIET_MS = 20_000;

// ── Pure pane classifiers (inlined from interactive/pane-classifier.ts) ──────
// Duplication is intentional: pane-classifier.ts stays in root for the relay
// path; core can't import it (root → core boundary). Both copies are pure and
// covered by pane-classifier.test.ts.

function detectTrailingQuestion(text: string): string | null {
  if (!text) return null;
  let inFence = false;
  let lastLine: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("```")) { inFence = !inFence; continue; }
    if (inFence || line === "") continue;
    lastLine = line;
  }
  if (lastLine && lastLine.endsWith("?")) return lastLine;
  return null;
}

const ERROR_BANNER_RE: RegExp[] = [
  /\bAPI Error\b/i,
  /\bOverloaded\b/,
  /\b(?:429|500|502|503|504|529)\b[^?]*\b(?:overloaded|unavailable|internal server error|bad gateway|gateway timeout|too many requests|service unavailable)\b/i,
  /\bretr(?:y|ies)\s+(?:exhausted|limit\s+(?:reached|exceeded))\b/i,
  /\bmaximum\s+retries\b/i,
  /\bYour computer went (?:offline|to sleep)\b/i,
];

// #1112: Claude's own progress line (`✻ API error · Retrying in 0s · attempt 1/10`)
// is the agent recovering, not an error. It must never become the error line.
const RETRYING_RE = /\bRetrying\b/i;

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
const OPTION_RE = /^[❯>›]?\s*(\d+)\.\s+(.*\S)\s*$/;
const PICKER_FOOTER_RE = /↑↓\s*select|enter\s+submit|esc\s+dismiss/i;
const PURE_CHROME_RE = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬▁▂▃▄▅▆▇█▔▏▕]+$/;
const STATUS_LINE_RE = /accept edits on|shift\+tab|⏵⏵|\? for shortcuts|esc to interrupt|tokens? (used|left)|context left/i;

// #704: a line that is visibly QUOTED/PREFIXED — a box-drawn preview border, a
// markdown blockquote/diff/bullet marker, or a cat -n / Read-tool line-number
// echo — is displayed content, not the agent's own words. Error banners must
// never be sourced from a quoted line (e.g. AGENTS.md's own bug-report vocab
// list, catted into the pane, starts each entry with "- ").
const QUOTED_PREFIX_RE = /^\s*(?:[┃│▏▕]|>|[+-]|\d+[\t:→])\s/;

function isQuotedLine(raw: string): boolean {
  const noAnsi = raw.replace(/\[[0-9;]*m/g, "");
  return QUOTED_PREFIX_RE.test(noAnsi);
}

function stripChrome(raw: string): string | null {
  let line = raw.replace(/\[[0-9;]*m/g, "");
  line = line.replace(/^[\s│┃▏▕|]+/, "").replace(/[\s│┃▏▕|]+$/, "");
  const trimmed = line.trim();
  if (trimmed === "") return null;
  if (PURE_CHROME_RE.test(trimmed)) return null;
  if (/^>\s*$/.test(trimmed)) return null;
  if (STATUS_LINE_RE.test(trimmed)) return null;
  return trimmed;
}

function classifyPaneTail(
  tail: string,
): { kind: "approval" | "question" | "error"; text: string; errorClass?: ProbeErrorClass } | null {
  if (!tail) return null;
  const raw = tail.split(/\r?\n/);
  const cleaned = raw.map(stripChrome);
  const options: { label: string; ci: number }[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (c == null) continue;
    const m = c.match(OPTION_RE);
    if (m) options.push({ label: m[2], ci: i });
  }
  const hasYes = options.some((o) => /\byes\b/i.test(o.label));
  const hasNo = options.some((o) => /\bno\b/i.test(o.label));
  if (options.length >= 2 && hasYes && hasNo) {
    const firstOptCi = options[0].ci;
    for (let i = firstOptCi - 1; i >= 0; i--) {
      const c = cleaned[i];
      if (c == null) continue;
      if (c.endsWith("?")) return { kind: "approval", text: c };
    }
    return { kind: "approval", text: "Crew is awaiting permission approval." };
  }
  const hasPickerFooter = cleaned.some((c) => c != null && PICKER_FOOTER_RE.test(c));
  if (options.length >= 2 && hasPickerFooter) {
    const firstOptCi = options[0].ci;
    for (let i = firstOptCi - 1; i >= 0; i--) {
      const c = cleaned[i];
      if (c == null) continue;
      if (c.endsWith("?")) return { kind: "question", text: c };
    }
    return { kind: "question", text: "Crew is awaiting a choice." };
  }
  const region = cleaned.filter((c): c is string => c != null).join("\n");
  const q = detectTrailingQuestion(region);
  if (q) return { kind: "question", text: q };
  let errLine: string | null = null;
  for (let i = 0; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (c == null || isQuotedLine(raw[i]) || RETRYING_RE.test(c)) continue;
    if (ERROR_BANNER_RE.some((re) => re.test(c))) errLine = c;
  }
  if (errLine) return { kind: "error", text: errLine.slice(0, 200), errorClass: classifyProbeError(errLine) };
  return null;
}

// ── Interactive probe ─────────────────────────────────────────────────────────

interface InteractiveProbeDeps {
  project: string;
  listTasks: () => Promise<TaskRecord[]>;
  readPaneTail: (rec: TaskRecord) => Promise<string | null>;
  sendEvent: (event: ControlEvent) => Promise<void>;
  now: () => number;
  log: (m: string) => void;
  quietMs?: number;
  // #704: ground truth for a pane-detected "error" verdict, mirroring reduce.ts's
  // task.session.ended guard — a scraped error string alone must never terminalize
  // a crew that's still there. "gone" (provably absent) is the only verdict that
  // proceeds to task.failed; "alive"/"unknown" (incl. when this dep is omitted)
  // downgrade to a non-terminal task.warn push instead.
  checkAlive?: (rec: TaskRecord) => Promise<"alive" | "gone" | "unknown">;
  // #704: same notify-only channel reduce.ts's sweep uses for task.quiet —
  // pushes the downgraded CREW WARN to the captain pane without going through
  // sendEvent/reduce() (task.warn is a reducer no-op, so applyEvent's own
  // firePush would never fire for it; the pipeline requires calling notify
  // directly, same as every other notify-only synthetic event).
  notify?: (args: { project: string; message: string; record: TaskRecord; event: ControlEvent }) => Promise<void> | void;
  // #1112: every pane-detected error observation (before the warn dedup), for the status file.
  onError?: (rec: TaskRecord, cls: ProbeErrorClass, text: string) => void;
}

export function createInteractiveProbe(deps: InteractiveProbeDeps): {
  tick: () => Promise<void>;
} {
  const quietMs = deps.quietMs ?? PROBE_QUIET_MS;
  const lastTail = new Map<string, string>();
  // #1112: error classes already warned about per task, reset when the crew
  // heartbeats again (lastHeartbeat moves) — so one outage is one alert per
  // class, not one per changed pane tail.
  const warned = new Map<string, { hb: number; classes: Set<string> }>();

  async function tick(): Promise<void> {
    let tasks: TaskRecord[];
    try {
      tasks = await deps.listTasks();
    } catch (e) {
      deps.log(`probe listTasks failed: ${(e as Error).message}`);
      return;
    }
    const now = deps.now();
    for (const rec of tasks) {
      if (rec.mode !== "interactive") continue;
      if (rec.state !== "working") continue;
      if (!rec.name) continue;
      if (now - rec.lastHeartbeat <= quietMs) continue;

      let tail: string | null;
      try {
        tail = await deps.readPaneTail(rec);
      } catch (e) {
        deps.log(`probe read failed for ${rec.id}: ${(e as Error).message}`);
        continue;
      }
      if (!tail) continue;
      if (lastTail.get(rec.id) === tail) continue;
      lastTail.set(rec.id, tail);

      const verdict = classifyPaneTail(tail);
      if (!verdict) continue;

      // #704: a pane-scraped "error" verdict must never terminalize a crew that
      // ground truth says is still there — cross-check before failing, same
      // principle as reduce.ts's task.session.ended guard (only "gone" is
      // trusted; "alive"/"unknown" downgrade to a non-terminal logged warning).
      if (verdict.kind === "error") {
        const alive = deps.checkAlive ? await deps.checkAlive(rec) : "unknown";
        if (alive !== "gone") {
          const cls = verdict.errorClass ?? "other";
          try { deps.onError?.(rec, cls, verdict.text); } catch (error) { reportFault({ area: "agents", what: "an error seen on a crew's screen was not recorded", error, project: rec.project, task: rec.id }); }
          let w = warned.get(rec.id);
          if (!w || w.hb !== rec.lastHeartbeat) {
            w = { hb: rec.lastHeartbeat, classes: new Set() };
            warned.set(rec.id, w);
          }
          if (w.classes.has(cls)) {
            deps.log(`probe suppressed repeat CREW WARN ${rec.name} class=${cls}`);
            continue;
          }
          w.classes.add(cls);
          const message = `CREW WARN ${rec.name}: pane shows an error string — crew still ${alive}, not terminalized (pane-detected): ${verdict.text}`;
          deps.log(`probe -> ${message}`);
          if (deps.notify) {
            const warnEvent: ControlEvent = { type: "task.warn", id: rec.id, message };
            try {
              await deps.notify({ project: rec.project, message, record: rec, event: warnEvent });
            } catch (e) {
              deps.log(`probe notify failed for ${rec.id}: ${(e as Error).message}`);
            }
          }
          continue;
        }
      }

      const event: ControlEvent =
        verdict.kind === "error"
          ? {
              type: "task.failed",
              id: rec.id,
              error: `crew session error (pane-detected): ${verdict.text}`,
            }
          : {
              type: "task.blocked",
              id: rec.id,
              reason:
                verdict.kind === "approval"
                  ? "crew awaiting permission (pane-detected)"
                  : "crew asked a question (pane-detected)",
              question: verdict.text,
            };
      try {
        await deps.sendEvent(event);
        const label = verdict.kind === "error" ? "CREW FAILED" : "CREW BLOCKED";
        deps.log(`probe -> ${label} ${rec.name} (${verdict.kind})`);
      } catch (e) {
        deps.log(`probe sendEvent failed for ${rec.id}: ${(e as Error).message}`);
      }
    }
  }

  return { tick };
}

// How the daemon before this one ended, and whether the captains must hear of it (#589).
// Read once at boot. The daemon writes the line into its log, takes the time out of the
// awake-time budgets (#1112) and puts the notice into the captains' mailboxes.
//
// The notice can wait in a mailbox for days, so it carries the window itself (#744): "was
// down for N min" would read as an outage of now.
import { consumeExitMarker, readRunningMarker } from "./exit-marker.js";

/** A shorter time without a daemon is a restart, and nobody has to hear of it. */
const DOWN_NOTICE_AFTER_MS = 60_000;

export interface LastExit {
  /** When the daemon before this one last gave a sign of life; undefined when nothing tells. */
  lastSignMs?: number;
  /** The line for the daemon's log. */
  log: string;
  /** The words for the captains, when it was down long enough to matter. */
  notice?: string;
}

/** Takes the exit marker away. Call it before this boot writes its own running marker. */
export function readLastExit(stateRoot: string, now: number = Date.now()): LastExit {
  const { marker } = consumeExitMarker(stateRoot, () => now);
  const running = readRunningMarker(stateRoot);
  if (!marker && !running) return { log: "previous exit: none (clean or first boot)" };
  const ts = marker?.ts ?? running!.lastHeartbeatTs;
  const start = new Date(ts);
  const gapMs = Math.max(0, now - start.getTime());
  const gap = `gap=${(gapMs / 1000).toFixed(1)}s`;
  // A running marker without an exit marker: the daemon died without running any code of
  // its own (SIGKILL, OOM, power loss). It would otherwise look like a first boot.
  const reason = marker?.reason ?? "unclean/unknown — no exit marker, likely SIGKILL/OOM/power-loss";
  return {
    ...(Number.isFinite(start.getTime()) ? { lastSignMs: start.getTime() } : {}),
    log: marker ? `previous exit ts=${ts} reason=${reason} ${gap}` : `previous exit: UNCLEAN (no marker; last heartbeat ${ts}, ${gap})`,
    ...(gapMs > DOWN_NOTICE_AFTER_MS ? { notice: downNoticeText({ start, end: new Date(now), reason }) } : {}),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatLocalDateTime(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatTzOffset(d: Date): string {
  const offMin = -d.getTimezoneOffset(); // minutes east of UTC
  const sign = offMin >= 0 ? "+" : "-";
  const abs = Math.abs(offMin);
  const hh = pad2(Math.floor(abs / 60));
  const mm = abs % 60;
  return mm === 0 ? `${sign}${hh}` : `${sign}${hh}:${pad2(mm)}`;
}

/** Builds the text of the notice with the actual outage window baked in, e.g.
 *  "daemon was down 2026-09-02 23:16 → 2026-09-03 06:25 (+07), 429 min
 *  (last exit reason=SIGTERM)". Local time — the tz offset is what lets a
 *  reader place it days later without guessing the daemon host's zone. */
export function downNoticeText(opts: { start: Date; end: Date; reason: string }): string {
  const { start, end, reason } = opts;
  const minutes = Math.round((end.getTime() - start.getTime()) / 60_000);
  return `⚠️ daemon was down ${formatLocalDateTime(start)} → ${formatLocalDateTime(end)} (${formatTzOffset(end)}), ${minutes} min (last exit reason=${reason})`;
}

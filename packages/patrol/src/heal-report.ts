// What Patrol did on a day, as a file for the operator, a short part for the morning message, and one line on how good
// it was this month. Everything comes from the records; no agent writes it.
import type { Fault } from "@squadrant/shared";
import type { Heal } from "./heals.js";
import { isOpen } from "./list.js";

const HELD_MS = 7 * 86_400_000;
const two = (n: number) => String(n).padStart(2, "0");
export const dayName = (at: number): string => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const clock = (at: number) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const line = (s: string) => s.replace(/\s+/g, " ").trim();
const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** `day`: the day it is about; today when left out. `updates`: what was installed on this Mac, and taken back. */
export interface ReportInput { faults: Fault[]; heals: Heal[]; updates?: { at: number; text: string }[]; now: number; day?: string }

const nameOf = (faults: Map<string, Fault>, h: Heal) => { const f = faults.get(h.fault); return `${line(f?.title ?? "a fault that is not on record any more").slice(0, 160)} (${h.fault})`; };
/** How to take a merged fix back. */
export const undoOf = (h: Heal): string => `revert ${h.merged?.pr ?? (h.merged?.sha ? `the merge of ${h.merged.sha.slice(0, 8)}` : "its merge")}, then update this Mac`;

function month({ faults, heals, now }: ReportInput): string {
  const since = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const its = heals.filter((h) => h.starts.some((at) => at >= since));
  const fixed = its.filter((h) => (h.merged || h.back) && !h.end);
  return [
    plural(faults.filter((f) => f.firstAt >= since && f.state !== "seen" && f.state !== "look").length, "fault") + " found",
    plural(its.filter((h) => h.end?.is === "no-fault").length, "false alarm"),
    plural(its.filter((h) => h.cause?.is === "found").length, "cause") + " found",
    plural(fixed.length, "fix", "fixes") + " merged",
    `${fixed.filter((h) => !h.back && h.here && now - h.here >= HELD_MS).length} held for 7 days`,
    `${fixed.filter((h) => h.back).length} came back`,
  ].join(", ");
}

/** The whole file of one day. */
export function healReport(i: ReportInput): string {
  const of = new Map(i.faults.map((f) => [f.id, f]));
  const today = i.day ?? dayName(i.now), on = (at: number | undefined) => at !== undefined && dayName(at) === today;
  const fixed = i.heals.filter((h) => !h.end && (on(h.merged?.at) || on(h.healed)));
  const waits = i.heals.filter((h) => h.waits);
  const ended = i.heals.filter((h) => on(h.end?.at));
  const atWork = i.heals.filter((h) => h.task && !h.end && !h.merged && !h.waits);
  const repaired = i.faults.filter((f) => f.history.some((x) => on(x.at) && x.text.startsWith("repaired by script")));
  const healed = new Set(i.heals.filter((h) => h.task || h.end).map((h) => h.fault));
  const open = i.faults.filter((f) => isOpen(f) && f.state === "fault" && !healed.has(f.id));
  const part = (title: string, rows: string[]) => (rows.length ? [`## ${title}`, "", ...rows, ""] : []);
  return [
    `# Patrol, ${today}`, "", `Written ${clock(i.now)} from the records.`, "",
    ...part("Fixed", fixed.flatMap((h) => [
      `- **${nameOf(of, h)}**`,
      `  - Cause: ${line(h.cause?.title ?? "not recorded")}`,
      `  - Fix: ${line(h.merged?.fix ?? "see the pull request")}`,
      `  - Pull request: ${h.merged?.pr ?? "none"}${h.ticket ? `, ticket ${h.ticket.url}` : ""}, card ${h.task}`,
      `  - Now: ${h.healed ? `healed, quiet for 24 hours with the fix (${clock(h.healed)})` : h.here ? "the fix runs here and is watched for 24 hours" : "merged, not in the build that runs here yet"}`,
      `  - Undo: ${undoOf(h)}`,
    ])),
    ...part("Waiting for you", waits.map((h) => `- **${nameOf(of, h)}**, card ${h.task}: ${line(h.waits!.text)}${h.ticket ? ` (${h.ticket.url})` : ""}`)),
    ...part("At work", atWork.map((h) => `- ${nameOf(of, h)}, card ${h.task}, attempt ${h.attempts}`)),
    ...part("Ended without a fix", ended.map((h) => `- ${nameOf(of, h)}: ${line(h.end!.text)}`)),
    ...part("Repaired by script", repaired.map((f) => `- ${line(f.title).slice(0, 160)} (${f.id}): ${f.history.filter((x) => on(x.at) && x.text.startsWith("repaired by script")).at(-1)!.text.replace("repaired by script: ", "")}`)),
    ...part("Updates of this Mac", (i.updates ?? []).filter((u) => on(u.at)).map((u) => `- ${clock(u.at)} ${line(u.text)}`)),
    ...part("Still open, no healer yet", open.map((f) => `- ${line(f.title).slice(0, 160)} (${f.id}), ${plural(f.count, "time")}`)),
    `This month: ${month(i)}.`, "",
  ].join("\n");
}

/** For the morning message: only when there is something to say since `since`. */
export function healShort(i: ReportInput & { since: number }): string | undefined {
  const of = new Map(i.faults.map((f) => [f.id, f]));
  const rows = (title: string, list: Heal[], says: (h: Heal) => string) => (list.length ? [`${title}:`, ...list.map((h) => `- ${says(h)}`)] : []);
  const out = [
    ...rows("Fixed by Patrol", i.heals.filter((h) => !h.end && (h.merged?.at ?? 0) >= i.since), (h) => `${nameOf(of, h)}. ${line(h.cause?.title ?? "")} ${h.merged!.pr ?? ""}`.trim()),
    ...rows("Patrol waits for you", i.heals.filter((h) => h.waits), (h) => `${h.task}: ${nameOf(of, h)}. ${line(h.waits!.text)}`),
  ];
  const updates = (i.updates ?? []).filter((u) => u.at >= i.since);
  if (updates.length) out.push(`This Mac: ${line(updates.at(-1)!.text)}${updates.length > 1 ? ` ${plural(updates.length - 1, "entry", "entries")} before it in the report of the day.` : ""}`);
  return out.length ? out.join("\n") : undefined;
}

// #1298: the operator's documents made from task records: a task's own copies and the daily log.
//   <plannerRoot>/<project>/tasks/<id>/{brief,result,messages,review-<n>}.md
//   <plannerRoot>/<project>/daily/<day>.md
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { plannerRoot, writeFileAtomicSync, type Day, type DocumentRootsExport, type PlannerEvent, type PlannerTask } from "@squadrant/shared";
import { dayOf } from "./days.js";

const clock = (at: number) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
/** A report larger than this is named, not copied. */
const MAX_REPORT = 512 * 1024;

export const taskDocsDir = (docsRoot: string, t: Pick<PlannerTask, "project" | "id">) => join(docsRoot, t.project, "tasks", t.id);
export const dailyLogPath = (docsRoot: string, project: string, day: Day) => join(docsRoot, project, "daily", `${day}.md`);

/** What of these documents the workspace catalog shows (#1336): results, reviews, daily logs and the reports of automatic mode, not briefs or messages. */
export const plannerDocumentRoots: DocumentRootsExport = (projects) => projects.map((project) => ({
  path: join(plannerRoot(), project), project, from: "planner",
  files: [{ match: "tasks/*/result.md", kind: "report" }, { match: "tasks/*/review-*.md", kind: "review" }, { match: "daily/*.md", kind: "log" }, { match: "runs/*.md", kind: "report" }],
}));

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomicSync(file, `${text.trimEnd()}\n`);
}

export function copyBrief(docsRoot: string, t: PlannerTask): void {
  write(join(taskDocsDir(docsRoot, t), "brief.md"), `# ${t.id} ${t.title}\n\n${t.text}`);
}

export function copyResult(docsRoot: string, t: PlannerTask): void {
  const f = t.finished;
  if (!f) return;
  let report = "";
  if (f.report) {
    try { report = statSync(f.report).size <= MAX_REPORT ? `\n\n---\n\n${readFileSync(f.report, "utf-8")}` : ""; } catch { /* harmless: the copy says that the report could not be read */ report = "\n\n(the report file could not be read)"; }
  }
  write(join(taskDocsDir(docsRoot, t), "result.md"), [
    `# ${t.id} ${t.title}: result`, "", `${dayOf(f.at)} ${clock(f.at)}`, "", f.note,
    ...(t.pr ? ["", `PR: ${t.pr.url}`] : []), ...(f.report ? ["", `Report: ${f.report}`] : []),
  ].join("\n") + report);
}

/** One round of the review of its work, whole (t86); gives the path. */
export function writeRound(docsRoot: string, t: PlannerTask, n: number, text: string): string {
  const file = join(taskDocsDir(docsRoot, t), `review-${n}.md`);
  write(file, text);
  return file;
}

export function copyMessage(docsRoot: string, t: PlannerTask, e: { from: string; text: string }, at: number): void {
  const file = join(taskDocsDir(docsRoot, t), "messages.md");
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `## ${dayOf(at)} ${clock(at)}, from ${e.from}\n\n${e.text.trim()}\n\n`);
}

/** One line; the whole text is in the task's own copy. */
const short = (s: string) => { const l = s.replace(/\s+/g, " ").trim(); return l.length > 300 ? `${l.slice(0, 299)}…` : l; };

/** The day in plain lists, built only from the events (and the titles of the tasks they name). */
export function dailyLogText(project: string, day: Day, events: PlannerEvent[], tasks: PlannerTask[]): string {
  const title = new Map(tasks.map((t) => [t.id, t.title]));
  const name = (e: PlannerEvent) => (e.task ? `${e.task} ${title.get(e.task) ?? ""}`.trim() : "");
  const list = (head: string, kinds: PlannerEvent["kind"][], line: (e: PlannerEvent) => string) => {
    const l = events.filter((e) => kinds.includes(e.kind)).map((e) => `- ${clock(e.at)} ${short(line(e))}`);
    return l.length ? [`## ${head}`, "", ...l, ""] : [];
  };
  const body = [
    ...list("Done", ["task.done"], name),
    ...list("Goals reached", ["goal.reached"], (e) => e.text),
    ...list("Finished, waiting for the operator's word", ["report.finished"], (e) => `${name(e)}: ${e.text.replace(/^Finished: /, "")}`),
    ...list("Questions answered", ["question.answered"], (e) => `${name(e)}: ${e.text}`),
    ...list("Plans accepted", ["plan.accepted"], name),
    ...list("Started", ["session.started", "session.taken"], (e) => `${name(e)}: ${e.text}`),
    ...list("New tasks", ["task.created"], name),
    ...list("Dropped", ["task.dropped"], name),
    ...list("Problems", ["setup.failed", "report.gave-up", "message.not-delivered"], (e) => `${name(e)}: ${e.text}`),
    ...list("Goals changed", ["goal.created", "goal.moved", "goal.carried", "goal.let-go", "goal.deleted", "goal.reopened"], (e) => e.text),
    ...list("Pull requests", ["pr.open", "pr.merged", "pr.closed"], (e) => `${name(e)}: ${e.text}`),
  ];
  return [`# ${project}, ${day}`, "", "Generated from the task records.", "", ...(body.length ? body : ["Nothing was recorded.", ""])].join("\n");
}

export function writeDailyLog(docsRoot: string, project: string, day: Day, events: PlannerEvent[], tasks: PlannerTask[]): string {
  const file = dailyLogPath(docsRoot, project, day);
  write(file, dailyLogText(project, day, events, tasks));
  return file;
}

// #1298: `squadrant task`, `goal` and `commander`: the operator's and the agents' command line to the task records.
// Every verb is one action through the daemon's door (planner-do); every answer comes from its one read.
import { resolve } from "node:path";
import { Command } from "commander";
import chalk from "chalk";
import {
  loadConfig, plannerRoot, saveConfig, resolveTextInput,
  type PlannerAction, type PlannerActor, type PlannerDifficulty, type PlannerHorizon, type PlannerReply,
} from "@squadrant/shared";
import { addDays, dayOf, eventsText, goalLine, loadWorkflow, phaseLines, plannerActionHelp, statusText, taskText, workflowPath } from "@squadrant/core";
import { commanderOn, PLANNER_INTERNAL_ENV, plannerActor, plannerBoard, plannerDo, plannerEvents, plannerProject } from "../lib/planner-client.js";
import { captainChange } from "../lib/captain-model.js";
import { plannerFind } from "../lib/planner-find.js";
import { closeTaskSession, deliverToTask, dialogOptions, endTaskSession, pickForTask, placeTaskSession, resumeTaskSession, roleLaunchLine, startTaskSession } from "../lib/planner-session.js";
import { planReview, taskReview } from "../lib/task-review.js";
import { taskStack } from "../lib/task-stack.js";
import { squadrantdCall } from "./crew-control.js";

type Opts = Record<string, string | boolean | undefined>;
const s = (o: Opts, k: string) => (typeof o[k] === "string" ? (o[k] as string) : undefined);

/** "today", "tomorrow" or a day; the record holds only days. */
export function dayArg(v: string, now = Date.now()): string {
  const today = dayOf(now);
  return v === "today" ? today : v === "tomorrow" ? addDays(today, 1) : v;
}

const FOUND: Record<string, (s: string) => string> = { holds: chalk.green, partly: chalk.yellow, "does not hold": chalk.red };
/** t67: what a goal's live check found, in its colour, where `status-text.ts` wrote it. Only in a terminal; the commander reads the plain text. */
export const tinted = (text: string) => text.replace(/((?:; live|\? Live) check: )(holds|partly|does not hold)(?=[,.;\n]|$)/g, (_m, head: string, word: string) => head + FOUND[word](word));

async function send(o: Opts, action: PlannerAction): Promise<PlannerReply> {
  const by: PlannerActor = plannerActor("cli", s(o, "word"));
  const r = await plannerDo(plannerProject(s(o, "project")), action, by);
  console.log(o.json ? JSON.stringify(r, null, 2) : `${r.open ? "✖" : "✔"} ${r.message}`);
  if (r.open) process.exitCode = 1;
  return r;
}

const PROJECT = ["--project <name>", "project (default: the one this directory belongs to)"] as const;
const WORD = ["--word <text>", "a session that passes on the operator's decision quotes the operator here"] as const;

/** One verb: its arguments, its options and the action it sends. `also`: one more line for people, after the reply. */
function verb(parent: Command, usage: string, description: string, build: (args: string[], o: Opts) => PlannerAction | Promise<PlannerAction>, options: (readonly [string, string])[] = [], also?: () => string | undefined): void {
  const c = parent.command(usage).description(description).option(...PROJECT).option("--json", "print the reply as JSON").option(...WORD);
  for (const o of options) c.option(...o);
  c.action(async (...all: unknown[]) => {
    const cmd = all.at(-1) as Command;
    const o = cmd.opts() as Opts;
    await send(o, await build(cmd.args, o));
    const more = o.json ? undefined : also?.();
    if (more) console.log(more);
  });
}

const HARD = (o: Opts): { difficulty?: PlannerDifficulty; why?: string } => ({
  ...(o.hard ? { difficulty: "hard" as const } : o.easy ? { difficulty: "easy" as const } : {}), ...(s(o, "why") ? { why: s(o, "why")! } : {}),
});
const HARD_OPTIONS = [["--hard", "a captain plans it with the operator first"], ["--easy", "straight to a crew"], ["--why <text>", "one line: why it is hard or easy"]] as const;
/** t35: "done when" and what the planner is not sure of; 'none' takes either away. */
const planned = (o: Opts): { doneWhen?: string | null; unsure?: { why: string; reading: string } | null } => {
  const doneWhen = s(o, "doneWhen"), why = s(o, "unsure"), reading = s(o, "reading");
  if (why !== "none" && !why !== !reading) throw new Error("pass --unsure and --reading together");
  return { ...(doneWhen ? { doneWhen: doneWhen === "none" ? null : doneWhen } : {}), ...(why ? { unsure: why === "none" ? null : { why, reading: reading! } } : {}) };
};
const PLANNED_OPTIONS = [["--done-when <text>", "when it is finished, in the operator's words"], ["--unsure <why>", "the requirement is not clear; with --reading"], ["--reading <text>", "what would be built then"]] as const;
const here = (p: string | undefined) => (p === undefined ? undefined : resolve(p));
const given = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export const taskCommand = new Command("task").description("Task records of a project that runs the commander: see them, start them, answer, finish (#1298)");

verb(taskCommand, "add <title>", "Save a task in the backlog; --start opens a session for it", async (a, o) => given({
  type: "task.create" as const, title: a[0],
  text: o.text || o.textFile ? await resolveTextInput({ positional: s(o, "text"), filePath: s(o, "textFile"), label: "text" }) : undefined,
  due: s(o, "due") && dayArg(s(o, "due")!), ...HARD(o), ...planned(o), start: o.start ? true : undefined, goal: s(o, "goal"), parent: s(o, "parent"), step: s(o, "step"),
  ticket: s(o, "ticket") === "none" ? null : s(o, "ticket"), split: o.split ? true : undefined,
}) as PlannerAction, [
  ["--text <text>", "the whole task, when the title is not enough"], ["--text-file <path>", "read it from a file ('-' for stdin)"], ["--due <day>", "today, tomorrow or YYYY-MM-DD"], ...HARD_OPTIONS,
  ["--start", "start now (without --hard or --easy the commander judges first)"], ["--goal <id>", "link it to a goal"], ["--parent <id>", "make it a child task"], ["--step <n>", "its step in the parent's plan, e.g. 2.1, or its phase in the plan of its goal, e.g. 2"], ...PLANNED_OPTIONS,
  ["--ticket <address>", "the ticket it is for, or 'none': an agent has to say it (look first: task find)"], ["--split", "another open card has that ticket too, on purpose"],
]);
taskCommand.command("find <words...>").description("Look before you make a card: cards of the project and GitHub issues of its repository that could be the same work").option(...PROJECT)
  .action(async (words: string[], o: Opts) => { console.log(await plannerFind(plannerProject(s(o, "project")), words.join(" "))); });
verb(taskCommand, "edit <id>", "Change a task's title, text, difficulty or step", (a, o) => given({ type: "task.edit" as const, id: a[0], title: s(o, "title"), text: s(o, "text"), difficulty: HARD(o).difficulty, step: s(o, "step") === "none" ? null : s(o, "step"), ...planned(o) }),
  [...PLANNED_OPTIONS, ["--title <text>", "new title"], ["--text <text>", "new text"], HARD_OPTIONS[0], HARD_OPTIONS[1], ["--step <n>", "its step in the parent's plan, or its phase in the plan of its goal; 'none' takes it out"]]);
/** What was named for `task attach`: a web address, a card of the project, or a file or folder (`./t3` for a file called t3). */
export const attached = (what: string): { url: string } | { card: string } | { path: string } =>
  (/^https?:\/\/\S+$/.test(what) ? { url: what } : /^t\d+$/.test(what) ? { card: what } : { path: resolve(what) });
verb(taskCommand, "attach <id> <what>", "Put something on a card: a web address (ticket, pull request, page), a related card (t34), or a file or folder", (a, o) => given({ type: "task.attach" as const, id: a[0], ...attached(a[1]), title: s(o, "title") }), [["--title <text>", "what it is"]]);
verb(taskCommand, "merge <id> <into>", "Two cards about the same work become one: <into> gets the text, links and files of <id>, which is dropped", (a) => ({ type: "task.merge", id: a[0], into: a[1] }));
verb(taskCommand, "judge <id>", "Say if a task is hard or easy, and why", (a, o) => { const h = HARD(o); if (!h.difficulty || !h.why) throw new Error("pass --hard or --easy, and --why"); return { type: "task.judge", id: a[0], difficulty: h.difficulty, why: h.why }; }, [...HARD_OPTIONS]);
verb(taskCommand, "start <id>", "Start a backlog task: with the captain or crew that held it, else a captain when it is hard, a crew when it is easy", (a, o) => given({ type: "task.start" as const, id: a[0], as: o.captain ? "captain" as const : o.crew ? "crew" as const : undefined }), [["--captain", "with a captain"], ["--crew", "with a crew"]]);
verb(taskCommand, "retry <id>", "Try the step that failed again", (a) => ({ type: "task.retry", id: a[0] }));
verb(taskCommand, "move <id> <column>", "Move a task: backlog, planning, progress or done", (a) => ({ type: "task.move", id: a[0], to: a[1] as never }));
verb(taskCommand, "accept-plan <id>", "Accept the captain's plan", (a) => ({ type: "task.accept-plan", id: a[0] }));
verb(taskCommand, "revise-plan <id> <comment>", "Send the plan back with a comment", (a) => ({ type: "task.revise-plan", id: a[0], comment: a[1] }));
verb(taskCommand, "answer <id> <text>", "Answer the open question of a task", (a) => ({ type: "task.answer", id: a[0], text: a[1] }));
verb(taskCommand, "pick <id> <option>", "Pick an option of the dialog open in a crew's tab", (a, o) => given({ type: "task.pick" as const, id: a[0], option: a[1], prompt: s(o, "expect") }), [["--expect <text>", "refuse unless the open dialog's words contain this text"]]);
const KEEP = [["--keep-sessions", "leave its session and its children's open; `task close` closes one later"]] as const;
verb(taskCommand, "done <id>", "The task is done (the operator's word only)", (a, o) => given({ type: "task.done" as const, id: a[0], keepSessions: o.keepSessions ? true : undefined, noWorkflow: o.workflow === false ? true : undefined }), [...KEEP, ["--no-workflow", "only mark it done; run none of the project's Done steps"]]);
verb(taskCommand, "redo <id> [comment]", "Send finished work back", (a) => given({ type: "task.redo" as const, id: a[0], comment: a[1] }));
verb(taskCommand, "drop <id>", "Give a task up; its record stays", (a, o) => given({ type: "task.drop" as const, id: a[0], keepSessions: o.keepSessions ? true : undefined }), [...KEEP]);
verb(taskCommand, "reopen <id>", "Bring a done or dropped task back to the backlog", (a) => ({ type: "task.reopen", id: a[0] }));
verb(taskCommand, "resume <id> [message]", "Reopen the task's closed session with its conversation", (a) => given({ type: "task.resume" as const, id: a[0], message: a[1] }));
verb(taskCommand, "close <id>", "Close the task's session; it can be resumed", (a) => ({ type: "task.close-session", id: a[0] }));
verb(taskCommand, "link <id> <goal>", "Link a task to a goal ('none' takes it off)", (a) => ({ type: "task.link", id: a[0], goal: a[1] === "none" ? null : a[1] }));
verb(taskCommand, "due <id> <day>", "Set the due date: today, tomorrow, YYYY-MM-DD, or none", (a) => ({ type: "task.due", id: a[0], due: a[1] === "none" ? null : dayArg(a[1]) }));
// what the session that holds a task reports
verb(taskCommand, "plan-ready <id> <note>", "(captain) The plan waits for the operator", (a, o) => given({ type: "report.plan-ready" as const, id: a[0], note: a[1], path: s(o, "path"), proto: s(o, "proto"), handoff: s(o, "handoff") }), [["--path <file>", "where the plan is written"], ["--proto <path>", "a prototype: a page, or a folder with an index.html"], ["--handoff <text>", "what to build from: decisions, dead ends, the first step"]]);
verb(taskCommand, "no-plan <id> <why>", "(captain) One clear change: build it without a plan. Only in a session the operator opened", (a) => ({ type: "report.no-plan", id: a[0], why: a[1] }));
verb(taskCommand, "ask <id> <question>", "(captain, crew) A question for the operator", (a, o) => given({ type: "report.ask" as const, id: a[0], question: a[1], mustWait: o.mustWait ? true : undefined }), [["--must-wait", "only the operator may answer it, also in automatic mode: it cannot be undone, or lies outside the task"]]);
verb(taskCommand, "decided <id> <choice>", "(captain, crew) A choice you made for the operator while automatic mode is on", (a, o) => {
  if (!s(o, "picked") || !s(o, "why")) throw new Error("pass --picked and --why");
  return given({ type: "report.decided" as const, id: a[0], choice: a[1], picked: s(o, "picked")!, why: s(o, "why")!, undo: s(o, "undo") });
}, [["--picked <text>", "what you picked"], ["--why <text>", "why"], ["--undo <text>", "how the operator takes it back"]]);
verb(taskCommand, "park <id> <reason>", "Automatic mode leaves this card alone until you do something with it", (a) => ({ type: "task.park", id: a[0], reason: a[1] }));
verb(taskCommand, "tell <id> <text>", "A message to the card's live session, from the commander or you (a closed one: resume it with the message)", (a) => ({ type: "task.tell", id: a[0], text: a[1] }));
verb(taskCommand, "patrol", "Run Patrol now: hanging work is looked for and repaired", () => ({ type: "patrol.run" }));
verb(taskCommand, "pass-up <id> [note]", "(captain) Pass a crew's question to the operator", (a) => given({ type: "report.pass-up" as const, id: a[0], note: a[1] }));
verb(taskCommand, "finished <id> <note>", "(captain, crew) The work is finished; the operator decides if it is done", (a, o) => given({ type: "report.finished" as const, id: a[0], note: a[1], report: s(o, "report"), pr: s(o, "pr"), liveCheck: here(s(o, "liveCheck")), noLiveCheck: s(o, "liveCheckSkipped"), liveResult: s(o, "liveResult"), prText: here(s(o, "prText")), worktree: here(s(o, "worktree")), leftWork: s(o, "leftWork") }), [
  ["--report <file>", "the full report"], ["--pr <url>", "the pull request"], ["--live-check <path>", "folder of the live check, with its review.html (squadrant live-check page <folder>)"], ["--live-check-skipped <reason>", "why there was none; the operator sees it"],
  ["--live-result <result>", "only for the live check of a whole goal: holds, partly or \"does not hold\""],
  ["--pr-text <file>", "title (first line) and body for the pull request, when there is none yet"], ["--worktree <dir>", "where the work is, when this session runs elsewhere"],
  ["--left-work <text>", "whose the work is that lies in the project's own checkout, or why it stays there; the operator sees it"],
]);
verb(taskCommand, "step-done <id> <note>", "(captain, crew) The step of the Done workflow you were given is done", (a) => ({ type: "report.step-done", id: a[0], note: a[1] }));
verb(taskCommand, "step-failed <id> <reason>", "(captain, crew) That step cannot be done", (a) => ({ type: "report.step-failed", id: a[0], reason: a[1] }));
verb(taskCommand, "gave-up <id> <reason>", "(captain, crew) It cannot be done", (a) => ({ type: "report.gave-up", id: a[0], reason: a[1] }));
// sessions
verb(taskCommand, "take [id]", "Run inside a session: it takes a task (or a new one with --title) and becomes its captain", (a, o) => {
  const env = process.env;
  if (!env.CLAUDE_CODE_SESSION_ID) throw new Error("run this inside the session that takes the task (no CLAUDE_CODE_SESSION_ID here)");
  if (env.SQUADRANT_CREW_TASK_ID || env.SQUADRANT_PLANNER_TASK || env.SQUADRANT_ROLE || (env.SQUADRANT_SIDE_SESSION && env.SQUADRANT_SIDE_ROLE !== "captain")) throw new Error("this session already has a role in squadrant");
  return given({
    type: "session.take" as const, id: a[0], title: s(o, "title"), text: s(o, "text"),
    sessionId: env.CLAUDE_CODE_SESSION_ID, agent: "claude", cwd: process.cwd(),
    socket: env.CLAUDE_CODE_MESSAGING_SOCKET, workspaceId: env.CMUX_WORKSPACE_ID, surfaceId: env.CMUX_SURFACE_ID,
  });
}, [["--title <text>", "title of a new task"], ["--text <text>", "the whole task"]], () => captainChange(process.env.CLAUDE_CODE_SESSION_ID!, process.cwd()));
verb(taskCommand, "adopt <session>", "Make a running session without a task into one", (a, o) => given({ type: "session.adopt" as const, sessionId: a[0], title: s(o, "title") }), [["--title <text>", "title of the task"]]);
verb(taskCommand, "ignore <session>", "Stop listing a session without a task", (a) => ({ type: "session.dismiss", sessionId: a[0] }));
verb(taskCommand, "do <action>", "Send one action as JSON", (a) => JSON.parse(a[0]) as PlannerAction);

taskCommand.command("status").alias("list").description("Where am I: what waits for you, what is in work, done today, goals")
  .option(...PROJECT).option("--all", "every project that runs the commander").option("--json", "the whole board as data")
  .action(async (o: Opts) => {
    const b = await plannerBoard(o.all ? undefined : [plannerProject(s(o, "project"))]);
    console.log(o.json ? JSON.stringify(b, null, 2) : tinted(statusText(b)));
  });
taskCommand.command("show <id>").description("One task in full, with its history").option(...PROJECT).option("--json", "as data")
  .action(async (id: string, o: Opts) => {
    const p = plannerProject(s(o, "project"));
    const b = await plannerBoard([p]);
    const t = b.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`no task '${id}' in ${p}`);
    const events = await plannerEvents(p, { task: id });
    console.log(o.json ? JSON.stringify({ task: t, events }, null, 2) : taskText(t, b, events));
  });
taskCommand.command("events").description("What happened: every change with its time and who made it").option(...PROJECT)
  .option("--day <day>", "one day: today, yesterday or YYYY-MM-DD").option("--task <id>", "one task").option("--goal <id>", "one goal").option("--limit <n>", "only the newest n").option("--json", "as data")
  .action(async (o: Opts) => {
    const day = s(o, "day") === "yesterday" ? addDays(dayOf(Date.now()), -1) : s(o, "day") && dayArg(s(o, "day")!);
    const start = day ? new Date(`${day}T00:00:00`).getTime() : undefined;
    const events = await plannerEvents(plannerProject(s(o, "project")), {
      ...(start ? { since: start, until: new Date(`${addDays(day!, 1)}T00:00:00`).getTime() } : {}), task: s(o, "task"), goal: s(o, "goal"), ...(s(o, "limit") ? { limit: Number(s(o, "limit")) } : {}),
    });
    console.log(o.json ? JSON.stringify(events, null, 2) : eventsText(events) || "Nothing was recorded.");
  });
taskCommand.command("log [day]").description("Write a day's log from the events now (it is written every evening by itself)").option(...PROJECT)
  .action(async (day: string | undefined, o: Opts) => {
    const r = (await squadrantdCall({ kind: "planner-log", project: plannerProject(s(o, "project")), day: dayArg(day ?? "today") })) as { path: string };
    console.log(r.path);
  });
taskCommand.command("workflow").description("What runs before review and at Done in this project: read its done.yaml and show the steps; runs nothing").option(...PROJECT)
  .action((o: Opts) => {
    const project = plannerProject(s(o, "project"));
    const w = loadWorkflow(plannerRoot(), project);
    const file = workflowPath(plannerRoot(), project);
    if (!w?.steps.length && !w?.pre?.length) { console.log(`${project}: Done only marks a task done. ${w ? `${file} says so.` : `There is no ${file}.`}`); return; }
    console.log(`${project}: ${file}${w.base ? `, into ${w.base}` : ""}`);
    const list = (head: string, steps: NonNullable<typeof w>["steps"]) => {
      console.log(`${head}: ${steps.length ? `${steps.length} step${steps.length === 1 ? "" : "s"}` : "nothing"}`);
      steps.forEach((x, i) => {
        const lines = (label: string, text: string) => text.trim().split("\n").forEach((l, n) => console.log(`     ${n ? " ".repeat(label.length) : label} ${l}`));
        console.log(`  ${i + 1}. ${x.name}${x.run ? ` (at most ${x.timeoutMs / 60_000} min)` : ""}`);
        if (x.run) lines("run:", x.run); else lines("session:", x.session!);
        if (x.check) lines("check:", x.check);
      });
    };
    list("Before review (pre-done), when the work passed the local gate", w.pre ?? []);
    list("Done, when the operator said done", w.steps);
  });
taskCommand.command("review").description("For a step under 'pre-done:' of done.yaml: a fresh agent without a tab reviews the task's diff; exit 1 when it does not pass")
  .action(async () => {
    const r = await taskReview();
    console.log(r.out);
    process.exitCode = r.code;
  });
taskCommand.command("stack").description("For a step under 'pre-done:' of done.yaml, marked 'stack: true': puts the task's pull request in one gh stack with the one of the card it builds on")
  .action(async () => {
    const r = await taskStack();
    console.log(r.out);
    process.exitCode = r.code;
  });
taskCommand.command("actions").description("Every action the daemon accepts, with its fields").action(() => console.log(plannerActionHelp()));

// The daemon runs these (lib/planner-host.ts).
const readStdin = async () => { let t = ""; for await (const c of process.stdin) t += c as string; return t; };
/** Leave at once: an open socket or timer of a driver must not hold the daemon's run. */
const hidden = (usage: string, run: (project: string, id: string, extra: string) => Promise<unknown>) =>
  taskCommand.command(usage, { hidden: true }).action(async (project: string, id: string, extra: unknown) => {
    if (!process.env[PLANNER_INTERNAL_ENV]) throw new Error("only the daemon runs this; use 'squadrant task start', 'resume' or 'close'");
    const out = await run(project, id, typeof extra === "string" ? extra : "");
    if (typeof out === "string") await new Promise<void>((r) => process.stdout.write(`${out}\n`, () => r()));
    process.exit(0);
  });
// t57: a fresh agent reads the plan of one card. The daemon reads the line.
hidden("_review-plan <project> <id>", async (p, id) => JSON.stringify({ planReview: await planReview(p, id) }));
hidden("_start <project> <id>", startTaskSession);
hidden("_resume <project> <id>", async (p, id) => resumeTaskSession(p, id, (await readStdin()) || undefined));
hidden("_deliver <project> <id> <from>", async (p, id, from) => deliverToTask(p, id, from === "operator" ? "daemon" : from, await readStdin()));
hidden("_close <project> <id>", closeTaskSession);
hidden("_end <project> <id>", endTaskSession);
hidden("_pick <project> <id> <option>", async (p, id, option) => pickForTask(p, id, option, (await readStdin()) || undefined));
hidden("_options <project> <id>", async (p, id) => JSON.stringify(await dialogOptions(p, id)));
hidden("_place <project> <id>", placeTaskSession);
hidden("_role-line <project> <id>", roleLaunchLine);

export const goalCommand = new Command("goal").description("Goals of the day, the week and the month of a project's group (#1298)");
const DEADLINE = ["--deadline <day>", "another last day than the end of the period"] as const;
const horizon = (o: Opts): PlannerHorizon | undefined => (o.day ? "day" : o.week ? "week" : o.month ? "month" : undefined);
const HORIZON = [["--day", "for today"], ["--week", "for this week"], ["--month", "for this month"]] as const;
const deadline = (o: Opts) => s(o, "deadline") && dayArg(s(o, "deadline")!);
verb(goalCommand, "add <text>", "A new goal: --day, --week or --month", (a, o) => { const h = horizon(o); if (!h) throw new Error("pass --day, --week or --month"); return given({ type: "goal.create" as const, text: a[0], horizon: h, deadline: deadline(o) }) as PlannerAction; }, [...HORIZON, DEADLINE]);
verb(goalCommand, "edit <id> [text]", "Change a goal's text or deadline, or move it to another period", (a, o) => given({ type: "goal.edit" as const, id: a[0], text: a[1], horizon: horizon(o), deadline: deadline(o) }) as PlannerAction, [...HORIZON, DEADLINE]);
verb(goalCommand, "carry <id>", "Carry an unfinished goal over to the current period", (a) => ({ type: "goal.carry", id: a[0] }));
verb(goalCommand, "let-go <id>", "Let a goal go; its tasks stay", (a) => ({ type: "goal.let-go", id: a[0] }));
verb(goalCommand, "reach <id>", "The goal is reached", (a, o) => given({ type: "goal.reach" as const, id: a[0], withOpen: o.withOpen ? true : undefined }), [["--with-open", "also when it still has open tasks"]]);
verb(goalCommand, "reopen <id>", "Open a reached, let-go or deleted goal again", (a) => ({ type: "goal.reopen", id: a[0] }));
verb(goalCommand, "delete <id>", "Delete a goal; it stays in the history", (a) => ({ type: "goal.delete", id: a[0] }));
verb(goalCommand, "order <id> <plan...>", "The plan of a goal: 't1 t2 > t3' starts t1 and t2 side by side, t3 after them; 'none' removes it (quote it: '>' means something to the shell)", (a) => ({ type: "goal.order", id: a[0], order: a.slice(1).join(" ") }));
verb(goalCommand, "start <id>", "Start the phase of a goal's plan that is ready", (a) => ({ type: "goal.start", id: a[0] }));
verb(goalCommand, "include <id>", "Put a goal in the run of automatic mode, or move it there", (a, o) => given({ type: "goal.include" as const, id: a[0], go: o.go ? true : undefined, before: s(o, "before") }), [["--go", "it may go at once"], ["--before <id>", "ahead of this goal; without it, last"]]);
verb(goalCommand, "go <id>", "A goal of the run may go", (a) => ({ type: "goal.go", id: a[0] }));
verb(goalCommand, "propose <id>", "A planned goal waits for the operator's go; without one, in Automatic, the safer plan runs", (a, o) => {
  if (!s(o, "order") || !s(o, "safer")) throw new Error("pass --order and --safer, both like 'goal order'");
  return { type: "goal.propose", id: a[0], order: s(o, "order")!, safer: s(o, "safer")! };
}, [["--order <plan>", "the plan, e.g. 't1 t2 > t3'"], ["--safer <plan>", "the safer plan, the same cards: sure ones first"]]);
verb(goalCommand, "check <id> <verdict> <text>", "(commander) What the check of the combined result of a goal found: met, partly or 'not met'", (a) => ({ type: "goal.check", id: a[0], verdict: a[1] as never, text: a[2] }));
verb(goalCommand, "exclude <id>", "Take a goal out of the run; what is at work goes on", (a) => ({ type: "goal.exclude", id: a[0] }));
verb(goalCommand, "plan <id> [title]", "Start a captain to plan a goal", async (a, o) => {
  const g = (await plannerBoard([plannerProject(s(o, "project"))])).goals.find((x) => x.id === a[0]);
  if (!g) throw new Error(`no goal '${a[0]}'`);
  return { type: "task.create", title: a[1] ?? g.text, text: `Plan this goal with the operator, then build it: ${g.text}`, difficulty: "hard", why: "a goal is planned first", start: true, goal: g.id, ticket: null };
});
goalCommand.command("list").description("Goals with their progress, their plan and what their work left open; --all adds the closed ones and every change").option(...PROJECT).option("--all", "with closed goals and history").option("--json", "as data")
  .action(async (o: Opts) => {
    const b = await plannerBoard([plannerProject(s(o, "project"))]);
    const goals = b.goals.filter((g) => o.all || g.state === "open" || (g.state === "reached" && g.followUps));
    if (o.json) { console.log(JSON.stringify(goals, null, 2)); return; }
    for (const g of goals) {
      console.log(`${goalLine(g, b.today)} [${g.horizon}]${g.leftOver ? (g.allDone ? ": left over, or carry it over, or let it go" : ": left over, carry over or let go?") : g.state === "open" ? "" : `: ${g.state}`}`);
      for (const l of phaseLines(g, plannerProject(s(o, "project")))) console.log(`    ${l}`);
      for (const f of g.followUps ?? []) console.log(`    follow-up ${f.project === plannerProject(s(o, "project")) ? "" : `${f.project}/`}${f.id} "${f.title}", ${f.says}`);
      if (o.all) for (const h of g.history) console.log(chalk.dim(`    ${dayOf(h.at)} ${h.text} (${h.by.role})`));
    }
    if (!goals.length) console.log("No open goals.");
  });

export const commanderCommand = new Command("commander").description("One commander per project: it takes tasks, starts captains and crews, and answers where the project stands (#1298)");
for (const on of [true, false]) {
  commanderCommand.command(`${on ? "on" : "off"} <project>`)
    .description(on ? "The project's captain slot runs the commander from its next launch" : "Back to one captain; task records and goals stay on disk")
    .action(async (project: string) => {
      if (plannerActor("cli").role !== "operator") throw new Error("only the operator switches a project; run this in your own terminal");
      const cfg = loadConfig();
      const p = cfg.projects[project];
      if (!p) throw new Error(`no project '${project}'`);
      if (!on) for (const t of commanderOn(project) ? (await plannerBoard([project])).tasks : []) {
        if (t.setup || ["starting", "working", "needs"].includes(t.light)) throw new Error(`${t.id} "${t.title}" is still running; stop it first (squadrant task move ${t.id} backlog --project ${project})`);
      }
      if (on) p.commander = true; else delete p.commander;
      saveConfig(cfg);
      await squadrantdCall({ kind: "config-reload" });
      console.log(`✔ The commander is ${on ? "on" : "off"} for ${project}. The running session is still the ${on ? "captain" : "commander"}; restart it to change it (its tab is renamed too): squadrant captain restart ${project}`);
      if (on) console.log("  The old captain's open work does not move by itself: finish it or write it down as tasks first (squadrant task add).");
    });
}
verb(commanderCommand, "mode <mode>", "Who decides in this project: manual (you) or automatic (squadrant, for the goals of the run; needs Patrol on)", (a) => ({ type: "mode.set", mode: a[0] as never }));
verb(commanderCommand, "add-review", "Put the standard review step under 'pre-done:' of the project's done.yaml (Automatic needs one)", () => ({ type: "workflow.add-review" }));
commanderCommand.command("status").description("Which projects run the commander").action(() => {
  for (const [name, p] of Object.entries(loadConfig().projects)) console.log(`${name}: ${p.commander ? "on" : "off"}`);
});

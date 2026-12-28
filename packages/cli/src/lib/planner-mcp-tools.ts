// #1298: the task-record tools of `squadrant mcp`, for a commander, a task's captain, and a session that took a task as
// a crew. The same read and the same door as the CLI; who may do what is decided in the daemon.
import { eventsText, plannerActionHelp, statusText, taskText } from "@squadrant/core";
import { plannerFind } from "./planner-find.js";
import { plannerActor, plannerBoard, plannerDo, plannerEvents } from "./planner-client.js";

export type PlannerMcpRole = "commander" | "task-captain" | "task-crew" | "open-captain";

/** What each role is shown; the daemon refuses the rest anyway. */
const SHOWN: Record<PlannerMcpRole, (type: string) => boolean> = {
  commander: (t) => !t.startsWith("report.") && !["session.take", "task.answer", "chat.ask"].includes(t),
  "task-captain": (t) => t.startsWith("report.") || ["task.create", "task.edit", "task.attach", "task.merge", "task.due", "task.accept-plan", "task.done", "task.start", "task.retry", "task.resume", "task.move", "task.redo", "task.drop", "task.reopen", "task.close-session"].includes(t),
  "task-crew": (t) => ["report.ask", "report.decided", "report.finished", "report.gave-up", "report.step-done", "report.step-failed", "task.create", "task.attach"].includes(t),
  "open-captain": (t) => t === "task.create",
};

const PROJECT = { type: "string" as const, description: "Project name. Omit for the session's own project." };
type Args = Record<string, unknown>;
const str = (a: Args, k: string) => (typeof a[k] === "string" && a[k] ? (a[k] as string) : undefined);

export const plannerDeps = { plannerBoard, plannerDo, plannerEvents, plannerFind };

export function createPlannerTools(role: PlannerMcpRole, d: typeof plannerDeps = plannerDeps) {
  const word = role === "commander";
  return [
    {
      name: "planner_status", project: "default" as const,
      description: "Where the project stands, from the task records: what waits for the operator and where to answer, what is in work, done today, backlog, goals, sessions without a task. Same as `squadrant task status`.",
      fields: { project: PROJECT },
      run: async (_a: Args, p: string) => statusText(await d.plannerBoard([p])),
    },
    {
      name: "planner_task", project: "default" as const, required: ["id"],
      description: "One task in full: stage, session, plan, questions, messages, child tasks, history. Same as `squadrant task show`.",
      fields: { project: PROJECT, id: { type: "string" as const, description: "Task id, e.g. t3." } },
      async run(a: Args, p: string) {
        const b = await d.plannerBoard([p]);
        const t = b.tasks.find((x) => x.id === a.id);
        if (!t) throw new Error(`no task '${String(a.id)}' in ${p}`);
        return taskText(t, b, await d.plannerEvents(p, { task: t.id }));
      },
    },
    {
      name: "planner_find", project: "default" as const, required: ["query"],
      description: "Look before you make a card: cards of the project (also done and dropped ones) and GitHub issues of its repository that could be the same work. Same as `squadrant task find`.",
      fields: { project: PROJECT, query: { type: "string" as const, description: "A few words of the work, or the address of a ticket." } },
      run: (a: Args, p: string) => d.plannerFind(p, String(a.query)),
    },
    {
      name: "planner_events", project: "default" as const,
      description: "What happened, oldest first: every change with its time and who made it. Same as `squadrant task events`.",
      fields: { project: PROJECT, day: { type: "string" as const, description: "One day, YYYY-MM-DD." }, limit: { type: "number" as const, description: "Only the newest n (default 50)." } },
      async run(a: Args, p: string) {
        const day = str(a, "day");
        const from = day ? new Date(`${day}T00:00:00`) : undefined;
        if (from && Number.isNaN(from.getTime())) throw new Error("day must be YYYY-MM-DD");
        const until = from && new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
        const e = await d.plannerEvents(p, { ...(from && until ? { since: from.getTime(), until: until.getTime() } : {}), limit: typeof a.limit === "number" ? a.limit : 50 });
        return eventsText(e) || "Nothing was recorded.";
      },
    },
    {
      name: "planner_do", project: "default" as const, required: ["action"],
      description: [
        "Change a task record or a goal. One action object per call; the reply says what happened. Actions and their fields ('?' = optional):",
        plannerActionHelp(SHOWN[role]),
        ...(SHOWN[role]("task.attach") ? ["task.attach takes exactly one of url, card (the id of a related card) or path (an absolute file or folder)."] : []),
        "task.create: look first with planner_find, then pass ticket: the address of the ticket it is for, or null when there is none. Refused without it for a card without a parent. split: true when another open card has that ticket too, on purpose.",
        ...(SHOWN[role]("task.merge") ? ["task.merge puts card id into card into: into gets its text, links and files, and id is dropped."] : []),
        ...(word ? ["Done, redo, drop, merge, plans, closing a goal, turning the mode up, adding the review step, and putting a goal in the run or letting it go are the operator's decisions: pass the operator's own words as `word`. Without them the daemon refuses."] : []),
      ].join("\n"),
      fields: {
        project: PROJECT, action: { type: "object" as const, description: 'E.g. {"type":"task.create","title":"…","ticket":null,"difficulty":"easy","why":"…","start":true}' },
        ...(word ? { word: { type: "string" as const, description: "The operator's own words, quoted, when the action is the operator's decision." } } : {}),
      },
      async run(a: Args, p: string) {
        // Some models send the object as text.
        const action = typeof a.action === "string" ? JSON.parse(a.action) as unknown : a.action;
        return (await d.plannerDo(p, action, plannerActor("mcp", str(a, "word")))).message;
      },
    },
  ];
}

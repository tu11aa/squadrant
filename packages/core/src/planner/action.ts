// #1298: what the door accepts. Actions arrive over a socket: check the shape before anything reads them.
import type { PlannerAction, PlannerActor, PlannerRole, PlannerVia } from "@squadrant/shared";
import { parseDay } from "./days.js";
import { LIVE_RESULTS } from "./goal-live.js";

type Kind = "string" | "text" | "any-text" | "nullable-text" | "unsure" | "bool" | "number" | "time" | "day" | "nullable" | "nullable-line" | "nullable-day" | readonly string[];
type Fields = Record<string, Kind>;

const HARDNESS = ["hard", "easy"] as const;
const SESSION = ["captain", "crew"] as const;
const HORIZON = ["day", "week", "month"] as const;
const MODE = ["manual", "automatic"] as const;
const VERDICT = ["met", "partly", "not met"] as const;
const LIVE = Object.keys(LIVE_RESULTS);
const COLUMN = ["backlog", "planning", "progress", "waiting", "done", "dropped"] as const;

/** Every action and its fields; a name ending in `?` is optional. */
const SHAPES: Record<PlannerAction["type"], Fields> = {
  "task.create": { title: "string", "text?": "text", "due?": "day", "difficulty?": HARDNESS, "why?": "string", "start?": "bool", "goal?": "string", "parent?": "string", "step?": "string", "doneWhen?": "nullable-text", "unsure?": "unsure", "ticket?": "nullable-line", "split?": "bool" },
  "task.edit": { id: "string", "title?": "string", "text?": "text", "difficulty?": HARDNESS, "step?": "nullable-line", "doneWhen?": "nullable-text", "unsure?": "unsure" },
  "task.attach": { id: "string", "url?": "string", "card?": "string", "path?": "string", "title?": "string" },
  "task.merge": { id: "string", into: "string" },
  "task.judge": { id: "string", difficulty: HARDNESS, why: "string" },
  "task.start": { id: "string", "as?": SESSION },
  "task.retry": { id: "string" },
  "task.move": { id: "string", to: COLUMN },
  "task.accept-plan": { id: "string" },
  "task.revise-plan": { id: "string", comment: "text" },
  "task.answer": { id: "string", text: "text", "askedAt?": "time" },
  "task.pick": { id: "string", option: "string", "since?": "time", "prompt?": "text" },
  "task.done": { id: "string", "keepSessions?": "bool", "noWorkflow?": "bool" },
  "task.redo": { id: "string", "comment?": "text" },
  "task.drop": { id: "string", "keepSessions?": "bool" },
  "task.reopen": { id: "string" },
  "task.undo-drop": { id: "string" },
  "task.resume": { id: "string", "message?": "text" },
  "task.close-session": { id: "string" },
  "task.link": { id: "string", goal: "nullable" },
  "task.due": { id: "string", due: "nullable-day" },
  "report.plan-ready": { id: "string", note: "text", "path?": "string", "proto?": "string", "handoff?": "text", "safe?": "text", "danger?": "text" },
  "report.no-plan": { id: "string", why: "text" },
  "task.park": { id: "string", reason: "text" },
  "task.tell": { id: "string", text: "text" },
  "patrol.run": {},
  "report.ask": { id: "string", question: "text", "mustWait?": "bool" },
  "report.decided": { id: "string", choice: "text", picked: "text", why: "text", "undo?": "text" },
  "report.pass-up": { id: "string", "note?": "text" },
  "report.finished": { id: "string", note: "text", "report?": "string", "pr?": "string", "liveCheck?": "string", "noLiveCheck?": "string", "liveResult?": LIVE, "prText?": "string", "worktree?": "string", "leftWork?": "text" },
  "report.step-done": { id: "string", note: "text" },
  "report.step-failed": { id: "string", reason: "text" },
  "report.gave-up": { id: "string", reason: "text" },
  "session.take": { "id?": "string", "title?": "string", "text?": "text", sessionId: "string", agent: "string", cwd: "string", "socket?": "string", "workspaceId?": "string", "surfaceId?": "string" },
  "session.adopt": { sessionId: "string", "title?": "string" },
  "session.dismiss": { sessionId: "string" },
  "goal.create": { text: "string", horizon: HORIZON, "deadline?": "day" },
  "goal.edit": { id: "string", "text?": "string", "horizon?": HORIZON, "deadline?": "day" },
  "goal.carry": { id: "string" },
  "goal.let-go": { id: "string" },
  "goal.reach": { id: "string", "withOpen?": "bool" },
  "goal.delete": { id: "string" },
  "goal.reopen": { id: "string" },
  "goal.order": { id: "string", order: "string" },
  "goal.start": { id: "string" },
  "mode.set": { mode: MODE },
  "settings.set": { "sessions?": "number", "waitMinutes?": "number", "keepAwake?": "bool", "patrolMinutes?": "number" },
  "workflow.save": { text: "text", was: "any-text" },
  "goal.include": { id: "string", "go?": "bool", "before?": "string" },
  "goal.go": { id: "string" },
  "goal.exclude": { id: "string" },
  "goal.propose": { id: "string", order: "string", safer: "string" },
  "goal.check": { id: "string", verdict: VERDICT, text: "text" },
  "workflow.add-review": {},
  "chat.ask": { text: "text" },
  "chat.reply": { text: "text" },
};

const KIND_NAME: Record<string, string> = { string: "one line", text: "text", "any-text": "text", number: "number", bool: "true|false", time: "ms", day: "YYYY-MM-DD", nullable: "id or null", "nullable-line": "one line or null", "nullable-day": "YYYY-MM-DD or null", "nullable-text": "text or null", unsure: "{why, reading} or null" };

/** One line per action with its fields, for a tool description or a refusal. */
export function plannerActionHelp(only: (type: PlannerAction["type"]) => boolean = () => true): string {
  return (Object.entries(SHAPES) as [PlannerAction["type"], Fields][]).filter(([t]) => only(t))
    .map(([t, f]) => `${t} {${Object.entries(f).map(([k, kind]) => `${k}: ${typeof kind === "object" ? kind.join("|") : KIND_NAME[kind as string]}`).join(", ")}}`).join("\n");
}

export const PLANNER_ACTION_TYPES = Object.keys(SHAPES) as PlannerAction["type"][];

function check(type: string, name: string, kind: Kind, v: unknown): void {
  const bad = (want: string) => new Error(`${type}: '${name}' must be ${want}`);
  if (typeof kind === "object") { if (!kind.includes(v as string)) throw bad(`one of ${kind.join(", ")}`); return; }
  if (kind === "bool") { if (typeof v !== "boolean") throw bad("true or false"); return; }
  if (kind === "number") { if (typeof v !== "number" || !Number.isFinite(v)) throw bad("a number"); return; }
  if (kind === "any-text") { if (typeof v !== "string") throw bad("a text"); return; }
  if (kind === "time") { if (typeof v !== "number" || !Number.isFinite(v)) throw bad("a time in ms"); return; }
  if (kind === "unsure") {
    const u = v as { why?: unknown; reading?: unknown } | null;
    if (u !== null && ![u?.why, u?.reading].every((x) => typeof x === "string" && x.trim())) throw bad("{why, reading}, two texts, or null");
    return;
  }
  if (kind.startsWith("nullable") && v === null) return;
  if (typeof v !== "string" || !v.trim()) throw bad("a non-empty text");
  if ((kind === "string" || kind === "nullable-line") && /[\n\r]/.test(v)) throw bad("one line");
  if (kind === "day" || kind === "nullable-day") parseDay(v);
}

export function parseAction(raw: unknown): PlannerAction {
  const a = (raw ?? {}) as Record<string, unknown>;
  const shape = SHAPES[a.type as PlannerAction["type"]];
  if (!shape) throw new Error(`unknown action '${String(a.type)}'. Known: ${PLANNER_ACTION_TYPES.join(", ")}`);
  const out: Record<string, unknown> = { type: a.type };
  for (const [key, kind] of Object.entries(shape)) {
    const name = key.replace("?", "");
    if (a[name] === undefined) { if (key.endsWith("?")) continue; throw new Error(`${String(a.type)}: '${name}' is missing`); }
    check(String(a.type), name, kind, a[name]);
    out[name] = a[name];
  }
  return out as unknown as PlannerAction;
}

const ROLES: readonly PlannerRole[] = ["operator", "commander", "captain", "crew", "session"];
const VIAS: readonly PlannerVia[] = ["cli", "mcp", "board"];

/** `daemon` cannot be claimed from outside; anything unclear is an unknown session, which may do almost nothing. */
export function parseActor(raw: unknown): PlannerActor {
  const a = (raw ?? {}) as Record<string, unknown>;
  const text = (k: string) => (typeof a[k] === "string" && a[k] ? { [k]: a[k] as string } : {});
  return {
    role: ROLES.includes(a.role as PlannerRole) ? (a.role as PlannerRole) : "session",
    via: VIAS.includes(a.via as PlannerVia) ? (a.via as PlannerVia) : "cli",
    ...text("task"), ...text("sessionId"), ...text("word"),
  };
}

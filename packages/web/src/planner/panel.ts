// #1269: the Planner tab. A screen and nothing else: every read is the daemon's `planner-board` (and its log), every
// change one `planner-do` with the operator as actor. It stores nothing; what the page remembers (filters, what was
// seen) is in the browser.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { addDays, isDeliveryUnknownError, isSocketUnreachableError, parseAction, periodEnd, taskDocsDir } from "@squadrant/core";
import {
  plannerRoot, worktreeUnsaved,
  type DashboardPanel, type Day, type PanelActResult, type PanelResponse, type PanelSummary,
  type PlannerActor, type PlannerBoard, type PlannerCard, type PlannerEvent, type PlannerReply,
} from "@squadrant/shared";
import { renderPlannerPage } from "./page.js";

export interface PlannerPanelDeps {
  /** One request to the daemon; rejects with its sentence. */
  call(req: Record<string, unknown>): Promise<unknown>;
  /** Catalogued documents made by these writers, when there is a catalog. */
  documentsBy?(by: string[]): { id: string; title: string; kind: string; location: string; at: number }[];
  docsRoot?: string;
  /** Shows a file in the file manager of this machine. */
  reveal(path: string): void;
}

/** The only actor this page has. The server lets nothing in that did not come from the dashboard's own page. */
const OPERATOR: PlannerActor = { role: "operator", via: "board" };
/** The newest events of a project that the page gets with every read. */
const EVENTS = 200;
const OPTIONS_FRESH_MS = 25_000;
const OPTIONS_WAIT_MS = 2_000;
const JSON_TYPE = "application/json";
const MAX_SERVED = 64 * 1024 * 1024;

/** A card as the board draws it. The drawer reads the whole record of one task. */
export type BoardCard = Omit<PlannerCard, "messages" | "text" | "told" | "ownPrompts" | "operatorPrompt"> & {
  last?: { from: string; state: string; at: number; reason?: string };
};
export interface PlannerPageData {
  board: Omit<PlannerBoard, "tasks"> & { tasks: BoardCard[] };
  events: PlannerEvent[];
  /** Last days of the running periods, and the first ones, for the time filters. */
  ends: { week: Day; month: Day };
  starts: { week: Day; month: Day };
}

function slim({ messages, text: _t, told: _o, ownPrompts: _p, operatorPrompt: _w, ...t }: PlannerCard): BoardCard {
  const m = messages.filter((x) => !x.takenBack).at(-1);
  return { ...t, ...(m ? { last: { from: m.from, state: m.state, at: m.settledAt ?? m.at, ...(m.reason ? { reason: m.reason } : {}) } } : {}) };
}

/** A folder is shown in Finder; anything else with an href opens in the browser. */
export interface CardDocument { kind: string; title: string; href?: string; at?: number; folder?: true }

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".pdf": "application/pdf",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm",
};

/** The files of a task's record: its own copies, and the paths its session named. The page asks by name, never by path. */
function filesOf(t: PlannerCard, docsRoot: string): Record<string, { title: string; path: string }> {
  const own = (f: string) => join(taskDocsDir(docsRoot, t), f);
  const named = (p: string) => resolve(t.holder?.cwd ?? "/", p);
  return {
    brief: { title: "Brief as sent", path: own("brief.md") },
    ...(t.plan?.path ? { plan: { title: "Plan", path: named(t.plan.path) } } : {}),
    ...(t.finished?.report ? { report: { title: "Report", path: named(t.finished.report) } } : {}),
    result: { title: "Result", path: own("result.md") },
    messages: { title: "Every message", path: own("messages.md") },
  };
}

function isFolder(path: string) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function fileInfo(path: string) {
  try { const st = statSync(path); return st.isFile() ? st : undefined; } catch { return undefined; }
}

/** Why an action got no answer, for a person; any other sentence is the door's own. */
function failure(e: unknown): string {
  if (isSocketUnreachableError(e)) return "The daemon is not running. Nothing was changed.";
  if (isDeliveryUnknownError(e)) return "The daemon did not answer in time. It may still have been done; the card will show it.";
  return (e as Error).message;
}

export function createPlannerPanel(deps: PlannerPanelDeps): DashboardPanel {
  const docsRoot = () => deps.docsRoot ?? plannerRoot();
  const board = async (projects?: string[]) => (await deps.call({ kind: "planner-board", ...(projects ? { projects } : {}) })) as PlannerBoard;

  async function data(): Promise<PlannerPageData> {
    const b = await board();
    const events = await Promise.all(b.projects.map((p) => deps.call({ kind: "planner-events", project: p.name, limit: EVENTS }) as Promise<PlannerEvent[]>));
    const week = periodEnd("week", b.today);
    const weekday = new Date(`${b.today}T12:00:00`).getDay() || 7;
    return {
      board: { ...b, tasks: b.tasks.map(slim) }, events: events.flat(),
      ends: { week, month: periodEnd("month", b.today) },
      starts: { week: addDays(b.today, 1 - weekday), month: `${b.today.slice(0, 8)}01` },
    };
  }

  /** The data with a mark; the page sends the mark back and gets no data while nothing changed. */
  async function read(have: string | null): Promise<string> {
    const d = await data();
    const mark = createHash("sha1").update(JSON.stringify({ ...d, board: { ...d.board, at: 0 } })).digest("base64url");
    return JSON.stringify(have === mark ? { mark } : { mark, data: d });
  }

  async function card(project: string, id: string): Promise<PlannerCard | undefined> {
    return (await board([project])).tasks.find((t) => t.id === id);
  }

  /** `why`: there is nothing to pick, and this is the reason. */
  type Options = { options: string[]; why?: string };
  const reads = new Map<string, { since: number; at: number; options: Promise<Options | null> }>();
  /**
   * The options of the dialog that is open on this card. Reading a crew's screen takes a process and can outlast one
   * page read, so there is one at a time and the page asks again: null = still reading.
   */
  async function optionsOf(t: PlannerCard): Promise<Options | null> {
    if (t.waiting?.kind !== "dialog" || !t.holder?.crewTaskId) return { options: [] };
    const key = `${t.project}/${t.id}`;
    let r = reads.get(key);
    if (r?.since !== t.waiting.since || Date.now() - r.at > OPTIONS_FRESH_MS) {
      const mine = { since: t.waiting.since, at: Date.now(), options: Promise.resolve<Options | null>(null) };
      mine.options = (deps.call({ kind: "planner-tab", project: t.project, task: t.id }) as Promise<{ options: string[] }>).then(
        (x): Options => (x.options.length ? { options: x.options } : { options: [], why: "The options of this dialog could not be read from its tab." }),
        (e): Options => ({ options: [], why: `The options of this dialog could not be read: ${failure(e)}` }),
      );
      reads.set(key, (r = mine));
    }
    return Promise.race([r.options, new Promise<null>((done) => { setTimeout(done, OPTIONS_WAIT_MS, null).unref(); })]);
  }

  /** Why the session's worktree holds work that is only there. The project's own checkout is not its worktree. */
  function unsaved(cwd: string | undefined): string | undefined {
    if (!cwd) return "where it works is not recorded";
    try { if (statSync(join(cwd, ".git")).isDirectory()) return undefined; } catch { /* not the top of a checkout: ask git */ }
    return worktreeUnsaved(cwd);
  }

  /** `path` is what a folder row shows in Finder. */
  function documents(t: PlannerCard): (CardDocument & { path?: string })[] {
    const files = filesOf(t, docsRoot());
    const out: (CardDocument & { path?: string })[] = [];
    const seen = new Set<string>();
    for (const [name, f] of Object.entries(files)) {
      const st = fileInfo(f.path);
      seen.add(f.path);
      if (st) out.push({ kind: name === "messages" ? "log" : name, title: f.title, href: `doc/${encodeURIComponent(t.project)}/${t.id}/${name}`, at: st.mtimeMs });
      else if (isFolder(f.path)) out.push({ kind: name, title: f.title, href: `doc/${encodeURIComponent(t.project)}/${t.id}/${name}`, folder: true, path: f.path });
      // A plan or report the session named and that is gone is worth knowing; our own copies come with time.
      else if (name === "plan" || name === "report") out.push({ kind: name, title: `${f.title}: ${f.path} is not there` });
    }
    const by = [...(t.holder?.crewTaskId ? [`crew:${t.holder.crewTaskId}`] : []), ...(t.holder?.sessionId ? [`session:${t.holder.sessionId}`] : [])];
    let more: ReturnType<NonNullable<typeof deps.documentsBy>> = [];
    // No catalog, or one that cannot be read, costs only these rows.
    try { more = by.length ? deps.documentsBy?.(by) ?? [] : []; } catch { /* the Documents tab says why */ }
    for (const d of more) {
      if (seen.has(d.location)) continue;
      const row = { kind: d.kind, title: d.title, href: /^https?:/i.test(d.location) ? d.location : `../workspace/item/${d.id}`, at: d.at };
      out.push(isFolder(d.location) ? { ...row, folder: true, path: d.location } : row);
    }
    return out;
  }

  function serve(path: string): PanelResponse | null {
    let real: string;
    try { real = realpathSync(path); } catch { return null; }
    const st = fileInfo(real);
    if (!st || st.size > MAX_SERVED) return null;
    // The server sandboxes HTML and SVG; everything not listed is shown as plain text.
    return { contentType: TYPES[extname(real).toLowerCase()] ?? "text/plain; charset=utf-8", body: readFileSync(real) };
  }

  return {
    id: "planner",
    title: "Planner",
    order: 20,

    async summary(): Promise<PanelSummary> {
      let b: PlannerBoard;
      // Home already says that the daemon is unreachable.
      try { b = await board(); } catch { return { level: "ok", lines: ["The daemon gives no board."] }; }
      if (!b.projects.length) return { level: "ok", lines: ["No project runs the commander yet."] };
      const n = b.tasks.filter((t) => t.waiting).length;
      const text = `${n} ${n === 1 ? "card waits" : "cards wait"} for you`;
      return n
        ? { level: "attention", badge: n, lines: [`${text}.`], needs: [{ level: "attention", text: "Cards wait for you", count: n }] }
        : { level: "ok", lines: ["Nothing waits for you."] };
    },

    async page() {
      // A daemon that does not answer is shown on the page, which goes on asking.
      const first = await read(null).catch((e: Error) => JSON.stringify({ error: e.message }));
      return renderPlannerPage(first);
    },

    async get(path, query) {
      const json = (v: unknown) => ({ contentType: JSON_TYPE, body: typeof v === "string" ? v : JSON.stringify(v) });
      if (path === "data") return json(await read(query.get("have")));
      const [what, project, id, name, ...rest] = path.split("/");
      if (!project || !id || rest.length) return null;
      if (what !== "task" && what !== "doc" && what !== "dialog" && what !== "unsaved") return null;
      const t = await card(project, id);
      if (!t) return null;
      if (what === "unsaved") return name === undefined ? json({ why: unsaved(t.holder?.cwd) }) : null;
      if (what === "dialog") return name === undefined ? json((await optionsOf(t)) ?? { options: null }) : null;
      if (what === "doc") { const f = Object.entries(filesOf(t, docsRoot())).find(([k]) => k === name); return f ? serve(f[1].path) : null; }
      if (name !== undefined) return null;
      return json({ task: t, events: await deps.call({ kind: "planner-events", project, task: id }), docs: documents(t) });
    },

    async act(action, input): Promise<PanelActResult> {
      const i = (input ?? {}) as Record<string, unknown>;
      if (typeof i.project !== "string" || !i.project) return { ok: false, message: "Say which project." };
      try {
        if (action === "tab") {
          if (typeof i.id !== "string") return { ok: false, message: "Say which card." };
          await deps.call({ kind: "planner-tab", project: i.project, task: i.id, show: true });
          return { ok: true, message: "Its tab is in front." };
        }
        if (action === "reveal") {
          const t = typeof i.id === "string" ? await card(i.project, i.id) : undefined;
          // Only a path the card itself lists; the page never names one.
          const file = t && documents(t).find((d) => d.href === i.href)?.path;
          if (!file || !isFolder(file)) return { ok: false, message: "There is no folder to show." };
          deps.reveal(file);
          return { ok: true, message: "Shown in its folder." };
        }
        if (action !== "do") return { ok: false, message: "There is no such action." };
        const r = (await deps.call({ kind: "planner-do", project: i.project, action: parseAction(i.action), by: OPERATOR })) as PlannerReply;
        return { ok: true, message: r.message, ...(r.open ? { open: r.open } : {}), ...(r.task ? { id: `${r.task.project}/${r.task.id}` } : r.goal ? { id: r.goal.id } : {}) };
      } catch (e) {
        return { ok: false, message: failure(e) };
      }
    },
  };
}

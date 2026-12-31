// #1269: the Planner tab. A screen and nothing else: every read is the daemon's `planner-board` (and its log), every
// change one `planner-do` with the operator as actor. It stores nothing; what the page remembers (filters, what was
// seen) is in the browser.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { addDays, FINDING_TRIES, isDeliveryUnknownError, isSocketUnreachableError, MAX_ROUNDS, openOf, parseAction, periodEnd, roundsOf, taskDocsDir } from "@squadrant/core";
import {
  liveFolder, liveRuns, plannerRoot, runDir, worktreeUnsaved,
  type DashboardPanel, type Day, type LiveRun, type PanelActResult, type PanelResponse, type PanelSummary,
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
  /** The catalog's record of a file or folder, when there is one. */
  documentAt?(location: string): { kind: string } | undefined;
}

/** The only actor this page has. The server lets nothing in that did not come from the dashboard's own page. */
const OPERATOR: PlannerActor = { role: "operator", via: "board" };
/** The newest events of a project that the page gets with every read. */
const EVENTS = 200;
const OPTIONS_FRESH_MS = 25_000;
const OPTIONS_WAIT_MS = 2_000;
const JSON_TYPE = "application/json";
const MAX_SERVED = 64 * 1024 * 1024;
/** Names the page's styles and script: an open tab that reads another name is older than this dashboard. */
const PAGE = createHash("sha1").update(renderPlannerPage("")).digest("base64url");

/** A card as the board draws it. The drawer reads the whole record of one task. */
export type BoardCard = Omit<PlannerCard, "messages" | "text" | "told" | "ownPrompts" | "operatorPrompt" | "lastReview" | "rounds"> & {
  last?: { from: string; state: string; at: number; reason?: string };
  /** A plan that waits: where its Plan and Prototype buttons open. Each only when the file is there. */
  planDocs?: { plan?: string; proto?: string };
  /** Its live check: where the report opens, or the folder to show in Finder. Only when it is there. */
  live?: { href: string; folder?: true; runs?: number };
  /** t86: its last review (number `n`; `round` of at most `of` since the count began), where that opens, and what is open after it. */
  review?: { n: number; round: number; of: number; tries: number; href?: string; followUps: number; open: { id: string; level: string; tries: number; where: string; what: string }[] };
};
export interface PlannerPageData {
  board: Omit<PlannerBoard, "tasks"> & { tasks: BoardCard[] };
  events: PlannerEvent[];
  /** Last days of the running periods, and the first ones, for the time filters. */
  ends: { week: Day; month: Day };
  starts: { week: Day; month: Day };
}

function slim({ messages, text: _t, told: _o, ownPrompts: _p, operatorPrompt: _w, lastReview: _r, rounds: _d, ...t }: PlannerCard, live: BoardCard["live"]): BoardCard {
  const m = messages.filter((x) => !x.takenBack).at(-1);
  const docs = planDocs({ ...t, messages, text: _t });
  const review = reviewOf({ ...t, lastReview: _r, rounds: _d });
  return { ...t, ...(docs ? { planDocs: docs } : {}), ...(live ? { live } : {}), ...(review ? { review } : {}), ...(m ? { last: { from: m.from, state: m.state, at: m.settledAt ?? m.at, ...(m.reason ? { reason: m.reason } : {}) } } : {}) };
}

/** How much of a finding the page gets; the file has all of it. */
const MAX_FINDING = 400;
function reviewOf(t: Pick<PlannerCard, "project" | "id" | "files" | "rounds" | "lastReview">): BoardCard["review"] {
  const r = roundsOf(t);
  if (!r.n) return undefined;
  const file = (t.files ?? []).findIndex((f) => f.path.endsWith(`/tasks/${t.id}/review-${r.n}.md`) && fileInfo(f.path)); // a merged card can bring its own
  return {
    n: r.n, round: r.loop, of: MAX_ROUNDS, tries: FINDING_TRIES, ...(file < 0 ? {} : { href: docHref(t, `file-${file}`) }), followUps: r.findings.filter((f) => f.state === "follow-up").length,
    open: openOf(r).map(({ id, level, tries, where, what }) => ({ id, level, tries, where, what: what.length > MAX_FINDING ? `${what.slice(0, MAX_FINDING - 1)}…` : what })),
  };
}

/** A folder is shown in Finder; anything else with an href opens in the browser. */
export interface CardDocument { kind: string; title: string; href?: string; at?: number; folder?: true }

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".pdf": "application/pdf",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm",
};

/** What else a prototype's page loads from its folder. */
const FOLDER_TYPES: Record<string, string> = { ...TYPES, ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": JSON_TYPE, ".mp3": "audio/mpeg", ".woff2": "font/woff2" };

/** A run of a live check in one line: which, when, on which commit and with what result. */
function runTitle(r: LiveRun, n: number, of: number): string {
  const result = ["pass", "fixed", "fail", "unsure", "ask", "deferred"].filter((s) => r.counts[s]).map((s) => `${r.counts[s]} ${s}`).join(", ");
  return `Live check, run ${n} of ${of}, ${new Date(r.at).toLocaleString("sv-SE").slice(0, 16)}${r.build ? `, ${r.build.slice(0, 12)}` : ""}: ${result || "no result"}`;
}

/** The row of a live check, and one for each of its earlier runs, newest first. */
function liveEntries(key: string, title: string, path: string): [string, { title: string; path: string }][] {
  const runs = liveRuns(path);
  if (!runs.length) return [[key, { title, path: runPage(path) }]];
  return runs.map((r, i) => [i ? `run~${key}~${basename(r.dir)}` : key, { title: runTitle(r, runs.length - i, runs.length), path: runPage(r.dir) }]);
}

/** A live check is a report, or the folder of a run: then the page made for reading it. */
const runPage = (path: string) => ["review.html", "index.html", "log.md", "report.md", "summary.md", "README.md"].map((f) => join(path, f)).find((f) => fileInfo(f)) ?? path;

const named = (t: PlannerCard, p: string) => resolve(t.holder?.cwd ?? "/", p);

/** The page of the plan's prototype: the page named, or the index.html of the folder. */
function protoPage(t: PlannerCard): string | undefined {
  if (!t.plan?.proto) return undefined;
  const p = named(t, t.plan.proto);
  return [p, join(p, "index.html")].find((f) => fileInfo(f));
}

/** Where the board asks for a document of a card. */
const docHref = (t: Pick<PlannerCard, "project" | "id">, name: string) => `doc/${encodeURIComponent(t.project)}/${t.id}/${name}`;
const protoHref = (t: PlannerCard, page: string) => docHref(t, `proto/${encodeURIComponent(basename(page))}`);

function planDocs(t: PlannerCard): BoardCard["planDocs"] {
  if (t.waiting?.kind !== "plan") return undefined;
  const page = protoPage(t);
  const out = {
    ...(t.plan?.path && fileInfo(named(t, t.plan.path)) ? { plan: docHref(t, "plan") } : {}),
    ...(page ? { proto: protoHref(t, page) } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** The files of a task's record: its own copies, and the paths its session named. The page asks by name, never by path. */
function filesOf(t: PlannerCard, docsRoot: string): Record<string, { title: string; path: string }> {
  const own = (f: string) => join(taskDocsDir(docsRoot, t), f);
  const proto = protoPage(t) ?? (t.plan?.proto ? named(t, t.plan.proto) : undefined);
  const said = t.finished?.check?.liveCheck, reported = said ? liveFolder(said) : undefined;
  return {
    brief: { title: "Brief as sent", path: own("brief.md") },
    ...(t.plan?.path ? { plan: { title: "Plan", path: named(t, t.plan.path) } } : {}),
    ...(proto ? { proto: { title: "Prototype", path: proto } } : {}),
    ...Object.fromEntries((t.files ?? []).flatMap((f, i) =>
      // The folder of the reported live check is often also put on the card: its runs are listed once, below.
      (f.path === reported && liveRuns(f.path).length ? [] : liveEntries(`file-${i}`, f.title ?? basename(f.path), f.path)))),
    ...(t.finished?.report ? { report: { title: "Report", path: named(t, t.finished.report) } } : {}),
    ...(reported ? Object.fromEntries(liveEntries("live-check", "Live check", reported)) : {}),
    pr: { title: "Pull request text", path: own("pr.md") },
    result: { title: "Result", path: own("result.md") },
    messages: { title: "Every message", path: own("messages.md") },
  };
}

function isFolder(path: string) {
  try { return statSync(path).isDirectory(); } catch { /* harmless: no such path is no folder */ return false; }
}

function fileInfo(path: string) {
  try { const st = statSync(path); return st.isFile() ? st : undefined; } catch { /* harmless: no such path is no file */ return undefined; }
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
      board: { ...b, tasks: b.tasks.map((t) => slim(t, liveOf(t))) }, events: events.flat(),
      ends: { week, month: periodEnd("month", b.today) },
      starts: { week: addDays(b.today, 1 - weekday), month: `${b.today.slice(0, 8)}01` },
    };
  }

  /** The data with a mark; the page sends the mark back and gets no data while nothing changed. */
  async function read(have: string | null): Promise<string> {
    const d = await data();
    const mark = createHash("sha1").update(JSON.stringify({ ...d, board: { ...d.board, at: 0 } })).digest("base64url");
    return JSON.stringify(have === mark ? { mark, page: PAGE } : { mark, page: PAGE, data: d });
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
    try { if (statSync(join(cwd, ".git")).isDirectory()) return undefined; } catch { /* harmless: not the top of a checkout: ask git */ }
    return worktreeUnsaved(cwd);
  }

  /** `path` is what a folder row shows in Finder. */
  function documents(t: PlannerCard): (CardDocument & { path?: string })[] {
    const files = filesOf(t, docsRoot());
    const out: (CardDocument & { path?: string })[] = [];
    const seen = new Set<string>();
    // Its own rows are its runs: the catalog does not list the folder again.
    if (t.finished?.check?.liveCheck && liveRuns(liveFolder(t.finished.check.liveCheck)).length) seen.add(liveFolder(t.finished.check.liveCheck));
    for (const [name, f] of Object.entries(files)) {
      const earlier = name.startsWith("run~");
      const st = fileInfo(f.path);
      seen.add(f.path);
      const put = name.startsWith("file-") ? t.files![Number(name.slice(5))].path : undefined;
      if (put) seen.add(put);
      const kind = earlier ? "live-check" : put ? kindOf(put) : name === "messages" ? "log" : name;
      if (st) out.push({ kind, title: f.title, href: name === "proto" ? protoHref(t, f.path) : docHref(t, name), at: st.mtimeMs });
      // A folder with no page to read it by is shown in Finder.
      else if (isFolder(f.path)) out.push({ kind, title: f.title, href: docHref(t, name), folder: true, path: f.path });
      // What a session named or put here and that is gone is worth knowing; our own copies come with time.
      else if (put || name === "plan" || name === "proto" || name === "report") out.push({ kind, title: `${f.title}: ${f.path} is not there` });
    }
    const by = [...(t.holder?.crewTaskId ? [`crew:${t.holder.crewTaskId}`] : []), ...(t.holder?.sessionId ? [`session:${t.holder.sessionId}`] : [])];
    let more: ReturnType<NonNullable<typeof deps.documentsBy>> = [];
    // No catalog, or one that cannot be read, costs only these rows.
    try { more = by.length ? deps.documentsBy?.(by) ?? [] : []; } catch { /* harmless: the Documents tab says why */ }
    for (const d of more) {
      if (seen.has(d.location)) continue;
      const row = { kind: d.kind, title: d.title, href: /^https?:/i.test(d.location) ? d.location : `../workspace/item/${d.id}`, at: d.at };
      out.push(isFolder(d.location) ? { ...row, folder: true, path: d.location } : row);
    }
    return out;
  }

  /** The live check the work was reported with; before that, the newest one the session put on the card. */
  function liveOf(t: PlannerCard): BoardCard["live"] {
    const said = t.finished?.check?.liveCheck;
    const put = said ? undefined : t.files?.filter((f) => kindOf(f.path) === "live-check").at(-1);
    const path = said ? liveFolder(said) : put?.path;
    if (!path) return undefined;
    // The row of this name is the newest run; one without a page gives way to the newest that has one.
    const key = put ? `file-${t.files!.indexOf(put)}` : "live-check", runs = liveRuns(path), dir = runDir(path), page = runPage(dir);
    const href = docHref(t, runs.length && runs[0].dir !== dir ? `run~${key}~${basename(dir)}` : key);
    const n = runs.length > 1 ? { runs: runs.length } : {};
    return fileInfo(page) ? { href, ...n } : isFolder(page) ? { href, folder: true, ...n } : undefined;
  }

  /** "unsorted" is the catalog saying that it does not know. */
  function kindOf(path: string): string {
    // No catalog, or one that cannot be read: it is a file.
    try { const k = deps.documentAt?.(path)?.kind; return k && k !== "unsorted" ? k : "file"; } catch { /* harmless: without the catalog it is just a file */ return "file"; }
  }

  /** A file of the prototype's folder, by its place in it. Never one outside, or a hidden one. */
  function serveProto(t: PlannerCard, name: string): PanelResponse | null {
    const page = protoPage(t);
    if (!page || !name || name.split("/").some((s) => s.startsWith("."))) return null;
    let folder: string, file: string;
    try {
      folder = realpathSync(dirname(page));
      file = realpathSync(join(folder, name));
    } catch { /* harmless: no such file, and the reader gets a 404 */ return null; }
    const res = file.startsWith(folder + sep) ? serve(file, FOLDER_TYPES) : null;
    return res && { ...res, folder: true };
  }

  function serve(path: string, types = TYPES): PanelResponse | null {
    let real: string;
    try { real = realpathSync(path); } catch { /* harmless: no such file, and the reader gets a 404 */ return null; }
    const st = fileInfo(real);
    if (!st || st.size > MAX_SERVED) return null;
    // The server sandboxes HTML and SVG; everything not listed is shown as plain text.
    return { contentType: types[extname(real).toLowerCase()] ?? "text/plain; charset=utf-8", body: readFileSync(real) };
  }

  return {
    id: "planner",
    title: "Planner",
    order: 20,

    async summary(): Promise<PanelSummary> {
      let b: PlannerBoard;
      // Home already says that the daemon is unreachable.
      try { b = await board(); } catch { /* harmless: the daemon is down, and the page says so */ return { level: "ok", lines: ["The daemon gives no board."] }; }
      if (!b.projects.length) return { level: "ok", lines: ["No project runs the commander yet."] };
      const n = b.tasks.filter((t) => t.waiting).length;
      const text = `${n} ${n === 1 ? "card waits" : "cards wait"} for you`;
      return n
        ? { level: "attention", badge: n, lines: [`${text}.`], needs: [{ level: "attention", text: "Cards wait for you", count: n }] }
        : { level: "ok", lines: ["Nothing waits for you."] };
    },

    async page() {
      // A daemon that does not answer is shown on the page, which goes on asking.
      const first = await read(null).catch((e: Error) => JSON.stringify({ error: e.message, page: PAGE }));
      return renderPlannerPage(first);
    },

    async get(path, query) {
      const json = (v: unknown) => ({ contentType: JSON_TYPE, body: typeof v === "string" ? v : JSON.stringify(v) });
      if (path === "data") return json(await read(query.get("have")));
      const [what, project, id, name, ...rest] = path.split("/");
      if (what === "settings" && project && id === undefined) return json(await deps.call({ kind: "planner-settings", project }));
      if (what === "report" && project && name === undefined && (id === undefined || /^\d+$/.test(id))) return json(await deps.call({ kind: "planner-run-report", scope: decodeURIComponent(project), ...(id ? { at: Number(id) } : {}) }));
      if (!project || !id || (rest.length && !(what === "doc" && name === "proto"))) return null;
      if (what !== "task" && what !== "doc" && what !== "dialog" && what !== "unsaved") return null;
      const t = await card(project, id);
      if (!t) return null;
      if (what === "unsaved") return name === undefined ? json({ why: unsaved(t.holder?.cwd) }) : null;
      if (what === "dialog") return name === undefined ? json((await optionsOf(t)) ?? { options: null }) : null;
      if (what === "doc" && name === "proto") return serveProto(t, rest.join("/"));
      if (what === "doc") { const f = Object.entries(filesOf(t, docsRoot())).find(([k]) => k === name); return f ? serve(f[1].path) : null; }
      if (name !== undefined) return null;
      return json({ task: t, events: await deps.call({ kind: "planner-events", project, task: id }), docs: documents(t) });
    },

    async act(action, input): Promise<PanelActResult> {
      const i = (input ?? {}) as Record<string, unknown>;
      if (typeof i.project !== "string" || !i.project) return { ok: false, message: "Say which project." };
      try {
        if (action === "check-workflow") {
          const r = (await deps.call({ kind: "planner-check-workflow", project: i.project, text: i.text })) as { message: string };
          return { ok: true, message: r.message };
        }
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

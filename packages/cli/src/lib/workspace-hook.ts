// The workspace catalog's Claude hooks (#1268): after a Write, at the end of a turn, and at session start.
// PostToolUse(Write): puts a file a session just wrote under the workspace into the catalog (#1268), and tells
// the session when the catalog could not sort it. The file is on disk before this runs, whatever happens here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveCurrentProject, shellQuote } from "@squadrant/core";
import { isCrash, reportFault, loadConfig, type SquadrantConfig } from "@squadrant/shared";
import { detectTrailingQuestion } from "@squadrant/agents";
import {
  actor, addItem, allRoots, catalogExists, folderOf, isSkipped, loadKinds, locate, newDocuments, openStore, requireSqlite, type Ctx, type Item, type Kinds, type Place,
} from "@squadrant/workspace-catalog";
import { documentRoots } from "./document-roots.js";
import { thisHookIsChildClaude } from "./captain-own-session.js";

/** A catalog that is locked for a moment (SQLite 5) or a Node without SQLite is no fault. */
function failed(what: string, error: unknown): void {
  const { errcode } = error as { errcode?: number };
  if (errcode === undefined ? isCrash(error) : errcode !== 5) reportFault({ area: "documents", what, error });
}

export const WORKSPACE_HOOK_SUB = "workspace-record";

/** The session waits for this hook, so it gives up on a locked catalog early; the daily scan picks the file up. */
const BUSY_MS = 1000;

/**
 * Never throws and never creates a catalog: only the operator's first scan does that.
 * Returns what the session should read beside its own write, if anything.
 */
export function recordWrittenFile(payload: unknown, env: NodeJS.ProcessEnv): string | undefined {
  try {
    const p = payload as { session_id?: unknown; tool_input?: { file_path?: unknown } } | null | undefined;
    const file = p?.tool_input?.file_path;
    if (typeof file !== "string" || !file || !catalogExists()) return;
    const config = loadConfig();
    const quiet = config.defaults?.documentSuggestions === "off";
    const kinds = loadKinds(undefined, { create: false });
    const projects = Object.keys(config.projects);
    const roots = allRoots(kinds, projects, documentRoots(projects));
    const session = typeof p?.session_id === "string" && p.session_id ? p.session_id : undefined;
    const at = locate({ roots }, file);
    if (!at) return quiet || !session ? undefined : tempHint(file, session);
    if (isSkipped(at.rel, at.mode, at.root)) return;
    const store = openStore(undefined, { busyMs: BUSY_MS });
    try {
      let created = false;
      const insert: typeof store.insert = (i, by) => { created = true; store.insert(i, by); };
      const ctx: Ctx = { store: { ...store, insert }, kinds, roots, by: actor(env, session), now: () => new Date() };
      const item = addItem(ctx, file, { meta: session ? { session } : {} });
      if (quiet || !created || !item.inbox || inRepository(file, at.root.path) || toldBefore(ctx, item)) return;
      return suggestion(item, locate({ roots }, item.location)?.rel ?? item.location, kinds);
    } finally { store.close(); }
  } catch (error) { failed("a document that was written is not in the catalog", error); /* a hook must never disturb the session */ }
}

/** Did this session already add an unsorted document to the same folder? The catalog remembers, so nothing else has to. */
function toldBefore({ store }: Ctx, item: Item): boolean {
  if (item.unit === "folder") return false;
  const dir = path.dirname(item.location), seq = store.events(item.id)[0].seq;
  return store.list({ project: item.project }).some((i) => {
    if (i.id === item.id || i.unit !== "file" || i.meta.session !== item.meta.session || path.dirname(i.location) !== dir) return false;
    const events = store.events(i.id);
    return events[0].seq < seq && (i.inbox || events.some((e) => e.type === "reclassified" && e.detail.from === "unsorted"));
  });
}

/** Is there a .git between the file and `top` (not looked at itself)? */
function inRepository(file: string, top?: string): boolean {
  for (let d = path.dirname(file); d !== top && d !== path.dirname(d); d = path.dirname(d)) if (fs.existsSync(path.join(d, ".git"))) return true;
  return false;
}

/** Quoted only when the shell needs it, so the usual path stays easy to read. */
export const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : shellQuote(s));

function suggestion(item: Item, rel: string, kinds: Kinds): string {
  const target = quote(item.location), guess = guessKind(path.basename(item.location), kinds);
  const list = Object.entries(kinds.kinds).filter(([k]) => k !== "unsorted").map(([k, d]) => `${k} (${d.describe})`);
  return [
    `Saved and recorded, but not sorted: ${rel}${item.unit === "folder" ? "/ (the whole folder counts as one document)" : ""}`,
    `${guess ? `Likely: ${guess.kind} ("${guess.word}" in the name). ` : ""}Sort it with the kind that fits; the file stays where it is:`,
    `  squadrant workspace add ${target} --kind ${guess?.kind ?? "<kind>"}`,
    `Kinds: ${list.join(", ")}`,
    "None fits? Propose one, and tell the user in your reply:",
    `  squadrant workspace add ${target} --propose-kind <name> --meta proposed_group=<group> --meta why="<one line>"`,
    `Groups: ${Object.keys(kinds.groups).filter((g) => g !== "unsorted").join(", ")}, or a new one`,
  ].join("\n");
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));

/**
 * A kind whose name, or whose folder in a rule, is in the file name. The match with the most words wins; two kinds that
 * match equally well are no hint at all.
 */
function guessKind(name: string, kinds: Kinds): { kind: string; word: string } | undefined {
  const have = new Set(words(name));
  const names: [name: string, kind: string][] = Object.keys(kinds.kinds).flatMap((k) => [[k, k], [folderOf(kinds, k), k]]);
  for (const r of kinds.rules) {
    const folder = r.match.split("/").filter((s) => !/[*?]/.test(s)).at(-1);
    for (const n of folder?.replace(/[{}]/g, "").split(",") ?? []) names.push([n.replace(/\.\w+$/, ""), r.kind]);
  }
  let best: { kind: string; word: string; n: number } | undefined, tie = false;
  for (const [n, kind] of names) {
    const w = words(n);
    if (kind === "unsorted" || !w.length || !w.every((x) => have.has(x)) || w.length < (best?.n ?? 0)) continue;
    if (w.length > (best?.n ?? 0)) { best = { kind, word: w.join("-"), n: w.length }; tie = false; } else if (kind !== best!.kind) tie = true;
  }
  return tie ? undefined : best;
}

const TEMP = [/^(\/private)?\/tmp\//, /^(\/private)?\/var\/folders\//];
const DOCUMENT = /\.(md|html?|pdf|docx|xlsx|csv)$/i;

/** One line for the first document a session writes to a temp folder. An empty marker beside it remembers the session. */
function tempHint(file: string, session: string): string | undefined {
  if (!DOCUMENT.test(file) || !(TEMP.some((t) => t.test(file)) || file.startsWith(os.tmpdir() + path.sep)) || inRepository(file)) return;
  try { fs.writeFileSync(path.join(os.tmpdir(), `squadrant-temp-hint-${session.replace(/[^\w-]/g, "")}`), "", { flag: "wx" }); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return; // harmless: this session was told before
    throw e;
  }
  return 'Files here get deleted. To keep this one, write it to the path from: squadrant workspace new --kind <kind> --project <project> --title "<title>"';
}

/** Stop hook, its own command: the lifecycle Stop hook beside it reports the turn end as always, whatever this one says. */
export const TURN_END_HOOK_SUB = "workspace-turn-end";
/** SessionStart hook, its own command, so its text has its own limit. */
export const WORKSPACE_START_HOOK_SUB = "workspace-session-start";

/** The project of the session: a crew's or side session's own, else the one whose folder the session runs in (#1339). */
function squadrantProject(env: NodeJS.ProcessEnv, config: SquadrantConfig): string | undefined {
  const p = env.SQUADRANT_CREW_TASK_ID ? env.SQUADRANT_CREW_PROJECT : env.SQUADRANT_SIDE_NAME ? env.SQUADRANT_SIDE_PROJECT
    : resolveCurrentProject(config);
  return p && Object.hasOwn(config.projects, p) ? p : undefined;
}

const TRANSCRIPT_TAIL = 8 * 1024 * 1024;
/** The end of the session's transcript: what it ran and read lately. */
function transcriptTail(file: string): string {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size, buf = new Uint8Array(Math.min(size, TRANSCRIPT_TAIL));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    return new TextDecoder().decode(buf);
  } finally { fs.closeSync(fd); }
}

/** One tool call of the session: what it was given, and when it ran. */
type Call = { name: string; input: Record<string, unknown>; start: number; end: number; failed?: boolean; text?: string; out?: unknown };

/** The tool calls in the end of the transcript, each with what the tool answered (`out`). What was said is left out. */
export function toolCalls(transcript: string): Call[] {
  const calls = new Map<string, Call>();
  let outer = 0;
  for (const line of transcriptTail(transcript).split("\n")) {
    if (!line.includes('"tool_use')) continue;
    try {
      const d = JSON.parse(line), at = Date.parse(d.timestamp);
      for (const b of d.message.content) {
        // Other lines repeat the calls (api-request-blob) without a time: only the session's own two count.
        if (!(at > 0)) continue;
        if (b.type === "tool_use" && d.type === "assistant") {
          // A call made from inside a REPL script (isVirtual) is written when it is over: it ran after the script started.
          calls.set(b.id, { name: b.name, input: b.input ?? {}, start: d.isVirtual && outer ? outer : at, end: at });
          if (b.name === "REPL") outer = at; // not the Poll that waits for the script
        } else if (b.type === "tool_result" && d.type === "user") {
          const c = calls.get(b.tool_use_id);
          if (c) { c.end = at; c.failed = b.is_error === true; c.out = b.content; }
        }
      }
    } catch { /* harmless: the cut first line of the tail, or a line of another shape */ }
  }
  return [...calls.values()];
}

const EDITS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** A project, or its artifacts/: a folder whose name alone says nothing about one document. */
const PLAIN_FOLDER = /^[^/]+(\/artifacts)?$/;
const SLACK_MS = 1000;

/**
 * Did this session make or change the document? Only its own tool calls count: an edit of that path since the last
 * check, or a shell command that ran when the file changed and names it or its folder. In its own project a script may
 * hold the name, so there any call may name it, unless another session is on record for the document.
 */
function madeBy(calls: () => Call[], project: string, since: number) {
  return (d: Place, at: number, theirs: boolean) => {
    const file = path.basename(d.location), folder = path.dirname(d.rel);
    const named = (s: unknown) => typeof s === "string" && (s.includes(file) || (!PLAIN_FOLDER.test(folder) && s.includes(folder)));
    const edited = () => calls().some((c) => {
      const f = c.input.file_path ?? c.input.notebook_path;
      if (!EDITS.has(c.name) || c.failed || c.end < since - SLACK_MS || typeof f !== "string") return false;
      return f === d.location || f.startsWith(d.location + path.sep);
    });
    const shell = () => {
      if (at < since) return false;
      const running = calls().filter((c) => c.name === "Bash" && at >= c.start - SLACK_MS && at <= c.end + SLACK_MS);
      return running.some((c) => named(c.input.command))
        || (!theirs && d.root.project === project && running.length > 0 && calls().some((c) => named((c.text ??= JSON.stringify(c.input)))));
    };
    return (edited() || shell()) && !inRepository(d.location, d.root.path);
  };
}

const MAX_ASKED = 10;

/**
 * The reason to keep a project's session going once: documents it made or changed since its last turn end,
 * in any project, that nobody could sort, or that lie outside artifacts/. undefined = let it stop, also on any error.
 * A document is asked about once per session; a turn that this check already prolonged always ends. A turn that ends
 * on a question only records.
 */
export function turnEndReason(payload: unknown, env: NodeJS.ProcessEnv, isChild: () => boolean = thisHookIsChildClaude): string | undefined {
  try {
    const p = payload as { session_id?: unknown; transcript_path?: unknown; stop_hook_active?: unknown; agent_id?: unknown; last_assistant_message?: unknown } | null | undefined;
    if (typeof p?.session_id !== "string" || !p.session_id || typeof p.transcript_path !== "string" || p.stop_hook_active === true || p.agent_id !== undefined || !catalogExists()) return;
    // It waits for an answer: record now, so the author is not lost to a scan, and ask at the next turn end.
    const waiting = typeof p.last_assistant_message === "string" && Boolean(detectTrailingQuestion(p.last_assistant_message));
    const config = loadConfig();
    const project = squadrantProject(env, config);
    if (config.defaults?.documentTurnCheck === "off" || !project) return;
    const kinds = loadKinds(undefined, { create: false }), session = p.session_id;
    const store = openStore(undefined, { busyMs: 200 });
    try {
      const ctx: Ctx = { store, kinds, roots: allRoots(kinds, Object.keys(config.projects)), by: actor(env, session), now: () => new Date() };
      const key = `turn:${session}`, since = Date.parse(store.getState(key) ?? "") || fs.statSync(p.transcript_path).birthtimeMs;
      let calls: Call[] | undefined;
      const mine = madeBy(() => (calls ??= toolCalls(p.transcript_path as string)), project, since);
      const docs = store.transaction(() => {
        const made = newDocuments(ctx, since, session, mine, { ask: !waiting });
        // Not moved while waiting, so the next check looks at the same stretch again.
        if (!waiting) store.setState(key, new Date().toISOString()); // after recording, so what was recorded now is not new next time
        return made;
      });
      return docs.length && !isChild() ? turnEndText(docs, kinds) : undefined;
    } finally { store.close(); }
  } catch (error) { failed("the documents of a turn were not looked at", error); return; } // fail-open: a session can always stop
}

function turnEndText(docs: (Item & { rel: string })[], kinds: Kinds): string {
  const lines = docs.slice(0, MAX_ASKED).flatMap((d) => {
    const home = `${d.project}/artifacts/${folderOf(kinds, d.kind)}/`;
    return d.inbox ? [`- ${d.rel}: no kind yet`, `  squadrant workspace add ${quote(d.location)} --kind ${guessKind(path.basename(d.location), kinds)?.kind ?? "<kind>"}`]
      : [`- ${d.rel}: a ${d.kind}, but not in ${home}`, `  squadrant workspace move ${quote(d.location)} ${quote(home)} --recent --apply`];
  });
  const list = Object.entries(kinds.kinds).filter(([k]) => k !== "unsorted").map(([k, d]) => `${k} (${d.describe})`);
  return [
    `You made or changed ${docs.length === 1 ? "a document" : `${docs.length} documents`} in the workspace that still need${docs.length === 1 ? "s" : ""} a place. This is asked once.`,
    ...lines, ...(docs.length > MAX_ASKED ? [`- and ${docs.length - MAX_ASKED} more; they wait in the inbox`] : []),
    ...(docs.some((d) => d.inbox) ? [`Kinds: ${list.join(", ")}`, 'None fits? Add --propose-kind <name> --meta why="<one line>" instead of --kind, and tell the user.'] : []),
    "Not yours, or it should stay as it is? Leave it. Then stop; do not repeat your last message.",
  ].join("\n");
}

const START_MAX = 2500;

/** What a project's session should know about saving documents: how to ask for a place, the kinds, the project's features. */
export function sessionStartText(payload: unknown, env: NodeJS.ProcessEnv): string | undefined {
  try {
    if ((payload as { source?: unknown } | null | undefined)?.source === "resume" || !catalogExists()) return; // a resumed session has it already
    requireSqlite(); // throws, so no session is told to use a catalog this Node cannot open
    const config = loadConfig(), project = squadrantProject(env, config);
    if (!project) return;
    const kinds = loadKinds(undefined, { create: false }), features = Object.hasOwn(kinds.features, project) ? kinds.features[project] : [];
    const text = [
      `To save a document, ask for its place and write there: squadrant workspace new --kind <kind> --project ${project} --title "<title>"${features.length ? " [--feature <feature>]" : ""}. The workspace skill has the rest.`,
      "Classify by the one question the document answers, never its topic or file format. Before the work (which option? what and how? in what order?), after it (what was found? what was chosen? does it pass?), from outside, or throwaway? Unsure: leave it unsorted; a wrong kind is worse.",
      `Kinds: ${Object.entries(kinds.kinds).filter(([k]) => k !== "unsorted").map(([k, d]) => `${k} (${d.describe.length > 80 ? d.describe.slice(0, 79) + "…" : d.describe})`).join("; ")}`,
      ...(features.length ? [`Features of ${project}: ${features.join(", ")}`] : []),
    ].join("\n");
    return text.length > START_MAX ? text.slice(0, START_MAX - 1) + "…" : text;
  } catch (error) { failed("a session was not told of the kinds of documents", error); return; } // fail-open
}

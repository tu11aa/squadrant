// PostToolUse(Write) hook: puts a file a session just wrote under the workspace into the catalog (#1268), and tells
// the session when the catalog could not sort it. The file is on disk before this runs, whatever happens here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { shellQuote } from "@squadrant/core";
import { loadConfig } from "@squadrant/shared";
import {
  actor, addItem, allRoots, catalogExists, folderOf, isSkipped, loadKinds, locate, openStore, type Ctx, type Item, type Kinds,
} from "@squadrant/workspace-catalog";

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
    const roots = allRoots(kinds, Object.keys(config.projects));
    const session = typeof p?.session_id === "string" && p.session_id ? p.session_id : undefined;
    const at = locate({ roots }, file);
    if (!at) return quiet || !session ? undefined : tempHint(file, session);
    if (isSkipped(at.rel, at.mode)) return;
    const store = openStore(undefined, { busyMs: BUSY_MS });
    try {
      let created = false;
      const insert: typeof store.insert = (i, by) => { created = true; store.insert(i, by); };
      const ctx: Ctx = { store: { ...store, insert }, kinds, roots, by: actor(env, session), now: () => new Date() };
      const item = addItem(ctx, file, { meta: session ? { session } : {} });
      if (quiet || !created || !item.inbox || inRepository(file, at.root.path) || toldBefore(ctx, item)) return;
      return suggestion(item, locate({ roots }, item.location)?.rel ?? item.location, kinds);
    } finally { store.close(); }
  } catch { /* fail-open: a hook must never disturb the session */ }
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
  fs.writeFileSync(path.join(os.tmpdir(), `squadrant-temp-hint-${session.replace(/[^\w-]/g, "")}`), "", { flag: "wx" }); // there already: throws, so it stays silent
  return 'Files here get deleted. To keep this one, write it to the path from: squadrant workspace new --kind <kind> --project <project> --title "<title>"';
}

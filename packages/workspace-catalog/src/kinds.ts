// kinds.yaml: the closed list of kinds, how long each is kept, and the rules that sort files into them.
// Hand-edited by the operator, so every mistake in it is an error that names the problem; nothing falls back to defaults.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { workspaceRoot, type DocumentRoot } from "@squadrant/shared";

/** delete_days (with then: hide): a second stage, on the delete list, counted from the same start as the first. */
export type Retention = "keep" | { fallback_days: number; closed_days?: number; then: "hide" | "delete"; delete_days?: number };
/** color: a PANEL_CSS variable name ("--f-plans") or a hex colour. icon: a name the page knows. */
export interface GroupDef { label: string; color: string; icon: string; }
export type KindUnit = "file" | "folder" | "file-or-folder";
/** folder: its home is <project>/artifacts/<folder>/; the kind's own name when it states none. unit: what one document of it is. */
export interface KindDef { describe: string; retention: Retention; group?: string; folder?: string; unit?: KindUnit; }
export interface Rule { kind: string; unit: "file" | "folder"; match: string; }
/**
 * from: the outside place it is, for a badge. kind: every file in it is one document of that kind. files: a module's
 * root, only these are documents. skip: a pattern from the path on; what it matches is left out. listed: an outside
 * place (of kinds.yaml or a module), not a project's own folder.
 */
export interface Root { path: string; project: string; from?: string; kind?: string; files?: DocumentRoot["files"]; skip?: string; listed?: true; }
/** features: per project, the names its documents may start with. */
export interface Kinds { groups: Record<string, GroupDef>; kinds: Record<string, KindDef>; features: Record<string, string[]>; rules: Rule[]; roots: Root[]; }
export class KindsError extends Error {}

/** Never walked, never catalogued. */
export const SKIP_NAMES: ReadonlySet<string> = new Set([".catalog", ".git", "node_modules", "__pycache__", ".DS_Store"]);
/** The start of the name of a folder a document is copied into before it is put in its place; never a document. */
export const STAGING = ".filing-";
/** Squadrant's own state directly under a project; the core keeps and cleans these. */
export const CORE_OWNED: ReadonlySet<string> = new Set(["handoff.json", "handoffs", "board.json", "captain-sessions.jsonl", "captain-sessions.jsonl.tmp"]);

export const DEFAULT_KINDS_YAML = `# What the workspace catalog knows about your documents. Yours to edit; squadrant changes it only when you ask, with
# "squadrant workspace kinds --apply" or a new kind or folder rule in the dashboard. Check your own edit with: squadrant workspace scan --dry-run

# How the dashboard groups kinds. color: a dashboard colour name or a hex colour.
groups:
  before: { label: "Before the work", color: "--f-plans", icon: plans }
  after: { label: "After the work", color: "--f-work", icon: work }
  outside: { label: "From outside", color: "--f-records", icon: records }
  throwaway: { label: "Throwaway", color: "--f-short", icon: short }
  tools: { label: "Tools", color: "--f-tools", icon: tools }
  unsorted: { label: "Not sorted", color: "--f-unsorted", icon: unsorted }

# The closed list. retention: keep, or { fallback_days, closed_days (optional), then: hide | delete, delete_days (optional) }.
# closed_days counts from "squadrant workspace close"; delete_days (with then: hide) lists a hidden document later.
# "delete" only puts an item on the list of "squadrant workspace sweep"; you delete.
# A document's home is <project>/artifacts/<folder>/ (the kind's name when no folder is given); it needs no rule.
# unit: what one document is: file, folder, or file-or-folder (a file, or a folder with its pictures and pages).
kinds:
  research: { group: before, folder: research, unit: file-or-folder, describe: "Compares options or explains, to help decide", retention: keep }
  spec: { group: before, folder: specs, unit: file, describe: "What will be built and how", retention: keep }
  proto: { group: before, folder: proto, unit: folder, describe: "UI prototype", retention: keep }
  plan: { group: before, folder: plans, unit: file, describe: "The order of the work", retention: { closed_days: 30, fallback_days: 365, then: hide } }
  brief: { group: before, folder: briefs, unit: file, describe: "Starts a crew or a session", retention: { fallback_days: 90, then: hide } }
  backlog: { group: before, folder: backlog, unit: file, describe: "Backlog, follow-up or issue draft", retention: keep }
  report: { group: after, folder: reports, unit: file-or-folder, describe: "What was done or found; also handoffs", retention: { fallback_days: 90, then: hide } }
  review: { group: after, folder: reviews, unit: file-or-folder, describe: "Does this pass? Reviews and review guides", retention: { fallback_days: 90, then: hide } }
  log: { group: after, folder: logs, unit: file, describe: "Daily log or run log", retention: { fallback_days: 90, then: hide } }
  live-check: { group: after, folder: live-check, unit: folder, describe: "One live-check run: log, review page, videos", retention: { fallback_days: 90, then: hide } }
  decision: { group: after, folder: decisions, unit: file, describe: "What was decided", retention: keep }
  backup: { group: after, folder: backup, unit: file-or-folder, describe: "Bundle, patch or clean-up record kept for recovery", retention: { fallback_days: 90, then: hide, delete_days: 180 } }
  source: { group: outside, folder: sources, unit: file-or-folder, describe: "Came from outside: PDF, export, sheet", retention: keep }
  meeting: { group: outside, folder: meetings, unit: file, describe: "Meeting notes", retention: keep }
  link: { group: outside, describe: "A link worth keeping; it has no file", retention: keep }
  draft: { group: throwaway, folder: drafts, unit: file, describe: "Text to paste elsewhere: PR body, message, ticket", retention: { fallback_days: 90, then: delete } }
  scratch: { group: throwaway, folder: tmp, unit: file, describe: "Throwaway", retention: { fallback_days: 90, then: delete } }
  tool: { group: tools, folder: tools, unit: folder, describe: "A small script or tool", retention: keep }
  unsorted: { group: unsorted, describe: "Not classified yet", retention: keep }   # required, and always keep

# The features of each project: a document whose file name starts with one of them belongs to it; the longest match wins.
#   demo: [orders, order-list, sign-in]
features: {}

# Ordered; the first match wins. Paths are "<project>/<path inside the project>"; * is one name, ** is any depth,
# also ? and {a,b}. unit: folder makes the whole folder one item. A file rule above the "unknown folder" rule
# opens the folders it reaches into. The rules below read older folder names; the homes above need none.
rules:
  - { kind: brief, match: "*/briefs/**" }
  - { kind: research, unit: folder, match: "*/artifacts/architecture/*" }
  - { kind: research, match: "*/artifacts/architecture/*" }
  - { kind: log, match: "*/artifacts/{daily-logs,standups}/**" }
  - { kind: review, unit: folder, match: "*/artifacts/{reviews,review-guides}/*" }   # a review with its screenshots
  - { kind: review, match: "*/artifacts/{reviews,review-guides}/**" }
  - { kind: report, unit: folder, match: "*/artifacts/crew-reports/*" }
  - { kind: report, match: "*/artifacts/{crew-reports,side-handoffs}/**" }
  - { kind: report, match: "*/{reports,side-handoffs}/**" }
  - { kind: decision, match: "*/artifacts/decision-log.md" }
  - { kind: backlog, match: "*/artifacts/backlog.md" }
  - { kind: backlog, match: "*/artifacts/{follow-ups,squadrant-issues}/**" }
  - { kind: meeting, match: "*/artifacts/refs/meetings/**" }
  - { kind: source, unit: folder, match: "*/artifacts/{refs,teams}/*" }
  - { kind: source, match: "*/artifacts/{refs,teams}/*" }
  - { kind: backup, unit: folder, match: "*/artifacts/{archive,patches}/*" }
  - { kind: backup, match: "*/artifacts/{archive,patches}/*" }
  - { kind: tool, unit: folder, match: "*/tools/*" }
  - { kind: unsorted, unit: folder, match: "*/*/*/*" }   # an unknown folder is one item, not a thousand
  - { kind: unsorted, match: "**" }

# Folders outside the workspace, shown where they are; squadrant never moves or deletes anything in them. from: the badge
# the page shows. kind: every file in it is one document of that kind; without it the rules above decide. skip: a
# pattern for folders or files in it that are no documents. Modules (the planner) declare their own folders.
#   - { path: "~/notes", from: notes, project: demo, kind: source, skip: "**/drafts" }
roots: []
`;

export const kindsFile = () => path.join(workspaceRoot(), "kinds.yaml");

/** Writes the defaults when the file is missing, unless create is false (then they are only used). */
export function loadKinds(file: string = kindsFile(), o: { create?: boolean } = {}): Kinds {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    text = DEFAULT_KINDS_YAML;
    if (o.create !== false) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        fs.writeFileSync(file, text, { flag: "wx" });
      } catch (w) {
        if ((w as NodeJS.ErrnoException).code !== "EEXIST") throw w;
        text = fs.readFileSync(file, "utf8");
      }
    }
  }
  return parseKinds(text, file);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

export function parseKinds(text: string, file: string): Kinds {
  const fail = (msg: string): never => { throw new KindsError(`${file}: ${msg}`); };
  const only = (o: Obj, keys: string[], where: string) => {
    for (const k of Object.keys(o)) if (!keys.includes(k)) fail(`${where}: unknown key "${k}" (expected ${keys.join(", ")})`);
  };
  const str = (v: unknown, where: string): string => (typeof v === "string" && v ? v : fail(`${where} must be text`));
  const map = (v: unknown, where: string): Obj => (v == null ? {} : isObj(v) ? v : fail(`${where} must be a map`));
  const seq = (v: unknown, where: string): Obj[] => (v == null ? [] : Array.isArray(v) && v.every(isObj) ? v : fail(`${where} must be a list of maps`));

  let doc: unknown;
  try {
    doc = yaml.load(text);
  } catch (e) {
    return fail((e as Error).message);
  }
  if (!isObj(doc)) return fail("must be a map with kinds, rules and roots");
  only(doc, ["groups", "kinds", "features", "rules", "roots"], "top level");

  const groups: Record<string, GroupDef> = {};
  for (const [name, g] of Object.entries(map(doc.groups, "groups"))) {
    const at = `group "${name}"`;
    if (!NAME.test(name)) fail(`${at}: use lowercase letters, digits, - and _`);
    if (!isObj(g)) return fail(`${at} must be a map`);
    only(g, ["label", "color", "icon"], at);
    const color = str(g.color, `${at}: color`);
    if (!/^(--[a-z0-9-]+|#[0-9a-fA-F]{3,8})$/.test(color)) fail(`${at}: color must be a name like --f-plans or a hex colour`);
    groups[name] = { label: str(g.label, `${at}: label`), color, icon: str(g.icon, `${at}: icon`) };
  }

  const kinds: Record<string, KindDef> = {};
  for (const [name, k] of Object.entries(map(doc.kinds, "kinds"))) {
    const at = `kind "${name}"`;
    if (!NAME.test(name)) fail(`${at}: use lowercase letters, digits, - and _`);
    if (!isObj(k)) return fail(`${at} must be a map`);
    only(k, ["describe", "retention", "group", "folder", "unit"], at);
    const group = k.group == null ? undefined : str(k.group, `${at}: group`);
    if (group !== undefined && !Object.hasOwn(groups, group)) fail(`${at}: group "${group}" is not in groups`);
    const folder = k.folder == null ? undefined : str(k.folder, `${at}: folder`);
    if (folder !== undefined && !NAME.test(folder)) fail(`${at}: folder is one folder name: lowercase letters, digits, - and _`);
    const unit = k.unit ?? undefined;
    if (unit !== undefined && unit !== "file" && unit !== "folder" && unit !== "file-or-folder") return fail(`${at}: unit must be file, folder or file-or-folder`);
    kinds[name] = { describe: str(k.describe, `${at}: describe`), retention: retention(k.retention, at), ...(group ? { group } : {}), ...(folder ? { folder } : {}), ...(unit ? { unit } : {}) };
  }
  const homes = new Map<string, string>();
  for (const [name, { folder = name }] of Object.entries(kinds)) {
    if (homes.has(folder)) fail(`kinds "${homes.get(folder)}" and "${name}" both have the folder "${folder}"`);
    homes.set(folder, name);
  }

  const features: Record<string, string[]> = {};
  for (const [project, list] of Object.entries(map(doc.features, "features"))) {
    if (!Array.isArray(list) || !list.every((f) => typeof f === "string" && NAME.test(f))) return fail(`features of "${project}" must be a list of names: lowercase letters, digits, - and _`);
    features[project] = list;
  }
  if (!Object.hasOwn(kinds, "unsorted")) fail('kinds must contain "unsorted"');
  if (kinds.unsorted.retention !== "keep") fail('kind "unsorted": retention must be keep; it holds documents nobody has looked at yet');

  function retention(r: unknown, at: string): Retention {
    if (r === "keep") return "keep";
    if (!isObj(r)) return fail(`${at}: retention must be keep or { fallback_days, closed_days, then, delete_days }`);
    only(r, ["fallback_days", "closed_days", "then", "delete_days"], `${at}: retention`);
    const days = (v: unknown, n: string): number => (typeof v === "number" && v > 0 && Number.isFinite(v) ? v : fail(`${at}: retention needs ${n}, a number of days above 0`));
    if (r.then !== "hide" && r.then !== "delete") return fail(`${at}: retention needs then: hide or delete`);
    const out: Exclude<Retention, "keep"> = { fallback_days: days(r.fallback_days, "fallback_days"), ...(r.closed_days == null ? {} : { closed_days: days(r.closed_days, "closed_days") }), then: r.then };
    if (r.delete_days != null) {
      out.delete_days = days(r.delete_days, "delete_days");
      if (out.then !== "hide") fail(`${at}: retention takes delete_days only with then: hide`);
      if (out.delete_days <= Math.max(out.fallback_days, out.closed_days ?? 0)) fail(`${at}: retention needs delete_days above fallback_days and closed_days`);
    }
    return out;
  }

  const rules = seq(doc.rules, "rules").map((r, i): Rule => {
    const at = `rule ${i + 1}`;
    only(r, ["kind", "unit", "match"], at);
    const kind = str(r.kind, `${at}: kind`);
    if (!Object.hasOwn(kinds, kind)) fail(`${at}: kind "${kind}" is not in kinds`);
    const unit = r.unit ?? "file";
    if (unit !== "file" && unit !== "folder") return fail(`${at}: unit must be file or folder`);
    return { kind, unit, match: str(r.match, `${at}: match`) };
  });

  const roots = seq(doc.roots, "roots").map((r, i): Root => {
    const at = `root ${i + 1}`;
    only(r, ["path", "project", "from", "kind", "skip"], at);
    const p = str(r.path, `${at}: path`).replace(/^~(?=\/|$)/, os.homedir());
    if (!path.isAbsolute(p)) fail(`${at}: path must be absolute or start with ~`);
    const from = r.from == null ? undefined : str(r.from, `${at}: from`), kind = r.kind == null ? undefined : str(r.kind, `${at}: kind`);
    if (kind !== undefined && !Object.hasOwn(kinds, kind)) fail(`${at}: kind "${kind}" is not in kinds`);
    const skip = r.skip == null ? undefined : str(r.skip, `${at}: skip`);
    return { path: path.resolve(p), project: str(r.project ?? from, `${at}: project (or from)`), ...(from ? { from } : {}), ...(kind ? { kind } : {}), ...(skip ? { skip } : {}), listed: true };
  });

  return { groups, kinds, features, rules, roots };
}

export function keptText(r: Retention): string {
  if (r === "keep") return "Kept; a new version can replace it";
  const what = r.then === "hide" ? "Hidden from search" : "Goes on the delete list";
  const first = r.closed_days === undefined ? `${what} after ${r.fallback_days} days` : `${what} ${r.closed_days} days after the work closes (${r.fallback_days} if it never closes)`;
  return r.delete_days === undefined ? first : `${first}; on the delete list at ${r.delete_days} days`;
}

export interface Difference { label: string; entries: { name: string; detail: string }[] }

/**
 * What the default kinds have that the file lacks or has differently: kinds, their retention and group, and groups.
 * squadrant takes none of it over by itself: the operator does, in the Documents tab's settings or in a tidy. What the
 * file adds, and colours and icons, are the operator's own.
 */
export function behindDefaults(mine: Kinds): Difference[] {
  const def = parseKinds(DEFAULT_KINDS_YAML, "default kinds");
  const out: Difference[] = ["Missing groups", "Groups named differently", "Missing kinds", "Kept differently", "In another group"].map((label) => ({ label, entries: [] }));
  const [noGroup, renamed, noKind, kept, moved] = out;
  const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);
  const label = (from: Kinds, id?: string) => (id === undefined ? "none" : own(from.groups, id)?.label ?? id);
  for (const [name, g] of Object.entries(def.groups)) {
    const has = own(mine.groups, name);
    if (!has) noGroup.entries.push({ name, detail: g.label });
    else if (has.label !== g.label) renamed.entries.push({ name, detail: `default: ${g.label}. Yours: ${has.label}` });
  }
  const homes = new Set(Object.keys(mine.kinds).map((k) => folderOf(mine, k)));
  for (const [name, d] of Object.entries(def.kinds)) {
    const has = own(mine.kinds, name);
    if (!has) {
      if (homes.has(folderOf(def, name))) continue; // it is there under a name of the operator's
      noKind.entries.push({ name, detail: `${d.describe}. ${keptText(d.retention)}` });
      continue;
    }
    if (keptText(has.retention) !== keptText(d.retention)) kept.entries.push({ name, detail: `default: ${keptText(d.retention)}. Yours: ${keptText(has.retention)}` });
    if (has.group !== d.group) moved.entries.push({ name, detail: `default: ${label(def, d.group)}. Yours: ${label(mine, has.group)}` });
  }
  return out.filter((d) => d.entries.length);
}

/** The same in one line, names only; null when the file lacks nothing. */
export function behindLine(mine: Kinds): string | null {
  const parts = behindDefaults(mine).map((d) => `${d.label.toLowerCase()}: ${d.entries.map((e) => e.name).join(", ")}`);
  return parts.length ? `kinds.yaml is behind the default kinds — ${parts.join("; ")}. Nothing changes by itself: take them over in the Documents tab under Settings, or ask for a workspace-tidy.` : null;
}

/** The group of a kind; "Not sorted" for a kind that names none or is no longer in the file. */
export function groupOf(kinds: Kinds, kind: string): GroupDef & { id: string } {
  const id = (Object.hasOwn(kinds.kinds, kind) && kinds.kinds[kind].group) || "unsorted";
  return { id, ...(kinds.groups[id] ?? { label: "Not sorted", color: "--f-unsorted", icon: "unsorted" }) };
}

/** declared: what modules declare; a kinds.yaml root at the same path wins, it is the operator's. */
export function allRoots(kinds: Kinds, projects: string[], declared: DocumentRoot[] = []): Root[] {
  const taken = new Set(kinds.roots.map((r) => r.path));
  return [...projects.map((project) => ({ path: path.join(workspaceRoot(), project), project })), ...kinds.roots,
    ...declared.filter((r) => !taken.has(r.path)).map((r): Root => ({ ...r, listed: true }))];
}

/** Does this outside root leave the path (from the root on) out? */
export function leftOut(root: Root, sub: string, isDir: boolean): boolean {
  const segs = sub.split("/");
  if (root.skip && segs.some((_, n) => glob(root.skip!).test(segs.slice(0, n + 1).join("/")))) return true;
  return !isDir && !!root.files && !root.files.some((f) => glob(f.match).test(sub));
}

/** What one document of this kind is. A kind that does not say is read from its rules. */
export function unitOf(kinds: Kinds, kind: string): KindUnit {
  const stated = kinds.kinds[kind]?.unit;
  if (stated) return stated;
  const has = (unit: string) => kinds.rules.some((r) => r.kind === kind && r.unit === unit);
  return !has("folder") ? "file" : has("file") ? "file-or-folder" : "folder";
}

/** May a folder be one document of this kind? */
export const isFolderKind = (kinds: Kinds, kind: string) => unitOf(kinds, kind) !== "file";

/** The folder of a kind inside <project>/artifacts/. */
export const folderOf = (kinds: Kinds, kind: string) => kinds.kinds[kind]?.folder ?? kind;

/** The feature a file or folder name starts with, after a date if it has one. */
export function featureOf(kinds: Kinds, project: string, name: string): string | null {
  const n = name.replace(/^\d{4}-\d{2}-\d{2}[-_ ]*/, "").toLowerCase();
  const known = Object.hasOwn(kinds.features, project) ? kinds.features[project] : [];
  return known.filter((f) => n.startsWith(f) && !/^[\p{L}\p{N}]/u.test(n.slice(f.length))).sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * What a path is. `rel` = "<project>/<path inside the root>". null for a directory that is no item itself: walk into it.
 */
export function classify(rel: string, isDir: boolean, kinds: Kinds, root?: Root): { kind: string; unit: "file" | "folder"; inbox: boolean } | null {
  const hit = root?.files ? inDeclared(rel, isDir, kinds, root.files) : root?.kind ? inRoot(rel, isDir, kinds, root.kind) : decide(rel, isDir, kinds);
  return hit && { kind: hit.kind, unit: isDir ? "folder" : "file", inbox: hit.kind === "unsorted" };
}

/** In a module's root every document is a file it names; a kind the operator's file lacks waits to be sorted. */
function inDeclared(rel: string, isDir: boolean, kinds: Kinds, files: DocumentRoot["files"]) {
  const sub = rel.slice(rel.indexOf("/") + 1), kind = isDir ? undefined : files.find((f) => glob(f.match).test(sub))?.kind;
  return kind === undefined ? null : { kind: Object.hasOwn(kinds.kinds, kind) ? kind : "unsorted" };
}

/** In a root that names its kind the rules say nothing: each file is one document, or each top folder for a folder kind. */
const inRoot = (rel: string, isDir: boolean, kinds: Kinds, kind: string) =>
  (!isDir || (unitOf(kinds, kind) === "folder" && rel.split("/").length === 2) ? { kind } : null);

/** `rule` = the index of the rule that decided; undefined for a kind's home folder and for no rule at all. */
export function decide(rel: string, isDir: boolean, kinds: Kinds): { kind: string; rule?: number } | null {
  const hit = (kind: string, rule?: number) => ({ kind, rule });
  const segs = rel.split("/");
  /** What it is in a kind's folder `depth` names deep; undefined when it is not in there. */
  const home = (kind: string, depth: number) => (!isDir ? (segs.length > depth ? hit(kind) : undefined)
    : segs.length === depth + 1 && isFolderKind(kinds, kind) ? hit(kind) : null);
  const old = segs.length > 1 && Object.hasOwn(kinds.kinds, segs[1]) ? home(segs[1], 2) : undefined;
  if (old !== undefined) return old;
  // A rule for a place inside artifacts/<folder>/ wins over that home; the "unsorted" ones, which catch the rest, do not.
  const mine = segs[1] === "artifacts" && segs.length > 2 ? Object.keys(kinds.kinds).find((k) => folderOf(kinds, k) === segs[2]) : undefined;
  const atHome = mine === undefined ? undefined : home(mine, 3);
  for (const [n, r] of kinds.rules.entries()) {
    if (r.kind === "unsorted" && atHome !== undefined) return atHome;
    if (!isDir) {
      if (r.unit === "file" && glob(r.match).test(rel)) return hit(r.kind, n);
    } else if (r.unit === "folder") {
      if (glob(r.match).test(rel)) return hit(r.kind, n);
    } else if (reachesInto(r.match, segs)) {
      return null;
    }
  }
  return atHome !== undefined ? atHome : isDir ? null : hit("unsorted");
}

/** Could a file below this directory match the pattern? A bare "**" catch-all says nothing about the directory. */
function reachesInto(match: string, dir: string[]): boolean {
  const alt = /\{([^{}]*\/[^{}]*)\}/.exec(match); // {a,b/c}: each alternative has its own depth
  if (alt) return alt[1].split(",").some((a) => reachesInto(match.replace(alt[0], () => a), dir));
  const pat = match.split("/");
  if (pat[0] === "**") return false;
  for (let i = 0; i < dir.length; i++) {
    if (pat[i] === "**") return true;
    if (pat[i] === undefined || !glob(pat[i]).test(dir[i])) return false;
  }
  return pat.length > dir.length;
}

// Own matcher instead of path.matchesGlob: that one skips dot files, warns as experimental on Node 22 and recompiles per call.
const compiled = new Map<string, RegExp>();
function glob(pattern: string): RegExp {
  let re = compiled.get(pattern);
  if (!re) {
    let depth = 0;
    const body = pattern.replace(/\*\*\/|\*\*|\*|\?|[{},]|[^*?{},]+/g, (t) => {
      if (t === "**/") return "(?:.+/)?";
      if (t === "**") return ".+";
      if (t === "*") return "[^/]*";
      if (t === "?") return "[^/]";
      if (t === "{") { depth++; return "(?:"; }
      if (t === "}" && depth > 0) { depth--; return ")"; }
      if (t === "," && depth > 0) return "|";
      return t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }) + ")".repeat(depth);
    compiled.set(pattern, re = new RegExp(`^${body}$`, "s"));
  }
  return re;
}

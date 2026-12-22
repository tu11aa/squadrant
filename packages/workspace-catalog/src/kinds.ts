// kinds.yaml: the closed list of kinds, how long each is kept, and the rules that sort files into them.
// Hand-edited by the operator, so every mistake in it is an error that names the problem; nothing falls back to defaults.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { workspaceRoot } from "@squadrant/shared";

export type Retention = "keep" | { fallback_days: number; closed_days?: number; then: "hide" | "delete" };
/** color: a PANEL_CSS variable name ("--f-plans") or a hex colour. icon: a name the page knows. */
export interface GroupDef { label: string; color: string; icon: string; }
export interface KindDef { describe: string; retention: Retention; group?: string; }
export interface Rule { kind: string; unit: "file" | "folder"; match: string; }
export interface Root { path: string; project: string; }
export interface Kinds { groups: Record<string, GroupDef>; kinds: Record<string, KindDef>; rules: Rule[]; roots: Root[]; }
export class KindsError extends Error {}

/** Never walked, never catalogued. */
export const SKIP_NAMES: ReadonlySet<string> = new Set([".catalog", ".git", "node_modules", "__pycache__", ".DS_Store"]);
/** Squadrant's own state directly under a project; the core keeps and cleans these. */
export const CORE_OWNED: ReadonlySet<string> = new Set(["handoff.json", "handoffs", "inbox", "board.json", "captain-sessions.jsonl", "captain-sessions.jsonl.tmp"]);

export const DEFAULT_KINDS_YAML = `# What the workspace catalog knows about your documents. Yours to edit; squadrant changes it only when you ask, with
# "squadrant workspace kinds --apply" or a new kind or folder rule in the dashboard. Check your own edit with: squadrant workspace scan --dry-run

# How the dashboard groups kinds. color: a dashboard colour name or a hex colour.
groups:
  plans: { label: "Plans and designs", color: "--f-plans", icon: plans }
  work: { label: "Work output", color: "--f-work", icon: work }
  records: { label: "Records", color: "--f-records", icon: records }
  short: { label: "Short-lived", color: "--f-short", icon: short }
  tools: { label: "Tools", color: "--f-tools", icon: tools }
  unsorted: { label: "Not sorted", color: "--f-unsorted", icon: unsorted }

# The closed list. retention: keep, or { fallback_days, closed_days (optional), then: hide | delete }.
# "delete" only puts an item on the list of "squadrant workspace sweep"; you delete.
kinds:
  spec: { group: plans, describe: "Design, spec or plan", retention: keep }
  research: { group: plans, describe: "Research notes and findings", retention: keep }
  proto: { group: plans, describe: "UI prototype folder", retention: keep }
  report: { group: work, describe: "Crew report, fix report, review or side-session record", retention: { fallback_days: 90, then: hide } }
  log: { group: work, describe: "Daily log or run log", retention: { fallback_days: 90, then: hide } }
  brief: { group: work, describe: "Brief that starts a crew or a session", retention: { closed_days: 30, fallback_days: 60, then: delete } }
  meeting: { group: records, describe: "Meeting notes", retention: keep }
  source: { group: records, describe: "Material from outside: PDF, export, sheet", retention: keep }
  link: { group: records, describe: "A link worth keeping", retention: keep }
  decision: { group: records, describe: "Decision log or record of a decision", retention: keep }
  backlog: { group: work, describe: "Backlog, follow-up or issue draft", retention: keep }
  backup: { group: records, describe: "Bundle, patch or clean-up record kept for recovery", retention: keep }
  evidence: { group: short, describe: "Screenshots and raw output, not needed for long", retention: { closed_days: 14, fallback_days: 30, then: delete } }
  scratch: { group: short, describe: "Throwaway notes", retention: { fallback_days: 7, then: delete } }
  tool: { group: tools, describe: "A small script or tool", retention: keep }
  unsorted: { group: unsorted, describe: "Not classified yet", retention: keep }   # required, and always keep

# Ordered; the first match wins. Paths are "<project>/<path inside the project>"; * is one name, ** is any depth,
# also ? and {a,b}. unit: folder makes the whole folder one item. A file rule above the "unknown folder" rule
# opens the folders it reaches into. A file under <project>/<kind>/ needs no rule.
rules:
  - { kind: proto, unit: folder, match: "*/artifacts/proto/*" }
  - { kind: brief, match: "*/artifacts/briefs/**" }
  - { kind: brief, match: "*/briefs/**" }
  - { kind: spec, match: "*/artifacts/specs/**" }
  - { kind: spec, match: "*/artifacts/plans/**" }
  - { kind: research, unit: folder, match: "*/artifacts/research/*" }
  - { kind: research, match: "*/artifacts/research/*" }
  - { kind: research, unit: folder, match: "*/artifacts/architecture/*" }
  - { kind: log, match: "*/artifacts/daily-logs/**" }
  - { kind: log, match: "*/artifacts/standups/**" }
  - { kind: report, unit: folder, match: "*/artifacts/{reports,crew-reports,reviews,review-guides,live-check}/*" }   # a report with its screenshots
  - { kind: report, match: "*/artifacts/reports/*" }
  - { kind: report, match: "*/artifacts/crew-reports/**" }
  - { kind: report, match: "*/artifacts/review-guides/**" }
  - { kind: report, match: "*/artifacts/reviews/**" }
  - { kind: report, match: "*/reports/**" }
  - { kind: report, match: "*/side-handoffs/**" }
  - { kind: evidence, unit: folder, match: "*/evidence/*" }   # one folder of pictures is one item
  - { kind: decision, match: "*/artifacts/decision-log.md" }
  - { kind: decision, match: "*/artifacts/decisions/**" }
  - { kind: backlog, match: "*/artifacts/backlog.md" }
  - { kind: backlog, match: "*/artifacts/{backlog,follow-ups}/**" }
  - { kind: backup, unit: folder, match: "*/artifacts/{backup,archive,patches}/*" }
  - { kind: backup, match: "*/artifacts/{backup,archive,patches}/*" }
  - { kind: tool, unit: folder, match: "*/tools/*" }
  - { kind: scratch, match: "*/artifacts/tmp/**" }
  - { kind: unsorted, unit: folder, match: "*/*/*/*" }   # an unknown folder is one item, not a thousand
  - { kind: unsorted, match: "**" }

# Folders outside the workspace root, catalogued in place and never deleted by sweep:
#   - { path: "~/notes", project: demo }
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
  only(doc, ["groups", "kinds", "rules", "roots"], "top level");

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
    only(k, ["describe", "retention", "group"], at);
    const group = k.group == null ? undefined : str(k.group, `${at}: group`);
    if (group !== undefined && !Object.hasOwn(groups, group)) fail(`${at}: group "${group}" is not in groups`);
    kinds[name] = { describe: str(k.describe, `${at}: describe`), retention: retention(k.retention, at), ...(group ? { group } : {}) };
  }
  if (!Object.hasOwn(kinds, "unsorted")) fail('kinds must contain "unsorted"');
  if (kinds.unsorted.retention !== "keep") fail('kind "unsorted": retention must be keep; it holds documents nobody has looked at yet');

  function retention(r: unknown, at: string): Retention {
    if (r === "keep") return "keep";
    if (!isObj(r)) return fail(`${at}: retention must be keep or { fallback_days, closed_days, then }`);
    only(r, ["fallback_days", "closed_days", "then"], `${at}: retention`);
    const days = (v: unknown, n: string): number => (typeof v === "number" && v > 0 && Number.isFinite(v) ? v : fail(`${at}: retention needs ${n}, a number of days above 0`));
    if (r.then !== "hide" && r.then !== "delete") return fail(`${at}: retention needs then: hide or delete`);
    return { fallback_days: days(r.fallback_days, "fallback_days"), ...(r.closed_days == null ? {} : { closed_days: days(r.closed_days, "closed_days") }), then: r.then };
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
    only(r, ["path", "project"], at);
    const p = str(r.path, `${at}: path`).replace(/^~(?=\/|$)/, os.homedir());
    if (!path.isAbsolute(p)) fail(`${at}: path must be absolute or start with ~`);
    return { path: path.resolve(p), project: str(r.project, `${at}: project`) };
  });

  return { groups, kinds, rules, roots };
}

/** The group of a kind; "Not sorted" for a kind that names none or is no longer in the file. */
export function groupOf(kinds: Kinds, kind: string): GroupDef & { id: string } {
  const id = (Object.hasOwn(kinds.kinds, kind) && kinds.kinds[kind].group) || "unsorted";
  return { id, ...(kinds.groups[id] ?? { label: "Not sorted", color: "--f-unsorted", icon: "unsorted" }) };
}

export function allRoots(kinds: Kinds, projects: string[]): Root[] {
  return [...projects.map((project) => ({ path: path.join(workspaceRoot(), project), project })), ...kinds.roots];
}

/** Kinds whose items are folders: some folder rule sorts into them. */
export const isFolderKind = (kinds: Kinds, kind: string) => kinds.rules.some((r) => r.kind === kind && r.unit === "folder");

/**
 * What a path is. `rel` = "<project>/<path inside the root>". null for a directory that is no item itself: walk into it.
 */
export function classify(rel: string, isDir: boolean, kinds: Kinds): { kind: string; unit: "file" | "folder"; inbox: boolean } | null {
  const hit = decide(rel, isDir, kinds);
  return hit && { kind: hit.kind, unit: isDir ? "folder" : "file", inbox: hit.kind === "unsorted" };
}

/** `rule` = the index of the rule that decided; undefined for the home folder <project>/<kind>/ and for no rule at all. */
export function decide(rel: string, isDir: boolean, kinds: Kinds): { kind: string; rule?: number } | null {
  const hit = (kind: string, rule?: number) => ({ kind, rule });
  const segs = rel.split("/");
  if (segs.length > 1 && Object.hasOwn(kinds.kinds, segs[1]) && (isDir || segs.length > 2)) {
    if (!isDir) return hit(segs[1]);
    return segs.length === 3 && isFolderKind(kinds, segs[1]) ? hit(segs[1]) : null;
  }
  for (const [n, r] of kinds.rules.entries()) {
    if (!isDir) {
      if (r.unit === "file" && glob(r.match).test(rel)) return hit(r.kind, n);
    } else if (r.unit === "folder") {
      if (glob(r.match).test(rel)) return hit(r.kind, n);
    } else if (reachesInto(r.match, segs)) {
      return null;
    }
  }
  return isDir ? null : hit("unsorted");
}

/** Could a file below this directory match the pattern? A bare "**" catch-all says nothing about the directory. */
function reachesInto(match: string, dir: string[]): boolean {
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

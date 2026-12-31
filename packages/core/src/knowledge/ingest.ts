// packages/core/src/knowledge/ingest.ts — detect → convert → section plan (rules spec §4 steps 1-3, #897).
// Everything mechanical lives here; the LLM extraction step is the `knowledge-extract` skill.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { KnowledgeSourceEntry } from "@squadrant/shared";
import { reportDamaged } from "@squadrant/shared";

const execFileAsync = promisify(execFile);

export const CONVERTED_DIR = ".converted";
export const DEFAULT_MAX_SECTIONS_PER_PASS = 40;
/** Rough chars-per-token for the first-ingest estimate. */
export const CHARS_PER_TOKEN = 4;
export const PASS_THROUGH = new Set([".md", ".markdown", ".txt"]);
const SECTION_TARGET_CHARS = 4000;

/** Converter seam: source file → markdown text. Default shells out to markitdown. */
export type Converter = (file: string) => Promise<string>;

export const markitdownConverter: Converter = async (file) => {
  const { stdout } = await execFileAsync("markitdown", [file], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
};

export interface SourceStamp { sha: string; size: number; mtimeMs: number }
export interface SourceState extends SourceStamp {
  ref: string;
  /** Sections already handed to the extractor; a source is clean when cursor >= section count. */
  cursor: number;
  sections: number;
  /** Set once a pass has completed it; cleared when the file changes. */
  priority?: string;
}

export interface SectionSpan { index: number; start: number; end: number; heading?: string }

export interface PlanSource {
  ref: string;
  file: string;
  converted: string;
  sha: string;
  priority: string;
  domain?: string;
  sensitivity?: "local-only";
  sections: SectionSpan[];
  /** Total sections of this source, including ones carried to a later pass. */
  totalSections: number;
}
export interface IngestPlan {
  sources: PlanSource[];
  /** Sources not processed this pass, with the reason. */
  skipped: { ref: string; reason: string }[];
  failed: { ref: string; error: string }[];
  /** Sections held back by maxSectionsPerPass; the next pass picks them up. */
  carriedSections: number;
  sectionCount: number;
  estimatedTokens: number;
  /** Compact index of live rules the extractor may reuse ids from (id + statement). */
  existing: { id: string; domain: string; statement: string }[];
}

const expandHome = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);

/** How a source is named in rule `sources[].ref`: relative to the KB, else `~/…`, else absolute. */
export function refFor(kbRoot: string, file: string): string {
  const rel = path.relative(kbRoot, file);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  const home = os.homedir();
  return file.startsWith(home + path.sep) ? `~/${path.relative(home, file).split(path.sep).join("/")}` : file;
}

const cacheKey = (ref: string) =>
  `${ref.replace(/[^A-Za-z0-9._-]+/g, "_")}.${crypto.createHash("sha1").update(ref).digest("hex").slice(0, 6)}`;
export const convertedFile = (kbRoot: string, ref: string) => path.join(kbRoot, CONVERTED_DIR, `${cacheKey(ref)}.md`);
const stampFile = (kbRoot: string, ref: string) => path.join(kbRoot, CONVERTED_DIR, `${cacheKey(ref)}.sha`);

export function readState(kbRoot: string, ref: string): SourceState | null {
  try { return JSON.parse(fs.readFileSync(stampFile(kbRoot, ref), "utf8")) as SourceState; } catch (e) { reportDamaged("knowledge", stampFile(kbRoot, ref), e); return null; }
}
function writeState(kbRoot: string, st: SourceState): void {
  fs.mkdirSync(path.join(kbRoot, CONVERTED_DIR), { recursive: true });
  fs.writeFileSync(stampFile(kbRoot, st.ref), JSON.stringify(st) + "\n");
}

/** `*` (no slash), `**` (any depth), `?`. Enough for sources.yaml; anchors are never parsed with it. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") { re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*"; i += glob[i + 2] === "/" ? 2 : 1; }
      else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === ".git" || ent.name === CONVERTED_DIR || ent.name === "node_modules") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

/** Never a rule source, so a glob never expands to them: dotfiles (`.DS_Store`) and font files. */
const JUNK_EXTS = new Set([".ttf", ".otf", ".woff", ".woff2"]);
const isJunkSource = (file: string): boolean =>
  path.basename(file).startsWith(".") || JUNK_EXTS.has(path.extname(file).toLowerCase());

/** Expand one sources.yaml entry to concrete files (a glob becomes one tracked entry per file), minus its `exclude` globs. */
export function expandSource(kbRoot: string, entry: KnowledgeSourceEntry): string[] {
  const posix = (f: string) => f.split(path.sep).join("/");
  const excludes = (entry.exclude ?? []).map((g) => globToRegExp(posix(path.resolve(kbRoot, expandHome(g)))));
  const kept = (f: string) => !excludes.some((re) => re.test(posix(f)));
  const abs = path.resolve(kbRoot, expandHome(entry.path));
  if (!/[*?]/.test(entry.path)) return fs.existsSync(abs) && fs.statSync(abs).isFile() && kept(abs) ? [abs] : [];
  const base = abs.split(/[*?]/)[0];
  const root = base.endsWith(path.sep) ? base : path.dirname(base);
  const re = globToRegExp(posix(abs));
  return walkFiles(root).filter((f) => re.test(posix(f)) && !isJunkSource(f) && kept(f)).sort();
}

/** Files a rule ref may name, in lookup order: as written (`~/`, absolute, else KB-relative), then a relative ref under
 *  every ancestor of a declared source path (legacy refs like `kb/extracted/x.md` were written relative to `~/saitex`). */
export function refCandidates(kbRoot: string, sources: KnowledgeSourceEntry[], ref: string): string[] {
  const asIs = path.resolve(kbRoot, expandHome(ref));
  if (path.isAbsolute(expandHome(ref))) return [asIs];
  const bases = new Set<string>([kbRoot]);
  for (const s of sources) {
    let d = path.resolve(kbRoot, expandHome(s.path.split(/[*?[{]/)[0]));
    for (let i = 0; i < 6 && d !== path.dirname(d); i++) { d = path.dirname(d); bases.add(d); }
  }
  return [...new Set([asIs, ...[...bases].map((b) => path.join(b, ref))])];
}

const isFile = (f: string) => fs.existsSync(f) && fs.statSync(f).isFile();
/** The ref's file on this machine, if it exists. */
export const resolveSourceRef = (kbRoot: string, sources: KnowledgeSourceEntry[], ref: string): string | undefined =>
  refCandidates(kbRoot, sources, ref).find(isFile);

const entryCovers = (kbRoot: string, entry: KnowledgeSourceEntry, file: string): boolean => {
  const abs = path.resolve(kbRoot, expandHome(entry.path));
  return /[*?]/.test(entry.path) ? globToRegExp(abs.split(path.sep).join("/")).test(file.split(path.sep).join("/")) : abs === file;
};

/** The one file a ref names: the first candidate that exists; once the files are gone, the first one a declared source covers; else the ref as written. */
export function refPath(kbRoot: string, sources: KnowledgeSourceEntry[], ref: string): string {
  const cands = refCandidates(kbRoot, sources, ref);
  return cands.find(isFile) ?? cands.find((f) => sources.some((e) => entryCovers(kbRoot, e, f))) ?? cands[0];
}

/** Ref identity: maps a ref to the form ingest writes for its file, so `kb/extracted/x.md` and `~/saitex/kb/extracted/x.md` compare equal. Memoized per call site. */
export function refCanon(kbRoot: string, sources: KnowledgeSourceEntry[]): (ref: string) => string {
  const memo = new Map<string, string>();
  return (ref) => {
    let c = memo.get(ref);
    if (c === undefined) { c = refFor(kbRoot, refPath(kbRoot, sources, ref)); memo.set(ref, c); }
    return c;
  };
}

/** Does a sources.yaml entry cover this rule source ref? Works after the files are gone (the glob is matched, not expanded). */
export const sourceCovers = (kbRoot: string, sources: KnowledgeSourceEntry[], entry: KnowledgeSourceEntry, ref: string): boolean =>
  entryCovers(kbRoot, entry, refPath(kbRoot, sources, ref));

/** Is this ref under a `review: required` entry? Decided by the entry's path, so a renamed or deleted file stays gated. */
export const isGatedRef = (kbRoot: string, sources: KnowledgeSourceEntry[], ref: string): boolean =>
  sources.some((e) => e.review === "required" && sourceCovers(kbRoot, sources, e, ref));

const sha256 = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** mtime+size first; the sha is computed only when one of them differs (spec §4 step 1). */
export function detectChange(kbRoot: string, file: string): { ref: string; changed: boolean; stamp: SourceStamp; prior: SourceState | null } {
  const ref = refFor(kbRoot, file);
  const st = fs.statSync(file);
  const prior = readState(kbRoot, ref);
  if (prior && prior.size === st.size && prior.mtimeMs === st.mtimeMs) {
    return { ref, changed: false, stamp: { sha: prior.sha, size: st.size, mtimeMs: st.mtimeMs }, prior };
  }
  const sha = sha256(file);
  return { ref, changed: !prior || prior.sha !== sha, stamp: { sha, size: st.size, mtimeMs: st.mtimeMs }, prior };
}

/** Split converted markdown at headings; headingless text is chunked at paragraph breaks. */
export function splitSections(text: string): SectionSpan[] {
  const cuts: { at: number; heading?: string }[] = [];
  const re = /^#{1,6}[ \t]+(.+)$/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) cuts.push({ at: m.index, heading: m[1].trim() });
  if (!cuts.length || cuts[0].at > 0) cuts.unshift({ at: 0 });
  const spans: SectionSpan[] = [];
  cuts.forEach((c, i) => {
    const end = i + 1 < cuts.length ? cuts[i + 1].at : text.length;
    let start = c.at;
    while (end - start > SECTION_TARGET_CHARS * 1.5) {
      const brk = text.indexOf("\n\n", start + SECTION_TARGET_CHARS);
      if (brk < 0 || brk >= end) break;
      spans.push({ index: 0, start, end: brk, heading: c.heading });
      start = brk + 2;
    }
    if (text.slice(start, end).trim()) spans.push({ index: 0, start, end, heading: c.heading });
  });
  return spans.map((s, i) => ({ ...s, index: i }));
}

export interface IngestOptions {
  sources: KnowledgeSourceEntry[];
  /** Hard cap on sections handed out in one pass (spec §4 first-ingest guard). */
  maxSectionsPerPass?: number;
  /** A local model is available for `sensitivity: local-only` sources; otherwise they are skipped. */
  localModel?: boolean;
  converter?: Converter;
  /** Estimate only: no conversion cache, cursor or stamp is written. */
  dryRun?: boolean;
  existing?: IngestPlan["existing"];
}

export async function planIngest(kbRoot: string, opts: IngestOptions): Promise<IngestPlan> {
  const converter = opts.converter ?? markitdownConverter;
  const cap = opts.maxSectionsPerPass ?? DEFAULT_MAX_SECTIONS_PER_PASS;
  const plan: IngestPlan = { sources: [], skipped: [], failed: [], carriedSections: 0, sectionCount: 0, estimatedTokens: 0, existing: opts.existing ?? [] };
  let budget = cap;
  const seen = new Set<string>();

  for (const entry of opts.sources) {
    for (const file of expandSource(kbRoot, entry)) {
      const { ref, changed, stamp, prior } = detectChange(kbRoot, file);
      if (seen.has(ref)) continue;
      seen.add(ref);
      const pending = !!prior && prior.cursor < prior.sections;
      if (!changed && !pending) continue;
      if (entry.sensitivity === "local-only" && !opts.localModel) {
        plan.skipped.push({ ref, reason: "sensitivity: local-only and no local model available" });
        continue;
      }
      if (budget <= 0) { plan.carriedSections += changed ? 1 : (prior!.sections - prior!.cursor); continue; }

      let text: string;
      const conv = convertedFile(kbRoot, ref);
      try {
        if (!changed && fs.existsSync(conv)) text = fs.readFileSync(conv, "utf8");
        else {
          text = PASS_THROUGH.has(path.extname(file).toLowerCase()) ? fs.readFileSync(file, "utf8") : await converter(file);
          if (!opts.dryRun) { fs.mkdirSync(path.dirname(conv), { recursive: true }); fs.writeFileSync(conv, text); }
        }
      } catch (e) {
        plan.failed.push({ ref, error: (e as Error).message.split("\n")[0] });
        continue;
      }

      const all = splitSections(text);
      const from = changed ? 0 : prior!.cursor;
      const take = all.slice(from, from + budget);
      budget -= take.length;
      plan.carriedSections += all.length - from - take.length;
      plan.sectionCount += take.length;
      plan.estimatedTokens += Math.ceil(take.reduce((n, s) => n + (s.end - s.start), 0) / CHARS_PER_TOKEN);
      plan.sources.push({
        ref, file, converted: conv, sha: stamp.sha, priority: entry.priority, domain: entry.domain,
        sensitivity: entry.sensitivity, sections: take, totalSections: all.length,
      });
      if (!opts.dryRun) writeState(kbRoot, { ref, ...stamp, sections: all.length, cursor: from + take.length, priority: entry.priority });
    }
  }
  return plan;
}

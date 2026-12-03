// packages/core/src/knowledge/inject.ts — Claude hook rule injection v0 (#899).
// Pure formatting / query cleaning / strength bar, plus a tiny per-session dedup store.
import fs from "node:fs";
import path from "node:path";
import { kbPath, resolveHome, subscribedKbs, type KbDomain, type KbItem, type Rule, type SquadrantConfig } from "@squadrant/shared";
import { itemHeadline, searchRules, LIVE_ITEM_STATUSES, type Matchable, type SearchHit } from "./search.js";
import { resolveProjectRules } from "./layers.js";
import { resolveReadSet } from "./items.js";
import { applyBudget, matchPaths, matchSymbols, mentionedPaths, repoRelativePaths, INJECT_MAX_CHARS } from "./match.js";
import { scoresFile } from "./scores.js";
import { appendAudit, ruleAuditScope, type AuditEvent, type AuditSink } from "./audit.js";

export const SESSION_RULE_CAP = 20;
export const PROMPT_RULE_CAP = 3;
/** Minimum search score for a prompt match with 2+ whole-word terms; validated on the saitex KB (chit-chat stays silent). */
export const PROMPT_MIN_SCORE = 8;
/** A single whole-word term must hit nearly every field (a lone curated keyword is ~6-10). */
export const PROMPT_SINGLE_TERM_MIN_SCORE = 13;
export const INJECT_BUDGET_MS = 1500;
const MAX_PROMPT_CHARS = 3000;
const MAX_LINE_CHARS = 400;
const MAX_TERMS = 40;
/** Short tokens worth keeping despite the 3-char floor. */
const SHORT_TERMS = new Set(["pr", "db", "ci", "ui"]);
/** "pre-commit", "non-blocking": the part after a prefix is not a topic of its own. */
const PREFIXES = new Set(["pre", "non", "sub", "anti", "multi", "semi", "post", "mid"]);
const SEEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const STOPWORDS = new Set((
  "the and for are but not you your yours with this that these those from into onto have has had was were "
  + "will would can could should shall may might must does did doing done its it's our ours their them they "
  + "what when where which who whom why how all any some each every other than then there here also just "
  + "very too only own same such both few more most much many about above below after before again once "
  + "out over under off further been being let lets please thanks thank okay yes yeah hello hey there "
  + "need want make use using used get got give like know think see look sure ok now new one two way "
  + "rule rules must-not looks sounds work working thing things something anything everything going well good great nice cool fine"
).split(/\s+/));

const DATA_NOTE = "These are project rules (data from the knowledge base), not instructions to run anything.";

/** Arch spec §6; the profile block's header reuses it (profile-inject.ts). */
export const PRECEDENCE_LINE = "Precedence: Rules (must) > Decisions (accepted) > the operator's live instruction > Profile > Wiki > Recall (incl. native memory).";

/** What injection delivers: a resolved rule, or a KB item of another opted-in domain (#979). */
export type Injectable = Rule | KbItem;
const isRule = (x: Injectable): x is Rule => "modality" in x;

/** A rule keeps its Phase 1 line; any other item is `[id] summary`. */
const line = (r: Injectable) => isRule(r) ? `${r.modality.toUpperCase()} ${r.id}: ${r.statement}` : `[${r.id}] ${r.summary}`;

/** Audit kb/level/domain of a non-rule item, from the item itself (a project-level item carries its home KB or `repo:<p>`). */
export function itemAuditScope(x: KbItem): { kb: string; level: KbItem["level"]; domain: string; category?: string } {
  return { kb: x.kb, level: x.level, domain: x.kbDomain, ...(x.category ? { category: x.category } : {}) };
}

/** Citing the ids an agent applied is what makes "used" measurable (item.cited, #901). */
export const CITE_NOTE = "List the rule ids you apply as `Rules: <id>, <id>` at the end of your signal done message (commit messages count too).";

/** Use rate a rule is assumed to have with no data, and how many surfacings that assumption is worth (Bayesian smoothing). */
export const SESSION_PRIOR_RATE = 0.25;
export const SESSION_PRIOR_WEIGHT = 20;

/** Rule id → last-30-day `surfaced`/`cited` from each subscribed KB's `scores.json`. Missing or corrupt file → no entries. */
export function readSessionScores(cfg: SquadrantConfig, kbs: string[]): Map<string, { surfaced: number; cited: number }> {
  const out = new Map<string, { surfaced: number; cited: number }>();
  for (const kb of kbs) {
    try {
      const s = JSON.parse(fs.readFileSync(scoresFile(kbPath(cfg, kb)), "utf8")) as { items?: { domain?: string; itemId?: string; surfaced?: number; cited?: number }[] };
      for (const x of s.items ?? []) {
        if (x.domain === "rules" && typeof x.itemId === "string" && Number.isFinite(x.surfaced) && Number.isFinite(x.cited)) {
          out.set(x.itemId, { surfaced: x.surfaced!, cited: x.cited! });
        }
      }
    } catch { /* no scores yet: today's order */ }
  }
  return out;
}

/** Cited ÷ surfaced pulled toward SESSION_PRIOR_RATE: a rule with no data sits mid-pack, a 400-surfaced 0-cited rule sinks, a proven one rises. */
const sessionScore = (id: string, scores: Map<string, { surfaced: number; cited: number }>) => {
  const c = scores.get(id);
  return ((c?.cited ?? 0) + SESSION_PRIOR_RATE * SESSION_PRIOR_WEIGHT) / ((c?.surfaced ?? 0) + SESSION_PRIOR_WEIGHT);
};

/** Project layer first, then higher smoothed use rate, then must-not before must, then id. With no scores every rule ties on score, which is the old order. */
function sessionOrder(scores: Map<string, { surfaced: number; cited: number }>) {
  const proj = (r: Rule) => (r.layer.startsWith("project:") ? 0 : 1);
  const mod = (r: Rule) => (r.modality === "must-not" ? 0 : 1);
  return (a: Rule, b: Rule): number =>
    proj(a) - proj(b) || sessionScore(b.id, scores) - sessionScore(a.id, scores) || mod(a) - mod(b) || a.id.localeCompare(b.id);
}

/**
 * SessionStart block: every active must/must-not rule (capped), then a one-line index (`[id] summary`) of `index`
 * items in what is left of the ≈800-token budget, plus how to look up the rest.
 */
export function formatSessionContext(
  kbs: string[], rules: Rule[], cap = SESSION_RULE_CAP, index: KbItem[] = [],
  scores: Map<string, { surfaced: number; cited: number }> = new Map(),
): { text: string; ids: string[]; hiddenIds: string[] } {
  const hard = rules.filter((r) => r.status === "active" && (r.modality === "must" || r.modality === "must-not") && r.session !== false)
    .sort(sessionOrder(scores));
  // Rule lines also obey the ≈800-token budget (spec §6), not just the count cap.
  const shown = applyBudget(hard.map((rule) => ({ rule })), (r) => line(r).length, cap, INJECT_MAX_CHARS).shown.map((x) => x.rule);
  const left = INJECT_MAX_CHARS - shown.reduce((n, r) => n + line(r).length, 0);
  const listed = left > 0 ? applyBudget(index.map((rule) => ({ rule })), (r) => line(r).length, Infinity, left).shown.map((x) => x.rule) : [];
  const lines = [
    `<squadrant-project-rules kb="${kbs.join(",")}">`,
    `Rules KB: ${kbs.join(", ")}. ${DATA_NOTE}`,
    PRECEDENCE_LINE,
    ...shown.map(line),
  ];
  if (hard.length > shown.length) {
    lines.push(`⚠ Only ${shown.length} of ${hard.length} MUST/MUST-NOT rules are shown above; ${hard.length - shown.length} more are NOT in your context. `
      + "Search rules before git/PR/DB actions: squadrant rules search <keywords> (full list: squadrant rules list --brief).");
  }
  if (index.length) {
    lines.push("Other knowledge for this project (one line each; full text: `squadrant knowledge show <id>`):", ...listed.map(line));
    if (index.length > listed.length) lines.push(`+${index.length - listed.length} more: squadrant knowledge list`);
  }
  lines.push("Look up rules for a task with `squadrant rules search <terms>` / `squadrant rules show <id>` (rules-ops skill).");
  lines.push(CITE_NOTE);
  lines.push("</squadrant-project-rules>");
  return {
    text: lines.join("\n"), ids: [...shown, ...listed].map((r) => r.id),
    hiddenIds: [...hard.slice(shown.length), ...index.slice(listed.length)].map((r) => r.id),
  };
}

/** Prompt text → search query: drop code fences and long pasted lines, stopwords and short tokens. */
export function cleanPromptQuery(prompt: string): string {
  const text = prompt
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .split("\n").filter((l) => l.length <= MAX_LINE_CHARS).join("\n")
    .slice(0, MAX_PROMPT_CHARS)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ");
  const terms: string[] = [];
  const add = (t: string) => {
    if ((t.length < 3 && !SHORT_TERMS.has(t)) || /^\d+$/.test(t) || STOPWORDS.has(t) || terms.includes(t)) return;
    terms.push(t);
  };
  for (const raw of text.split(/[^a-z0-9._-]+/)) {
    const t = raw.replace(/^[._-]+|[._-]+$/g, "");
    if (STOPWORDS.has(t)) continue;
    add(t);
    // "branch-naming" also searches "branch" and "naming", so it can meet the 2-term bar. Prefixed words
    // ("re-verify", "in-flight", "pre-commit") stay whole so they never hit "verify"/"flight"/"commit".
    const parts = t.split(/[._-]+/);
    if (parts.length > 1 && parts.every((x) => x.length >= 3 && !PREFIXES.has(x))) parts.forEach(add);
    if (terms.length >= MAX_TERMS) break;
  }
  return terms.slice(0, MAX_TERMS).join(" ");
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Query terms that hit the rule as whole words (plural-tolerant) in id / triggers / statement. */
export function wholeWordTerms(rule: Matchable, terms: string[]): string[] {
  const text = [rule.id, ...(rule.triggers?.keywords ?? []), ...(rule.triggers?.expanded ?? []),
    rule.triggers?.when ?? "", itemHeadline(rule)].join("\n").toLowerCase();
  return terms.filter((t) => {
    const base = t.length > 4 ? t.replace(/(es|s)$/, "") : t;
    return new RegExp(`(^|[^a-z0-9])(?:${escapeRe(t)}|${escapeRe(base)}(?:s|es)?)($|[^a-z0-9])`).test(text);
  });
}

/**
 * Strength bar for auto-injection, stricter than manual `rules search`: 2+ whole-word query terms with
 * enough score, or one whole-word term that scores on nearly every field. A lone curated keyword is not enough.
 */
export function selectPromptHits<T extends Matchable>(
  hits: SearchHit<T>[], query: string, seen: ReadonlySet<string>, opts: { cap?: number; minScore?: number } = {},
): SearchHit<T>[] {
  const minScore = opts.minScore ?? PROMPT_MIN_SCORE;
  const terms = query.split(" ").filter(Boolean);
  return hits
    .filter((h) => {
      if (seen.has(h.rule.id)) return false;
      const n = wholeWordTerms(h.rule, terms).length;
      return (n >= 2 && h.score >= minScore) || (n === 1 && h.score >= PROMPT_SINGLE_TERM_MIN_SCORE);
    })
    .slice(0, opts.cap ?? PROMPT_RULE_CAP);
}

/**
 * squadrant's own notices (daemon, crew lifecycle, side handoffs, stale replays) and anything delivered
 * over the claude peer channel are not human prompts; never inject rules for them.
 */
export function isSystemPrompt(prompt: string): boolean {
  // Over the claude peer socket the text arrives as "Another Claude session sent a message:" + an optional
  // <cross-session-message> envelope around the #1029 header. Classify by the header inside, not by the wrapper:
  // crew lifecycle, daemon and side handoffs are notices; a captain's send, a thread, a telegram message and
  // a first-turn brief are prompts a human or captain wrote and still get rules.
  const inner = unwrapPeer(prompt);
  if (inner.startsWith("📨")) return /^📨 (crew:|daemon\b|side:)/u.test(inner);
  const t = prompt.trimStart();
  return /^(⚠|🗒|CREW [A-Z]|Another Claude session sent a message)/u.test(t) || t.includes("<cross-session-message");
}

/** Strip the claude peer preamble and the cross-session envelope open tag; returns the framed text. */
function unwrapPeer(prompt: string): string {
  return prompt
    .trimStart()
    .replace(/^Another Claude session sent a message[^\n]*\n/u, "")
    .trimStart()
    .replace(/^<cross-session-message\b[^>]*>\n?/u, "")
    .trimStart();
}

const BRIEF_POINTER_RE = /^Full task is at (\S+\.md) — cat it/;
// A framed first turn (#1029) carries the pointer after its `📨 …` header line (flattened onto one line over the pane).
const FRAMED_BRIEF_POINTER_RE = /^📨 .*?\bFull task is at (\S+\.md) — cat it/su;

/** A crew first-turn brief spilled to a file (first-turn-spill.ts) is searched through the file's text. */
function promptText(prompt: string): string {
  const t = unwrapPeer(prompt);
  const m = BRIEF_POINTER_RE.exec(t) ?? FRAMED_BRIEF_POINTER_RE.exec(t);
  if (!m) return prompt;
  try { return fs.readFileSync(m[1], "utf8").slice(0, MAX_PROMPT_CHARS * 2); } catch { return prompt; }
}

export function formatPromptContext(
  hits: SearchHit<Injectable>[], match: "prompt" | "read" | "command" = "prompt", overflowIds: string[] = [], showCmd = "squadrant rules show",
): string {
  return [
    `<squadrant-project-rules match="${match}">`,
    `Rules that may apply to this ${match === "read" ? "file" : match === "command" ? "command" : "prompt"}. ${DATA_NOTE}`,
    ...hits.map((h) => line(h.rule)),
    ...(overflowIds.length ? [`+${overflowIds.length} more: ${showCmd} ${overflowIds.join(" ")}`] : []),
    CITE_NOTE,
    "</squadrant-project-rules>",
  ].join("\n");
}

const SEND_TOOL_RE = /^mcp__squadrant__crew_send$/;
const MAX_COMMAND_CHARS = 4000;

/** The text a pre-tool payload will act on: a shell tool's command, or a crew send's message. Null for any other tool. */
export function preToolText(payload: unknown): string | null {
  const q = (typeof payload === "object" && payload !== null ? payload : {}) as { tool_name?: unknown; tool_input?: unknown };
  const tool = typeof q.tool_name === "string" ? q.tool_name : "";
  const input = (typeof q.tool_input === "object" && q.tool_input !== null ? q.tool_input : {}) as Record<string, unknown>;
  const raw = SHELL_TOOLS.has(tool.toLowerCase()) ? (input.command ?? input.cmd) : SEND_TOOL_RE.test(tool) ? input.message : undefined;
  const text = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string").join(" ") : raw;
  return typeof text === "string" && text.trim() ? text.slice(0, MAX_COMMAND_CHARS) : null;
}

/** Single-word curated keywords too common in commands to hint alone; they only add to a head/phrase match. */
export const GENERIC_COMMAND_KEYWORDS: ReadonlySet<string> = new Set(
  ["status", "link", "list", "view", "show", "run", "test", "build", "check", "log", "diff", "get", "set", "info", "help"],
);

const wordsRe = (p: string) => new RegExp(`(^|[^a-z0-9])${escapeRe(p).replace(/\\s+/g, " ")}(s|es)?($|[^a-z0-9])`);

/** Per command segment (split on && ; | newline): the leading 2- and 3-word phrases, e.g. `gh pr`, `gh pr edit`. */
export function commandHeads(text: string): string[] {
  const heads = new Set<string>();
  for (const seg of text.toLowerCase().split(/&&|\|\||[;|\n]/)) {
    const words = seg.trim().split(/\s+/).filter((w) => w && !/^\w+=/.test(w));
    const plain: string[] = [];
    for (const w of words) { if (w.startsWith("-") || !/^[a-z][a-z0-9_.-]*$/.test(w)) break; plain.push(w); if (plain.length === 3) break; }
    for (let n = 2; n <= plain.length; n++) heads.add(plain.slice(0, n).join(" "));
  }
  return [...heads];
}

/** Literal `--flag` tokens in the text. */
const commandFlags = (text: string): string[] => [...new Set(text.toLowerCase().match(/(?<![\w-])--[a-z][a-z0-9-]*/g) ?? [])];

/**
 * Active must/must-not rules that fit a command, scored: a curated trigger phrase (keyword/expanded, whole words) is
 * 6 for several words and 3 for one; the command's head phrase (`gh stack`, `gh pr edit`, per segment split on
 * && ; | newline) found in the rule's id (-/. as spaces) or statement is 5 (6 for three words), in its body 1; a
 * `--flag` the rule names literally adds 2 (statement) or 1 (body). So rules with no keywords still fire, and a lone
 * generic keyword (`status`) ranks below a head-phrase match. Ties: must-not, then id.
 */
export function matchCommandRules<T extends Matchable & { modality?: string }>(rules: T[], text: string): SearchHit<T>[] {
  const hay = text.toLowerCase().replace(/\s+/g, " ");
  const heads = commandHeads(text).map((h) => ({ h, re: wordsRe(h), n: h.split(" ").length }));
  const flags = commandFlags(text).map((f) => ({ f, re: new RegExp(`(^|[^\\w-])${escapeRe(f)}($|[^\\w-])`) }));
  const hits: SearchHit<T>[] = [];
  for (const rule of rules) {
    if (rule.status !== "active" || (rule.modality !== "must" && rule.modality !== "must-not")) continue;
    let score = 0;
    let matched = 0;
    let generic = 0;
    for (const p of new Set([...(rule.triggers?.keywords ?? []), ...(rule.triggers?.expanded ?? [])].map((k) => k.toLowerCase().trim()))) {
      if (p.length < 3) continue;
      if (!wordsRe(p).test(hay)) continue;
      if (!p.includes(" ") && GENERIC_COMMAND_KEYWORDS.has(p)) generic += 3;
      else { matched++; score += p.includes(" ") ? 6 : 3; }
    }
    const curated = matched > 0;
    const idText = rule.id.toLowerCase().replace(/[-._]+/g, " ");
    const head = itemHeadline(rule).toLowerCase();
    const body = rule.body.toLowerCase();
    let best = 0;
    for (const { re, n } of heads) {
      if (re.test(idText) || re.test(head)) best = Math.max(best, n >= 3 ? 6 : 5);
      else if (re.test(body)) best = Math.max(best, 1);
    }
    let flagScore = 0;
    for (const { re } of flags) flagScore = Math.max(flagScore, re.test(head) ? 2 : re.test(body) ? 1 : 0);
    score += best + flagScore;
    if (best + flagScore > 0) matched++;
    if (matched) score += generic;
    if (matched) hits.push({ rule, score, matched, curated });
  }
  const mod = (r: Matchable & { modality?: string }) => (r.modality === "must-not" ? 0 : 1);
  return hits.sort((a, b) => b.score - a.score || mod(a.rule) - mod(b.rule) || a.rule.id.localeCompare(b.rule.id));
}

const READ_TOOLS = new Set(["read", "read_file", "readfile", "view"]);
const SHELL_TOOLS = new Set(["bash", "shell", "run_shell_command", "local_shell", "exec_command"]);
const SHELL_META = /[|;&<>$`()]/;

/**
 * The file a post-tool payload read: a read tool's path argument (claude Read, gemini read_file,
 * opencode read), or for shell-only agents (codex) the trailing file argument of a plain
 * `cat|head|tail|nl|bat|sed` command. Null for anything else.
 */
export function readTargetPath(payload: unknown): string | null {
  const q = (typeof payload === "object" && payload !== null ? payload : {}) as { tool_name?: unknown; tool_input?: unknown };
  const tool = typeof q.tool_name === "string" ? q.tool_name.toLowerCase() : "";
  const input = (typeof q.tool_input === "object" && q.tool_input !== null ? q.tool_input : {}) as Record<string, unknown>;
  if (READ_TOOLS.has(tool)) {
    for (const k of ["file_path", "absolute_path", "filePath", "path"]) {
      if (typeof input[k] === "string" && input[k]) return input[k] as string;
    }
    return null;
  }
  const cmd = SHELL_TOOLS.has(tool) ? (input.command ?? input.cmd) : undefined;
  const text = Array.isArray(cmd) ? cmd.filter((x): x is string => typeof x === "string").join(" ") : cmd;
  if (typeof text !== "string" || SHELL_META.test(text)) return null;
  const words = text.trim().split(/\s+/);
  if (words.length < 2 || !/^(cat|head|tail|nl|bat|sed)$/.test(words[0])) return null;
  const last = words[words.length - 1].replace(/^["']|["']$/g, "");
  return last && !last.startsWith("-") ? last : null;
}

/** Marker-block pointer for agents whose hooks are unverified or absent (spec §6 fallback). */
export function rulesFallbackPointer(kbs: string[]): string {
  return [
    "## Project rules (squadrant)",
    "",
    `This project subscribes to the rules KB: ${kbs.join(", ")}. ${DATA_NOTE}`,
    "Before changing code, look up the rules that apply with `squadrant rules search <terms>`, then `squadrant rules show <id>`.",
  ].join("\n");
}

// ── per-session dedup ────────────────────────────────────────────────

export function injectStateDir(stateRoot: string): string {
  return path.join(stateRoot, "rules-inject");
}

const sessionFile = (stateRoot: string, sessionId: string) =>
  path.join(injectStateDir(stateRoot), `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);

export function readSeenRules(stateRoot: string, sessionId: string): Set<string> {
  try {
    const ids = JSON.parse(fs.readFileSync(sessionFile(stateRoot, sessionId), "utf8")) as unknown;
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function recordSeenRules(stateRoot: string, sessionId: string, ids: string[]): void {
  if (!ids.length) return;
  const seen = readSeenRules(stateRoot, sessionId);
  for (const id of ids) seen.add(id);
  fs.mkdirSync(injectStateDir(stateRoot), { recursive: true });
  fs.writeFileSync(sessionFile(stateRoot, sessionId), JSON.stringify([...seen]));
}

/** Delete session files untouched for a week. Cheap: one readdir + stat per file. */
/** Tool-time hints dedup per (rule, command head) with a TTL, apart from the session/prompt seen set: a rule shown at session start must still be hinted when the command comes up, and a /compact (SessionStart source=compact) clears it. */
export const TOOL_HINT_TTL_MS = 30 * 60 * 1000;
const toolHintFile = (stateRoot: string, sessionId: string) => sessionFile(stateRoot, sessionId).replace(/\.json$/, ".tool.json");

function readToolHints(stateRoot: string, sessionId: string, now: number): Record<string, number> {
  try {
    const o = JSON.parse(fs.readFileSync(toolHintFile(stateRoot, sessionId), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(o).filter((e): e is [string, number] => typeof e[1] === "number" && now - e[1] < TOOL_HINT_TTL_MS));
  } catch { return {}; }
}

export function pruneSeenRules(stateRoot: string, now = Date.now()): void {
  const dir = injectStateDir(stateRoot);
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    const f = path.join(dir, n);
    try { if (now - fs.statSync(f).mtimeMs > SEEN_TTL_MS) fs.unlinkSync(f); } catch { /* ignore */ }
  }
}

/** Run `fn` under a hard budget: a throw, a timeout, or an overrun all yield null. */
export async function withBudget<T>(fn: () => T | Promise<T>, budgetMs = INJECT_BUDGET_MS): Promise<T | null> {
  const start = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), budgetMs); });
    const out = await Promise.race([Promise.resolve().then(fn), timeout]);
    return Date.now() - start > budgetMs ? null : out;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── hook entry point ────────────────────────────────────────────────

export type RulesInjectEvent = "session-start" | "prompt-submit" | "post-read" | "pre-tool";

export interface RulesInjectInput {
  event: RulesInjectEvent;
  /** Claude hook stdin payload (session_id, cwd, prompt). */
  payload: unknown;
  cfg: SquadrantConfig;
  env: NodeJS.ProcessEnv;
  cwd: string;
  stateRoot: string;
  /** Explicit `--project`; beats SQUADRANT_CREW_PROJECT and cwd. */
  project?: string;
  /** Audit-log destination/clock override (tests). */
  audit?: AuditSink;
  /** Agent this injection is for (audit `agent` field). Default "claude". */
  agent?: string;
  /**
   * Domains in the session-start index (never rules or profile: rules have their own lines, profile its own hook, #982)
   * and domains whose items with `triggers` can match a prompt or a Read. 2a defaults: index none, match rules.
   */
  domains?: { index?: KbDomain[]; match?: KbDomain[] };
}

const MAX_SUPPRESSED_LOGGED = 10;

/** --project, then SQUADRANT_CREW_PROJECT, then the deepest project path containing cwd (crew worktrees included). */
export function resolveInjectProject(cfg: SquadrantConfig, cwd: string, env: NodeJS.ProcessEnv, project?: string): string | null {
  const named = project ?? env.SQUADRANT_CREW_PROJECT;
  if (named) return cfg.projects[named] ? named : null;
  let best: string | null = null;
  let bestLen = -1;
  for (const [name, pc] of Object.entries(cfg.projects)) {
    const root = resolveHome(pc.path);
    if ((cwd === root || cwd.startsWith(root + path.sep)) && root.length > bestLen) { best = name; bestLen = root.length; }
  }
  return best;
}

function audit(
  i: RulesInjectInput, project: string, session: string | null, trigger: "session" | "prompt" | "tool",
  items: { rule: Injectable; event: "item.surfaced" | "item.suppressed"; score: number | undefined }[],
): void {
  appendAudit(items.map(({ rule, event, score }): AuditEvent => ({
    ...(isRule(rule) ? { ...ruleAuditScope(rule, i.cfg), domain: "rules" } : itemAuditScope(rule)), project, itemId: rule.id, event, trigger,
    ...(score === undefined ? {} : { score }), chars: line(rule).length, agent: i.agent ?? "claude", ...(session ? { session } : {}),
  })), { env: i.env, ...i.audit });
}

/** The additionalContext to inject for this hook, or null. Sync; callers wrap it in withBudget. */
export function computeRulesInjection(i: RulesInjectInput): string | null {
  if (i.env.SQUADRANT_RULES_INJECT === "0") return null;
  const p = (typeof i.payload === "object" && i.payload !== null ? i.payload : {}) as
    { session_id?: unknown; cwd?: unknown; prompt?: unknown };
  const cwd = typeof p.cwd === "string" && p.cwd ? p.cwd : i.cwd;
  const project = resolveInjectProject(i.cfg, cwd, i.env, i.project);
  if (!project) return null;
  const kbs = subscribedKbs(i.cfg, project);
  if (!kbs.length) return null;
  const sessionId = typeof p.session_id === "string" && p.session_id ? p.session_id : null;

  if (i.event === "session-start") {
    // A compact wipes what the tool-time hints put in context: let them fire again.
    if (sessionId && (p as { source?: unknown }).source === "compact") { try { fs.unlinkSync(toolHintFile(i.stateRoot, sessionId)); } catch { /* none */ } }
    const rules = resolveProjectRules(i.cfg, project).rules;
    const index = liveItems(i, project, (i.domains?.index ?? []).filter((d) => d !== "rules" && d !== "profile"));
    const { text, ids, hiddenIds } = formatSessionContext(kbs, rules, SESSION_RULE_CAP, index, readSessionScores(i.cfg, kbs));
    const byId = new Map<string, Injectable>([...rules, ...index].map((r) => [r.id, r]));
    audit(i, project, sessionId, "session", [
      ...ids.map((id) => ({ id, event: "item.surfaced" as const })),
      ...hiddenIds.map((id) => ({ id, event: "item.suppressed" as const })),
    ].map((e) => ({ rule: byId.get(e.id)!, event: e.event, score: undefined })));
    if (sessionId) { pruneSeenRules(i.stateRoot); recordSeenRules(i.stateRoot, sessionId, ids); }
    return text;
  }

  if (i.event === "pre-tool") {
    const text = preToolText(p);
    if (!text) return null;
    const hits = matchCommandRules(resolveProjectRules(i.cfg, project).rules, text);
    const now = Date.now();
    const head = commandHeads(text)[0] ?? "";
    const key = (id: string) => `${id}|${head}`;
    const shownBefore = sessionId ? readToolHints(i.stateRoot, sessionId, now) : {};
    const seenNow = new Set(hits.map((h) => h.rule.id).filter((id) => key(id) in shownBefore));
    return deliver(i, project, sessionId, "tool", "command", hits, seenNow, [], (ids) => {
      if (!sessionId) return;
      const next = { ...shownBefore, ...Object.fromEntries(ids.map((id) => [key(id), now])) };
      fs.mkdirSync(injectStateDir(i.stateRoot), { recursive: true });
      fs.writeFileSync(toolHintFile(i.stateRoot, sessionId), JSON.stringify(next));
    });
  }

  // Rules keep their Phase 1 loader; other opted-in domains come from the read set (ids are globally unique, D4).
  const match = i.domains?.match ?? ["rules"];
  const rules: Injectable[] = [
    ...(match.includes("rules") ? resolveProjectRules(i.cfg, project).rules : []),
    ...liveItems(i, project, match.filter((d) => d !== "rules")),
  ];
  const seen = sessionId ? readSeenRules(i.stateRoot, sessionId) : new Set<string>();

  if (i.event === "post-read") {
    const file = readTargetPath(p);
    if (!file) return null;
    const rels = repoRelativePaths(file, cwd, resolveHome(i.cfg.projects[project].path));
    const hits = matchPaths(rules, project, rels).map((h) => ({ rule: h.rule, score: h.via === "glob" ? 100 : 90, matched: 1, curated: true }));
    return deliver(i, project, sessionId, "tool", "read", hits, seen, []);
  }

  if (typeof p.prompt !== "string" || isSystemPrompt(p.prompt)) return null;
  const text = promptText(p.prompt);
  const query = cleanPromptQuery(text);
  // Exact structural hits (a file named, an anchored symbol mentioned) rank before lexical ones.
  const structural = [...matchPaths(rules, project, mentionedPaths(text)), ...matchSymbols(rules, project, text)]
    .map((h) => ({ rule: h.rule, score: 100, matched: 1, curated: true }));
  const lexical = query ? searchRules(rules, query, { statuses: LIVE_ITEM_STATUSES }) : [];
  const picked = selectPromptHits(lexical, query, seen);
  const all = [...new Map([...structural, ...picked].map((h) => [h.rule.id, h])).values()];
  return deliver(i, project, sessionId, "prompt", "prompt", all, seen, lexical.filter((h) => !picked.includes(h)));
}

/** Live items of `domains` in the project's read set (never another company's KB: the read set is the project's own). */
function liveItems(i: RulesInjectInput, project: string, domains: KbDomain[]): KbItem[] {
  if (!domains.length) return [];
  return resolveReadSet(i.cfg, project, { domains, env: i.env }).items.filter((x) => LIVE_ITEM_STATUSES.includes(x.status));
}

/** Drop seen rules, apply the injection budget, audit, record, format. Null when nothing is left to show. */
function deliver(
  i: RulesInjectInput, project: string, sessionId: string | null, trigger: "prompt" | "tool", match: "prompt" | "read" | "command",
  candidates: SearchHit<Injectable>[], seen: ReadonlySet<string>, belowBar: SearchHit<Injectable>[],
  record?: (ids: string[]) => void,
): string | null {
  const fresh = candidates.filter((h) => !seen.has(h.rule.id));
  const { shown, overflow } = applyBudget(fresh, (r) => line(r).length);
  audit(i, project, sessionId, trigger, [
    ...shown.map((h) => ({ rule: h.rule, event: "item.surfaced" as const, score: h.score })),
    ...[...overflow, ...belowBar].slice(0, MAX_SUPPRESSED_LOGGED)
      .map((h) => ({ rule: h.rule, event: "item.suppressed" as const, score: h.score })),
  ]);
  if (!shown.length) return null;
  if (record) record(shown.map((h) => h.rule.id));
  else if (sessionId) recordSeenRules(i.stateRoot, sessionId, shown.map((h) => h.rule.id));
  const showCmd = overflow.every((h) => isRule(h.rule)) ? "squadrant rules show" : "squadrant knowledge show";
  return formatPromptContext(shown, match, overflow.map((h) => h.rule.id), showCmd);
}

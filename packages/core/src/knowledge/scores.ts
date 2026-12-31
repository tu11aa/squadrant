// packages/core/src/knowledge/scores.ts — scores computed by code from the audit log, no LLM (KB spec §7, #901).
// Also owns audit compaction: months older than the 30-day scoring window fold into per-item stats files.
// Verdicts (verdicts.ts, per machine under the state dir) are read here, never touched.
import fs from "node:fs";
import path from "node:path";
import { reportDamaged, USER_KB, type KbDomain, type KbItem, type SquadrantConfig } from "@squadrant/shared";
import { auditReadCtx, defaultAuditDir, normalizeAuditRecord, outcomeSource, RATED_SOURCES } from "./audit.js";
import type { AuditRecord } from "./fullpass.js";
import { readVerdicts } from "./verdicts.js";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SCORE_WINDOW_DAYS = 30;

const WRITE_EVENTS = new Set(["item.proposed", "item.approved", "item.rejected", "item.applied", "item.promoted", "item.superseded", "item.archived"]);
const READ_EVENTS = new Set(["item.surfaced", "item.shown", "item.searched"]);
const OUTCOMES = new Set(["followed", "violated", "noise", "wrong"]);

export interface ItemCounts {
  surfaced: number; suppressed: number; searched: number; shown: number; cited: number;
  /** Outcomes from RATED_SOURCES only. */
  followed: number; violated: number; noise: number; wrong: number;
  /** Reconcile code-violations: codebase drift, kept out of the rates. */
  codeViolations: number;
  chars: number; lastSurfaced?: string; lastUsed?: string;
}
const zero = (): ItemCounts => ({ surfaced: 0, suppressed: 0, searched: 0, shown: 0, cited: 0, followed: 0, violated: 0, noise: 0, wrong: 0, codeViolations: 0, chars: 0 });
const later = (a: string | undefined, b: string | undefined) => (a && b ? (a > b ? a : b) : a ?? b);

/** Rows are keyed `<kbDomain>|<itemId>`; `category` is a rule's category when an event carried one. */
export interface Tally {
  items: Record<string, ItemCounts & { domain: string; itemId: string; category?: string }>;
  domains: Record<string, { writes: number; reads: number }>;
  agents: Record<string, number>;
  tiers: Record<string, number>;
  /** Outcome counts per source (all sources, rated or not): source → outcome → n. */
  sources: Record<string, Record<string, number>>;
}
const emptyTally = (): Tally => ({ items: {}, domains: {}, agents: {}, tiers: {}, sources: {} });

/** Fold audit records into counts. Events without an itemId (searches) still count toward domain reads; write
 *  events only count toward domain writes, so an id that was merely applied/rejected (e.g. on an unmerged
 *  extraction branch) never becomes a stats row. */
export function tally(records: AuditRecord[], into: Tally = emptyTally()): Tally {
  for (const e of records) {
    const domain = typeof e.domain === "string" && e.domain ? e.domain : "rules";
    const d = (into.domains[domain] ??= { writes: 0, reads: 0 });
    if (WRITE_EVENTS.has(e.event ?? "")) d.writes++;
    if (READ_EVENTS.has(e.event ?? "")) d.reads++;
    if (!e.itemId || WRITE_EVENTS.has(e.event ?? "")) continue;
    const c = (into.items[`${domain}|${e.itemId}`] ??= { ...zero(), domain, itemId: e.itemId });
    if (typeof e.category === "string" && e.category) c.category = e.category;
    switch (e.event) {
      case "item.surfaced": {
        c.surfaced++; c.chars += Number(e.chars) || 0; c.lastSurfaced = later(c.lastSurfaced, e.ts);
        const agent = typeof e.agent === "string" ? e.agent : "unknown";
        into.agents[agent] = (into.agents[agent] ?? 0) + 1;
        const tier = typeof e.tier === "string" ? e.tier : typeof e.trigger === "string" ? e.trigger : "unknown";
        into.tiers[tier] = (into.tiers[tier] ?? 0) + 1;
        break;
      }
      case "item.suppressed": c.suppressed++; break;
      case "item.searched": c.searched++; break;
      case "item.shown": c.shown++; break;
      case "item.cited": c.cited++; c.lastUsed = later(c.lastUsed, e.ts); break;
      case "item.outcome": {
        if (!OUTCOMES.has(String(e.outcome))) break;
        const src = outcomeSource(e), o = e.outcome as "followed" | "violated" | "noise" | "wrong";
        const bySrc = (into.sources[src] ??= {});
        bySrc[o] = (bySrc[o] ?? 0) + 1;
        if (src === "reconcile" && o === "violated") c.codeViolations++;
        else if (RATED_SOURCES.has(src)) c[o]++;
        break;
      }
    }
  }
  return into;
}

// ── compaction ───────────────────────────────────────────────────────

export interface CompactedMonth { month: string; machine: string; kbs: Record<string, Tally> }
const MONTH_FILE_RE = /^(\d{4}-\d{2})\.(.+)\.jsonl$/;
const statsFileName = (month: string, machine: string) => `${month}.${machine}.stats.json`;

function parseLines(file: string): AuditRecord[] {
  const out: AuditRecord[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as AuditRecord); } catch (e) { reportDamaged("knowledge", file, e, { torn: true }); }
  }
  return out;
}

/** Read-side view of one audit line (`auditNormalizer`); null = not a KB any config knows. */
export type AuditNormalize = (r: AuditRecord) => AuditRecord | null;

/**
 * Fold monthly logs that end before the scoring window into `<month>.<machine>.stats.json`, then drop the raw file.
 * With `normalize`, lines fold under their normalized KB and domain; a line it rejects keeps its raw `kb`, so nothing is lost.
 * Returns the months compacted.
 */
export function compactAudit(o: { now: Date; dir?: string; normalize?: AuditNormalize }): string[] {
  const dir = o.dir ?? defaultAuditDir();
  if (!fs.existsSync(dir)) return [];
  const cutoffMonth = new Date(o.now.getTime() - SCORE_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 7);
  const done: string[] = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const m = MONTH_FILE_RE.exec(f);
    if (!m || m[1] >= cutoffMonth) continue;
    const [, month, machine] = m;
    const byKb = new Map<string, AuditRecord[]>();
    for (const raw of parseLines(path.join(dir, f))) {
      const r = o.normalize?.(raw) ?? raw;
      byKb.set(r.kb ?? "", [...(byKb.get(r.kb ?? "") ?? []), r]);
    }
    const statsPath = path.join(dir, statsFileName(month, machine));
    const prior: CompactedMonth | null = fs.existsSync(statsPath) ? JSON.parse(fs.readFileSync(statsPath, "utf8")) : null;
    const kbs: Record<string, Tally> = prior?.kbs ?? {};
    for (const [kb, recs] of byKb) kbs[kb] = tally(recs, kbs[kb]);
    fs.writeFileSync(`${statsPath}.tmp`, JSON.stringify({ month, machine, kbs } satisfies CompactedMonth));
    fs.renameSync(`${statsPath}.tmp`, statsPath);
    fs.unlinkSync(path.join(dir, f));
    done.push(month);
  }
  return done;
}

function readCompacted(kb: string, dir: string): Tally {
  const t = emptyTally();
  if (!fs.existsSync(dir)) return t;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".stats.json"))) {
    try {
      const k = (JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as CompactedMonth).kbs[kb];
      if (k) mergeTally(t, k);
    } catch (e) { reportDamaged("knowledge", path.join(dir, f), e); }
  }
  return t;
}
function mergeTally(into: Tally, from: Tally): void {
  for (const [k, c] of Object.entries(from.items)) {
    const t = (into.items[k] ??= { ...zero(), domain: c.domain, itemId: c.itemId, ...(c.category ? { category: c.category } : {}) });
    t.lastSurfaced = later(t.lastSurfaced, c.lastSurfaced);
    t.lastUsed = later(t.lastUsed, c.lastUsed);
    for (const f of Object.keys(zero()) as (keyof ItemCounts)[]) if (typeof c[f] === "number") (t[f] as number) += c[f] as number;
  }
  for (const [k, v] of Object.entries(from.domains)) { const d = (into.domains[k] ??= { writes: 0, reads: 0 }); d.writes += v.writes; d.reads += v.reads; }
  for (const [k, v] of Object.entries(from.agents)) into.agents[k] = (into.agents[k] ?? 0) + v;
  for (const [k, v] of Object.entries(from.tiers)) into.tiers[k] = (into.tiers[k] ?? 0) + v;
  into.sources ??= {};
  for (const [src, os] of Object.entries(from.sources ?? {})) {
    const t = (into.sources[src] ??= {});
    for (const [o, n] of Object.entries(os)) t[o] = (t[o] ?? 0) + n;
  }
}

// ── scores ───────────────────────────────────────────────────────────

const ratio = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 1000 : null);
export const COMPLIANCE_MIN_EVALUATED = 3;

export interface ItemScore {
  domain: string; itemId: string;
  /** Rules: the rule's category. */
  category?: string;
  /** Last-30-day counts. */
  surfaced: number; suppressed: number; searched: number; shown: number; cited: number;
  followed: number; violated: number; noise: number; wrong: number; codeViolations: number;
  /** followed + violated (rated sources). */
  evaluated: number;
  fireRate: number; pullRate: number;
  useRate: number | null; noiseRate: number | null; violationRate: number | null;
  /** followed ÷ evaluated; null below COMPLIANCE_MIN_EVALUATED. */
  complianceRate: number | null;
  lastSurfaced?: string; lastUsed?: string;
  neverFired30d: boolean;
  lifetimeSurfaced: number;
}
export interface DomainScore {
  domain: string; writesPerMonth: number; readsPerMonth: number; deadDomain: boolean;
  charsPerCitation: number | null; surfaced: number; cited: number;
}
export interface Scores {
  kb: string; generatedAt: string; windowDays: number;
  items: ItemScore[]; domains: DomainScore[];
  perAgentCoverage: Record<string, number>;
  tierContribution: Record<string, number>;
  reviewerAgreement: { resolved: number; approved: number; rate: number | null };
  /** Last-30-day outcome counts per source, including sources kept out of the rates (crew, reconcile). */
  bySource: Record<string, Record<string, number>>;
}

/** The domains a KB's dead-domain alarm covers, whether or not they have events or items: `_user` holds profile only. */
/** "" is the (no home) group, not a KB: it has no fixed domains and never raises the dead-domain alarm. */
export const scoreDomains = (kb: string): readonly KbDomain[] => (kb === USER_KB ? ["profile"] : kb ? ["rules", "decisions", "wiki"] : []);
/** Statuses that make a known item live (rules/profile `active`, decisions `accepted`). */
const LIVE_STATUSES = new Set(["active", "accepted"]);

export interface ScoreInput {
  kb: string; records: AuditRecord[]; now: Date;
  /** Known items of every domain: lets never-fired be computed for live items with no events at all. */
  known?: { id: string; domain: string; status: string; category?: string }[];
  /** Pre-window totals from compacted months. */
  compacted?: Tally;
  verdicts?: Record<string, unknown>[];
}

/** Scoring's `known` set from loaded items of any domain (`loadKbItems`). */
export const knownItems = (items: KbItem[]): NonNullable<ScoreInput["known"]> =>
  items.map((x) => ({ id: x.id, domain: x.kbDomain, status: x.status, ...(x.category ? { category: x.category } : {}) }));

/** Pure: same records and clock → same scores. */
export function computeScores(i: ScoreInput): Scores {
  const since = i.now.getTime() - SCORE_WINDOW_DAYS * DAY_MS;
  const win = tally(i.records.filter((r) => Date.parse(r.ts) >= since));
  const life = tally(i.records, i.compacted ? structuredClone(i.compacted) : undefined);
  const live = (i.known ?? []).filter((k) => LIVE_STATUSES.has(k.status));
  const knownActive = new Set(live.map((k) => `${k.domain}|${k.id}`));
  const categoryOf = new Map(live.filter((k) => k.category).map((k) => [`${k.domain}|${k.id}`, k.category!]));
  const keys = new Set([...Object.keys(win.items), ...Object.keys(life.items), ...knownActive]);
  const items: ItemScore[] = [...keys].sort().map((key) => {
    const [domain, itemId] = [key.slice(0, key.indexOf("|")), key.slice(key.indexOf("|") + 1)];
    const w = win.items[key] ?? { ...zero(), domain, itemId };
    const l = life.items[key];
    const category = categoryOf.get(key) ?? w.category ?? l?.category;
    return {
      domain, itemId, ...(category ? { category } : {}), surfaced: w.surfaced, suppressed: w.suppressed, searched: w.searched, shown: w.shown, cited: w.cited,
      followed: w.followed, violated: w.violated, noise: w.noise, wrong: w.wrong, codeViolations: w.codeViolations,
      evaluated: w.followed + w.violated,
      fireRate: w.surfaced, pullRate: w.shown + w.searched,
      useRate: ratio(w.cited, w.surfaced), noiseRate: ratio(w.noise, w.surfaced), violationRate: ratio(w.violated, w.surfaced),
      complianceRate: w.followed + w.violated >= COMPLIANCE_MIN_EVALUATED ? ratio(w.followed, w.followed + w.violated) : null,
      lastSurfaced: l?.lastSurfaced, lastUsed: l?.lastUsed,
      neverFired30d: w.surfaced === 0 && (knownActive.has(key) || (l?.surfaced ?? 0) > 0), lifetimeSurfaced: l?.surfaced ?? 0,
    };
  });
  const domainNames = new Set([...scoreDomains(i.kb), ...Object.keys(win.domains), ...items.map((x) => x.domain)]);
  const domains: DomainScore[] = [...domainNames].sort().map((domain) => {
    const d = win.domains[domain] ?? { writes: 0, reads: 0 };
    const rows = items.filter((x) => x.domain === domain);
    const chars = Object.values(win.items).filter((x) => x.domain === domain).reduce((a, x) => a + x.chars, 0);
    const cited = rows.reduce((a, x) => a + x.cited, 0);
    return {
      domain, writesPerMonth: d.writes, readsPerMonth: d.reads, deadDomain: i.kb !== "" && d.writes === 0 && d.reads === 0,
      charsPerCitation: cited ? Math.round(chars / cited) : null, surfaced: rows.reduce((a, x) => a + x.surfaced, 0), cited,
    };
  });
  const operator = (i.verdicts ?? []).filter((v) => v.kind === "operator");
  const approved = operator.filter((v) => (v.resolution as { kind?: string } | undefined)?.kind === "approve").length;
  return {
    kb: i.kb, generatedAt: i.now.toISOString(), windowDays: SCORE_WINDOW_DAYS, items, domains,
    perAgentCoverage: win.agents, tierContribution: win.tiers,
    reviewerAgreement: { resolved: operator.length, approved, rate: ratio(approved, operator.length) },
    bySource: win.sources,
  };
}

/** Every raw (not yet compacted) audit line in `dir`, oldest month first. */
function readRawAudit(dir: string): AuditRecord[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => MONTH_FILE_RE.test(n)).sort().flatMap((f) => parseLines(path.join(dir, f)));
}

/**
 * Read everything for one KB (raw logs + compacted months + verdicts) and score it. With `normalize`, legacy lines
 * count under their normalized KB and domain, so a `repo:<p>` label and the "" (no home) group are scorable too.
 */
export function scoreKb(o: { kb: string; now: Date; auditDir?: string; verdictsDir?: string; kbRoot: string; known?: ScoreInput["known"]; normalize?: AuditNormalize }): Scores {
  const dir = o.auditDir ?? defaultAuditDir();
  const records = readRawAudit(dir).map((r) => (o.normalize ? o.normalize(r) : r)).filter((r): r is AuditRecord => !!r && r.kb === o.kb);
  const verdicts = readVerdicts(o.kb, o.kbRoot, o.verdictsDir);
  return computeScores({ kb: o.kb, records, now: o.now, known: o.known, compacted: readCompacted(o.kb, dir), verdicts });
}

/** `knowledge doctor` line (spec §4.6, C4): raw lines ignored per unknown `kb`, and lines whose project has no home. */
export function auditHealth(o: { cfg: SquadrantConfig; dir?: string }): { ignored: Record<string, number>; noHome: number } {
  const ctx = auditReadCtx(o.cfg);
  const out = { ignored: {} as Record<string, number>, noHome: 0 };
  for (const r of readRawAudit(o.dir ?? defaultAuditDir())) {
    const n = normalizeAuditRecord(r, ctx);
    if (!n) out.ignored[String(r.kb)] = (out.ignored[String(r.kb)] ?? 0) + 1;
    else if (!n.kb) out.noHome++;
  }
  return out;
}

export const scoresFile = (kbRoot: string) => path.join(kbRoot, "scores.json");
export function writeScores(kbRoot: string, s: Scores): void {
  fs.mkdirSync(kbRoot, { recursive: true });
  fs.writeFileSync(scoresFile(kbRoot), JSON.stringify(s, null, 2) + "\n");
}

/** REPORT.md section. Counts and ids only: no prompt text. */
export function renderScoresSection(s: Scores): string[] {
  const pct = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
  const used = s.items.filter((x) => x.surfaced).sort((a, b) => b.surfaced - a.surfaced || a.itemId.localeCompare(b.itemId)).slice(0, 10);
  const never = s.items.filter((x) => x.neverFired30d).map((x) => x.itemId);
  const code = s.items.filter((x) => x.codeViolations).map((x) => `${x.itemId} ${x.codeViolations}`);
  const sources = Object.keys(s.bySource).sort().map((src) => `${src} ${Object.entries(s.bySource[src]).map(([o, n]) => `${o} ${n}`).join(", ")}`);
  return [
    "", `## Scores (${s.windowDays} days)`, "",
    ...(used.length ? ["| Item | Surfaced | Pulled | Cited | Use | Noise | Violated | Compliance |", "|---|---|---|---|---|---|---|---|",
      ...used.map((x) => `| ${x.itemId} | ${x.surfaced} | ${x.pullRate} | ${x.cited} | ${pct(x.useRate)} | ${pct(x.noiseRate)} | ${pct(x.violationRate)} | ${pct(x.complianceRate)} |`)] : ["No items surfaced."]),
    "", `- Never fired (${never.length}): ${never.slice(0, 20).join(", ") || "none"}${never.length > 20 ? ", …" : ""}`,
    `- Tier contribution: ${Object.entries(s.tierContribution).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`,
    `- Per-agent coverage (surfaced): ${Object.entries(s.perAgentCoverage).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`,
    `- Reviewer agreement: ${pct(s.reviewerAgreement.rate)} (${s.reviewerAgreement.approved}/${s.reviewerAgreement.resolved} operator resolutions approved)`,
    `- Outcomes by source: ${sources.join("; ") || "none"} (crew and reconcile are not in the rates)`,
    `- Code violations (reconcile, not in rates): ${code.join(", ") || "none"}`,
    "", "| Domain | Writes/mo | Reads/mo | Chars per citation | Alarm |", "|---|---|---|---|---|",
    ...s.domains.map((d) => `| ${d.domain} | ${d.writesPerMonth} | ${d.readsPerMonth} | ${d.charsPerCitation ?? "n/a"} | ${d.deadDomain ? "DEAD (no activity 30d)" : ""} |`),
  ];
}

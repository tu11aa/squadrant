// GitHub reactor source: polls open PRs authored by the gh user for each repo topic
// (`owner/repo`) and emits one stable-id event per merge / close / conflict / new comment.
// A topic seen for the first time is only baselined (existing comments count as seen).
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ReactorSource, SourceError, SourceEvent } from "../types.js";

const execFileP = promisify(execFile);

/** Topics polled at once; each runs its own `gh` child processes, so keep it small. */
export const REACTOR_CONCURRENCY = 4;

/** Run `fn` over `items` with at most `limit` in flight. `fn` must not throw. */
async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

export interface PrSnapshot {
  number: number;
  title: string;
  url: string;
  /** MERGEABLE | CONFLICTING | UNKNOWN */
  mergeable: string;
  /** Comment ids of every kind (issue comment, review, inline review comment). */
  comments: Record<string, CommentInfo>;
}
export interface CommentInfo { author: string; kind: "comment" | "review" | "inline"; body: string; url: string; state?: string }

export interface TrackedPr {
  title: string;
  url: string;
  /** Last KNOWN (non-UNKNOWN) mergeable state. */
  mergeable: string;
  seenComments: string[];
  /** Count of MERGEABLE -> CONFLICTING transitions so far (event id suffix). */
  conflicts?: number;
}
export interface TopicState {
  initializedAt: string;
  prs: Record<string, TrackedPr>;
}
export interface GithubState {
  topics: Record<string, TopicState>;
}

export type PrFinal = { state: "MERGED"; by?: string; at?: string; base?: string } | { state: "CLOSED"; at?: string };

/** Pure: compare current open PRs with the stored baseline. */
export function diffPrs(
  topic: string,
  prev: TopicState,
  open: PrSnapshot[],
  finals: Record<string, PrFinal | undefined>,
  me?: string,
): { events: SourceEvent[]; next: TopicState } {
  const events: SourceEvent[] = [];
  const next: TopicState = { initializedAt: prev.initializedAt, prs: {} };
  const openNums = new Set(open.map((p) => String(p.number)));
  const idOf = (num: string, suffix: string) => `gh:${topic}#${num}:${suffix}`;

  for (const [num, tracked] of Object.entries(prev.prs)) {
    if (openNums.has(num)) continue;
    const fin = finals[num];
    if (!fin) { next.prs[num] = tracked; continue; } // can't tell yet — keep tracking
    if (fin.state === "MERGED") {
      events.push({
        id: idOf(num, fin.at ? `merged:${fin.at}` : "merged"), topic, kind: "merged", subject: `PR #${num}`, url: tracked.url,
        summary: `✅ PR #${num} MERGED${fin.base ? ` into ${fin.base}` : ""}${fin.by ? ` by ${fin.by}` : ""}${fin.at ? ` at ${fin.at}` : ""} — ${tracked.title} (${tracked.url})`,
        ...(fin.at ? { occurredAt: fin.at } : {}),
      });
    } else {
      events.push({
        id: idOf(num, fin.at ? `closed:${fin.at}` : "closed"), topic, kind: "closed", subject: `PR #${num}`, url: tracked.url,
        summary: `🚫 PR #${num} CLOSED without merge — ${tracked.title} (${tracked.url})`,
        ...(fin.at ? { occurredAt: fin.at } : {}),
      });
    }
  }

  for (const pr of open) {
    const key = String(pr.number);
    const old = prev.prs[key];
    if (!old) {
      // PR first seen after the topic baseline: adopt silently (existing comments count as seen).
      next.prs[key] = { title: pr.title, url: pr.url, mergeable: pr.mergeable, seenComments: Object.keys(pr.comments) };
      continue;
    }
    const mergeable = pr.mergeable === "UNKNOWN" ? old.mergeable : pr.mergeable;
    let conflicts = old.conflicts;
    // Only a known MERGEABLE -> CONFLICTING transition is news; from UNKNOWN/missing we adopt the first known value silently.
    if (mergeable === "CONFLICTING" && old.mergeable === "MERGEABLE") {
      conflicts = (old.conflicts ?? 0) + 1;
      events.push({
        id: idOf(key, `conflict:${conflicts}`), topic, kind: "conflict", subject: `PR #${key}`, url: pr.url,
        summary: `⚠️ PR #${key} now has MERGE CONFLICTS with its base — ${pr.title} (${pr.url})`,
      });
    }
    const seen = new Set(old.seenComments);
    const hasInline = Object.values(pr.comments).some((c) => c.kind === "inline");
    for (const [id, c] of Object.entries(pr.comments)) {
      if (seen.has(id)) continue;
      if (me && c.author === me) { seen.add(id); continue; }
      // A review submitted with only inline comments arrives as an empty COMMENTED review plus one line per
      // inline comment; the review line adds nothing, so skip it (APPROVED / CHANGES_REQUESTED / bodies stay).
      if (c.kind === "review" && c.state === "COMMENTED" && !c.body.trim() && hasInline) { seen.add(id); continue; }
      const snippet = c.body.replace(/\s+/g, " ").trim().slice(0, 240);
      const what = c.kind === "review" ? `review${c.state ? ` (${c.state})` : ""}` : c.kind === "inline" ? "inline review comment" : "comment";
      events.push({
        id: idOf(key, `comment:${id}`), topic, kind: "comment", subject: `PR #${key}`, url: c.url,
        summary: `💬 PR #${key} new ${what} from @${c.author}${snippet ? `: "${snippet}"` : ""} (${c.url})`,
      });
      seen.add(id);
    }
    next.prs[key] = { title: pr.title, url: pr.url, mergeable, seenComments: [...seen], ...(conflicts !== undefined ? { conflicts } : {}) };
  }
  return { events, next };
}

// ── gh access (injectable for tests) ──────────────────────────────────────────
export interface GhApi {
  viewer(): Promise<string>;
  /** ISO time the exhausted API rate limit resets; undefined when none is exhausted (a secondary rate limit). */
  rateLimitReset(): Promise<string | undefined>;
  repoOf(cwd: string): Promise<string>;
  listOpen(repo: string): Promise<PrSnapshot[]>;
  final(repo: string, num: number): Promise<PrFinal | undefined>;
}

async function gh(args: string[], cwd: string = process.cwd()): Promise<string> {
  try {
    const { stdout } = await execFileP("gh", args, { cwd, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (e) {
    // Ended by our own limit: gh said nothing, so the reason goes where its own words would stand.
    const err = e as Error & { killed?: boolean };
    if (err.killed) err.message = err.message.replace("\n", "\noperation timed out after 30 s\n");
    throw err;
  }
}

type RateLimit = { resources: { graphql: { remaining: number; reset: number }; core: { remaining: number; reset: number } } };

/** Pure: the reset of the exhausted resource (the later one if both are); undefined when neither is exhausted. */
export function rateLimitResetOf(r: RateLimit): string | undefined {
  const resets = [r.resources.graphql, r.resources.core].filter((x) => x.remaining === 0).map((x) => x.reset);
  return resets.length ? new Date(Math.max(...resets) * 1000).toISOString() : undefined;
}

export const realGh: GhApi = {
  async viewer() { return (await gh(["api", "user", "--jq", ".login"])).trim(); },
  async rateLimitReset() {
    return rateLimitResetOf(JSON.parse(await gh(["api", "rate_limit"])) as RateLimit);
  },
  async repoOf(cwd) {
    try { await fs.access(cwd); } catch { throw new Error(`project path not found: ${cwd}`); }
    return (await gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], cwd)).trim();
  },
  async listOpen(repo) {
    const list = JSON.parse(await gh(["pr", "list", "-R", repo, "--author", "@me", "--state", "open", "--limit", "50",
      "--json", "number,title,url,mergeable,comments,reviews"])) as Array<{
        number: number; title: string; url: string; mergeable: string;
        comments: Array<{ id: string; author: { login: string }; body: string; url: string }>;
        reviews: Array<{ id: string; author: { login: string }; body: string; state: string }>;
      }>;
    const out: PrSnapshot[] = [];
    for (const p of list) {
      const comments: Record<string, CommentInfo> = {};
      for (const c of p.comments) comments[c.id] = { author: c.author?.login ?? "unknown", kind: "comment", body: c.body, url: c.url };
      for (const r of p.reviews) comments[r.id] = { author: r.author?.login ?? "unknown", kind: "review", body: r.body, url: p.url, state: r.state };
      // Inline (line-level) review comments are not in `gh pr list`.
      const inline = JSON.parse(await gh(["api", `repos/${repo}/pulls/${p.number}/comments`, "--paginate", "--slurp"])) as
        Array<Array<{ id: number; user: { login: string }; body: string; html_url: string }>>;
      for (const c of inline.flat()) comments[`inline:${c.id}`] = { author: c.user?.login ?? "unknown", kind: "inline", body: c.body, url: c.html_url };
      out.push({ number: p.number, title: p.title, url: p.url, mergeable: p.mergeable, comments });
    }
    return out;
  },
  async final(repo, num) {
    const v = JSON.parse(await gh(["pr", "view", String(num), "-R", repo, "--json", "state,mergedAt,mergedBy,closedAt,baseRefName"])) as
      { state: string; mergedAt?: string; mergedBy?: { login: string }; closedAt?: string; baseRefName?: string };
    if (v.state === "MERGED") return { state: "MERGED", by: v.mergedBy?.login, at: v.mergedAt, base: v.baseRefName };
    if (v.state === "CLOSED") return { state: "CLOSED", at: v.closedAt };
    return undefined;
  },
};

// ── source ────────────────────────────────────────────────────────────────────
function parseState(raw: unknown): GithubState {
  const t = (raw as GithubState | null | undefined)?.topics;
  return t && typeof t === "object" ? { topics: { ...t } } : { topics: {} };
}

export function createGithubSource(api: GhApi = realGh, log: (m: string) => void = () => {}): ReactorSource {
  return {
    id: "github",
    label: "GitHub",
    async poll({ topics, live, state }) {
      const prev = parseState(state);
      const next: GithubState = { topics: {} };
      for (const t of topics) if (prev.topics[t]) next.topics[t] = prev.topics[t]; // drops topics no longer wanted
      const events: SourceEvent[] = [];
      const errors: SourceError[] = [];
      const liveTopics = live.filter((t) => topics.includes(t));
      if (liveTopics.length === 0) return { events, state: next };

      const toError = async (e: unknown, topic?: string): Promise<SourceError> => {
        const message = e instanceof Error ? e.message : String(e);
        const err: SourceError = topic ? { topic, message } : { message };
        if (/rate limit/i.test(message)) {
          err.kind = "rate_limit";
          try {
            const reset = await api.rateLimitReset();
            if (reset) err.retryAfter = reset; // none: a secondary limit, retried next tick
          } catch { /* harmless: retryAfter stays omitted */ }
        }
        return err;
      };

      // Without the viewer login our own comments would be reported and marked seen for good: poll nothing.
      let me: string;
      try { me = await api.viewer(); } catch (e) {
        const err = await toError(e);
        err.message = `gh not usable: ${err.message}`;
        log(`github: ${err.message}`);
        return { events, state: { topics: { ...next.topics } }, errors: [err] };
      }

      await mapLimit(liveTopics, REACTOR_CONCURRENCY, async (topic) => {
        try {
          const open = await api.listOpen(topic);
          const old = prev.topics[topic];
          if (!old) {
            const prs: Record<string, TrackedPr> = {};
            for (const p of open) prs[String(p.number)] = { title: p.title, url: p.url, mergeable: p.mergeable, seenComments: Object.keys(p.comments) };
            next.topics[topic] = { initializedAt: new Date().toISOString(), prs };
            log(`github: ${topic}: baseline of ${open.length} open PR(s) recorded`);
            return;
          }
          const openNums = new Set(open.map((p) => String(p.number)));
          const finals: Record<string, PrFinal | undefined> = {};
          for (const num of Object.keys(old.prs)) {
            if (!openNums.has(num)) finals[num] = await api.final(topic, Number(num)).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined);
          }
          const r = diffPrs(topic, old, open, finals, me);
          events.push(...r.events);
          next.topics[topic] = r.next;
        } catch (e) {
          errors.push(await toError(e, topic));
        }
      });
      return { events, state: next, ...(errors.length ? { errors } : {}) };
    },
  };
}

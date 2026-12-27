import * as fs from "node:fs/promises";
import * as path from "node:path";
import { poolHead, readPool } from "./pool.js";
import type { PoolEvent, ProjectCursor } from "./types.js";

const cursorPath = (stateRoot: string, project: string) =>
  path.join(stateRoot, "reactor", "projects", `${project}.json`);

export async function readCursorFile(stateRoot: string, project: string): Promise<ProjectCursor | undefined> {
  try {
    return JSON.parse(await fs.readFile(cursorPath(stateRoot, project), "utf8")) as ProjectCursor;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

export async function writeCursorFile(stateRoot: string, project: string, c: ProjectCursor): Promise<void> {
  const file = cursorPath(stateRoot, project);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(c));
  await fs.rename(`${file}.tmp`, file);
}

export async function deleteCursorFile(stateRoot: string, project: string): Promise<void> {
  await fs.rm(cursorPath(stateRoot, project), { force: true });
}

export function syncSubscriptions(
  c: ProjectCursor | undefined,
  topicsBySource: Record<string, string[]>,
  heads: Record<string, number>,
): ProjectCursor {
  const next: ProjectCursor = {
    acked: { ...heads, ...(c?.acked ?? {}) },
    since: { ...(c?.since ?? {}) },
    ...(c?.pending ? { pending: c.pending } : {}),
  };
  const live = new Set<string>();
  for (const [source, topics] of Object.entries(topicsBySource)) {
    for (const topic of topics) {
      const key = `${source}:${topic}`;
      live.add(key);
      if (!(key in next.since)) next.since[key] = heads[source] ?? 0;
    }
  }
  for (const key of Object.keys(next.since)) if (!live.has(key)) delete next.since[key];
  return next;
}

export function collect(
  c: ProjectCursor,
  topicsBySource: Record<string, string[]>,
  pools: Record<string, PoolEvent[]>,
): { events: PoolEvent[]; upTo: Record<string, number>; expired: Record<string, number> } {
  const events: PoolEvent[] = [];
  const upTo: Record<string, number> = {};
  const expired: Record<string, number> = {};
  for (const [source, pool] of Object.entries(pools)) {
    const acked = c.acked[source] ?? 0;
    const topics = new Set(topicsBySource[source] ?? []);
    upTo[source] = pool.length ? pool[pool.length - 1].seq : acked;
    if (pool.length && pool[0].seq > acked + 1) expired[source] = Math.max(0, pool[0].seq - acked - 1);
    for (const e of pool) {
      if (e.seq <= acked) continue;
      if (e.topic === "*") {
        if (topics.size > 0) events.push(e);
      } else if (topics.has(e.topic) && e.seq > (c.since[`${source}:${e.topic}`] ?? 0)) {
        events.push(e);
      }
    }
  }
  return { events, upTo, expired };
}

export function renderMessage(
  project: string,
  ownTopics: Record<string, string | undefined>,
  labels: Record<string, string>,
  events: PoolEvent[],
  expired: Record<string, number>,
): string {
  const notes = Object.entries(expired)
    .filter(([, n]) => n > 0)
    .map(([source, n]) => `(up to ${n} ${labels[source] ?? source} events expired before delivery)`);
  const sections = new Map<string, { header: string; rank: number; lines: string[] }>();
  for (const e of events) {
    const label = labels[e.source] ?? e.source;
    const own = e.topic === ownTopics[e.source];
    const header =
      e.topic === "*" ? `${label} reactor:` : own ? `${label} update for ${project}:` : `${label} update from ${e.topic}:`;
    const key = `${e.source}\x00${e.topic}`;
    let s = sections.get(key);
    if (!s) sections.set(key, (s = { header, rank: e.topic === "*" ? 0 : own ? 1 : 2, lines: [] }));
    s.lines.push(e.summary);
  }
  const ordered = [...sections.values()].sort((a, b) => a.rank - b.rank);
  const body = ordered.map((s) => [s.header, ...s.lines].join("\n")).join("\n\n");
  return notes.length ? `${notes.join("\n")}\n${body}` : body;
}

const FOLLOWED = new Set(["merged", "closed", "conflict"]);

export async function deliverProject(o: {
  stateRoot: string;
  project: string;
  topicsBySource: Record<string, string[]>;
  ownTopics: Record<string, string | undefined>;
  labels: Record<string, string>;
  isDelivered(project: string, seq: number): Promise<boolean>;
  appendCaptainMessage(project: string, text: string): Promise<number>;
  /** t35: pull requests whose state the daemon follows itself: merged, closed and in conflict are not sent. What a person wrote there is. */
  quiet?: string[];
}): Promise<{ sent: boolean; expired: Record<string, number> }> {
  const existing = await readCursorFile(o.stateRoot, o.project);
  if (existing?.pending && !(await o.isDelivered(o.project, existing.pending.mailboxSeq))) {
    return { sent: false, expired: {} };
  }

  const pools: Record<string, PoolEvent[]> = {};
  const heads: Record<string, number> = {};
  for (const source of Object.keys(o.topicsBySource)) {
    const pool = await readPool(o.stateRoot, source);
    pools[source] = pool;
    heads[source] = pool.length ? pool[pool.length - 1].seq : await poolHead(o.stateRoot, source);
  }

  let cursor = syncSubscriptions(existing, o.topicsBySource, heads);
  if (cursor.pending) {
    cursor = { acked: { ...cursor.acked, ...cursor.pending.upTo }, since: cursor.since };
  }
  const { events: all, expired } = collect(cursor, o.topicsBySource, pools);
  const about = (url: string, pr: string) => url === pr || (url.startsWith(pr) && /^[/#?]/.test(url.slice(pr.length)));
  const events = all.filter((e) => !FOLLOWED.has(e.kind) || !o.quiet?.some((pr) => !!e.url && about(e.url, pr)));
  if (events.length === 0) {
    await writeCursorFile(o.stateRoot, o.project, { acked: { ...cursor.acked, ...heads }, since: cursor.since });
    return { sent: false, expired };
  }
  const mailboxSeq = await o.appendCaptainMessage(
    o.project,
    renderMessage(o.project, o.ownTopics, o.labels, events, expired),
  );
  await writeCursorFile(o.stateRoot, o.project, { ...cursor, pending: { mailboxSeq, upTo: heads } });
  return { sent: true, expired };
}

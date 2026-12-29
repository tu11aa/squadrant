import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PoolEvent, SourceEvent } from "./types.js";
import { reportDamaged } from "@squadrant/shared";

export const POOL_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

const poolPath = (stateRoot: string, source: string) =>
  path.join(stateRoot, "reactor", "pools", `${source}.jsonl`);

async function readRaw(file: string): Promise<string> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw err;
  }
}

function parse(raw: string, file: string): PoolEvent[] {
  const out: PoolEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as PoolEvent);
    } catch (e) {
      reportDamaged("github", file, e, { torn: true }); // skip the line
    }
  }
  return out;
}

export async function readPool(stateRoot: string, source: string): Promise<PoolEvent[]> {
  return parse(await readRaw(poolPath(stateRoot, source)), poolPath(stateRoot, source));
}

const metaPath = (stateRoot: string, source: string) =>
  path.join(stateRoot, "reactor", "pools", `${source}.meta.json`);

async function readMetaHead(stateRoot: string, source: string): Promise<number> {
  try {
    const meta = JSON.parse(await fs.readFile(metaPath(stateRoot, source), "utf8")) as { head?: number };
    return typeof meta.head === "number" ? meta.head : 0;
  } catch (e) {
    reportDamaged("github", metaPath(stateRoot, source), e, { stateRoot });
    return 0;
  }
}

const maxSeq = (events: PoolEvent[]) => events.reduce((max, e) => Math.max(max, e.seq), 0);

/** Last assigned seq. The sidecar keeps it monotonic after compaction empties the pool. */
export async function poolHead(stateRoot: string, source: string): Promise<number> {
  const [meta, events] = await Promise.all([readMetaHead(stateRoot, source), readPool(stateRoot, source)]);
  return Math.max(meta, maxSeq(events));
}

export async function appendEvents(
  stateRoot: string,
  source: string,
  events: SourceEvent[],
  now: Date,
): Promise<PoolEvent[]> {
  const file = poolPath(stateRoot, source);
  let raw = await readRaw(file);
  if (raw && !raw.endsWith("\n")) {
    // Drop a torn trailing fragment so the next line is not fused onto it.
    raw = raw.slice(0, raw.lastIndexOf("\n") + 1);
    await fs.truncate(file, Buffer.byteLength(raw));
  }
  const existing = parse(raw, file);
  const seen = new Set(existing.map((e) => e.id));
  let seq = Math.max(await readMetaHead(stateRoot, source), maxSeq(existing));
  const added: PoolEvent[] = [];
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    added.push({ ...e, seq: ++seq, source, at: now.toISOString() });
  }
  if (added.length === 0) return added;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, added.map((e) => JSON.stringify(e) + "\n").join(""));
  const meta = metaPath(stateRoot, source);
  await fs.writeFile(`${meta}.tmp`, JSON.stringify({ head: seq }));
  await fs.rename(`${meta}.tmp`, meta);
  return added;
}

export async function compactPool(
  stateRoot: string,
  source: string,
  keepAfterSeq: number,
  now: Date,
  maxAgeMs: number = POOL_MAX_AGE_MS,
): Promise<number> {
  const file = poolPath(stateRoot, source);
  const events = await readPool(stateRoot, source);
  const cutoff = now.getTime() - maxAgeMs;
  const kept = events.filter((e) => e.seq > keepAfterSeq && Date.parse(e.at) >= cutoff);
  const dropped = events.length - kept.length;
  if (dropped === 0) return 0;
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, kept.map((e) => JSON.stringify(e) + "\n").join(""));
  await fs.rename(tmp, file);
  return dropped;
}

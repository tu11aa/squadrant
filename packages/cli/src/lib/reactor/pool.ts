import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PoolEvent, SourceEvent } from "./types.js";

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

function parse(raw: string): PoolEvent[] {
  const out: PoolEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as PoolEvent);
    } catch {
      // torn or corrupt line: skip
    }
  }
  return out;
}

export async function readPool(stateRoot: string, source: string): Promise<PoolEvent[]> {
  return parse(await readRaw(poolPath(stateRoot, source)));
}

export async function poolHead(stateRoot: string, source: string): Promise<number> {
  const events = await readPool(stateRoot, source);
  return events.reduce((max, e) => Math.max(max, e.seq), 0);
}

export async function appendEvents(
  stateRoot: string,
  source: string,
  events: SourceEvent[],
  now: Date,
): Promise<PoolEvent[]> {
  const file = poolPath(stateRoot, source);
  const raw = await readRaw(file);
  if (raw && !raw.endsWith("\n")) {
    // Drop a torn trailing fragment so the next line is not fused onto it.
    const keep = Buffer.byteLength(raw.slice(0, raw.lastIndexOf("\n") + 1));
    await fs.truncate(file, keep);
  }
  const existing = parse(raw);
  const seen = new Set(existing.map((e) => e.id));
  let seq = existing.reduce((max, e) => Math.max(max, e.seq), 0);
  const added: PoolEvent[] = [];
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    added.push({ ...e, seq: ++seq, source, at: now.toISOString() });
  }
  if (added.length === 0) return added;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, added.map((e) => JSON.stringify(e) + "\n").join(""));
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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { appendEvents, compactPool, poolHead, readPool } from "../pool.js";

const ev = (id: string) => ({ id, topic: "acme/app", kind: "pr.comment", summary: id });

describe("reactor pool", () => {
  let root: string;
  const file = () => path.join(root, "reactor", "pools", "github.jsonl");
  const now = new Date("2026-12-01T00:00:00Z");

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "pool-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("appends with sequential seqs, source and at", async () => {
    const out = await appendEvents(root, "github", [ev("a"), ev("b")], now);
    expect(out.map((e) => e.seq)).toEqual([1, 2]);
    expect(out[0].source).toBe("github");
    expect(out[0].at).toBe(now.toISOString());
    expect(await poolHead(root, "github")).toBe(2);
  });

  it("skips ids already in the pool or repeated in the batch", async () => {
    await appendEvents(root, "github", [ev("a")], now);
    const out = await appendEvents(root, "github", [ev("a"), ev("b"), ev("b")], now);
    expect(out.map((e) => e.id)).toEqual(["b"]);
    expect((await readPool(root, "github")).length).toBe(2);
  });

  it("heals a torn trailing line before appending", async () => {
    await appendEvents(root, "github", [ev("a"), ev("b")], now);
    fs.appendFileSync(file(), '{"seq":3,"id":');
    expect((await readPool(root, "github")).length).toBe(2);
    await appendEvents(root, "github", [ev("c")], now);
    const pool = await readPool(root, "github");
    expect(pool.map((e) => [e.seq, e.id])).toEqual([[1, "a"], [2, "b"], [3, "c"]]);
  });

  it("compacts by acked seq and age, keeping seqs", async () => {
    await appendEvents(root, "github", [ev("a"), ev("b")], now);
    expect(await compactPool(root, "github", 1, now)).toBe(1);
    const pool = await readPool(root, "github");
    expect(pool.map((e) => e.seq)).toEqual([2]);
    expect(await poolHead(root, "github")).toBe(2);

    const old = new Date(now.getTime() - 8 * 24 * 3600 * 1000);
    await appendEvents(root, "github", [ev("c")], old);
    expect(await compactPool(root, "github", 0, now)).toBe(1);
    expect((await readPool(root, "github")).map((e) => e.id)).toEqual(["b"]);
  });

  it("does not rewrite when nothing is dropped", async () => {
    await appendEvents(root, "github", [ev("a")], now);
    const before = fs.statSync(file()).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    expect(await compactPool(root, "github", 0, now)).toBe(0);
    expect(fs.statSync(file()).mtimeMs).toBe(before);
  });
});

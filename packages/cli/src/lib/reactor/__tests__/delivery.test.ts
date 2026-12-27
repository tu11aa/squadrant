import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collect,
  deleteCursorFile,
  deliverProject,
  readCursorFile,
  renderMessage,
  syncSubscriptions,
  writeCursorFile,
} from "../delivery.js";
import { appendEvents } from "../pool.js";
import type { PoolEvent, ProjectCursor } from "../types.js";

const ev = (seq: number, topic: string, extra: Partial<PoolEvent> = {}): PoolEvent => ({
  seq,
  source: "github",
  at: "2026-12-01T00:00:00.000Z",
  id: `gh:${topic}#${seq}`,
  topic,
  kind: "pr.comment",
  summary: `s${seq} ${topic}`,
  ...extra,
});

describe("syncSubscriptions", () => {
  it("seeds a missing cursor at head, tracks added and removed topics", () => {
    const c = syncSubscriptions(undefined, { github: ["acme/app"] }, { github: 5 });
    expect(c).toEqual({ acked: { github: 5 }, since: { "github:acme/app": 5 } });
    const c2 = syncSubscriptions(c, { github: ["acme/app", "acme/core"] }, { github: 9 });
    expect(c2.since).toEqual({ "github:acme/app": 5, "github:acme/core": 9 });
    expect(syncSubscriptions({ acked: {}, since: {} }, { github: ["acme/app"] }, { github: 9 }).acked).toEqual({ github: 9 });
    const c3 = syncSubscriptions(c2, { github: ["acme/app"] }, { github: 9 });
    expect(c3.since).toEqual({ "github:acme/app": 5 });
  });
});

describe("collect", () => {
  const cursor: ProjectCursor = { acked: { github: 2 }, since: { "github:acme/app": 3, "github:acme/core": 0 } };
  it("skips other topics, acked and pre-subscription events", () => {
    const pool = [ev(1, "acme/app"), ev(3, "acme/app"), ev(4, "acme/app"), ev(5, "other/x"), ev(6, "acme/core")];
    const r = collect(cursor, { github: ["acme/app", "acme/core"] }, { github: pool });
    expect(r.events.map((e) => e.seq)).toEqual([4, 6]);
    expect(r.upTo).toEqual({ github: 6 });
  });
  it("reports expired events and keeps acked as upTo for an empty pool", () => {
    const r = collect(cursor, { github: ["acme/app"] }, { github: [ev(6, "acme/app")] });
    expect(r.expired).toEqual({ github: 3 });
    expect(collect(cursor, { github: ["acme/app"] }, { github: [] }).upTo).toEqual({ github: 2 });
  });
  it("matches source-wide * events by acked only", () => {
    const r = collect(cursor, { github: ["acme/app"] }, { github: [ev(3, "*", { kind: "reactor.health" })] });
    expect(r.events.map((e) => e.seq)).toEqual([3]);
    expect(collect(cursor, {}, { github: [ev(3, "*")] }).events).toEqual([]);
  });
});

describe("renderMessage", () => {
  const labels = { github: "GitHub" };
  it("uses the legacy header for own-topic only events", () => {
    const m = renderMessage("app", { github: "acme/app" }, labels, [ev(4, "acme/app")], {});
    expect(m).toBe("GitHub update for app:\ns4 acme/app");
  });
  it("puts own first, then others, with * first of all and an expired note", () => {
    const m = renderMessage(
      "app",
      { github: "acme/app" },
      labels,
      [ev(4, "acme/core"), ev(5, "acme/app"), ev(6, "*", { summary: "down" })],
      { github: 2 },
    );
    expect(m.split("\n")).toEqual([
      "(up to 2 GitHub events expired before delivery)",
      "GitHub reactor:",
      "down",
      "",
      "GitHub update for app:",
      "s5 acme/app",
      "",
      "GitHub update from acme/core:",
      "s4 acme/core",
    ]);
  });
});

describe("deliverProject", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "deliv-"));
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  const add = (topic: string, id: string) =>
    appendEvents(root, "github", [{ id, topic, kind: "k", summary: id }], new Date());
  const run = (over: Record<string, unknown> = {}) => {
    const sent: string[] = [];
    const o = {
      stateRoot: root,
      project: "app",
      topicsBySource: { github: ["acme/app"] },
      ownTopics: { github: "acme/app" },
      labels: { github: "GitHub" },
      isDelivered: async () => true,
      appendCaptainMessage: async (_p: string, t: string) => (sent.push(t), 7),
      ...over,
    };
    return { sent, go: () => deliverProject(o as Parameters<typeof deliverProject>[0]) };
  };

  it("leaves out what became of a quiet pull request, for good, but never what a person wrote there", async () => {
    await run().go();
    const url = "https://github.com/acme/app/pull/1";
    await appendEvents(root, "github", [
      { id: "m", topic: "acme/app", kind: "merged", summary: "merged", url },
      { id: "c", topic: "acme/app", kind: "comment", summary: "comment", url: `${url}#issuecomment-5` },
      { id: "o", topic: "acme/app", kind: "merged", summary: "other", url: `${url}0` },
    ], new Date());
    const r = run({ quiet: [url] });
    await r.go();
    expect(r.sent[0]).toContain("other");
    expect(r.sent[0]).toContain("comment"); expect(r.sent[0]).not.toMatch(/\nmerged/);
    await add("acme/app", "later");
    const r2 = run();
    await r2.go();
    expect(r2.sent[0]).not.toMatch(/\nmerged/);
  });

  it("starts at head on first run (no backlog)", async () => {
    await add("acme/app", "old");
    const r = run();
    await r.go();
    expect(r.sent).toEqual([]);
    expect((await readCursorFile(root, "app"))?.acked).toEqual({ github: 1 });
  });

  it("sends one message then waits on an undelivered receipt", async () => {
    await run().go();
    await add("acme/app", "a");
    await add("acme/app", "b");
    const r = run({ isDelivered: async () => false });
    expect(await r.go()).toEqual({ sent: true, expired: {} });
    expect(r.sent).toHaveLength(1);
    const after = await readCursorFile(root, "app");
    expect(after?.pending).toEqual({ mailboxSeq: 7, upTo: { github: 2 } });
    await add("acme/app", "c");
    const r2 = run({ isDelivered: async () => false });
    expect(await r2.go()).toEqual({ sent: false, expired: {} });
    expect(r2.sent).toEqual([]);
    expect(await readCursorFile(root, "app")).toEqual(after);
  });

  it("acks on a delivered receipt and sends new events", async () => {
    await run().go();
    await add("acme/app", "a");
    await run().go();
    await add("acme/app", "b");
    const r = run();
    await r.go();
    expect(r.sent).toHaveLength(1);
    const c = await readCursorFile(root, "app");
    expect(c?.acked).toEqual({ github: 1 });
    expect(c?.pending).toEqual({ mailboxSeq: 7, upTo: { github: 2 } });
  });

  it("acks directly when a delivered receipt leaves nothing new", async () => {
    await run().go();
    await add("acme/app", "a");
    await run().go();
    await run().go();
    const c = await readCursorFile(root, "app");
    expect(c).toMatchObject({ acked: { github: 1 } });
    expect(c?.pending).toBeUndefined();
  });

  it("leaves the cursor untouched when the mailbox append throws", async () => {
    await run().go();
    await add("acme/app", "a");
    const before = await readCursorFile(root, "app");
    const r = run({
      appendCaptainMessage: async () => {
        throw new Error("boom");
      },
    });
    await expect(r.go()).rejects.toThrow("boom");
    expect(await readCursorFile(root, "app")).toEqual(before);
  });

  it("does not replay * events for a source new to an existing cursor", async () => {
    await writeCursorFile(root, "app", { acked: {}, since: {} });
    await appendEvents(root, "github", [
      ...[1, 2, 3, 4].map((n) => ({ id: "x" + n, topic: "acme/app", kind: "k", summary: "x" })),
      { id: "h", topic: "*", kind: "reactor.health", summary: "down" },
    ], new Date());
    const r = run();
    expect(await r.go()).toEqual({ sent: false, expired: {} });
    expect(r.sent).toEqual([]);
    expect((await readCursorFile(root, "app"))?.acked).toEqual({ github: 5 });
  });

  it("write/read/delete round trip", async () => {
    await writeCursorFile(root, "p", { acked: {}, since: {} });
    expect(await readCursorFile(root, "p")).toEqual({ acked: {}, since: {} });
    await deleteCursorFile(root, "p");
    expect(await readCursorFile(root, "p")).toBeUndefined();
    await expect(deleteCursorFile(root, "p")).resolves.toBeUndefined();
  });
});

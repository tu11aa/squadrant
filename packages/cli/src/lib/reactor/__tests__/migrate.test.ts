import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDefaultConfig } from "@squadrant/shared";
import { runMigration } from "../migrate.js";
import { runReactorTick } from "../tick.js";
import { createGithubSource, type GhApi, type PrSnapshot } from "../sources/github.js";
import { readCursorFile } from "../delivery.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "reactor-migrate-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const legacyFile = (p: string) => path.join(dir, "github-reactor", `${p}.json`);
const stateFile = () => path.join(dir, "reactor", "sources", "github.state.json");
const exists = (f: string) => fs.access(f).then(() => true, () => false);
async function legacy(project: string, initializedAt: string, extra: Record<string, unknown> = {}) {
  await fs.mkdir(path.join(dir, "github-reactor"), { recursive: true });
  await fs.writeFile(
    legacyFile(project),
    JSON.stringify({
      initializedAt,
      prs: { "7": { title: "t", url: "u7", mergeable: "MERGEABLE", seenComments: ["a"] } },
      ...extra,
    }),
  );
}
const run = (ownTopics: Record<string, string | null | undefined>, projects = Object.keys(ownTopics)) =>
  runMigration({ stateRoot: dir, ownTopics, projects, log: () => {} });

describe("runMigration", () => {
  it("imports state and pending, renames the file, and a later tick sends only new comments", async () => {
    await legacy("p1", "2026-11-01T00:00:00.000Z", { pendingSeq: 4 });
    const { blocked } = await run({ p1: "acme/app" });
    expect(blocked.size).toBe(0);
    const state = JSON.parse(await fs.readFile(stateFile(), "utf8"));
    expect(state.topics["acme/app"].prs["7"].seenComments).toEqual(["a"]);
    expect(state.topics["acme/app"].initializedAt).toBe("2026-11-01T00:00:00.000Z");
    expect((await readCursorFile(dir, "p1"))?.pending?.mailboxSeq).toBe(4);
    expect(await exists(legacyFile("p1"))).toBe(false);
    expect(await exists(legacyFile("p1") + ".migrated")).toBe(true);

    const config = getDefaultConfig();
    config.projects = { p1: { path: "/fake/p1", captainName: "p1", spokeVault: "", host: "" } };
    config.reactor = { enabled: true };
    const snap = (comments: PrSnapshot["comments"]): PrSnapshot => ({ number: 7, title: "t", url: "u7", mergeable: "MERGEABLE", comments });
    const cm = (author: string, body: string) => ({ author, kind: "comment" as const, body, url: "c" });
    let open = [snap({ a: cm("bob", "old"), b: cm("amy", "new one") })];
    const api: GhApi = {
      viewer: async () => "me",
      rateLimitReset: async () => new Date(0).toISOString(),
      repoOf: async () => "acme/app",
      listOpen: async () => open,
      final: async () => undefined,
    };
    const sent: string[] = [];
    let delivered = false;
    const tick = () =>
      runReactorTick({
        stateRoot: dir,
        config,
        loadOverride: () => ({}),
        isOpen: async () => true,
        appendCaptainMessage: async (_p, text) => {
          sent.push(text);
          return 5;
        },
        isDelivered: async (_p, seq) => delivered && seq <= 4,
        sources: [createGithubSource(api)],
        repoOf: async () => "acme/app",
      });
    await tick();
    expect(sent).toHaveLength(0); // receipt for seq 4 not confirmed yet
    delivered = true;
    open = [snap({ a: cm("bob", "old"), b: cm("amy", "new one") })];
    await tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("new one");
    expect(sent[0]).not.toContain("old");
  });

  it("blocks an unresolved project, leaves its file, and migrates once resolved", async () => {
    await legacy("p1", "2026-11-01T00:00:00.000Z");
    const first = await run({ p1: undefined });
    expect([...first.blocked]).toEqual(["p1"]);
    expect(await exists(legacyFile("p1"))).toBe(true);
    expect(await exists(stateFile())).toBe(false);
    const second = await run({ p1: "acme/app" });
    expect(second.blocked.size).toBe(0);
    expect(await exists(legacyFile("p1") + ".migrated")).toBe(true);
    expect(await exists(stateFile())).toBe(true);
  });

  it("renames a non-GitHub project's file without importing", async () => {
    await legacy("p1", "2026-11-01T00:00:00.000Z");
    await run({ p1: null });
    expect(await exists(legacyFile("p1") + ".migrated")).toBe(true);
    expect(await exists(stateFile())).toBe(false);
  });

  it("keeps the newer initializedAt when two projects share a repo", async () => {
    await legacy("p1", "2026-11-01T00:00:00.000Z");
    await legacy("p2", "2026-11-05T00:00:00.000Z");
    await run({ p1: "acme/app", p2: "acme/app" });
    const state = JSON.parse(await fs.readFile(stateFile(), "utf8"));
    expect(state.topics["acme/app"].initializedAt).toBe("2026-11-05T00:00:00.000Z");
  });

  it("leaves an existing cursor alone", async () => {
    await legacy("p1", "2026-11-01T00:00:00.000Z", { pendingSeq: 4 });
    await fs.mkdir(path.join(dir, "reactor", "cursors"), { recursive: true });
    const { writeCursorFile } = await import("../delivery.js");
    await writeCursorFile(dir, "p1", { acked: {}, since: { "github:acme/app": 0 } });
    await run({ p1: "acme/app" });
    expect((await readCursorFile(dir, "p1"))?.pending).toBeUndefined();
    expect(await exists(legacyFile("p1") + ".migrated")).toBe(true);
  });

  it("does not touch a legacy file for a project not in config", async () => {
    await legacy("gone", "2026-11-01T00:00:00.000Z");
    await run({ p1: "acme/app" }, ["p1"]);
    expect(await exists(legacyFile("gone"))).toBe(true);
  });
});

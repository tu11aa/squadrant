// #1292: a parked thread's decision is also a decision document, written by the CLI and by the daemon.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const env = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/sq-ddoc-${process.pid}-${Date.now()}`;
  const prev = process.env.SQUADRANT_CONFIG;
  process.env.SQUADRANT_CONFIG = `${dir}/config.json`; // read when shared is imported
  return { dir, prev };
});

import { getDefaultConfig, stateRoot, workspaceRoot } from "@squadrant/shared";
import { allRoots, loadKinds, newPath, type Ctx } from "@squadrant/workspace-catalog";
import { readThread, sendRequest, writeThread, type ThreadRecord } from "@squadrant/core";
import type { DaemonCmux } from "@squadrant/workspaces";
import { saveDecisionDocument } from "../lib/thread-decision-doc.js";
import { runThreadPark } from "../commands/thread.js";
import { startSquadrantd } from "../squadrantd.js";

fs.mkdirSync(env.dir, { recursive: true });
fs.writeFileSync(path.join(env.dir, "config.json"), JSON.stringify({ ...getDefaultConfig(), projects: { app: { path: env.dir } } }));
process.on("exit", () => fs.rmSync(env.dir, { recursive: true, force: true }));

const decisions = () => path.join(workspaceRoot(), "app", "artifacts", "decisions");
const docs = () => (fs.existsSync(decisions()) ? fs.readdirSync(decisions()).sort() : []);
const rec = (over: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id: "auth-cache", project: "app", topic: "Auth cache", crews: [], state: "open", agent: "claude", mode: "fork",
  forkedAt: "2026-12-09T09:00:00Z", lastActiveAt: "2026-12-09T09:00:00Z", decisions: [], ...over,
});
const DECISION = JSON.stringify({ question: "Cache?", decision: "Yes, 10 min" });

beforeEach(() => fs.rmSync(path.join(workspaceRoot(), "app"), { recursive: true, force: true }));

describe("saveDecisionDocument", () => {
  it("writes where 'workspace new --kind decision' would, and never overwrites", () => {
    const kinds = loadKinds(undefined, { create: false });
    const expected = newPath({ kinds, roots: allRoots(kinds, ["app"]), now: () => new Date() } as Ctx, { kind: "decision", project: "app", title: "Auth cache" });
    const first = saveDecisionDocument("app", "Auth cache", "one");
    expect(first).toBe(expected);
    const second = saveDecisionDocument("app", "Auth cache", "two");
    expect(second).not.toBe(first);
    expect([fs.readFileSync(first, "utf8"), fs.readFileSync(second, "utf8")]).toEqual(["one", "two"]);
  });

  it("throws for a project squadrant does not know", () => {
    expect(() => saveDecisionDocument("nope", "x", "y")).toThrow(/unknown project/);
  });
});

describe("park writes the document", () => {
  it("tab thread parked from the CLI", async () => {
    writeThread(stateRoot(), rec());
    await runThreadPark("app", "auth-cache", DECISION);
    expect(docs()).toHaveLength(1);
    expect(fs.readFileSync(path.join(decisions(), docs()[0]), "utf8")).toContain("Yes, 10 min");
  });

  describe("pane thread parked through the daemon", () => {
    let stop: (() => void) | undefined;
    let dir: string;
    afterEach(() => { stop?.(); fs.rmSync(dir, { recursive: true, force: true }); });

    it("writes it too", async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "ddoc-"));
      const root = path.join(dir, "s");
      const sock = path.join(dir, "c.sock");
      writeThread(root, rec({ surface: "pane", agentId: "ag-1" }));
      const cmux = { send: async () => {}, listSurfaces: async () => [], readScreen: async () => null, isAvailable: async () => true, findWorkspaceId: async () => null } as unknown as DaemonCmux;
      stop = startSquadrantd({ stateRoot: root, sockPath: sock, sweepMs: 0, daemonCmux: cmux }).stop;
      await vi.waitFor(() => expect(fs.existsSync(sock)).toBe(true));
      expect(await sendRequest(sock, { kind: "plugin-thread-park", project: "app", id: "auth-cache", decision: DECISION })).toMatchObject({ parked: true });
      expect(readThread(root, "app", "auth-cache")?.state).toBe("parked");
      expect(docs()).toHaveLength(1);
    });
  });
});

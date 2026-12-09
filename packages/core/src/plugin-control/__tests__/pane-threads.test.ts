import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openPaneThread, parkPaneThread, closePaneThread, markPaneThreadLost, openPaneRecords, threadEventHandler } from "../pane-threads.js";
import { readThread, writeThread, planResume, type ThreadRecord } from "../../threads.js";
import type { PluginOffer, PluginResult, PluginRoute, PluginTarget } from "../types.js";

let root: string;
let ws: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pane-threads-state-"));
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "pane-threads-ws-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(ws, { recursive: true, force: true });
});

const NOW = new Date("2026-12-09T10:00:00Z");

function fakeRoute(offerFor: (verb: string) => PluginOffer | Promise<PluginOffer>) {
  const offers: Array<{ target: PluginTarget; verb: string; args: unknown }> = [];
  const route: PluginRoute = {
    offer: async (target, req) => { offers.push({ target, verb: req.verb, args: (req as { args: unknown }).args }); return offerFor(req.verb); },
    answering: () => undefined,
    moduleState: () => undefined,
  };
  return { route, offers };
}
const picked = (r: PluginResult): PluginOffer => ({ picked: true, result: Promise.resolve(r), dropped: new Promise(() => {}) });

function openDeps(route: PluginRoute, over: Record<string, unknown> = {}) {
  const logs: string[] = [];
  return { deps: { route, stateRoot: root, maxThreads: 3, now: () => NOW, log: (l: string) => logs.push(l), ...over }, logs };
}
function paneDeps(route: PluginRoute) {
  const logs: string[] = [];
  return { deps: { route, stateRoot: root, workspaceDir: ws, now: () => NOW, log: (l: string) => logs.push(l) }, logs };
}

const input = { project: "app", topic: "Auth cache", crews: ["crew-a"], captainSessionId: "cap-1" };
const rec = (over: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id: "auth-cache", project: "app", topic: "Auth cache", crews: [], state: "open", agent: "claude", mode: "fork", surface: "pane",
  agentId: "ag-1", sessionId: "cap-1", captainSessionId: "cap-1", forkedAt: "2026-12-09T09:00:00Z", lastActiveAt: "2026-12-09T09:00:00Z", decisions: [], ...over,
});
const DECISION = JSON.stringify({ question: "Cache?", decision: "Yes, 10 min", reasons: ["p95"], rejected: [], actions: [] });

function inbox(project: string): Array<{ kind: string; message: string }> {
  const f = path.join(root, "inbox", `${project}.log`);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
}
const handoff = (): string[] => {
  const f = path.join(ws, "handoff.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf-8")).session.decisions : [];
};

describe("openPaneThread", () => {
  it("writes the pane record on a done result and offers thread.open to the captain", async () => {
    const { route, offers } = fakeRoute(() => picked({ status: "done", detail: { agentId: "ag-1", sessionId: "sess-9" } }));
    const out = await openPaneThread(input, openDeps(route).deps);
    expect(out.opened).toBe(true);
    const saved = readThread(root, "app", "auth-cache")!;
    expect(saved).toMatchObject({ state: "open", mode: "fork", surface: "pane", agentId: "ag-1", captainSessionId: "cap-1", sessionId: "sess-9", crews: ["crew-a"] });
    expect(offers[0]).toMatchObject({ target: { role: "captain", project: "app" }, verb: "thread.open" });
    expect((offers[0].args as { threadId: string; prompt: string }).threadId).toBe("auth-cache");
    expect((offers[0].args as { prompt: string }).prompt).toContain("/park");
  });

  it.each(["off", "not-answering", "not-picked"] as const)("passes why=%s through and writes nothing", async (why) => {
    const { route } = fakeRoute(() => ({ picked: false, why }));
    expect(await openPaneThread(input, openDeps(route).deps)).toEqual({ opened: false, why });
    expect(readThread(root, "app", "auth-cache")).toBeUndefined();
  });

  it("a failed or rejected result is not opened and writes no record", async () => {
    for (const status of ["failed", "rejected"] as const) {
      const { route } = fakeRoute(() => picked({ status, reason: "boom" }));
      expect(await openPaneThread(input, openDeps(route).deps)).toEqual({ opened: false, why: "boom" });
    }
    expect(readThread(root, "app", "auth-cache")).toBeUndefined();
  });

  it("throws when the cap is reached, without offering", async () => {
    for (const id of ["a", "b", "c"]) writeThread(root, rec({ id }));
    const { route, offers } = fakeRoute(() => picked({ status: "done", detail: { agentId: "x" } }));
    await expect(openPaneThread(input, openDeps(route).deps)).rejects.toThrow(/Thread cap reached/);
    expect(offers).toEqual([]);
  });

  it("times out as unknown, and a late done still writes the record", async () => {
    let finish!: (r: PluginResult) => void;
    const result = new Promise<PluginResult>((r) => { finish = r; });
    const { route } = fakeRoute(() => ({ picked: true, result, dropped: new Promise(() => {}) }));
    const { deps, logs } = openDeps(route, { resultWaitMs: 10 });
    expect(await openPaneThread(input, deps)).toEqual({ opened: "unknown" });
    expect(readThread(root, "app", "auth-cache")).toBeUndefined();
    expect(logs.join("\n")).toMatch(/unknown/);
    finish({ status: "done", detail: { agentId: "ag-late" } });
    await vi.waitFor(() => expect(readThread(root, "app", "auth-cache")?.agentId).toBe("ag-late"));
  });
});

describe("parkPaneThread", () => {
  it("parks once: one handoff line, one captain message, then offers thread.close", async () => {
    writeThread(root, rec());
    const { route, offers } = fakeRoute(() => picked({ status: "done" }));
    const { deps } = paneDeps(route);
    expect(await parkPaneThread("app", "auth-cache", DECISION, deps)).toMatchObject({ parked: true });
    expect(readThread(root, "app", "auth-cache")?.state).toBe("parked");
    expect(handoff()).toHaveLength(1);
    expect(inbox("app")).toHaveLength(1);
    expect(offers.map((o) => o.verb)).toEqual(["thread.close"]);
    expect(await parkPaneThread("app", "auth-cache", DECISION, deps)).toEqual({ parked: false, reason: "not open" });
    expect(handoff()).toHaveLength(1);
    expect(inbox("app")).toHaveLength(1);
  });

  it("a concurrent double park delivers once", async () => {
    writeThread(root, rec());
    const { route } = fakeRoute(() => picked({ status: "done" }));
    const { deps } = paneDeps(route);
    const rs = await Promise.all([parkPaneThread("app", "auth-cache", DECISION, deps), parkPaneThread("app", "auth-cache", DECISION, deps)]);
    expect(rs.filter((r) => r.parked)).toHaveLength(1);
    expect(inbox("app")).toHaveLength(1);
    expect(handoff()).toHaveLength(1);
  });

  it("an invalid decision is refused and leaves the thread open", async () => {
    writeThread(root, rec());
    const { route } = fakeRoute(() => picked({ status: "done" }));
    const r = await parkPaneThread("app", "auth-cache", "not json", paneDeps(route).deps);
    expect(r).toMatchObject({ parked: false });
    expect(readThread(root, "app", "auth-cache")?.state).toBe("open");
    expect(inbox("app")).toEqual([]);
  });

  it("a failing module close is logged and never throws", async () => {
    writeThread(root, rec());
    const { route } = fakeRoute(() => picked({ status: "failed", reason: "gone" }));
    const { deps, logs } = paneDeps(route);
    expect(await parkPaneThread("app", "auth-cache", DECISION, deps)).toMatchObject({ parked: true });
    await vi.waitFor(() => expect(logs.join("\n")).toMatch(/could not close.*gone/));
  });
});

describe("closePaneThread", () => {
  it("marks the thread closed and offers thread.close", async () => {
    writeThread(root, rec());
    const { route, offers } = fakeRoute(() => picked({ status: "done" }));
    await closePaneThread("app", "auth-cache", paneDeps(route).deps);
    expect(readThread(root, "app", "auth-cache")?.state).toBe("closed");
    expect(offers.map((o) => o.verb)).toEqual(["thread.close"]);
  });
});

describe("markPaneThreadLost", () => {
  it("parks the record without a decision, tells the captain once, and resumes fresh", async () => {
    writeThread(root, rec());
    const { route } = fakeRoute(() => picked({ status: "done" }));
    const { deps } = paneDeps(route);
    expect(await markPaneThreadLost("app", "auth-cache", "ag-1", "agent exited", deps)).toBe(true);
    const saved = readThread(root, "app", "auth-cache")!;
    expect(saved.state).toBe("parked");
    expect(saved.decisions).toEqual([]);
    expect(inbox("app").map((e) => e.message)).toEqual(["💬 Thread auth-cache (Auth cache) lost its pane: agent exited. Resume it with: squadrant thread resume app auth-cache"]);
    expect(planResume(saved, NOW.getTime())).toBe("fresh");
    expect(await markPaneThreadLost("app", "auth-cache", "ag-1", "again", deps)).toBe(false);
    expect(inbox("app")).toHaveLength(1);
  });

  it("is a no-op for a wrong agentId or a tab record", async () => {
    writeThread(root, rec());
    writeThread(root, rec({ id: "tab-one", surface: undefined }));
    const { route } = fakeRoute(() => picked({ status: "done" }));
    const { deps } = paneDeps(route);
    expect(await markPaneThreadLost("app", "auth-cache", "other", "x", deps)).toBe(false);
    expect(await markPaneThreadLost("app", "tab-one", "ag-1", "x", deps)).toBe(false);
    expect(inbox("app")).toEqual([]);
  });
});

describe("threadEventHandler and openPaneRecords", () => {
  const park = (over: Record<string, unknown> = {}) => ({ kind: "thread.park" as const, project: "app", threadId: "auth-cache", agentId: "ag-1", decision: DECISION, isNewest: true, ...over });
  function handler() {
    const { route } = fakeRoute(() => picked({ status: "done" }));
    return threadEventHandler({ route, stateRoot: root, now: () => NOW, log: () => {}, workspaceDir: () => ws });
  }

  it("a genuine park delivers one message", async () => {
    writeThread(root, rec());
    expect(await handler()(park())).toEqual({ ok: true });
    expect(inbox("app")).toHaveLength(1);
  });

  it.each([
    ["wrong agentId", park({ agentId: "forged" }), () => {}],
    ["not newest", park({ isNewest: false }), () => {}],
    ["other project", park({ project: "other" }), () => {}],
    ["tab record", park(), () => writeThread(root, rec({ surface: "tab" }))],
    ["parked record", park(), () => writeThread(root, rec({ state: "parked" }))],
  ])("forged park (%s) delivers nothing", async (_n, ev, mutate) => {
    writeThread(root, rec());
    mutate();
    const r = await handler()(ev);
    expect(r.ok).toBe(false);
    expect(inbox("app")).toEqual([]);
    expect(inbox("other")).toEqual([]);
    expect(handoff()).toEqual([]);
  });

  it("a lost event marks the thread parked; a forged one does not", async () => {
    writeThread(root, rec());
    const lost = { kind: "thread.lost" as const, project: "app", threadId: "auth-cache", agentId: "forged", reason: "gone", isNewest: true };
    expect((await handler()(lost)).ok).toBe(false);
    expect(readThread(root, "app", "auth-cache")?.state).toBe("open");
    expect(await handler()({ ...lost, agentId: "ag-1" })).toEqual({ ok: true });
    expect(readThread(root, "app", "auth-cache")?.state).toBe("parked");
  });

  it("openPaneRecords lists only open pane threads", () => {
    writeThread(root, rec());
    writeThread(root, rec({ id: "parked-one", state: "parked" }));
    writeThread(root, rec({ id: "tab-one", surface: undefined, agentId: undefined }));
    expect(openPaneRecords(root, "app")).toEqual([{ threadId: "auth-cache", agentId: "ag-1", topic: "Auth cache" }]);
  });
});

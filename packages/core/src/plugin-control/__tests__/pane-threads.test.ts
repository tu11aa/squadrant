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

  it("a rejected result (the module started no fork) is not opened and removes the placeholder", async () => {
    const { route } = fakeRoute(() => picked({ status: "rejected", reason: "fork refused: depth" }));
    expect(await openPaneThread(input, openDeps(route).deps)).toEqual({ opened: false, why: "fork refused: depth" });
    expect(readThread(root, "app", "auth-cache")).toBeUndefined();
  });

  it.each([
    ["failed", { status: "failed", reason: "boom" }],
    ["registry closed (daemon bounce after pickup)", { status: "failed", reason: "registry closed" }],
    ["done without an agentId", { status: "done", detail: {} }],
  ] as const)("a %s result after pickup is unknown and keeps the placeholder", async (_n, r) => {
    const { route } = fakeRoute(() => picked(r as PluginResult));
    const { deps, logs } = openDeps(route);
    expect(await openPaneThread(input, deps)).toEqual({ opened: "unknown" });
    expect(readThread(root, "app", "auth-cache")).toMatchObject({ state: "open", surface: "pane" });
    expect(readThread(root, "app", "auth-cache")?.agentId).toBeUndefined();
    expect(logs.join("\n")).toMatch(/auth-cache.*unknown/);
  });

  it("a rejected offer (bad request before sending) removes the placeholder and throws", async () => {
    const { route } = fakeRoute(() => Promise.reject(new Error("thread.open prompt exceeds 100000 chars")));
    await expect(openPaneThread(input, openDeps(route).deps)).rejects.toThrow(/exceeds/);
    expect(readThread(root, "app", "auth-cache")).toBeUndefined();
  });

  it("writes a placeholder (open, pane, no agentId) before the offer", async () => {
    let seen: ThreadRecord | undefined;
    const { route } = fakeRoute(() => { seen = readThread(root, "app", "auth-cache"); return picked({ status: "done", detail: { agentId: "ag-1" } }); });
    await openPaneThread(input, openDeps(route).deps);
    expect(seen).toMatchObject({ state: "open", surface: "pane", topic: "Auth cache" });
    expect(seen?.agentId).toBeUndefined();
  });

  it("concurrent opens get distinct ids and the cap counts the in-flight one", async () => {
    for (const id of ["a"]) writeThread(root, rec({ id }));
    const pending: Array<(r: PluginResult) => void> = [];
    const { route, offers } = fakeRoute(() => ({ picked: true, result: new Promise<PluginResult>((r) => pending.push(r)), dropped: new Promise(() => {}) }));
    const deps = openDeps(route).deps;
    const one = openPaneThread(input, deps);
    const two = openPaneThread(input, deps);
    const three = openPaneThread({ ...input, topic: "Other" }, deps);
    await expect(three).rejects.toThrow(/Thread cap reached/);
    await vi.waitFor(() => expect(offers).toHaveLength(2));
    expect(offers.map((o) => (o.args as { threadId: string }).threadId)).toEqual(["auth-cache", "auth-cache-2"]);
    pending.forEach((r, i) => r({ status: "done", detail: { agentId: "ag-" + i } }));
    expect((await one).opened).toBe(true);
    expect((await two).opened).toBe(true);
  });

  it("passes the module's placed flag on", async () => {
    const { route } = fakeRoute(() => picked({ status: "done", detail: { agentId: "ag-1", placed: false } }));
    expect(await openPaneThread(input, openDeps(route).deps)).toMatchObject({ opened: true, placed: false });
  });

  it("throws when the cap is reached, without offering", async () => {
    for (const id of ["a", "b", "c"]) writeThread(root, rec({ id }));
    const { route, offers } = fakeRoute(() => picked({ status: "done", detail: { agentId: "x" } }));
    await expect(openPaneThread(input, openDeps(route).deps)).rejects.toThrow(/Thread cap reached/);
    expect(offers).toEqual([]);
  });

  it("times out as unknown, and a late done fills the placeholder's agentId and logs it", async () => {
    let finish!: (r: PluginResult) => void;
    const result = new Promise<PluginResult>((r) => { finish = r; });
    const { route } = fakeRoute(() => ({ picked: true, result, dropped: new Promise(() => {}) }));
    const { deps, logs } = openDeps(route, { resultWaitMs: 10 });
    expect(await openPaneThread(input, deps)).toEqual({ opened: "unknown" });
    expect(readThread(root, "app", "auth-cache")?.agentId).toBeUndefined();
    expect(logs.join("\n")).toMatch(/unknown/);
    finish({ status: "done", detail: { agentId: "ag-late" } });
    await vi.waitFor(() => expect(readThread(root, "app", "auth-cache")?.agentId).toBe("ag-late"));
    await vi.waitFor(() => expect(logs.join("\n")).toMatch(/auth-cache: opened late/));
  });

  it("a late rejected result removes the placeholder and logs it", async () => {
    let finish!: (r: PluginResult) => void;
    const result = new Promise<PluginResult>((r) => { finish = r; });
    const { route } = fakeRoute(() => ({ picked: true, result, dropped: new Promise(() => {}) }));
    const { deps, logs } = openDeps(route, { resultWaitMs: 10 });
    expect(await openPaneThread(input, deps)).toEqual({ opened: "unknown" });
    finish({ status: "rejected", reason: "fork refused" });
    await vi.waitFor(() => expect(readThread(root, "app", "auth-cache")).toBeUndefined());
    expect(logs.join("\n")).toMatch(/auth-cache: not opened \(fork refused\)/);
  });

  it("a late done for a placeholder the operator closed meanwhile asks the module to close the fork", async () => {
    let finish!: (r: PluginResult) => void;
    const result = new Promise<PluginResult>((r) => { finish = r; });
    const { route, offers } = fakeRoute((verb) => (verb === "thread.open" ? { picked: true, result, dropped: new Promise(() => {}) } : picked({ status: "done" })));
    const { deps } = openDeps(route, { resultWaitMs: 10 });
    expect(await openPaneThread(input, deps)).toEqual({ opened: "unknown" });
    await closePaneThread("app", "auth-cache", paneDeps(route).deps);
    finish({ status: "done", detail: { agentId: "ag-late" } });
    await vi.waitFor(() => expect(offers.filter((o) => o.verb === "thread.close")).toHaveLength(2));
    expect(readThread(root, "app", "auth-cache")?.state).toBe("closed");
  });

  it("a result whose record write fails is logged, not swallowed", async () => {
    let finish!: (r: PluginResult) => void;
    const result = new Promise<PluginResult>((r) => { finish = r; });
    const { route } = fakeRoute(() => ({ picked: true, result, dropped: new Promise(() => {}) }));
    const { deps, logs } = openDeps(route);
    const out = openPaneThread(input, deps);
    // The placeholder is written; make the threads dir unwritable before the result lands.
    await vi.waitFor(() => expect(readThread(root, "app", "auth-cache")).toBeDefined());
    fs.chmodSync(path.join(root, "app", "threads"), 0o500);
    try {
      finish({ status: "done", detail: { agentId: "ag-1" } });
      expect(await out).toEqual({ opened: "unknown" });
    } finally {
      fs.chmodSync(path.join(root, "app", "threads"), 0o700);
    }
    expect(logs.join("\n")).toMatch(/auth-cache: could not record/);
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

  it("re-checks the expected agentId inside the lock", async () => {
    writeThread(root, rec());
    const { route } = fakeRoute(() => picked({ status: "done" }));
    expect(await parkPaneThread("app", "auth-cache", DECISION, paneDeps(route).deps, "other")).toEqual({ parked: false, reason: "not an open pane thread of this agent" });
    expect(readThread(root, "app", "auth-cache")?.state).toBe("open");
    expect(await parkPaneThread("app", "auth-cache", DECISION, paneDeps(route).deps, "ag-1")).toMatchObject({ parked: true });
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

describe("an orphaned placeholder (open outcome unknown, fork running)", () => {
  it("the operator's CLI park (no agentId) parks it once and offers thread.close for its id", async () => {
    writeThread(root, rec({ agentId: undefined }));
    const { route, offers } = fakeRoute(() => picked({ status: "done" }));
    expect(await parkPaneThread("app", "auth-cache", DECISION, paneDeps(route).deps)).toMatchObject({ parked: true });
    expect(readThread(root, "app", "auth-cache")?.state).toBe("parked");
    expect(inbox("app")).toHaveLength(1);
    expect(handoff()).toHaveLength(1);
    expect(offers).toEqual([{ target: { role: "captain", project: "app" }, verb: "thread.close", args: { threadId: "auth-cache" } }]);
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

  it("saves the decision document on the event path (#1292)", async () => {
    writeThread(root, rec());
    const save = vi.fn(() => "/doc.md");
    const { route } = fakeRoute(() => picked({ status: "done" }));
    const h = threadEventHandler({ route, stateRoot: root, now: () => NOW, log: () => {}, workspaceDir: () => ws, saveDecisionDocument: save });
    expect(await h(park())).toEqual({ ok: true });
    expect(save).toHaveBeenCalledWith("app", "Auth cache", expect.stringContaining("Yes, 10 min"));
  });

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

  it("a lost event that marks the thread is logged once", async () => {
    writeThread(root, rec());
    const logs: string[] = [];
    const { route } = fakeRoute(() => picked({ status: "done" }));
    const h = threadEventHandler({ route, stateRoot: root, now: () => NOW, log: (l) => logs.push(l), workspaceDir: () => ws });
    const lost = { kind: "thread.lost" as const, project: "app", threadId: "auth-cache", agentId: "ag-1", reason: "gone", isNewest: true };
    await h(lost);
    await h(lost);
    expect(logs.filter((l) => l === "plugin-control: thread auth-cache lost (gone)")).toHaveLength(1);
  });

  it("a placeholder (no agentId yet) takes no park or lost event, and says so with its own reason", async () => {
    writeThread(root, rec({ agentId: undefined }));
    expect(await handler()(park({ agentId: "x" }))).toEqual({ ok: false, reason: "pane thread has no agent recorded" });
    expect(await parkPaneThread("app", "auth-cache", DECISION, paneDeps(fakeRoute(() => picked({ status: "done" })).route).deps, "x")).toEqual({ parked: false, reason: "pane thread has no agent recorded" });
    expect((await handler()({ kind: "thread.lost", project: "app", threadId: "auth-cache", agentId: "x", reason: "r", isNewest: true })).ok).toBe(false);
    expect(readThread(root, "app", "auth-cache")?.state).toBe("open");
    expect(inbox("app")).toEqual([]);
  });

  it("openPaneRecords lists only open pane threads", () => {
    writeThread(root, rec({ id: "opening", agentId: undefined }));
    writeThread(root, rec());
    writeThread(root, rec({ id: "parked-one", state: "parked" }));
    writeThread(root, rec({ id: "tab-one", surface: undefined, agentId: undefined }));
    expect(openPaneRecords(root, "app")).toEqual([{ threadId: "auth-cache", agentId: "ag-1", topic: "Auth cache" }]);
  });
});

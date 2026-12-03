// #1209: the captain's launch prompt is its first turn. Entries deferred while the captain was down wait behind it
// (SessionStart seen, first Stop not yet), the wait is bounded, and nothing is dropped.
import { unframe } from "./unframe.js";
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const loadConfigMock = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@squadrant/shared")>();
  return { ...actual, loadConfig: loadConfigMock };
});

import { createDelivery, SESSION_START_GRACE_MS } from "../daemon/delivery-loop.js";
import { createStore } from "../store.js";
import { LivenessRegistry } from "../daemon/liveness-registry.js";
import { appendToMailbox, readUndelivered } from "../mailbox.js";
import { recordCaptainHook, STARTUP_HOLD_MS } from "../receipts.js";

async function setup(extra: Record<string, unknown> = {}) {
  const stateRoot = mkdtempSync(join(tmpdir(), "deliv-startup-"));
  loadConfigMock.mockReturnValue({ projects: { p: { captainName: "p-captain" } }, commandName: "cmd", delivery: { maxDeferDeliveries: 300, stableProbePolls: 999 } });
  const store = createStore(stateRoot);
  const registry = new LivenessRegistry({ path: join(stateRoot, "live.json") });
  store.put({
    id: "t1", project: "p", provider: "claude", mode: "interactive", state: "done", task: "t",
    createdAt: 1, lastHeartbeat: 1, lastEvent: "", heartbeatBudgetMs: 1000, attempts: [],
  });
  for (const message of ["first", "second"]) {
    await appendToMailbox({ stateRoot, project: "p", taskRecord: store.list("p")[0], event: { type: "task.done", id: "t1" } as any, message });
  }
  registry.apply({ project: "p", role: "captain", pid: 1, sessionId: "s", startedAt: Date.now(), lastState: "start", lastSeenAt: Date.now(), pidAlive: true, source: "runtime" });
  const sent: string[] = [];
  const logs: string[] = [];
  const cmux = {
    listSurfaces: async (ws: string) => [{ id: "s1", title: ws, command: "bash" }],
    findWorkspaceId: async (t: string) => t,
    readScreen: async () => "",
    send: async (_s: any, text: string) => { sent.push(unframe(text)); },
  };
  const ctx: any = { stateRoot, store, livenessRegistry: registry, log: (l: string) => logs.push(l), isPidAlive: () => true, opts: {}, captainAgentFor: () => "claude", ...extra };
  return { stateRoot, sent, logs, ctx, deliv: createDelivery(ctx, cmux as any) };
}

const hook = (stateRoot: string, sub: "session-start" | "prompt-submit" | "stop", payload: Record<string, unknown>) =>
  recordCaptainHook({ stateRoot, project: "p", sub, payload: { session_id: "s1", ...payload } });

describe("delivery-loop startup hold (#1209)", () => {
  it("holds the backlog through the session's first turn, then delivers it in order", async () => {
    const { stateRoot, sent, logs, deliv } = await setup();
    await hook(stateRoot, "session-start", { source: "startup" });

    await deliv.deliveryTick!();
    await hook(stateRoot, "prompt-submit", { prompt: "Run your startup checklist" });
    await deliv.deliveryTick!();
    expect(sent).toEqual([]);
    expect(await readUndelivered(stateRoot, "p")).toHaveLength(2);
    expect(logs.filter((l) => l.includes("first turn (its launch prompt) ends"))).toHaveLength(1); // logged once, not per tick

    await hook(stateRoot, "stop", {});
    await deliv.deliveryTick!();
    expect(sent).toEqual(["first", "second"]);
  });

  it("a first turn that never ends cannot block delivery: past the bound the backlog goes out, and it is logged", async () => {
    const { stateRoot, sent, logs, deliv } = await setup();
    await hook(stateRoot, "session-start", { source: "startup" });
    await deliv.deliveryTick!();
    expect(sent).toEqual([]);

    const realNow = Date.now;
    Date.now = () => realNow() + STARTUP_HOLD_MS + 1000;
    try { await deliv.deliveryTick!(); } finally { Date.now = realNow; }
    expect(sent).toEqual(["first", "second"]);
    expect(logs.some((l) => l.includes("first turn did not end"))).toBe(true);
  });

  it("a compacted or non-claude captain is never held", async () => {
    const compacted = await setup();
    await hook(compacted.stateRoot, "session-start", { source: "compact" });
    await compacted.deliv.deliveryTick!();
    expect(compacted.sent).toEqual(["first", "second"]);

    const other = await setup({ captainAgentFor: () => "opencode" });
    await hook(other.stateRoot, "session-start", { source: "startup" });
    await other.deliv.deliveryTick!();
    expect(other.sent).toEqual(["first", "second"]);
  });

  it("holds while the old session is gone and the new one has a live socket but no SessionStart yet, bounded", async () => {
    let live = false;
    const { sent, logs, ctx, deliv } = await setup({
      activity: { get: () => ({ activity: "gone" }) },
      captainRestartHost: { captainSocket: () => "/tmp/x.sock", socketLive: async () => live },
    });
    // socket not up yet: the normal path (nothing to hold behind)
    live = true;
    await deliv.deliveryTick!();
    expect(sent).toEqual([]);
    expect(logs.some((l) => l.includes("socket is up but its session has not started"))).toBe(true);

    const realNow = Date.now;
    Date.now = () => realNow() + SESSION_START_GRACE_MS + 1000;
    try { await deliv.deliveryTick!(); } finally { Date.now = realNow; }
    expect(sent).toEqual(["first", "second"]);
    expect(ctx).toBeDefined();
  });
});

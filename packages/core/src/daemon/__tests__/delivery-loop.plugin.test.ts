// #1246: captain mailbox delivery through the in-session module, and the module's input state before pane typing.
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDelivery } from "../delivery-loop.js";
import { createStore } from "../../store.js";
import { LivenessRegistry } from "../liveness-registry.js";
import { appendCaptainMessage, readCursor } from "../../mailbox.js";
import type { ModuleState, PluginOffer, PluginRoute } from "../../plugin-control/types.js";

async function runTick(o: {
  agent?: "claude" | "opencode" | "legacy";
  mode?: "off" | "on";
  channelOutcome?: { status: string };
  noChannel?: boolean;
  offer?: PluginOffer;
  state?: ModuleState;
}) {
  const stateRoot = mkdtempSync(join(tmpdir(), "deliv-plugin-"));
  const project = "demo";
  const captainName = "demo-captain";
  const store = createStore(stateRoot);
  store.put({
    id: "t1", project, provider: "claude", mode: "interactive", state: "submitted", task: "t", createdAt: 1,
    lastHeartbeat: 1, lastEvent: "", heartbeatBudgetMs: 1000, attempts: [],
  });
  const livenessRegistry = new LivenessRegistry({ path: join(stateRoot, "live.json") });
  livenessRegistry.apply({
    project, role: "captain", pid: 123, sessionId: "s1", startedAt: Date.now(), lastState: "start",
    lastSeenAt: Date.now(), pidAlive: true, source: "runtime",
  });
  await appendCaptainMessage({ stateRoot, project, text: "hello", source: "cli" });
  const paneSend = vi.fn(async () => undefined);
  const cmux = {
    listSurfaces: async () => [{ id: "s1", title: captainName, command: "bash" }],
    findWorkspaceId: async () => "w1",
    readScreen: async () => `${captainName}> `,
    send: paneSend,
  };
  const offer = vi.fn(async () => o.offer ?? ({ picked: false, why: "not-answering" } as PluginOffer));
  const plugin = { offer, answering: () => undefined, moduleState: () => o.state } as unknown as PluginRoute;
  const channel = {
    name: "claude-peer", agent: o.agent === "opencode" ? "opencode" : "claude",
    send: vi.fn(async () => o.channelOutcome ?? { status: "gone" }),
    probe: vi.fn(async () => ({ status: "reachable", via: "claude-peer" })),
  };
  const logs: string[] = [];
  const legacy = o.agent === "legacy";
  const agent = o.agent ?? "claude";
  const deliv = createDelivery({
    stateRoot, store, livenessRegistry, log: (l: string) => logs.push(l), isPidAlive: () => true, opts: {},
    captainChannelMode: () => o.mode ?? "on", plugin,
    ...(legacy ? { captainChannel: channel } : {
      captainAgentFor: () => agent,
      captainChannels: o.noChannel ? {} : { [agent]: channel },
    }),
  } as any, cmux as any);
  await deliv.deliveryTick!();
  const cursor = await readCursor({ stateRoot, project, subscriber: "captain" });
  return { paneSend, offer, acked: cursor?.lastAckedSeq === 1, logs };
}

const PICKED: PluginOffer = { picked: true, result: new Promise(() => {}), dropped: new Promise(() => {}) };
const TARGET = { role: "captain", project: "demo" };
const submit = { verb: "submit", args: { text: expect.stringContaining("hello") } };

describe("captain delivery via the plugin module (#1246)", () => {
  it("channel gone: submits via the module, no pane send, acked on pickup", async () => {
    const r = await runTick({ offer: PICKED, channelOutcome: { status: "gone" } });
    expect(r.offer).toHaveBeenCalledWith(TARGET, submit);
    expect(r.paneSend).not.toHaveBeenCalled();
    expect(r.acked).toBe(true);
  });

  it("channel off: submits via the module", async () => {
    const r = await runTick({ offer: PICKED, mode: "off" });
    expect(r.offer).toHaveBeenCalledTimes(1);
    expect(r.paneSend).not.toHaveBeenCalled();
    expect(r.acked).toBe(true);
  });

  it("no channel, mode on: the module is tried before the no-channel defer", async () => {
    const r = await runTick({ noChannel: true, offer: PICKED });
    expect(r.offer).toHaveBeenCalledTimes(1);
    expect(r.acked).toBe(true);
    expect(r.paneSend).not.toHaveBeenCalled();
  });

  it("no channel, module not answering: still the no-channel defer", async () => {
    const r = await runTick({ noChannel: true });
    expect(r.offer).toHaveBeenCalledTimes(1);
    expect(r.acked).toBe(false);
    expect(r.paneSend).not.toHaveBeenCalled();
  });

  it("legacy captain (no agent resolver): submits via the module", async () => {
    const r = await runTick({ agent: "legacy", offer: PICKED });
    expect(r.offer).toHaveBeenCalledTimes(1);
    expect(r.paneSend).not.toHaveBeenCalled();
    expect(r.acked).toBe(true);
  });

  it("module not answering: pane send exactly as today", async () => {
    const r = await runTick({});
    expect(r.offer).toHaveBeenCalledTimes(1);
    expect(r.paneSend).toHaveBeenCalledTimes(1);
    expect(r.logs.some((l) => l.includes("plugin not-answering — typed path"))).toBe(true);
  });

  it("opencode captain is never offered", async () => {
    const r = await runTick({ agent: "opencode", offer: PICKED });
    expect(r.offer).not.toHaveBeenCalled();
  });

  it("module reports draft: pane send deferred without touching the screen", async () => {
    const r = await runTick({ state: { input: "draft" } });
    expect(r.paneSend).not.toHaveBeenCalled();
    expect(r.acked).toBe(false);
  });

  it("module reports dialog: pane send deferred", async () => {
    const r = await runTick({ state: { input: "dialog" } });
    expect(r.paneSend).not.toHaveBeenCalled();
  });

  it("module reports empty: the pane send still goes through cmux.send's own guard", async () => {
    const r = await runTick({ state: { input: "empty" } });
    expect(r.paneSend).toHaveBeenCalledTimes(1);
    expect(r.paneSend).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("hello"), expect.objectContaining({ agent: "claude" }));
  });
});

// #1266: a held peer message is not delivered; a moved session is acked on handoff; a captain that is down is retried slowly.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unframe } from "./unframe.js";

const loadConfigMock = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/shared", async (importOriginal) => ({ ...(await importOriginal<typeof import("@squadrant/shared")>()), loadConfig: loadConfigMock }));

import { ackedOnHandoff, createDelivery, DOWN_RETRY_CAP_MS, HELD_ALERT_MS, HELD_REOFFER_MS, HELD_UNSENT_RETRY_MS } from "../daemon/delivery-loop.js";
import type { DeliveryOutcome, LateReceipt } from "../control-channel.js";
import { DeferDelivery } from "../delivery/defer-delivery.js";
import { createStore } from "../store.js";
import { LivenessRegistry } from "../daemon/liveness-registry.js";
import { appendCaptainMessage, readCursor, readUndelivered } from "../mailbox.js";
import { ackReceipt, foldReceipts, setCaptainStarted, setGeneration } from "../receipts.js";

const T0 = Date.parse("2026-12-25T10:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(T0); });
afterEach(() => vi.useRealTimers());
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

function setup(outcomes: (n: number) => DeliveryOutcome, o: { paneBlocked?: boolean; maxDefers?: number; stateRoot?: string; agent?: string } = {}) {
  const stateRoot = o.stateRoot ?? mkdtempSync(join(tmpdir(), "deliv-held-"));
  loadConfigMock.mockReturnValue({ projects: { p: { captainName: "p-captain" } }, commandName: "cmd", delivery: { maxDeferDeliveries: o.maxDefers ?? 300, stableProbePolls: 999 } });
  const registry = new LivenessRegistry({ path: join(stateRoot, "live.json") });
  let up = true;
  const live = () => registry.apply({ project: "p", role: "captain", pid: 1, sessionId: "s", startedAt: Date.now(), lastState: "start", lastSeenAt: Date.now(), pidAlive: up, source: "runtime" });
  live();
  const sent: string[] = [];
  const pane: string[] = [];
  const alerts: string[] = [];
  let late: (r: LateReceipt) => void = () => {};
  const claude = {
    name: "claude-peer", agent: "claude",
    send: async (_p: string, text: string) => { sent.push(unframe(text)); return outcomes(sent.length); },
    probe: async () => ({ status: "reachable", via: "claude-peer" }),
    onLateReceipt: (cb: typeof late) => { late = cb; },
  };
  const cmux = {
    listSurfaces: async (ws: string) => [{ id: "s1", title: ws, command: "bash" }],
    findWorkspaceId: async (t: string | string[]) => [t].flat().at(-1)!,
    send: async (_s: unknown, text: string) => { pane.push(text); if (o.paneBlocked) throw new DeferDelivery(null, "no-box"); },
  };
  const deliv = createDelivery({
    stateRoot, store: createStore(stateRoot), livenessRegistry: registry, log: () => {}, isPidAlive: () => up, opts: {},
    activity: { livenessRecords: () => [] }, notifyFault: (_p: string, t: string) => { alerts.push(t); },
    captainAgentFor: () => o.agent ?? "claude", captainChannels: { [o.agent ?? "claude"]: claude }, captainChannelMode: () => "on",
  } as never, cmux as never);
  return {
    stateRoot, sent, pane, alerts, deliv, tick: () => deliv.deliveryTick!(), late: (r: LateReceipt) => late(r),
    say: (text: string) => appendCaptainMessage({ stateRoot, project: "p", text, source: "cli" }),
    cursor: async () => (await readCursor({ stateRoot, project: "p", subscriber: "captain" }))?.lastAckedSeq ?? 0,
    stage: async (seq: number) => (await foldReceipts(stateRoot, "p")).get(seq)?.stage,
    setUp: (v: boolean) => { up = v; live(); },
  };
}
const held = (n: number): DeliveryOutcome => ({ status: "held", via: "claude-peer", reason: "approval", msgId: `m${n}` });
const ok: DeliveryOutcome = { status: "accepted", via: "claude-peer", confirmed: true };

describe("a held message (#1266)", () => {
  it("stays undelivered and holds the queue: one prompt, not one per message, and never the pane", async () => {
    const t = setup(held);
    const a = await t.say("a");
    await t.say("b");
    for (let i = 0; i < 4; i++) { await t.tick(); pass(1000); }
    expect(t.sent).toEqual(["a"]);
    expect(t.pane).toEqual([]);
    expect(await t.cursor()).toBe(0);
    expect(await t.stage(a)).toBe("held");
    expect((await readUndelivered(t.stateRoot, "p")).length).toBe(2);
  });

  it("approved (late `delivered`): acked without a second send, and the queue goes on", async () => {
    const t = setup((n) => (n === 1 ? held(1) : ok));
    const a = await t.say("a");
    await t.say("b");
    await t.tick();
    t.late({ msgId: "m1", status: "delivered" });
    await t.tick();
    expect(t.sent).toEqual(["a", "b"]);
    expect(await t.stage(a)).toBe("acked");
    expect(await t.cursor()).toBe(2);
    expect(t.deliv.deliveryStats("p")?.reason).toBeUndefined();
  });

  it("approved, seen only through the captain's own hook: not sent again, also after a daemon restart", async () => {
    const t = setup(held);
    const a = await t.say("a");
    await t.tick();
    expect(await ackReceipt({ stateRoot: t.stateRoot, project: "p", seq: a, gen: "s" })).toBe(true);
    await t.tick();
    expect(t.sent).toEqual(["a"]);
    expect(await t.cursor()).toBe(a);
  });

  it("denied: a person said no — settled, not acked, not asked again, not typed", async () => {
    const t = setup((n) => (n === 1 ? held(1) : ok));
    const a = await t.say("a");
    await t.say("b");
    await t.tick();
    t.late({ msgId: "m1", status: "denied" });
    await t.tick();
    expect(t.sent).toEqual(["a", "b"]);
    expect(t.pane).toEqual([]);
    expect(await t.stage(a)).toBe("expired");
  });

  it("no answer: offered again after 5, 10, 20 and then every 30 minutes; never given up", async () => {
    const t = setup(held);
    await t.say("a");
    await t.tick();
    for (const min of [5, 10, 20, 30, 30, 30]) {
      const before = t.sent.length;
      pass(min * 60_000 - 1000); await t.tick();
      expect(t.sent.length).toBe(before);
      pass(1000); await t.tick();
      expect(t.sent.length).toBe(before + 1);
    }
    expect(await t.cursor()).toBe(0);
  });

  it("an approval of an older offer settles the message too", async () => {
    const t = setup(held);
    const a = await t.say("a");
    await t.tick();
    pass(HELD_REOFFER_MS); await t.tick();
    t.late({ msgId: "m1", status: "delivered" });
    await t.tick();
    expect(await t.stage(a)).toBe("acked");
    expect(t.sent).toHaveLength(2);
  });

  it("a new captain session gets it at once", async () => {
    const t = setup((n) => (n === 1 ? held(1) : ok));
    await setGeneration(t.stateRoot, "p", "old");
    await t.say("a");
    await t.tick();
    await setGeneration(t.stateRoot, "p", "new");
    await t.tick();
    expect(t.sent).toEqual(["a", "a"]);
    expect(await t.cursor()).toBe(1);
  });

  it("so does the same session, relaunched: its prompt went with the old process", async () => {
    const t = setup((n) => (n < 4 ? held(n) : ok));
    await setGeneration(t.stateRoot, "p", "s");
    await t.say("a");
    await t.tick();
    pass(HELD_REOFFER_MS); await t.tick();
    pass(1000);
    await setCaptainStarted(t.stateRoot, "p", Date.now(), "s");
    await t.tick();
    expect(t.sent).toHaveLength(3);
  });

  it("a daemon restart after a long hold drops neither the message nor the queue behind it", async () => {
    const t = setup(held);
    for (const text of ["a", "b", "c"]) await appendCaptainMessage({ stateRoot: t.stateRoot, project: "p", text, source: "daemon" });
    await t.tick();
    pass(60 * 60_000);
    const again = setup((n) => (n === 1 ? held(9) : ok), { stateRoot: t.stateRoot });
    await again.tick();
    again.late({ msgId: "m9", status: "delivered" });
    await again.tick();
    expect(again.sent.map((x) => x.at(-1))).toEqual(["a", "b", "c"]);
    expect(await again.cursor()).toBe(3);
  });

  it("an ack for an entry that was never offered does not swallow it", async () => {
    const t = setup(() => ok);
    await ackReceipt({ stateRoot: t.stateRoot, project: "p", seq: 1, gen: "s" }); // a pasted `seq: 1` header line
    await t.say("a");
    await t.tick();
    expect(t.sent).toEqual(["a"]);
  });

  it("one alert per episode, only after it has lasted, and it shows in the stats", async () => {
    const t = setup(held);
    await t.say("a");
    await t.say("b");
    await t.tick();
    expect(t.deliv.deliveryStats("p")).toMatchObject({ reason: "held", stuck: false });
    pass(HELD_ALERT_MS); await t.tick(); await t.tick();
    pass(HELD_REOFFER_MS); await t.tick(); await t.tick();
    expect(t.alerts).toHaveLength(1);
    expect(t.alerts[0]).toMatch(/2 squadrant message\(s\) are held for your approval/);
    expect(t.deliv.deliveryStats("p")).toMatchObject({ reason: "held", stuck: true });
  });

  it("a moved session with no running process: nothing was sent, so it is tried every 30 s", async () => {
    const t = setup((n) => (n < 3 ? { status: "held", via: "claude-peer", reason: "moved to the background" } : ok));
    await t.say("a");
    await t.tick();
    pass(HELD_UNSENT_RETRY_MS); await t.tick();
    pass(HELD_UNSENT_RETRY_MS); await t.tick();
    expect(t.sent).toHaveLength(3);
    expect(await t.cursor()).toBe(1);
  });
});

describe("a session moved to the background (#1266)", () => {
  it("its handoff is its ack: squadrant's hooks do not run there", () => {
    expect(ackedOnHandoff("claude", { status: "queued", via: "claude-peer", moved: "n" })).toBe(true);
    expect(ackedOnHandoff("claude", { status: "accepted", via: "claude-peer", confirmed: false, moved: "n" })).toBe(true);
    expect(ackedOnHandoff("claude", { status: "queued", via: "claude-peer" })).toBe(false);
    expect(ackedOnHandoff("claude", held(1))).toBe(false);
  });

  it("the move is told once, to the operator and into the session", async () => {
    const t = setup(() => ({ status: "queued", via: "claude-peer", moved: "new-session-id" }));
    await t.say("a");
    await t.tick(); await t.tick(); await t.tick();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]).toMatch(/MOVED TO THE BACKGROUND/);
    expect(t.alerts).toHaveLength(1);
    expect(await readUndelivered(t.stateRoot, "p")).toEqual([]);
  });
});

describe("a captain that is down (#1266)", () => {
  /** Ticks once a second of simulated time would be slow; step to where a retry could be due. */
  const run = async (t: ReturnType<typeof setup>, minutes: number) => { for (let i = 0; i < minutes * 2; i++) { pass(30_000); await t.tick(); } };

  it("retries at most every 30 minutes, with one alert that says it is not running", async () => {
    const t = setup(() => ({ status: "gone" }), { paneBlocked: true, maxDefers: 2 });
    t.setUp(false);
    await t.say("a");
    await run(t, 120);
    const before = t.pane.length;
    await run(t, 120);
    expect(t.pane.length - before).toBeLessThanOrEqual(120 * 60_000 / DOWN_RETRY_CAP_MS + 1);
    expect(t.alerts).toHaveLength(1);
    expect(t.alerts[0]).toMatch(/is not running/);
    expect(t.deliv.deliveryStats("p")).toMatchObject({ stuck: true, reason: "down" });
    expect(await t.cursor()).toBe(0);
  });

  it("delivers at once when the captain is back", async () => {
    let back = false;
    const t = setup(() => (back ? ok : { status: "gone" }), { paneBlocked: true, maxDefers: 2 });
    await setGeneration(t.stateRoot, "p", "s");
    t.setUp(false);
    await t.say("a");
    await run(t, 120);
    back = true;
    t.setUp(true);
    await setCaptainStarted(t.stateRoot, "p", Date.now(), "s");
    await t.tick();
    expect(await t.cursor()).toBeGreaterThanOrEqual(1);
  });

  it("an agent that never reports its end is not taken for down", async () => {
    const t = setup(() => ({ status: "gone" }), { paneBlocked: true, maxDefers: 2, agent: "codex" });
    t.setUp(false);
    await t.say("a");
    await run(t, 10);
    expect(t.deliv.deliveryStats("p")).toMatchObject({ stuck: true, reason: "no-box" });
  });

  it("a running captain with a blocked pane keeps the one-minute cadence", async () => {
    const t = setup(() => ({ status: "gone" }), { paneBlocked: true, maxDefers: 2 });
    await t.say("a");
    await run(t, 30);
    const before = t.pane.length;
    await run(t, 30);
    expect(t.pane.length - before).toBeGreaterThanOrEqual(25);
  });
});

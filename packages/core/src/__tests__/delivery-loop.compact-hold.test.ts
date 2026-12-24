// #1015: while a captain compact is armed/running, the delivery loop types nothing, the
import { unframe } from "./unframe.js";
// cursor never advances for a held entry, and the backlog delivers in order afterwards.
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const loadConfigMock = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@squadrant/shared")>();
  return { ...actual, loadConfig: loadConfigMock };
});

import { createDelivery } from "../daemon/delivery-loop.js";
import { createStore } from "../store.js";
import { LivenessRegistry } from "../daemon/liveness-registry.js";
import { appendToMailbox, readCursor, readUndelivered } from "../mailbox.js";
import { createCaptainCompact, DEFAULT_COMPACT_FOCUS } from "../daemon/captain-compact.js";
import { createCaptainHold } from "../daemon/captain-hold.js";

describe("delivery-loop compact hold (#1015)", () => {
  it("holds entries with the cursor unmoved, then delivers them in order once released", async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), "deliv-hold-"));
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
    const cmux = {
      listSurfaces: async (ws: string) => [{ id: "s1", title: ws, command: "bash" }],
      findWorkspaceId: async (t: string | string[]) => [t].flat().at(-1)!,
      readScreen: async () => "",
      send: async (_s: any, text: string) => { sent.push(unframe(text)); },
    };
    let held = true;
    const ctx: any = { stateRoot, store, livenessRegistry: registry, log: () => {}, isPidAlive: () => true, opts: {}, captainDeliveryHeld: () => held };
    const deliv = createDelivery(ctx, cmux as any);

    await deliv.deliveryTick!();
    expect(sent).toEqual([]);
    expect((await readCursor({ stateRoot, project: "p", subscriber: "captain" }))?.lastAckedSeq ?? 0).toBe(0);
    expect(await readUndelivered(stateRoot, "p")).toHaveLength(2);

    held = false;
    await deliv.deliveryTick!();
    expect(sent).toEqual(["first", "second"]);
    expect(await readUndelivered(stateRoot, "p")).toHaveLength(0);
  });

  it("#1216: a compact waits for the project's in-flight pass, then mail queued during the compact delivers in order", async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), "deliv-hold-"));
    loadConfigMock.mockReturnValue({ projects: { p: { captainName: "p-captain" } }, commandName: "cmd", delivery: { maxDeferDeliveries: 300, stableProbePolls: 999 } });
    const store = createStore(stateRoot);
    const registry = new LivenessRegistry({ path: join(stateRoot, "live.json") });
    store.put({
      id: "t1", project: "p", provider: "claude", mode: "interactive", state: "done", task: "t",
      createdAt: 1, lastHeartbeat: 1, lastEvent: "", heartbeatBudgetMs: 1000, attempts: [],
    });
    registry.apply({ project: "p", role: "captain", pid: 1, sessionId: "s", startedAt: Date.now(), lastState: "start", lastSeenAt: Date.now(), pidAlive: true, source: "runtime" });

    const sent: string[] = [];
    // The first pass for p stalls on its surface lookup until released: it is in flight when the compact checks.
    let releasePass!: () => void;
    const passGate = new Promise<void>((r) => { releasePass = r; });
    let gated = true;
    const cmux = {
      listSurfaces: async (ws: string) => [{ id: "s1", title: ws, command: "bash" }],
      findWorkspaceId: async (ts: string | string[]) => { const t = [ts].flat().at(-1)!; if (gated && t === "p-captain") { gated = false; await passGate; } return t; },
      readScreen: async () => "",
      send: async (_s: any, text: string) => { sent.push(unframe(text)); },
    };
    const hold = createCaptainHold();
    const ctx: any = { stateRoot, store, livenessRegistry: registry, log: () => {}, isPidAlive: () => true, opts: {}, captainDeliveryHeld: hold.held };
    const deliv = createDelivery(ctx, cmux as any);
    const compact = createCaptainCompact({
      cmux: {
        findWorkspaceId: async () => null, listSurfaces: async () => [],
        readPaneScreen: async () => "╭──╮\n│ > │\n╰──╯\n  ⏵⏵ accept edits on",
        send: async (_s: any, text: string) => { sent.push(text); },
      } as any,
      log: () => {}, hold, injectedSurfaces: { p: { workspaceId: "p-captain", surfaceId: "s1" } as any }, captainTitle: () => "p-captain",
      undeliveredCount: async () => (await readUndelivered(stateRoot, "p")).length,
      deliveryBusy: (p) => ctx.deliveryBusy(p),
    });

    const pass = deliv.deliveryTick!();
    await vi.waitFor(() => expect(ctx.deliveryBusy("p")).toBe(true));
    compact.request("p");
    await compact.tick(); // idle poll 1
    const commit = compact.tick(); // idle poll 2: pass in flight → keep the hold and wait
    await new Promise((r) => setTimeout(r, 120));
    expect(sent).toEqual([]);
    expect(hold.held("p")).toBe(true);
    releasePass();
    await pass;
    await commit;
    const slash = `/compact ${DEFAULT_COMPACT_FOCUS}`;
    expect(sent).toEqual([slash]);

    // Mail that arrives while the compact runs stays on the mailbox, in order.
    for (const message of ["first", "second"]) {
      await appendToMailbox({ stateRoot, project: "p", taskRecord: store.list("p")[0], event: { type: "task.done", id: "t1" } as any, message });
    }
    await deliv.deliveryTick!();
    expect(sent).toEqual([slash]);
    compact.compactDone("p"); // SessionStart(compact)
    await deliv.deliveryTick!();
    expect(sent).toEqual([slash, "first", "second"]);
  });
});

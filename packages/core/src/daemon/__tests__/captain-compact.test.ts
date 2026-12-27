// #1010: captain compact types /compact only into an idle, clear pane, and times out cleanly.
import { describe, it, expect, vi } from "vitest";
import { createCaptainCompact, deliverCompactResume, DEFAULT_COMPACT_FOCUS, DELIVERY_WAIT_MS } from "../captain-compact.js";
import { DeferDelivery, SubmitUnconfirmed } from "../../delivery/defer-delivery.js";
import type { DaemonSurfaceDriver } from "../../interfaces.js";
import { createCaptainHold } from "../captain-hold.js";
import { REGISTRY_CLOSED, type PluginOffer, type PluginResult, type PluginRoute } from "../../plugin-control/types.js";

const SURFACE = { workspaceId: "w", surfaceId: "s", title: "demo-captain" };
const BUSY = "✻ Cogitating… (12s · ↓ 1.2k tokens · esc to interrupt)\n╭──╮\n│ > │\n╰──╯";
const IDLE = "╭──╮\n│ > │\n╰──╯\n  ⏵⏵ accept edits on";

function harness(opts: {
  screens: string[]; send?: () => Promise<void>; timeoutMs?: number;
  undelivered?: () => number; busy?: (project: string) => boolean; holdMs?: number; onSend?: () => void; resume?: (p: string) => Promise<void>;
  hold?: ReturnType<typeof createCaptainHold>; activity?: () => { activity: "busy" | "idle" } | undefined;
  onRead?: (n: number) => void;
  plugin?: PluginRoute; notify?: (p: string, t: string) => void;
}) {
  let t = 1000;
  const logs: string[] = [];
  const screens = [...opts.screens];
  let reads = 0;
  const send = vi.fn(async () => { opts.onSend?.(); await (opts.send ?? (async () => {}))(); });
  const cmux = {
    findWorkspaceId: async () => null,
    listSurfaces: async () => [],
    readPaneScreen: async () => { opts.onRead?.(++reads); return screens.length > 1 ? screens.shift()! : screens[0]; },
    send,
  } as unknown as DaemonSurfaceDriver;
  const c = createCaptainCompact({
    cmux, log: (l) => logs.push(l), now: () => t, timeoutMs: opts.timeoutMs ?? 600_000,
    injectedSurfaces: { demo: SURFACE }, captainTitle: () => "demo-captain",
    undeliveredCount: opts.undelivered ? async () => opts.undelivered!() : undefined,
    deliveryBusy: opts.busy, holdMs: opts.holdMs, resume: opts.resume,
    hold: opts.hold, activity: opts.activity as never, plugin: opts.plugin, notify: opts.notify,
  });
  return { c, send, logs, advance: (ms: number) => { t += ms; } };
}

describe("captain compact", () => {
  it("#1179: shares the restart hold — never types /compact while a restart owns the captain", async () => {
    const hold = createCaptainHold();
    hold.set("demo", "restart");
    const h = harness({ screens: [IDLE], hold });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    hold.release("demo", "restart");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    h.c.compactDone("demo");
  });

  it("#1179: the shared idle check reads native activity — a busy report holds the compact though the pane looks idle", async () => {
    let busy = true;
    const h = harness({ screens: [IDLE], activity: () => ({ activity: busy ? "busy" : "idle" }) });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    busy = false;
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("never types while the captain's turn is in flight; types once idle", async () => {
    const h = harness({ screens: [BUSY, BUSY, IDLE] });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    await h.c.tick(); // idle poll 1
    expect(h.send).not.toHaveBeenCalled();
    await h.c.tick(); // idle poll 2 → send
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith(SURFACE, `/compact ${DEFAULT_COMPACT_FOCUS}`, { agent: "claude" });
    expect(h.c.pendingCount()).toBe(0);
  });

  it("types /compact exactly once when the 1s interval fires again while the send is still in flight", async () => {
    // 2026-10-26 08:57:25: `/compact sent` logged twice 314 ms apart — the next interval
    // tick re-ran the same pending entry while the first cmux.send was still awaited.
    const releases: Array<() => void> = [];
    const h = harness({ screens: [IDLE], send: () => new Promise<void>((r) => { releases.push(r); }) });
    h.c.request("demo");
    await h.c.tick(); // idle poll 1
    const first = h.c.tick(); // idle poll 2 → send starts, still awaiting
    await new Promise((r) => setTimeout(r, 0));
    const second = h.c.tick(); // next interval fires mid-send
    await new Promise((r) => setTimeout(r, 0));
    releases.forEach((r) => r());
    await Promise.all([first, second]);
    await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.logs.filter((l) => l.endsWith("/compact sent"))).toHaveLength(1);
  });

  it("uses a custom focus", async () => {
    const h = harness({ screens: [IDLE] });
    h.c.request("demo", "  keep PR 7  ");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact keep PR 7", { agent: "claude" });
  });

  it("keeps waiting when the send guard defers (open prompt / draft), then types once clear", async () => {
    let calls = 0;
    const h = harness({
      screens: [IDLE],
      send: async () => { if (++calls === 1) throw new DeferDelivery(null, "modal"); },
    });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick(); // guard defers
    expect(h.c.pendingCount()).toBe(1);
    await h.c.tick(); await h.c.tick(); // idle x2 again → sent
    expect(calls).toBe(2);
    expect(h.c.pendingCount()).toBe(0);
  });

  it("#1087: an unconfirmed submit is not reported sent — stays pending, delivery un-held, no resume", async () => {
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], resume, send: async () => { throw new SubmitUnconfirmed(); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.c.pendingCount()).toBe(1);
    expect(h.c.holdsDelivery("demo")).toBe(false);
    expect(resume).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.includes("submit unconfirmed"))).toBe(true);
    expect(h.logs.some((l) => l.includes("/compact sent"))).toBe(false);
  });

  it("times out cleanly without typing, with a log line", async () => {
    const h = harness({ screens: [BUSY], timeoutMs: 5000 });
    h.c.request("demo");
    await h.c.tick();
    h.advance(6000);
    await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.pendingCount()).toBe(0);
    expect(h.logs.some((l) => /timed out.*turn-in-flight.*not compacted/.test(l))).toBe(true);
  });

  // #1015: compact/delivery mutex
  it("waits for the mailbox backlog to drain before typing — delivery still runs meanwhile", async () => {
    let backlog = 2;
    const h = harness({ screens: [IDLE], undelivered: () => backlog });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.holdsDelivery("demo")).toBe(false); // draining phase must not freeze delivery
    backlog = 0;
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("freezes delivery once /compact is typed, until SessionStart(compact) arrives", async () => {
    const h = harness({ screens: [IDLE], undelivered: () => 0 });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.c.holdsDelivery("demo")).toBe(true);
    expect(h.c.holdsDelivery("other")).toBe(false);
    h.c.compactDone("demo");
    expect(h.c.holdsDelivery("demo")).toBe(false);
  });

  it("#1038: sends exactly one resume message right after /compact is typed, not before", async () => {
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], undelivered: () => 0, resume });
    h.c.request("demo");
    await h.c.tick();
    expect(resume).not.toHaveBeenCalled();
    await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith("demo");
    h.c.compactDone("demo");
    await h.c.tick();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("#1038: no resume message when the send guard defers (nothing typed)", async () => {
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], resume, send: async () => { throw new DeferDelivery(null, "modal"); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(resume).not.toHaveBeenCalled();
  });

  it("#1038: a failing resume send is logged, never thrown", async () => {
    const h = harness({ screens: [IDLE], resume: async () => { throw new Error("sock gone"); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    await Promise.resolve();
    expect(h.logs.some((l) => /resume message failed: sock gone/.test(l))).toBe(true);
  });

  it("#1038: a manual /compact (nothing queued) gets no resume message", async () => {
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], resume });
    h.c.compactDone("demo");
    expect(resume).not.toHaveBeenCalled();
  });

  it("the hold is bounded: it lapses if SessionStart(compact) never arrives", async () => {
    const h = harness({ screens: [IDLE], undelivered: () => 0, holdMs: 5000 });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.c.holdsDelivery("demo")).toBe(true);
    h.advance(6000);
    expect(h.c.holdsDelivery("demo")).toBe(false);
    expect(h.logs.some((l) => /hold lapsed/.test(l))).toBe(true);
  });

  it("race: a delivery arriving between the idle check and the send is held, not typed", async () => {
    // The mailbox reads empty at the idle check; a message lands (and a delivery pass starts)
    // before /compact is typed. The hold is already set at that moment, so the loop must skip.
    let heldAtSend: boolean | undefined;
    let holds = (_p: string) => false;
    const h = harness({
      screens: [IDLE], undelivered: () => 0,
      onSend: () => { heldAtSend = holds("demo"); },
    });
    holds = h.c.holdsDelivery;
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(heldAtSend).toBe(true);
  });

  it("#1216: keeps the hold while the project's delivery pass is mid-flight, then types in the same tick", async () => {
    let busy = true;
    const h = harness({ screens: [IDLE], undelivered: () => 0, busy: (p) => p === "demo" && busy });
    h.c.request("demo");
    await h.c.tick(); // idle poll 1
    const t2 = h.c.tick(); // idle poll 2 → hold set, pass still running → waits
    await new Promise((r) => setTimeout(r, 120));
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.holdsDelivery("demo")).toBe(true); // a new pass cannot start, the running one stops before its next entry
    busy = false;
    await t2;
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.c.holdsDelivery("demo")).toBe(true);
  });

  it("#1216: the wait is bounded — a pass that never ends drops the hold, logs why, and stays pending", async () => {
    vi.useFakeTimers();
    try {
      const h = harness({ screens: [IDLE], undelivered: () => 0, busy: () => true });
      h.c.request("demo");
      await h.c.tick();
      const t2 = h.c.tick();
      await vi.advanceTimersByTimeAsync(DELIVERY_WAIT_MS + 100);
      await t2;
      expect(h.send).not.toHaveBeenCalled();
      expect(h.c.holdsDelivery("demo")).toBe(false);
      expect(h.c.pendingCount()).toBe(1);
      expect(h.logs.some((l) => /delivery pass still running after 5s — hold dropped/.test(l))).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("#1216: re-checks idle after the wait — a pass that typed to the captain makes it busy, so nothing is typed", async () => {
    let busy = true;
    const h = harness({ screens: [IDLE, IDLE, BUSY], undelivered: () => 0, busy: () => busy });
    h.c.request("demo");
    await h.c.tick(); // screen 1: idle
    const t2 = h.c.tick(); // screen 2: idle → hold, waits
    await new Promise((r) => setTimeout(r, 60));
    busy = false;
    await t2; // screen 3: busy
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.holdsDelivery("demo")).toBe(false);
    expect(h.c.pendingCount()).toBe(1);
  });

  it("#1216: a restart requested during the wait owns the captain — no /compact", async () => {
    let busy = true;
    const hold = createCaptainHold();
    const h = harness({ screens: [IDLE], undelivered: () => 0, busy: () => busy, hold });
    h.c.request("demo");
    await h.c.tick();
    const t2 = h.c.tick();
    await new Promise((r) => setTimeout(r, 60));
    hold.set("demo", "restart");
    busy = false;
    await t2;
    expect(h.send).not.toHaveBeenCalled();
    expect(hold.reason("demo")).toBe("restart");
  });

  // #1225: a restart may be requested during any await of tryOne. Its hold must survive and the compact must yield.
  it("#1225: a restart requested between the idle check and the compact hold keeps its hold — no /compact", async () => {
    const hold = createCaptainHold();
    let polls = 0;
    // The backlog read is the last await before the compact hold is set.
    const h = harness({ screens: [IDLE], hold, undelivered: () => { if (++polls === 1) hold.set("demo", "restart"); return 0; } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    expect(hold.reason("demo")).toBe("restart");
    expect(h.c.pendingCount()).toBe(1);
  });

  it("#1225: a restart requested while the pane is re-read after the delivery wait — no /compact", async () => {
    let busy = true;
    const hold = createCaptainHold();
    // reads 1-2: the idle polls; read 3: the re-check after the wait. The restart lands during it.
    const h = harness({ screens: [IDLE], hold, undelivered: () => 0, busy: () => busy, onRead: (n) => { if (n === 3) hold.set("demo", "restart"); } });
    h.c.request("demo");
    await h.c.tick();
    const t2 = h.c.tick();
    await new Promise((r) => setTimeout(r, 60));
    busy = false;
    await t2;
    expect(h.send).not.toHaveBeenCalled();
    expect(hold.reason("demo")).toBe("restart");
  });

  it("#1225: a restart requested while /compact is being typed keeps its hold, and no resume is sent", async () => {
    const hold = createCaptainHold();
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], hold, undelivered: () => 0, resume, onSend: () => hold.set("demo", "restart") });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(hold.reason("demo")).toBe("restart");
    h.c.compactDone("demo"); // SessionStart(compact) must not lift the restart's hold either
    expect(hold.reason("demo")).toBe("restart");
    expect(resume).not.toHaveBeenCalled();
    expect(h.c.pendingCount()).toBe(0);
  });

  it("#1034: a busy delivery for another project does not block this compact", async () => {
    const h = harness({ screens: [IDLE], undelivered: () => 0, busy: (p) => p === "other" });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("releases the hold if the send guard defers (nothing was typed)", async () => {
    const h = harness({ screens: [IDLE], undelivered: () => 0, send: async () => { throw new DeferDelivery(null, "draft"); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.c.holdsDelivery("demo")).toBe(false);
  });
});

// #1216: the production timing, modelled. start.ts runs the delivery tick and the compact tick on two 1 s intervals
// created together, so both start at the same instant every second. A delivery pass with nothing to deliver costs two
// cmux round trips (find the workspace, list its surfaces); the compact check comes after three (the same two plus
// the screen read). Measured on a dev daemon with 3 projects: passes ~35–50 ms each, the check at +49–94 ms, inside
// the second project's pass on 45 of 45 ticks.
describe("captain compact vs the delivery tick (#1216)", () => {
  const RTT = 20; // one cmux round trip
  function run(target: string) {
    const rtt = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), RTT));
    const hold = createCaptainHold();
    const busy = new Set<string>();
    // As delivery-loop.ts, per project: mark busy, skip a held project, resolve the captain surface, nothing to deliver.
    const deliveryTick = async () => {
      for (const p of ["a", "b", "c"]) {
        busy.add(p);
        try { if (hold.held(p)) continue; await rtt("ws"); await rtt([]); } finally { busy.delete(p); }
      }
    };
    const logs: string[] = [];
    const send = vi.fn(async () => {});
    const cmux = { findWorkspaceId: () => rtt("ws"), listSurfaces: () => rtt([]), readPaneScreen: () => rtt(IDLE), send } as unknown as DaemonSurfaceDriver;
    const c = createCaptainCompact({
      cmux, log: (l) => logs.push(l), hold, injectedSurfaces: { [target]: SURFACE }, captainTitle: () => `${target}-captain`,
      undeliveredCount: async () => 0, deliveryBusy: (p) => busy.has(p),
    });
    setInterval(() => { void deliveryTick(); }, 1000);
    setInterval(() => { void c.tick(); }, 1000);
    c.request(target);
    return { c, send, logs };
  }

  it.each(["a", "b", "c"])("compacts project %s's idle captain within seconds", async (target) => {
    vi.useFakeTimers();
    try {
      const { send, logs } = run(target);
      await vi.advanceTimersByTimeAsync(5_000);
      // Before the fix: "b" (the middle project) never got here — every check dropped the hold on delivery-in-flight.
      expect(send).toHaveBeenCalledTimes(1);
      expect(logs.some((l) => l.endsWith("/compact sent"))).toBe(true);
    } finally { vi.clearAllTimers(); vi.useRealTimers(); }
  });
});

// #1245: captain compact through the in-session plugin module; the typed path is the fallback.
describe("captain compact via the plugin module", () => {
  const route = (offer: () => Promise<PluginOffer>) => {
    const o = vi.fn(offer);
    return { plugin: { offer: o } as unknown as PluginRoute, offer: o };
  };
  const picked = () => {
    let resolve!: (r: PluginResult) => void;
    let reject!: (e: unknown) => void;
    const result = new Promise<PluginResult>((res, rej) => { resolve = res; reject = rej; });
    return { resolve, reject, offer: async (): Promise<PluginOffer> => ({ picked: true, result, dropped: new Promise<string>(() => {}) }) };
  };
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

  it("module path: no cmux.send, hold kept until done, resume sent after done", async () => {
    const p = picked();
    const r = route(p.offer);
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], plugin: r.plugin, resume });
    h.c.request("demo", " keep PR 7 ");
    await h.c.tick(); await h.c.tick();
    expect(r.offer).toHaveBeenCalledWith({ role: "captain", project: "demo" }, { verb: "compact", args: { instructions: "keep PR 7" } });
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.pendingCount()).toBe(0);
    expect(h.c.holdsDelivery("demo")).toBe(true);
    expect(resume).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.endsWith("sent via plugin"))).toBe(true);
    p.resolve({ status: "done" });
    await flush();
    expect(h.c.holdsDelivery("demo")).toBe(false);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith("demo");
  });

  it("rejected => NOT RUN notice, hold dropped, no resume", async () => {
    const p = picked();
    const notices: string[] = [];
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], plugin: route(p.offer).plugin, resume, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    p.resolve({ status: "rejected", reason: "not enough messages" });
    await flush();
    expect(h.c.holdsDelivery("demo")).toBe(false);
    expect(resume).not.toHaveBeenCalled();
    expect(notices).toEqual(["CAPTAIN COMPACT NOT RUN — not enough messages. Nothing was compacted."]);
  });

  it("a rejected result promise is treated as failed", async () => {
    const p = picked();
    const notices: string[] = [];
    const h = harness({ screens: [IDLE], plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    p.reject(new Error("socket closed"));
    await flush();
    expect(h.c.holdsDelivery("demo")).toBe(false);
    expect(notices).toEqual(["CAPTAIN COMPACT NOT RUN — socket closed. Nothing was compacted."]);
  });

  it("not-picked => typed path in the same tick", async () => {
    const h = harness({ screens: [IDLE], plugin: route(async () => ({ picked: false, why: "not-picked" })).plugin });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.logs.some((l) => l.includes("plugin not-picked — typed path"))).toBe(true);
  });

  it("a not-picked offer re-checks idle before typing: a captain that went busy meanwhile is not typed into", async () => {
    const h = harness({ screens: [IDLE, IDLE, BUSY], plugin: route(async () => ({ picked: false, why: "not-picked" })).plugin });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.pendingCount()).toBe(1);
    expect(h.c.holdsDelivery("demo")).toBe(false);
  });

  it("a restart taking the hold during the not-picked idle re-check stops the typed send", async () => {
    const hold = createCaptainHold();
    let reads = 0;
    const h = harness({ screens: [IDLE], hold, plugin: route(async () => ({ picked: false, why: "not-picked" })).plugin, onRead: (n) => { reads = n; if (n === 3) hold.set("demo", "restart"); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(reads).toBe(3);
    expect(h.send).not.toHaveBeenCalled();
    expect(hold.reason("demo")).toBe("restart");
  });

  it("a failed result after SessionStart(compact) released the hold sends no NOT RUN", async () => {
    const p = picked();
    const notices: string[] = [];
    const h = harness({ screens: [IDLE], plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    h.c.compactDone("demo");
    p.resolve({ status: "failed", reason: "late" });
    await flush();
    expect(notices).toEqual([]);
  });

  it("#1306: a failed module compact still says NOT RUN when a restart took the hold", async () => {
    const p = picked();
    const notices: string[] = [];
    const hold = createCaptainHold({ now: () => 1000 }); // the harness clock
    const h = harness({ screens: [IDLE], hold, plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    hold.set("demo", "restart");
    p.resolve({ status: "failed", reason: "session ended" });
    await flush();
    expect(notices).toEqual(["CAPTAIN COMPACT NOT RUN — session ended. Nothing was compacted."]);
    expect(hold.reason("demo")).toBe("restart");
  });

  it("#1306: a daemon that stops says which queued compact will never run, once", async () => {
    const notices: string[] = [];
    const h = harness({ screens: [IDLE], notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.abandon(); await h.c.abandon();
    expect(notices).toEqual(["CAPTAIN COMPACT NOT RUN — the daemon stopped before it ran. Nothing was compacted."]);
    expect(h.c.pendingCount()).toBe(0);
  });

  it("a done result after the hold lapsed sends one DONE (late) correction and resumes", async () => {
    const p = picked();
    const notices: string[] = [];
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], holdMs: 1000, plugin: route(p.offer).plugin, resume, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    h.advance(2000);
    expect(h.c.holdsDelivery("demo")).toBe(false); // lapses
    expect(notices.some((n) => n.startsWith("CAPTAIN COMPACT UNCONFIRMED"))).toBe(true);
    notices.length = 0;
    p.resolve({ status: "done" });
    await flush();
    expect(notices).toEqual(["CAPTAIN COMPACT DONE (late) — the module finished after the hold lapsed."]);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("a done result after SessionStart(compact) released the hold sends no second DONE", async () => {
    const p = picked();
    const notices: string[] = [];
    const h = harness({ screens: [IDLE], plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    h.c.compactDone("demo");
    p.resolve({ status: "done" });
    await flush();
    expect(notices).toEqual([]);
  });

  it("a rejected result after the hold lapsed sends the NOT RUN notice (trailing period stripped)", async () => {
    const p = picked();
    const notices: string[] = [];
    const h = harness({ screens: [IDLE], holdMs: 1000, plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    h.advance(2000);
    expect(h.c.holdsDelivery("demo")).toBe(false);
    notices.length = 0;
    p.resolve({ status: "rejected", reason: "not enough messages." });
    await flush();
    expect(notices).toEqual(["CAPTAIN COMPACT NOT RUN — not enough messages. Nothing was compacted."]);
  });

  it("a registry-closed result sends no notice", async () => {
    const p = picked();
    const notices: string[] = [];
    const h = harness({ screens: [IDLE], plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    p.resolve({ status: "failed", reason: REGISTRY_CLOSED });
    await flush();
    expect(notices).toEqual([]);
    expect(h.logs.some((l) => l.includes("plugin control closed"))).toBe(true);
  });

  it("an offer that throws falls back to the typed path", async () => {
    const h = harness({ screens: [IDLE], plugin: route(async () => { throw new Error("boom"); }).plugin });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.logs.some((l) => l.includes("plugin offer failed (boom)"))).toBe(true);
  });

  it("restart hold still wins: no offer while a restart owns the captain", async () => {
    const hold = createCaptainHold();
    hold.set("demo", "restart");
    const r = route(async () => ({ picked: false, why: "not-picked" }));
    const h = harness({ screens: [IDLE], plugin: r.plugin, hold });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(r.offer).not.toHaveBeenCalled();
  });

  it("a restart that takes the hold after pickup gets no resume and keeps its hold", async () => {
    const p = picked();
    const hold = createCaptainHold();
    const resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], plugin: route(p.offer).plugin, resume, hold });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    hold.set("demo", "restart");
    p.resolve({ status: "done" });
    await flush();
    expect(resume).not.toHaveBeenCalled();
    expect(hold.reason("demo")).toBe("restart");
  });

  it("a restart taking the hold while the offer waits blocks the typed fallback", async () => {
    const hold = createCaptainHold();
    let settle!: (o: PluginOffer) => void;
    const r = route(() => new Promise<PluginOffer>((res) => { settle = res; }));
    const h = harness({ screens: [IDLE], plugin: r.plugin, hold });
    h.c.request("demo");
    await h.c.tick();
    const second = h.c.tick();
    await new Promise((res) => setTimeout(res, 0));
    hold.set("demo", "restart");
    settle({ picked: false, why: "not-picked" });
    await second;
    expect(h.send).not.toHaveBeenCalled();
    expect(hold.reason("demo")).toBe("restart");
  });

  it("request refuses focus text over 20000 chars", () => {
    const h = harness({ screens: [IDLE] });
    expect(() => h.c.request("demo", "x".repeat(20_001))).toThrow("focus text too long (max 20000 chars)");
  });
});

describe("captain compact notices (#1245)", () => {
  it("queue timeout notifies", async () => {
    const notices: string[] = [];
    const h = harness({ screens: [BUSY], timeoutMs: 120_000, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick();
    h.advance(121_000);
    await h.c.tick();
    expect(notices).toEqual(["CAPTAIN COMPACT NOT RUN — timed out after 2min waiting for an idle captain (last: turn-in-flight). Nothing was compacted."]);
  });

  it("hold lapse notifies", async () => {
    const notices: string[] = [];
    const h = harness({ screens: [IDLE], undelivered: () => 0, holdMs: 180_000, notify: (_p, t) => { notices.push(t); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    h.advance(181_000);
    expect(h.c.holdsDelivery("demo")).toBe(false);
    expect(notices).toEqual(["CAPTAIN COMPACT UNCONFIRMED — no finish signal within 3min; delivery resumes now."]);
  });
});

// #1246: idle from the module's session state.
describe("captain compact idle from the module's session state", () => {
  const withState = (state: { session?: { status: string; waitingFor?: string } }, offer: () => Promise<PluginOffer>) =>
    ({ offer: vi.fn(offer), moduleState: () => state }) as unknown as PluginRoute;
  it("answering module: idle from session state, screen never read", async () => {
    const reads = vi.fn();
    const plugin = withState({ session: { status: "idle" } }, async () => ({ picked: true, result: new Promise<PluginResult>(() => {}), dropped: new Promise<string>(() => {}) }));
    const h = harness({ screens: [BUSY], plugin, onRead: reads });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(reads).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.endsWith("sent via plugin"))).toBe(true);
  });
  it("module busy keeps the compact queued", async () => {
    const state = { session: { status: "busy" } };
    const plugin = withState(state, async () => ({ picked: false, why: "not-answering" }));
    const h = harness({ screens: [IDLE], plugin });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.c.pendingCount()).toBe(1);
    expect(h.send).not.toHaveBeenCalled();
    state.session.status = "idle";
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});

// #1246: the module's draft report defers the typed /compact.
describe("captain compact typed path with the module's input state", () => {
  it("module draft defers the typed /compact; empty does not skip the guarded send", async () => {
    const state = { input: "draft" };
    const plugin = { offer: async () => ({ picked: false, why: "not-answering" }), moduleState: () => state } as unknown as PluginRoute;
    const h = harness({ screens: [IDLE], plugin });
    h.c.request("demo", "focus");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    state.input = "empty";
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});

// t35: a message that wakes the commander goes out after the compact, and is never lost to it.
describe("captain compact before a message", () => {
  const first = (order: string[], timeoutMs = 120_000) => ({ after: () => { order.push("message"); }, timeoutMs });

  it("puts the message out once /compact is sent, while delivery is held, and asks for no resume turn", async () => {
    const order: string[] = [], hold = createCaptainHold({ now: () => 1000 }), resume = vi.fn(async () => {});
    const h = harness({ screens: [IDLE], hold, resume, onSend: () => order.push("compact") });
    h.c.request("demo", "keep", { after: () => { order.push(`message, held: ${hold.held("demo")}`); }, timeoutMs: 120_000 });
    expect(order).toEqual([]);
    await h.c.tick(); await h.c.tick();
    expect(order).toEqual(["compact", "message, held: true"]);
    expect(resume).not.toHaveBeenCalled();
    h.c.compactDone("demo");
    expect(hold.held("demo")).toBe(false);
  });

  it("the same through the module, also when the compact then fails; nobody gets a notice", async () => {
    const order: string[] = [], hold = createCaptainHold({ now: () => 1000 }), resume = vi.fn(async () => {}), notify = vi.fn();
    let end!: (r: PluginResult) => void;
    const plugin = { offer: async () => ({ picked: true, result: new Promise<PluginResult>((r) => { end = r; }) }) } as unknown as PluginRoute;
    const h = harness({ screens: [IDLE], hold, resume, notify, plugin });
    h.c.request("demo", "keep", first(order));
    await h.c.tick(); await h.c.tick();
    expect(order).toEqual(["message"]);
    expect(hold.held("demo")).toBe(true);
    end({ status: "failed", reason: "no" } as PluginResult);
    await new Promise((r) => setImmediate(r));
    expect(hold.held("demo")).toBe(false);
    expect(notify).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it("a captain that stays busy gets the message as it is when the time is up, without a notice", async () => {
    const order: string[] = [], notify = vi.fn();
    const h = harness({ screens: [BUSY], notify });
    h.c.request("demo", "keep", first(order));
    await h.c.tick(); h.advance(119_000); await h.c.tick();
    expect(order).toEqual([]);
    h.advance(2_000); await h.c.tick(); await h.c.tick();
    expect(order).toEqual(["message"]);
    expect(h.send).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("goes at once while a compact or a restart already holds delivery", () => {
    const order: string[] = [], hold = createCaptainHold({ now: () => 1000 });
    hold.set("demo", "restart");
    const h = harness({ screens: [IDLE], hold });
    h.c.request("demo", "keep", first(order));
    expect(order).toEqual(["message"]);
    expect(h.c.pendingCount()).toBe(0);
  });

  it("a compact somebody asked for keeps its focus and its resume turn, in either order", async () => {
    for (const askedFirst of [true, false]) {
      const order: string[] = [], resume = vi.fn(async () => {});
      const h = harness({ screens: [IDLE], resume });
      if (askedFirst) h.c.request("demo", "mine");
      h.c.request("demo", "keep", first(order));
      if (!askedFirst) h.c.request("demo", "mine");
      await h.c.tick(); await h.c.tick(); await h.c.tick();
      expect(h.send.mock.calls).toEqual([[SURFACE, "/compact mine", { agent: "claude" }]]);
      expect(order).toEqual(["message"]);
      expect(resume).toHaveBeenCalledTimes(1);
    }
  });

  it("a daemon that stops puts the message out, and says nothing of the compact", async () => {
    const order: string[] = [], notify = vi.fn();
    const h = harness({ screens: [BUSY], notify });
    h.c.request("demo", "keep", first(order));
    await h.c.abandon();
    expect(order).toEqual(["message"]);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("deliverCompactResume (#1100)", () => {
  const mk = (sendOverChannel: Parameters<typeof deliverCompactResume>[2]["sendOverChannel"]) => ({ sendOverChannel, enqueue: vi.fn(async () => 1), log: vi.fn() });

  it("a channel that takes the message leaves the mailbox alone", async () => {
    const d = mk(async () => ({ handled: true }));
    await deliverCompactResume("p", "resume", d);
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("a channel that does not take it puts it in the mailbox instead of only logging", async () => {
    const d = mk(async () => ({ handled: false }));
    await deliverCompactResume("p", "resume", d);
    expect(d.enqueue).toHaveBeenCalledWith("p", "resume");
  });

  it("a held message goes to the mailbox, which offers it until it arrives (#1266)", async () => {
    const d = mk(async () => ({ handled: true, outcome: { status: "held", via: "claude-peer", reason: "approval", msgId: "m" } }));
    await deliverCompactResume("p", "resume", d);
    expect(d.enqueue).toHaveBeenCalledWith("p", "resume");
  });

  it("a channel that throws falls back to the mailbox too", async () => {
    const d = mk(async () => { throw new Error("socket reset"); });
    await deliverCompactResume("p", "resume", d);
    expect(d.enqueue).toHaveBeenCalledWith("p", "resume");
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining("socket reset"));
  });
});

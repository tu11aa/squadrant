// #1010: captain compact types /compact only into an idle, clear pane, and times out cleanly.
import { describe, it, expect, vi } from "vitest";
import { createCaptainCompact, DEFAULT_COMPACT_FOCUS } from "../captain-compact.js";
import { DeferDelivery, SubmitUnconfirmed } from "../../delivery/defer-delivery.js";
import type { DaemonSurfaceDriver } from "../../interfaces.js";
import { createCaptainHold } from "../captain-hold.js";

const SURFACE = { workspaceId: "w", surfaceId: "s", title: "demo-captain" };
const BUSY = "✻ Cogitating… (12s · ↓ 1.2k tokens · esc to interrupt)\n╭──╮\n│ > │\n╰──╯";
const IDLE = "╭──╮\n│ > │\n╰──╯\n  ⏵⏵ accept edits on";

function harness(opts: {
  screens: string[]; send?: () => Promise<void>; timeoutMs?: number;
  undelivered?: () => number; busy?: (project: string) => boolean; holdMs?: number; onSend?: () => void; resume?: (p: string) => Promise<void>;
  hold?: ReturnType<typeof createCaptainHold>; activity?: () => { activity: "busy" | "idle" } | undefined;
}) {
  let t = 1000;
  const logs: string[] = [];
  const screens = [...opts.screens];
  const send = vi.fn(async () => { opts.onSend?.(); await (opts.send ?? (async () => {}))(); });
  const cmux = {
    findWorkspaceId: async () => null,
    listSurfaces: async () => [],
    readPaneScreen: async () => (screens.length > 1 ? screens.shift()! : screens[0]),
    send,
  } as unknown as DaemonSurfaceDriver;
  const c = createCaptainCompact({
    cmux, log: (l) => logs.push(l), now: () => t, timeoutMs: opts.timeoutMs ?? 600_000,
    injectedSurfaces: { demo: SURFACE }, captainTitle: () => "demo-captain",
    undeliveredCount: opts.undelivered ? async () => opts.undelivered!() : undefined,
    deliveryBusy: opts.busy, holdMs: opts.holdMs, resume: opts.resume,
    hold: opts.hold, activity: opts.activity as never,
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

  it("does not commit while a delivery pass is mid-flight — releases the hold and retries", async () => {
    let busy = true;
    const h = harness({ screens: [IDLE], undelivered: () => 0, busy: () => busy });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.holdsDelivery("demo")).toBe(false);
    busy = false;
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("#1034: a busy delivery for another project does not block this compact", async () => {
    const h = harness({ screens: [IDLE], undelivered: () => 0, busy: (p) => p === "other" });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("#1034: a short in-flight delivery for the same project delays by one tick only", async () => {
    let busy = true;
    const h = harness({ screens: [IDLE], undelivered: () => 0, busy: (p) => p === "demo" && busy });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick(); // idle polls met, busy blocks the commit
    expect(h.send).not.toHaveBeenCalled();
    busy = false;
    await h.c.tick(); // idlePolls were not reset — sends on the very next tick
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("releases the hold if the send guard defers (nothing was typed)", async () => {
    const h = harness({ screens: [IDLE], undelivered: () => 0, send: async () => { throw new DeferDelivery(null, "draft"); } });
    h.c.request("demo");
    await h.c.tick(); await h.c.tick();
    expect(h.c.holdsDelivery("demo")).toBe(false);
  });
});

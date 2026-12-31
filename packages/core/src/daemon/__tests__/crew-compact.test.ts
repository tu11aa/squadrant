import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "@squadrant/shared";
// #1051: crew compact types /compact only into an idle crew pane, holds `crew send` meanwhile, and refuses what it cannot compact.
import { describe, it, expect, vi } from "vitest";
import type { TaskRecord } from "@squadrant/shared";
import { createCrewCompact } from "../crew-compact.js";
import { reduce } from "../../state-machine.js";
import { DeferDelivery, SubmitUnconfirmed } from "../../delivery/defer-delivery.js";
import type { DaemonSurfaceDriver } from "../../interfaces.js";
import { REGISTRY_CLOSED, type ModuleState, type PluginOffer, type PluginResult, type PluginRoute } from "../../plugin-control/types.js";

const SURFACE = { workspaceId: "w", surfaceId: "s", title: "🔧 demo:crew-1" };
const BUSY = "✻ Cogitating… (12s · ↓ 1.2k tokens · esc to interrupt)\n╭──╮\n│ > │\n╰──╯";
const IDLE = "╭──╮\n│ > │\n╰──╯\n  ⏵⏵ accept edits on";

const rec = (o: Partial<TaskRecord> = {}): TaskRecord =>
  ({ id: "t1", project: "demo", name: "crew-1", provider: "claude", state: "awaiting-input", createdAt: 1, ...o }) as TaskRecord;

function harness(o: { task?: Partial<TaskRecord>; screens?: string[]; send?: () => Promise<void>; holdMs?: number; surface?: boolean; hangSurface?: boolean; notify?: (p: string, t: string) => void; plugin?: PluginRoute } = {}) {
  let t = 1000;
  const logs: string[] = [];
  const task = rec({ attempts: [], ...o.task });
  const screens = [...(o.screens ?? [IDLE])];
  const send = vi.fn(async () => { await (o.send ?? (async () => {}))(); });
  const cmux = {
    findWorkspaceId: o.hangSurface ? () => new Promise<null>(() => {}) : async () => null,
    listSurfaces: async () => [],
    readPaneScreen: async () => (screens.length > 1 ? screens.shift()! : screens[0]),
    send,
  } as unknown as DaemonSurfaceDriver;
  // #1089: endTurn runs the real reducer over the shared record, as the daemon's ingest does.
  const c = createCrewCompact({
    cmux, log: (l) => logs.push(l), now: () => t, holdMs: o.holdMs, notify: o.notify, plugin: o.plugin,
    endTurn: (_p, id) => { Object.assign(task, reduce(task, { type: "task.turn.completed", id, turnId: "compact" }, t)); },
    tasks: () => [task], captainTitle: () => "demo-captain",
    injectedSurfaces: o.surface === false ? {} : { "demo:crew-1": SURFACE },
  });
  return { c, send, logs, task, advance: (ms: number) => { t += ms; } };
}

describe("crew compact", () => {
  it("queues, waits while the crew is mid-turn, types once idle, then holds until SessionStart(compact)", async () => {
    const h = harness({ screens: [BUSY, IDLE] });
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    await expect(h.c.request("demo", "crew-1", "  keep PR 7 ")).resolves.toEqual({ queued: true, agent: "claude", joined: false });
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true); // queued ⇒ sends already wait
    await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    await h.c.tick(); // idle poll 1
    await h.c.tick(); // idle poll 2 → send
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact keep PR 7", { agent: "claude" });
    expect(h.c.pendingCount()).toBe(0);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true); // typed, compact still running
    h.c.compactDone("t1");
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false); // sends resume, after the compact
  });

  it("types /compact exactly once when the next interval tick fires while the send is still in flight", async () => {
    const releases: Array<() => void> = [];
    const h = harness({ send: () => new Promise<void>((r) => { releases.push(r); }) });
    await h.c.request("demo", "crew-1");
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

  it("does not type while the task is working, even with an idle-looking pane", async () => {
    const h = harness({ task: { state: "working" } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    h.task.state = "awaiting-input";
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact", { agent: "claude" });
  });

  it("compacts an already-idle crew whose task is done and carries a stale pendingTool", async () => {
    const h = harness({ task: { state: "done", pendingTool: { name: "mcp__squadrant__crew_signal_done", since: 1 } } });
    await h.c.request("demo", "crew-1", "smoke");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact smoke", { agent: "claude" });
  });

  it("still waits on a live task's open tool, and says why", async () => {
    const h = harness({ task: { state: "awaiting-input", pendingTool: { name: "Bash", since: 1 } } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.includes("still waiting (tool-open)"))).toBe(true);
  });

  it("waits through an open tool call and a send-guard deferral, then types", async () => {
    let calls = 0;
    const h = harness({ send: async () => { if (++calls === 1) throw new DeferDelivery(null, "draft"); } });
    h.task.pendingTool = { name: "Bash", since: 1 };
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    h.task.pendingTool = undefined;
    await h.c.tick(); await h.c.tick(); // deferred
    expect(h.c.pendingCount()).toBe(1);
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.c.pendingCount()).toBe(0);
  });

  it("a stable screen-parsed draft (a Claude Code prompt suggestion) earns the probe send; a changing draft never does", async () => {
    // Real typed text and a dim suggestion look identical on the screen path: both throw DeferDelivery(draft).
    // Without the probe the compact waits forever; with it, send() runs the backspace liveness test.
    const sends: Array<{ probe?: boolean }> = [];
    const suggestion = "close #1228 as fixed by #1178";
    const h = harness({ send: async () => {} });
    h.send.mockImplementation((async (_s: unknown, _t: string, opts: { probe?: boolean }) => {
      sends.push(opts);
      if (!opts.probe) throw new DeferDelivery(suggestion, "draft");
    }) as never);
    await h.c.request("demo", "crew-1");
    for (let i = 0; i < 20 && h.c.pendingCount() > 0; i++) await h.c.tick();
    expect(h.c.pendingCount()).toBe(0);
    expect(sends.at(-1)).toEqual({ agent: "claude", probe: true });
    expect(sends.slice(0, -1).every((o) => o.probe === undefined)).toBe(true);

    // A draft that keeps changing is a human typing: never probed.
    const changing: Array<{ probe?: boolean }> = [];
    let n = 0;
    const h2 = harness({ send: async () => {} });
    h2.send.mockImplementation((async (_s: unknown, _t: string, opts: { probe?: boolean }) => {
      changing.push(opts);
      throw new DeferDelivery(`typing ${++n}`, "draft");
    }) as never);
    await h2.c.request("demo", "crew-1");
    for (let i = 0; i < 30; i++) await h2.c.tick();
    expect(h2.c.pendingCount()).toBe(1);
    expect(changing.some((o) => o.probe)).toBe(false);
  });

  it("a native draft verdict (no content) is never probed", async () => {
    const opts: Array<{ probe?: boolean }> = [];
    const h = harness({ send: async () => {} });
    h.send.mockImplementation((async (_s: unknown, _t: string, o: { probe?: boolean }) => { opts.push(o); throw new DeferDelivery(null, "draft"); }) as never);
    await h.c.request("demo", "crew-1");
    for (let i = 0; i < 30; i++) await h.c.tick();
    expect(opts.length).toBeGreaterThan(3);
    expect(opts.some((o) => o.probe)).toBe(false);
    expect(h.logs.some((l) => l.includes("still waiting (draft (native))"))).toBe(true);
  });

  it("says why it is waiting when the send guard keeps deferring (no-box), once a minute", async () => {
    const h = harness({ send: async () => { throw new DeferDelivery(null, "no-box"); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick(); // idle ×2 → send → deferred
    expect(h.logs.filter((l) => l.includes("still waiting (no-box)"))).toHaveLength(1);
    await h.c.tick(); await h.c.tick(); // same minute → no second line
    expect(h.logs.filter((l) => l.includes("still waiting (no-box)"))).toHaveLength(1);
    h.advance(61_000);
    await h.c.tick(); await h.c.tick();
    expect(h.logs.filter((l) => l.includes("still waiting (no-box)"))).toHaveLength(2);
  });

  it("#1087: an unconfirmed submit is not reported sent — stays pending, logged", async () => {
    const h = harness({ send: async () => { throw new SubmitUnconfirmed(); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick(); // idle ×2 → typed, Enter never confirmed
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.c.pendingCount()).toBe(1);
    expect(h.logs.some((l) => l.includes("submit unconfirmed"))).toBe(true);
    expect(h.logs.some((l) => l.includes("/compact sent"))).toBe(false);
  });

  it("cancel drops a queued compact and its send hold, and is a no-op when nothing is queued", async () => {
    const h = harness({ task: { state: "awaiting-input" }, screens: [BUSY] });
    expect(h.c.cancel("demo", "crew-1")).toEqual({ cancelled: false });
    await h.c.request("demo", "crew-1");
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
    expect(h.c.cancel("demo", "crew-1")).toEqual({ cancelled: true });
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    expect(h.c.pendingCount()).toBe(0);
    expect(h.logs.filter((l) => l.includes("cancelled"))).toHaveLength(1);
    await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("cancel also releases the hold of a compact already typed", async () => {
    const h = harness();
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
    expect(h.c.cancel("demo", "crew-1")).toEqual({ cancelled: true });
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
  });

  it("opencode crews are typed with the opencode grammar and judged by task state, not the Claude spinner", async () => {
    const h = harness({ task: { provider: "opencode" }, screens: [BUSY] });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact", { agent: "opencode" });
  });

  it("the hold lapses on its own if no SessionStart(compact) arrives", async () => {
    const h = harness({ holdMs: 5000 });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
    h.advance(6000);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    expect(h.logs.some((l) => l.includes("hold lapsed"))).toBe(true);
  });

  // #1227: the captain hears about every outcome of a compact it asked for, exactly once.
  it("tells the captain once when the compact finishes", async () => {
    const notices: string[] = [];
    const h = harness({ notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(notices).toEqual([]);
    h.c.compactDone("t1");
    h.c.compactDone("t1"); // a repeat SessionStart must not repeat the line
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^CREW COMPACT DONE \[demo:crew-1\]/);
  });

  it("tells the captain once when the hold lapses unconfirmed, even if nobody asks holdsCrew", async () => {
    const notices: string[] = [];
    const h = harness({ holdMs: 5000, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    h.advance(6000);
    await h.c.tick();
    h.c.holdsCrew("demo", "crew-1");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^CREW COMPACT UNCONFIRMED \[demo:crew-1\]/);
  });

  it("a notice that did not reach the captain is told to Patrol", async () => {
    const inbox = path.join(stateRoot(), "patrol", "inbox");
    fs.rmSync(inbox, { recursive: true, force: true });
    const h = harness({ task: { state: "working" }, notify: async () => { throw new Error("disk full"); } });
    await h.c.request("demo", "crew-1");
    h.task.state = "cancelled";
    await h.c.tick();
    expect(fs.readdirSync(inbox).map((f) => JSON.parse(fs.readFileSync(path.join(inbox, f), "utf-8")) as object)).toMatchObject([{ area: "messages", first: true, project: "demo" }]);
  });

  it("tells the captain when a queued compact is dropped because the crew ended", async () => {
    const notices: string[] = [];
    const h = harness({ task: { state: "working" }, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    h.task.state = "cancelled";
    await h.c.tick();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^CREW COMPACT DROPPED \[demo:crew-1\] — the crew ended/);
  });

  it("refuses a crew under operator takeover, at request time", async () => {
    const h = harness({ task: { operatorHold: { since: 1 } } });
    await expect(h.c.request("demo", "crew-1")).rejects.toThrow(/operator takeover/);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
  });

  it("drops a queued compact when the operator takes over before it runs", async () => {
    const h = harness({ task: { state: "working" } });
    await h.c.request("demo", "crew-1");
    h.task.operatorHold = { since: 2 };
    await h.c.tick();
    expect(h.c.pendingCount()).toBe(0);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("refuses gemini and codex crews, unknown crews, ended crews and crews without a pane", async () => {
    await expect(harness({ task: { provider: "gemini" } }).c.request("demo", "crew-1")).rejects.toThrow(/gemini.*fresh crew/);
    await expect(harness({ task: { provider: "codex" } }).c.request("demo", "crew-1")).rejects.toThrow(/codex.*fresh crew/);
    await expect(harness().c.request("demo", "nope")).rejects.toThrow(/not found/);
    await expect(harness({ task: { state: "cancelled" } }).c.request("demo", "crew-1")).rejects.toThrow(/ended/);
    await expect(harness({ surface: false }).c.request("demo", "crew-1")).rejects.toThrow(/no live pane/);
  });

  // #1125: the old 600s cap silently dropped a compact queued for a crew still mid-turn.
  it("keeps waiting for a working crew within the 10-minute cap, then types once idle", async () => {
    const h = harness({ task: { state: "working" } });
    await h.c.request("demo", "crew-1");
    h.advance(9 * 60_000);
    await h.c.tick();
    expect(h.c.pendingCount()).toBe(1);
    expect(h.logs.some((l) => l.includes("timed out"))).toBe(false);
    h.task.state = "awaiting-input";
    await h.c.tick();
    await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  // #1133: a queued compact must never deadlock a blocked crew's answer.
  it("does not hold sends while the crew is busy (blocked/working), holds once it is idle", async () => {
    const h = harness({ task: { state: "blocked" } });
    await h.c.request("demo", "crew-1");
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    h.task.state = "working";
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    h.task.state = "awaiting-input";
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
    await h.c.tick();
    await h.c.tick(); // typed
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true); // typed ⇒ the hold map keeps it
  });

  it("drops after the queue cap, releases the hold and tells the captain once", async () => {
    const notices: string[] = [];
    const h = harness({ task: { state: "working" }, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    h.advance(11 * 60_000);
    await h.c.tick();
    await h.c.tick();
    expect(h.c.pendingCount()).toBe(0);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    expect(h.logs.some((l) => l.includes("timed out"))).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/CREW COMPACT DROPPED \[demo:crew-1\].*NOT compacted/);
  });

  it("collapses a repeat request into the pending one and lets a new --keep replace the old", async () => {
    const h = harness({ screens: [IDLE] });
    await expect(h.c.request("demo", "crew-1", "old")).resolves.toMatchObject({ joined: false });
    await expect(h.c.request("demo", "crew-1")).resolves.toMatchObject({ joined: true });
    await expect(h.c.request("demo", "crew-1", "new")).resolves.toMatchObject({ joined: true });
    expect(h.c.pendingCount()).toBe(1);
    expect(h.logs.filter((l) => l.endsWith("waiting for idle crew") || l.includes("queued, waiting"))).toHaveLength(1);
    await h.c.tick();
    await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact new", { agent: "claude" });
  });

  it("acks a request even when the pane lookup hangs (the caller must not time out)", async () => {
    vi.useFakeTimers();
    try {
      const h = harness({ hangSurface: true });
      const p = h.c.request("demo", "crew-1");
      await vi.advanceTimersByTimeAsync(3100);
      await expect(p).resolves.toMatchObject({ queued: true });
      expect(h.c.pendingCount()).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  // #1087: an Enter that never confirms is retried, then reported — never logged as sent.
  it("drops with a captain notice after repeated unconfirmed submits, never logging 'sent'", async () => {
    const notices: string[] = [];
    const h = harness({ send: async () => { throw new SubmitUnconfirmed(); }, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    for (let i = 0; i < 12; i++) await h.c.tick();
    expect(h.c.pendingCount()).toBe(0);
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(h.logs.some((l) => l.endsWith("/compact sent"))).toBe(false);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/Enter never confirmed/);
  });

  // #1089: no Stop follows a compact, so SessionStart(compact) closes the turn (after a PreCompact(manual)).
  it("a compact returns the crew to idle, and a second compact types again", async () => {
    const h = harness();
    for (let round = 0; round < 2; round++) {
      await h.c.request("demo", "crew-1");
      await h.c.tick();
      await h.c.tick();
      expect(h.send).toHaveBeenCalledTimes(round + 1);
      h.c.compactBegin("demo", "t1");        // PreCompact(manual)
      h.task.state = "working";               // the other lifecycle sources leave it working
      h.c.compactDone("t1");                  // SessionStart(compact)
      expect(h.task.state).toBe("awaiting-input");
    }
  });

  it("a hand-typed compact (no daemon request) also returns the crew to idle", () => {
    const h = harness({ task: { state: "working" } });
    h.c.compactBegin("demo", "t1");
    h.c.compactDone("t1");
    expect(h.task.state).toBe("awaiting-input");
  });

  it("a compact with no /compact prompt (auto-compact in a live turn) leaves the task working", () => {
    const h = harness({ task: { state: "working" } });
    h.c.compactDone("t1");
    expect(h.task.state).toBe("working");
  });

  it("a compact that never reaches SessionStart does not mark a later auto-compact", () => {
    const h = harness({ task: { state: "working" } });
    h.c.compactBegin("demo", "t1");
    h.advance(11 * 60_000);
    h.c.compactDone("t1");
    expect(h.task.state).toBe("working");
  });

  it("a crew already idle is left alone (no synthetic turn-end to consume a pending reply)", () => {
    const h = harness();
    h.c.compactBegin("demo", "t1");
    h.c.compactDone("t1");
    expect(h.task.state).toBe("awaiting-input");
  });

  it("a blocked crew stays blocked through a compact", () => {
    const h = harness({ task: { state: "blocked" } });
    h.c.compactBegin("demo", "t1");
    h.c.compactDone("t1");
    expect(h.task.state).toBe("blocked");
  });
});

// #1245: crew compact through the in-session plugin module; the typed path is the fallback.
describe("crew compact via the plugin module", () => {
  function route(offer: PluginOffer | (() => Promise<PluginOffer>)) {
    const offer_ = vi.fn(async (..._a: unknown[]) => (typeof offer === "function" ? offer() : offer));
    return { plugin: { offer: offer_ } as unknown as PluginRoute, offer: offer_ };
  }
  const picked = () => {
    let settle!: (r: PluginResult) => void;
    const result = new Promise<PluginResult>((r) => { settle = r; });
    return { offer: { picked: true, result } as PluginOffer, settle };
  };
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

  it("module path: no cmux.send, hold set, DONE notice after result done", async () => {
    const notices: string[] = [];
    const p = picked();
    const r = route(p.offer);
    const h = harness({ plugin: r.plugin, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1", "keep PR 7");
    await h.c.tick(); // idle poll 1
    expect(r.offer).not.toHaveBeenCalled();
    await h.c.tick(); // idle poll 2 -> offer
    expect(r.offer).toHaveBeenCalledWith({ role: "crew", taskId: "t1" }, { verb: "compact", args: { instructions: "keep PR 7" } });
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.pendingCount()).toBe(0);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
    expect(h.logs.some((l) => l.endsWith("sent via plugin"))).toBe(true);
    p.settle({ status: "done" });
    await flush();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    expect(notices.some((n) => n.startsWith("CREW COMPACT DONE"))).toBe(true);
  });

  // A crew that asked its captain something and ended its turn: `blocked` on the record, idle at its prompt.
  it("compacts a crew that waits for an answer at its prompt, and leaves it blocked", async () => {
    const p = picked();
    const r = route(p.offer);
    r.plugin.moduleState = () => ({ input: "empty", session: { status: "idle" } });
    const h = harness({ task: { state: "blocked", question: "Which one?" }, plugin: r.plugin });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(r.offer).toHaveBeenCalledTimes(1);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
    p.settle({ status: "done" });
    await flush();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    expect(h.task).toMatchObject({ state: "blocked", question: "Which one?" });
  });

  it.each<[string, ModuleState | undefined]>([
    ["a turn is running", { input: "empty", session: { status: "busy" } }],
    ["a prompt is open", { input: "empty", session: { status: "waiting" } }],
    ["a dialog is open", { input: "dialog", session: { status: "idle" } }],
    ["the session state is unknown", { input: "empty" }],
    ["no module answers", undefined],
  ])("a blocked crew is left alone while %s, and its answer is not held", async (_why, state) => {
    const notices: string[] = [];
    const r = route(picked().offer);
    r.plugin.moduleState = () => state;
    const h = harness({ task: { state: "blocked" }, plugin: r.plugin, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    for (let i = 0; i < 4; i++) await h.c.tick();
    expect(r.offer).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    h.advance(11 * 60_000);
    await h.c.tick();
    expect(notices).toEqual([expect.stringContaining("(last: state-blocked)")]);
  });

  it("types nothing into a blocked crew whose module does not take the compact, and offers it again", async () => {
    const p = picked();
    let first = true;
    const r = route(async () => { if (first) { first = false; return { picked: false, why: "not-picked" } as PluginOffer; } return p.offer; });
    r.plugin.moduleState = () => ({ input: "empty", session: { status: "idle" } });
    const h = harness({ task: { state: "blocked" }, plugin: r.plugin });
    await h.c.request("demo", "crew-1");
    for (let i = 0; i < 3; i++) await h.c.tick();
    expect(r.offer).toHaveBeenCalledTimes(1);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    await h.c.tick();
    expect(r.offer).toHaveBeenCalledTimes(2);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.pendingCount()).toBe(0);
  });

  it("long keep goes to the module verbatim", async () => {
    const keep = "k".repeat(1600);
    const r = route(picked().offer);
    const h = harness({ plugin: r.plugin });
    await h.c.request("demo", "crew-1", keep);
    await h.c.tick(); await h.c.tick();
    expect((r.offer.mock.calls[0][1] as { args: { instructions: string } }).args.instructions).toBe(keep);
  });

  it("a keep over the module limit is refused at request", async () => {
    const h = harness({ plugin: route(picked().offer).plugin });
    await expect(h.c.request("demo", "crew-1", "k".repeat(20_001))).rejects.toThrow("keep text too long (max 20000 chars)");
  });

  it("rejected => NOT RUN notice, hold released, no typed send, no lapse notice", async () => {
    const notices: string[] = [];
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    p.settle({ status: "rejected", reason: "busy" });
    await flush();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
    expect(notices).toEqual(["CREW COMPACT NOT RUN [demo:crew-1] — busy. The crew was NOT compacted; re-run 'squadrant crew compact demo crew-1' when you want it."]);
    h.advance(60 * 60_000);
    await h.c.tick();
    expect(notices).toHaveLength(1);
  });

  it("a done result after SessionStart(compact) already released the hold sends nothing more", async () => {
    const notices: string[] = [];
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    h.c.compactDone("t1"); // SessionStart(compact) first
    notices.length = 0;
    p.settle({ status: "done" });
    await flush();
    expect(notices).toEqual([]);
  });

  it("a failed result after SessionStart(compact) released the hold sends no contradicting NOT RUN", async () => {
    const notices: string[] = [];
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    h.c.compactDone("t1");
    notices.length = 0;
    p.settle({ status: "failed", reason: "late." });
    await flush();
    expect(notices).toEqual([]);
  });

  it("a done result after the hold lapsed sends one DONE (late) correction", async () => {
    const notices: string[] = [];
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin, holdMs: 1000, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    h.advance(2000);
    await h.c.tick(); // lapses
    expect(notices.some((n) => n.startsWith("CREW COMPACT UNCONFIRMED"))).toBe(true);
    notices.length = 0;
    p.settle({ status: "done" });
    await flush();
    expect(notices).toEqual(["CREW COMPACT DONE (late) [demo:crew-1] — the module finished after the hold lapsed."]);
  });

  it("a rejected result after the hold lapsed sends the NOT RUN notice", async () => {
    const notices: string[] = [];
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin, holdMs: 1000, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    h.advance(2000);
    await h.c.tick();
    notices.length = 0;
    p.settle({ status: "rejected", reason: "busy" });
    await flush();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^CREW COMPACT NOT RUN \[demo:crew-1\] — busy\. The crew was NOT compacted/);
  });

  it("a registry-closed result sends no notice", async () => {
    const notices: string[] = [];
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin, notify: (_p, t) => { notices.push(t); } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    p.settle({ status: "failed", reason: REGISTRY_CLOSED });
    await flush();
    expect(notices).toEqual([]);
    expect(h.logs.some((l) => l.includes("plugin control closed"))).toBe(true);
  });

  it("cancel does not stop a compact the module already picked up", async () => {
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(h.c.cancel("demo", "crew-1")).toEqual({ cancelled: false, running: true });
    expect(h.logs.some((l) => l.includes("already running in the session — cannot be cancelled"))).toBe(true);
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
  });

  it("with the module not answering, the typed path still needs two idle screen reads", async () => {
    const h = harness({ plugin: route({ picked: false, why: "not-answering" }).plugin, screens: [IDLE] });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); // module poll 1
    await h.c.tick(); // module poll 2 -> not answering -> typed: idle screen read 1
    expect(h.send).not.toHaveBeenCalled();
    await h.c.tick(); // idle screen read 2
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("not-picked => typed /compact in the same tick", async () => {
    const h = harness({ plugin: route({ picked: false, why: "not-picked" }).plugin });
    await h.c.request("demo", "crew-1");
    await h.c.tick();
    await h.c.tick();
    await h.c.tick(); // typed path keeps its own two idle screen reads
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact", { agent: "claude" });
    expect(h.logs.some((l) => l.includes("plugin not-picked — typed path"))).toBe(true);
  });

  it("not-answering => typed path unchanged", async () => {
    const h = harness({ plugin: route({ picked: false, why: "not-answering" }).plugin });
    await h.c.request("demo", "crew-1", "x");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledWith(SURFACE, "/compact x", { agent: "claude" });
  });

  it("an offer that throws falls through to the typed path", async () => {
    const h = harness({ plugin: route(async () => { throw new Error("boom"); }).plugin });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.logs.some((l) => l.includes("plugin offer failed (boom)"))).toBe(true);
  });

  it("opencode crew is never offered", async () => {
    const r = route(picked().offer);
    const h = harness({ plugin: r.plugin, task: { provider: "opencode" } });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(r.offer).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("#1089: turn closed after done even without PreCompact", async () => {
    const p = picked();
    const h = harness({ plugin: route(p.offer).plugin });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    h.task.state = "working";
    p.settle({ status: "done" });
    await flush();
    expect(h.task.state).toBe("awaiting-input");
  });
});

// backlog N-compact-idle-screen: the module path never reads the screen, so a spinner-like footer cannot drop it.
describe("crew compact module path ignores the screen", () => {
  it("module path ignores a working-spinner footer on screen", async () => {
    const offer = vi.fn(async (): Promise<PluginOffer> => ({ picked: true, result: new Promise<PluginResult>(() => {}), dropped: new Promise<string>(() => {}) }));
    const h = harness({ screens: [BUSY], plugin: { offer } as unknown as PluginRoute });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick();
    expect(offer).toHaveBeenCalledTimes(1);
    expect(h.logs.some((l) => l.endsWith("sent via plugin"))).toBe(true);
  });
});

// #1246: the module's draft report defers the typed /compact.
describe("crew compact typed path with the module's input state", () => {
  it("module draft defers the typed /compact; empty does not skip the guarded send", async () => {
    const state = { input: "draft" };
    const plugin = { offer: async () => ({ picked: false, why: "not-answering" }), moduleState: () => state } as unknown as PluginRoute;
    const h = harness({ plugin });
    await h.c.request("demo", "crew-1");
    await h.c.tick(); await h.c.tick(); await h.c.tick();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.c.pendingCount()).toBe(1);
    state.input = "empty";
    await h.c.tick(); await h.c.tick();
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});

describe("a compact that squadrant wants itself (t86)", () => {
  const setup = (result: PluginResult | undefined, picked = true, task: Partial<TaskRecord> = {}) => {
    const notices: string[] = [];
    let settle!: (r: PluginResult) => void;
    const plugin = { offer: vi.fn(async () => (picked ? { picked: true, result: result ? Promise.resolve(result) : new Promise<PluginResult>((r) => { settle = r; }) } : { picked: false, why: "not-answering" })) };
    const h = harness({ plugin: plugin as unknown as PluginRoute, holdMs: 1000, task, notify: (_p, t) => { notices.push(t); } });
    return { h, notices, plugin, settle: (r: PluginResult) => settle(r) };
  };
  it("goes through the module, holds what is sent meanwhile, and tells nobody", async () => {
    const { h, notices, plugin, settle } = setup(undefined);
    const over = h.c.compactNow("demo", "t1", "keep the plan");
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(true);
    await new Promise((r) => setImmediate(r));
    expect(plugin.offer).toHaveBeenCalledWith({ role: "crew", taskId: "t1" }, { verb: "compact", args: { instructions: "keep the plan" } });
    expect(await h.c.compactNow("demo", "t1", "x")).toMatch(/already/);
    settle({ status: "done" });
    expect(await over).toBeUndefined();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false);
    expect(notices).toEqual([]); expect(h.send).not.toHaveBeenCalled();
  });
  it("says why it did not happen, and releases the hold; it never types", async () => {
    for (const [x, why] of [[setup({ status: "rejected", reason: "busy" }), "busy"], [setup(undefined, false), "no module answered in its session"], [setup(undefined, true, { operatorHold: { since: 1 } }), "the operator works in its tab"]] as const) {
      expect(await x.h.c.compactNow("demo", "t1", "k")).toBe(why);
      expect(x.h.c.holdsCrew("demo", "crew-1")).toBe(false);
      expect(x.notices).toEqual([]); expect(x.h.send).not.toHaveBeenCalled();
    }
  });
  it("a hold that runs out is no news either", async () => {
    const { h, notices } = setup(undefined);
    void h.c.compactNow("demo", "t1", "k");
    await new Promise((r) => setImmediate(r));
    h.advance(2000); await h.c.tick();
    expect(h.c.holdsCrew("demo", "crew-1")).toBe(false); expect(notices).toEqual([]);
  });
});

it("#1306: a daemon that stops says which queued crew compact will never run", async () => {
  const notices: string[] = [];
  const h = harness({ notify: (_p, t) => { notices.push(t); } });
  await h.c.request("demo", "crew-1");
  await h.c.abandon();
  expect(notices).toEqual([expect.stringContaining("CREW COMPACT DROPPED [demo:crew-1] — the daemon stopped before it ran")]);
  expect(h.c.pendingCount()).toBe(0);
});

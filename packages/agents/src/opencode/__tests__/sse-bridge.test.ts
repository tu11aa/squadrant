// Tests for the opencode SSE → ControlEvent bridge.
// The bridge subscribes to a crew's `opencode --port <N>` server at /event and
// maps the documented `session.idle` event to a squadrant `task.turn.completed`
// (which the reducer turns into awaiting-input). This closes the opencode idle
// gap: the daemon learns a turn ended without the crew shelling out to squadrant.
import { describe, it, expect, vi } from "vitest";
import { OpencodeSseBridge } from "../sse-bridge.js";
import type { ControlEvent } from "@squadrant/shared";

/** Build a Response whose body streams the given SSE text in one or more chunks. */
function sseResponse(chunks: string[], ok = true, status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  return { ok, status, body } as unknown as Response;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("OpencodeSseBridge", () => {
  it("maps session.idle → task.turn.completed for the task", async () => {
    const events: ControlEvent[] = [];
    const fetchImpl = vi.fn().mockResolvedValue(
      sseResponse([
        'data: {"id":"e1","type":"server.connected"}\n',
        'data: {"id":"e2","type":"message.part.delta","properties":{}}\n',
        'data: {"id":"e3","type":"session.idle","properties":{"sessionID":"ses_x"}}\n',
      ]),
    );
    const bridge = new OpencodeSseBridge({ emit: (e) => events.push(e), fetchImpl });
    bridge.start({ taskId: "t1", port: 7777 });
    await flush();
    await flush();

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:7777/event",
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(events).toEqual([{ type: "task.turn.completed", id: "t1", turnId: "ses_x" }]);
  });

  it("emits once per session.idle across multiple turns", async () => {
    const events: ControlEvent[] = [];
    const fetchImpl = vi.fn().mockResolvedValue(
      sseResponse([
        'data: {"type":"session.idle","properties":{"sessionID":"s"}}\n',
        'data: {"type":"message.updated"}\n',
        'data: {"type":"session.idle","properties":{"sessionID":"s"}}\n',
      ]),
    );
    const bridge = new OpencodeSseBridge({ emit: (e) => events.push(e), fetchImpl });
    bridge.start({ taskId: "t2", port: 7000 });
    await flush();
    await flush();
    expect(events.filter((e) => e.type === "task.turn.completed")).toHaveLength(2);
  });

  it("retries until the server binds (boot grace)", async () => {
    const events: ControlEvent[] = [];
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValue(
        sseResponse(['data: {"type":"session.idle","properties":{"sessionID":"s"}}\n']),
      );
    const bridge = new OpencodeSseBridge({
      emit: (e) => events.push(e),
      fetchImpl,
      sleep: () => Promise.resolve(),
    });
    bridge.start({ taskId: "t3", port: 6000 });
    for (let i = 0; i < 10; i++) await flush();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(events).toEqual([{ type: "task.turn.completed", id: "t3", turnId: "s" }]);
  });

  it("gives up after maxBootAttempts if the server never binds", async () => {
    const events: ControlEvent[] = [];
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    const log = vi.fn();
    const bridge = new OpencodeSseBridge({
      emit: (e) => events.push(e),
      fetchImpl,
      sleep: () => Promise.resolve(),
      maxBootAttempts: 3,
      log,
    });
    bridge.start({ taskId: "t4", port: 5000 });
    for (let i = 0; i < 10; i++) await flush();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(events).toHaveLength(0);
    expect(log).toHaveBeenCalled();
  });

  // #504: the bridge's boot-grace window must outlast the crew's own
  // first-turn delivery budget (SEND_FIRST_TURN_TIMEOUT_MS = 90s in
  // crew-pane.ts, i.e. 180 attempts at the 500ms default reconnect
  // interval) — otherwise the daemon can permanently stop watching a crew
  // (missing both turn-end AND permission-gate events) while the CLI's own
  // pane-polling delivery is still succeeding. Live-reproduced 2026-07-02:
  // squadrantd.log recorded the bridge giving up after 60 attempts (30s)
  // during a real CP3 permission-gate run.
  it("default boot-grace window outlasts the 90s first-turn delivery budget (#504)", async () => {
    const events: ControlEvent[] = [];
    const ATTEMPTS_PAST_OLD_30S_BUDGET = 180; // 90s / 500ms — old default (60) gave up here
    const fetchImpl = vi.fn();
    for (let i = 0; i < ATTEMPTS_PAST_OLD_30S_BUDGET; i++) {
      fetchImpl.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    }
    fetchImpl.mockResolvedValue(
      sseResponse(['data: {"type":"session.idle","properties":{"sessionID":"s"}}\n']),
    );
    const bridge = new OpencodeSseBridge({
      emit: (e) => events.push(e),
      fetchImpl,
      sleep: () => Promise.resolve(),
      // No maxBootAttempts override — exercises the real default.
    });
    bridge.start({ taskId: "t7", port: 8000 });
    for (let i = 0; i < ATTEMPTS_PAST_OLD_30S_BUDGET + 10; i++) await flush();
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(ATTEMPTS_PAST_OLD_30S_BUDGET);
    expect(events).toEqual([{ type: "task.turn.completed", id: "t7", turnId: "s" }]);
  });

  it("stop() aborts the subscription and ignores later data", async () => {
    const events: ControlEvent[] = [];
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Never resolves more data; the stream stays open until aborted.
        pulled++;
        if (pulled > 1) return new Promise(() => {});
        controller.enqueue(new TextEncoder().encode('data: {"type":"message.updated"}\n'));
      },
    });
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, body } as unknown as Response);
    const bridge = new OpencodeSseBridge({ emit: (e) => events.push(e), fetchImpl });
    bridge.start({ taskId: "t5", port: 4000 });
    await flush();
    bridge.stop("t5");
    await flush();
    expect(events).toHaveLength(0);
  });

  it("start() is idempotent per task", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(sseResponse([]));
    const bridge = new OpencodeSseBridge({ emit: () => {}, fetchImpl });
    bridge.start({ taskId: "t6", port: 3000 });
    bridge.start({ taskId: "t6", port: 3000 });
    await flush();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  // ── CP3: permission gate (live-verified opencode 1.15.13 shapes) ──────────
  // permission.asked carries properties = PermissionRequest:
  //   { id:"per_…", sessionID:"ses_…", permission:"bash", patterns:[…], … }
  // Reply endpoint (live-verified): POST /session/{sessionID}/permissions/{permissionID}
  //   body { response: "once"|"always"|"reject" } → 200, fires permission.replied.

  /** fetchImpl that streams the given SSE on GET /event and 200s any POST. */
  function permFetch(sse: string[]) {
    return vi.fn().mockImplementation((url: unknown) => {
      if (String(url).endsWith("/event")) return Promise.resolve(sseResponse(sse));
      return Promise.resolve({ ok: true, status: 200, body: null } as unknown as Response);
    });
  }

  it("maps permission.asked → task.approval.requested", async () => {
    const events: ControlEvent[] = [];
    const fetchImpl = permFetch([
      'data: {"id":"e1","type":"permission.asked","properties":{"id":"per_1","sessionID":"ses_1","permission":"bash","patterns":["echo hi"]}}\n',
    ]);
    const bridge = new OpencodeSseBridge({ emit: (e) => events.push(e), fetchImpl });
    bridge.start({ taskId: "t1", port: 7777 });
    await flush();
    await flush();
    const ev = events.find((e) => e.type === "task.approval.requested");
    expect(ev).toBeDefined();
    expect(ev).toMatchObject({ type: "task.approval.requested", id: "t1", kind: "bash" });
    // requestId is a synthetic number (opencode has no numeric request id on the
    // bus); it keys the daemon's gate promotion just like codex's JSON-RPC id.
    expect(typeof (ev as { requestId: number }).requestId).toBe("number");
    expect((ev as { question: string }).question).toContain("bash");
  });

  it("answer(approve) POSTs response 'once' to /session/{id}/permissions/{id}", async () => {
    const events: ControlEvent[] = [];
    const fetchImpl = permFetch([
      'data: {"type":"permission.asked","properties":{"id":"per_9","sessionID":"ses_9","permission":"bash","patterns":[]}}\n',
    ]);
    const bridge = new OpencodeSseBridge({ emit: (e) => events.push(e), fetchImpl });
    bridge.start({ taskId: "t1", port: 7777 });
    await flush();
    await flush();
    const resolved = await bridge.answer("t1", "approve");
    expect(resolved).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:7777/session/ses_9/permissions/per_9",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ response: "once" }) }),
    );
  });

  it("answer(deny) POSTs response 'reject'", async () => {
    const fetchImpl = permFetch([
      'data: {"type":"permission.asked","properties":{"id":"per_7","sessionID":"ses_7","permission":"bash","patterns":[]}}\n',
    ]);
    const bridge = new OpencodeSseBridge({ emit: () => {}, fetchImpl });
    bridge.start({ taskId: "t1", port: 7777 });
    await flush();
    await flush();
    await bridge.answer("t1", "deny");
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:7777/session/ses_7/permissions/per_7",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ response: "reject" }) }),
    );
  });

  it("answer() returns false when no permission is pending", async () => {
    const fetchImpl = permFetch([]);
    const bridge = new OpencodeSseBridge({ emit: () => {}, fetchImpl });
    bridge.start({ taskId: "t1", port: 7777 });
    await flush();
    expect(await bridge.answer("t1", "approve")).toBe(false);
  });

  it.each([
    ["a status that is not ok", () => Promise.resolve({ ok: false, status: 404, body: null } as unknown as Response), /404/],
    ["no connection", () => Promise.reject(new TypeError("fetch failed")), /fetch failed/],
  ])("answer() throws on %s and keeps the permission pending", async (_name, post, told) => {
    const events: ControlEvent[] = [];
    const fetchImpl = vi.fn().mockImplementation((url: unknown) =>
      String(url).endsWith("/event")
        ? Promise.resolve(sseResponse(['data: {"type":"permission.asked","properties":{"id":"per_3","sessionID":"ses_3","permission":"bash","patterns":[]}}\n']))
        : post());
    const bridge = new OpencodeSseBridge({ emit: (e) => events.push(e), fetchImpl });
    bridge.start({ taskId: "t1", port: 7777 });
    await flush();
    await flush();
    await expect(bridge.answer("t1", "approve")).rejects.toThrow(told);
    expect(bridge.pendingPermForTest("t1")).toEqual({ permID: "per_3", sessionID: "ses_3" });
    expect(events.map((e) => e.type)).not.toContain("task.started");
  });

  it("permission.replied clears the pending permission", async () => {
    const fetchImpl = permFetch([
      'data: {"type":"permission.asked","properties":{"id":"per_5","sessionID":"ses_5","permission":"bash","patterns":[]}}\n',
      'data: {"type":"permission.replied","properties":{"sessionID":"ses_5","requestID":"per_5","reply":"once"}}\n',
    ]);
    const bridge = new OpencodeSseBridge({ emit: () => {}, fetchImpl });
    bridge.start({ taskId: "t1", port: 7777 });
    await flush();
    await flush();
    // Already resolved on the bus → captain's later answer is a no-op.
    expect(await bridge.answer("t1", "approve")).toBe(false);
  });
});

describe("OpencodeSseBridge — gate-wrapped grace window (#828)", () => {
  const asked = 'data: {"type":"permission.asked","properties":{"id":"per_9","sessionID":"ses_9","permission":"bash","patterns":["ls"]}}\n';
  const replied = 'data: {"type":"permission.replied","properties":{"sessionID":"ses_9","requestID":"per_9","reply":"once"}}\n';
  function mk(sse: string[], wrapped: boolean) {
    const events: ControlEvent[] = [];
    const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
    const fetchImpl = vi.fn().mockImplementation((url: unknown) =>
      String(url).endsWith("/event")
        ? Promise.resolve(sseResponse(sse))
        : Promise.resolve({ ok: true, status: 200, body: null } as unknown as Response));
    const bridge = new OpencodeSseBridge({
      emit: (e) => events.push(e), fetchImpl, isGateWrapped: () => wrapped, graceMs: 5000,
      setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
      clearTimer: (h) => { (h as { cleared: boolean }).cleared = true; },
    });
    return { bridge, events, timers };
  }

  it("holds approval.requested; surfaces only if still open after the grace window", async () => {
    const { bridge, events, timers } = mk([asked], true);
    bridge.start({ taskId: "t1", port: 7777 });
    await flush(); await flush();
    expect(events).toEqual([]);
    expect(timers[0].ms).toBe(5000);
    timers[0].fn();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "task.approval.requested", id: "t1", kind: "bash" });
  });

  it("permission.replied inside the window emits nothing at all", async () => {
    const { bridge, events, timers } = mk([asked, replied], true);
    bridge.start({ taskId: "t1", port: 7777 });
    await flush(); await flush();
    expect(timers[0].cleared).toBe(true);
    timers[0].fn(); // even a stray fire must not surface
    expect(events).toEqual([]);
  });

  it("replied AFTER surfacing returns blocked → working (task.started)", async () => {
    const { bridge, events, timers } = mk([asked], true);
    bridge.start({ taskId: "t1", port: 7777 });
    await flush(); await flush();
    timers[0].fn();
    expect(events.map((e) => e.type)).toEqual(["task.approval.requested"]);
    (bridge as unknown as { handleLine(t: string, l: string): void }).handleLine("t1", replied);
    expect(events.map((e) => e.type)).toEqual(["task.approval.requested", "task.started"]);
  });

  it("unwrapped task (CP3 --approval) surfaces immediately, no timer, no task.started on reply", async () => {
    const { bridge, events, timers } = mk([asked, replied], false);
    bridge.start({ taskId: "t1", port: 7777 });
    await flush(); await flush();
    expect(timers).toHaveLength(0);
    expect(events.map((e) => e.type)).toEqual(["task.approval.requested"]);
  });
});

describe("OpencodeSseBridge — fact routing", () => {
  it("routes session.idle through ingest and stops emitting it directly", () => {
    const emitted: unknown[] = [];
    const ingested: unknown[] = [];
    const bridge = new OpencodeSseBridge({
      emit: (ev) => emitted.push(ev),
      ingest: (raw) => ingested.push(raw),
    });
    bridge.handleLineForTest('{"type":"session.idle","properties":{"sessionID":"ses_1"}}', "t1");
    expect(ingested).toHaveLength(1);
    expect(emitted).toEqual([]);
  });

  it("still records pendingPerm on permission.asked so answer() keeps working", () => {
    const bridge = new OpencodeSseBridge({ emit: () => {}, ingest: () => {} });
    bridge.handleLineForTest(
      '{"type":"permission.asked","properties":{"id":"per_1","sessionID":"ses_1","permission":"bash"}}',
      "t1",
    );
    expect(bridge.pendingPermForTest("t1")).toEqual({ permID: "per_1", sessionID: "ses_1" });
  });

  it("falls back to direct emit when no ingest is supplied", () => {
    const emitted: { type: string }[] = [];
    const bridge = new OpencodeSseBridge({ emit: (ev) => emitted.push(ev) });
    bridge.handleLineForTest('{"type":"session.idle","properties":{"sessionID":"ses_1"}}', "t1");
    expect(emitted.map((e) => e.type)).toEqual(["task.turn.completed"]);
  });

  // C1: message.part.* (and other chatty bus families) stream continuously
  // during a turn — routing them into the fact pipeline would cost a store
  // walk per token. They must be filtered before ever reaching ingest().
  it("does not route chatty message.part.* frames to ingest", () => {
    const ingested: unknown[] = [];
    const bridge = new OpencodeSseBridge({ emit: () => {}, ingest: (raw) => ingested.push(raw) });
    bridge.handleLineForTest('{"type":"message.part.updated","properties":{}}', "t1");
    bridge.handleLineForTest('{"type":"message.part.delta","properties":{}}', "t1");
    bridge.handleLineForTest('{"type":"storage.write","properties":{}}', "t1");
    bridge.handleLineForTest('{"type":"file.edited","properties":{}}', "t1");
    bridge.handleLineForTest('{"type":"lsp.updated","properties":{}}', "t1");
    bridge.handleLineForTest('{"type":"installation.updated","properties":{}}', "t1");
    expect(ingested).toEqual([]);
  });

  it("still routes genuinely unrecognised frames to ingest", () => {
    const ingested: unknown[] = [];
    const bridge = new OpencodeSseBridge({ emit: () => {}, ingest: (raw) => ingested.push(raw) });
    bridge.handleLineForTest('{"type":"some.unknown.frame"}', "t1");
    expect(ingested).toHaveLength(1);
  });
});

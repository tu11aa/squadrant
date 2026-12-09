import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPluginRegistry, BadRequest, UnknownSession } from "../registry.js";
import { REGISTRY_CLOSED, type PluginHello } from "../types.js";

const crewHello = (over: Partial<PluginHello> = {}): PluginHello => ({
  protocol: 1, role: "crew", taskId: "t1", verbs: ["compact"], ...over,
});
const target = { role: "crew", taskId: "t1" } as const;
const req = { verb: "compact", args: {} } as const;

describe("plugin-control registry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (mode: "on" | "off" = "on") => {
    let n = 0;
    return createPluginRegistry({ newId: () => "id" + ++n, mode: () => mode });
  };

  it("hello, next, ack, result round trip", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    const poll = r.next(session);
    const offered = r.offer(target, req);
    const got = await poll;
    expect(got).toMatchObject({ verb: "compact", args: {} });
    expect(r.ack(session, got!.id)).toEqual({ ok: true });
    const o = await offered;
    expect(o.picked).toBe(true);
    if (!o.picked) throw new Error("not picked");
    r.result(session, got!.id, { status: "done" });
    await expect(o.result).resolves.toEqual({ status: "done" });
  });

  it("an aborted poll stops counting as in flight", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    const ac = new AbortController();
    const p = r.next(session, 25_000, ac.signal);
    expect(r.answering(target, "compact")).toBe(session);
    ac.abort();
    await expect(p).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(30_001);
    expect(r.answering(target, "compact")).toBeUndefined();
  });

  it("queued offer is handed to the next poll", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    const p = r.next(session, 10);
    await vi.advanceTimersByTimeAsync(10);
    await p;
    const offered = r.offer(target, req);
    const got = await r.next(session);
    r.ack(session, got!.id);
    expect((await offered).picked).toBe(true);
  });

  it("mode off", async () => {
    const r = make("off");
    const { session } = r.hello(crewHello());
    void r.next(session);
    expect(await r.offer(target, req)).toEqual({ picked: false, why: "off" });
  });

  it("not answering cases", async () => {
    const r = make();
    expect(await r.offer(target, req)).toEqual({ picked: false, why: "not-answering" });
    for (const h of [crewHello({ verbs: [] }), crewHello({ protocol: 2 })]) {
      const rr = make();
      const { session } = rr.hello(h);
      void rr.next(session);
      expect(await rr.offer(target, req)).toEqual({ picked: false, why: "not-answering" });
    }
    const { session } = r.hello(crewHello());
    const p = r.next(session, 10);
    await vi.advanceTimersByTimeAsync(10);
    await p;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(r.answering(target, "compact")).toBe(session);
    await vi.advanceTimersByTimeAsync(1);
    expect(await r.offer(target, req)).toEqual({ picked: false, why: "not-answering" });
  });

  it("a poll in flight counts as answering after 30 s", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    void r.next(session, 60_000);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(r.answering(target, "compact")).toBe(session);
  });

  it("withdraws when not acked within 5 s; late ack is withdrawn", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    const poll = r.next(session);
    const offered = r.offer(target, req);
    const got = await poll;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await offered).toEqual({ picked: false, why: "not-picked" });
    expect(r.ack(session, got!.id)).toEqual({ withdrawn: true });
  });

  it("newest hello for a target wins", async () => {
    const r = make();
    const a = r.hello(crewHello()).session;
    const b = r.hello(crewHello()).session;
    const pa = r.next(a, 1_000);
    const pb = r.next(b, 1_000);
    void r.offer(target, req);
    expect(await pb).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pa).toBeNull();
  });

  it("result only from the offered handle, once", async () => {
    const r = make();
    const a = r.hello(crewHello()).session;
    const b = r.hello(crewHello({ taskId: "other" })).session;
    const poll = r.next(a);
    void r.offer(target, req);
    const got = await poll;
    r.ack(a, got!.id);
    expect(() => r.result(b, got!.id, { status: "done" })).toThrow(BadRequest);
    r.result(a, got!.id, { status: "done" });
    expect(() => r.result(a, got!.id, { status: "done" })).toThrow(BadRequest);
  });

  it("result timeout resolves failed", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    const poll = r.next(session);
    const offered = r.offer(target, req);
    const got = await poll;
    r.ack(session, got!.id);
    const o = await offered;
    expect(o.picked).toBe(true);
    if (!o.picked) throw new Error("not picked");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await expect(o.result).resolves.toEqual({ status: "failed", reason: "no result from the module within 10 min" });
  });

  it("close settles a picked result as REGISTRY_CLOSED", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    const poll = r.next(session);
    const offered = r.offer(target, req);
    const got = await poll;
    r.ack(session, got!.id);
    const o = await offered;
    expect(o.picked).toBe(true);
    if (!o.picked) throw new Error("not picked");
    r.close();
    await expect(o.result).resolves.toEqual({ status: "failed", reason: REGISTRY_CLOSED });
  });

  it("logs a hello line, and a replacement for the same target", () => {
    const lines: string[] = [];
    const r = createPluginRegistry({ log: (l) => lines.push(l) });
    r.hello(crewHello({ claudeVersion: "2.1.337", sessionId: "abcdef1234567890" }));
    r.hello(crewHello());
    expect(lines).toEqual([
      "plugin-control: hello crew t1 claude 2.1.337 session abcdef12 protocol 1",
      "plugin-control: hello crew t1 claude ? session ? protocol 1",
      "plugin-control: crew t1 hello replaced an older session",
    ]);
  });

  it("next resolves null after holdMs; unknown handle throws", async () => {
    const r = make();
    const { session } = r.hello(crewHello());
    const p = r.next(session, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await p).toBeNull();
    expect(() => r.next("nope")).toThrow(UnknownSession);
    expect(() => r.ack("nope", "x")).toThrow(UnknownSession);
    expect(() => r.result("nope", "x", { status: "done" })).toThrow(UnknownSession);
  });

  it("captain target matches by project; oversize instructions are refused", async () => {
    const r = make();
    const { session } = r.hello({ protocol: 1, role: "captain", project: "p", verbs: ["compact"] });
    void r.next(session);
    expect(r.answering({ role: "captain", project: "p" }, "compact")).toBe(session);
    await expect(
      r.offer({ role: "captain", project: "p" }, { verb: "compact", args: { instructions: "x".repeat(20_001) } }),
    ).rejects.toThrow(BadRequest);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { _resetReportCapForTest, stateRoot } from "@squadrant/shared";
import { createPluginRegistry, BadRequest, UnknownSession } from "../registry.js";
import { MAX_SUBMIT_TEXT, REGISTRY_CLOSED, RESULT_TIMEOUT_MS, type PluginHello } from "../types.js";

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

  describe("finished requests are forgotten (M1)", () => {
    const pick = async (r: ReturnType<typeof make>, session: string, request: Parameters<typeof r.offer>[1] = req) => {
      const poll = r.next(session);
      const offered = r.offer(target, request);
      const got = (await poll)!;
      r.ack(session, got.id);
      const o = await offered;
      if (!o.picked) throw new Error("not picked");
      return { id: got.id, o };
    };

    it("a request is dropped from the map once its result settles", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      const { id } = await pick(r, session);
      r.result(session, id, { status: "done" });
      expect(() => r.result(session, id, { status: "done" })).toThrow("request not offered to this session");
    });

    it("a request is dropped when the 10 min result timeout settles it", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      const { id } = await pick(r, session);
      await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS);
      expect(() => r.result(session, id, { status: "done" })).toThrow("request not offered to this session");
    });

    it("a withdrawn request no poll received is dropped at once", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      const p = r.next(session, 10);
      await vi.advanceTimersByTimeAsync(10);
      await p;
      const offered = r.offer(target, req); // queued: no poll in flight
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await offered).toEqual({ picked: false, why: "not-picked" });
      expect(() => r.ack(session, "id2")).toThrow("request not offered to this session"); // id1 is the session handle
    });

    it("a withdrawn request a poll received is kept for its late ack, then dropped", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      const poll = r.next(session);
      void r.offer(target, req);
      const got = (await poll)!;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(r.ack(session, got.id)).toEqual({ withdrawn: true });
      expect(() => r.ack(session, got.id)).toThrow("request not offered to this session");
    });

    it("a queued submit is kept until it is dropped", async () => {
      const r = make();
      const { session } = r.hello(crewHello({ verbs: ["compact", "submit"] }));
      const { id } = await pick(r, session, { verb: "submit", args: { text: "hi" } });
      r.result(session, id, { status: "done", detail: { queued: true } });
      await r.event(session, { kind: "submit.dropped", id, reason: "a Stop stands" });
      expect(() => r.result(session, id, { status: "done" })).toThrow("request not offered to this session");
    });

    it("a submit dropped before its result is dropped from the map when the result lands", async () => {
      const r = make();
      const { session } = r.hello(crewHello({ verbs: ["compact", "submit"] }));
      const { id } = await pick(r, session, { verb: "submit", args: { text: "hi" } });
      await r.event(session, { kind: "submit.dropped", id, reason: "gone" });
      r.result(session, id, { status: "done", detail: { queued: true } });
      expect(() => r.result(session, id, { status: "done" })).toThrow("request not offered to this session");
    });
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

  describe("stage 2: submit, side/thread, events", () => {
    const sideT = { role: "side", project: "p", name: "a" } as const;
    const submit = (text: unknown) => ({ verb: "submit", args: { text } }) as never;

    it("hello for side/thread requires project and name/threadId", () => {
      const r = make();
      expect(() => r.hello({ role: "side", project: "p", verbs: ["submit"], protocol: 1 })).toThrow(BadRequest);
      expect(() => r.hello({ role: "side", side: "a", verbs: ["submit"], protocol: 1 })).toThrow(BadRequest);
      expect(() => r.hello({ role: "thread", project: "p", verbs: ["submit"], protocol: 1 })).toThrow(BadRequest);
      expect(() => r.hello({ role: "thread", threadId: "x", verbs: ["submit"], protocol: 1 })).toThrow(BadRequest);
      expect(() => r.hello({ role: "crew", verbs: [], protocol: 1 })).toThrow(BadRequest);
      expect(() => r.hello({ role: "captain", verbs: [], protocol: 1 })).toThrow(BadRequest);
      expect(() => r.hello({ role: "command", verbs: [], protocol: 1 })).not.toThrow();
    });

    it("side and thread targets match their own hello only", async () => {
      const r = make();
      const { session } = r.hello({ role: "side", project: "p", side: "a", verbs: ["submit"], protocol: 1 });
      void r.next(session);
      expect(r.answering(sideT, "submit")).toBe(session);
      expect(r.answering({ role: "side", project: "p", name: "b" }, "submit")).toBeUndefined();
      expect(r.answering({ role: "thread", project: "p", threadId: "a" }, "submit")).toBeUndefined();
      expect(r.answering({ role: "captain", project: "p" }, "submit")).toBeUndefined();
    });

    it("submit offered only to a module that declared it", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      void r.next(session);
      await expect(r.offer(target, { verb: "submit", args: { text: "hi" } })).resolves.toEqual({ picked: false, why: "not-answering" });
    });

    it("submit args validated before offering", async () => {
      const r = make();
      const { session } = r.hello(crewHello({ verbs: ["submit"] }));
      void r.next(session);
      await expect(r.offer(target, submit(""))).rejects.toBeInstanceOf(BadRequest);
      await expect(r.offer(target, submit(5))).rejects.toBeInstanceOf(BadRequest);
      await expect(r.offer(target, submit("x".repeat(MAX_SUBMIT_TEXT + 1)))).rejects.toBeInstanceOf(BadRequest);
      await expect(r.offer(target, { verb: "nope", args: {} } as never)).rejects.toBeInstanceOf(BadRequest);
    });

    it("event records input and session state for the newest handle", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      void r.next(session);
      await r.event(session, { kind: "input", state: "draft" });
      await r.event(session, { kind: "session", status: "waiting", waitingFor: "permission prompt" });
      expect(r.moduleState(target)).toEqual({ input: "draft", session: { status: "waiting", waitingFor: "permission prompt" } });
    });

    it("older handle's events do not change the target's state", async () => {
      const r = make();
      const a = r.hello(crewHello()).session;
      const b = r.hello(crewHello()).session;
      void r.next(b);
      await r.event(a, { kind: "input", state: "draft" });
      expect(r.moduleState(target)).toEqual({});
      await r.event(b, { kind: "input", state: "dialog" });
      expect(r.moduleState(target)).toEqual({ input: "dialog" });
    });

    it("moduleState is undefined when pluginControl is off (I1)", async () => {
      const r = make("off");
      const { session } = r.hello(crewHello());
      void r.next(session);
      await r.event(session, { kind: "input", state: "draft" });
      await r.event(session, { kind: "session", status: "idle" });
      expect(r.moduleState(target)).toBeUndefined();
    });

    it("moduleState is undefined when the module is not live", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      const p = r.next(session, 10);
      await vi.advanceTimersByTimeAsync(10);
      await p;
      await r.event(session, { kind: "input", state: "draft" });
      expect(r.moduleState(target)).toEqual({ input: "draft" });
      await vi.advanceTimersByTimeAsync(31_000);
      expect(r.moduleState(target)).toBeUndefined();
    });

    it("bad events are rejected", async () => {
      const r = make();
      const { session } = r.hello(crewHello());
      await expect(r.event(session, { kind: "wat" } as never)).rejects.toThrow(BadRequest);
      await expect(r.event(session, { kind: "input", state: "typing" } as never)).rejects.toThrow(BadRequest);
      await expect(r.event(session, { kind: "session", status: "sleeping" } as never)).rejects.toThrow(BadRequest);
      await expect(r.event("nope", { kind: "input", state: "draft" })).rejects.toThrow(UnknownSession);
    });

    it("a fault of the module is told to Patrol, and so is a request that is never answered", async () => {
      const inbox = path.join(stateRoot(), "patrol", "inbox");
      fs.rmSync(inbox, { recursive: true, force: true });
      _resetReportCapForTest();
      const r = make();
      const { session } = r.hello(crewHello({ project: "demo" }));
      await r.event(session, { kind: "fault", what: "a pane could not be drawn", error: { name: "TypeError", message: "x is null" } });
      await expect(r.event(session, { kind: "fault" } as never)).rejects.toThrow(BadRequest);
      const poll = r.next(session);
      void r.offer(target, req);
      r.ack(session, (await poll)!.id);
      await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS);
      expect(fs.readdirSync(inbox).sort().map((f) => JSON.parse(fs.readFileSync(path.join(inbox, f), "utf-8")) as object)).toMatchObject([
        { area: "plugin-control", project: "demo", what: "in a Claude session (crew): a pane could not be drawn", error: { name: "TypeError", message: "x is null" } },
        { area: "plugin-control", project: "demo", what: "a request was picked up in a Claude session and never answered: compact" },
      ]);
    });

    it("submit.dropped settles dropped once, only for a request this handle picked", async () => {
      const r = make();
      const { session } = r.hello(crewHello({ verbs: ["submit"] }));
      const other = r.hello(crewHello({ taskId: "t2", verbs: ["submit"] })).session;
      const poll = r.next(session);
      const offered = r.offer(target, { verb: "submit", args: { text: "hi" } });
      const got = await poll;
      r.ack(session, got!.id);
      const o = await offered;
      if (!o.picked) throw new Error("not picked");
      r.result(session, got!.id, { status: "done", detail: { queued: true } });
      await expect(o.result).resolves.toMatchObject({ status: "done" });
      await expect(r.event(other, { kind: "submit.dropped", id: got!.id, reason: "x" })).rejects.toThrow(BadRequest);
      await expect(r.event(session, { kind: "submit.dropped", id: "never", reason: "x" })).rejects.toThrow(BadRequest);
      await r.event(session, { kind: "submit.dropped", id: got!.id, reason: "a Stop stands" });
      await expect(o.dropped).resolves.toBe("a Stop stands");
      await expect(r.event(session, { kind: "submit.dropped", id: got!.id, reason: "again" })).rejects.toThrow(BadRequest);
    });

    it("a done submit result clears the result timer", async () => {
      const r = make();
      const { session } = r.hello(crewHello({ verbs: ["submit"] }));
      const poll = r.next(session);
      const offered = r.offer(target, { verb: "submit", args: { text: "hi" } });
      const got = await poll;
      r.ack(session, got!.id);
      const o = await offered;
      if (!o.picked) throw new Error("not picked");
      r.result(session, got!.id, { status: "done", detail: { queued: true } });
      await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS + 1);
      await expect(o.result).resolves.toEqual({ status: "done", detail: { queued: true } });
    });
  });

  describe("thread verbs (#1196)", () => {
    const capHello = (over: Partial<PluginHello> = {}): PluginHello => ({
      protocol: 1, role: "captain", project: "p", verbs: ["compact", "submit", "thread.open", "thread.park", "thread.close"], ...over,
    });
    const cap = { role: "captain", project: "p" } as const;
    const makeWith = (mode: "on" | "off" = "on") => {
      const events: any[] = [];
      let n = 0;
      const reg = createPluginRegistry({
        newId: () => "id" + ++n,
        mode: () => mode,
        threads: {
          openPane: (project) => [{ threadId: "th1", agentId: "a1", topic: "topic of " + project }],
          onEvent: async (ev) => {
            events.push(ev);
            return { ok: true };
          },
        },
      });
      return { reg, events };
    };

    it("validates thread verb args", async () => {
      const { reg } = makeWith();
      reg.hello(capHello());
      const open = (args: any) => reg.offer(cap, { verb: "thread.open", args });
      await expect(open({ topic: "t", prompt: "x" })).rejects.toThrow(BadRequest);
      await expect(open({ threadId: "a", topic: "", prompt: "x" })).rejects.toThrow(BadRequest);
      await expect(open({ threadId: "a", topic: "t", prompt: "x".repeat(MAX_SUBMIT_TEXT + 1) })).rejects.toThrow(BadRequest);
      await expect(reg.offer(cap, { verb: "thread.park", args: {} as never })).rejects.toThrow(BadRequest);
      await expect(reg.offer(cap, { verb: "thread.close", args: { threadId: 5 } as never })).rejects.toThrow(BadRequest);
    });

    it("a module without thread verbs is never offered one", () => {
      const { reg } = makeWith();
      const { session } = reg.hello(capHello({ verbs: ["compact", "submit"] }));
      void reg.next(session);
      expect(reg.answering(cap, "thread.open")).toBeUndefined();
      expect(reg.answering(cap, "submit")).toBe(session);
    });

    it("offers a thread verb to a module that declares it", async () => {
      const { reg } = makeWith();
      const { session } = reg.hello(capHello());
      const poll = reg.next(session);
      const offered = reg.offer(cap, { verb: "thread.open", args: { threadId: "th1", topic: "t", prompt: "go" } });
      const got = await poll;
      expect(got).toMatchObject({ verb: "thread.open", args: { threadId: "th1", topic: "t", prompt: "go" } });
      reg.ack(session, got!.id);
      expect((await offered).picked).toBe(true);
    });

    it("hello of a captain returns the open threads; other roles none", () => {
      const { reg } = makeWith();
      expect(reg.hello(capHello())).toMatchObject({ threads: [{ threadId: "th1", agentId: "a1", topic: "topic of p" }] });
      expect(reg.hello(crewHello()).threads).toBeUndefined();
      expect(reg.hello({ protocol: 1, role: "side", project: "p", side: "a", verbs: ["submit"] }).threads).toBeUndefined();
    });

    it("a thread-dir error at hello is logged and the hello still succeeds, with no threads", () => {
      const logs: string[] = [];
      const reg = createPluginRegistry({
        mode: () => "on",
        log: (l) => logs.push(l),
        threads: { openPane: () => { throw new Error("EACCES: permission denied"); }, onEvent: async () => ({ ok: true }) },
      });
      const r = reg.hello(capHello());
      expect(r.session).toBeTruthy();
      expect(r.threads).toBeUndefined();
      expect(logs.join("\n")).toMatch(/open pane threads.*EACCES/);
    });

    it("thread.park and thread.lost reach onEvent; isNewest only for the newest hello", async () => {
      const { reg, events } = makeWith();
      const old = reg.hello(capHello()).session;
      const fresh = reg.hello(capHello()).session;
      await expect(reg.event(old, { kind: "thread.park", threadId: "th1", agentId: "a1", decision: '{"x":1}' })).resolves.toEqual({ ok: true });
      await reg.event(fresh, { kind: "thread.lost", threadId: "th1", agentId: "a1", reason: "gone" });
      expect(events).toEqual([
        { kind: "thread.park", project: "p", threadId: "th1", agentId: "a1", decision: '{"x":1}', isNewest: false },
        { kind: "thread.lost", project: "p", threadId: "th1", agentId: "a1", reason: "gone", isNewest: true },
      ]);
    });

    it("thread events from a non-captain are a BadRequest", async () => {
      const { reg } = makeWith();
      const ev = { kind: "thread.park", threadId: "th1", agentId: "a1", decision: "{}" } as const;
      for (const h of [
        crewHello(),
        { protocol: 1, role: "side", project: "p", side: "a", verbs: [] } as PluginHello,
        { protocol: 1, role: "thread", project: "p", threadId: "th1", verbs: [] } as PluginHello,
      ]) {
        await expect(reg.event(reg.hello(h).session, ev)).rejects.toThrow(BadRequest);
      }
    });

    it("thread event fields are validated", async () => {
      const { reg } = makeWith();
      const { session } = reg.hello(capHello());
      await expect(reg.event(session, { kind: "thread.park", threadId: "", agentId: "a", decision: "{}" })).rejects.toThrow(BadRequest);
      await expect(reg.event(session, { kind: "thread.park", threadId: "t", agentId: "a", decision: "x".repeat(64 * 1024 + 1) })).rejects.toThrow(BadRequest);
      await expect(reg.event(session, { kind: "thread.lost", threadId: "t", agentId: "a" } as never)).rejects.toThrow(BadRequest);
    });

    it("mode off answers ok:false off without calling onEvent", async () => {
      const { reg, events } = makeWith("off");
      const { session } = reg.hello(capHello());
      await expect(reg.event(session, { kind: "thread.park", threadId: "t", agentId: "a", decision: "{}" })).resolves.toEqual({ ok: false, reason: "off" });
      expect(events).toEqual([]);
    });
  });
});

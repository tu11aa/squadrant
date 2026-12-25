import { describe, it, expect, vi } from "vitest";
import { ClaudePeerChannel } from "../peer-channel.js";

/** Minimal deps: nothing touches a real socket, clock, or filesystem. */
function mk(over: Partial<ConstructorParameters<typeof ClaudePeerChannel>[0]> = {}) {
  const base = {
    socketPathFor: (_t: string) => "/tmp/cc-socks/crew.sock",
    sessionIdFor: (_t: string) => "ses_abc",
    statusFor: vi.fn().mockReturnValue({ status: "idle", statusUpdatedAt: 1 }),
    wire: vi.fn().mockResolvedValue({ ok: true }),
    receipts: { address: "uds:/tmp/cc-socks/squadrantd.sock", waitFor: vi.fn().mockResolvedValue(undefined) },
    newMsgId: () => "m-1",
    sleep: vi.fn().mockResolvedValue(undefined),
    confirmWindowMs: 100,
  };
  return new ClaudePeerChannel({ ...base, ...over } as any);
}

describe("ClaudePeerChannel.send", () => {
  it("returns unsupported when the task has no socket path", async () => {
    const ch = mk({ socketPathFor: () => undefined });
    expect(await ch.send("t1", "hi")).toEqual({ status: "unsupported" });
  });

  it("wraps a 📨-framed message in the cross-session envelope (name only, no from=/from-mode); other text goes as-is (#1029 atname)", async () => {
    const wire = vi.fn().mockResolvedValue({ ok: true });
    const ch = mk({ wire });
    const framed = "📨 crew:sync-242b → done · taskId: ef2630e1 · seq: 218\nmerged";
    await ch.send("t1", framed);
    expect(wire.mock.calls[0][1].message.content).toBe(`<cross-session-message from-name="crew-sync-242b">\n${framed}\n</cross-session-message>`);
    expect(wire.mock.calls[0][1].message.content).not.toMatch(/from=|from-mode/);
    await ch.send("t1", "plain first-turn brief");
    expect(wire.mock.calls[1][1].message.content).toBe("plain first-turn brief");
  });

  it("returns gone when nothing is listening", async () => {
    const ch = mk({ wire: vi.fn().mockResolvedValue({ ok: false, reason: "gone", error: "ENOENT" }) });
    expect(await ch.send("t1", "hi")).toEqual({ status: "gone" });
  });

  it("held wins over a status flip — a held receipt is authoritative", async () => {
    const ch = mk({
      receipts: {
        address: "uds:/x.sock",
        waitFor: vi.fn().mockResolvedValue({ status: "held", reason: "parity", origMsgId: "m-1" }),
      },
      statusFor: vi.fn().mockReturnValue({ status: "busy", statusUpdatedAt: 2 }),
    });
    expect(await ch.send("t1", "hi")).toEqual({ status: "held", via: "claude-peer", reason: "parity", msgId: "m-1" });
  });

  it("confirms via the T1 idle->busy flip when no receipt arrives", async () => {
    // idle at send time, busy after -> the injected message started a turn.
    const statusFor = vi.fn()
      .mockReturnValueOnce({ status: "idle", statusUpdatedAt: 1 })
      .mockReturnValue({ status: "busy", statusUpdatedAt: 2 });
    const ch = mk({ statusFor });
    expect(await ch.send("t1", "hi")).toEqual({ status: "accepted", via: "claude-peer", confirmed: true });
  });

  it("confirms via statusUpdatedAt advanced, even if status returned to idle", async () => {
    // idle at send time, idle after -> but statusUpdatedAt advanced -> confirmed!
    const statusFor = vi.fn()
      .mockReturnValueOnce({ status: "idle", statusUpdatedAt: 1 })
      .mockReturnValue({ status: "idle", statusUpdatedAt: 2 });
    const ch = mk({ statusFor });
    expect(await ch.send("t1", "hi")).toEqual({ status: "accepted", via: "claude-peer", confirmed: true });
  });

  it("records accepted-unconfirmed when statusUpdatedAt missing and status stays idle", async () => {
    const wire = vi.fn().mockResolvedValue({ ok: true });
    const statusFor = vi.fn()
      .mockReturnValueOnce({ status: "idle", statusUpdatedAt: undefined })
      .mockReturnValue({ status: "idle", statusUpdatedAt: undefined });
    const ch = mk({ wire, statusFor });
    expect(await ch.send("t1", "hi")).toEqual({ status: "accepted", via: "claude-peer", confirmed: false });
    expect(wire).toHaveBeenCalledTimes(1);   // the 30 s dedup rule
  });

  it("reports an already-busy session as QUEUED — a running turn will see it next (#769)", async () => {
    // Busy before send: there is no idle→busy flip left to observe, but claude
    // queues peer messages behind the running turn. Reporting `accepted +
    // unconfirmed` here rendered as "no turn was observed yet" — a false negative.
    const ch = mk({ statusFor: vi.fn().mockReturnValue({ status: "busy", statusUpdatedAt: 1 }) });
    expect(await ch.send("t1", "hi")).toEqual({ status: "queued", via: "claude-peer" });
  });

  it("reports an already-shell session as QUEUED too (#769)", async () => {
    const ch = mk({ statusFor: vi.fn().mockReturnValue({ status: "shell", statusUpdatedAt: 1 }) });
    expect(await ch.send("t1", "hi")).toEqual({ status: "queued", via: "claude-peer" });
  });

  it("puts its own receipt address in from, and never a from-mode", async () => {
    const wire = vi.fn().mockResolvedValue({ ok: true });
    const ch = mk({ wire });
    await ch.send("t1", "hi");
    const envelope = wire.mock.calls[0][1] as Record<string, unknown>;
    expect(envelope.from).toBe("uds:/tmp/cc-socks/squadrantd.sock");
    expect(envelope.session_id).toBe("ses_abc");
    expect("from-mode" in envelope).toBe(false);
  });

  it("does not retry a transport error itself — the caller owns retry policy", async () => {
    const wire = vi.fn().mockResolvedValue({ ok: false, reason: "transport", error: "timeout" });
    const ch = mk({ wire });
    expect(await ch.send("t1", "hi")).toEqual({ status: "gone" });
    expect(wire).toHaveBeenCalledTimes(1);
  });
});

describe("ClaudePeerChannel.probe", () => {
  it("is reachable when the registry knows the session", async () => {
    const ch = mk({ statusFor: vi.fn().mockReturnValue({ status: "idle", statusUpdatedAt: 1 }) });
    expect(await ch.probe("t1")).toEqual({ status: "reachable", via: "claude-peer" });
  });

  it("is gone when the registry has no entry", async () => {
    const ch = mk({ statusFor: vi.fn().mockReturnValue(undefined) });
    expect(await ch.probe("t1")).toEqual({ status: "gone" });
  });

  it("is unsupported without a socket path", async () => {
    const ch = mk({ socketPathFor: () => undefined });
    expect(await ch.probe("t1")).toEqual({ status: "unsupported" });
  });

  it("writes nothing — probe MUST be non-mutating", async () => {
    const wire = vi.fn();
    const ch = mk({ wire });
    await ch.probe("t1");
    expect(wire).not.toHaveBeenCalled();
  });
});

describe("a session that was moved to the background (#1266)", () => {
  const moved = (over: object = {}) => ({ jobId: "j1", socketPath: "/tmp/cc-socks/99.sock", sessionId: "ses_new", status: "idle" as const, statusUpdatedAt: 1, ...over });

  it("sends to the session the conversation continues in, under its id, and says so", async () => {
    const wire = vi.fn().mockResolvedValue({ ok: true });
    const movedTo = vi.fn().mockReturnValueOnce(moved()).mockReturnValue(moved({ status: "busy", statusUpdatedAt: 2 }));
    const statusFor = vi.fn();
    const out = await mk({ wire, movedTo, statusFor }).send("t1", "hi");
    expect(movedTo).toHaveBeenCalledWith("/tmp/cc-socks/crew.sock");
    expect(wire.mock.calls[0][0]).toBe("/tmp/cc-socks/99.sock");
    expect(wire.mock.calls[0][1].session_id).toBe("ses_new");
    expect(statusFor).not.toHaveBeenCalled(); // the process left behind has a frozen status
    expect(out).toEqual({ status: "accepted", via: "claude-peer", confirmed: true, moved: "ses_new" });
  });

  it("queued behind the moved session's running turn", async () => {
    expect(await mk({ movedTo: () => moved({ status: "busy" }) }).send("t1", "hi")).toEqual({ status: "queued", via: "claude-peer", moved: "ses_new" });
  });

  it.each([["no live process", moved({ socketPath: undefined })], ["a dead socket", moved()]])("%s: held without a msgId, never gone (the tab shows another screen, so nothing may be typed there)", async (_n, to) => {
    const wire = vi.fn().mockResolvedValue({ ok: false, reason: "gone", error: "ENOENT" });
    const out = await mk({ wire, movedTo: () => to }).send("t1", "hi");
    expect(out).toMatchObject({ status: "held", reason: expect.stringContaining("background") });
    expect(out).not.toHaveProperty("msgId");
    expect(wire).not.toHaveBeenCalledWith("/tmp/cc-socks/crew.sock", expect.anything());
  });
});

describe("late receipts (#1266)", () => {
  it("passes a receipt that arrives after the send on, by msgId", () => {
    let fire: (r: any) => void = () => {};
    const ch = mk({ receipts: { address: "uds:/x.sock", waitFor: vi.fn(), onLate: (cb: any) => { fire = cb; } } });
    const got: unknown[] = [];
    ch.onLateReceipt((r) => got.push(r));
    fire({ status: "delivered", reason: "ok", origMsgId: "m-1" });
    expect(got).toEqual([{ msgId: "m-1", status: "delivered" }]);
  });
});

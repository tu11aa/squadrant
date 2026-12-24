// #1177: the delivery loop records receipts, re-offers handed-but-unacked entries, and fences by generation.
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unframe } from "./unframe.js";

const loadConfigMock = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@squadrant/shared")>();
  return { ...actual, loadConfig: loadConfigMock };
});

import { createDelivery } from "../daemon/delivery-loop.js";
import { createStore } from "../store.js";
import { LivenessRegistry } from "../daemon/liveness-registry.js";
import { appendCaptainMessage, readUndelivered } from "../mailbox.js";
import { foldReceipts, setGeneration, setCaptainBusy, ackReceipt, extractFramedSeqs, recordCaptainHook, MAX_HANDOFFS, BUSY_CAP_MS } from "../receipts.js";
import { writeFileSync } from "node:fs";
import { compactBacklogCount } from "../daemon/captain-compact.js";
import { createCaptainHold } from "../daemon/captain-hold.js";

function setup(agent: string | undefined, reofferAfterMs: number, extraCtx: Record<string, unknown> = {}, onSend?: (stateRoot: string, text: string) => Promise<void>) {
  const stateRoot = mkdtempSync(join(tmpdir(), "deliv-rcpt-"));
  loadConfigMock.mockReturnValue({ projects: { p: { captainName: "p-captain" } }, commandName: "cmd", delivery: { maxDeferDeliveries: 300, stableProbePolls: 999, reofferAfterMs } });
  const store = createStore(stateRoot);
  const registry = new LivenessRegistry({ path: join(stateRoot, "live.json") });
  registry.apply({ project: "p", role: "captain", pid: 1, sessionId: "s", startedAt: Date.now(), lastState: "start", lastSeenAt: Date.now(), pidAlive: true, source: "runtime" });
  const sent: string[] = [];
  const cmux = {
    listSurfaces: async (ws: string) => [{ id: "s1", title: ws, command: "bash" }],
    findWorkspaceId: async (t: string | string[]) => [t].flat().at(-1)!,
    readScreen: async () => "",
    send: async (_s: any, text: string) => { await onSend?.(stateRoot, text); sent.push(unframe(text)); },
  };
  const ctx: any = { stateRoot, store, livenessRegistry: registry, log: () => {}, isPidAlive: () => true, opts: {}, ...(agent ? { captainAgentFor: () => agent } : {}), ...extraCtx };
  return { stateRoot, sent, deliv: createDelivery(ctx, cmux as any) };
}

describe("delivery-loop receipts (#1177)", () => {
  it("a claude captain's pane handoff is handed, not acked; the hook ack settles it", async () => {
    const { stateRoot, sent, deliv } = setup("claude", 999_999);
    await setGeneration(stateRoot, "p", "sess-1");
    const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    await deliv.deliveryTick!();
    expect(sent).toEqual(["hi"]);
    expect((await foldReceipts(stateRoot, "p")).get(seq)).toMatchObject({ stage: "handed", gen: "sess-1" });
    expect((await readUndelivered(stateRoot, "p")).map((e) => e.seq)).toEqual([seq]); // sent is not seen
    await deliv.deliveryTick!();
    expect(sent).toEqual(["hi"]); // inside the window: not re-offered
    expect(await ackReceipt({ stateRoot, project: "p", seq, gen: "sess-1" })).toBe(true);
    expect(await readUndelivered(stateRoot, "p")).toEqual([]);
  });

  it("a new captain session re-offers the unacked entry exactly once, and the old session's ack is refused", async () => {
    const { stateRoot, sent, deliv } = setup("claude", 999_999);
    await setGeneration(stateRoot, "p", "old");
    const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    await deliv.deliveryTick!();
    await setGeneration(stateRoot, "p", "new"); // captain restarted → SessionStart hook
    await deliv.deliveryTick!();
    expect(sent).toEqual(["hi", "hi"]);
    expect(await ackReceipt({ stateRoot, project: "p", seq, gen: "old" })).toBe(false);
    await deliv.deliveryTick!();
    expect(sent).toHaveLength(2); // now handed under "new" and inside the window
    expect(await ackReceipt({ stateRoot, project: "p", seq, gen: "new" })).toBe(true);
    await deliv.deliveryTick!();
    expect(sent).toHaveLength(2);
  });

  it("an unacked entry is re-offered after the timeout, then expires — never acked", async () => {
    const { stateRoot, sent, deliv } = setup("claude", 0);
    const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    for (let i = 0; i < MAX_HANDOFFS + 3; i++) await deliv.deliveryTick!();
    expect(sent).toHaveLength(MAX_HANDOFFS);
    expect((await foldReceipts(stateRoot, "p")).get(seq)?.stage).toBe("expired");
  });

  it("does not stack re-offers behind a long captain turn; re-offers once the turn ends", async () => {
    const { stateRoot, sent, deliv } = setup("claude", 0);
    await setGeneration(stateRoot, "p", "sess-1");
    await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    await deliv.deliveryTick!();
    await setCaptainBusy(stateRoot, "p", true); // UserPromptSubmit: a long turn is running
    for (let i = 0; i < 4; i++) await deliv.deliveryTick!();
    expect(sent).toEqual(["hi"]);
    await setCaptainBusy(stateRoot, "p", false); // Stop — and the entry still was not acked
    await deliv.deliveryTick!();
    expect(sent).toEqual(["hi", "hi"]);
  });

  it("a non-claude captain (no UserPromptSubmit hook) is acked on a confirmed handoff", async () => {
    const { stateRoot, sent, deliv } = setup("codex", 0);
    const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    await deliv.deliveryTick!();
    await deliv.deliveryTick!();
    expect(sent).toEqual(["hi"]);
    expect((await foldReceipts(stateRoot, "p")).get(seq)?.stage).toBe("acked");
  });

  it("an ack that the captain's hook writes before the daemon records handed settles the entry: typed once (E1)", async () => {
    // The UserPromptSubmit hook fires as soon as the typed prompt is submitted — inside cmux.send, before the daemon
    // has confirmed the submit and written `handed`. That ack used to be refused, so the entry was re-typed.
    const hookAcks = async (stateRoot: string, text: string) => {
      for (const seq of extractFramedSeqs(text)) await ackReceipt({ stateRoot, project: "p", seq, gen: "sess-1" });
    };
    const { stateRoot, sent, deliv } = setup("claude", 0, {}, hookAcks);
    await setGeneration(stateRoot, "p", "sess-1");
    const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    for (let i = 0; i < 4; i++) await deliv.deliveryTick!();
    expect(sent).toEqual(["hi"]);
    expect((await foldReceipts(stateRoot, "p")).get(seq)?.stage).toBe("acked");
  });

  it("a held peer delivery (awaiting the recipient's approval) is never re-offered (R2)", async () => {
    let peerSends = 0;
    const claude = { name: "claude-peer", agent: "claude", send: async () => { peerSends++; return { status: "held", via: "claude-peer", reason: "awaiting approval" }; }, probe: async () => ({ status: "reachable", via: "claude-peer" }) };
    const { stateRoot, sent, deliv } = setup("claude", 0, { captainChannels: { claude }, captainChannelMode: () => "on" });
    const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    for (let i = 0; i < 4; i++) await deliv.deliveryTick!();
    expect(peerSends).toBe(1);
    expect(sent).toEqual([]); // never typed into the pane either
    expect((await foldReceipts(stateRoot, "p")).get(seq)?.stage).toBe("acked");
  });

  it("the command workspace (no captain hook) is acked on handoff, not re-typed", async () => {
    const { stateRoot, sent, deliv } = setup("claude", 0);
    const seq = await appendCaptainMessage({ stateRoot, project: "cmd", text: "hi", source: "cli" });
    for (let i = 0; i < 4; i++) await deliv.deliveryTick!();
    expect(sent).toEqual(["hi"]);
    expect((await foldReceipts(stateRoot, "cmd")).get(seq)?.stage).toBe("acked");
  });

  it("#1179 restart: nothing is typed while held; after the new session is up, the old captain's unacked entry and a message sent during the restart each arrive exactly once", async () => {
    const hold = createCaptainHold();
    const { stateRoot, sent, deliv } = setup("claude", 999_999, { captainDeliveryHeld: hold.held });
    await setGeneration(stateRoot, "p", "old");
    const before = await appendCaptainMessage({ stateRoot, project: "p", text: "before", source: "cli" });
    await deliv.deliveryTick!();
    expect(sent).toEqual(["before"]); // handed to the old captain, never acked
    hold.set("p", "restart"); // restart requested
    const during = await appendCaptainMessage({ stateRoot, project: "p", text: "during", source: "cli" });
    await deliv.deliveryTick!();
    await setGeneration(stateRoot, "p", "new"); // new session's SessionStart, hold still on
    await deliv.deliveryTick!();
    expect(sent).toEqual(["before"]);
    hold.release("p", "restart"); // new session up
    await deliv.deliveryTick!();
    expect(sent).toEqual(["before", "before", "during"]);
    expect(await ackReceipt({ stateRoot, project: "p", seq: before, gen: "new" })).toBe(true);
    expect(await ackReceipt({ stateRoot, project: "p", seq: during, gen: "new" })).toBe(true);
    await deliv.deliveryTick!();
    expect(sent).toEqual(["before", "before", "during"]);
    expect(await readUndelivered(stateRoot, "p")).toEqual([]);
  });

  it("a handed-but-unacked entry does not hold a captain compact, and is re-offered after it (R3, #1026)", async () => {
    let compacting = false;
    const { stateRoot, sent, deliv } = setup("claude", 0, { captainDeliveryHeld: (p: string) => p === "p" && compacting });
    await setGeneration(stateRoot, "p", "sess-1");
    const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
    await deliv.deliveryTick!(); // handed right at the compact boundary, never acked
    expect(sent).toEqual(["hi"]);
    expect((await readUndelivered(stateRoot, "p")).map((e) => e.seq)).toEqual([seq]); // still "not seen"…
    expect(await compactBacklogCount(stateRoot, "p")).toBe(0); // …but it does not block the compact
    compacting = true;
    for (let i = 0; i < 3; i++) await deliv.deliveryTick!();
    expect(sent).toEqual(["hi"]); // nothing typed over the compact
    compacting = false;
    await deliv.deliveryTick!();
    expect(sent).toEqual(["hi", "hi"]); // re-offered after it
  });

  describe("#1218: an open question or permission prompt holds re-offers for as long as it is open", () => {
    // The issue's timing: the captain called AskUserQuestion, then sat in the prompt (no tool calls) for 15 min. The
    // peer socket accepted the message into the session (unconfirmed: the session was neither idle nor busy).
    const peer = () => {
      const calls: string[] = [];
      const claude = { name: "claude-peer", agent: "claude", send: async (_t: string, m: string) => { calls.push(m); return { status: "accepted", via: "claude-peer", confirmed: false }; }, probe: async () => ({ status: "reachable", via: "claude-peer" }) };
      return { calls, ctx: { captainChannels: { claude }, captainChannelMode: () => "on" } };
    };
    const hook = (stateRoot: string, sub: string, payload: Record<string, unknown>, now?: number) =>
      recordCaptainHook({ stateRoot, project: "p", sub: sub as never, payload: { session_id: "sess-1", ...payload }, ...(now !== undefined ? { now } : {}) });
    const queuedTranscript = (stateRoot: string, seq: number) => {
      const t = join(stateRoot, "t.jsonl");
      writeFileSync(t, JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt: `📨 cli → message · seq: ${seq}\nhi` } }) + "\n");
      return t;
    };

    for (const [name, open] of [
      ["AskUserQuestion", (s: string, at: number) => hook(s, "pre-tool-use", { tool_name: "AskUserQuestion" }, at)],
      ["permission dialog", async (s: string, at: number) => { await hook(s, "pre-tool-use", { tool_name: "Bash" }, at); await hook(s, "permission-request", { tool_name: "Bash" }, at); }],
    ] as const) {
      it(`${name}: open past BUSY_CAP_MS, the peer handoff is not duplicated or expired; the turn's Stop acks it once`, async () => {
        const { calls, ctx } = peer();
        const { stateRoot, sent, deliv } = setup("claude", 0, ctx);
        await setGeneration(stateRoot, "p", "sess-1");
        const opened = Date.now() - BUSY_CAP_MS - 60_000; // the prompt opened 11 min ago
        await hook(stateRoot, "prompt-submit", { prompt: "go" }, opened);
        await open(stateRoot, opened);
        const seq = await appendCaptainMessage({ stateRoot, project: "p", text: "hi", source: "cli" });
        for (let i = 0; i < MAX_HANDOFFS + 2; i++) await deliv.deliveryTick!();
        expect(calls).toHaveLength(1);
        expect(sent).toEqual([]);
        expect((await foldReceipts(stateRoot, "p")).get(seq)?.stage).toBe("handed");
        // The prompt closes; the turn goes on and ends. Stop acks the copy the turn received mid-turn.
        await hook(stateRoot, "stop", { transcript_path: queuedTranscript(stateRoot, seq) });
        for (let i = 0; i < 3; i++) await deliv.deliveryTick!();
        expect(calls).toHaveLength(1);
        expect((await foldReceipts(stateRoot, "p")).get(seq)?.stage).toBe("acked");
      });
    }
  });
});

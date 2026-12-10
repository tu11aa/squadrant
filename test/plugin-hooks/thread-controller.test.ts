import { describe, expect, it } from "vitest";
import { createThreadController, fitLog, PARK_PROMPT, type ControllerDeps } from "../../plugin/hooks/thread-controller.ts";
import { parseDecisionRecord } from "../../packages/core/src/threads.ts";

const ref = { threadId: "t1", agentId: "a1", topic: "Pick a cache" };

/** The hook's ask pane: it waits until a close carries a value (the engine's $.ui.open with wait). */
type AskPaneResult = { isPlaced: boolean; value?: unknown };

function fake(over: Partial<ControllerDeps> = {}, askPane?: (a: { paneId: string; title: string }) => Promise<AskPaneResult>) {
  const calls = { opened: [] as any[], closed: [] as string[], sent: [] as Array<[string, string]>, posted: [] as any[], redraws: 0,
    askPanes: [] as Array<{ paneId: string; title: string }>, askClosed: [] as Array<[string, unknown]>, stopped: [] as string[], logs: [] as string[] };
  let replies: Array<{ ok: boolean; reason?: string }> = [];
  let agents = ["a1"];
  const waits = new Map<string, (r: AskPaneResult) => void>();
  const pane = askPane ?? ((a: { paneId: string; title: string }) => new Promise<AskPaneResult>((r) => { calls.askPanes.push(a); waits.set(a.paneId, r); }));
  const deps: ControllerDeps = {
    closeAskPane: async (id, value) => {
      calls.askClosed.push([id, value]);
      waits.get(id)?.({ isPlaced: true, value });
      waits.delete(id);
    },
    stopAgent: async (agentId) => void calls.stopped.push(agentId),
    sleep: () => new Promise<void>((r) => setTimeout(r, 0)),
    log: (line) => void calls.logs.push(line),
    project: "app",
    spawn: async () => ({ agentId: "a1" }),
    openPane: async (a) => (calls.opened.push(a), true),
    closePane: async (id) => void calls.closed.push(id),
    send: async (agentId, text) => (calls.sent.push([agentId, text]), { isDelivered: true }),
    agentIds: async () => agents,
    postEvent: async (body) => (calls.posted.push(body), replies.shift() ?? { ok: true }),
    redraw: () => void calls.redraws++,
    ...over,
  };
  const raw = createThreadController(deps);
  // Every fork call carries its hook's ask pane (register.ts passes the hook's own $).
  const c = {
    ...raw,
    check: (e: any, v: any, isAuto?: boolean) => raw.check({ askPane: pane, ...e }, v, isAuto),
    judged: (e: any, v: any) => raw.judged({ askPane: pane, ...e }, v),
  };
  return {
    c, calls,
    /** The person closes the ask pane by hand (no value). */
    closeByHand: (paneId: string) => { waits.get(paneId)?.({ isPlaced: true }); waits.delete(paneId); },
    reply: (...r: Array<{ ok: boolean; reason?: string }>) => void (replies = r),
    setAgents: (a: string[]) => void (agents = a),
  };
}

async function opened(over: Partial<ControllerDeps> = {}) {
  const f = fake(over);
  const r = await f.c.handlers["thread.open"]({ threadId: "t1", topic: "Pick a cache", prompt: "first turn" }, { id: "r1" });
  expect(r.status).toBe("done");
  return f;
}
const t = (f: ReturnType<typeof fake>) => f.c.threads()[0]!;
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

describe("thread.open", () => {
  it("spawns the fork, adds the thread and opens its pane with focus", async () => {
    const f = await opened();
    expect(t(f)).toMatchObject({ id: "t1", agentId: "a1", paneId: "thread-t1", status: "starting" });
    expect(f.calls.opened).toEqual([{ paneId: "thread-t1", title: "Thread: Pick a cache", focus: true }]);
    expect(f.c.byAgent("a1")?.id).toBe("t1");
    expect(f.c.byPane("thread-t1")?.id).toBe("t1");
    expect(f.c.byAgent(undefined)).toBeUndefined();
  });
  it("a second open of a threadId it holds is rejected before any spawn", async () => {
    let spawns = 0;
    const f = await opened({ spawn: async () => (spawns++, { agentId: "a" + spawns }) });
    const r = await f.c.handlers["thread.open"]({ threadId: "t1", topic: "Again", prompt: "p" }, { id: "r2" });
    expect(r).toMatchObject({ status: "rejected" });
    expect(spawns).toBe(1);
    expect(f.c.threads()).toHaveLength(1);
  });
  it("a refused fork adds nothing", async () => {
    const f = fake({ spawn: async () => ({ deny: "no forks here" }) });
    const r = await f.c.handlers["thread.open"]({ threadId: "t1", topic: "T", prompt: "p" }, { id: "r1" });
    expect(r).toMatchObject({ status: "rejected" });
    expect(f.c.threads()).toEqual([]);
  });
});

describe("turns", () => {
  it("draws the fork's answer and goes idle; a reply is sent to the fork", async () => {
    const f = await opened();
    expect(await f.c.turnComplete("a1", "Options: A or B", "answer")).toBe(true);
    expect(t(f)).toMatchObject({ status: "idle", log: [{ who: "fork", text: "Options: A or B" }] });
    await f.c.submit("t1", "  A  ");
    expect(f.calls.sent).toEqual([["a1", "A"]]);
    expect(t(f).status).toBe("thinking");
    expect(t(f).log.at(-1)).toEqual({ who: "you", text: "A" });
    expect(f.c.draft("t1")).toBe("");
  });
  it("a main-loop or unknown agent's turn is not the controller's", async () => {
    const f = await opened();
    expect(await f.c.turnComplete(undefined, "x", "answer")).toBe(false);
    expect(await f.c.turnComplete("zz", "x", "answer")).toBe(false);
  });
  it("refuses a reply while the fork is still thinking", async () => {
    const f = await opened();
    await f.c.submit("t1", "hello");
    expect(f.calls.sent).toEqual([]);
    expect(t(f).log.at(-1)?.who).toBe("note");
  });
  it("an answer with no text says why the turn ended", async () => {
    const f = await opened();
    await f.c.turnComplete("a1", "", "error");
    expect(t(f).log.at(-1)).toEqual({ who: "fork", text: "(error, no text)" });
  });
  it("a reply not delivered to a fork that is gone reports the thread lost and drops it", async () => {
    const f = await opened({ send: async () => ({ isDelivered: false, reason: "recipient gone" }) });
    await f.c.turnComplete("a1", "hi", "answer");
    f.setAgents([]);
    await f.c.submit("t1", "go on");
    expect(f.calls.posted).toEqual([{ kind: "thread.lost", threadId: "t1", agentId: "a1", reason: "its fork could not be reached: recipient gone" }]);
    expect(f.c.threads()).toEqual([]);
    expect(f.calls.closed).toEqual(["thread-t1"]);
  });
  it("a send that rejects is a note in the pane, never a thrown submit", async () => {
    const f = await opened({ send: async () => { throw new Error("engine said no"); } });
    await f.c.turnComplete("a1", "hi", "answer");
    await expect(f.c.submit("t1", "go on")).resolves.toBeUndefined();
    expect(t(f).log.at(-1)?.text).toContain("engine said no");
    expect(t(f).status).toBe("idle");
  });
  it("a reply not delivered to a fork that still exists stays open with a note", async () => {
    const f = await opened({ send: async () => ({ isDelivered: false, reason: "a hook refused" }) });
    await f.c.turnComplete("a1", "hi", "answer");
    await f.c.submit("t1", "go on");
    expect(f.calls.posted).toEqual([]);
    expect(t(f)).toMatchObject({ status: "idle" });
    expect(t(f).log.at(-1)?.text).toContain("a hook refused");
  });
});

describe("asks", () => {
  const call = { agentId: "a1", tool: "Bash", input: { command: "git push" } };
  it("passes allow and deny verdicts through untouched", async () => {
    const f = await opened();
    expect(await f.c.check(call, { decision: "deny", reason: "managed" })).toEqual({ decision: "deny", reason: "managed" });
    expect(await f.c.check(call, { decision: "allow" })).toEqual({ decision: "allow" });
    expect(t(f).asks).toEqual([]);
  });
  it("draws an ask in the pane and allows once on the operator's press", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask", reason: "Bash needs approval" });
    await settle();
    const ask = t(f).asks[0]!;
    expect(ask).toMatchObject({ tool: "Bash", summary: "git push", reason: "Bash needs approval" });
    f.c.answer("t1", ask.id, "once");
    expect(await v).toEqual({ decision: "allow" });
    expect(t(f).asks).toEqual([]);
  });
  it("deny with a note takes the pane's input text as the reason", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    const ask = t(f).asks[0]!;
    f.c.answer("t1", ask.id, "note");
    await settle();
    expect(t(f).asks).toHaveLength(1);
    f.c.setDraft("t1", "push to a branch instead");
    f.c.answer("t1", ask.id, "note");
    expect(await v).toEqual({ decision: "deny", reason: "push to a branch instead" });
    expect(f.c.draft("t1")).toBe("");
  });
  it("a plain deny carries a reason the model can read", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    f.c.answer("t1", t(f).asks[0]!.id, "deny");
    expect((await v).decision).toBe("deny");
    expect((await v).reason).toBeTruthy();
  });
  it("in auto mode an ask goes on to the classifier, with no card", async () => {
    const f = await opened();
    expect(await f.c.check(call, { decision: "ask", reason: "r" }, true)).toEqual({ decision: "ask", reason: "r" });
    expect(t(f).asks).toEqual([]);
  });
  it("the classifier's allow and deny stand; its ask is drawn in the pane", async () => {
    const f = await opened();
    expect(await f.c.judged(call, { decision: "deny", reason: "risky" })).toEqual({ decision: "deny", reason: "risky" });
    expect(await f.c.judged(call, { decision: "allow" })).toEqual({ decision: "allow" });
    const v = f.c.judged(call, { decision: "ask" });
    await settle();
    f.c.answer("t1", t(f).asks[0]!.id, "thread");
    expect(await v).toEqual({ decision: "allow" });
  });
  it("in auto mode a call granted for the thread is allowed before the classifier", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    f.c.answer("t1", t(f).asks[0]!.id, "thread");
    await v;
    expect(await f.c.check(call, { decision: "ask" }, true)).toEqual({ decision: "allow" });
  });
  it("calls of other agents are not the controller's", async () => {
    const f = await opened();
    expect(await f.c.check({ ...call, agentId: "other" }, { decision: "ask" })).toEqual({ decision: "ask" });
    expect(await f.c.judged({ ...call, agentId: "other" }, { decision: "ask" })).toEqual({ decision: "ask" });
  });
  it("an abandoned call denies its ask and takes the card down", async () => {
    const f = await opened();
    const ac = new AbortController();
    const v = f.c.check({ ...call, signal: ac.signal }, { decision: "ask" });
    await settle();
    expect(t(f).asks).toHaveLength(1);
    ac.abort();
    expect((await v).decision).toBe("deny");
    expect(t(f).asks).toEqual([]);
  });
  it("an abandoned classifier ask is taken down too", async () => {
    const f = await opened();
    const ac = new AbortController();
    const v = f.c.judged({ ...call, signal: ac.signal }, { decision: "ask" });
    await settle();
    ac.abort();
    expect((await v).decision).toBe("deny");
    expect(t(f).asks).toEqual([]);
  });
  it("parking takes down a pending card at once and denies it", async () => {
    const f = await opened();
    await f.c.turnComplete("a1", "hi", "answer");
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    expect(t(f).asks).toHaveLength(1);
    await f.c.park("t1");
    expect(t(f).asks).toEqual([]);
    expect((await v).decision).toBe("deny");
  });
  it("closing the thread denies its pending ask, stops the fork and retires it", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    await f.c.handlers["thread.close"]({ threadId: "t1" }, { id: "r2" });
    expect((await v).decision).toBe("deny");
    expect(f.c.threads()).toEqual([]);
    expect(f.calls.closed).toEqual(["thread-t1"]);
    expect(f.calls.stopped).toEqual(["a1"]);
    expect(f.c.isRetired("a1")).toBe(true);
    expect(f.c.isRetired("a2")).toBe(false);
    expect(f.c.isRetired(undefined)).toBe(false);
  });
  it("a stop that hangs is given up after a bound: the pane closes anyway and it is logged", async () => {
    let slept = 0;
    const f = await opened({ stopAgent: () => new Promise(() => {}), sleep: async (ms) => void (slept = ms) });
    await f.c.handlers["thread.close"]({ threadId: "t1" }, { id: "r2" });
    expect(slept).toBe(5000);
    expect(f.calls.closed).toEqual(["thread-t1"]);
    expect(f.c.isRetired("a1")).toBe(true);
    expect(f.calls.logs.join("\n")).toMatch(/a1.*not stopped within 5 s/);
  });
  it("a fork that cannot be stopped is still retired", async () => {
    const f = await opened({ stopAgent: async () => { throw new Error("no such task"); } });
    await f.c.handlers["thread.close"]({ threadId: "t1" }, { id: "r2" });
    expect(f.c.isRetired("a1")).toBe(true);
  });
  it("the hook waits on an ask pane of its own; the card's press closes it with the answer", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    const ask = t(f).asks[0]!;
    expect(f.calls.askPanes).toEqual([{ paneId: ask.id, title: "Thread Pick a cache: OK to run Bash?" }]);
    f.c.answer("t1", ask.id, "once");
    expect(await v).toEqual({ decision: "allow" });
    expect(f.calls.askClosed).toEqual([[ask.id, "once"]]);
    expect(f.c.askByPane(ask.id)).toBeUndefined();
  });
  it("the person closing the ask pane by hand denies the call and takes the card down", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    expect(f.c.askByPane(t(f).asks[0]!.id)?.thread.id).toBe("t1");
    f.closeByHand(t(f).asks[0]!.id);
    expect((await v).decision).toBe("deny");
    expect(t(f).asks).toEqual([]);
  });
  it("no surface to place the ask pane: denied with a reason, card taken down", async () => {
    const f = fake({}, async () => ({ isPlaced: false }));
    await f.c.handlers["thread.open"]({ threadId: "t1", topic: "Pick a cache", prompt: "p" }, { id: "r1" });
    const v = await f.c.check(call, { decision: "ask" });
    expect(v.decision).toBe("deny");
    expect(v.reason).toMatch(/no surface/);
    expect(t(f).asks).toEqual([]);
  });
  it("an ask pane that fails to open denies and takes the card down", async () => {
    const f = fake({}, async () => { throw new Error("refused"); });
    await f.c.handlers["thread.open"]({ threadId: "t1", topic: "Pick a cache", prompt: "p" }, { id: "r1" });
    expect((await f.c.check(call, { decision: "ask" })).decision).toBe("deny");
    expect(t(f).asks).toEqual([]);
  });
  it("cancelling the thread's asks closes their ask panes with a deny", async () => {
    const f = await opened();
    await f.c.turnComplete("a1", "hi", "answer");
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    const id = t(f).asks[0]!.id;
    await f.c.park("t1");
    expect((await v).decision).toBe("deny");
    expect(f.calls.askClosed).toContainEqual([id, "deny"]);
  });
  it("allow for the rest of this thread is not asked again for the same call", async () => {
    const f = await opened();
    const v = f.c.check(call, { decision: "ask" });
    await settle();
    f.c.answer("t1", t(f).asks[0]!.id, "thread");
    expect(await v).toEqual({ decision: "allow" });
    expect(await f.c.check(call, { decision: "ask" })).toEqual({ decision: "allow" });
  });
});

describe("observed calls", () => {
  it("records actions that ran, not denied or failed ones, and shows activity while one runs", async () => {
    const f = await opened();
    const spawn = { command: "squadrant crew spawn proj task --name beta" };
    f.c.callStarted("a1", "Bash", spawn);
    expect(t(f).activity).toContain("squadrant crew spawn");
    f.c.callEnded("a1", "Bash", spawn, {});
    expect(t(f).activity).toBeUndefined();
    f.c.callStarted("a1", "Edit", { file_path: "/x" });
    f.c.callEnded("a1", "Edit", { file_path: "/x" }, { deny: "no" });
    f.c.callStarted("a1", "Write", { file_path: "/y" });
    f.c.callEnded("a1", "Write", { file_path: "/y" }, { isError: true });
    expect(t(f).actions).toEqual(["beta\tsquadrant crew spawn proj task --name beta"]);
  });
  it("says when a fork call waits on Claude Code's own permission dialog", async () => {
    const f = await opened();
    f.c.callStarted("a1", "Bash", { command: "rm x" });
    f.c.sessionState("waiting", "permission prompt");
    expect(f.c.hiddenAsk("t1")).toBe(true);
    expect(t(f).log.at(-1)?.text).toMatch(/permission/);
    f.c.sessionState("busy");
    expect(f.c.hiddenAsk("t1")).toBe(false);
  });
  it("no note when no fork call is open", async () => {
    const f = await opened();
    f.c.sessionState("waiting", "permission prompt");
    expect(f.c.hiddenAsk("t1")).toBe(false);
  });
});

describe("park", () => {
  const record = JSON.stringify({ question: "Which cache?", decision: "Redis", reasons: ["fast"], rejected: [], actions: [] });
  async function idle(over: Partial<ControllerDeps> = {}) {
    const f = await opened(over);
    await f.c.turnComplete("a1", "hi", "answer");
    return f;
  }
  it("asks the fork for its record, posts thread.park with observed actions, then closes the pane", async () => {
    const f = await idle();
    f.c.callStarted("a1", "Write", { file_path: "/doc.md" });
    f.c.callEnded("a1", "Write", { file_path: "/doc.md" }, {});
    await f.c.park("t1");
    expect(f.calls.sent).toEqual([["a1", PARK_PROMPT]]);
    expect(t(f).status).toBe("parking");
    await f.c.turnComplete("a1", "Here: " + record, "answer");
    expect(f.calls.posted).toHaveLength(1);
    const ev = f.calls.posted[0];
    expect(ev).toMatchObject({ kind: "thread.park", threadId: "t1", agentId: "a1" });
    const d = parseDecisionRecord(ev.decision, "2026-12-09T00:00:00Z");
    expect(d).toMatchObject({ question: "Which cache?", decision: "Redis" });
    expect(JSON.parse(ev.decision).actions).toEqual([{ crew: "thread", action: "Write /doc.md" }]);
    expect(f.c.threads()).toEqual([]);
    expect(f.calls.closed).toEqual(["thread-t1"]);
    expect(f.calls.stopped).toEqual(["a1"]);
    expect(f.c.isRetired("a1")).toBe(true);
  });
  it("typing /park in the pane parks", async () => {
    const f = await idle();
    await f.c.submit("t1", "/park");
    expect(t(f).status).toBe("parking");
  });
  it("'not open' from the daemon closes the pane too", async () => {
    const f = await idle();
    f.reply({ ok: false, reason: "not open" });
    await f.c.park("t1");
    await f.c.turnComplete("a1", record, "answer");
    expect(f.c.threads()).toEqual([]);
  });
  it("a placeholder refusal keeps the pane, shows the decision and the CLI command that records it", async () => {
    const f = await idle();
    f.reply({ ok: false, reason: "pane thread has no agent recorded" });
    await f.c.park("t1");
    await f.c.turnComplete("a1", record, "answer");
    expect(f.c.threads()).toHaveLength(1);
    expect(f.calls.closed).toEqual([]);
    expect(f.calls.stopped).toEqual([]);
    expect(t(f).status).toBe("idle");
    const text = t(f).log.slice(-2).map((x) => x.text).join("\n");
    expect(text).toContain("squadrant thread park app t1 --decision-file -");
    expect(text).toContain('"decision": "Redis"');
  });
  it("thread.close for a thread it holds stops that fork (the CLI park of a placeholder ends here)", async () => {
    const f = await idle();
    expect(await f.c.handlers["thread.close"]({ threadId: "t1" }, { id: "r" })).toEqual({ status: "done" });
    expect(f.calls.stopped).toEqual(["a1"]);
    expect(f.c.threads()).toEqual([]);
  });
  it("any other refusal leaves the pane open with a note and the thread usable", async () => {
    const f = await idle();
    f.reply({ ok: false, reason: "decision too large" });
    await f.c.park("t1");
    await f.c.turnComplete("a1", record, "answer");
    expect(t(f).status).toBe("idle");
    expect(t(f).log.at(-1)?.text).toContain("decision too large");
    expect(f.calls.closed).toEqual([]);
    const v = f.c.check({ agentId: "a1", tool: "Bash", input: { command: "ls" } }, { decision: "ask" });
    await settle();
    expect(t(f).asks).toHaveLength(1);
    f.c.answer("t1", t(f).asks[0]!.id, "once");
    expect((await v).decision).toBe("allow");
  });
  it("a failed post is a refusal, not a crash", async () => {
    const f = await idle({ postEvent: async () => { throw new Error("socket gone"); } });
    await f.c.park("t1");
    await f.c.turnComplete("a1", record, "answer");
    expect(t(f).log.at(-1)?.text).toContain("socket gone");
  });
  it("a park turn that did not answer posts nothing and goes back to idle", async () => {
    const f = await idle();
    await f.c.park("t1");
    await f.c.turnComplete("a1", "", "aborted");
    expect(f.calls.posted).toEqual([]);
    expect(t(f).status).toBe("idle");
  });
  it("refuses while the fork is thinking; a second park while parking is a no-op", async () => {
    const f = await opened();
    await expect(f.c.park("t1")).rejects.toThrow(/starting/);
    await f.c.turnComplete("a1", "hi", "answer");
    await f.c.park("t1");
    await f.c.park("t1");
    expect(f.calls.sent).toHaveLength(1);
  });
  it("parking denies an ask raised while it runs", async () => {
    const f = await idle();
    await f.c.park("t1");
    expect((await f.c.check({ agentId: "a1", tool: "Bash", input: { command: "ls" } }, { decision: "ask" })).decision).toBe("deny");
  });
  it("the thread.park verb starts a park and fails for an unknown thread", async () => {
    const f = await idle();
    expect(await f.c.handlers["thread.park"]({ threadId: "t1" }, { id: "r" })).toEqual({ status: "done" });
    expect((await f.c.handlers["thread.park"]({ threadId: "nope" }, { id: "r" })).status).toBe("failed");
  });
  it("thread.close for an unknown thread still closes its pane id and is done", async () => {
    const f = fake();
    expect(await f.c.handlers["thread.close"]({ threadId: "t9" }, { id: "r" })).toEqual({ status: "done" });
    expect(f.calls.closed).toEqual(["thread-t9"]);
  });
});

describe("re-attach at hello", () => {
  it("re-attaches a thread whose fork is in the session and opens its pane unfocused", async () => {
    const f = fake();
    await f.c.reattach([ref]);
    expect(t(f)).toMatchObject({ id: "t1", agentId: "a1", status: "idle", topic: "Pick a cache" });
    expect(f.calls.opened).toEqual([{ paneId: "thread-t1", title: "Thread: Pick a cache", focus: false }]);
    await f.c.reattach([ref]);
    expect(f.c.threads()).toHaveLength(1);
  });
  it("a known thread with a new agentId replaces the stale fork", async () => {
    const f = await opened();
    f.setAgents(["a2"]);
    await f.c.reattach([{ ...ref, agentId: "a2" }]);
    expect(f.c.threads()).toHaveLength(1);
    expect(f.c.byAgent("a1")).toBeUndefined();
    expect(f.c.byAgent("a2")?.id).toBe("t1");
  });
  it("reports a thread whose fork is gone as lost", async () => {
    const f = fake();
    f.setAgents([]);
    await f.c.reattach([ref]);
    expect(f.c.threads()).toEqual([]);
    expect(f.calls.posted).toEqual([{ kind: "thread.lost", threadId: "t1", agentId: "a1", reason: expect.stringContaining("not running") }]);
  });
  it("a re-attached thread asks again after an earlier close of the same id", async () => {
    const f = await opened();
    await f.c.handlers["thread.close"]({ threadId: "t1" }, { id: "r" });
    await f.c.reattach([ref]);
    const v = f.c.check({ agentId: "a1", tool: "Bash", input: { command: "ls" } }, { decision: "ask" });
    await settle();
    expect(t(f).asks).toHaveLength(1);
    f.c.answer("t1", t(f).asks[0]!.id, "once");
    expect((await v).decision).toBe("allow");
  });
});

describe("pane controls", () => {
  it("the park button notes a refusal in the pane instead of throwing", async () => {
    const f = await opened();
    await f.c.parkFromPane("t1");
    expect(t(f).log.at(-1)?.text).toMatch(/Cannot park: the thread is starting/);
  });
  it("every change asks for a redraw", async () => {
    const f = await opened();
    const n = f.calls.redraws;
    f.c.setDraft("t1", "x");
    await f.c.turnComplete("a1", "hi", "answer");
    expect(f.calls.redraws).toBeGreaterThan(n);
  });
});

describe("fitLog", () => {
  const turn = (text: string) => ({ who: "fork" as const, text });
  it("keeps the newest turns that fit", () => {
    const log = [turn("a"), turn("b"), turn("c")];
    expect(fitLog(log, 2, 40)).toEqual({ shown: [turn("b"), turn("c")], hidden: 1 });
    expect(fitLog(log, 10, 40)).toEqual({ shown: log, hidden: 0 });
  });
  it("counts wrapped and multi-line turns, and always shows the newest", () => {
    const long = turn("x".repeat(100));
    expect(fitLog([turn("a"), long], 3, 40).shown).toEqual([long]);
    expect(fitLog([turn("a"), turn("1\n2\n3")], 3, 40).shown).toEqual([turn("1\n2\n3")]);
    expect(fitLog([turn("a"), long], 1, 40).shown).toEqual([long]);
  });
});

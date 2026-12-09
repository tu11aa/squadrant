import { describe, expect, it } from "vitest";
import {
  addAsk, addGrant, addThread, describeAction, grantKey, makeAskDecider, makeThreadCloseHandler, makeThreadOpenHandler,
  makeThreadParkHandler, mergeDecision, parseForkRecord, resolveAsk, say, setStatus, takeAction,
} from "../../plugin/hooks/threads.ts";
import { parseDecisionRecord } from "../../packages/core/src/threads.ts";

const base = { id: "t1", topic: "T", agentId: "a1", paneId: "thread-t1" };

describe("thread state helpers", () => {
  it("reduces immutably", () => {
    let l = addThread([], base);
    l = say(l, "t1", { who: "you", text: "hi" });
    l = setStatus(l, "t1", "thinking", "Read x");
    l = takeAction(takeAction(l, "t1", "a"), "t1", "a");
    l = addAsk(l, "t1", { id: "k", tool: "Bash", summary: "s", key: "Bash:ls" });
    l = addGrant(addGrant(l, "t1", "g"), "t1", "g");
    expect(l[0]).toMatchObject({ status: "thinking", activity: "Read x", actions: ["a"], grants: ["g"] });
    expect(l[0]!.log).toHaveLength(1);
    expect(resolveAsk(l, "t1", "k")[0]!.asks).toEqual([]);
    expect(setStatus(l, "other", "idle")).toEqual(l);
  });
});

describe("grantKey", () => {
  it("keys simple Bash by argv0 argv1", () => {
    expect(grantKey("Bash", { command: "git status -s" })).toBe("Bash:git status");
  });
  it("keys everything but subcommand CLIs by the exact command", () => {
    for (const c of ["ls", "bash -c x", "sh script.sh", "node x.js", "python a.py", "env git push", "sudo ls", "xargs rm", "git -c x=y push", "git --no-pager log", "FOO=1 git status", "git", ""]) {
      expect(grantKey("Bash", { command: c })).toBe("Bash=" + c);
    }
    expect(grantKey("Bash", {})).toBe("Bash=");
    expect(grantKey("Bash", { command: "npm test" })).toBe("Bash:npm test");
  });
  it("keys compound Bash by the exact command", () => {
    for (const c of ["git status; rm -rf x", "git status && x", "git status | wc", "git status > f", "git status `x`", "git status $(x)", "git status\nrm x"]) {
      expect(grantKey("Bash", { command: c })).toBe("Bash=" + c);
    }
  });
  it("keys file tools by path and others by name", () => {
    expect(grantKey("Edit", { file_path: "/a/b" })).toBe("Edit=/a/b");
    expect(grantKey("WebFetch", { url: "x" })).toBe("WebFetch");
  });
});

describe("describeAction", () => {
  it("describes crew mutations and ignores reads", () => {
    expect(describeAction("Bash", { command: "squadrant crew send proj alpha \"do it\"" })).toBe('alpha\tsquadrant crew send proj alpha "do it"');
    expect(describeAction("Bash", { command: "squadrant crew spawn proj task --name beta" })?.startsWith("beta\t")).toBe(true);
    expect(describeAction("Bash", { command: "squadrant crew list proj" })).toBeUndefined();
    expect(describeAction("Bash", { command: "ls" })).toBeUndefined();
    expect(describeAction("Read", { file_path: "/x" })).toBeUndefined();
  });
  it("describes mcp, file and SendMessage calls", () => {
    expect(describeAction("mcp__squadrant__crew_spawn", { name: "c" })).toBe("c\tcrew_spawn");
    expect(describeAction("mcp__squadrant__crew_list", {})).toBeUndefined();
    expect(describeAction("mcp__squadrant__crew_budget", { name: "c" })).toBe("c\tcrew_budget");
    expect(describeAction("Write", { file_path: "/a" })).toBe("thread\tWrite /a");
    expect(describeAction("SendMessage", { to: "x" })).toBe("thread\tSendMessage to x");
  });
});

describe("decision record", () => {
  it("parses a record inside prose and a fence", () => {
    const r = parseForkRecord('Here:\n```json\n{"question":"Q","decision":"D","reasons":["r",3],"actions":[{"crew":"c","action":"go"},{"nope":1}]}\n```');
    expect(r).toEqual({ question: "Q", decision: "D", reasons: ["r"], rejected: [], actions: [{ crew: "c", action: "go" }] });
    expect(parseForkRecord("no json")).toBeUndefined();
    expect(parseForkRecord("{broken")).toBeUndefined();
  });
  it("merges into a record parseDecisionRecord accepts, de-duplicating actions", () => {
    const rec = parseForkRecord('{"question":"Q","decision":"D","actions":[{"crew":"c","action":"go"}]}');
    const out = parseDecisionRecord(mergeDecision(rec, "T", ["c\tgo", "thread\tWrite /a", "thread\tWrite /a"]), "now");
    expect(out.actions).toEqual([{ crew: "c", action: "go" }, { crew: "thread", action: "Write /a" }]);
    expect(out.decision).toBe("D");
  });
  it("falls back to not decided for a missing or unparsed record", () => {
    const out = parseDecisionRecord(mergeDecision(undefined, "the topic", []), "now");
    expect(out).toMatchObject({ question: "the topic", decision: "not decided: the topic" });
    const half = parseDecisionRecord(mergeDecision(parseForkRecord('{"question":"Q"}'), "t", []), "now");
    expect(half.decision).toBe("not decided: t");
  });
});

describe("makeAskDecider", () => {
  const e = { threadId: "t1", tool: "Bash", input: { command: "git push" } };
  it("presents then stores a thread grant that matches only the same key and thread", async () => {
    let shown = 0;
    const a = makeAskDecider({ present: async () => (shown++, "thread") });
    expect(await a.decide(e)).toEqual({ decision: "allow" });
    expect(await a.decide(e)).toEqual({ decision: "allow" });
    expect(shown).toBe(1);
    await a.decide({ ...e, input: { command: "git commit" } });
    await a.decide({ ...e, threadId: "t2" });
    expect(shown).toBe(3);
  });
  it("never lets a compound command match a prefix grant", async () => {
    let shown = 0;
    const a = makeAskDecider({ present: async () => (shown++, "thread") });
    await a.decide(e);
    await a.decide({ ...e, input: { command: "git push; rm -rf /" } });
    expect(shown).toBe(2);
  });
  it("once does not store a grant", async () => {
    let shown = 0;
    const a = makeAskDecider({ present: async () => (shown++, "once") });
    await a.decide(e);
    await a.decide(e);
    expect(shown).toBe(2);
  });
  it("judge allow/deny pass through; other verdicts fall to present", async () => {
    const present = async () => "deny" as const;
    expect(await makeAskDecider({ judge: async () => ({ decision: "allow" }), present }).decide(e)).toEqual({ decision: "allow" });
    expect(await makeAskDecider({ judge: async () => ({ decision: "deny", reason: "no" }), present }).decide(e)).toEqual({ decision: "deny", reason: "no" });
    expect(await makeAskDecider({ judge: async () => ({ decision: "ask" }), present: async () => "once" }).decide(e)).toEqual({ decision: "allow" });
  });
  it("an abandoned call ends its ask as a deny and withdraws the card", async () => {
    const withdrawn: string[] = [];
    const a = makeAskDecider({ present: () => new Promise(() => {}), withdraw: (k) => void withdrawn.push(k.id) });
    const ac = new AbortController();
    const v = a.decide({ ...e, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 0));
    ac.abort();
    expect(await v).toEqual({ decision: "deny" });
    expect(withdrawn).toHaveLength(1);
    ac.abort();
    expect(await a.decide({ ...e, signal: ac.signal })).toEqual({ decision: "deny" });
  });
  it("cancelAsks withdraws the thread's pending cards", async () => {
    const withdrawn: string[] = [];
    const a = makeAskDecider({ present: () => new Promise(() => {}), withdraw: (k) => void withdrawn.push(k.threadId) });
    const v = a.decide(e);
    await new Promise((r) => setTimeout(r, 0));
    a.cancelAsks("t1");
    expect(await v).toEqual({ decision: "deny" });
    expect(withdrawn).toEqual(["t1"]);
  });
  it("carries Claude Code's reason to the card", async () => {
    const cards: Array<{ reason?: string }> = [];
    await makeAskDecider({ present: async (k) => (cards.push(k), "once") }).decide({ ...e, reason: "Bash needs approval" });
    expect(cards[0]!.reason).toBe("Bash needs approval");
  });
  it("isGranted is true only for a stored grant of an open thread", async () => {
    const a = makeAskDecider({ present: async () => "thread" });
    expect(a.isGranted(e)).toBe(false);
    await a.decide(e);
    expect(a.isGranted(e)).toBe(true);
    expect(a.isGranted({ ...e, threadId: "t2" })).toBe(false);
    a.cancelAsks("t1");
    a.reopen("t1");
    expect(a.isGranted(e)).toBe(false);
  });
  it("denies with a reason when the operator gives one", async () => {
    expect(await makeAskDecider({ present: async () => ({ deny: "use X" }) }).decide(e)).toEqual({ decision: "deny", reason: "use X" });
  });
  it("denies when present or judge throws", async () => {
    expect((await makeAskDecider({ present: async () => { throw new Error("x"); } }).decide(e)).decision).toBe("deny");
    expect((await makeAskDecider({ judge: async () => { throw new Error("x"); }, present: async () => "once" }).decide(e)).decision).toBe("deny");
  });
  it("shows what will run on the ask card", async () => {
    const seen: string[] = [];
    const a = makeAskDecider({ present: async (k) => (seen.push(k.summary), "once") });
    await a.decide({ threadId: "t", tool: "Bash", input: { command: "git   push\n origin main" } });
    await a.decide({ threadId: "t", tool: "WebFetch", input: { url: "https://x.test/a" } });
    await a.decide({ threadId: "t", tool: "Edit", input: { file_path: "/a/b.ts" } });
    await a.decide({ threadId: "t", tool: "Foo", input: { q: 1 } });
    await a.decide({ threadId: "t", tool: "Bash", input: { command: "x".repeat(500) } });
    expect(seen.slice(0, 4)).toEqual(["git push origin main", "WebFetch https://x.test/a", "Edit /a/b.ts", 'Foo {"q":1}']);
    expect(seen[4]!.length).toBeLessThanOrEqual(300);
  });
  it("denies at once for a cancelled thread until reopened, and cancelAsks drops grants", async () => {
    let shown = 0;
    const a = makeAskDecider({ present: async () => (shown++, "thread") });
    await a.decide(e);
    a.cancelAsks("t1");
    expect(await a.decide(e)).toEqual({ decision: "deny" });
    expect(shown).toBe(1);
    a.reopen("t1");
    expect(await a.decide(e)).toEqual({ decision: "allow" });
    expect(shown).toBe(2);
  });
  it("cancelAsks resolves pending asks as deny and drops grants", async () => {
    const a = makeAskDecider({ present: () => new Promise(() => {}) });
    const p = a.decide(e);
    a.cancelAsks("t1");
    expect(await p).toEqual({ decision: "deny" });
  });
});

describe("verb handlers", () => {
  const args = { threadId: "t1", topic: "T", prompt: "P" };
  it("open: done with placed", async () => {
    const added: unknown[] = [];
    const h = makeThreadOpenHandler({ spawn: async () => ({ agentId: "a1", sessionId: "s1" }), openPane: async () => true, add: (x) => added.push(x) });
    expect(await h(args, { id: "r" })).toEqual({ status: "done", detail: { agentId: "a1", sessionId: "s1", placed: true } });
    expect(added).toEqual([{ threadId: "t1", topic: "T", agentId: "a1", paneId: "thread-t1" }]);
  });
  it("open: pane failure after spawn is still done", async () => {
    for (const openPane of [async () => false, async () => { throw new Error("x"); }]) {
      const h = makeThreadOpenHandler({ spawn: async () => ({ agentId: "a1" }), openPane, add: () => {} });
      expect((await h(args, { id: "r" })).detail).toMatchObject({ placed: false });
    }
  });
  it("open: refused or thrown spawn fails without adding", async () => {
    const added: unknown[] = [];
    const add = (x: unknown) => added.push(x);
    const denied = makeThreadOpenHandler({ spawn: async () => ({ deny: "no fork" }), openPane: async () => true, add });
    expect(await denied(args, { id: "r" })).toEqual({ status: "failed", reason: "fork refused: no fork" });
    const thrown = makeThreadOpenHandler({ spawn: async () => { throw new Error("boom"); }, openPane: async () => true, add });
    expect(await thrown(args, { id: "r" })).toEqual({ status: "failed", reason: "boom" });
    expect((await denied({ topic: "T" }, { id: "r" })).status).toBe("failed");
    expect(added).toEqual([]);
  });
  it("park and close", async () => {
    const calls: string[] = [];
    const park = makeThreadParkHandler({ startPark: async (id) => void calls.push("p" + id) });
    const close = makeThreadCloseHandler({ close: async (id) => void calls.push("c" + id) });
    expect(await park({ threadId: "t1" })).toEqual({ status: "done" });
    expect(await close({ threadId: "t1" })).toEqual({ status: "done" });
    expect((await park({})).status).toBe("failed");
    expect(await makeThreadCloseHandler({ close: async () => { throw new Error("x"); } })({ threadId: "t" })).toEqual({ status: "failed", reason: "x" });
    expect(calls).toEqual(["pt1", "ct1"]);
  });
});

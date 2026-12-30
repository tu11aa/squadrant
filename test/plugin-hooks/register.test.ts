import { describe, expect, it } from "vitest";
import { register } from "../../plugin/hooks/register.ts";

/** A fake Claude Code host: enough of `$` for session.start to say hello and start the reporter. */
function host(eventStatus: () => number, opts: { env?: Record<string, string>; hello?: object; agents?: string[]; requests?: object[]; tool?: object | Error } = {}) {
  const handlers: Record<string, (...a: any[]) => Promise<unknown>> = {};
  const catches: Record<string, (...a: any[]) => unknown> = {};
  const ticks: Array<() => Promise<void>> = [];
  const fetches: Array<{ path: string; body: any }> = [];
  const opened: any[] = [];
  const toolCalls: any[] = [];
  const closed: Array<{ id: string; value?: unknown }> = [];
  const waits = new Map<string, (r: object) => void>();
  const env: Record<string, string> = opts.env ?? { SQUADRANT_CREW_TASK_ID: "t1", SQUADRANT_CREW_PROJECT: "p", HOME: "/h" };
  const $ = {
    agent: { list: async () => (opts.agents ?? []).map((id) => ({ id })) },
    ui: {
      // A wait resolves on the pane's close, with the value it carried.
      open: async (a: { id: string; wait?: true }) => (opened.push(a), a.wait ? new Promise((r) => waits.set(a.id, r)) : { isPlaced: true }),
      close: async (a: { id: string; value?: unknown }) => {
        closed.push(a);
        waits.get(a.id)?.({ isPlaced: true, value: a.value });
        waits.delete(a.id);
      },
      invalidate: () => {},
    },
    tool: { call: async (a: object) => (toolCalls.push(a), { text: "stopped" }) },
    state: { get: async () => ({ value: "default", version: 1 }) },
    env: { get: async (k: string) => env[k] ?? null },
    session: { id: async () => "sess-1", cwd: async () => "/w", version: async () => ({ version: "2.1" }), compact: async () => ({}) },
    http: {
      fetch: async (url: string, init: { body?: string }) => {
        const path = url.replace("http://squadrant", "");
        fetches.push({ path, body: init.body ? JSON.parse(init.body) : undefined });
        if (path === "/v1/hello") return { status: 200, text: JSON.stringify(opts.hello ?? { session: "S" }) };
        if (path.startsWith("/v1/next")) {
          const r = opts.requests?.shift();
          return r ? { status: 200, text: JSON.stringify(r) } : new Promise(() => {}); // then the long poll never answers
        }
        if (path.startsWith("/v1/ack")) return { status: 200, text: JSON.stringify({ ok: true }) };
        if (path.startsWith("/v1/tool")) { if (opts.tool instanceof Error) throw opts.tool; return { status: 200, text: JSON.stringify(opts.tool ?? { ok: true }) }; }
        if (path.startsWith("/v1/event")) return { status: eventStatus(), text: "" };
        return { status: 200, text: "{}" };
      },
    },
    clock: {
      every: (_ms: number, fn: () => Promise<void>) => (ticks.push(fn), { cancel() {} }),
      after: () => ({ cancel() {} }),
      sleep: () => new Promise(() => {}), // time stands still
    },
    prompt: { read: async () => ({ text: "" }), submit: async () => ({}) },
  };
  // Keyed by event name, plus the component for ui.render; .catch handlers are kept beside them.
  register(((name: string, a: any, b?: any) => {
    const key = b && a.component ? name + ":" + a.component : name;
    // Hooks of one event run in the order they were registered, each one's next the one after it; a matcher on agentId
    // or on tools lets the others by.
    const matches = (e: any) => !b || a.component || ((!a.agentId || (e.agentId !== undefined && a.agentId.test(e.agentId))) && (!a.tool || a.tool.includes(e.tool)));
    const mine = b ?? a, outer = handlers[key];
    const one = ($: any, e: any, next: any) => (matches(e) ? mine($, e, next) : next(e));
    handlers[key] = outer ? ($: any, e: any, next: any) => outer($, e, Object.assign((x: any) => one($, x, next), { signal: next.signal })) : one;
    return { catch: (fn: any) => void (catches[key] = fn) };
  }) as any);
  const fire = (name: string, e: object, next: (x: any) => unknown = async (x: unknown) => x) => handlers[name]($, e, next);
  const fail = (name: string, e: object, called: boolean) => catches[name]!($, e, Object.assign(async (x: unknown) => ({ passed: x }), { called }));
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  const events = () => fetches.filter((f) => f.path.startsWith("/v1/event")).map((f) => f.body);
  /** A close of an ask pane carrying the card's answer, as a press in thread-pane.tsx makes it. */
  const closeAsk = (id: string, value: unknown) => $.ui.close({ id, value });
  const breakPrompt = (e: Error) => { $.prompt.read = async () => { throw e; }; };
  const toolPosts = () => fetches.filter((f) => f.path.startsWith("/v1/tool")).map((f) => f.body);
  return { $, toolPosts, breakPrompt, fire, fail, ticks, settle, events, opened, closed, toolCalls, closeAsk };
}

describe("register: state reporter wiring (I2)", () => {
  it("a 200 event counts as posted; the tick does not re-post it", async () => {
    const h = host(() => 200);
    await h.fire("session.start", {});
    await h.settle();
    await h.ticks[0](); await h.settle();
    expect(h.events()).toEqual([{ kind: "input", state: "empty" }]);
  });
  it("a 404 event is not counted: the next tick posts it again", async () => {
    let n = 0;
    const h = host(() => (n++ === 0 ? 404 : 200));
    await h.fire("session.start", {});
    await h.settle();
    await h.ticks[0](); await h.settle();
    await h.ticks[0](); await h.settle();
    expect(h.events()).toEqual([{ kind: "input", state: "empty" }, { kind: "input", state: "empty" }]);
  });
  it("after session.end the reporter is retired: session.state posts nothing", async () => {
    const h = host(() => 200);
    await h.fire("session.start", {});
    await h.settle();
    await h.fire("session.end", { reason: "exit" });
    await h.fire("session.state", { status: "idle" });
    await h.ticks[0](); await h.settle();
    expect(h.events()).toEqual([{ kind: "input", state: "empty" }]);
  });
});

describe("register: what fails in the module reaches the daemon", () => {
  it("a hook that fails is posted, three times at most, and never reaches the session", async () => {
    const h = host(() => 200);
    await h.fire("session.start", {});
    await h.settle();
    h.breakPrompt(new TypeError("read is not a function"));
    for (let i = 0; i < 5; i++) { await h.ticks[0](); await h.settle(); }
    const faults = h.events().filter((e) => e.kind === "fault");
    expect(faults).toHaveLength(3);
    expect(faults[0]).toMatchObject({ what: "the input box could not be read", error: { name: "TypeError", message: "read is not a function" } });
  });
});

describe("register: background sessions", () => {
  it("starts nothing when CLAUDE_CODE_SESSION_KIND is bg", async () => {
    const h = host(() => 200, { env: { SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:p", HOME: "/h", CLAUDE_CODE_SESSION_KIND: "bg" } });
    await h.fire("session.start", {});
    await h.settle();
    expect(h.ticks).toHaveLength(0);
    expect(h.events()).toEqual([]);
  });
});

describe("register: pane threads (#1196)", () => {
  const captain = { SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:p", HOME: "/h" };
  const hello = { session: "S", threads: [{ threadId: "t1", agentId: "a1", topic: "T" }] };
  async function attached() {
    const h = host(() => 200, { env: captain, hello, agents: ["a1"] });
    await h.fire("session.start", {});
    await h.settle();
    return h;
  }
  it("the captain hello re-attaches the daemon's open pane thread", async () => {
    const h = await attached();
    expect(h.opened).toEqual([{ id: "thread-t1", title: "Thread: T" }]);
  });
  it("a failing tool.check hook denies a pane thread's call and passes any other", async () => {
    const h = await attached();
    expect(h.fail("tool.check", { agentId: "a1", tool: "Bash", input: {} }, true)).toMatchObject({ decision: "deny" });
    expect(await h.fail("tool.check", { agentId: "zz", tool: "Bash", input: {} }, false)).toMatchObject({ passed: expect.anything() });
    expect(await h.fail("tool.check", { tool: "Bash", input: {} }, false)).toMatchObject({ passed: expect.anything() });
  });
  it("a failing tool.judge hook denies a pane thread's call", async () => {
    const h = await attached();
    expect(h.fail("tool.judge", { agentId: "a1", tool: "Bash", input: {} }, true)).toMatchObject({ decision: "deny" });
  });
  it("a tool.call hook that fails before the call denies a pane thread's call; after the call it passes the result on", async () => {
    const h = await attached();
    expect(h.fail("tool.call", { agentId: "a1", tool: "Bash", command: "ls" }, false)).toMatchObject({ deny: expect.any(String) });
    expect(await h.fail("tool.call", { agentId: "a1", tool: "Bash", command: "ls" }, true)).toMatchObject({ passed: expect.anything() });
    expect(await h.fail("tool.call", { agentId: "zz", tool: "Bash", command: "ls" }, false)).toMatchObject({ passed: expect.anything() });
  });
  it("Claude Code's deny for a pane thread call stands; other agents' calls pass untouched", async () => {
    const h = await attached();
    expect(await h.fire("tool.check", { agentId: "a1", tool: "Bash", input: {} }, async () => ({ decision: "deny", reason: "managed" }))).toEqual({ decision: "deny", reason: "managed" });
    expect(await h.fire("tool.check", { agentId: "zz", tool: "Bash", input: {} }, async () => ({ decision: "ask" }))).toEqual({ decision: "ask" });
  });
  it("the hooks that decide hear only subagent calls; those that only report hear named built-in tools, and never have a .catch", async () => {
    const seen: Record<string, Array<{ matcher: any; hasCatch: boolean }>> = {};
    register(((name: string, a: any, b?: any) => {
      const r = { matcher: b ? a : undefined, hasCatch: false };
      (seen[name] ??= []).push(r);
      return { catch() { r.hasCatch = true; } };
    }) as any);
    for (const n of ["tool.check", "tool.judge", "tool.call"]) {
      const [decides, ...reports] = seen[n];
      expect(decides.hasCatch).toBe(true);
      expect(decides.matcher.agentId.test("a1")).toBe(true);
      expect(Object.keys(decides.matcher)).toEqual(["agentId"]);
      // The engine asks the .catch of an outer hook when one beneath failed: its next(e) would drop that one's refusal.
      expect(reports.map((r) => r.hasCatch)).toEqual(n === "tool.judge" ? [] : [false]);
    }
    expect(Object.keys(seen["tool.call"][1].matcher)).toEqual(["tool"]);
  });
  it("an ask whose call the engine abandons is denied and its card taken down", async () => {
    const h = await attached();
    const ac = new AbortController();
    const next = Object.assign(async () => ({ decision: "ask" }), { signal: ac.signal });
    const v = h.fire("tool.check", { agentId: "a1", tool: "Bash", input: { command: "git push" } }, next as any);
    await h.settle();
    ac.abort();
    expect(await v).toMatchObject({ decision: "deny" });
  });
  it("an ask waits on an ask pane opened through the asking hook's own $, and the card's answer ends it", async () => {
    const h = await attached();
    const v = h.fire("tool.check", { agentId: "a1", tool: "Bash", input: { command: "git push" } }, async () => ({ decision: "ask" }));
    await h.settle();
    const askOpen = h.opened.find((o) => o.wait === true);
    expect(askOpen).toMatchObject({ id: expect.stringMatching(/^ask-/), wait: true });
    // The card's press (thread-pane.tsx) closes the ask pane with the answer.
    await h.closeAsk(askOpen.id, "once");
    expect(await v).toEqual({ decision: "allow" });
  });
  it("closing a thread stops its fork; its later report is consumed and its calls denied", async () => {
    const h = host(() => 200, { env: captain, hello, agents: ["a1"], requests: [{ id: "r1", verb: "thread.close", args: { threadId: "t1" } }] });
    await h.fire("session.start", {});
    await h.settle();
    await h.settle();
    expect(h.toolCalls).toEqual([{ tool: "TaskStop", task_id: "a1" }]);
    expect(await h.fire("agent.report", { agentId: "a1", text: "late" }, async () => ({ text: "late" }))).toMatchObject({ consumed: expect.any(String) });
    expect(await h.fire("tool.check", { agentId: "a1", tool: "Bash", input: {} }, async () => ({ decision: "allow" }))).toMatchObject({ decision: "deny" });
    expect(await h.fire("tool.judge", { agentId: "a1", tool: "Bash", input: {} }, async () => ({ decision: "allow" }))).toMatchObject({ decision: "deny" });
    let ran = false;
    expect(await h.fire("tool.call", { agentId: "a1", tool: "Bash", command: "ls" }, async () => ((ran = true), { text: "x" }))).toMatchObject({ deny: expect.any(String) });
    expect(ran).toBe(false);
  });
  it("a pane thread's report is consumed; others go on", async () => {
    const h = await attached();
    expect(await h.fire("agent.report", { agentId: "a1", text: "x" }, async () => ({ text: "x" }))).toMatchObject({ consumed: expect.any(String) });
    expect(await h.fire("agent.report", { agentId: "zz", text: "x" }, async () => ({ text: "x" }))).toEqual({ text: "x" });
  });
  it("a crew session has no pane threads: its hooks pass everything on", async () => {
    const h = host(() => 200);
    await h.fire("session.start", {});
    await h.settle();
    expect(await h.fire("agent.report", { agentId: "a1", text: "x" }, async () => ({ text: "x" }))).toEqual({ text: "x" });
  });
});
describe("register: tool signals (t104)", () => {
  const read = { tool: "Read", file_path: "/w/a.ts" };
  const answer = (r: object) => Object.assign(async () => r, { signal: new AbortController().signal, called: true });
  const started = async (tool?: object | Error) => {
    const h = host(() => 200, { tool });
    await h.fire("session.start", {});
    await h.settle();
    return h;
  };

  it("the start and the end of a Read are told, and its rules go with the result", async () => {
    const h = await started({ ok: true, context: "RULES" });
    const verdict = { decision: "ask" };
    expect(await h.fire("tool.check", { tool: "Read", tool_use_id: "u", input: {} }, answer(verdict))).toBe(verdict);
    expect(await h.fire("tool.call", read, answer({ ref: 1, result: "text", context: ["x"] }))).toEqual({ ref: 1, result: "text", context: ["x", "RULES"] });
    expect(h.toolPosts()).toEqual([
      { phase: "start", tool: "Read", at: expect.any(Number), sessionId: "sess-1" },
      { phase: "end", tool: "Read", file: "/w/a.ts", sessionId: "sess-1", cwd: "/w" }]);
  });
  it("a failed call is told as failed; a refused or interrupted one, and a mere question for a verdict, not at all", async () => {
    const h = await started();
    await h.fire("tool.call", read, answer({ result: "no such file", isError: true }));
    await h.fire("tool.call", read, answer({ deny: "no" }));
    const stop = new AbortController(); stop.abort();
    await h.fire("tool.call", read, Object.assign(async () => ({ result: "cut", isError: true }), { signal: stop.signal }));
    await h.fire("tool.check", { tool: "Read", input: {} }, answer({ decision: "allow" }));
    await h.settle();
    expect(h.toolPosts()).toEqual([{ phase: "end", tool: "Read", failed: true, sessionId: "sess-1" }]);
  });
  it("a daemon that is gone leaves the result as it is", async () => {
    const h = await started(new Error("ECONNREFUSED"));
    const ran = { ref: 1, result: "text" };
    expect(await h.fire("tool.call", read, answer(ran))).toBe(ran);
  });
  it("rules that take too long go with the next Read", async () => {
    const h = await started({ ok: true, context: "RULES" });
    h.$.clock.sleep = async () => {};
    expect(await h.fire("tool.call", read, answer({ result: "one" }))).toEqual({ result: "one" });
    await h.settle();
    expect(await h.fire("tool.call", read, answer({ result: "two" }))).toMatchObject({ result: "two", context: ["RULES"] });
  });
  it("a hook that fails tells the daemon to use the hook processes, and the result stands", async () => {
    const h = await started();
    h.$.clock.sleep = () => { throw new TypeError("sleep is not a function"); };
    const ran = { ref: 1, result: "text" };
    expect(await h.fire("tool.call", read, answer(ran))).toBe(ran);
    await h.fire("tool.call", read, answer(ran));
    await h.settle();
    expect(h.toolPosts().map((b) => b.phase)).toEqual(["end", "broken"]);
    expect(h.events().filter((e) => e.kind === "fault")).toHaveLength(1);
  });
});

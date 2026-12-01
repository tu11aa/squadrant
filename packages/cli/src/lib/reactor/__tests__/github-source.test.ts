import { describe, it, expect } from "vitest";
import { diffPrs, createGithubSource, rateLimitResetOf, REACTOR_CONCURRENCY, type GhApi, type PrSnapshot, type GithubState } from "../sources/github.js";

const pr = (over: Partial<PrSnapshot> = {}): PrSnapshot => ({ number: 7, title: "t", url: "u7", mergeable: "MERGEABLE", comments: {}, ...over });
const cm = (author: string, body = "hi") => ({ author, kind: "comment" as const, body, url: "c" });
const T = "acme/core";
const diff = (prev: Parameters<typeof diffPrs>[1], open: PrSnapshot[], finals: Parameters<typeof diffPrs>[3], me?: string) => diffPrs(T, prev, open, finals, me);
const lines = (r: { events: { summary: string }[] }) => r.events.map((e) => e.summary);

describe("diffPrs", () => {
  const prev = { initializedAt: "x", prs: { "7": { title: "t", url: "u7", mergeable: "MERGEABLE", seenComments: ["a"] } } };
  it("reports only comments not in the baseline, skipping my own", () => {
    const r = diff(prev, [pr({ comments: { a: cm("bob"), b: cm("bob", "fix this"), c: cm("me") } })], {}, "me");
    expect(lines(r)).toHaveLength(1);
    expect(lines(r)[0]).toMatch(/#7.*@bob.*fix this/);
    expect(r.next.prs["7"].seenComments.sort()).toEqual(["a", "b", "c"]);
  });
  it("reports a conflict once, ignores UNKNOWN", () => {
    expect(diff(prev, [pr({ mergeable: "UNKNOWN" })], {}).events).toHaveLength(0);
    const r = diff(prev, [pr({ mergeable: "CONFLICTING" })], {});
    expect(lines(r)[0]).toMatch(/CONFLICTS/);
    expect(diff(r.next, [pr({ mergeable: "CONFLICTING" })], {}).events).toHaveLength(0);
  });
  it("reports a conflict only on a known MERGEABLE -> CONFLICTING transition", () => {
    const unknown = { initializedAt: "x", prs: { "7": { title: "t", url: "u7", mergeable: "UNKNOWN", seenComments: [] as string[] } } };
    const a = diff(unknown, [pr({ mergeable: "CONFLICTING" })], {});
    expect(a.events).toHaveLength(0);
    expect(a.next.prs["7"].mergeable).toBe("CONFLICTING");
    expect(diff(prev, [pr({ mergeable: "CONFLICTING" })], {}).events).toHaveLength(1);
    const adopted = diff({ initializedAt: "x", prs: {} }, [pr({ mergeable: "UNKNOWN" })], {});
    expect(adopted.next.prs["7"].mergeable).toBe("UNKNOWN");
    expect(diff(adopted.next, [pr({ mergeable: "CONFLICTING" })], {}).events).toHaveLength(0);
  });
  it("reports merged and drops the PR; keeps tracking when state is unknown", () => {
    const r = diff(prev, [], { "7": { state: "MERGED", by: "tu", base: "develop" } });
    expect(lines(r)[0]).toMatch(/MERGED into develop by tu/);
    expect(r.next.prs["7"]).toBeUndefined();
    expect(diff(prev, [], {}).next.prs["7"]).toBeDefined();
  });
});

describe("diffPrs review lines", () => {
  const prev = { initializedAt: "x", prs: { "7": { title: "t", url: "u7", mergeable: "MERGEABLE", seenComments: [] as string[] } } };
  const review = (state: string, body = "") => ({ author: "bob", kind: "review" as const, body, url: "r", state });
  const inline = { author: "bob", kind: "inline" as const, body: "rename this", url: "i" };
  it("drops the empty COMMENTED review when the PR has inline comments", () => {
    const r = diff(prev, [pr({ comments: { r1: review("COMMENTED"), "inline:1": inline } })], {});
    expect(r.events).toHaveLength(1);
    expect(lines(r)[0]).toMatch(/inline review comment/);
    expect(r.next.prs["7"].seenComments.sort()).toEqual(["inline:1", "r1"]);
  });
  it("keeps APPROVED, CHANGES_REQUESTED, bodied reviews, and a bare COMMENTED review without inline comments", () => {
    const r = diff(prev, [pr({ comments: { a: review("APPROVED"), b: review("CHANGES_REQUESTED"), c: review("COMMENTED", "see notes"), "inline:1": inline } })], {});
    expect(r.events).toHaveLength(4);
    expect(diff(prev, [pr({ comments: { d: review("COMMENTED") } })], {}).events).toHaveLength(1);
  });
});

describe("diffPrs event ids", () => {
  const prev = { initializedAt: "x", prs: { "7": { title: "t", url: "u7", mergeable: "MERGEABLE", seenComments: [] as string[] } } };
  it("builds stable ids, kinds, subject and url", () => {
    const c = diff(prev, [pr({ comments: { b: cm("bob") } })], {});
    expect(c.events[0]).toMatchObject({ id: "gh:acme/core#7:comment:b", topic: T, kind: "comment", subject: "PR #7", url: "c" });
    const m = diff(prev, [], { "7": { state: "MERGED" } });
    expect(m.events[0]).toMatchObject({ id: "gh:acme/core#7:merged", kind: "merged", subject: "PR #7", url: "u7" });
    const mt = diff(prev, [], { "7": { state: "MERGED", at: "2026-12-01T01:00:00Z" } });
    expect(mt.events[0].id).toBe("gh:acme/core#7:merged:2026-12-01T01:00:00Z");
    const x = diff(prev, [], { "7": { state: "CLOSED" } });
    expect(x.events[0]).toMatchObject({ id: "gh:acme/core#7:closed", kind: "closed" });
    const xt = diff(prev, [], { "7": { state: "CLOSED", at: "2026-12-02T01:00:00Z" } });
    expect(xt.events[0].id).toBe("gh:acme/core#7:closed:2026-12-02T01:00:00Z");
  });
  it("counts conflicts per PR and is stable across re-polls", () => {
    const a = diff(prev, [pr({ mergeable: "CONFLICTING" })], {});
    expect(a.events[0]).toMatchObject({ id: "gh:acme/core#7:conflict:1", kind: "conflict" });
    expect(a.next.prs["7"].conflicts).toBe(1);
    const b = diff(a.next, [pr({ mergeable: "MERGEABLE" })], {});
    expect(b.events).toHaveLength(0);
    const c = diff(b.next, [pr({ mergeable: "CONFLICTING" })], {});
    expect(c.events[0].id).toBe("gh:acme/core#7:conflict:2");
    // crash re-poll: the advanced state was lost, so the same prev yields the same id
    expect(diff(prev, [pr({ mergeable: "CONFLICTING" })], {}).events[0].id).toBe(a.events[0].id);
  });
});

describe("rateLimitResetOf", () => {
  const rl = (graphql: [number, number], core: [number, number]) => ({
    resources: { graphql: { remaining: graphql[0], reset: graphql[1] }, core: { remaining: core[0], reset: core[1] } },
  });
  const iso = (s: number) => new Date(s * 1000).toISOString();
  it("uses the reset of the exhausted resource", () => {
    expect(rateLimitResetOf(rl([0, 1000], [4000, 2000]))).toBe(iso(1000));
    expect(rateLimitResetOf(rl([4000, 3000], [0, 2000]))).toBe(iso(2000));
  });
  it("uses the later reset when both are exhausted", () => expect(rateLimitResetOf(rl([0, 1000], [0, 2000]))).toBe(iso(2000)));
  it("is undefined when neither is exhausted (a secondary rate limit)", () =>
    expect(rateLimitResetOf(rl([10, 1000], [10, 2000]))).toBeUndefined());
});

describe("createGithubSource.poll", () => {
  function mk(over: Partial<GhApi> = {}) {
    const calls = { viewer: 0, listOpen: [] as string[] };
    const api: GhApi = {
      viewer: async () => { calls.viewer++; return "me"; },
      rateLimitReset: async () => "2026-12-01T10:00:00.000Z",
      repoOf: async () => T,
      listOpen: async (r) => { calls.listOpen.push(r); return []; },
      final: async () => undefined,
      ...over,
    };
    return { calls, source: createGithubSource(api) };
  }
  const tracked = { initializedAt: "x", prs: { "7": { title: "t", url: "u7", mergeable: "MERGEABLE", seenComments: [] as string[] } } };

  it("baselines a first-seen live topic silently", async () => {
    const { source } = mk({ listOpen: async () => [pr({ comments: { a: cm("bob") } })] });
    const r = await source.poll({ topics: [T], live: [T], state: undefined });
    expect(r.events).toEqual([]);
    expect(r.errors).toBeUndefined();
    expect((r.state as GithubState).topics[T].prs["7"].seenComments).toEqual(["a"]);
  });
  it("does not poll a topic that is not live and keeps its state; drops unwanted topics", async () => {
    const { source, calls } = mk();
    const state: GithubState = { topics: { [T]: tracked, "acme/old": tracked } };
    const r = await source.poll({ topics: [T], live: [], state });
    expect(calls.listOpen).toEqual([]);
    expect(calls.viewer).toBe(0);
    expect((r.state as GithubState).topics).toEqual({ [T]: tracked });
  });
  it("keeps old state and reports an error for a failing topic while another still yields events", async () => {
    const { source } = mk({
      listOpen: async (r) => { if (r === "acme/bad") throw new Error("boom"); return [pr({ comments: { n: cm("bob", "new") } })]; },
    });
    const state: GithubState = { topics: { [T]: tracked, "acme/bad": tracked } };
    const r = await source.poll({ topics: [T, "acme/bad"], live: [T, "acme/bad"], state });
    expect(r.errors).toEqual([{ topic: "acme/bad", message: "boom" }]);
    expect(r.events.map((e) => e.id)).toEqual(["gh:acme/core#7:comment:n"]);
    expect((r.state as GithubState).topics["acme/bad"]).toEqual(tracked);
  });
  it("marks rate limits with retryAfter, omitting it when the lookup fails", async () => {
    const limited = async () => { throw new Error("API rate limit exceeded"); };
    const a = await mk({ listOpen: limited }).source.poll({ topics: [T], live: [T], state: { topics: { [T]: tracked } } });
    expect(a.errors).toEqual([{ topic: T, message: "API rate limit exceeded", kind: "rate_limit", retryAfter: "2026-12-01T10:00:00.000Z" }]);
    const b = await mk({ listOpen: limited, rateLimitReset: async () => { throw new Error("nope"); } })
      .source.poll({ topics: [T], live: [T], state: { topics: { [T]: tracked } } });
    expect(b.errors).toEqual([{ topic: T, message: "API rate limit exceeded", kind: "rate_limit" }]);
    // A secondary rate limit has no exhausted resource: no reset, so retryAfter is absent and the next tick retries.
    const c = await mk({ listOpen: limited, rateLimitReset: async () => undefined })
      .source.poll({ topics: [T], live: [T], state: { topics: { [T]: tracked } } });
    expect(c.errors).toStrictEqual([{ topic: T, message: "API rate limit exceeded", kind: "rate_limit" }]);
  });
  it("does not poll when viewer fails: no events, state kept (pruned), source-wide error", async () => {
    const { source, calls } = mk({ viewer: async () => { throw new Error("auth required"); } });
    const state: GithubState = { topics: { [T]: tracked, "acme/old": tracked } };
    const r = await source.poll({ topics: [T], live: [T], state });
    expect(calls.listOpen).toEqual([]);
    expect(r.events).toEqual([]);
    expect((r.state as GithubState).topics).toEqual({ [T]: tracked });
    expect(r.errors).toEqual([{ message: "gh not usable: auth required" }]);
    const rl = await mk({ viewer: async () => { throw new Error("API rate limit exceeded"); } }).source.poll({ topics: [T], live: [T], state });
    expect(rl.errors).toEqual([{ message: "gh not usable: API rate limit exceeded", kind: "rate_limit", retryAfter: "2026-12-01T10:00:00.000Z" }]);
  });
  it("treats malformed state as empty", async () => {
    const { source } = mk();
    const r = await source.poll({ topics: [T], live: [T], state: "garbage" });
    expect((r.state as GithubState).topics[T]).toBeDefined();
  });
  it("bounds concurrent listOpen calls by REACTOR_CONCURRENCY", async () => {
    let inFlight = 0, peak = 0;
    const { source } = mk({ listOpen: async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 20)); inFlight--; return []; } });
    const topics = Array.from({ length: REACTOR_CONCURRENCY + 3 }, (_, i) => `acme/r${i}`);
    await source.poll({ topics, live: topics, state: undefined });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(REACTOR_CONCURRENCY);
  });
});

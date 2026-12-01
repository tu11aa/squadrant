import { describe, expect, it } from "vitest";
import { updateHealth, type SourceHealth } from "../health.js";

const ctx = { source: "github", label: "GitHub", intervalMs: 120_000, liveCount: 3 };
const t0 = new Date(2026, 11, 1, 15, 20); // local 15:20
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const empty: SourceHealth = { topics: {} };
const T = ["acme/core"];
const boom = [{ topic: "acme/core", message: "boom" }];

describe("updateHealth", () => {
  it("announces a topic that keeps failing after 30 minutes, once, then its recovery", () => {
    let h = updateHealth(empty, T, ["acme/core"], boom, undefined, t0, ctx);
    expect(h.events).toEqual([]);
    h = updateHealth(h.next, T, ["acme/core"], boom, undefined, at(29), ctx);
    expect(h.events).toEqual([]);
    h = updateHealth(h.next, T, ["acme/core"], boom, undefined, at(30), ctx);
    expect(h.events).toEqual([
      {
        id: `reactor:github:acme/core:down:${t0.toISOString()}`,
        topic: "acme/core",
        kind: "reactor.health",
        summary: "⚠️ GitHub reactor cannot read acme/core since 15:20: boom. Its events are delayed until it recovers.",
      },
    ]);
    h = updateHealth(h.next, T, ["acme/core"], boom, undefined, at(31), ctx);
    expect(h.events).toEqual([]);
    h = updateHealth(h.next, T, ["acme/core"], [], undefined, at(32), ctx);
    expect(h.events).toEqual([
      {
        id: `reactor:github:acme/core:up:${t0.toISOString()}`,
        topic: "acme/core",
        kind: "reactor.health",
        summary: "✅ GitHub reactor reads acme/core again (was failing since 15:20).",
      },
    ]);
    expect(h.next.topics).toEqual({});
  });

  it("clears an unannounced failure silently on success", () => {
    const h = updateHealth(empty, T, ["acme/core"], boom, undefined, t0, ctx);
    const r = updateHealth(h.next, T, ["acme/core"], [], undefined, at(5), ctx);
    expect(r.events).toEqual([]);
    expect(r.next.topics).toEqual({});
  });

  it("keeps the entry of a topic that was not polled", () => {
    const h = updateHealth(empty, T, ["acme/core"], boom, undefined, t0, ctx);
    expect(updateHealth(h.next, T, [], [], undefined, at(5), ctx).next.topics["acme/core"]).toBeDefined();
  });

  it("announces a rate limit at once and pauses until the reset", () => {
    const reset = new Date(2026, 11, 1, 16, 5).toISOString();
    const r = updateHealth(empty, T, ["acme/core"], [{ message: "API rate limit exceeded", kind: "rate_limit", retryAfter: reset }], undefined, t0, ctx);
    expect(r.events.map((e) => [e.id, e.topic, e.summary])).toEqual([
      [
        `reactor:github:*:down:${t0.toISOString()}`,
        "*",
        "⚠️ GitHub reactor hit the GitHub API rate limit (resets 16:05). It polls 3 repo(s) every 120s; to poll less, raise reactor.intervalMs in the squadrant config.",
      ],
    ]);
    expect(r.next.pausedUntil).toBe(reset);
    expect(r.next.topics["*"]).toMatchObject({ kind: "rate_limit", alerted: true });
  });

  it("records a whole-run failure under *", () => {
    const r = updateHealth(empty, T, ["acme/core"], [], "reactor:github: exit 1", t0, ctx);
    expect(r.next.topics["*"]).toMatchObject({ since: t0.toISOString(), lastError: "reactor:github: exit 1", alerted: false });
    expect(r.events).toEqual([]);
  });

  it("does not clear live topics while the whole source fails", () => {
    const h = updateHealth(empty, T, ["acme/core"], boom, undefined, t0, ctx);
    const r = updateHealth(h.next, T, ["acme/core"], [], "reactor:github: exit 1", at(5), ctx);
    expect(r.next.topics["acme/core"]).toBeDefined();
    expect(updateHealth(r.next, T, ["acme/core"], [], undefined, at(6), ctx).next.topics).toEqual({});
  });

  it("folds every rate limit into *, so subscribers get one line", () => {
    const rl = (topic: string) => ({ topic, message: "API rate limit exceeded", kind: "rate_limit" as const });
    const r = updateHealth(empty, ["acme/app", "acme/core"], ["acme/app", "acme/core"], [rl("acme/app"), rl("acme/core")], undefined, t0, ctx);
    expect(r.events.map((e) => e.topic)).toEqual(["*"]);
    expect(Object.keys(r.next.topics)).toEqual(["*"]);
    const up = updateHealth(r.next, T, T, [], undefined, at(5), ctx);
    expect(up.events.map((e) => [e.topic, e.summary])).toEqual([["*", "✅ GitHub reactor reads its topics again (was failing since 15:20)."]]);
  });

  it("announces a rate limit at once even after an announced ordinary outage", () => {
    let h = updateHealth(empty, T, T, [{ message: "gh not usable: boom" }], undefined, t0, ctx);
    h = updateHealth(h.next, T, T, [{ message: "gh not usable: boom" }], undefined, at(30), ctx);
    expect(h.events).toHaveLength(1);
    const r = updateHealth(h.next, T, T, [{ message: "API rate limit exceeded", kind: "rate_limit" }], undefined, at(31), ctx);
    expect(r.events).toHaveLength(1);
    expect(r.events[0].summary).toMatch(/hit the GitHub API rate limit\. It polls/);
    expect(r.events[0].id).not.toBe(h.events[0].id);
  });

  it("does not clear * or announce its recovery when nothing was polled", () => {
    const prev: SourceHealth = { topics: { "*": { since: t0.toISOString(), lastError: "y", alerted: true } } };
    const r = updateHealth(prev, T, [], [], undefined, at(1), ctx);
    expect(r.events).toEqual([]);
    expect(r.next.topics["*"]).toEqual(prev.topics["*"]);
  });

  it("shows only the first meaningful line of an error, without the Command failed line, capped at 200 chars", () => {
    const line = (message: string) => {
      const h = updateHealth(empty, T, T, [{ topic: "acme/core", message }], undefined, t0, ctx);
      return updateHealth(h.next, T, T, [{ topic: "acme/core", message }], undefined, at(30), ctx).events[0].summary;
    };
    expect(line("Command failed: gh pr list -R acme/core --json number\nHTTP 502: Bad Gateway\n(details)")).toBe(
      "⚠️ GitHub reactor cannot read acme/core since 15:20: HTTP 502: Bad Gateway. Its events are delayed until it recovers.",
    );
    expect(line("\n  boom  \nsecond")).toBe("⚠️ GitHub reactor cannot read acme/core since 15:20: boom. Its events are delayed until it recovers.");
    expect(line("Command failed: gh exited 1")).toContain(": Command failed: gh exited 1. Its");
    expect(line("x".repeat(300))).toContain(`: ${"x".repeat(200)}. Its`);
  });

  it("drops entries for topics no longer wanted, keeping *", () => {
    const prev: SourceHealth = {
      topics: {
        "acme/old": { since: t0.toISOString(), lastError: "x", alerted: false },
        "*": { since: t0.toISOString(), lastError: "y", alerted: false },
      },
    };
    expect(Object.keys(updateHealth(prev, T, [], [{ message: "y" }], undefined, at(1), ctx).next.topics)).toEqual(["*"]);
  });
});

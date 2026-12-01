import { describe, expect, it } from "vitest";
import { updateHealth, type SourceHealth } from "../health.js";

const ctx = { source: "github", label: "GitHub", intervalMs: 120_000, liveCount: 3 };
const t0 = new Date(2026, 11, 1, 15, 20); // local 15:20
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const empty: SourceHealth = { topics: {} };
const boom = [{ topic: "acme/core", message: "boom" }];

describe("updateHealth", () => {
  it("announces a topic that keeps failing after 30 minutes, once, then its recovery", () => {
    let h = updateHealth(empty, ["acme/core"], boom, undefined, t0, ctx);
    expect(h.events).toEqual([]);
    h = updateHealth(h.next, ["acme/core"], boom, undefined, at(29), ctx);
    expect(h.events).toEqual([]);
    h = updateHealth(h.next, ["acme/core"], boom, undefined, at(30), ctx);
    expect(h.events).toEqual([
      {
        id: `reactor:github:acme/core:down:${t0.toISOString()}`,
        topic: "acme/core",
        kind: "reactor.health",
        summary: "⚠️ GitHub reactor cannot read acme/core since 15:20: boom. Its events are delayed until it recovers.",
      },
    ]);
    h = updateHealth(h.next, ["acme/core"], boom, undefined, at(31), ctx);
    expect(h.events).toEqual([]);
    h = updateHealth(h.next, ["acme/core"], [], undefined, at(32), ctx);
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
    const h = updateHealth(empty, ["acme/core"], boom, undefined, t0, ctx);
    const r = updateHealth(h.next, ["acme/core"], [], undefined, at(5), ctx);
    expect(r.events).toEqual([]);
    expect(r.next.topics).toEqual({});
  });

  it("keeps the entry of a topic that was not polled", () => {
    const h = updateHealth(empty, ["acme/core"], boom, undefined, t0, ctx);
    expect(updateHealth(h.next, [], [], undefined, at(5), ctx).next.topics["acme/core"]).toBeDefined();
  });

  it("announces a rate limit at once and pauses until the reset", () => {
    const reset = new Date(2026, 11, 1, 16, 5).toISOString();
    const r = updateHealth(empty, ["acme/core"], [{ message: "API rate limit exceeded", kind: "rate_limit", retryAfter: reset }], undefined, t0, ctx);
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
    const r = updateHealth(empty, ["acme/core"], [], "reactor:github: exit 1", t0, ctx);
    expect(r.next.topics["*"]).toMatchObject({ since: t0.toISOString(), lastError: "reactor:github: exit 1", alerted: false });
    expect(r.events).toEqual([]);
  });

  it("does not clear live topics while the whole source fails", () => {
    const h = updateHealth(empty, ["acme/core"], boom, undefined, t0, ctx);
    const r = updateHealth(h.next, ["acme/core"], [], "reactor:github: exit 1", at(5), ctx);
    expect(r.next.topics["acme/core"]).toBeDefined();
    expect(updateHealth(r.next, ["acme/core"], [], undefined, at(6), ctx).next.topics).toEqual({});
  });
});

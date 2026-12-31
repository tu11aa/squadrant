import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDefaultConfig, type ProjectOverrideConfig } from "@squadrant/shared";
import { runReactorTick, type ReactorTickOpts } from "../tick.js";
import { createGithubSource, type GhApi, type PrFinal, type PrSnapshot } from "../sources/github.js";
import { readCursorFile } from "../delivery.js";
import { poolHead } from "../pool.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "reactor-tick-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const pr = (over: Partial<PrSnapshot> = {}): PrSnapshot => ({ number: 7, title: "t", url: "u7", mergeable: "MERGEABLE", comments: {}, ...over });
const cm = (author: string, body = "hi") => ({ author, kind: "comment" as const, body, url: "c" });
const stateFile = () => path.join(dir, "reactor", "sources", "github.state.json");

function world(projects: Record<string, { repo?: string; subscribe?: string[] }>) {
  const config = getDefaultConfig();
  config.projects = Object.fromEntries(
    Object.keys(projects).map((p) => [p, { path: `/fake/${p}`, captainName: p, spokeVault: "", host: "" }]),
  );
  config.reactor = { enabled: true };
  const overrides: Record<string, ProjectOverrideConfig | "invalid"> = {};
  for (const [p, v] of Object.entries(projects)) {
    if (v.subscribe) overrides[p] = { reactor: { subscribe: { github: v.subscribe } } };
  }
  const open: Record<string, PrSnapshot[]> = {};
  const finals: Record<string, PrFinal | undefined> = {};
  const failing = new Map<string, string>();
  const calls: string[] = [];
  const api: GhApi = {
    viewer: async () => {
      if (w.viewerError) throw new Error(w.viewerError);
      return "me";
    },
    rateLimitReset: async () => w.reset,
    repoOf: async () => {
      throw new Error("unused");
    },
    listOpen: async (repo) => {
      calls.push(repo);
      const msg = failing.get(repo);
      if (msg) throw new Error(msg);
      return open[repo] ?? [];
    },
    final: async (repo, num) => finals[`${repo}#${num}`],
  };
  const repoOf = async (cwd: string) => {
    if (w.repoError) throw new Error(w.repoError);
    const repo = projects[cwd.slice("/fake/".length)].repo;
    if (!repo) throw new Error("no git remotes found");
    return repo;
  };
  const sent: Record<string, string[]> = {};
  const up = new Set(Object.keys(projects));
  const logs: string[] = [];
  const w = {
    config,
    overrides,
    open,
    finals,
    failing,
    calls,
    sent,
    up,
    logs,
    delivered: true,
    reset: new Date(0).toISOString(),
    repoError: undefined as string | undefined,
    viewerError: undefined as string | undefined,
    lookupLogged: new Set<string>(),
    clock: new Date(2026, 11, 1, 9, 0),
    cache: new Map<string, string | null>(),
    run: (extra: Partial<ReactorTickOpts> = {}) =>
      runReactorTick({
        stateRoot: dir,
        config,
        loadOverride: async (p) => overrides[p] ?? {},
        isOpen: async (p) => up.has(p),
        appendCaptainMessage: async (p, text) => {
          (sent[p] ??= []).push(text);
          return sent[p].length;
        },
        isDelivered: async (p, seq) => w.delivered && seq <= (sent[p]?.length ?? 0),
        sources: [createGithubSource(api)],
        repoOf,
        ownTopicCache: w.cache,
        loggedLookupFailures: w.lookupLogged,
        log: (m) => logs.push(m),
        now: () => w.clock,
        wakeMs: async () => undefined,
        ...extra,
      }),
  };
  return w;
}

describe("runReactorTick (ported)", () => {
  it("does nothing when disabled (default)", async () => {
    const w = world({ p1: { repo: "acme/app" } });
    delete w.config.reactor;
    delete w.config.githubReactor;
    await w.run();
    expect(w.sent).toEqual({});
    expect(w.calls).toEqual([]);
    expect(existsSync(path.join(dir, "reactor"))).toBe(false);
  });

  it("first tick records a baseline silently, later ticks report changes", async () => {
    const w = world({ p1: { repo: "acme/app" } });
    w.open["acme/app"] = [pr({ mergeable: "CONFLICTING", comments: { a: cm("bob") } })];
    await w.run();
    expect(w.sent.p1 ?? []).toHaveLength(0);
    const state = JSON.parse(await fs.readFile(stateFile(), "utf8"));
    expect(state.topics["acme/app"].prs["7"].seenComments).toEqual(["a"]);
    w.open["acme/app"] = [pr({ mergeable: "CONFLICTING", comments: { a: cm("bob"), b: cm("amy", "new one") } })];
    await w.run();
    expect(w.sent.p1).toHaveLength(1);
    expect(w.sent.p1[0]).toMatch(/new one/);
    await w.run();
    expect(w.sent.p1).toHaveLength(1);
    w.open["acme/app"] = [];
    w.finals["acme/app#7"] = { state: "MERGED", by: "tu" };
    await w.run();
    expect(w.sent.p1[1]).toMatch(/MERGED/);
  });

  it("sends nothing while the previous message is undelivered, then one combined message", async () => {
    const w = world({ p1: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run();
    w.open["acme/app"] = [pr({ comments: { a: cm("bob", "first") } })];
    await w.run();
    expect(w.sent.p1).toHaveLength(1);
    expect((await readCursorFile(dir, "p1"))!.pending!.mailboxSeq).toBe(1);
    w.delivered = false;
    w.open["acme/app"] = [pr({ comments: { a: cm("bob", "first"), b: cm("amy", "second") } })];
    await w.run();
    w.open["acme/app"] = [pr({ comments: { a: cm("bob", "first"), b: cm("amy", "second"), c: cm("amy", "third") } })];
    await w.run();
    expect(w.sent.p1).toHaveLength(1);
    expect((await readCursorFile(dir, "p1"))!.pending!.mailboxSeq).toBe(1);
    w.delivered = true;
    await w.run();
    expect(w.sent.p1).toHaveLength(2);
    expect(w.sent.p1[1]).toMatch(/second/);
    expect(w.sent.p1[1]).toMatch(/third/);
    expect(w.sent.p1[1]).not.toMatch(/first/);
    expect((await readCursorFile(dir, "p1"))!.pending!.mailboxSeq).toBe(2);
  });

  it("clears the pending marker once delivered and nothing changed", async () => {
    const w = world({ p1: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run();
    w.open["acme/app"] = [pr({ comments: { a: cm("bob") } })];
    await w.run();
    await w.run();
    expect((await readCursorFile(dir, "p1"))!.pending).toBeUndefined();
  });

  it("does not advance the cursor when the captain message fails", async () => {
    const w = world({ p1: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run();
    w.open["acme/app"] = [pr({ comments: { z: cm("bob", "zed") } })];
    await w.run({
      appendCaptainMessage: async () => {
        throw new Error("down");
      },
    });
    expect((await readCursorFile(dir, "p1"))!.pending).toBeUndefined();
    await w.run();
    expect(w.sent.p1).toHaveLength(1);
    expect(w.sent.p1[0]).toMatch(/zed/);
  });

  it("logs a missing project path instead of spawning gh", async () => {
    const w = world({ p1: {} });
    await w.run({ repoOf: undefined });
    await w.run({ repoOf: undefined });
    expect(w.logs.filter((m) => /^p1: project path not found: /.test(m))).toHaveLength(1);
    expect(w.logs.join("\n")).not.toMatch(/ENOENT/);
  });
});

describe("runReactorTick subscriptions", () => {
  it("fans one poll out to every subscriber", async () => {
    const w = world({ app: { repo: "acme/app", subscribe: ["acme/core"] }, core: { repo: "acme/core" } });
    w.open["acme/core"] = [pr()];
    await w.run();
    w.open["acme/core"] = [pr({ comments: { x: cm("bob", "core note") } })];
    w.calls.length = 0;
    await w.run();
    expect(w.calls.filter((r) => r === "acme/core")).toHaveLength(1);
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.core).toHaveLength(1);
    expect(w.sent.app[0]).toContain("GitHub update from acme/core:");
    expect(w.sent.app[0]).toContain("core note");
    expect(w.sent.core[0]).toContain("GitHub update for core:");
  });

  it("a down captain does not stop another subscriber, and catches up once", async () => {
    const w = world({ app: { repo: "acme/app", subscribe: ["acme/core"] }, core: { repo: "acme/core" } });
    w.open["acme/core"] = [pr()];
    await w.run();
    w.up.delete("core");
    w.open["acme/core"] = [pr({ comments: { x: cm("bob", "core note") } })];
    w.calls.length = 0;
    await w.run();
    expect(w.calls).toContain("acme/core");
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.core).toBeUndefined();
    w.up.add("core");
    await w.run();
    await w.run();
    expect(w.sent.core).toHaveLength(1);
    expect(w.sent.core[0]).toContain("core note");
    expect(w.sent.app).toHaveLength(1);
  });

  it("keeps a topic's state while no subscriber is up and reports the gap later", async () => {
    const w = world({ app: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run();
    w.up.delete("app");
    w.open["acme/app"] = [pr({ comments: { x: cm("bob", "while away") } })];
    w.calls.length = 0;
    await w.run();
    await w.run();
    expect(w.calls).toEqual([]);
    w.up.add("app");
    await w.run();
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.app[0]).toContain("while away");
  });

  it("polls a repo shared by two projects once and tells both", async () => {
    const w = world({ a: { repo: "acme/app" }, b: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run();
    w.open["acme/app"] = [pr({ comments: { x: cm("bob", "shared") } })];
    w.calls.length = 0;
    await w.run();
    expect(w.calls).toEqual(["acme/app"]);
    expect(w.sent.a).toHaveLength(1);
    expect(w.sent.b).toHaveLength(1);
  });

  it("a crash between pool append and state write neither duplicates nor resends", async () => {
    const w = world({ app: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run();
    const snapshot = await fs.readFile(stateFile(), "utf8");
    w.open["acme/app"] = [pr({ comments: { z: cm("bob", "once") } })];
    await w.run();
    expect(w.sent.app).toHaveLength(1);
    await fs.writeFile(stateFile(), snapshot);
    await w.run();
    expect(await poolHead(dir, "github")).toBe(1); // the re-emitted id got no second seq
    expect(w.sent.app).toHaveLength(1);
  });

  it("re-enabling a project sends no backlog", async () => {
    const w = world({ app: { repo: "acme/app" }, core: { repo: "acme/core", subscribe: ["acme/app"] } });
    w.open["acme/app"] = [pr()];
    await w.run();
    expect(await readCursorFile(dir, "app")).toBeDefined();
    w.overrides.app = { reactor: { enabled: false } };
    await w.run();
    expect(await readCursorFile(dir, "app")).toBeUndefined();
    w.open["acme/app"] = [pr({ comments: { x: cm("bob", "backlog") } })];
    await w.run();
    expect(w.sent.core).toHaveLength(1);
    delete w.overrides.app;
    await w.run();
    expect(w.sent.app).toBeUndefined();
    w.open["acme/app"] = [pr({ comments: { x: cm("bob", "backlog"), y: cm("amy", "fresh") } })];
    await w.run();
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.app[0]).toContain("fresh");
    expect(w.sent.app[0]).not.toContain("backlog");
  });

  it("re-subscribing to a topic does not replay its events from the gap", async () => {
    const w = world({ app: { repo: "acme/app", subscribe: ["acme/core"] }, core: { repo: "acme/core" } });
    w.open["acme/core"] = [pr()];
    await w.run();
    w.overrides.app = { reactor: { subscribe: { github: [] } } };
    w.open["acme/core"] = [pr({ comments: { x: cm("bob", "gap note") } })];
    await w.run();
    expect(w.sent.core).toHaveLength(1);
    w.overrides.app = { reactor: { subscribe: { github: ["acme/core"] } } };
    await w.run();
    expect(w.sent.app).toBeUndefined();
    w.open["acme/core"] = [pr({ comments: { x: cm("bob", "gap note"), y: cm("amy", "after") } })];
    await w.run();
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.app[0]).toContain("after");
    expect(w.sent.app[0]).not.toContain("gap note");
  });
});

describe("runReactorTick health", () => {
  it("tells a subscriber once that a topic keeps failing, while other topics still flow", async () => {
    const w = world({ app: { repo: "acme/app", subscribe: ["acme/core"] } });
    const t0 = w.clock.getTime();
    w.open["acme/app"] = [pr()];
    w.open["acme/core"] = [pr()];
    await w.run();
    w.failing.set("acme/core", "HTTP 502");
    for (let min = 2; min <= 40; min += 2) {
      w.clock = new Date(t0 + min * 60_000);
      if (min === 10) w.open["acme/app"] = [pr({ comments: { x: cm("bob", "app note") } })];
      await w.run();
    }
    const all = w.sent.app.join("\n");
    expect(all.match(/cannot read acme\/core/g)).toHaveLength(1);
    expect(all).toMatch(/GitHub reactor cannot read acme\/core since \d\d:\d\d: HTTP 502/);
    // GitHub's own outage is no fault of squadrant.
    expect(existsSync(path.join(dir, "patrol"))).toBe(false);
    expect(all).toContain("app note");
    w.failing.delete("acme/core");
    w.clock = new Date(t0 + 42 * 60_000);
    await w.run();
    expect(w.sent.app.join("\n").match(/reads acme\/core again/g)).toHaveLength(1);
  });
  it("pauses a rate-limited source until the reset and tells every subscriber once", async () => {
    const w = world({ app: { repo: "acme/app" }, core: { repo: "acme/core" } });
    const t0 = w.clock.getTime();
    w.open["acme/app"] = [pr()];
    w.open["acme/core"] = [pr()];
    await w.run();
    w.failing.set("acme/app", "API rate limit exceeded");
    w.reset = new Date(t0 + 10 * 60_000).toISOString();
    w.clock = new Date(t0 + 2 * 60_000);
    await w.run();
    for (const p of ["app", "core"]) expect(w.sent[p].join("\n").match(/hit the GitHub API rate limit/g)).toHaveLength(1);
    w.calls.length = 0;
    w.clock = new Date(t0 + 5 * 60_000);
    await w.run();
    expect(w.calls).toEqual([]);
    w.failing.delete("acme/app");
    w.clock = new Date(t0 + 11 * 60_000);
    await w.run();
    expect(w.calls.sort()).toEqual(["acme/app", "acme/core"]);
    for (const p of ["app", "core"]) expect(w.sent[p].join("\n").match(/reads its topics again/g)).toHaveLength(1);
  });
});

describe("runReactorTick topic case", () => {
  it("treats topics case-insensitively: own Acme/Core and a subscription to acme/core are one topic", async () => {
    const w = world({ app: { repo: "Acme/Core", subscribe: ["acme/core"] } });
    w.open["acme/core"] = [pr()];
    await w.run();
    expect(w.calls).toEqual(["acme/core"]);
    w.open["acme/core"] = [pr({ comments: { x: cm("bob", "note") } })];
    await w.run();
    expect(w.calls).toEqual(["acme/core", "acme/core"]);
    expect(Object.keys(JSON.parse(await fs.readFile(stateFile(), "utf8")).topics)).toEqual(["acme/core"]);
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.app[0]).toContain("GitHub update for app:");
  });
});

describe("runReactorTick invalid project config", () => {
  it("keeps the project's last-known topics and cursor, holds delivery, and logs once", async () => {
    const w = world({ app: { repo: "acme/app", subscribe: ["acme/core"] } });
    w.config.reactor = { enabled: false };
    w.overrides.app = { reactor: { enabled: true, subscribe: { github: ["acme/core"] } } };
    w.open["acme/app"] = [pr()];
    w.open["acme/core"] = [pr()];
    await w.run();
    const good = w.overrides.app;
    w.overrides.app = "invalid";
    w.open["acme/core"] = [pr({ comments: { x: cm("bob", "while broken") } })];
    await w.run();
    await w.run();
    expect(await readCursorFile(dir, "app")).toBeDefined();
    expect(Object.keys(JSON.parse(await fs.readFile(stateFile(), "utf8")).topics).sort()).toEqual(["acme/app", "acme/core"]);
    expect(w.sent.app).toBeUndefined();
    expect(w.logs.filter((m) => m === "app: projects/app.json is unreadable or not a JSON object; reactor keeps its last-known topics")).toHaveLength(1);
    w.overrides.app = good;
    await w.run();
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.app[0]).toContain("while broken");
  });
});

describe("runReactorTick lookup failures", () => {
  it("keeps a project's last known topics while its own-topic lookup fails", async () => {
    const w = world({ app: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run();
    const initializedAt = JSON.parse(await fs.readFile(stateFile(), "utf8")).topics["acme/app"].initializedAt;
    w.cache.clear();
    w.repoError = "gh: connection refused";
    w.open["acme/app"] = [pr({ comments: { x: cm("bob", "during outage") } })];
    await w.run();
    expect(JSON.parse(await fs.readFile(stateFile(), "utf8")).topics["acme/app"].initializedAt).toBe(initializedAt);
    w.repoError = undefined;
    await w.run();
    await w.run();
    expect(w.sent.app).toHaveLength(1);
    expect(w.sent.app[0]).toContain("during outage");
    expect(JSON.parse(await fs.readFile(stateFile(), "utf8")).topics["acme/app"].initializedAt).toBe(initializedAt);
  });

  it("treats an isOpen failure as captain down, keeping the project's topics", async () => {
    const w = world({ app: { repo: "acme/app" }, core: { repo: "acme/core" } });
    w.open["acme/core"] = [pr()];
    await w.run();
    w.open["acme/core"] = [pr({ comments: { x: cm("bob", "core note") } })];
    w.calls.length = 0;
    await w.run({
      isOpen: async (p) => {
        if (p === "core") throw new Error("socket closed");
        return true;
      },
    });
    expect(w.calls).not.toContain("acme/core");
    expect(JSON.parse(await fs.readFile(stateFile(), "utf8")).topics["acme/core"]).toBeDefined();
    await w.run();
    await w.run();
    expect(w.sent.core).toHaveLength(1);
    expect(w.sent.core[0]).toContain("core note");
  });
});

describe("runReactorTick environment (sleep / offline)", () => {
  const seed = async () => {
    const w = world({ app: { repo: "acme/app" } });
    w.open["acme/app"] = [pr()];
    await w.run(); // baseline
    return w;
  };
  const all = (w: ReturnType<typeof world>) => (w.sent.app ?? []).join("\n");
  const healthFile = () => path.join(dir, "reactor", "sources", "github.health.json");

  it("a poll spanning a sleep is discarded: no alert, no state move, retried next tick", async () => {
    const w = await seed();
    const t0 = w.clock.getTime();
    const before = await fs.readFile(stateFile(), "utf8");
    const healthBefore = await fs.readFile(healthFile(), "utf8");
    w.open["acme/app"] = [pr({ comments: { x: cm("bob", "after sleep") } })];
    let wall = 0;
    let mono = 0;
    const clock = { wall: () => wall, mono: () => mono };
    w.clock = new Date(t0 + 2 * 60_000);
    // the wall clock jumps 1h inside the poll while the monotonic clock barely moves
    await w.run({ spanClock: clock, sources: [{ ...createGithubSource(), poll: async () => { wall += 3_600_000; mono += 5_000; throw new Error("reactor:github: timeout after 120000ms"); } }] });
    expect(w.logs.join("\n")).toMatch(/slept or just woke/);
    expect(all(w)).not.toMatch(/cannot read|timeout/);
    expect(await fs.readFile(stateFile(), "utf8")).toBe(before);
    expect(JSON.parse(await fs.readFile(healthFile(), "utf8"))).toEqual({ ...JSON.parse(healthBefore), interrupted: true });
    // next tick, no sleep: the event is still found (nothing was dropped)
    w.clock = new Date(t0 + 4 * 60_000);
    await w.run();
    expect(all(w)).toContain("after sleep");
  });

  it("a failure with DNS down: no alert, one log line, backoff retry, silent recovery", async () => {
    const w = await seed();
    const t0 = w.clock.getTime();
    w.viewerError = "Command failed: gh api user --jq .login";
    w.clock = new Date(t0 + 2 * 60_000);
    await w.run({ isOnline: async () => false });
    const h1 = JSON.parse(await fs.readFile(healthFile(), "utf8"));
    expect(h1.offline).toMatchObject({ attempts: 1 });
    expect(Date.parse(h1.pausedUntil) - w.clock.getTime()).toBe(240_000);
    // paused: no poll at all during the backoff
    w.calls.length = 0;
    w.clock = new Date(t0 + 4 * 60_000);
    await w.run({ isOnline: async () => false });
    expect(w.calls).toEqual([]);
    // after the backoff, still offline: one more attempt, longer wait, still a single log line
    w.clock = new Date(t0 + 7 * 60_000);
    await w.run({ isOnline: async () => false });
    expect(JSON.parse(await fs.readFile(healthFile(), "utf8")).offline.attempts).toBe(2);
    expect(w.logs.filter((l) => /machine offline/.test(l))).toHaveLength(1);
    // back online
    w.viewerError = undefined;
    w.clock = new Date(t0 + 20 * 60_000);
    await w.run();
    expect(JSON.parse(await fs.readFile(healthFile(), "utf8")).offline).toBeUndefined();
    expect(all(w)).not.toMatch(/GitHub reactor|offline|gh not usable/);
  });

  it("a long outage gives one 'machine offline' line on recovery", async () => {
    const w = await seed();
    const t0 = w.clock.getTime();
    w.viewerError = "Command failed: gh api user --jq .login";
    for (let min = 2; min <= 3 * 60; min += 12) {
      w.clock = new Date(t0 + min * 60_000);
      await w.run({ isOnline: async () => false });
    }
    expect(all(w)).toBe("");
    w.viewerError = undefined;
    w.clock = new Date(t0 + 3 * 60 * 60_000 + 15 * 60_000);
    await w.run();
    await w.run();
    expect(all(w).match(/Machine offline from/g)).toHaveLength(1);
    expect(all(w)).not.toMatch(/gh not usable/);
  });

  it("auth failure with the network up still alerts with its real cause", async () => {
    const w = await seed();
    const t0 = w.clock.getTime();
    w.viewerError = "gh: authentication required";
    for (let min = 2; min <= 40; min += 2) {
      w.clock = new Date(t0 + min * 60_000);
      await w.run({ isOnline: async () => true });
    }
    expect(all(w)).toMatch(/cannot read its topics since \d\d:\d\d: gh not usable: gh: authentication required/);
    expect(existsSync(healthFile())).toBe(true);
    expect(JSON.parse(await fs.readFile(healthFile(), "utf8")).offline).toBeUndefined();
    // Patrol hears of it once, in the words of the log line: one fault, not two.
    const inbox = path.join(dir, "patrol", "inbox");
    const told = await Promise.all((await fs.readdir(inbox)).map(async (f) => JSON.parse(await fs.readFile(path.join(inbox, f), "utf8"))));
    expect(told).toMatchObject([{ area: "github", first: true, outside: true, what: "reactor:github: gh not usable: gh: authentication required" }]);
    expect(w.logs).toContain(told[0].what);
  });

  it("rate limit never triggers the network check and still alerts at once", async () => {
    const w = await seed();
    w.failing.set("acme/app", "API rate limit exceeded");
    w.reset = new Date(w.clock.getTime() + 600_000).toISOString();
    w.clock = new Date(w.clock.getTime() + 120_000);
    await w.run({ isOnline: async () => { throw new Error("must not be called"); } });
    expect(all(w)).toMatch(/hit the GitHub API rate limit/);
  });

  it("the cursor does not move on a failed poll while offline", async () => {
    const w = await seed();
    const before = await fs.readFile(stateFile(), "utf8");
    w.failing.set("acme/app", "dial tcp: lookup api.github.com: no such host");
    w.open["acme/app"] = [pr({ comments: { x: cm("bob", "missed?") } })];
    w.clock = new Date(w.clock.getTime() + 120_000);
    await w.run({ isOnline: async () => false });
    expect(await fs.readFile(stateFile(), "utf8")).toBe(before);
    w.failing.clear();
    w.clock = new Date(w.clock.getTime() + 20 * 60_000);
    await w.run();
    expect(all(w)).toContain("missed?");
  });
  it("a failure just after a (dark) wake is discarded, not alerted, and does not count toward the 30-minute clock", async () => {
    const w = await seed();
    const t0 = w.clock.getTime();
    w.viewerError = "Command failed: gh api user --jq .login";
    // real failures from t0+2 to t0+20 (network up): the clock starts
    for (let min = 2; min <= 20; min += 2) {
      w.clock = new Date(t0 + min * 60_000);
      await w.run({ isOnline: async () => true });
    }
    // a DarkWake at t0+22: wake time is the poll's own moment, so the failure is discarded
    w.clock = new Date(t0 + 22 * 60_000);
    const wall = () => w.clock.getTime();
    await w.run({ isOnline: async () => true, spanClock: { wall, mono: wall }, wakeMs: async () => wall() - 5000 });
    expect(w.logs.join("\n")).toMatch(/slept or just woke/);
    expect(JSON.parse(await fs.readFile(healthFile(), "utf8")).interrupted).toBe(true);
    // 25 minutes of failures later the clock (restarted at t0+24) has not reached 30 min yet
    for (let min = 24; min <= 48; min += 2) {
      w.clock = new Date(t0 + min * 60_000);
      await w.run({ isOnline: async () => true });
    }
    expect(all(w)).toBe("");
    // and it does alert once 30 min have passed since the restart
    w.clock = new Date(t0 + 56 * 60_000);
    await w.run({ isOnline: async () => true });
    expect(all(w)).toMatch(/cannot read its topics since/);
  });

  it("offline time does not count toward a real failure's clock", async () => {
    const w = await seed();
    const t0 = w.clock.getTime();
    w.viewerError = "gh: authentication required";
    w.clock = new Date(t0 + 2 * 60_000);
    await w.run({ isOnline: async () => true });
    w.viewerError = "Command failed: gh api user --jq .login";
    w.clock = new Date(t0 + 20 * 60_000);
    await w.run({ isOnline: async () => false }); // offline from here
    w.clock = new Date(t0 + 50 * 60_000);
    w.viewerError = "gh: authentication required";
    await w.run({ isOnline: async () => true }); // back, still failing: clock restarts here, no alert yet
    expect(all(w)).toBe("");
    w.clock = new Date(t0 + 82 * 60_000);
    await w.run({ isOnline: async () => true });
    expect(all(w)).toMatch(/cannot read its topics since/);
  });
});

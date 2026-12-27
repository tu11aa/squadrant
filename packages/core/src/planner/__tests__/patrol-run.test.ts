import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SquadrantConfig } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { reportText } from "../report.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { OP, WED } from "./helpers.js";

const MIN = 60_000;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const until = async (ok: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 20)); } };
/** The sub-process is played by a shell line that prints what it was told to find. */
const prints = (found: object[]) => `printf '%s\\n' '${JSON.stringify({ findings: found, facts: { cards: {} } })}'`;
const f = (cause: string, task = "t1") => ({ project: "alpha", task, cause, says: "seen", since: 0 });

function setup(o: { root?: string; limitSeconds?: number } = {}) {
  const root = o.root ?? mkdtempSync(join(tmpdir(), "planner-patrol-"));
  const s = {
    now: WED, command: prints([]), commands: [] as string[], calls: [] as string[], operator: [] as string[], commander: [] as string[], taken: true,
    activity: { "captain:alpha": "idle" } as Record<string, SessionActivity["activity"]>,
  };
  const host: PlannerHost = {
    start: async (_p, t) => { s.calls.push(`start ${t}`); }, resume: async (_p, t) => { s.calls.push(`resume ${t}`); },
    deliver: async (_p, t, from, text) => { s.calls.push(`deliver ${t} ${from}: ${text}`); }, close: async () => {}, end: async () => "closed",
    pick: async (_p, t, opt) => { s.calls.push(`pick ${t} ${opt}`); }, prState: async () => undefined, prOf: async () => undefined,
    sessions: () => [], notice: async () => {}, options: async () => [], showTab: async () => {},
    patrolCommand: (projects) => { s.commands.push(projects.join(" ")); return s.command; },
  };
  const config = { projects: { alpha: { path: "/w/alpha", captainName: "c", commander: true } }, defaults: { planner: { patrol: { limitSeconds: o.limitSeconds ?? 20 } } } } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(root, "state"), docsRoot: join(root, "docs"), config: () => config, now: () => s.now, log: () => {},
    crew: () => undefined, activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.now - 5 * MIN } : undefined),
    bind: () => {}, host: () => host, intoRole: () => {},
    toCommander: async (_p, t) => { s.commander.push(t); return s.commander.length; }, commanderTook: async () => s.taken,
    toOperator: (_p, _id, t) => { s.operator.push(t); }, morning: () => {}, crewTier: () => "alert_only",
  });
  const tick = async (ms = 1000) => { s.now += ms; planner.tick(); await flush(); };
  const act = async (a: object, by: object = OP) => { s.now += 1000; const r = planner.act("alpha", a, by); await flush(); return r; };
  const patrol = () => planner.board().patrol?.alpha;
  /** A captain that holds a card and ended its turn. */
  const card = async (title = "Login") => {
    const { task } = await act({ type: "task.create", title, start: true, difficulty: "hard" });
    const id = task!.id;
    planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}` });
    s.activity[taskPaneKey("alpha", id)] = "idle";
    planner.prompted("alpha", { task: id, text: "📨 daemon → side.open" });
    return id;
  };
  const told = () => s.commander.filter((t) => t.startsWith("Patrol"));
  /** One patrol, to its end. */
  const run = async () => { const at = s.commands.length; await act({ type: "patrol.run" }); await until(() => s.commands.length > at && !patrol()?.running); await flush(); };
  return { s, planner, tick, act, card, run, patrol, root, told };
}
const on = (x: ReturnType<typeof setup>, mode = "patrol") => x.act({ type: "mode.set", mode });
const events = (x: ReturnType<typeof setup>, kind: string) => x.planner.events("alpha").filter((e) => e.kind === kind);

describe("when a patrol runs", () => {
  it("never on Manual, and nothing about it is on the board", async () => {
    const x = setup();
    await x.card();
    await x.tick(2 * 60 * MIN);
    expect(x.s.commands).toEqual([]);
    expect(x.planner.board().patrol).toBeUndefined();
  });

  it("every 30 minutes, not in the first minute of the daemon, and kept over a restart", async () => {
    const x = setup();
    await on(x);
    await x.tick();
    expect(x.s.commands).toEqual([]);
    await x.tick(MIN);
    await until(() => !x.patrol()?.running);
    expect(x.s.commands).toEqual(["alpha"]);
    await x.tick(10 * MIN);
    expect(x.s.commands).toHaveLength(1);
    expect(x.patrol()!.next! - x.patrol()!.at!).toBe(30 * MIN);
    const y = setup({ root: x.root });
    y.s.now = x.s.now;
    await y.tick(2 * MIN);
    expect(y.s.commands).toEqual([]);
    await y.tick(20 * MIN);
    expect(y.s.commands).toEqual(["alpha"]);
    await until(() => !y.patrol()?.running);
  });
});

describe("the sub-process", () => {
  it("that hangs is killed at its limit, never runs twice, and holds no tick back", async () => {
    const x = setup({ limitSeconds: 1 });
    await on(x);
    x.s.command = "sleep 30";
    await x.act({ type: "patrol.run" });
    await x.tick();
    expect(x.patrol()!.running).toBe(true);
    await x.act({ type: "patrol.run" });
    await x.tick();
    expect(x.s.commands).toHaveLength(1);
    x.s.command = prints([]);
    await until(() => events(x, "patrol.failed").length > 0);
    expect(x.patrol()!.last!.failed).toMatch(/not done after/);
  });

  it("that fails three times in a row gives one notice", async () => {
    const x = setup();
    await on(x);
    x.s.command = "echo garbage";
    for (let i = 0; i < 4; i++) await x.run();
    expect(events(x, "patrol.failed")).toHaveLength(4);
    expect(x.s.operator.filter((t) => t.includes("patrol"))).toHaveLength(1);
    expect(x.patrol()!.last!.failed).toBeTruthy();
    x.s.command = prints([]);
    await x.run();
    expect(x.patrol()!.last).toEqual({ found: 0, repaired: 0, left: [] });
    expect(x.told()).toEqual([]);
  });
});

describe("GitHub updates and the commander", () => {
  it("are kept back for the pull requests of cards in the run, in Automatic only", async () => {
    const x = setup();
    await x.card(); await x.card("Logout");
    const url = "https://github.com/x/y/pull/1";
    await x.act({ type: "task.attach", id: "t1", url });
    await x.act({ type: "task.attach", id: "t2", url: "https://github.com/x/y/pull/2" });
    expect(x.planner.quietPrs("alpha")).toEqual([]);
    const goal = (await x.act({ type: "goal.create", text: "Ship", horizon: "week" })).goal!.id;
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(x.root, "docs", "alpha"), { recursive: true });
    writeFileSync(join(x.root, "docs", "alpha", "done.yaml"), "pre-done:\n  - run: 'true'\n    review: true\n");
    await x.act({ type: "task.link", id: "t1", goal });
    await x.act({ type: "goal.order", id: goal, order: "t1" });
    await x.act({ type: "goal.include", id: goal, go: true });
    await on(x, "automatic");
    expect(x.planner.quietPrs("alpha")).toEqual([url]);
  });
});

describe("a wake and a dialog", () => {
  it("patrols at once when the machine slept past one", async () => {
    const x = setup();
    await on(x);
    await x.tick();
    await x.run();
    await x.tick(8 * 60 * MIN);
    expect(x.s.commands).toHaveLength(2);
    await until(() => !x.patrol()?.running);
  });

  it("times a dialog from when the daemon first saw it", async () => {
    const x = setup();
    await x.card();
    await on(x);
    x.s.command = prints([f("dialog")]);
    x.s.activity[taskPaneKey("alpha", "t1")] = "waiting";
    await x.tick();
    await x.run();
    expect(x.told()).toEqual([]);
    await x.tick(4 * MIN); await x.tick(4 * MIN); await x.tick(4 * MIN);
    await x.run();
    expect(x.told()).toHaveLength(1);
    expect(x.patrol()!.last!.left).toMatchObject([{ task: "t1", cause: "dialog" }]);
  });
});

describe("the report of a run", () => {
  it("says under Patrol what was repaired and what the commander did", () => {
    const by = (role: "daemon" | "commander", via: "patrol" | "mcp") => ({ role, via }) as const;
    const e = (seq: number, kind: "patrol.repaired" | "session.asked", text: string, who: ReturnType<typeof by>) => ({ seq, at: WED + seq, project: "alpha", task: "t1", kind, text, by: who });
    const goal = { id: "g1", scope: "project:alpha", text: "Ship", horizon: "week" as const, deadline: "2026-12-31", state: "open" as const, createdAt: 0, carried: 0, history: [], run: { at: 1, place: 1, goAt: 2, by: { role: "operator" as const, via: "cli" as const } } };
    const task = { id: "t1", project: "alpha", title: "Login", text: "x", stage: "progress" as const, goal: "g1", createdAt: 0, updatedAt: 0, createdBy: { role: "operator" as const, via: "cli" as const }, rollovers: 0, messages: [] };
    const text = reportText({
      run: { scope: "project:alpha", project: "alpha", startedAt: WED }, now: WED + 1000, goals: [goal], tasks: [task], waiting: () => undefined,
      events: [e(1, "patrol.repaired", "Patrol: asked its session for the missing report", by("daemon", "patrol")), e(2, "session.asked", "Told captain \"t1\": where are you?", by("commander", "mcp"))],
    });
    expect(text).toMatch(/### Patrol\n\n- t1 "Login": asked its session for the missing report\.\n- t1 "Login": the commander: Told captain "t1": where are you\?/);
  });
});

describe("what a patrol does with its findings", () => {
  it("repairs by script, checks the record again, and says so", async () => {
    const x = setup();
    await x.card();
    await on(x);
    // The second one is not true any more: there is no such card.
    x.s.command = prints([f("no-report"), f("no-report", "t9")]);
    await x.run();
    await x.tick();
    expect(x.s.calls.some((c) => c.startsWith("deliver t1 patrol:"))).toBe(true);
    expect(x.planner.task("alpha", "t1")!.repairs).toMatchObject({ "no-report": { n: 1 } });
    expect(x.patrol()!.last).toEqual({ found: 1, repaired: 1, left: [] });
    expect(events(x, "patrol.ran")).toHaveLength(1);
    expect(x.told()).toEqual([]);
  });

  it("leaves what a script cannot solve to the commander, in one message, once", async () => {
    const x = setup();
    await x.card(); await x.card("Logout");
    await on(x);
    x.s.command = prints([f("no-report"), f("no-report", "t2")]);
    for (let i = 0; i < 2; i++) { await x.run(); await x.tick(20 * 1000); await x.tick(11 * MIN); }
    expect(x.told()).toEqual([]);
    await x.run();
    expect(x.told()).toHaveLength(1);
    expect(x.told()[0]).toMatch(/t1 "Login"[\s\S]*seen[\s\S]*asked its session[\s\S]*t2 "Logout"/);
    await x.run();
    expect(x.told()).toHaveLength(1);
    expect(x.patrol()!.last!.left.map((l) => l.task)).toEqual(["t1", "t2"]);
  });

  /** Two repairs are used up, so the next patrol sends it to the commander. */
  const tried = async (x: ReturnType<typeof setup>) => {
    x.s.command = prints([f("no-report")]);
    for (let i = 0; i < 2; i++) { await x.run(); await x.tick(); await x.tick(11 * MIN); }
  };
  const inRun = async (x: ReturnType<typeof setup>) => {
    const goal = (await x.act({ type: "goal.create", text: "Ship", horizon: "week" })).goal!.id;
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(x.root, "docs", "alpha"), { recursive: true });
    writeFileSync(join(x.root, "docs", "alpha", "done.yaml"), "pre-done:\n  - run: 'true'\n    review: true\n");
    await x.act({ type: "task.link", id: "t1", goal });
    await x.act({ type: "goal.order", id: goal, order: "t1" });
    await x.act({ type: "goal.include", id: goal, go: true });
    await on(x, "automatic");
    await x.tick(); await x.tick(2 * MIN);
  };

  it("parks them in Automatic when the commander did not take the message", async () => {
    const x = setup();
    await x.card();
    await inRun(x);
    await tried(x);
    x.s.taken = false;
    await x.run();
    expect(x.told()).toHaveLength(1);
    await x.run();
    expect(x.planner.task("alpha", "t1")!.parked).toMatchObject({ reason: "the commander was not there to look", by: { role: "daemon", via: "patrol" } });
  });

  it("parks a card that still hangs after the commander looked, so that it does not hold the run for good; on Patrol it stays listed", async () => {
    for (const mode of ["patrol", "automatic"]) {
      const x = setup();
      await x.card();
      if (mode === "automatic") await inRun(x); else await on(x);
      await tried(x);
      await x.run(); expect(x.told()).toHaveLength(1);
      await x.tick(5 * MIN); await x.run(); expect(x.planner.task("alpha", "t1")!.parked).toBeUndefined(); // it may still be at it
      await x.tick(10 * MIN); await x.run();
      expect(x.planner.task("alpha", "t1")!.parked?.reason).toBe(mode === "automatic" ? "it still hangs after the commander looked: seen" : undefined);
      expect(x.told()).toHaveLength(1);
    }
  });

  it("parks them at once in Automatic when the commander's session does not run, and only lists them on Patrol", async () => {
    for (const mode of ["patrol", "automatic"]) {
      const x = setup();
      await x.card();
      if (mode === "automatic") await inRun(x); else await on(x);
      await tried(x);
      x.s.activity["captain:alpha"] = "ended";
      await x.run();
      expect(x.told()).toEqual([]);
      expect(!!x.planner.task("alpha", "t1")!.parked).toBe(mode === "automatic");
      expect(x.patrol()!.last!.left).toHaveLength(1);
    }
  });
});

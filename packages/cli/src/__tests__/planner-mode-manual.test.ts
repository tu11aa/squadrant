// t35: the mode is Manual unless the operator turns it up. On Manual a card's whole life is what it was before there was a mode.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPlanner, taskPaneKey, type PlannerHost } from "@squadrant/core";
import { createFaults } from "@squadrant/patrol";
import { getDefaultConfig, type SquadrantConfig } from "@squadrant/shared";

const OP = { role: "operator", via: "cli" };

/** One captain card from start to done and a second phase that waits; everything that left the daemon, in order. */
async function life(before: object[], fault = false) {
  const dir = mkdtempSync(join(tmpdir(), "manual-"));
  if (fault) {
    mkdirSync(join(dir, "p")); writeFileSync(join(dir, "p", "package.json"), '{"name":"squadrant"}');
    createFaults(join(dir, "state")).add({ at: 1, area: "hooks", what: "a hook failed", first: true });
  }
  const out: string[] = [];
  let now = new Date(2026, 11, 23, 9).getTime();
  const up = new Set<string>();
  const host = {
    start: async (_p: string, t: string) => { out.push(`start ${t}`); }, resume: async () => {}, close: async () => {}, pick: async () => {}, notice: async () => {}, showTab: async () => {}, options: async () => [], sessions: () => [],
    deliver: async (_p: string, t: string, from: string, m: string) => { out.push(`to ${t} from ${from}: ${m}`); }, end: async () => "Closed", prState: async () => undefined, prOf: async () => undefined,
  } as unknown as PlannerHost;
  const config = { projects: { shop: { path: join(dir, "p"), captainName: "c", commander: true } }, defaults: {} } as unknown as SquadrantConfig;
  const planner = createPlanner({
    stateRoot: join(dir, "state"), docsRoot: join(dir, "docs"), config: () => config, now: () => now, log: () => {}, crew: () => undefined, bind: () => {}, host: () => host, intoRole: () => {},
    activity: (k) => (up.has(k) ? { paneKey: k, agent: "claude", project: "shop", role: "task", sessionId: "x", pid: 1, procStart: null, activity: "busy", source: "hook", at: now } : undefined),
    toCommander: async (_p, t) => { out.push(`commander: ${t}`); }, toOperator: (_p, _t, t) => { out.push(`operator: ${t}`); }, morning: () => {}, crewTier: () => "alert_only",
    power: { can: true, keep: (on) => { if (on) out.push("kept awake"); }, read: async () => { out.push("battery read"); return undefined; } },
  });
  const act = (a: object, by: object = OP) => { now += 1000; planner.act("shop", a, by); };
  const tick = async () => { for (let i = 0; i < 3; i++) { now += 11_000; planner.tick(); await new Promise((r) => setTimeout(r, 1)); } };
  const cap = { role: "captain", via: "mcp", task: "t1" };
  act({ type: "task.create", title: "One", difficulty: "hard", why: "x" }); act({ type: "task.create", title: "Two", difficulty: "easy", why: "x" });
  act({ type: "goal.create", text: "Ship", horizon: "week" }); act({ type: "goal.order", id: "g1", order: "t1 > t2" });
  const seen = planner.events("shop").length;
  for (const a of before) act(a);
  await tick(); act({ type: "task.start", id: "t1" }); await tick();
  planner.holder("shop", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", sessionId: "s1" }); up.add(taskPaneKey("shop", "t1")); planner.prompted("shop", { task: "t1", text: "📨 brief" });
  const brief = planner.brief("shop", "t1").brief;
  act({ type: "report.plan-ready", id: "t1", note: "so" }, cap); await tick(); act({ type: "task.accept-plan", id: "t1" }); await tick();
  act({ type: "report.ask", id: "t1", question: "A or B?" }, cap); await tick(); act({ type: "task.answer", id: "t1", text: "A" }); await tick();
  act({ type: "report.finished", id: "t1", note: "built" }, cap); await tick(); act({ type: "task.done", id: "t1" }); await tick();
  const events = planner.events("shop").slice(seen + before.length).map((e) => `${e.kind} ${e.by.role}/${e.by.via}: ${e.text}`);
  return { out, events, brief, board: JSON.stringify(planner.board(["shop"])), planner, act, tick, cap };
}

describe("a project on Manual", () => {
  it("has nothing of a mode: no field, no word, no process, and every decision waits", async () => {
    const m = await life([]);
    expect(m.board).not.toMatch(/"mode"|"runs"|"parked"|"decided"|"autoAnswers"|"run"|utomatic/);
    expect([...m.out, ...m.events, m.brief].join("\n")).not.toMatch(/utomatic|is away|patrol|kept awake|battery read/);
    expect(m.out).toEqual([
      "start t1",
      expect.stringMatching(/^operator: "One" \[t1\] has a plan ready: so/), "to t1 from operator: The operator accepted the plan. Start building.",
      expect.stringMatching(/^operator: "One" \[t1\] asks: A or B\?/), "to t1 from operator: The operator answered your question.\n\nQuestion: A or B?\n\nAnswer: A",
      expect.stringMatching(/^operator: "One" \[t1\] finished: built/),
      expect.stringMatching(/^operator: Goal "Ship" \[g1\]: phase 2 can start/), expect.stringMatching(/^commander: Goal "Ship" \[g1\]: phase 2 can start[^]*Nothing starts by itself/),
      expect.stringMatching(/^to t1 from operator: The operator marked this task done\./),
    ]);
  });
  it("is the same when a goal was put in the run", async () => {
    const m = await life([]);
    const other = await life([{ type: "goal.include", id: "g1", go: true }]);
    expect(other.out).toEqual(m.out); expect(other.events).toEqual(m.events); expect(other.brief).toBe(m.brief);
  });
});

describe("a patrol on Manual", () => {
  it("may repair a hanging card, and decides nothing", async () => {
    const m = await life([]);
    m.act({ type: "task.create", title: "Three", difficulty: "hard", why: "x", start: true });
    await m.tick();
    const id = m.planner.board(["shop"]).tasks.find((t) => t.title === "Three")!.id;
    m.planner.holder("shop", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: "s3" });
    m.planner.prompted("shop", { task: id, text: "📨 brief" });
    const before = m.planner.events("shop").length;
    expect(await m.planner.patrolFindings([{ project: "shop", task: id, cause: "session-gone", says: "its session is closed", since: 0 }])).toEqual([
      { project: "shop", task: id, cause: "session-gone", says: "its session is closed", repaired: true },
    ]);
    const after = m.planner.events("shop").slice(before);
    expect(after.map((e) => e.kind)).toContain("patrol.repaired");
    expect(after.filter((e) => ["plan.accepted", "question.answered", "task.done", "workflow.started"].includes(e.kind))).toEqual([]);
    expect(after.map((e) => e.text).join("\n")).not.toMatch(/utomatic|is away/);
    expect(after.every((e) => e.by.role !== "operator")).toBe(true);
  });
});

it("a healer of Patrol's beside it changes nothing for a card that Patrol did not make (t58)", async () => {
  const its = (m: Awaited<ReturnType<typeof life>>) => m.planner.events("shop", { task: "t1" }).map((e) => `${e.kind} ${e.by.role}/${e.by.via}: ${e.text}`);
  const plain = await life([]), beside = await life([], true);
  expect(beside.planner.board(["shop"]).tasks.filter((t) => t.fault)).toHaveLength(1);
  expect(its(beside)).toEqual(its(plain));
});

it("no mode is in a new config", () => { expect(JSON.stringify(getDefaultConfig())).not.toMatch(/planner|automatic"/); });

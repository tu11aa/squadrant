// #1307, #1308: goals on the board. The page's own script, against the little DOM it needs.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const goal = (o: object = {}) => ({ id: "g1", scope: "group:shop", text: "Ship", horizon: "day", deadline: "2026-12-23", state: "open", createdAt: 1, carried: 0, history: [], linked: 0, done: 0, daysLeft: 0, leftOver: false, allDone: false, ...o });

function page(goals: object[], tasks: object[] = [], reply: (a: Any) => object = () => ({ ok: true, message: "Goal reached." })) {
  const board = { at: 1, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks, goals, loose: [] };
  const el = (o: object = {}): Any => ({ childNodes: [], focus() {}, ...o });
  const toast = el({ textContent: "", hidden: true, button: undefined as Any, appendChild(this: Any, b: Any) { this.button = b; } });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast, data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const sent: Any[] = [];
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = (path: string, o?: Any) => {
    if (path === "act") sent.push(JSON.parse(o.body).input.action);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(path === "act" ? reply(sent.at(-1)) : { mark: "1" }) });
  };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,M:function(){return M;},render,GACTS,goalChip,goalAt};`)(...Object.values(env)) as Any;
  const chip = () => P.goalChip(P.goalAt("group:shop/g1")) as string;
  const buttons = () => [...chip().matchAll(/<button[^>]*data-gact="(carry|letgo|reach|plan)"[^>]*>/g)].map((m) => `${m[1]}${/\bpri\b/.test(m[0]) ? "!" : ""}`);
  const settle = () => new Promise((r) => setImmediate(r));
  return { P, pl: () => els.pl.__html as string, layer: () => els.layer.__html as string, chip, buttons, toast, sent, settle };
}

describe("Mark reached on a goal", () => {
  it.each([
    ["all done", { linked: 2, done: 2, allDone: true }, ["reach!"]],
    ["all done and late", { linked: 1, done: 1, allDone: true, leftOver: true }, ["reach!", "carry", "letgo"]],
    ["late with open cards", { linked: 1, leftOver: true }, ["carry!", "letgo", "reach"]],
    ["an open child of a done card", { linked: 1, done: 1 }, []],
  ])("offers it first when %s", (_name, o, want) => {
    expect(page([goal(o)]).buttons()).toEqual(want);
  });

  it("is in the edit form of every open goal", () => {
    const x = page([goal()]);
    x.P.S.editg = "group:shop/g1";
    expect(x.chip()).toContain('data-gact="reach"');
  });

  it("counts a goal with all its tasks done in what waits for you", () => {
    expect(page([goal({ linked: 1, done: 1, allDone: true })]).pl()).toContain("1 goal waits for you in shop.");
  });

  it("warns with the names of the open work, and marks it only on the second yes", async () => {
    const x = page([goal({ linked: 1 })], [], (a) => (a.withOpen ? { ok: true, message: "Goal reached." } : { ok: true, message: "Not marked reached.", open: ['t1 "Build it"'] }));
    x.P.GACTS.reach(x.P.goalAt("group:shop/g1"));
    await x.settle();
    expect(x.layer()).toContain('aria-label="Mark &quot;Ship&quot; reached?"');
    expect(x.layer()).toContain("&quot;Build it&quot;");
    expect(x.toast.hidden).toBe(true);
    expect(x.sent).toEqual([{ type: "goal.reach", id: "g1" }]);
  });
});

describe("the goal of a done card", () => {
  const done = { id: "t1", project: "alpha", title: "T", stage: "done", column: "done", light: "none", facts: [], createdAt: 1, updatedAt: 1, endedAt: 1, rollovers: 0, createdBy: { role: "operator" }, goal: "g1", goalId: "g1" };
  it("is plain text, with no picker", () => {
    const x = page([goal()], [done]);
    x.P.S.open = "alpha/t1";
    x.P.render();
    expect(x.layer()).toMatch(/<dt>Goal<\/dt><dd><span class="b p"[^>]*>[^]*?Ship<\/span><\/dd>/);
    expect(x.layer()).not.toContain("data-goalsel");
  });
});

describe("the plan of a goal (#1342)", () => {
  const cards = (n: number, o: object = {}) => Array.from({ length: n }, (_, i) => ({ project: "alpha", id: `t${i + 1}`, title: `T${i + 1}`, through: false, startable: true, ...o }));
  const plan = [
    { n: 1, state: "through", cards: cards(3, { through: true, startable: false }) },
    { n: 2, state: "ready", cards: cards(2) }, { n: 3, state: "waits", cards: cards(1) },
  ];
  const card = (o: object = {}) => ({ id: "t1", project: "alpha", title: "Build it", stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, goal: "g1", goalId: "g1", ...o });

  it("shows nothing on a goal without one", () => {
    const x = page([goal({ linked: 1 })], [card()]);
    expect(x.chip()).not.toMatch(/class="phs"|data-gact="start"/);
    expect(x.pl()).not.toContain(">phase ");
  });

  it("is a mark per phase, and one button that starts the phase that is ready", async () => {
    const x = page([goal({ linked: 6, phases: plan })]);
    expect([...x.chip().matchAll(/class="ph (\w+)"/g)].map((m) => m[1])).toEqual(["through", "ready", "waits"]);
    expect(x.chip()).toContain('title="Phase 2, can start: T1, T2"');
    expect(x.chip()).toMatch(/data-gact="start"[^>]*>[^]*Start phase 2 · 2 cards</);
    x.P.GACTS.start(x.P.goalAt("group:shop/g1"));
    await x.settle();
    expect(x.sent).toEqual([{ type: "goal.start", id: "g1" }]);
  });

  it("has no button while a phase is in work, or when the goal is closed", () => {
    expect(page([goal({ phases: [{ n: 1, state: "running", cards: cards(2, { startable: false }) }] })]).chip()).not.toContain('data-gact="start"');
    expect(page([goal({ state: "reached", phases: plan })]).chip()).not.toContain('class="phs"');
  });

  it("counts in what waits for you from its second phase on", () => {
    expect(page([goal({ phases: plan })]).pl()).toContain("1 goal waits for you in shop.");
    expect(page([goal({ phases: [{ n: 1, state: "ready", cards: cards(2) }] })]).pl()).toContain("Nothing waits for you in shop.");
  });

  it("is on the card, and picked in its drawer under the goal", () => {
    const x = page([goal({ phases: plan })], [card({ step: "2" })]);
    x.P.V.when = "any"; x.P.render();
    expect(x.pl()).toContain(">phase 2</span>");
    x.P.S.open = "alpha/t1"; x.P.render();
    const select = /<select id="d-phase"[^]*?<\/select>/.exec(x.layer())![0];
    expect([...select.matchAll(/<option value="(\d*)"( selected)?>/g)].map((m) => m[1] + (m[2] ? "!" : ""))).toEqual(["", "1", "2!", "3", "4"]);
  });

  it("offers no phase without a goal", () => {
    const x = page([goal({ phases: plan })], [card({ goal: undefined, goalId: undefined })]);
    x.P.S.open = "alpha/t1"; x.P.render();
    expect(x.layer()).not.toContain("d-phase");
  });
});

describe("a goal that waits for its go (t35)", () => {
  it("says until when", () => {
    const at = new Date(2026, 11, 23, 9, 15).getTime();
    expect(page([goal({ run: { at: 1, place: 0, waitsUntil: at } })]).chip()).toContain("Safer plan at 09:15 without your go");
    expect(page([goal({ run: { at: 1, place: 0 } })]).chip()).not.toContain("Safer plan");
  });
});

describe("a late goal on the board", () => {
  it.each([["day", -1, "from yesterday"], ["day", -22, "from 22 days ago"], ["month", -3, "from 3 days ago"]])("says how late it really is (%s, %i)", (horizon, daysLeft, text) => {
    expect(page([goal({ horizon, daysLeft, leftOver: true })]).chip()).toContain(`<span>${text}</span>`);
  });
});

describe("what the board says about tasks", () => {
  it("names a task once, also where the daemon gave its id and its title", async () => {
    const task = { id: "t1", project: "alpha", title: "Build it", stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" } };
    const x = page([goal()], [task], () => ({ ok: true, message: 'Goal reached with work still open: t1 "Build it".' }));
    x.P.GACTS.reach(x.P.goalAt("group:shop/g1"));
    await x.settle();
    expect(x.toast.textContent).toBe('Goal reached with work still open: "Build it".');
  });
});

describe("a closed goal on the board", () => {
  it("is reopened by Undo right after the click", async () => {
    for (const [act, type] of [["reach", "goal.reach"], ["letgo", "goal.let-go"], ["del", "goal.delete"]]) {
      const x = page([goal()]);
      x.P.GACTS[act](x.P.goalAt("group:shop/g1"));
      await x.settle();
      expect(x.sent).toEqual([{ type, id: "g1" }]);
      x.toast.button.onclick();
      expect(x.sent.at(-1)).toEqual({ type: "goal.reopen", id: "g1" });
    }
  });

  it("is reopened from the goal history", () => {
    const x = page([goal({ state: "let-go" })]);
    x.P.GACTS.back();
    expect(x.layer()).toMatch(/data-gact="reopen" data-g="group:shop\/g1">Reopen</);
  });
});

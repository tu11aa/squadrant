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
  const els: Record<string, Any> = { pl: el(), layer: el(), toast, data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: { week: "2026-12-27", month: "2026-12-31" }, starts: {} } }) }) };
  const sent: Any[] = [], on: Record<string, Any> = {};
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener(name: string, f: Any) { on[name] = f; }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = (path: string, o?: Any) => {
    if (path === "act") sent.push(JSON.parse(o.body).input.action);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(path === "act" ? reply(sent.at(-1)) : { mark: "1" }) });
  };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,M:function(){return M;},render,ACTS,GACTS,goalChip,goalAt,openCard,openGoal,closeOne,typeGoal,saveGoal,goalDirty,linked,held,take};`)(...Object.values(env)) as Any;
  const chip = () => P.goalChip(P.goalAt("group:shop/g1")) as string;
  const buttons = () => [...chip().matchAll(/<button[^>]*data-gact="(carry|letgo|reach|plan)"[^>]*>/g)].map((m) => `${m[1]}${/\bpri\b/.test(m[0]) ? "!" : ""}`);
  const settle = () => new Promise((r) => setImmediate(r));
  const escape = () => on.keydown({ key: "Escape", target: { closest: () => null }, preventDefault() {} });
  return { P, escape, pl: () => els.pl.__html as string, layer: () => els.layer.__html as string, chip, buttons, toast, sent, settle };
}

const G = "group:shop/g1";

describe("Mark reached on a goal", () => {
  it.each([
    ["all done", { linked: 2, done: 2, allDone: true }, ["reach!"]],
    ["all done and late", { linked: 1, done: 1, allDone: true, leftOver: true }, ["reach!", "carry", "letgo"]],
    ["late with open cards", { linked: 1, leftOver: true }, ["carry!", "letgo", "reach"]],
    ["an open child of a done card", { linked: 1, done: 1 }, []],
  ])("offers it first when %s", (_name, o, want) => {
    expect(page([goal(o)]).buttons()).toEqual(want);
  });

  it("is in the drawer of every open goal", () => {
    const x = page([goal()]);
    x.P.openGoal(G);
    expect(x.layer()).toContain('data-gact="reach"');
  });

  it("counts a goal with all its tasks done in what waits for you", () => {
    expect(page([goal({ linked: 1, done: 1, allDone: true })]).pl()).toContain("1 goal waits for you in shop.");
  });

  it("warns with the names of the open work, and marks it only on the second yes", async () => {
    const x = page([goal({ linked: 1 })], [], (a) => (a.withOpen ? { ok: true, message: "Goal reached." } : { ok: true, message: "Not marked reached.", open: ['t1 "Build it"'] }));
    x.P.GACTS.reach(x.P.goalAt("group:shop/g1"));
    await x.settle();
    expect(x.layer()).toContain('aria-label="Mark g1 &quot;Ship&quot; reached?"');
    expect(x.layer()).toContain("&quot;Build it&quot;");
    expect(x.toast.hidden).toBe(true);
    expect(x.sent).toEqual([{ type: "goal.reach", id: "g1" }]);
  });
});

describe("the goal of a done card", () => {
  const done = { id: "t1", project: "alpha", title: "T", stage: "done", column: "done", light: "none", facts: [], createdAt: 1, updatedAt: 1, endedAt: 1, rollovers: 0, createdBy: { role: "operator" }, goal: "g1", goalId: "g1" };
  it("has no picker, only its code and the way to it", () => {
    const x = page([goal()], [done]);
    x.P.S.open = "alpha/t1";
    x.P.render();
    expect(x.layer()).toMatch(/<dt>Goal<\/dt><dd><span class="b p"[^>]*>[^]*?<span class="num">g1<\/span> Ship<\/span> <button[^>]*data-openg="group:shop\/g1">Open g1<\/button><\/dd>/);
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

  it("says why a phase cannot start yet, without a button (t94)", () => {
    const x = page([goal({ phases: [plan[0], { n: 2, state: "waits", held: 't3: It needs t1 "<A>" and t2.', cards: cards(1, { startable: false }) }] })]);
    expect(x.chip()).toContain("It needs t1 &quot;&lt;A&gt;&quot; and t2."); expect(x.chip()).toContain('title="Phase 2, cannot start yet: '); expect(x.chip()).not.toContain('data-gact="start"');
  });
  it("a card that builds on another one names it while that is not merged (t94)", () => {
    const lower = (state: string) => card({ id: "t1", title: "Low", pr: { url: "https://github.com/o/r/pull/41", number: 41, state, at: 1 } }), upper = (o: object = {}) => card({ id: "t2", title: "Up", stack: { on: "t1", branch: "b", into: "develop" }, ...o });
    const x = page([goal()], [lower("open"), upper()]);
    expect(x.pl()).toContain("on t1 · #41"); expect(x.pl()).toContain("It goes into develop after that one");
    x.P.openCard("alpha/t2"); expect(x.layer()).toContain("<dt>Builds on</dt>"); x.P.closeOne();
    expect(page([goal()], [lower("merged"), upper()]).pl()).not.toContain("on t1 ·");
    const back = page([goal()], [lower("open"), upper({ column: "progress", stage: "progress", light: "working", doneWord: { at: 1, by: {} }, fixing: { phase: "review", step: "t1, which it builds on, has changed", reason: "Merge it", at: 1, n: 0, below: true } })]).pl();
    expect(back).toContain("Changed below this card"); expect(back).toContain("It is done again after this"); expect(back).not.toContain("of 3");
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

describe("the code of a goal (t64)", () => {
  const card = { id: "t1", project: "alpha", title: "Build it", stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, goal: "g1", goalId: "g1" };
  const code = '<span class="num">g1</span>';

  it("is on the goal, on its cards, in the pickers and in the history", () => {
    const x = page([goal(), goal({ id: "g2", text: "Old", state: "reached" })], [card]);
    expect(x.chip()).toContain(code);
    expect(x.pl()).toMatch(/title="Goal g1: Ship">[^]*?<span class="num">g1<\/span> Ship</);
    x.P.openCard("alpha/t1");
    expect(x.layer()).toMatch(/<option value="[^"]*g1" selected>g1 · Ship<\/option>/);
    x.P.closeOne(); x.P.GACTS.back();
    expect(x.layer()).toContain('<span class="num">g2</span> Old');
  });

  it("opens the goal where the commander names it, and stays text for one that does not exist", () => {
    expect(page([goal()], [card]).P.linked("t1 is for g1, not g9", "alpha")).toBe(
      '<a href="#" data-openc="alpha/t1" title="Build it">t1</a> is for <a href="#" data-openg="group:shop/g1" title="Ship">g1</a>, not g9');
  });
});

describe("one goal in the drawer (t64)", () => {
  const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `Card ${id}`, stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, ...o });
  const mine = { goal: "g1", goalId: "g1" };
  const open = (goals: object[], tasks: object[] = []) => { const x = page(goals, tasks); x.P.openGoal(G); return { ...x, g: () => x.P.goalAt(G) }; };

  it("saves only what was changed, as one action", async () => {
    const x = open([goal({ horizon: "week", deadline: "2026-12-27" })]);
    expect(x.layer()).toMatch(/id="gd-save" disabled/);
    x.P.saveGoal(x.g());
    expect(x.sent).toEqual([]);
    x.P.typeGoal(x.g(), "text", " Ship it "); x.P.typeGoal(x.g(), "deadline", "2026-12-26");
    expect(x.layer()).not.toMatch(/id="gd-save" disabled/);
    x.P.saveGoal(x.g());
    await x.settle();
    expect(x.sent).toEqual([{ type: "goal.edit", id: "g1", text: "Ship it", deadline: "2026-12-26" }]);
    expect(x.P.S.gd).toEqual({});
  });

  it("a period brings its last day, but not over a day that was picked", () => {
    const x = open([goal()]);
    x.P.typeGoal(x.g(), "horizon", "month");
    expect(x.P.S.gd[G]).toMatchObject({ horizon: "month", deadline: "2026-12-31" });
    x.P.typeGoal(x.g(), "horizon", "day");
    expect(x.P.goalDirty(x.g())).toBe(false);
    x.P.typeGoal(x.g(), "deadline", "2026-12-29"); x.P.typeGoal(x.g(), "horizon", "week");
    expect(x.P.S.gd[G]).toMatchObject({ horizon: "week", deadline: "2026-12-29" });
  });

  it("saves a day picked after the period, also when it is the goal's present one", async () => {
    const x = open([goal({ horizon: "week", deadline: "2026-12-27" })]);
    x.P.typeGoal(x.g(), "horizon", "month"); x.P.typeGoal(x.g(), "deadline", "2026-12-27");
    expect(x.layer()).toMatch(/id="gd-day"[^>]*value="2026-12-27"/);
    x.P.saveGoal(x.g()); await x.settle();
    expect(x.sent).toEqual([{ type: "goal.edit", id: "g1", horizon: "month", deadline: "2026-12-27" }]);
    expect(x.P.S.gd).toEqual({});
  });

  it("forgets what was typed back, so that a change made elsewhere is not undone", () => {
    const x = open([goal({ horizon: "week", deadline: "2026-12-27" })]);
    for (const [f, there, back] of [["text", "Other", "Ship"], ["horizon", "month", "week"], ["deadline", "2026-12-25", "2026-12-27"]]) {
      x.P.typeGoal(x.g(), f, there); x.P.typeGoal(x.g(), f, back);
      expect(x.P.S.gd, f).toEqual({});
    }
  });

  it("forgets a draft that the goal has caught up with, and the day that came with it", () => {
    const x = open([goal({ horizon: "week", deadline: "2026-12-27" })]);
    x.P.typeGoal(x.g(), "horizon", "month"); x.P.typeGoal(x.g(), "text", "Mine");
    x.P.take({ mark: "2", data: { board: { ...x.P.M().board, goals: [goal({ horizon: "month", deadline: "2026-12-30" })] }, events: [], ends: {}, starts: {} } }); x.P.render();
    expect(x.P.S.gd).toEqual({ [G]: { text: "Mine" } });
    expect(x.layer()).toMatch(/id="gd-day"[^>]*value="2026-12-30"/);
  });

  it("sends no empty text or day", () => {
    const x = open([goal()]);
    x.P.typeGoal(x.g(), "text", "  "); x.P.saveGoal(x.g());
    x.P.GACTS.undraft(x.g()); x.P.typeGoal(x.g(), "deadline", ""); x.P.saveGoal(x.g());
    expect(x.sent).toEqual([]);
  });

  it("keeps what was typed when it closes, says so on the goal, and keeps it when the save is refused", async () => {
    const x = page([goal()], [], () => ({ ok: false, message: "no" }));
    x.P.openGoal(G); x.P.typeGoal(x.P.goalAt(G), "text", "Ship it"); x.P.closeOne();
    expect(x.layer()).not.toContain("gd-text");
    expect(x.chip()).toContain("not saved");
    expect(x.P.held()).toBeTruthy(); // a new version does not reload the page over it
    x.P.saveGoal(x.P.goalAt(G)); await x.settle();
    x.P.openGoal(G);
    expect(x.layer()).toContain('data-v="Ship it"');
  });

  it("lists its cards by phase, and the dropped ones apart", () => {
    const plan = [{ n: 1, state: "running", cards: [{ project: "alpha", id: "t1", title: "Card t1", through: false, startable: false }] }];
    const x = open([goal({ phases: plan })], [card("t1", { ...mine, step: "1" }), card("t2", mine), card("t3", { ...mine, stage: "dropped", column: "dropped" }), card("t4")]);
    const at = ["Phase 1 ·", 'data-k="gc:alpha/t1"', "Not in the plan · 1", 'data-k="gc:alpha/t2"', "Dropped · 1", 'data-k="gc:alpha/t3"'].map((t) => x.layer().indexOf(t));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
    expect(x.layer()).not.toContain("alpha/t4");
  });

  it("takes a card off, and Undo brings back the goal and the phase", async () => {
    const x = open([goal()], [card("t1", { ...mine, step: "2" })]);
    x.P.ACTS.unlink(x.P.M().by["alpha/t1"]);
    await x.settle();
    x.toast.button.onclick();
    await x.settle();
    expect(x.sent).toEqual([{ type: "task.link", goal: null, id: "t1" }, { type: "task.link", goal: "g1", id: "t1" }, { type: "task.edit", step: "2", id: "t1" }]);
  });

  it("has no way off for a done card: it keeps its goal (#1310)", () => {
    const x = open([goal({ linked: 1, done: 1 })], [card("t1", { ...mine, stage: "done", column: "done", endedAt: 1 })]);
    expect(x.layer()).toContain('data-k="gc:alpha/t1"');
    expect(x.layer()).not.toMatch(/data-act="unlink"|data-phasesel/);
  });

  it("offers the open cards of the group to add, those without a goal first, and says which move", async () => {
    const x = open([goal(), goal({ id: "g2", text: "Other" })], [card("t1", mine), card("t2", { goal: "g2", goalId: "g2" }), card("t3"), card("t4", { stage: "done", column: "done", endedAt: 1 }), card("t5", { parent: "t3" })]);
    x.P.GACTS.addc(x.g());
    expect([...x.layer().matchAll(/data-act="linkto" data-id="([^"]+)"/g)].map((m) => m[1])).toEqual(["alpha/t3", "alpha/t2"]);
    expect(x.layer()).toContain("moves from g2");
    x.P.ACTS.linkto(x.P.M().by["alpha/t2"]);
    await x.settle();
    expect(x.sent).toEqual([{ type: "task.link", goal: "g1", id: "t2" }]);
  });

  it("Escape closes the list of cards first, wherever the focus is, then the drawer", () => {
    const x = open([goal()]);
    x.P.GACTS.addc(x.g());
    x.escape();
    expect([x.P.S.gadd, x.P.S.gop]).toEqual([null, G]);
    x.escape();
    expect(x.P.S.gop).toBeNull();
  });

  it("opens a card over it, and closing the card brings the goal back", () => {
    const x = open([goal()], [card("t1", mine)]);
    x.P.openCard("alpha/t1", true);
    expect(x.layer()).toContain("Back to g1 Ship");
    x.P.closeOne();
    expect(x.layer()).toContain("gd-text");
  });

  it("only reads a goal that is closed", () => {
    const x = open([goal({ state: "reached" })], [card("t1", mine)]);
    expect(x.layer()).toContain('data-gact="reopen"');
    expect(x.layer()).not.toMatch(/gd-text|data-act="unlink"|data-gact="addc"|data-phasesel/);
  });

  it("says where the live check of the whole goal is: none, the newest card, its report, or why there was none", () => {
    expect(open([goal()], [card("t1", mine)]).layer()).toContain("None yet.");
    const live = (id: string, o: object = {}) => card(id, { ...mine, checksGoal: true, stage: "done", column: "done", endedAt: 1, createdAt: Number(id.slice(1)), ...o });
    const row = (tasks: object[]) => /<div class="glive"[^]*?<form/.exec(open([goal()], tasks).layer())![0];
    const two = row([live("t9", { live: { href: "doc/alpha/t9/live-check" }, finished: { note: "16 of 17 hold.", at: 1, check: { liveCheck: "/x/report.md" } } }), live("t2")]);
    expect(two).toContain('data-openc="alpha/t9"');
    expect(two).toMatch(/href="doc\/alpha\/t9\/live-check"[^>]*>[^]*?open the report</);
    expect(two).toContain("16 of 17 hold.");
    expect(row([live("t2", { finished: { note: "n", at: 1, check: { noLiveCheck: "nothing runs" } } })])).toMatch(/No live check was made: nothing runs/);
  });
});

describe("the follow-ups of a goal (t87)", () => {
  const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `Card ${id}`, stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: Number(id.slice(1)), updatedAt: 1, rollovers: 0, createdBy: { role: "daemon" }, ...o });
  const ended = { stage: "done", column: "done", endedAt: 1 }, mine = { goal: "g1", goalId: "g1" };
  const work = [card("t1", { ...mine, ...ended }), card("t2", { ...mine, ...ended, checksGoal: true })];
  const left = (id: string, of = "t1", o: object = {}) => card(id, { followUp: { of, goal: "g1" }, ...o });
  const all = goal({ linked: 2, done: 2, allDone: true });
  const open = (g: object, tasks: object[]) => { const x = page([g, goal({ id: "g2", text: "Next" })], [...work, ...tasks]); x.P.openGoal("group:shop/g1"); return x; };
  const section = (x: ReturnType<typeof page>) => /<div class="glive gfu"[^]*?(?=<form|<dl class="rows")/.exec(x.layer())?.[0] ?? "";

  it("their number stands on the goal, beside Mark reached and when it is reached; none, nothing", () => {
    expect(open(all, [left("t3"), left("t4", "t2")]).chip()).toMatch(/data-openg="group:shop\/g1"[^>]*>[^]*?2 follow-ups open<\/a>[^]*data-gact="reach"/);
    expect(open({ ...all, state: "reached" }, [left("t3")]).chip()).toContain("1 follow-up open</a>");
    for (const none of [[], [left("t3", "t1", ended)], [left("t3", "t1", { goal: "g2", goalId: "g2" })], [left("t3", "t1", { stage: "dropped", column: "dropped" })]]) expect(open(all, none).chip()).not.toContain("follow-up");
  });
  it("the drawer says where each came from, and what was decided about it", () => {
    const h = section(open(all, [left("t3"), left("t4", "t2"), left("t5", "t1", ended), left("t6", "t1", { goal: "g2", goalId: "g2" })]));
    expect(h).toContain("Follow-ups · 2 open");
    const row = (id: string) => new RegExp(`data-k="fu:alpha/${id}"[^]*?(?=data-k="fu:|$)`).exec(h)![0];
    expect(row("t3")).toMatch(/left open by the review of t1[^]*data-act="takein"[^]*data-act="drop"/);
    expect(row("t4")).toContain("found by the live check t2");
    expect(row("t6")).toContain("moved to g2");
    for (const id of ["t5", "t6"]) expect(row(id)).not.toMatch(/data-act="takein"|data-act="drop"/);
    expect(section(open(all, []))).toBe("");
    // Only a goal that Automatic runs starts it and is checked live again.
    expect(h).toContain("they become its next phase.</p>"); expect(h).not.toContain("runs again");
  });
  it("moves one in, or all of them one after the other", async () => {
    const x = open(all, [left("t3"), left("t4")]);
    expect(section(x)).toContain("Move all 2 in");
    x.P.ACTS.takein(x.P.M().by["alpha/t3"]); await x.settle();
    expect(x.sent).toEqual([{ type: "task.link", goal: "g1", id: "t3" }]);
    const y = open(all, [left("t3"), left("t4")]);
    y.P.GACTS.takeall(y.P.goalAt("group:shop/g1")); await y.settle(); await y.settle(); await y.settle();
    expect(y.sent.map((a) => a.id)).toEqual(["t3", "t4"]);
  });
  it("a reached goal keeps them, and says that moving one in opens it again", () => {
    const h = section(open({ ...all, state: "reached" }, [left("t3")]));
    expect(h).toContain("Moving one in opens the goal again"); expect(h).toContain('data-act="takein"');
    expect(section(open({ ...all, state: "let-go" }, [left("t3")]))).not.toContain('data-act="takein"');
  });
  it("the card says whose follow-up it is until it is in that goal, and shows with the goal's cards", () => {
    const x = page([all], [...work, left("t3"), card("t9")]);
    const of = (h: string, id: string) => h.slice(h.indexOf(`data-card="alpha/${id}"`)).split("data-card=")[1] ?? "";
    expect(of(x.pl(), "t3")).toContain("follow-up of g1");
    x.P.S.goal = x.P.goalAt("group:shop/g1"); x.P.render();
    expect(x.pl()).toContain('data-card="alpha/t3"'); expect(x.pl()).not.toContain('data-card="alpha/t9"');
    const y = page([all], [...work, left("t3", "t1", mine)]);
    expect(of(y.pl(), "t3")).not.toContain("follow-up of");
  });
});

describe("the live check, one click away (t64)", () => {
  const card = (o: object = {}) => ({ id: "t1", project: "alpha", title: "Build it", stage: "done", column: "done", light: "none", facts: [], createdAt: 1, updatedAt: 1, endedAt: 1, rollovers: 0, createdBy: { role: "operator" }, goal: "g1", goalId: "g1", ...o });
  const finished = (check: object) => ({ finished: { note: "n", at: 1, for: "operator", check: { at: 1, code: true, ...check } } });
  const live = { live: { href: "doc/alpha/t1/live-check" } };
  const board = (o: object) => { const x = page([goal()], [card(o)]); x.P.V.when = x.P.V.colf.done = "any"; x.P.render(); return x.pl().slice(x.pl().indexOf('data-card="alpha/t1"')); };

  it("is a link on the card that opens the report", () => {
    expect(board({ ...live, ...finished({ liveCheck: "/x" }) })).toMatch(/<a target="_blank"[^>]*href="doc\/alpha\/t1\/live-check"[^>]*>[^]*?live check<\/a>/);
  });
  it("is there once, also while the card waits for the tick", () => {
    const html = board({ stage: "finished", column: "waiting", endedAt: undefined, ...live, ...finished({ liveCheck: "/x", evidence: "green" }) });
    expect(html).toContain("Finished, waits for your tick");
    expect(html.match(/doc\/alpha\/t1\/live-check/g)).toHaveLength(1);
  });
  it("shows a folder without a page in Finder, and says when commits came after it", () => {
    expect(board({ live: { ...live.live, folder: true }, ...finished({ liveCheck: "/x" }) })).toMatch(/data-act="reveal" data-id="alpha\/t1" data-href="doc\/alpha\/t1\/live-check"/);
    expect(board({ ...live, ...finished({ liveCheck: "/x", liveCheckOlder: true }) })).toContain("older live check</a>");
  });
  it("says why there is none, and that one is gone; a card not finished says nothing", () => {
    expect(board(finished({ noLiveCheck: "only docs" }))).toContain('title="only docs">no live check</span>');
    expect(board(finished({ liveCheck: "/x/gone.md" }))).toContain("live check is gone");
    expect(board({ stage: "progress", column: "progress", endedAt: undefined })).not.toContain("live check");
  });
  it("says on the goal and in its drawer what it found, in a word and a colour; only holds is green (t67)", () => {
    const badge = (live?: object) => {
      const x = page([goal({ run: { at: 1, place: 0 }, ...(live ? { live: { project: "alpha", id: "t9", ...live } } : {}) })], [card({ id: "t9", checksGoal: true, live: { href: "doc/alpha/t9/live-check" }, ...finished({ liveCheck: "/x" }) })]);
      x.P.openGoal(G);
      return [x.chip(), /<div class="glive"[^]*?<form/.exec(x.layer())![0]].map((h) => [...h.matchAll(/<span class="b (\w+)"[^>]*>(?:<svg[^]*?<\/svg>)?(holds|partly|does not hold|not made|no result given|before the last cards)<\/span>/g)].map((m) => `${m[1]} ${m[2]}`));
    };
    for (const [live, says] of [[{ result: "holds" }, ["good holds"]], [{ result: "partly" }, ["warn partly"]], [{ result: "does not hold" }, ["crit does not hold"]], [{ result: "not made" }, ["soft not made"]], [{}, ["soft no result given"]], [{ result: "holds", old: true }, ["good holds", "warn before the last cards"]], [undefined, []]] as const) expect(badge(live)).toEqual([says, says]);
  });
  it("is on a goal automatic mode runs: none yet, its card, then its report", () => {
    const run = { run: { at: 1, place: 0 } }, check = (o: object = {}) => card({ id: "t9", checksGoal: true, stage: "progress", column: "progress", endedAt: undefined, light: "working", ...o });
    expect(page([goal()]).chip()).not.toContain("goal live check");
    expect(page([goal(run)]).chip()).toContain("no goal live check yet");
    expect(page([goal(run)], [check()]).chip()).toMatch(/<a href="#"[^>]*data-openc="alpha\/t9"[^>]*>[^]*?goal live check ·&nbsp;\S+<\/a>/);
    expect(page([goal(run)], [check({ live: { href: "doc/alpha/t9/live-check" } })]).chip()).toMatch(/href="doc\/alpha\/t9\/live-check"[^>]*>[^]*?goal live check<\/a>/);
  });
});

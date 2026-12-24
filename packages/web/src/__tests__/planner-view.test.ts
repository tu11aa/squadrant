// #1269: what the board shows and where. VIEW_SCRIPT is the page's own text, run here as it is.
import { describe, expect, it } from "vitest";
import { PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const V = new Function("MOVES", "STAYS", `${VIEW_SCRIPT}; return {model,cardsIn,hiddenWaiting,waitingIn,columnOf,lamp,movesOf,notes,isNews,changedCards,titleOf,dueText,goalsIn,goalOf,kidsOf,childState,ago,boardAge,chatOf};`)(PLANNER_MOVES, PLANNER_STAYS) as Any;

const NOW = new Date(2026, 11, 23, 12).getTime(); // a Wednesday
const HOUR = 36e5;
const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: id, stage: "progress", column: "progress", light: "working", facts: [], rollovers: 0, createdAt: NOW, updatedAt: NOW, createdBy: { role: "operator", via: "board" }, ...o });
const waits = (kind: string, since = NOW) => ({ column: "waiting", waiting: { kind, text: kind, since } });
/** A planning card that asks: it stays where it is. */
const asks = (since = NOW, kind = "question") => ({ stage: "planning", column: "planning", waiting: { kind, text: kind, since } });
const model = (tasks: object[], more: Any = {}) => V.model({
  board: { at: NOW, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop" }, { name: "beta", scope: "group:shop" }, { name: "solo", scope: "project:solo" }], tasks, goals: more.goals ?? [], loose: [] },
  events: more.events ?? [], ends: { week: "2026-12-25", month: "2026-12-31" }, starts: { week: "2026-12-21", month: "2026-12-01" },
});
const view = (o: object = {}) => ({ group: "group:shop", off: {}, when: "any", colf: {}, kids: true, dropped: false, ...o });
const none = { goal: null, fresh: {} };
const ids = (l: { id: string }[]) => l.map((c) => c.id);

describe("groups", () => {
  it("one board per group, and a project without one is its own", () => {
    expect(model([]).groups).toEqual([{ id: "group:shop", name: "shop", projects: ["alpha", "beta"] }, { id: "project:solo", name: "solo", projects: ["solo"] }]);
  });
  it("shows only the cards of the group's projects that are on", () => {
    const m = model([card("t1"), card("t1", { project: "beta" }), card("t1", { project: "solo" })]);
    expect(V.cardsIn(m, "progress", view(), none).length).toBe(2);
    expect(V.cardsIn(m, "progress", view({ off: { beta: 1 } }), none).map((c: Any) => c.project)).toEqual(["alpha"]);
  });
});

describe("filters", () => {
  const m = model([card("t1", { due: "2026-12-23" }), card("t2", { due: "2026-12-25" }), card("t3", { due: "2026-12-30" }), card("t4"), card("t5", { due: "2026-12-01" })]);
  it.each([["today", ["t5", "t1"]], ["week", ["t5", "t1", "t2"]], ["month", ["t5", "t1", "t2", "t3"]], ["any", ["t5", "t1", "t2", "t3", "t4"]]])("%s: by due date, overdue always in, undated only under everything", (when, want) => {
    expect(ids(V.cardsIn(m, "progress", view({ when }), none))).toEqual(want);
  });
  it("a column's own filter wins over the board's, both ways", () => {
    expect(ids(V.cardsIn(m, "progress", view({ when: "today", colf: { progress: "any" } }), none))).toHaveLength(5);
    expect(ids(V.cardsIn(m, "progress", view({ when: "any", colf: { progress: "today" } }), none))).toEqual(["t5", "t1"]);
    expect(ids(V.cardsIn(m, "progress", view({ when: "today", colf: { progress: "follow" } }), none))).toEqual(["t5", "t1"]);
  });
  it("Done goes by the day it was done, newest first", () => {
    const done = (id: string, day: number) => card(id, { column: "done", stage: "done", endedAt: new Date(2026, 11, day, 9).getTime() });
    const d = model([done("t1", 20), done("t2", 23), done("t3", 21), done("t4", 2)]);
    expect(ids(V.cardsIn(d, "done", view({ when: "today" }), none))).toEqual(["t2"]);
    expect(ids(V.cardsIn(d, "done", view({ when: "week" }), none))).toEqual(["t2", "t3"]);
    expect(ids(V.cardsIn(d, "done", view({ when: "month" }), none))).toEqual(["t2", "t3", "t1", "t4"]);
  });
  it("a card just moved, and one being set up, stay whatever the filter", () => {
    const s = model([card("t1"), card("t2", { setup: { steps: [] } }), card("t3")]);
    expect(ids(V.cardsIn(s, "progress", view({ when: "today" }), { goal: null, fresh: { "alpha/t1": 1 } })).sort()).toEqual(["t1", "t2"]);
  });
  it("a card just made shows although its project is off", () => {
    expect(ids(V.cardsIn(model([card("t1"), card("t2")]), "progress", view({ off: { alpha: 1 } }), { goal: null, fresh: { "alpha/t2": 1 } }))).toEqual(["t2"]);
  });
  it("dropped cards only show when Done's filter asks for them", () => {
    const d = model([card("t1", { column: "dropped", stage: "dropped", endedAt: NOW })]);
    expect(V.cardsIn(d, "done", view(), none)).toEqual([]);
    expect(ids(V.cardsIn(d, "done", view({ dropped: true }), none))).toEqual(["t1"]);
  });
});

describe("what waits is never hidden without a sign", () => {
  const m = model([card("t1", waits("question")), card("t2", { ...waits("plan"), project: "beta" }), card("t9", { ...waits("plan"), project: "solo" })]);
  it("the board's filter does not reach Waiting for you", () => {
    expect(V.cardsIn(m, "waiting", view({ when: "today" }), none)).toHaveLength(2);
    expect(V.hiddenWaiting(m, view({ when: "today" }), none, "waiting")).toBe(0);
  });
  it("its own filter, a project that is off and a goal filter are counted", () => {
    expect(V.hiddenWaiting(m, view({ colf: { waiting: "today" } }), none, "waiting")).toBe(2);
    expect(V.hiddenWaiting(m, view({ off: { beta: 1 } }), none, "waiting")).toBe(1);
    expect(V.hiddenWaiting(m, view(), { goal: { id: "g1", scope: "group:shop" }, fresh: {} }, "waiting")).toBe(2);
  });
  it("a planning card that asks passes the board's filter; its column's own filter, a project that is off and a goal are counted there", () => {
    const p = model([card("t1", asks()), card("t2", { stage: "planning", column: "planning" }), card("t3", { ...asks(), project: "beta" })]);
    expect(ids(V.cardsIn(p, "planning", view({ when: "today" }), none))).toEqual(["t1", "t3"]);
    expect(V.hiddenWaiting(p, view({ when: "today" }), none, "planning")).toBe(0);
    const own = view({ colf: { planning: "today" } });
    expect(V.cardsIn(p, "planning", own, none)).toEqual([]);
    expect(V.hiddenWaiting(p, own, none, "planning")).toBe(2);
    expect(V.hiddenWaiting(p, view({ off: { beta: 1 } }), none, "planning")).toBe(1);
    expect(V.hiddenWaiting(p, view(), { goal: { id: "g1", scope: "group:shop" }, fresh: {} }, "planning")).toBe(2);
    expect(V.hiddenWaiting(p, own, none, "waiting")).toBe(0);
    expect(V.waitingIn(p, "group:shop")).toHaveLength(2);
  });
  it("in Planning the open questions come first, the oldest first, then the rest by due date", () => {
    const plain = (id: string, due: string) => card(id, { stage: "planning", column: "planning", due });
    const p = model([plain("t1", "2026-12-30"), card("t2", asks(9)), plain("t3", "2026-12-23"), card("t4", asks(3, "dialog")), card("t5", asks(6))]);
    expect(ids(V.cardsIn(p, "planning", view(), none))).toEqual(["t4", "t5", "t2", "t3", "t1"]);
  });
  it("sorted: questions, plans, lost, finished; the oldest first", () => {
    const s = model([card("t1", waits("finished", 1)), card("t2", waits("lost", 1)), card("t3", waits("plan", 1)), card("t4", waits("question", 5)), card("t5", waits("dialog", 2))]);
    expect(ids(V.cardsIn(s, "waiting", view(), none))).toEqual(["t5", "t4", "t3", "t2", "t1"]);
  });
});

describe("parents only", () => {
  const kid = (id: string, o: object = {}) => card(id, { parent: "t1", ...o });
  it("a parent stands for its child that waits, and nothing is counted as hidden", () => {
    const m = model([card("t1"), kid("t2", waits("question")), kid("t3")]);
    const v = view({ kids: false });
    expect(ids(V.cardsIn(m, "waiting", v, none))).toEqual(["t1"]);
    expect(V.cardsIn(m, "progress", v, none)).toEqual([]);
    expect(V.hiddenWaiting(m, v, none, "waiting")).toBe(0);
  });
  it("a parent in Planning follows the rule of its own question: a child that asks leaves it there, any other reason moves it", () => {
    const plan = { stage: "planning", column: "planning" };
    const v = view({ kids: false, when: "today" });
    const m = model([card("t1", { ...plan }), card("t8", { ...plan, due: "2026-12-23" }), kid("t2", waits("question", 7)), kid("t3", waits("dialog", 4))]);
    expect(ids(V.cardsIn(m, "planning", v, none))).toEqual(["t1", "t8"]);
    expect(V.cardsIn(m, "waiting", v, none)).toEqual([]);
    expect(V.hiddenWaiting(m, v, none, "planning")).toBe(0);
    expect(V.hiddenWaiting(m, view({ kids: false, colf: { planning: "today" } }), none, "planning")).toBe(2);
    const g = model([card("t1", { ...plan }), kid("t2", waits("question")), kid("t3", waits("gave-up"))]);
    expect(ids(V.cardsIn(g, "waiting", v, none))).toEqual(["t1"]);
    expect(V.cardsIn(g, "planning", v, none)).toEqual([]);
  });
  it("a child that waits under a parent that is over is shown itself", () => {
    const m = model([card("t1", { column: "done", stage: "done", endedAt: NOW }), kid("t2", waits("question"))]);
    expect(ids(V.cardsIn(m, "waiting", view({ kids: false }), none))).toEqual(["t2"]);
  });
  it("children are in the order of their steps, 2.2 before 10", () => {
    const m = model([card("t1"), kid("t2", { step: "10" }), kid("t3"), kid("t4", { step: "2.2" }), kid("t5", { step: "2.1" }), kid("t6", { step: "1" })]);
    expect(ids(V.kidsOf(m, m.by["alpha/t1"]))).toEqual(["t6", "t5", "t4", "t2", "t3"]);
  });
});

describe("goals", () => {
  const goal = (id: string, scope: string, o: object = {}) => ({ id, scope, text: id, horizon: "week", state: "open", daysLeft: 2, history: [], ...o });
  const m = model([card("t1", { goalId: "g1" }), card("t2", { goalId: "g1", column: "done", stage: "done", endedAt: 1 }), card("t3", { goalId: "g1", project: "solo" })],
    { goals: [goal("g1", "group:shop"), goal("g1", "project:solo"), goal("g2", "group:shop", { state: "reached" }), goal("g3", "group:shop", { state: "reached", daysLeft: -1 }), goal("g4", "group:shop", { state: "deleted" })] });
  it("the goal filter shows all its cards and pauses the others, also with the same id in another group", () => {
    const o = { goal: m.board.goals[0], fresh: {} };
    const v = view({ when: "today", off: { alpha: 1 }, colf: { done: "today" }, kids: false });
    expect(ids(V.cardsIn(m, "progress", v, o))).toEqual(["t1"]);
    expect(ids(V.cardsIn(m, "done", v, o))).toEqual(["t2"]);
  });
  it("the sidebar keeps a reached goal until its period is over", () => { expect(ids(V.goalsIn(m, "group:shop", "week"))).toEqual(["g1", "g2"]); });
});

describe("the light", () => {
  it.each([
    [{ ...waits("question"), light: "needs" }, "Needs you"], [{ ...waits("finished"), light: "idle" }, "Review"], [{ ...waits("lost"), light: "closed" }, "Closed, can resume"],
    [{ light: "needs", question: { for: "captain" } }, "Asked its captain"], [{ light: "stalled" }, "Stalled"], [{ column: "done" }, "Done"], [{ column: "dropped" }, "Dropped"], [{ column: "backlog", light: "none" }, "No session"],
    [{ setup: { steps: [{ key: "start", state: "running" }] } }, "Being set up"], [{ setup: { steps: [{ key: "start", state: "failed" }] } }, "Interrupted"], [{ setup: { steps: [{ key: "pickup", state: "failed" }] } }, "Cannot pick up"],
  ])("%j", (o, want) => { expect(V.lamp(card("t1", o as object))[0]).toBe(want); });
});

describe("moves", () => {
  it("offers what the door allows, and not what it is known to refuse", () => {
    expect(V.movesOf(card("t1", { column: "backlog" }))).toEqual(["planning", "progress", "done"]);
    expect(V.movesOf(card("t1", { column: "backlog", parent: "t0" }))).toEqual(["progress", "done"]);
    expect(V.movesOf(card("t1", waits("question")))).toEqual(["backlog", "done"]);
    expect(V.movesOf(card("t1", asks()))).toEqual(["progress", "backlog", "done"]);
    expect(V.movesOf(card("t1", waits("plan")))).toContain("progress");
    expect(V.movesOf(card("t1", { setup: { steps: [{ state: "running" }] } }))).toEqual([]);
  });
});

describe("notifications", () => {
  const ev = (seq: number, kind: string, text: string, o: Any = {}) => ({ seq, at: NOW - (10 - seq) * HOUR, project: "alpha", kind, text, by: { role: "crew", via: "daemon" }, task: "t1", ...o });
  const m = model([card("t1", { holder: { role: "crew", name: "pdf" } }), card("t2", { parent: "t1" }), card("t3", { ...waits("dialog", NOW), holder: { role: "crew", name: "guard" } })], { events: [
    ev(1, "task.created", "Created: x", { by: { role: "operator", via: "board" } }), ev(2, "setup.failed", "starting failed: no"), ev(3, "question.asked", "Asks: A or B?"),
    ev(4, "question.asked", "Asks: C?", { task: "t2" }), ev(5, "report.finished", "Finished: all green"), ev(6, "message.delivered", "Message (note) delivered"), ev(7, "chat.asked", "hi"),
  ] });
  it("newest first, by kind, with who; the open dialog is one; chat and deliveries are not", () => {
    expect(V.notes(m).map((n: Any) => [n.kind, n.text])).toEqual([
      ["ask", "crew guard has a dialog open: dialog"], ["done", "crew pdf finished: all green"], ["info", "Asks: C?"], ["ask", "crew pdf asks: A or B?"], ["error", "Starting failed: no"], ["info", "Created: x"],
    ]);
  });
  it("news is what somebody else did since it was last seen", () => {
    const seen = { base: NOW - 9.5 * HOUR, log: NOW - 7.5 * HOUR, cards: {} as Record<string, number> };
    expect(V.notes(m).filter((n: Any) => V.isNews(n, seen)).length).toBe(4);
    seen.cards["alpha/t1"] = NOW;
    expect(V.notes(m).filter((n: Any) => V.isNews(n, seen)).length).toBe(2);
    expect(Object.keys(V.changedCards(m, seen)).sort()).toEqual(["alpha/t2", "alpha/t3"]);
  });
  it("the chat of a project is its own", () => { expect(V.chatOf(m, "alpha")).toHaveLength(1); expect(V.chatOf(m, "beta")).toEqual([]); });
});

it("words for dates and titles", () => {
  expect([["2026-12-22"], ["2026-12-23"], ["2026-12-24"], ["2026-12-27"], ["2027-01-10"]].map(([d]) => V.dueText(d, "2026-12-23"))).toEqual(["overdue", "today", "tomorrow", "Sun", "in 18 days"]);
  expect([10_000, 5 * 6e4, 3 * HOUR, 26 * HOUR, 80 * HOUR].map((ms) => V.ago(NOW - ms, NOW))).toEqual(["now", "5 min", "3 h", "yesterday", "3 days ago"]);
  expect([10_000, 5 * 6e4, 26 * HOUR, 80 * HOUR].map((ms) => V.boardAge(NOW - ms, NOW))).toEqual(["a moment ago", "5 min ago", "yesterday", "3 days ago"].map((a) => `This is the board of ${a}.`));
  expect(V.titleOf("  Fix it\nand more ")).toBe("Fix it");
  expect(V.titleOf(`${"word ".repeat(30)}`)).toMatch(/^word .*word…$/);
});

it("a captain is called what its tab is called", () => {
  const { holderName } = new Function("M", "S", `${VIEW_SCRIPT}${CARD_SCRIPT}; return {holderName};`)(model([]), {}) as Any;
  const held = (role: string) => card("t1", { holder: { role, name: "t1-test-task", agent: "claude" } });
  expect([holderName(held("captain")), holderName(held("crew")), holderName(card("t2"))]).toEqual(["⚓ alpha:t1-test-task", "crew t1-test-task", "nobody"]);
});

it("#1306: a card says what failed and why, with Try again, and no retry where it cannot work", () => {
  const { askHtml, actsHtml } = new Function("M", "S", "MOVES", "COLS", `${VIEW_SCRIPT}${CARD_SCRIPT}; return {askHtml,actsHtml};`)(model([]), { drafts: {}, dialogs: {} }, PLANNER_MOVES, []) as Any;
  const failed = (what: string) => card("t1", { op: { what, failed: "its tab runs 'vim'" }, holder: { role: "captain", name: "t1", agent: "claude" } });
  expect(askHtml(failed("reopen"), "board")).toContain("Resuming failed</div><p style=\"margin:0\">its tab runs 'vim'");
  expect(actsHtml(failed("reopen"), "board")).toContain('data-act="retry"');
  expect(actsHtml(failed("answer"), "board")).not.toContain('data-act="retry"');
  expect(askHtml(card("t1", { closing: { failed: "held" } }), "board")).toContain("Closing failed");
});

it("#1306: an open dialog with no options to pick says why, and keeps Go to its tab", () => {
  const d = (why?: string) => ({ since: 3, options: [], ...(why ? { why } : {}) });
  const render = (c: Any, dialogs: Any) => (new Function("M", "S", "MOVES", "COLS", `${VIEW_SCRIPT}${CARD_SCRIPT}; return askHtml;`)(model([]), { drafts: {}, dialogs }, PLANNER_MOVES, []) as Any)(c, "board") as string;
  const crew = card("t1", { ...waits("dialog", 3), holder: { role: "crew", name: "one", agent: "claude", crewTaskId: "c" } });
  const html = render(crew, { "alpha/t1": d("could not be read") });
  expect(html).toContain("could not be read");
  expect(html).toContain("Go to its tab");
  expect(render(card("t1", { ...waits("dialog", 3), holder: { role: "captain", name: "one", agent: "claude" } }), {})).toContain("can be picked only in its tab");
});

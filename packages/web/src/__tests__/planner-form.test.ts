// #1269: the goal field of the "New card" form. The page's own script, run here against the little DOM it needs.
import { describe, expect, it } from "vitest";
import { PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const goal = (id: string, o: object = {}) => ({ id, scope: "group:shop", text: `goal ${id}`, horizon: "week", state: "open", daysLeft: 2, linked: 0, done: 0, ...o });

function page(goals: object[], projects = [{ name: "alpha", scope: "group:shop", commander: "idle" }, { name: "beta", scope: "group:shop", commander: "idle" }]) {
  const board = { at: 1, today: "2026-12-23", projects, tasks: [], goals, loose: [] };
  const el = (o: object = {}) => ({ childNodes: [], focus() {}, ...o });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el(), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: { week: "2026-12-25", month: "2026-12-31" }, starts: {} } }) }) };
  const on: Record<string, (e: Any) => void> = {};
  const sent: Any[] = [];
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: () => ({ content: { childNodes: [] } }), addEventListener: (k: string, f: (e: Any) => void) => { on[k] = f; }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {} };
  const fetch = (path: string, o?: Any) => {
    if (path === "act") sent.push(JSON.parse(o.body).input.action);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(path === "act" ? { ok: false, message: "no" } : { mark: "1" }) });
  };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,M:function(){return M;},render,newCard,closeOne,GACTS};`)(...Object.values(env)) as Any;

  /** The form as drawn; "" without one. */
  const form = () => /<form class="modal"[^]*?<\/form>/.exec(els.layer.__html)?.[0] ?? "";
  const field = () => /<select id="ng"[^]*?<\/select>/.exec(form())?.[0];
  const picked = () => /<select id="ng" data-v="([^"]*)"/.exec(form())?.[1];
  /** What the browser holds in the fields after a draw, with what the operator then chose. */
  const fill = (o: { t?: string; p?: string; g?: string } = {}) => {
    const m = P.S.modal;
    els.nt = { value: o.t ?? (m.t || "do it"), focus() {} };
    els.np = { value: o.p ?? m.p };
    els.nd = { value: m.d };
    els.nh = { value: m.h };
    els.ns = { checked: m.s };
    if (field()) els.ng = { value: o.g ?? picked() }; else delete els.ng;
  };
  const submit = () => { on.submit!({ preventDefault() {}, target: { id: "newf" } }); return sent.at(-1); };
  const open = () => { P.newCard(); fill(); };
  const plan = (g: object) => { P.GACTS.plan(g); fill(); };
  const change = (o: { p?: string; g?: string }) => { fill(o); on.change!({ target: { getAttribute: () => null, closest: () => true } }); fill(); };
  return { P, form, field, picked, fill, submit, open, plan, change };
}

describe("the goal field of a new card", () => {
  const goals = [goal("g1", { horizon: "day" }), goal("g2"), goal("g3", { state: "reached" }), goal("g4", { scope: "project:solo" })];

  it("lists the open goals of the project's group, No goal first and selected", () => {
    const x = page(goals);
    x.open();
    expect(x.form()).toContain("<span>Goal <small>optional</small></span>");
    expect([...x.field()!.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1])).toEqual(["", "g1", "g2"]);
    expect(x.field()).not.toContain("selected");
    expect(x.submit()).not.toHaveProperty("goal");
  });
  it("is left out without an open goal", () => {
    const x = page([goal("g3", { state: "reached" })]);
    x.open();
    expect(x.field()).toBeUndefined();
  });
  it("sends the picked goal and stays a new card", () => {
    const x = page(goals);
    x.open();
    x.change({ g: "g2" });
    expect(x.form()).toContain("<h2>New card</h2>");
    expect(x.submit()).toMatchObject({ type: "task.create", goal: "g2" });
  });
  it("keeps the goal when the project changes inside the group", () => {
    const x = page(goals);
    x.open();
    x.change({ g: "g2" });
    x.change({ p: "beta" });
    expect(x.picked()).toBe("g2");
  });
  it("falls back to No goal when the kept form moves to a group without it", () => {
    // Goal ids are numbered per group: g1 of one is not g1 of another.
    const x = page([goal("g1"), goal("g1", { scope: "project:solo" })], [{ name: "alpha", scope: "group:shop", commander: "idle" }, { name: "solo", scope: "project:solo", commander: "idle" }]);
    x.open();
    x.change({ g: "g1" });
    x.P.closeOne();
    x.P.V.group = "project:solo";
    x.open();
    expect(x.picked()).toBe("");
    expect(x.submit()).not.toHaveProperty("goal");
  });
  it("keeps the picked goal when closed and reopened", () => {
    const x = page(goals);
    x.open();
    x.fill({ g: "g2" });
    x.P.closeOne();
    x.open();
    expect(x.picked()).toBe("g2");
  });
  it.each(["reached", "let-go", "deleted"])("does not send a goal that was %s meanwhile", (state) => {
    const x = page(goals);
    x.open();
    x.change({ g: "g2" });
    x.P.closeOne();
    x.P.M().board.goals[1].state = state;
    x.open();
    expect(x.picked()).toBe("");
    expect(x.submit()).not.toHaveProperty("goal");
  });
  it("Plan this goal shows its goal picked, and keeps its own draft", () => {
    const x = page(goals);
    x.plan(x.P.M().board.goals[1]);
    expect(x.form()).toContain("<h2>Plan this goal</h2>");
    expect(x.picked()).toBe("g2");
    x.P.closeOne();
    x.open();
    expect(x.form()).toContain("<h2>New card</h2>");
    expect(x.picked()).toBe("");
    x.P.closeOne();
    x.plan(x.P.M().board.goals[1]);
    expect(x.submit()).toMatchObject({ goal: "g2", start: true, difficulty: "hard" });
  });
});

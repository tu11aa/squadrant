// t36: every card shows its number, and the bar has a search that finds a card whatever the filters hide.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `card ${id}`, stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, ...o });

function page(tasks: object[]) {
  const board = { at: 1, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }, { name: "solo", scope: "project:solo", commander: "idle" }], tasks, goals: [], loose: [] };
  const el = (o: object = {}): Any => ({ childNodes: [], focus() {}, ...o });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el(), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: () => ({ content: { childNodes: [] } }), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch: () => new Promise(() => {}), localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,render,openCard,ACTS};`)(...Object.values(env)) as Any;
  const search = (q: string) => { P.S.q = q; P.render(); };
  /** The cards on the board, by their key. */
  const shown = () => [...(els.pl.__html as string).matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]).sort();
  return { P, search, shown, pl: () => els.pl.__html as string, layer: () => els.layer.__html as string };
}

describe("the card number", () => {
  it("is on every card, in the drawer's sub-cards and in the dropped list", () => {
    const { P, pl, layer } = page([card("t1"), card("t2", { parent: "t1" }), card("t3", { stage: "dropped", column: "dropped", endedAt: 1 })]);
    expect(pl()).toContain('<span class="num">t1</span> card t1');
    P.openCard("alpha/t1");
    expect(layer()).toContain('<span class="num">t2</span> card t2');
    P.S.open = null;
    P.ACTS.dropped();
    expect(layer()).toContain('<span class="num">t3</span> card t3');
  });
});

describe("search", () => {
  const tasks = [card("t3", { title: "Send invoices" }), card("t30", { title: "Login page" }), card("t4", { title: "Invoice PDF", column: "done", stage: "done", endedAt: 1 }),
    card("t5", { title: "old invoice", column: "dropped", stage: "dropped", endedAt: 1 }), card("t6", { title: "step: invoice mail", parent: "t3" })];

  it("has a box in the bar", () => {
    expect(page(tasks).pl()).toMatch(/<input id="pl-q" type="search"/);
  });

  it("finds by words of the title, in any case", () => {
    const { search, shown } = page(tasks);
    search("  INVOICE ");
    expect(shown()).toEqual(["alpha/t3", "alpha/t4", "alpha/t5", "alpha/t6"]);
  });

  it.each(["t3", "3", "#3", "T3"])("finds card number %s, not t30", (q) => {
    const { search, shown } = page(tasks);
    search(q);
    expect(shown()).toEqual(["alpha/t3"]);
  });

  it("pauses every filter, and gives them back when cleared", () => {
    const { P, search, shown, pl } = page(tasks);
    Object.assign(P.V, { when: "today", off: { alpha: 1 }, kids: false, colf: { done: "today" } });
    P.render();
    expect(shown()).toEqual([]);
    search("invoice");
    expect(shown()).toEqual(["alpha/t3", "alpha/t4", "alpha/t5", "alpha/t6"]);
    expect(pl()).toContain("All filters are paused");
    search("");
    expect(shown()).toEqual([]);
    expect(pl()).not.toContain("All filters are paused");
  });

  it("does not report a card it did not match as hidden by a filter", () => {
    const { search, pl } = page([card("t1", { column: "waiting", stage: "progress", waiting: { kind: "plan", text: "", since: 1 } })]);
    search("nothing like it");
    expect(pl()).not.toContain('data-act="unhide"');
  });

  it("says when the match is on another board", () => {
    const { search, pl } = page([card("t9", { project: "solo" })]);
    search("t9");
    expect(pl()).toContain("Also on solo: 1");
  });
});

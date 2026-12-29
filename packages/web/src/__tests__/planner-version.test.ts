// An open Planner tab loads the page again when the dashboard serves a newer one, never over typed text.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { createPlannerPanel } from "../planner/panel.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function page(saved = new Map<string, string>()) {
  const board = { at: 1, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks: [], goals: [], loose: [] };
  const el = (x: object = {}): Any => ({ childNodes: [], focus() {}, ...x });
  const data = { mark: "1", page: "old", data: { board, events: [], ends: {}, starts: {} } };
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ hidden: true }), data: el({ textContent: JSON.stringify(data) }) };
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: () => ({ content: { childNodes: [] } }), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = () => new Promise(() => {});
  let reloads = 0;
  const location = { reload: () => { reloads++; } };
  const sessionStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) };
  const env = { sessionStorage, MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, location, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,render,take};`)(...Object.values(env)) as Any;
  const read = (build: string) => { P.take({ mark: "1", page: build }); P.render(); };
  return { P, read, reloads: () => reloads, pl: () => els.pl.__html as string };
}

describe("an open board after an update", () => {
  it("stays while the dashboard serves the same page", () => {
    const { read, reloads } = page();
    read("old");
    expect(reloads()).toBe(0);
  });

  it("loads the newer page when nothing is open or typed", () => {
    const { read, reloads } = page();
    read("new");
    expect(reloads()).toBe(1);
  });

  it("waits while text is typed, says so, and loads once it is gone", () => {
    const { P, read, reloads, pl } = page();
    P.S.drafts["chat:alpha"] = "half a sentence";
    read("new");
    expect(reloads()).toBe(0);
    expect(pl()).toContain("New version");
    P.S.drafts["chat:alpha"] = "";
    P.render();
    expect(reloads()).toBe(1);
  });

  it.each([
    ["a new card that was closed unsaved", { draft: { t: "x" } }],
    ["an edited done.yaml", { yaml: { alpha: { text: "pre: []" } } }],
    ["a search", { q: "parser" }],
    ["an open card", { logOpen: true }],
  ])("waits for %s", (_name, state) => {
    const { P, read, reloads } = page();
    Object.assign(P.S, state);
    read("new");
    expect(reloads()).toBe(0);
  });

  it("loads the newer page from the Report view, and comes back to it with the same dates", () => {
    const saved = new Map<string, string>();
    const before = page(saved);
    Object.assign(before.P.S, { view: "report", rwhen: "range", rfrom: "2026-12-20", rto: "2026-12-22" });
    before.read("new");
    expect(before.reloads()).toBe(1);
    expect(page(saved).P.S).toMatchObject({ view: "report", rwhen: "range", rfrom: "2026-12-20", rto: "2026-12-22" });
    expect(page(saved).P.S.view).toBe("board");
  });

  it.each([
    ["the settings", { view: "settings" }],
    ["a search of the runs", { view: "report", rq: "parser" }],
    ["an open run", { view: "report", run: 1 }],
  ])("waits for %s", (_name, state) => {
    const { P, read, reloads } = page();
    Object.assign(P.S, state);
    read("new");
    expect(reloads()).toBe(0);
  });

  it("tells the dashboard around it whether something is typed", () => {
    const { P } = page();
    const held = (globalThis as Any).sqHeld as () => boolean;
    expect(held()).toBe(false);
    P.S.q = "parser";
    expect(held()).toBe(true);
  });

  it("is named the same in the page and in every read, also when the daemon does not answer", async () => {
    const panel = createPlannerPanel({ call: () => Promise.reject(new Error("down")), reveal() {} });
    const html = String(await panel.page());
    expect(html).toMatch(/"error":"down","page":"[\w-]{20,}"/);
  });
});

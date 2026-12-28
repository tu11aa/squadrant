// t47: every "Go to its tab" starts programs in the daemon, so clicks on one card wait for the first. The page's own script, against the little DOM it needs.
import { expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const card = (id: string) => ({ id, project: "alpha", title: `card ${id}`, stage: "progress", column: "progress", light: "working", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" } });

function page() {
  const board = { at: 1, today: "2026-12-28", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks: [card("t1"), card("t2")], goals: [], loose: [] };
  const el = (o: object = {}): Any => ({ childNodes: [], focus() {}, ...o });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ textContent: "", hidden: true }), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const asked: { id: string; answer: (ok: boolean) => void }[] = [];
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: () => ({ content: { childNodes: [] } }), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = (path: string, o?: Any) => path === "act"
    ? new Promise((done) => { asked.push({ id: JSON.parse(o.body).input.id, answer: (ok) => done({ json: () => Promise.resolve({ ok, message: ok ? "Its tab is in front." : "No tab." }) }) }); })
    : Promise.resolve({ ok: true, json: () => Promise.resolve({ mark: "1" }) });
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {M:function(){return M;},ACTS};`)(...Object.values(env)) as Any;
  return { click: (id: string) => P.ACTS.tab(P.M().by[`alpha/${id}`]), asked, toast: els.toast };
}
const settled = () => new Promise((r) => setTimeout(r, 0));

it.each([true, false])("asks once per card until the answer is in (answered ok: %s)", async (ok) => {
  const { click, asked, toast } = page();
  for (let i = 0; i < 20; i++) click("t1");
  click("t2");
  expect(asked.map((a) => a.id)).toEqual(["t1", "t2"]);

  asked[0].answer(ok);
  await settled();
  expect(toast.textContent).toBe(ok ? "Its tab is in front." : "No tab.");
  click("t1");
  click("t2");
  expect(asked.map((a) => a.id)).toEqual(["t1", "t2", "t1"]);
});

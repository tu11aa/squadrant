// #1320: what a card shows while its captain is compacted, and after a compact that failed.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function page(o: object) {
  const c = {
    id: "t1", project: "alpha", title: "card t1", stage: "progress", column: "progress", light: "idle", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" },
    holder: { role: "captain", name: "t1-big", agent: "claude" }, plan: { note: "n", at: 1, acceptedAt: 2, handoff: "start <at> the parser" }, ...o,
  };
  const board = { at: 1, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks: [c], goals: [], loose: [] };
  const el = (x: object = {}): Any => ({ childNodes: [], focus() {}, ...x });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ hidden: true }), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = () => new Promise(() => {});
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,render,openCard};`)(...Object.values(env)) as Any;
  return { P, pl: () => els.pl.__html as string, layer: () => els.layer.__html as string };
}

describe("a captain's compact on the card", () => {
  it("says Compacting while it runs, then the session's own light", () => {
    expect(page({ op: { what: "compact", at: 1, by: { role: "operator" } } }).pl()).toContain("Compacting");
    expect(page({ light: "working" }).pl()).not.toContain("Compacting");
  });

  it("says why it failed and offers no Try again", () => {
    const html = page({ op: { what: "compact", at: 1, by: { role: "operator" }, failed: "no module answered" }, facts: ["action-failed"] }).pl();
    expect(html).toContain("Compacting failed");
    expect(html).toContain("no module answered");
    expect(html).not.toContain('data-act="retry"');
  });

  it("shows the handoff in the drawer", () => {
    const { P, layer } = page({});
    P.openCard("alpha/t1");
    expect(layer()).toContain("<dt>Handoff</dt><dd>start &lt;at&gt; the parser</dd>");
  });

  it("says in the drawer that there is no plan, and why; the badge has the short name of the model (t73)", () => {
    const { P, pl, layer } = page({ plan: { note: "", skipped: "one <label>", at: 1, acceptedAt: 1 }, holder: { role: "captain", name: "t1-big", agent: "claude", model: "claude-fable-5-2" } });
    expect(pl()).toContain("captain · fable-5-2");
    P.openCard("alpha/t1");
    expect(layer()).toContain("<dt>Plan</dt><dd>Builds without one: one &lt;label&gt;</dd>");
  });
});

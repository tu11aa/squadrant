// #1327: two cards become one on the board. The page's own script, against the little DOM it needs.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const gh = (n: number) => ({ url: `https://github.com/o/r/issues/${n}`, key: `#${n}` });
const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `card ${id}`, stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: Number(id.slice(1)), updatedAt: Number(id.slice(1)), rollovers: 0, createdBy: { role: "operator" }, ...o });
const started = { stage: "progress", column: "progress", light: "working", holder: { role: "captain", name: "x", agent: "claude" } };

function page(tasks: object[]) {
  const on: Record<string, Any> = {};
  const board = { at: 1, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }, { name: "beta", scope: "group:shop", commander: "idle" }], tasks, goals: [], loose: [] };
  const el = (o: object = {}): Any => ({ childNodes: [], focus() {}, appendChild() {}, ...o });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ textContent: "", hidden: true }), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const sent: Any[] = [];
  const reply = { ok: true, message: "ok" } as Any;
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener(k: string, f: Any) { (on[k] ??= []).push(f); }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = (path: string, o?: Any) => {
    if (path === "act") sent.push(JSON.parse(o.body).input.action);
    if (path.startsWith("task/")) return new Promise(() => {});
    return Promise.resolve({ ok: true, json: () => Promise.resolve(path === "act" ? reply : { mark: "1" }) });
  };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,M:function(){return M;},render,openCard,ACTS,mergeable,mergeGets,staysFirst};`)(...Object.values(env)) as Any;
  const c = (id: string) => P.M().by[`alpha/${id}`];
  const submit = async () => { for (const f of on.submit) f({ target: { id: "mergef" }, preventDefault() {} }); await new Promise((r) => setImmediate(r)); };
  return { P, c, submit, reply, sent, layer: () => els.layer.__html as string };
}

describe("merge with another card", () => {
  const tasks = () => [
    card("t1", { tickets: [gh(1), gh(2)], links: [{ url: "https://x.y", at: 1 }] }), card("t2", { tickets: [gh(2)], ...started }), card("t3"), card("t4", { parent: "t3" }),
    card("t5", { stage: "done", column: "done", endedAt: 1 }), card("t6", { project: "beta" }),
  ];
  it("offers the open cards of the project on its level, those with the same ticket first", () => {
    const { P, c, layer } = page(tasks());
    expect(P.mergeable(P.M(), c("t1"), "").map((x: Any) => x.id)).toEqual(["t2", "t3"]);
    expect(P.mergeable(P.M(), c("t1"), "t3").map((x: Any) => x.id)).toEqual(["t3"]);
    expect(P.mergeable(P.M(), c("t4"), "")).toEqual([]);
    P.ACTS.merge(c("t1"));
    expect(layer()).toMatch(/card t2.*same ticket #2.*card t3/s);
  });
  it("keeps the card that was started, else the older one; the operator can swap them", async () => {
    const { P, c, submit, sent, layer } = page(tasks());
    expect([P.staysFirst(c("t1"), c("t2")), P.staysFirst(c("t2"), c("t1")), P.staysFirst(c("t1"), c("t3"))]).toEqual([false, true, true]);
    P.ACTS.merge(c("t1")); P.ACTS.mergepick(c("t2"));
    expect(layer()).toContain("t2 gets the text of t1 under its own, the ticket #1 and its links and files.");
    P.ACTS.mergeswap();
    expect(layer()).toContain("t1 gets the text of t2 under its own.");
    P.ACTS.mergeswap();
    await submit();
    expect(sent).toEqual([{ type: "task.merge", id: "t1", into: "t2" }]);
    expect(P.S.merging).toBe(null);
    expect(P.S.open).toBe("alpha/t2");
  });
  it("stays open with what was picked when the daemon refuses", async () => {
    const x = page(tasks());
    Object.assign(x.reply, { ok: false, message: "t2 was started" });
    x.P.ACTS.merge(x.c("t2")); x.P.ACTS.mergepick(x.c("t3"));
    await x.submit();
    expect(x.P.S.merging).toMatchObject({ key: "alpha/t2", other: "alpha/t3" });
  });
  it("shows on the dropped card where its work went", () => {
    const { P, layer } = page([card("t1"), card("t2", { stage: "dropped", column: "dropped", endedAt: 1, mergedInto: "t1" })]);
    P.ACTS.dropped();
    expect(layer()).toContain("merged into t1");
    P.openCard("alpha/t2");
    expect(layer()).toMatch(/<dt>Merged into<\/dt><dd><a [^>]*data-openc="alpha\/t1">t1 card t1</);
  });
});

// What the board shows of the Done workflow: the steps before they run, while they run, and when one stopped.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const check = { at: 1, code: true, cwd: "/w", sha: "abc", evidence: "green", noLiveCheck: "docs <only>" };
const card = (o: object = {}) => ({ id: "t1", project: "alpha", title: "card t1", stage: "progress", column: "waiting", light: "closed", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, holder: { role: "captain", name: "t1-x", side: "t1-x", agent: "claude" }, finished: { note: "ok", at: 1, for: "operator", check }, waiting: { kind: "finished", text: "ok", since: 1 }, ...o });
const step = (name: string, state: string, o: object = {}) => ({ name, state, run: "x", timeoutMs: 1, ...o });
const running = { column: "done", waiting: undefined, finishing: { at: 1, by: {}, steps: [step("Push", "ok"), step("Wait for CI", "running"), step("Merge", "waiting")] } };
const stopped = { waiting: { kind: "workflow", text: "Wait for CI: exit 1: <red>", since: 1 }, finishing: { at: 1, by: {}, steps: [step("Push", "ok"), step("Wait for CI", "failed", { reason: "exit 1: <red>" })] } };

function page(c: object, project: object = { workflow: ["Push", "Merge"] }, stored: Record<string, string> = {}) {
  const board = { at: 1, today: "2026-12-24", projects: [{ name: "alpha", scope: "group:shop", commander: "idle", ...project }], tasks: [c], goals: [], loose: [] };
  const el = (o: object = {}): Any => ({ childNodes: [], focus() {}, ...o });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ appendChild() {} }), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const sent: Any[] = [], on: Record<string, (e: Any) => void> = {};
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener: (k: string, f: (e: Any) => void) => { on[k] = f; }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const json = (v: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(v) });
  const fetch = (path: string, o?: Any) => { if (path === "act") { sent.push(JSON.parse(o.body).input.action); return json({ ok: true, message: "ok" }); } return json({ mark: "1" }); };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: (k: string) => stored[k] ?? null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,M:function(){return M;},render,ACTS,move};`)(...Object.values(env)) as Any;
  P.render();
  const column = (id: string) => new RegExp(`<section class="col[^"]*" data-col="${id}"[^]*?</section>`).exec(els.pl.__html)?.[0] ?? "";
  const dialog = () => /<form class="modal" id="endf"[^]*?<\/form>/.exec(els.layer.__html ?? "")?.[0] ?? "";
  const confirm = () => on.submit!({ preventDefault() {}, target: { id: "endf" } });
  return { P, c: () => P.M().by["alpha/t1"], sent, column, dialog, confirm };
}

describe("a finished card", () => {
  it("shows what was found, and why there was no live check", () => {
    const h = page(card()).column("waiting");
    expect(h).toContain("Evidence green");
    expect(h).toContain("Why no live check: docs &lt;only&gt;");
    expect(page(card({ finished: { note: "ok", at: 1, for: "operator" } })).column("waiting")).toContain("Its work was not checked");
    expect(page(card({ finished: { note: "ok", at: 1, for: "operator" } }), {}).column("waiting")).not.toContain("not checked");
  });
});

describe("what a card holds (t37)", () => {
  const plan = { column: "waiting", light: "idle", stage: "planning", finished: undefined, waiting: { kind: "plan", text: "two steps", since: 1 }, plan: { note: "two steps", at: 1 } };
  it("shows a chip per related card with its number, title and light, which opens it", () => {
    const h = page(card({ relatedCards: [{ id: "t34", title: "Goal <plan>", column: "waiting", stage: "progress", light: "idle", waiting: { kind: "question", text: "?", since: 1 } }] })).column("waiting");
    const chip = /<a href="#" class="b k rel"[^>]*>.*?<\/a>/.exec(h)?.[0] ?? "";
    expect(chip).toContain('data-openc="alpha/t34"');
    expect(chip).toContain("t34");
    expect(chip).toContain("Goal &lt;plan&gt;");
    expect(chip).toContain("Needs you");
  });
  it("has Plan and Prototype on a ready plan, each only when it is there", () => {
    const both = page(card({ ...plan, planDocs: { plan: "doc/alpha/t1/plan", proto: "doc/alpha/t1/proto/index.html" } })).column("waiting");
    expect(both).toMatch(/<a class="btn sm" target="_blank" href="doc\/alpha\/t1\/plan">Plan<\/a>/);
    expect(both).toMatch(/href="doc\/alpha\/t1\/proto\/index.html">Prototype<\/a>/);
    const one = page(card({ ...plan, planDocs: { plan: "doc/alpha/t1/plan" } })).column("waiting");
    expect(one).not.toContain(">Prototype</a>");
    expect(page(card(plan)).column("waiting")).not.toContain(">Plan</a>");
  });
});

describe("pressing Done", () => {
  it("shows the steps first, also when the sessions question was answered for good", () => {
    const p = page(card(), undefined, { "sq-planner-close": '{"done":true}' });
    p.P.ACTS.done(p.c());
    expect(p.dialog()).toContain("<li>Push</li><li>Merge</li>");
    expect(p.dialog()).not.toContain("endclose");
    expect(p.sent).toEqual([]);
    p.confirm();
    expect(p.sent).toEqual([{ type: "task.done", id: "t1" }]);
  });
  it("can leave the steps out", () => {
    const p = page(card());
    p.P.ACTS.done(p.c()); p.P.ACTS.endplain();
    expect(p.dialog()).not.toContain("<li>Push</li>");
    p.confirm();
    expect(p.sent).toEqual([{ type: "task.done", id: "t1", noWorkflow: true }]);
  });
  it.each([
    ["the work was not reported", card({ finished: undefined, waiting: undefined, column: "progress" }), undefined, "has not reported the work finished"],
    ["the file is bad", card(), { workflowError: "done.yaml: no" }, "done.yaml: no"],
  ])("says why the steps cannot run when %s", (_n, c, project, says) => {
    const p = page(c, project);
    p.P.ACTS.done(p.c());
    expect(p.dialog()).toContain(says);
    p.confirm();
    expect(p.sent).toEqual([{ type: "task.done", id: "t1", noWorkflow: true }]);
  });
  it.each([["no workflow", card(), {}], ["no code", card({ finished: { note: "ok", at: 1, for: "operator", check: { at: 1, code: false, cwd: "/w" } } }), undefined]])("goes straight through with %s", (_n, c, project) => {
    const p = page(c, project);
    p.P.ACTS.done(p.c());
    expect(p.dialog()).toBe("");
    expect(p.sent).toEqual([{ type: "task.done", id: "t1" }]);
  });
});

describe("while the steps run", () => {
  it("the card stands dashed in Done, whatever the time filter, and is not called done", () => {
    const h = page(card(running)).column("done");
    expect(h).toContain('class="card going"');
    expect(h).toContain("Finishing");
    expect(h).toMatch(/class="run"><i><\/i><span><b>Wait for CI/);
    expect(h).not.toContain("waits for your tick");
    expect(h).not.toContain('data-act="done"');
  });
  it("a step that stopped is shown with its reason and the ways on", () => {
    const p = page(card(stopped)), h = p.column("waiting");
    expect(h).toContain('class="card going fail"');
    expect(h).toContain("exit 1: &lt;red&gt;");
    for (const a of ["retry", "plain"]) expect(h).toContain(`data-act="${a}"`);
    p.P.move(p.c(), "done");
    expect(p.sent).toEqual([{ type: "task.done", id: "t1" }]);
    p.P.ACTS.plain(p.c());
    expect(p.sent.at(-1)).toEqual({ type: "task.done", id: "t1", noWorkflow: true });
  });
  it.each([["lost", "resume"], ["gave-up", "drop"]])("a session that is %s in its step can be helped from the card", (kind, act) => {
    expect(page(card({ ...running, column: "waiting", waiting: { kind, text: "x", since: 1 } })).column("waiting")).toContain(`data-act="${act}"`);
  });
});

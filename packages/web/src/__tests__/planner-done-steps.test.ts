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
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,M:function(){return M;},render,ACTS,move,movesOf,lamp};`)(...Object.values(env)) as Any;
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
  it("without code: what lay in the project's own checkout, and what its session said (t51)", () => {
    const left = (l?: object) => page(card({ finished: { note: "ok", at: 1, for: "operator", check: { at: 1, code: false, cwd: "/p", ...(l ? { left: l } : {}) } } })).column("waiting");
    expect(left({ says: "1 file not committed (a&b)", why: "<notes>" })).toMatch(/No code<[^]*Left in the project's own checkout: 1 file not committed \(a&amp;b\)\. The session says: &lt;notes&gt;/);
    expect(left()).not.toContain("Left in");
  });
});

describe("a card whose session is on more work (#1318)", () => {
  const more = { at: 2, words: "also an export" };
  it("reads as work: no finished box and no Done button, and its steps before review do not show", () => {
    const x = page(card({ column: "progress", waiting: undefined, light: "working", more }));
    expect(x.P.lamp(x.c())[0]).toBe("Working");
    expect(x.column("progress")).toContain("card t1");
    expect(x.column("progress")).not.toMatch(/waits for your tick|data-act="done"/);
    const y = page(card({ ...stopped, column: "progress", waiting: undefined, light: "working", more, finishing: { ...stopped.finishing, phase: "pre" } }));
    expect(y.P.lamp(y.c())[0]).toBe("Working");
    expect(y.column("progress")).not.toMatch(/card going|data-act="retry"/);
  });
});

describe("a card automatic mode parked (t35)", () => {
  it("says so in its light, gives the reason, and offers to go on", () => {
    const x = page(card({ light: "idle", finished: undefined, parked: { at: 1, reason: "the merge <failed>", by: {} }, waiting: { kind: "parked", text: "the merge <failed>", since: 1 } }));
    expect(x.P.lamp(x.c())[0]).toBe("Parked");
    const h = x.column("waiting");
    expect(h).toContain("the merge &lt;failed&gt;"); expect(h).toMatch(/data-act="retry"[^>]*>[^]*?Go on with it/);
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
    expect(chip).toContain("·&nbsp;Needs&nbsp;you"); // t79: the state never breaks or gets cut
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

describe("a card that is moving", () => {
  const pre = { column: "waiting", waiting: undefined, finishing: { at: 1, by: {}, phase: "pre", steps: [step("Push", "ok"), step("Wait for CI", "running")] } };
  it("before review stands dashed in Waiting for you with its steps, and does not count there", () => {
    const p = page(card(pre)), h = p.column("waiting");
    expect(h).toContain('class="card going"');
    expect(h).toContain("Before review · step 3 of 3");
    expect(h).toMatch(/class="ok"><i><\/i><span><b>Local gate<\/b><em class="who">daemon<\/em>/);
    expect(h).toMatch(/class="run"><i><\/i><span><b>Wait for CI<\/b><em class="who">daemon<\/em>/);
    expect(h).toContain('<span class="n">0</span>');
    expect(p.P.lamp(p.c())[0]).toBe("Before review");
    expect(h).not.toContain("waits for your tick");
    expect(h).not.toContain('data-act="done"');
    expect(p.P.movesOf(p.c())).toEqual(["backlog", "progress", "done"]);
  });
  it("of Done says how far it is in the same way, and who does a step for the session", () => {
    const h = page(card({ column: "done", waiting: undefined, finishing: { at: 1, by: {}, steps: [step("Push", "ok"), { name: "Ask", state: "running", session: "Ask for a review.", timeoutMs: 1 }, step("Merge", "waiting")] } })).column("done");
    expect(h).toContain("Done · step 2 of 3");
    expect(h).toMatch(/class="run"><i><\/i><span><b>Ask<\/b><em class="who">captain<\/em>/);
    expect(h).not.toContain("Local gate");
    expect(h).toContain('<span class="n">0</span>');
  });
  it("at its start is drawn by the same piece", () => {
    const setup = { by: { role: "operator" }, as: "captain", steps: [{ key: "saved", who: "operator", state: "ok" }, { key: "judge", who: "commander", state: "ok" }, { key: "start", who: "daemon", state: "running" }, { key: "pickup", who: "captain", state: "waiting" }] };
    const h = page(card({ stage: "planning", column: "planning", waiting: undefined, finished: undefined, holder: undefined, light: "none", setup })).column("planning");
    expect(h).toContain('class="card pend"');
    expect(h).toContain("Start · step 3 of 4");
    expect(h).toMatch(/class="ok"><i><\/i><span><b>Card saved<\/b><em class="who">you<\/em>/);
    expect(h).toMatch(/class="run"><i><\/i><span><b>Start a captain to plan it<\/b><em class="who">daemon<\/em>/);
    expect(h).toMatch(/class="wait"><i><\/i><span><b>Pick up the card<\/b><em class="who">captain<\/em>/);
    expect(h).toContain('<span class="n">0</span>');
  });
  it("a step that stopped counts again, and says where it stopped", () => {
    const h = page(card({ ...stopped, finishing: { ...stopped.finishing, phase: "pre" } })).column("waiting");
    expect(h).toContain("Before review · stopped at step 3 of 3");
    expect(h).toContain('<span class="n">1</span>');
    expect(h).toContain("Stopped");
  });
  it("says that an earlier done still stands", () => {
    expect(page(card({ ...pre, doneWord: { at: 1, by: {} } })).column("waiting")).toContain("You said done. Done goes on when these are through.");
  });
});

describe("a step that failed and went back to the session", () => {
  const fixing = { column: "progress", waiting: undefined, finished: undefined, light: "working", fixing: { phase: "pre", step: "Wait for CI", reason: "exit 1: <red>", at: 1, n: 2 } };
  it("shows in In progress what stopped, who was told and how often", () => {
    const p = page(card(fixing)), h = p.column("progress");
    expect(h).toContain("Before review stopped: Wait for CI");
    expect(h).toContain("exit 1: &lt;red&gt;");
    expect(h).toContain("was told and works on it · failure 2 of 3");
    expect(h).not.toContain("You said done");
    expect(p.P.lamp(p.c())[0]).toBe("Fixing");
    expect(h).toContain('<span class="n">1</span>');
  });
  it("does not say that the session was told while the message has not reached it", () => {
    expect(page(card({ ...fixing, last: { from: "daemon", state: "not-delivered", at: 1 } })).column("progress")).toContain("could not be told yet · failure 2 of 3");
    expect(page(card({ ...fixing, last: { from: "daemon", state: "pending", at: 1 } })).column("progress")).toContain("is being told · failure 2 of 3");
  });
  it("after a failed Done says that Done goes on, and after a conflict what moved", () => {
    expect(page(card({ ...fixing, fixing: { ...fixing.fixing, phase: "done", step: "Merge" }, doneWord: { at: 1, by: {} } })).column("progress")).toMatch(/Done stopped: Merge[^]*You said done\. Done goes on when this is fixed\./);
    expect(page(card({ ...fixing, fixing: { ...fixing.fixing, phase: "review", step: "it conflicts with develop now" } })).column("progress")).toContain("While it waited for you: it conflicts with develop now");
  });
  it("is not shown any more once the work is reported again", () => {
    expect(page(card({ ...fixing, column: "waiting", finished: { note: "ok", at: 1, for: "operator", check }, finishing: { at: 1, by: {}, phase: "pre", steps: [step("Push", "running")] } })).column("waiting")).not.toContain("was told and works on it");
  });
});

describe("what a review found (t86)", () => {
  const open = [{ id: "F1", level: "blocker", tries: 2, where: "src/deep/a.ts:3, also src/b.ts:8", what: "loses <rows>" }, ...["F2", "F3", "F4"].map((id) => ({ id, level: "bug", tries: 1, where: "", what: `slow ${id}` }))];
  const review = { n: 7, round: 2, of: 5, tries: 3, href: "doc/alpha/t1/file-0", followUps: 1, open };
  const sent = { column: "progress", waiting: undefined, finished: undefined, light: "working", review, fixing: { phase: "pre", step: "Review", reason: "short", at: 1, n: 0, review: true } };
  it("shows the open findings with level and try instead of a count of failures, and opens the whole review", () => {
    const h = page(card(sent)).column("progress");
    expect(h).toContain("Review 2 of 5 sent it back");
    expect(h).toMatch(/blocker<\/span> <b>F1<\/b>[^]*loses &lt;rows&gt;[^]*try 2 of 3/);
    expect(h).toContain(">a.ts:3 +1</code>"); expect(h).toContain("and 1 more"); expect(h).not.toContain("slow F4");
    expect(h).toContain('href="doc/alpha/t1/file-0"'); expect(h).toContain("was told and works on it");
    expect(h).not.toMatch(/failure \d of 3/);
  });
  it("says which blocker stopped the card and what the operator can say", () => {
    const steps = [{ ...step("Review", "failed"), reason: "1 blocker open", blockers: ["F1"] }, step("Push", "waiting")];
    const h = page(card({ column: "waiting", waiting: { kind: "workflow", text: "Review: x", since: 1 }, finished: { note: "ok", at: 1, for: "operator", check }, review, fixing: { ...sent.fixing }, finishing: { at: 1, by: {}, phase: "pre", steps } })).column("waiting");
    expect(h).toContain("A blocker is still open"); expect(h).toContain("fix it, let this finding pass, or stop");
  });
  it("a review that was not made is a step that failed like any other, whatever is still open", () => {
    const steps = [{ ...step("Review", "failed"), reason: "not made" }];
    expect(page(card({ column: "waiting", waiting: { kind: "workflow", text: "Review: x", since: 1 }, review, finishing: { at: 1, by: {}, phase: "pre", steps } })).column("waiting")).not.toContain("A blocker is still open");
  });
  it("afterwards a badge opens the last one, with the follow-ups it left", () => {
    expect(page(card({ review: { ...review, open: [] } })).column("waiting")).toMatch(/href="doc\/alpha\/t1\/file-0"[^]*review 7 · 1 follow-up/);
  });
});

describe("the local gate and the pull request on a card", () => {
  it("a report the gate refused says on the card what is missing", () => {
    const h = page(card({ column: "progress", waiting: undefined, finished: undefined, light: "working", gate: { text: "1 file is not committed. No live check.", at: 1 } })).column("progress");
    expect(h).toContain("Local gate: not yet");
    expect(h).toContain("1 file is not committed. No live check.");
    expect(h).toContain("was told. The card stays here.");
  });
  it("a draft pull request is called a draft", () => {
    const pr = { url: "https://github.com/x/y/pull/7", number: 7, state: "open", at: 1 };
    expect(page(card({ pr: { ...pr, draft: true } })).column("waiting")).toMatch(/class="b k pr open draft">[^]*?#7 draft/);
    expect(page(card({ pr })).column("waiting")).toMatch(/class="b k pr open">[^]*?#7 open/);
  });
});

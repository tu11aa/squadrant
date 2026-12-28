// t35: the Settings and Report views, the mode button and the marks of automatic mode, on a played page.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOW = Date.now();
const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `card ${id}`, stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, goalId: "g1", ...o });
const phase = (n: number, state: string, ...ids: string[]) => ({ n, state, cards: ids.map((id) => ({ project: "alpha", id, title: `card ${id}`, through: false, startable: state === "ready" })) });
const goal = (id: string, o: object = {}) => ({ id, scope: "group:shop", text: `goal ${id}`, horizon: "week", deadline: "2026-12-27", state: "open", createdAt: 1, carried: 0, history: [], linked: 1, done: 0, daysLeft: 3, allDone: false, leftOver: false, ...o });
const FILE = { path: "/docs/alpha/done.yaml", text: "done:\n  - run: x\n", pre: [], done: [{ name: "x" }] };
const SETS = { settings: { sessions: 3, waitMinutes: 15, keepAwake: true, patrolMinutes: 30 }, mac: true, power: { onBattery: false, percent: 90 }, file: FILE };

const WHERE = { at: NOW, rows: [{ what: "Merged", has: 2, of: 2, state: "yes", says: "In develop: t1, t2." }, { what: "In a build", has: 1, of: 2, state: "part", says: "In v1: t1." }, { what: "Running on this machine", has: 0, of: 2, state: "unknown", says: "Not known." }] };

function page(o: { projects?: object[]; tasks?: object[]; goals?: object[]; more?: object; sets?: object; report?: object; reply?: (a: Any) => object } = {}) {
  const board = { at: NOW, today: "2026-12-24", projects: o.projects ?? [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks: o.tasks ?? [], goals: o.goals ?? [], loose: [], ...o.more };
  const el = (x: object = {}): Any => ({ childNodes: [], focus() {}, ...x });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ appendChild() {} }), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const sent: Any[] = [], asked: string[] = [], on: Record<string, (e: Any) => void> = {};
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener: (k: string, f: (e: Any) => void) => { on[k] = f; }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const json = (v: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(v) });
  const sets = { ...SETS, ...o.sets };
  const fetch = (path: string, q?: Any) => {
    if (path === "act") { const b = JSON.parse(q.body); sent.push(b.action === "do" ? b.input : { [b.action]: b.input }); return json(o.reply?.(b) ?? { ok: true, message: "ok" }); }
    asked.push(path);
    return json(path.startsWith("settings/") ? sets : path.startsWith("report/") ? o.report ?? { run: null } : { mark: "1" });
  };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,render,setView,setMode,XACTS,setNum,goalAt};`)(...Object.values(env)) as Any;
  const rest = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
  const html = () => els.pl.__html as string;
  /** The section of the settings that this key names. */
  const part = (k: string) => new RegExp(`<section class="sec[^"]*" data-k="sec:${k}"[^]*?</section>`).exec(html())?.[0] ?? "";
  const type = (text: string) => on.input!({ target: { id: "yaml", value: text, getAttribute: (k: string) => (k === "data-yaml" ? "alpha" : null) } });
  return { P, sent, asked, html, part, layer: () => els.layer.__html as string, open: async (v = "settings") => { P.setView(v); await rest(); }, rest, type, sets };
}

describe("the switch beside the title", () => {
  it("names the view and the mode, and does not change the board", async () => {
    const x = page();
    expect(x.html()).toMatch(/data-view="board">Board[^]*data-view="settings">Settings[^]*data-view="report">Report/); expect(x.html()).toContain("Manual</button>"); expect(x.html()).toContain('data-col="backlog"');
    await x.open(); expect(x.html()).not.toContain('data-col="backlog"'); expect(x.asked).toContain("settings/alpha");
    await x.open("board"); expect(x.html()).toContain('data-col="backlog"');
  });
  it("shows the mode of the project, with its name where a group has more", () => {
    const x = page({ projects: [{ name: "alpha", scope: "group:shop", commander: "idle", mode: { is: "automatic", at: 1, by: {} } }, { name: "beta", scope: "group:shop", commander: "idle" }] });
    expect(x.html()).toContain("alpha: Automatic</button>");
  });
});

describe("the mode", () => {
  it("is set for the shown project, and a click on the one that is on does nothing", async () => {
    const x = page({ projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }, { name: "beta", scope: "group:shop", commander: "idle", mode: { is: "automatic", at: 1, by: {} } }] });
    await x.open(); x.P.setMode("manual"); expect(x.sent).toEqual([]);
    x.P.S.setp = "beta"; x.P.render(); expect(x.part("mode")).toMatch(/class="mode on"[^>]*data-mode="automatic"/);
    expect(x.part("mode")).not.toContain('data-mode="patrol"');
    x.P.setMode("manual"); await x.rest(); expect(x.sent).toEqual([{ project: "beta", action: { type: "mode.set", mode: "manual" } }]);
  });
  it("offers the review step when Automatic is refused for the want of one, and switches on after it", async () => {
    let has = false;
    const x = page({ reply: (b) => { const a = b.input.action; if (a.type === "workflow.add-review") has = true; return a.type === "mode.set" && !has ? { ok: false, message: "the done.yaml of alpha has no review step" } : { ok: true, message: "ok" }; } });
    await x.open(); x.P.setMode("automatic"); await x.rest();
    expect(x.part("mode")).toMatch(/Automatic is not switched on[^]*Add the standard review step/);
    x.P.XACTS.addreview(); await x.rest(); await x.rest();
    expect(x.sent.map((s) => s.action.type)).toEqual(["mode.set", "workflow.add-review", "mode.set"]); expect(x.part("mode")).not.toContain("not switched on");
  });
});

describe("the run", () => {
  const run = (place: number, o: object = {}) => ({ run: { at: 1, place, by: {}, ...o } });
  const world = (more: object = {}) => page({
    projects: [{ name: "alpha", scope: "group:shop", commander: "idle", mode: { is: "automatic", at: 1, by: {} } }],
    goals: [goal("g3", { phases: [phase(1, "ready", "t3")], ...run(2, { waitsUntil: NOW + 600_000, safer: { order: "t3", at: 1 } }) }), goal("g1", { phases: [phase(1, "running", "t1")], ...run(0, { goAt: 1 }) }), goal("g2", { phases: [phase(1, "running", "t2")], ...run(1, { goAt: 1 }) }), goal("g4"), goal("g5", run(3))],
    tasks: [card("t1", { parked: { at: 1, reason: "delete it?", by: {} }, stage: "progress", column: "waiting", waiting: { kind: "parked", text: "delete it?", since: 1 } }), card("t2", { goalId: "g2" }), card("t3", { goalId: "g3", doneWhen: "It <works>", unsure: { why: "which one?", reading: "the first" }, difficulty: "hard" })],
    more: { runs: [{ scope: "group:shop", project: "alpha", startedAt: NOW - 1000, active: "g2", ...more }] },
  });
  it("lists the goals in their order with where each one is", async () => {
    const x = world(); await x.open(); const h = x.part("run");
    expect([...h.matchAll(/<small>(g\d)<\/small>/g)].map((m) => m[1])).toEqual(["g1", "g2", "g3", "g5"]);
    expect(h).toMatch(/waits for you: t1 parked[^]*Show t1/); expect(h).toMatch(/running: phase 1 of 1/); expect(h).toMatch(/waits for your go: <span data-left="\d+">(10:00|9:5\d)<\/span> left, then the safer plan starts/); expect(h).toContain("has no plan yet");
  });
  it("moves, takes out, adds and lets go", async () => {
    const x = world(); await x.open(); const g = (id: string) => x.P.goalAt(`group:shop/${id}`);
    for (const f of [() => x.P.XACTS.up(g("g2")), () => x.P.XACTS.down(g("g1")), () => x.P.XACTS.down(g("g3")), () => x.P.XACTS.out(g("g2")), () => x.P.XACTS.go(g("g3"))]) { f(); await x.rest(); }
    expect(x.sent.map((s) => s.action)).toEqual([{ type: "goal.include", id: "g2", before: "g1" }, { type: "goal.include", id: "g1", before: "g3" }, { type: "goal.include", id: "g3" }, { type: "goal.exclude", id: "g2" }, { type: "goal.go", id: "g3" }]);
    x.P.XACTS.add(); expect(x.part("run")).toContain('<option value="g4">g4 · goal g4</option>'); expect(x.part("run")).not.toContain('<option value="g1">');
  });
  it("shows the plan with what is not sure, and the safer plan", async () => {
    const x = world(); await x.open(); x.P.XACTS.plan(x.P.goalAt("group:shop/g3"));
    expect(x.layer()).toMatch(/The plan of g3[^]*Phase 1[^]*card t3[^]*captain[^]*not sure[^]*Done when:<\/b> It &lt;works&gt;[^]*which one\? It would be built like this: the first[^]*the safer plan[^]*t3, one at a time/);
  });
  it("says until when nothing new starts", async () => { const x = world({ pausedUntil: NOW + 600_000, pausedWhy: "two sessions <failed>" }); await x.open(); expect(x.part("run")).toMatch(/Nothing new is started until \d\d:\d\d[^]*two sessions &lt;failed&gt;/); });
  it("marks its goals and cards on the board, and offers no phase to start", () => {
    const x = world(); const h = x.html();
    expect(h).toContain("automatic · 3 of 4"); expect(h).toMatch(/not sure<\/span>/); expect(h).toMatch(/>parked<\/span>/); expect((h.match(/data-gact="start"/g) ?? []).length).toBe(1); // g3 still waits for the go
  });
});

describe("the numbers", () => {
  const field = (k: string, value: string, was: string) => ({ value, min: "1", max: "12", getAttribute: (a: string) => (a === "data-num" ? k : was) });
  it("are sent as whole numbers, and one that makes no sense goes back", async () => {
    const x = page(); await x.open(); expect(x.part("limits")).toMatch(/value="3" data-num="sessions"/);
    x.P.setNum(field("sessions", "5", "3")); await x.rest(); const bad = field("sessions", "50", "3"); x.P.setNum(bad); x.P.setNum(field("sessions", "3", "3")); x.P.XACTS.awake(); await x.rest();
    expect(x.sent.map((s) => s.action)).toEqual([{ type: "settings.set", sessions: 5 }, { type: "settings.set", keepAwake: false }]); expect(bad.value).toBe("3");
  });
  it("say on battery and on another system what holds", async () => {
    const x = page({ sets: { power: { onBattery: true, percent: 40 } } }); await x.open(); expect(x.part("limits")).toContain("on the charger: no, 40 %");
    const y = page({ sets: { mac: false, power: undefined } }); await y.open(); expect(y.part("limits")).toContain("Only on a Mac");
  });
});

describe("Patrol", () => {
  it("has a tab of its own: the settings say whether it is on and lead there", async () => {
    const x = page(); await x.open();
    expect(x.part("patrol")).toMatch(/>on<\/span>[^]*data-xact="openpatrol"/);
    expect(x.part("patrol")).not.toMatch(/Run now|Every/);
    const y = page({ more: { patrolOff: true } }); await y.open(); expect(y.part("patrol")).toContain(">off</span>");
  });
  it("is what Automatic needs: the refusal says so", async () => {
    const x = page({ more: { patrolOff: true }, reply: () => ({ ok: false, message: "Automatic needs Patrol on, and Patrol is off." }) });
    await x.open(); x.P.setMode("automatic"); await x.rest();
    expect(x.part("mode")).toMatch(/Automatic needs Patrol[^]*data-xact="openpatrol"[^]*Stay on Manual/);
  });
});

describe("done.yaml", () => {
  it("shows the steps and keeps what is typed until it is checked and saved", async () => {
    const x = page({ reply: (b) => (b.action === "check-workflow" ? (b.input.text.includes("runs") ? { ok: false, message: "does not know 'runs'" } : { ok: true, message: "The file can be used" }) : { ok: true, message: "Saved." }) });
    await x.open(); expect(x.part("done")).toMatch(/Nothing\.[^]*<b>x<\/b>[^]*No review step/); expect(x.part("done")).toMatch(/data-xact="ysave" disabled/);
    x.type("done:\n  - runs: y\n"); expect(x.part("done")).toContain("Changed. Check it before you save."); expect(x.part("done")).toMatch(/data-xact="ysave" disabled/);
    x.P.XACTS.ycheck(); await x.rest(); expect(x.part("done")).toMatch(/ymsg bad[^]*does not know 'runs'/); expect(x.part("done")).toMatch(/data-xact="ysave" disabled/);
    x.type("done:\n  - run: y\n"); x.P.XACTS.ycheck(); await x.rest(); expect(x.part("done")).toMatch(/ymsg ok/); expect(x.part("done")).not.toMatch(/data-xact="ysave" disabled/);
    x.sets.file = { ...FILE, text: "done:\n  - run: y\n" }; x.P.XACTS.ysave(); await x.rest(); await x.rest();
    expect(x.sent.at(-1)).toEqual({ project: "alpha", action: { type: "workflow.save", text: "done:\n  - run: y\n", was: FILE.text } }); expect(x.part("done")).toContain("A change is checked before it is saved.");
  });
  it("keeps the text when the save is refused, and gives the saved file back on request", async () => {
    const x = page({ reply: (b) => (b.action === "do" ? { ok: false, message: "done.yaml changed on disk" } : { ok: true, message: "ok" }) });
    await x.open(); x.type("done:\n  - run: z\n"); x.P.XACTS.ycheck(); await x.rest(); x.P.XACTS.ysave(); await x.rest(); await x.rest();
    expect(x.part("done")).toMatch(/run: z[^]*changed on disk/); x.P.XACTS.yback(); expect(x.part("done")).toContain("run: x");
  });
  it("names the reason when the file cannot be used", async () => { const x = page({ sets: { file: { ...FILE, error: "done.yaml: it lists <no> steps" } } }); await x.open(); expect(x.part("done")).toMatch(/cannot be used[^]*lists &lt;no&gt; steps/); });
});

describe("the report", () => {
  it("says so when there was no run, and lists one per goal", async () => {
    const x = page(); await x.open("report"); expect(x.html()).toContain("There was no run yet");
    const it1 = { project: "alpha", id: "t1", title: "card <1>" };
    const y = page({ tasks: [card("t1")], report: { run: { scope: "group:shop", project: "alpha", startedAt: NOW - 1000, endedAt: NOW, report: "/r.md" }, pauses: [], goals: [{ id: "g1", text: "goal", state: "open", done: [{ ...it1, pr: { url: "https://x/pull/1", number: 1, state: "merged" }, did: "Merge" }], decided: [{ ...it1, choice: "Colour", picked: "blue", why: "best", undo: "one line" }], waits: [], rest: [], unchecked: [{ ...it1, says: "no live check" }], check: { verdict: "partly", text: "half" }, redone: [{ ...it1, sentBack: 2, what: ["Review failed: <leak>"] }], filed: [{ project: "alpha", id: "t2", title: "later", says: "filed by t1" }] }] } });
    await y.open("report"); const h = y.html();
    expect(h).toMatch(/<b>1<\/b><span>card done<\/span>[^]*<b>1<\/b><span>choice made for you/); expect(h).toMatch(/card &lt;1&gt;[^]*#1 merged[^]*Merge/); expect(h).toMatch(/Picked<\/dt><dd>blue[^]*Undo<\/dt><dd>one line/); expect(h).toMatch(/partly[^]*half/); expect(h).toMatch(/Failed and sent back[^]*Sent back 2 times\.[^]*&lt;leak&gt;[^]*Cards the sessions filed[^]*filed by t1/); expect(h).toContain("The goal is not marked reached: that is yours.");
  });
  it("shows who read a plan, the live check of the goal with its evidence, and where the work is", async () => {
    const t = { project: "alpha", id: "t1", title: "one" };
    const goalOf = (o: object) => ({ run: { scope: "group:shop", project: "alpha", startedAt: NOW - 1000 }, pauses: [], goals: [{ id: "g1", text: "goal", state: "open", done: [], decided: [{ ...t, at: 1, plan: "this way", review: "claude opus" }], waits: [], rest: [], unchecked: [], ...o }] });
    const x = page({ report: goalOf({ live: { project: "alpha", id: "t9", title: "Live check", says: "all lines <hold>", evidence: "/live/run" }, where: WHERE }) });
    await x.open("report"); const h = x.html();
    expect(h).toContain("Its plan was accepted after a review by claude opus: this way");
    expect(h).toMatch(/Live check of the whole goal[^]*t9[^]*all lines &lt;hold&gt;[^]*Evidence: [^]*\/live\/run/);
    expect(h).toMatch(/Where the work is, looked up today[^]*Merged<\/b><span class="b good">[^]*2 of 2[^]*In a build<\/b><span class="b warn">[^]*1 of 2[^]*Running on this machine<\/b><span class="b ">[^]*not known/);
    const y = page({ report: goalOf({ live: { says: "Not made: it comes when all cards are done" } }) });
    await y.open("report"); expect(y.html()).toContain("Not made: it comes when all cards are done"); expect(y.html()).not.toContain("undefined");
  });
});

describe("the goal on the board (t57)", () => {
  it("shows where its work is beside 'Mark reached', and nothing when it was never looked up", () => {
    const run = { at: 1, place: 0, goAt: 1, by: {} };
    const x = page({ goals: [goal("g1", { allDone: true, done: 1, run: { ...run, where: WHERE } }), goal("g2", { run })] });
    expect(x.html()).toMatch(/class="gw"[^]*merged 2\/2[^]*in a build 1\/2[^]*runs here \?[^]*Mark reached/);
    expect(x.html().match(/class="gw"/g)).toHaveLength(1);
  });
  it("a plan that is being read says so and does not ask for a yes", () => {
    const t = card("t1", { stage: "planning", column: "planning", light: "idle", plan: { note: "x", at: 5 }, planReview: { plan: 5, state: "running", at: 6, failed: 0, missed: 0 } });
    expect(page({ tasks: [t] }).html()).toContain("Plan in review");
    expect(page({ tasks: [{ ...t, planReview: undefined }] }).html()).not.toContain("Plan in review");
  });
});

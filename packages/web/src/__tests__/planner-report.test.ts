// t63: the Report view on a played page: the last run, the runs of the last 30 days, and one run in full in the drawer.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOW = new Date(2026, 11, 29, 12).getTime(), HOUR = 3_600_000, DAY = 24 * HOUR;
const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `card ${id}`, stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, ...o });
const t = (id: string, title = `card ${id}`) => ({ project: "alpha", id, title });
const run = (at: number) => ({ scope: "group:shop", project: "alpha", startedAt: at, endedAt: at + 90 * 60_000 });
const goalOf = (id: string, o: object = {}) => ({ id, text: `goal ${id}`, state: "open", done: [], decided: [], waits: [], rest: [], unchecked: [], patrol: [], redone: [], filed: [], ...o });
const report = (r: ReturnType<typeof run>, ...goals: object[]) => ({ run: r, at: NOW, pauses: [], goals });
const KEYS = ["done", "decided", "waits", "rest", "unchecked", "redone"];
const line = (r: Any) => ({ run: r.run, goals: r.goals.map((g: Any) => ({ id: g.id, text: g.text, state: g.state, ...(g.live ? { live: true } : {}), ...(g.live?.result ? { found: g.live.result } : {}), ...(g.check ? { check: g.check.verdict } : {}) })), cards: r.goals.flatMap((g: Any) => [...g.done, ...g.waits, ...g.rest]), n: Object.fromEntries(KEYS.map((k) => [k, r.goals.reduce((s: number, g: Any) => s + g[k].length, 0)])) });

/** `reports`: newest first; the first is the last run. */
function page(reports: Any[], tasks: object[] = [card("t1"), card("t2")]) {
  const board = { at: NOW, today: "2026-12-29", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks, goals: [], loose: [] };
  const el = (x: object = {}): Any => ({ childNodes: [], focus() {}, ...x });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ appendChild() {} }), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const asked: string[] = [], on: Record<string, (e: Any) => void> = {};
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener: (k: string, f: (e: Any) => void) => { on[k] = f; }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = (path: string) => {
    asked.push(path);
    const at = /^report\/[^/]+(?:\/(\d+))?$/.exec(path);
    const v = path.startsWith("task/") ? { task: { text: "", messages: [] }, events: [], docs: [] } : !at ? { mark: "1" } : at[1] ? reports.find((r) => r.run.startedAt === Number(at[1])) ?? { run: null } : { last: reports[0] ?? null, runs: reports.map(line) };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(v))) });
  };
  const later: (() => void)[] = [];
  class Clock extends Date { constructor(...a: Any[]) { super(...((a.length ? a : [NOW]) as [])); } static now() { return NOW; } }
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, Date: Clock, window: { getSelection: () => "" }, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: (f: () => void, ms: number) => (ms === 700 ? later.push(f) : 0), clearTimeout: () => { later.length = 0; } };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,render,setView,closeOne,openRun};`)(...Object.values(env)) as Any;
  const rest = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
  /** A click on the first thing in the page (or the drawer over it) that carries this attribute, as the tag it is drawn with. */
  const click = async (attr: string, value: string) => {
    const layer = (els.layer.__html ?? "") as string, of = (h: string) => new RegExp(`<(\\w+)[^>]* ${attr}="${value}"[^>]*>`).exec(h);
    const over = of(layer), it = over ?? of(els.pl.__html), tag = it?.[1]; if (!it || / disabled/.test(it[0])) throw new Error(`nothing to click with ${attr}="${value}"`);
    const el = { getAttribute: (a: string) => (a === attr ? value : null) };
    on.click!({ target: { closest: (q: string) => (q.split(",").some((s) => s === `[${attr}]` || s === tag || (s === ".drawer" && over)) ? el : null) }, preventDefault() {} }); await rest();
  };
  const type = (id: string, value: string) => on.input!({ target: { id, value, getAttribute: () => null } });
  /** A date that is typed: a change per part of it, and then a moment without one. Gives what the field shows after. */
  const date = (id: string, ...values: string[]) => { const target = { id, value: "", getAttribute: () => null }; for (const v of values) { target.value = v; on.change!({ target }); } later.splice(0).forEach((f) => f()); return target.value; };
  const leave = (id: string, value: string) => { const target = { id, value, getAttribute: () => null }; on.focusout!({ target }); return target.value; };
  const html = () => els.pl.__html as string;
  return { P, asked, html, layer: () => (els.layer.__html ?? "") as string, open: async () => { P.setView("report"); await rest(); }, rest, click, type, date, leave,
    runs: () => [...html().matchAll(/class="fr [^"]*" data-run="(\d+)"/g)].map((m) => Number(m[1])) };
}

const G7 = report(run(NOW - 2 * HOUR), goalOf("g7", {
  done: [{ ...t("t1", "one <b>"), at: NOW - HOUR, pr: { url: "https://x/pull/1", number: 1, state: "merged" }, did: "Merge" }],
  decided: [{ ...t("t1"), at: 1, choice: "Colour", picked: "blue", why: "best", undo: "one line" }, { ...t("t1"), at: 1, plan: "this way", review: "claude opus" }],
  waits: [{ ...t("t2"), says: "Delete <it>?", where: "the tab alpha:t2" }],
  unchecked: [{ ...t("t1"), says: "no live check" }],
}));
const G3 = report(run(NOW - DAY - 3 * HOUR), goalOf("g3", {
  done: [{ ...t("t3"), at: NOW - DAY }], state: "reached", check: { verdict: "partly", text: "half" },
  live: { ...t("t9", "Live check"), says: "all lines <hold>", evidence: "/live/run" },
  where: { at: NOW, rows: [{ what: "Merged", has: 2, of: 2, state: "yes", says: "In develop." }, { what: "In a build", has: 1, of: 2, state: "part", says: "In v1." }, { what: "Running on this machine", has: 0, of: 2, state: "unknown", says: "Not known." }] },
  redone: [{ ...t("t3"), sentBack: 2, what: ["Review failed: <leak>"] }], filed: [{ ...t("t8", "later"), says: "filed by t3" }], patrol: [{ ...t("t3"), says: "asked its session" }],
}));
const OLD = { ...report(run(NOW - 20 * DAY), goalOf("g1", { done: [t("t4", "Search in the wiki")] })), rebuilt: true };

describe("the report", () => {
  it("says so when there was no run", async () => { const x = page([]); await x.open(); expect(x.html()).toContain("There was no run yet"); });

  it("shows the last run with its own goals only: numbers, what waits, one line per card", async () => {
    const x = page([G7, G3, OLD]); await x.open(); const h = x.html();
    expect(x.asked).toContain("report/group%3Ashop");
    expect(h).toMatch(/<b>1<\/b> done[^]*<b>2<\/b> choices made for you[^]*<b>1<\/b> waits for you[^]*<b>1<\/b> not fully checked/);
    expect(h).toMatch(/class="wc"[^]*t2 card t2[^]*Delete &lt;it&gt;\?[^]*data-showc="alpha\/t2"[^]*Answer in the tab alpha:t2/);
    const last = /data-k="rep:last"[^]*?<\/section>/.exec(h)![0];
    expect(last).toContain("goal g7"); expect(last).not.toContain("g3");
    expect(last).toMatch(/data-showc="alpha\/t1"[^]*one &lt;b&gt;[^]*done<\/span>[^]*#1 merged[^]*1 choice made for you[^]*not fully checked[^]*today 11:00/);
    expect(h).not.toContain("undefined");
  });

  it("a card line opens the card, also one that a session filed", async () => {
    const x = page([report(run(NOW - HOUR), goalOf("g7", { done: [{ ...t("t1"), at: NOW }], filed: [{ ...t("t2"), says: "filed by t1" }, { ...t("t3"), says: "filed by t1" }], rest: [{ ...t("t3"), says: "in the backlog" }] }))]); await x.open();
    expect(x.html().match(/<small>t3<\/small>/g)).toHaveLength(1);
    for (const id of ["t1", "t2"]) { await x.click("data-showc", `alpha/${id}`); expect(x.P.S.open).toBe(`alpha/${id}`); expect(x.layer()).toContain(`card ${id}`); x.P.closeOne(); expect(x.P.S.open).toBeNull(); }
  });

  it("has what the goal left open: in the numbers, as a line, and in full in the run (t87)", async () => {
    const left = { ...t("t2", "it <jumps>"), says: "found by the live check t9" };
    const x = page([report(run(NOW - HOUR), goalOf("g7", { done: [{ ...t("t1"), at: NOW }], followUps: [left], filed: [{ ...t("t2"), says: "filed by t9" }] })), G7]); await x.open();
    expect(x.html()).toMatch(/<b>1<\/b> follow-up open/);
    expect(x.html()).toMatch(/data-showc="alpha\/t2"[^]*it &lt;jumps&gt;[^]*follow-up<\/span>[^]*found by the live check t9/);
    expect(x.html().match(/<small>t2<\/small>/g)).toHaveLength(1);
    x.P.openRun(NOW - HOUR); await x.rest();
    expect(x.layer()).toMatch(/Follow-ups, left open[^]*it &lt;jumps&gt;[^]*found by the live check t9/);
    // A run from before has none, and says nothing about it.
    const y = page([G7]); await y.open(); expect(y.html()).not.toContain("follow-up");
  });

  it("shows what the live check of a goal found in its word and colour; only holds is green (t67)", async () => {
    for (const [result, line, badge, part] of [["holds", "g", "good", "good"], ["partly", "w", "warn", "warn"], ["does not hold", "c", "crit", "crit"], ["not made", "o", "soft", "f-unsorted"], [undefined, "o", "soft", "f-unsorted"]] as const) {
      const live = (id: string) => goalOf(id, { done: [{ ...t("t1"), at: NOW }], live: { ...t("t9", "Live check"), says: "it says", evidence: "/live/run", ...(result ? { result } : {}) } });
      const x = page([report(run(NOW - 2 * HOUR), live("g7")), report(run(NOW - DAY), live("g3"))]); await x.open(); const word = result ?? "no result given";
      expect(x.html()).toMatch(new RegExp(`class="fr ${line}"[^>]*>(?:(?!class="fr)[^])*?live check of the whole goal</span><span class="b ${badge}"[^>]*>(?:<svg[^]*?</svg>)?${word}</span>`));
      const badges = [...x.html().matchAll(/<span class="b (\w+)"[^>]*>(?:<svg[^]*?<\/svg>)?live check: ([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`);
      expect(badges).toEqual(result ? [`${badge} ${result}`, `${badge} ${result}`] : []); // beside the goal of the last run, and in the list
      x.P.openRun(NOW - DAY); await x.rest();
      expect(x.layer()).toContain(`style="--c:var(--${part})"><i></i>Live check of the whole goal`); expect(x.layer()).toContain(`${word}</span>`);
    }
  });

  it("names the live checks without a result once in the line of a run, however many goals it had (t67)", async () => {
    const live = (id: string, result?: string) => goalOf(id, { live: { ...t(`t${id}`, "Live check"), says: "it says", evidence: "/live/run", ...(result ? { result } : {}) } });
    const x = page([G7, report(run(NOW - DAY), live("g3"), live("g4"), live("g5", "holds"))]); await x.open();
    const row = /data-run="[^]*/.exec(x.html())![0];
    expect(row.match(/live check of the whole goal/g)).toHaveLength(1); expect(row.match(/live check: holds/g)).toHaveLength(1);
  });

  it("lists the runs of 7 days, of today, or of a range that never leaves the 30 days", async () => {
    const x = page([G7, G3, OLD]); await x.open(); const [, g3, old] = [G7, G3, OLD].map((r) => r.run.startedAt);
    expect(x.runs()).toEqual([g3]);
    expect(x.html()).toMatch(/data-run="\d+"[^]*<small>g3<\/small>goal g3[^]*1 card done[^]*sent back[^]*live check of the whole goal[^]*goal check: partly[^]*yesterday 09:00<br>1 h 30 min/);
    await x.click("data-rwhen", "day"); expect(x.runs()).toEqual([]); expect(x.html()).toContain("None in this time."); expect(x.html()).toContain("goal g7");
    await x.click("data-rwhen", "range"); expect(x.runs()).toEqual([g3, old]);
    const shown = () => [...x.html().matchAll(/id="r(?:from|to)"[^>]* value="([^"]*)"/g)].map((m) => m[1]);
    expect(shown()).toEqual(["2026-11-30", "2026-12-29"]);
    expect(x.date("rfrom", "2026-12-10")).toBe("2026-12-10");
    x.date("rto", "2026-12-02", "2026-12-28"); expect(shown()).toEqual(["2026-12-10", "2026-12-28"]); // "28" typed: the 2 on the way moves nothing
    x.date("rfrom", "0002-12-10"); expect(shown()).toEqual(["2026-12-10", "2026-12-28"]);
    for (const v of ["0026-12-10", ""]) expect(x.leave("rfrom", v)).toBe("2026-12-10"); // what makes no date goes back when the field is left
    expect(x.date("rfrom", "2025-01-01")).toBe("2026-11-30"); x.date("rto", "2026-12-20"); expect(x.runs()).toEqual([old]);
    x.date("rfrom", "2027-01-01"); expect(shown()).toEqual(["2026-12-29", "2026-12-29"]);
  });

  it("finds a run by a goal or a card of it, whatever time is chosen", async () => {
    const x = page([G7, G3, OLD]); await x.open();
    x.type("rfind", "in the WIKI"); expect(x.runs()).toEqual([OLD.run.startedAt]);
    x.type("rfind", "g7"); expect(x.runs()).toEqual([G7.run.startedAt]);
    x.type("rfind", "<nothing>"); expect(x.html()).toContain('No run of the last 30 days has "&lt;nothing&gt;"');
  });

  it("opens a run in full; a card opened from it goes back to it", async () => {
    const x = page([G7, G3, OLD], [card("t1"), card("t3")]); await x.open();
    await x.click("data-run", String(G3.run.startedAt)); const d = x.layer();
    expect(x.asked).toContain(`report/group%3Ashop/${G3.run.startedAt}`);
    expect(d).toContain("The run of yesterday 09:00"); expect(d).not.toContain("g7"); expect(d).not.toContain("Put together afterwards");
    expect(d).toMatch(/Failed and sent back[^]*Sent back 2 times\.[^]*&lt;leak&gt;[^]*Cards the sessions filed[^]*filed by t3[^]*Patrol[^]*asked its session/);
    expect(d).toMatch(/Live check of the whole goal[^]*t9[^]*all lines &lt;hold&gt;[^]*Evidence: [^]*\/live\/run/);
    expect(d).toMatch(/Where the work is, looked up today[^]*Merged<\/b><span class="b good">[^]*2 of 2[^]*In a build<\/b><span class="b warn">[^]*1 of 2[^]*Running on this machine<\/b><span class="b ">[^]*not known/);
    expect(d).toMatch(/partly[^]*half/); expect(d).not.toContain("that is yours"); expect(d).not.toContain("undefined");
    await x.click("data-openc", "alpha/t3"); expect(x.layer()).not.toContain("The run of yesterday");
    x.P.closeOne(); expect(x.layer()).toContain("The run of yesterday 09:00");
    x.P.closeOne(); expect(x.layer()).not.toContain("The run of");
    await x.click("data-run", String(G7.run.startedAt));
    expect(x.layer()).toMatch(/Picked<\/dt><dd>blue[^]*Undo<\/dt><dd>one line[^]*Its plan was accepted after a review by claude opus: this way/); expect(x.layer()).toContain("The goal is not marked reached: that is yours.");
  });

  it("says when a run was put together afterwards, and when it is not kept any more", async () => {
    const x = page([G7, OLD]); await x.open();
    await x.click("data-rwhen", "range"); await x.click("data-run", String(OLD.run.startedAt)); expect(x.layer()).toMatch(/Put together afterwards[^]*What waited for you then is not known/);
    x.P.closeOne(); x.P.openRun(5); await x.rest(); expect(x.layer()).toContain("This run is not kept any more.");
  });
});

// #1303: a dropped card is found and brought back on the board. The page's own script, against the little DOM it needs.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `card ${id}`, stage: "backlog", column: "backlog", light: "none", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, ...o });
const dropped = (id: string, o: object = {}) => card(id, { stage: "dropped", column: "dropped", endedAt: 1, ...o });

function page(tasks: object[]) {
  const board = { at: 1, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks, goals: [], loose: [] };
  const el = (o: object = {}): Any => ({ childNodes: [], focus() {}, ...o });
  const toast = el({ textContent: "", hidden: true, button: undefined as Any, appendChild(this: Any, b: Any) { this.button = b; } });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast, data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const sent: Any[] = [];
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const fetch = (path: string, o?: Any) => {
    if (path === "act") sent.push(JSON.parse(o.body).input.action);
    if (path.startsWith("task/")) return new Promise(() => {}); // a drawer's details: not what is tested
    return Promise.resolve({ ok: true, json: () => Promise.resolve(path === "act" ? { ok: true, message: "t1 is dropped." } : { mark: "1" }) });
  };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: () => null, setItem() {} }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,M:function(){return M;},render,openCard,ACTS,doCard,named};`)(...Object.values(env)) as Any;
  return { P, pl: () => els.pl.__html as string, layer: () => els.layer.__html as string, toast, sent };
}

describe("the commander's name on the board", () => {
  it("is what every text says", () => {
    const { P, pl, layer } = page([card("t1")]);
    const texts: string[] = [pl(), layer()];
    for (const open of [() => { P.S.butler = true; }, () => { P.S.modal = { t: "", p: "alpha", d: "today", h: "", g: "", s: true }; }]) { open(); P.render(); texts.push(layer()); }
    // Code names (the class, the action, the key) may stay: only what a person reads.
    const read = texts.join(" ").replace(/(class|data-act|data-k)="[^"]*"/g, "");
    expect(read).toContain("Ask the commander");
    expect(read).toContain("Commander of");
    expect(read).not.toMatch(/butler/i);
  });
});

describe("what the daemon says, on the board (#1314)", () => {
  it("names a task by its title, but never inside a command", () => {
    const { P } = page([card("t1", { title: "Random file" })]);
    expect(P.named("t1 is in the backlog.", "alpha")).toBe('"Random file" is in the backlog.');
    expect(P.named("retry t1 with 'squadrant task retry t1 --project alpha'", "alpha")).toBe(`retry "Random file" with 'squadrant task retry t1 --project alpha'`);
    expect(P.named("Requested, not done yet: t1 is dropped. A failure shows on the card and in 'squadrant task show t1 --project alpha', and you are told.", "alpha"))
      .toBe('Requested, not done yet: "Random file" is dropped. A failure shows on the card.');
  });
  it("sends a pick with the words of its dialog", () => {
    const { P, sent } = page([card("t1", { stage: "progress", column: "waiting", light: "needs", holder: { role: "crew", name: "t1", agent: "claude", crewTaskId: "c1" }, waiting: { kind: "dialog", text: "Bash(ls)", since: 5 } })]);
    P.S.dialogs["alpha/t1"] = { since: 5, at: 1, options: ["Yes"] };
    P.ACTS.pick(P.M().by["alpha/t1"], { getAttribute: () => "0" });
    expect(sent).toEqual([{ type: "task.pick", id: "t1", option: "Yes", prompt: "Bash(ls)" }]);
  });
});

describe("dropped cards on the board", () => {
  it("are behind a button in the bar, which lists them whatever the Done column shows", () => {
    const { P, pl, layer } = page([card("t1"), dropped("t2"), dropped("t3", { parent: "t1" })]);
    expect(pl()).toMatch(/data-act="dropped"[^]*?Dropped<span class="h-count">2</);
    P.ACTS.dropped();
    expect(layer()).toContain("card t2");
    expect(layer()).toContain("card t3");
    expect(layer()).toMatch(/data-act="reopen" data-id="alpha\/t2"[^>]*>Back to backlog/);
  });

  it("has no button when nothing is dropped", () => {
    expect(page([card("t1")]).pl()).not.toContain('data-act="dropped"');
  });

  it("shows a dropped child in its parent, with the way back", () => {
    const { P, layer } = page([card("t1"), dropped("t2", { parent: "t1" })]);
    P.openCard("alpha/t1");
    expect(layer()).toMatch(/Dropped · 1[^]*card t2[^]*data-act="reopen" data-id="alpha\/t2"/);
  });

  it("offers Undo right after a drop, which undoes the drop", async () => {
    const { P, toast, sent } = page([card("t1")]);
    await P.doCard(P.M().by["alpha/t1"], { type: "task.drop" });
    expect(toast.button.textContent).toBe("Undo");
    toast.button.onclick();
    expect(sent.at(-1)).toEqual({ type: "task.undo-drop", id: "t1" });
    expect(toast.hidden).toBe(true);
  });
});

describe("how hard a card is", () => {
  it("shows on a card in every column, and in its drawer", () => {
    const at = (id: string, column: string, difficulty: string) => card(id, { stage: column, column, difficulty, difficultyWhy: "because", endedAt: Date.parse("2026-12-23T12:00:00Z") });
    const { P, pl, layer } = page([at("t1", "planning", "hard"), at("t2", "progress", "easy"), at("t3", "done", "hard")]);
    expect(pl().match(/class="b k hard" [^>]*title="because">/g)).toHaveLength(2);
    expect(pl().match(/class="b k easy" [^>]*title="because">/g)).toHaveLength(1);
    P.openCard("alpha/t2");
    expect(layer()).toMatch(/class="b k easy" [^>]*title="because">/);
  });
});

describe("the PR and the worktree of a card", () => {
  const wt = "/repo/alpha/.worktrees/alpha-t1-x";
  it("shows the worktree while there is no PR, and the PR link once there is one", () => {
    const none = page([card("t1", { stage: "progress", column: "progress", worktree: wt })]);
    expect(none.pl()).toContain('title="Worktree: ' + wt + '"');
    none.P.openCard("alpha/t1");
    expect(none.layer()).toContain("<dt>Worktree</dt>");
    expect(none.layer()).toContain('data-act="copywt"');

    const url = "https://github.com/o/r/pull/7";
    const pr = page([card("t1", { stage: "progress", column: "progress", worktree: wt, pr: { url, number: 7, state: "open", at: 1 } })]);
    expect(pr.pl()).toContain('href="' + url + '"');
    expect(pr.pl()).not.toContain("Worktree");
    pr.P.openCard("alpha/t1");
    expect(pr.layer()).toContain("<dt>PR</dt>");
    expect(pr.layer()).not.toContain("<dt>Worktree</dt>");
  });
});

describe("the tickets of a card", () => {
  it("are all links on the card and in its drawer; a closed one says so", () => {
    const url = "https://github.com/o/r/issues/12", two = "https://linear.app/acme/issue/ENG-4";
    const { P, pl, layer } = page([card("t1", { tickets: [{ url, key: "#12", title: "Export <b>", state: "closed" }, { url: two, key: "ENG-4" }] }), card("t2", { tickets: [{ url, key: "#12" }] })]);
    expect(pl()).toContain('href="' + url + '" class="b k ticket closed" title="Ticket, closed: Export &lt;b&gt;, ' + url + '"');
    expect(pl()).toContain('href="' + two + '" class="b k ticket"');
    P.openCard("alpha/t1");
    expect(layer()).toMatch(/<dt>Tickets<\/dt><dd><a [^>]*>#12 Export &lt;b&gt;<\/a> <span class="lbl">closed<\/span><br><a [^>]*>https:\/\/linear/);
    P.openCard("alpha/t2");
    expect(layer()).toContain("<dt>Ticket</dt>");
    expect(layer()).not.toContain("<dt>Links</dt>");
  });
  it("has the other links of the card below it in the drawer", () => {
    const url = "https://github.com/o/r/issues/12", more = "https://github.com/o/r/pull/8";
    const { P, layer } = page([card("t1", { tickets: [{ url, key: "#12" }], links: [{ url, at: 1 }, { url: more, title: "Second PR", at: 2 }] })]);
    P.openCard("alpha/t1");
    expect(layer()).toMatch(/<dt>Links<\/dt><dd><a [^>]*href="https:\/\/github.com\/o\/r\/pull\/8">Second PR<\/a><\/dd>/);
  });
});

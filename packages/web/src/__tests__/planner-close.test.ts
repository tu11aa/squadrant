// #1305 part 2: the board asks about open sessions when a card is marked done or dropped.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "../planner/client-cards.js";
import { CLIENT_SCRIPT } from "../planner/client.js";
import { VIEW_SCRIPT } from "../planner/view.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const card = (id: string, o: object = {}) => ({ id, project: "alpha", title: `card ${id}`, stage: "progress", column: "progress", light: "idle", facts: [], createdAt: 1, updatedAt: 1, rollovers: 0, createdBy: { role: "operator" }, ...o });
const captain = (o: object = {}) => ({ holder: { role: "captain", name: "t1-x", side: "t1-x", agent: "claude" }, ...o });
const crew = (id: string, o: object = {}) => card(id, { parent: "t1", holder: { role: "crew", name: `${id}-x`, crewTaskId: `c-${id}`, agent: "claude" }, ...o });

/** why: the answer of the unsaved-work check per card; "never" does not answer. */
function page(tasks: object[], why: Record<string, string | undefined> | "never" | "fails" = {}, stored: Record<string, string> = {}) {
  const board = { at: 1, today: "2026-12-23", projects: [{ name: "alpha", scope: "group:shop", commander: "idle" }], tasks, goals: [], loose: [] };
  const el = (o: object = {}): Any => ({ childNodes: [], focus() {}, ...o });
  const els: Record<string, Any> = { pl: el(), layer: el(), toast: el({ appendChild() {} }), data: el({ textContent: JSON.stringify({ mark: "1", data: { board, events: [], ends: {}, starts: {} } }) }) };
  const sent: Any[] = [], on: Record<string, (e: Any) => void> = {}, store = new Map(Object.entries(stored));
  const document = { getElementById: (id: string) => els[id] ?? null, createElement: (tag: string) => (tag === "button" ? { style: {} } : { content: { childNodes: [] } }), addEventListener: (k: string, f: (e: Any) => void) => { on[k] = f; }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: {}, documentElement: { clientWidth: 1200 } };
  const json = (v: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(v) });
  const fetch = (path: string, o?: Any) => {
    if (path === "act") { sent.push(JSON.parse(o.body).input.action); return json({ ok: true, message: "t1 is done." }); }
    if (path.startsWith("unsaved/")) return why === "never" ? new Promise(() => {}) : why === "fails" ? Promise.reject(new Error("no")) : json({ why: why[path.split("/")[2]!] });
    return json({ mark: "1" });
  };
  const env = { MOVES: PLANNER_MOVES, STAYS: PLANNER_STAYS, document, fetch, localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: unknown) => store.set(k, String(v)) }, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {} };
  const P = new Function(...Object.keys(env), `${DRAWER_RESIZE_SCRIPT}${VIEW_SCRIPT}${CARD_SCRIPT}${CLIENT_SCRIPT}; return {S,V,M:function(){return M;},render,ACTS,move,closeOne};`)(...Object.values(env)) as Any;
  const c = () => P.M().by["alpha/t1"];
  const tick = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
  const dialog = () => /<form class="modal" id="endf"[^]*?<\/form>/.exec(els.layer.__html ?? "")?.[0] ?? "";
  const ticked = () => /id="endclose"[^>]* checked/.test(dialog());
  const change = (id: string, checked: boolean) => on.change!({ target: { id, checked, getAttribute: () => null, closest: () => null } });
  const confirm = async () => { on.submit!({ preventDefault() {}, target: { id: "endf" } }); await tick(); };
  return { P, c, tick, dialog, ticked, change, confirm, sent, store, pl: () => els.pl.__html as string };
}

const open = [card("t1", captain()), crew("t2", { finished: { note: "ok", at: 1, for: "captain" } }), crew("t3", { finished: { note: "ok", at: 1, for: "captain" } }), crew("t4", { finished: { note: "ok", at: 1, for: "captain" } })];

describe("the close-sessions dialog", () => {
  it("names the open sessions of a done card and its finished children, the box ticked", async () => {
    const p = page(open);
    p.P.ACTS.done(p.c()); await p.tick();
    expect(p.dialog()).toContain("4 sessions are open: the captain and 3 crews.");
    expect(p.dialog()).toContain("Mark \"card t1\" done?".replace(/"/g, "&quot;"));
    expect(p.ticked()).toBe(true);
    await p.confirm();
    expect(p.sent).toEqual([{ type: "task.done", id: "t1" }]);
  });

  it("counts a session that took a task and was restarted in its own tab (#1385)", async () => {
    const taken = captain();
    for (const kind of ["done", "drop"] as const) {
      const p = page([card("t1", { holder: { ...taken.holder, pane: { workspaceId: "w", surfaceId: "s" } } })]);
      p.P.ACTS[kind](p.c()); await p.tick();
      expect(p.dialog()).toContain("1 session is open: the captain.");
      p.change("endclose", false);
      await p.confirm();
      expect(p.sent).toEqual([{ type: `task.${kind}`, id: "t1", keepSessions: true }]);
    }
  });

  it("keeps the sessions when the box is unticked", async () => {
    const p = page(open);
    p.P.ACTS.done(p.c()); await p.tick();
    p.change("endclose", false);
    await p.confirm();
    expect(p.sent).toEqual([{ type: "task.done", id: "t1", keepSessions: true }]);
  });

  it("does not count a child that stays open, but does on a drop, which starts unticked", async () => {
    const tasks = [card("t1", captain()), crew("t2")];
    const p = page(tasks);
    p.P.ACTS.done(p.c()); await p.tick();
    expect(p.dialog()).toContain("1 session is open: the captain.");
    p.P.closeOne();
    p.P.ACTS.drop(p.c()); await p.tick();
    expect(p.dialog()).toContain("2 sessions are open: the captain and 1 crew.");
    expect(p.ticked()).toBe(false);
    await p.confirm();
    expect(p.sent).toEqual([{ type: "task.drop", id: "t1", keepSessions: true }]);
  });

  it("is not shown without an open session", async () => {
    const p = page([card("t1", captain({ light: "closed" })), crew("t2", { light: "none" })]);
    p.P.ACTS.done(p.c()); await p.tick();
    expect(p.dialog()).toBe("");
    expect(p.sent).toEqual([{ type: "task.done", id: "t1" }]);
  });

  it("changes nothing on cancel, after a drag too", async () => {
    const p = page(open);
    p.P.move(p.c(), "done"); await p.tick();
    expect(p.dialog()).not.toBe("");
    p.P.closeOne();
    expect([p.dialog(), p.sent]).toEqual(["", []]);
  });

  it("names a working session and unsaved work, and leaves the box unticked", async () => {
    const p = page([card("t1", captain({ light: "working" })), crew("t2")], { t2: "2 files are not committed" });
    p.P.ACTS.drop(p.c()); await p.tick();
    expect(p.dialog()).toContain("is still working");
    expect(p.dialog()).toContain("crew t2-x: 2 files are not committed");
    expect(p.ticked()).toBe(false);
  });

  it("opens at once, unticked, while the check runs, and says when it cannot be known", async () => {
    const slow = page(open, "never");
    slow.P.ACTS.done(slow.c()); await slow.tick();
    expect(slow.dialog()).toContain("Checking for unsaved work");
    expect(slow.ticked()).toBe(false);
    const bad = page(open, "fails");
    bad.P.ACTS.done(bad.c()); await bad.tick();
    expect(bad.dialog()).toContain("could not be checked");
    expect(bad.ticked()).toBe(false);
  });

  it("does it every time, for done and drop apart, until asked again", async () => {
    const p = page(open);
    p.P.ACTS.done(p.c()); await p.tick();
    p.change("endevery", true); await p.confirm();
    p.P.ACTS.done(p.c()); await p.tick();
    expect(p.dialog()).toBe("");
    expect(p.sent).toHaveLength(2);
    p.P.ACTS.drop(p.c()); await p.tick();
    expect(p.dialog()).not.toBe("");
    p.P.closeOne();
    p.P.S.menu = "done"; p.P.render();
    expect(p.pl()).toContain("Ask about sessions again");
    p.P.ACTS.askagain();
    p.P.ACTS.done(p.c()); await p.tick();
    expect(p.dialog()).not.toBe("");
  });

  it("still asks when a session is working or has unsaved work, whatever was remembered", async () => {
    for (const p of [page([card("t1", captain({ light: "working" }))], {}, { "sq-planner-close": '{"done":true}' }), page(open, { t3: "1 commit is on no remote" }, { "sq-planner-close": '{"done":true}' })]) {
      p.P.ACTS.done(p.c()); await p.tick();
      expect(p.dialog()).not.toBe("");
      expect(p.ticked()).toBe(false);
      expect(p.sent).toEqual([]);
    }
  });
});

// #1269: the Planner tab against a daemon that is played here: what it reads, the one actor it acts as, what it serves.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerAction } from "@squadrant/shared";
import { createPlannerPanel } from "../planner/panel.js";
import { startWebServer } from "../web-server.js";

const TASK = {
  id: "t1", project: "alpha", title: "One", text: "the whole text", stage: "progress", column: "waiting", waiting: { kind: "finished", text: "ok", since: 5 }, light: "idle", facts: [], rollovers: 0,
  createdAt: 1, updatedAt: 2, createdBy: { role: "operator", via: "cli" }, told: "x", ownPrompts: ["y"],
  lastReview: { sha: "a1", at: 1, card: "c", findings: [], notes: "long notes" },
  messages: [{ id: "m1", kind: "note", from: "operator", text: "secret words", at: 1, state: "delivered", settledAt: 3 }],
};

function setup(o: { tasks?: object[]; projects?: object[]; fail?: string } = {}) {
  const docsRoot = mkdtempSync(join(tmpdir(), "planner-panel-"));
  const calls: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const shown: string[] = [];
  const s = { fail: o.fail, options: ["Yes", "No"], tabFails: undefined as string | undefined };
  const board = { at: 1, today: "2026-12-23", projects: o.projects ?? [{ name: "alpha", scope: "project:alpha", commander: "idle" }], tasks: o.tasks ?? [TASK], goals: [], loose: [] };
  const panel = createPlannerPanel({
    docsRoot, reveal: (p) => { shown.push(p); }, documentsBy: (by) => (by.includes("session:s1") ? [{ id: "wabc", title: "A prototype", kind: "proto", location: "/x", at: 9 }] : []),
    call: async (req) => {
      calls.push(req);
      if (s.fail) throw new Error(s.fail);
      switch (req.kind) {
        case "planner-board": return { ...board, at: Date.now() };
        case "planner-events": return [{ seq: 1, at: 1, project: "alpha", task: "t1", kind: "task.created", text: "Created: One", by: TASK.createdBy }];
        case "planner-tab": if (s.tabFails) throw new Error(s.tabFails); return { options: s.options };
        case "planner-run-report": return { asked: req.at ?? "all" };
        case "planner-do": return { message: "t1 is done.", task: TASK };
      }
      throw new Error(`unexpected ${String(req.kind)}`);
    },
  });
  const get = async (path: string, q = "") => { const r = await panel.get!(path, new URLSearchParams(q)); return r && (r.contentType === "application/json" ? JSON.parse(String(r.body)) : { ...r, body: String(r.body) }); };
  return { panel, calls, shown, tasks: board.tasks as any[], get, docsRoot, s, last: () => calls.at(-1)! };
}

describe("reading", () => {
  it("gives the board, the log and the ends of the periods, without the long texts", async () => {
    const x = setup();
    const { data } = await x.get("data");
    expect(data).toMatchObject({ ends: { week: "2026-12-27", month: "2026-12-31" }, starts: { week: "2026-12-21", month: "2026-12-01" }, events: [{ seq: 1 }] });
    expect(data.board.tasks[0]).toMatchObject({ id: "t1", last: { from: "operator", state: "delivered", at: 3 } });
    for (const k of ["messages", "text", "told", "ownPrompts", "lastReview"]) expect(data.board.tasks[0]).not.toHaveProperty(k);
  });
  it("gives what the last review left open, cut, with the way to the whole file (t86)", async () => {
    const x = setup({ tasks: [{ ...TASK }] });
    const dir = join(x.docsRoot, "alpha/tasks/t1"); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "review-2.md"), "# Review 2\n\nall of it");
    mkdirSync(join(x.docsRoot, "alpha/tasks/t9")); writeFileSync(join(x.docsRoot, "alpha/tasks/t9/review-2.md"), "of a card that was merged in");
    const f = { level: "bug", where: "a.ts:1", round: 1, at: 1, tries: 1 };
    Object.assign(x.tasks[0], { files: [{ path: join(x.docsRoot, "alpha/tasks/t9/review-2.md"), at: 1 }, { path: join(dir, "review-2.md"), title: "Review 2", at: 1 }], rounds: { n: 2, loop: 2, findings: [
      { ...f, id: "F1", what: "x".repeat(3000), state: "open" }, { ...f, id: "F2", what: "y", state: "follow-up", card: "t9" }, { ...f, id: "F3", what: "z", state: "noted" }] } });
    const { data } = await x.get("data"), c = data.board.tasks[0];
    expect(c).not.toHaveProperty("rounds");
    expect(c.review).toMatchObject({ n: 2, round: 2, of: 5, tries: 3, href: "doc/alpha/t1/file-1", followUps: 1, open: [{ id: "F1", level: "bug", tries: 1, where: "a.ts:1" }] });
    expect(c.review.open[0].what.length).toBe(400);
    expect((await x.get("doc/alpha/t1/file-1")).body).toContain("all of it");
  });
  it("sends nothing again while nothing changed, although the clock moved", async () => {
    const x = setup();
    const { mark } = await x.get("data");
    expect(await x.get("data", `have=${encodeURIComponent(mark)}`)).toEqual({ mark, page: expect.any(String) });
  });
  it("one card in full, with its files and the documents its session made", async () => {
    const x = setup({ tasks: [{ ...TASK, holder: { role: "crew", name: "one", agent: "claude", sessionId: "s1", cwd: "/w" }, plan: { note: "", path: "gone.md", at: 1 } }] });
    mkdirSync(join(x.docsRoot, "alpha/tasks/t1"), { recursive: true });
    writeFileSync(join(x.docsRoot, "alpha/tasks/t1/brief.md"), "# <b>brief</b>");
    const r = await x.get("task/alpha/t1");
    expect(r.task.messages[0].text).toBe("secret words");
    expect(r.docs).toMatchObject([{ kind: "brief", href: "doc/alpha/t1/brief" }, { kind: "plan", title: "Plan: /w/gone.md is not there" }, { kind: "proto", href: "../workspace/item/wabc" }]);
    expect(await x.get("doc/alpha/t1/brief")).toEqual({ contentType: "text/plain; charset=utf-8", body: "# <b>brief</b>" });
  });
  it("shows only a folder document in Finder, and only one the card lists", async () => {
    const x = setup({ tasks: [{ ...TASK, plan: { note: "", path: "run", at: 1 }, holder: { role: "crew", name: "one", agent: "claude", cwd: "" } }] });
    const run = join(x.docsRoot, "run");
    mkdirSync(join(x.docsRoot, "alpha/tasks/t1"), { recursive: true });
    writeFileSync(join(x.docsRoot, "alpha/tasks/t1/brief.md"), "b");
    mkdirSync(run);
    x.tasks[0].plan.path = run;
    const { docs } = await x.get("task/alpha/t1");
    expect(docs.map((d: { folder?: boolean }) => d.folder)).toEqual([undefined, true]);
    const reveal = (href: string) => x.panel.act!("reveal", { project: "alpha", id: "t1", href });
    expect(await reveal("doc/alpha/t1/plan")).toEqual({ ok: true, message: "Shown in its folder." });
    for (const href of ["doc/alpha/t1/brief", "/etc"]) expect(await reveal(href)).toMatchObject({ ok: false });
    expect(x.shown).toEqual([run]);
  });
  it("serves only the files of a record, by name", async () => {
    const x = setup();
    writeFileSync(join(x.docsRoot, "outside.md"), "no");
    for (const p of ["doc/alpha/t1/plan", "doc/alpha/t1/result", "doc/alpha/t1/../../outside.md", "doc/alpha/t9/brief", "doc/alpha/t1/__proto__", "task/alpha/t1/x", "etc/passwd", "task"]) expect(await x.get(p), p).toBeNull();
  });
  it("t63: the runs of a scope, and one of them by the time it began", async () => {
    const x = setup();
    expect(await x.get("report/group%3Ashop")).toEqual({ asked: "all" }); expect(x.last()).toEqual({ kind: "planner-run-report", scope: "group:shop" });
    expect(await x.get("report/group%3Ashop/17")).toEqual({ asked: 17 });
    for (const p of ["report/s/..", "report/s/1x", "report/s/17/more"]) expect(await x.get(p)).toBeNull();
  });
  it("Home gets the count of the cards that wait, and nothing else", async () => {
    expect(await setup().panel.summary()).toEqual({ level: "attention", badge: 1, lines: ["1 card waits for you."], needs: [{ level: "attention", text: "Cards wait for you", count: 1 }] });
    const asks = { ...TASK, stage: "planning", column: "planning", waiting: { kind: "question", text: "A or B?", since: 5 } };
    expect(await setup({ tasks: [asks, { ...TASK, column: "planning", stage: "planning", waiting: undefined }] }).panel.summary()).toMatchObject({ level: "attention", badge: 1 });
    expect(await setup({ tasks: [] }).panel.summary()).toEqual({ level: "ok", lines: ["Nothing waits for you."] });
    expect(await setup({ projects: [] }).panel.summary()).toMatchObject({ level: "ok" });
    expect(await setup({ fail: "connect ECONNREFUSED" }).panel.summary()).toMatchObject({ level: "ok" });
  });
  it("the page is whole, asks nothing from outside, and carries text that cannot leave its script", async () => {
    const html = String(await setup({ tasks: [{ ...TASK, title: "</script><script>alert(1)</script>" }] }).panel.page());
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toMatch(/(src|href)="https?:|@import|url\(http/);
    const scripts = [...html.matchAll(/<script>([^]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(() => new Function(scripts[0][1])).not.toThrow();
  });
  it("a daemon that does not answer still gives a page, which says why", async () => { expect(String(await setup({ fail: "no daemon" }).panel.page())).toContain("no daemon"); });
});

describe("acting", () => {
  const ACTIONS: PlannerAction[] = [
    { type: "task.create", title: "A", text: "A\nb", due: "2026-12-25", difficulty: "hard", start: true, goal: "g1" }, { type: "task.move", id: "t1", to: "planning" }, { type: "task.accept-plan", id: "t1" },
    { type: "task.revise-plan", id: "t1", comment: "two" }, { type: "task.answer", id: "t1", text: "B" }, { type: "task.pick", id: "t1", option: "Yes" }, { type: "task.done", id: "t1" }, { type: "task.redo", id: "t1" }, { type: "task.redo", id: "t1", comment: "no" },
    { type: "task.drop", id: "t1" }, { type: "task.reopen", id: "t1" }, { type: "task.resume", id: "t1" }, { type: "task.retry", id: "t1" }, { type: "task.link", id: "t1", goal: "g1" }, { type: "task.link", id: "t1", goal: null },
    { type: "task.due", id: "t1", due: "2026-12-25" }, { type: "task.due", id: "t1", due: null }, { type: "session.adopt", sessionId: "s" }, { type: "session.dismiss", sessionId: "s" },
    { type: "goal.create", text: "G", horizon: "day" }, { type: "goal.edit", id: "g1", text: "H", horizon: "week" }, { type: "goal.carry", id: "g1" }, { type: "goal.let-go", id: "g1" }, { type: "goal.reach", id: "g1" }, { type: "goal.delete", id: "g1" }, { type: "chat.ask", text: "Where am I?" },
  ];
  it.each(ACTIONS.map((a) => [a.type, a] as const))("%s goes through the door as the operator, on the board", async (_t, action) => {
    const x = setup();
    expect(await x.panel.act!("do", { project: "alpha", action, by: { role: "commander", via: "cli" } })).toEqual({ ok: true, message: "t1 is done.", id: "alpha/t1" });
    expect(x.calls).toEqual([{ kind: "planner-do", project: "alpha", action, by: { role: "operator", via: "board" } }]);
  });
  it("a refusal is the daemon's own sentence", async () => {
    const x = setup({ fail: "that move is not defined. From Done a task can go to: Backlog" });
    expect(await x.panel.act!("do", { project: "alpha", action: { type: "task.move", id: "t1", to: "progress" } })).toEqual({ ok: false, message: "that move is not defined. From Done a task can go to: Backlog" });
  });
  it("no answer is said in words: not running, or maybe done", async () => {
    const say = async (fail: string) => (await setup({ fail }).panel.act!("do", { project: "alpha", action: { type: "task.done", id: "t1" } })).message;
    expect(await say("control plane unavailable: cannot reach squadrantd socket")).toBe("The daemon is not running. Nothing was changed.");
    expect(await say("control plane unavailable: request timed out")).toBe("The daemon did not answer in time. It may still have been done; the card will show it.");
  });
  it("what is not an action never reaches the daemon", async () => {
    const x = setup();
    for (const [a, i] of [["do", { project: "alpha", action: { type: "task.explode" } }], ["do", { project: "alpha", action: { type: "task.answer", id: "t1", text: " " } }], ["do", { action: { type: "task.done", id: "t1" } }], ["do", null], ["tab", { project: "alpha" }], ["other", { project: "alpha" }]] as const) {
      expect((await x.panel.act!(a, i)).ok, JSON.stringify([a, i])).toBe(false);
    }
    expect(x.calls).toEqual([]);
  });
  it("reads the options of an open dialog of a crew, once, and brings a tab to the front", async () => {
    const quiet = setup();
    expect(await quiet.get("dialog/alpha/t1")).toEqual({ options: [] });
    expect(quiet.calls.some((c) => c.kind === "planner-tab")).toBe(false);
    const x = setup({ tasks: [{ ...TASK, holder: { role: "crew", name: "one", agent: "claude", crewTaskId: "c" }, waiting: { kind: "dialog", text: "Run it?", since: 7 } }] });
    for (let i = 0; i < 3; i++) expect(await x.get("dialog/alpha/t1")).toEqual({ options: ["Yes", "No"] });
    expect(x.calls.filter((c) => c.kind === "planner-tab")).toEqual([{ kind: "planner-tab", project: "alpha", task: "t1" }]);
    expect((await x.panel.act!("tab", { project: "alpha", id: "t1" })).ok).toBe(true);
    expect(x.last()).toEqual({ kind: "planner-tab", project: "alpha", task: "t1", show: true });
  });
});

it("a dialog whose options cannot be read says why, and the card shows it", async () => {
  const held = { ...TASK, holder: { role: "crew", name: "one", agent: "claude", crewTaskId: "c" }, waiting: { kind: "dialog", text: "Run it?", since: 7 } };
  const none = setup({ tasks: [held] });
  none.s.options = [];
  expect(await none.get("dialog/alpha/t1")).toEqual({ options: [], why: "The options of this dialog could not be read from its tab." });
  const broken = setup({ tasks: [held] });
  broken.s.tabFails = "cmux is gone";
  expect(await broken.get("dialog/alpha/t1")).toEqual({ options: [], why: "The options of this dialog could not be read: cmux is gone" });
});

it("another site can neither send an action nor frame the page", async () => {
  const x = setup();
  const h = await startWebServer({ port: 0, intervalMs: 60_000, sockPath: join(x.docsRoot, "no.sock"), panels: [x.panel], logPath: join(x.docsRoot, "no.log"), prioritiesPath: join(x.docsRoot, "no.md"),
    runners: { probeCmuxBin: async () => true, probeOnPath: async () => true, pathExists: () => true, loadConfig: () => { throw new Error("none"); }, loadSessionsHashes: () => [] } });
  try {
    const url = `http://127.0.0.1:${h.port}/panel/planner/`;
    const body = JSON.stringify({ action: "do", input: { project: "alpha", action: { type: "task.done", id: "t1" } } });
    const send = (headers: Record<string, string>) => fetch(`${url}act`, { method: "POST", headers, body });
    x.calls.length = 0;
    expect((await send({ origin: "https://example.com", "content-type": "application/json" })).status).toBe(403);
    expect((await send({ origin: "null", "content-type": "application/json" })).status).toBe(403);
    expect((await send({ origin: `http://127.0.0.1:${h.port}`, "content-type": "text/plain" })).status).toBe(415);
    expect(x.calls).toEqual([]);
    expect((await send({ origin: `http://127.0.0.1:${h.port}`, "content-type": "application/json" })).status).toBe(200);
    expect((await fetch(url)).headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
  } finally { await h.close(); }
});

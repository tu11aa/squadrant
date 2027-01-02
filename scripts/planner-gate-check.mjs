#!/usr/bin/env node
// #1298: the gate for the board (#1269). With no screen: print the whole board as data from the one read, and do every
// action of the board through the one door. Runs only against an isolated daemon, on a project made for it.
//
//   squadrant dev up --root <dir>; eval "$(squadrant dev env --root <dir>)"
//   node scripts/planner-gate-check.mjs [--project gate] [--json]
//
// No agent session is started: the project's captain is not running, so a start stops at its step with a reason, which
// is one of the things to check. What a session would report is sent here in its place.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const project = arg("--project", "gate");
const config = process.env.SQUADRANT_CONFIG && resolve(process.env.SQUADRANT_CONFIG);
if (!config || config === join(homedir(), ".config", "squadrant", "config.json")) {
  console.error("gate check: set SQUADRANT_CONFIG to an isolated config (squadrant dev up); it never runs on the real daemon");
  process.exit(2);
}
const root = dirname(config);

function ask(msg) {
  return new Promise((done, fail) => {
    const c = createConnection(join(root, "squadrant.sock"));
    let buf = "";
    c.setTimeout(10_000, () => { c.destroy(); fail(new Error("the daemon did not answer")); });
    c.on("connect", () => c.write(JSON.stringify(msg) + "\n"));
    c.on("data", (d) => { buf += d; if (buf.includes("\n")) { c.destroy(); const r = JSON.parse(buf.slice(0, buf.indexOf("\n"))); if (r.ok) done(r.reply); else fail(new Error(r.error)); } });
    c.on("error", fail);
  });
}

// A project of its own, switched on; the daemon reads the config again.
const cfg = JSON.parse(readFileSync(config, "utf8"));
if (!cfg.projects[project]) {
  const dir = join(root, project);
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    execFileSync("git", ["-c", "user.name=gate", "-c", "user.email=gate@example.invalid", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir });
  }
  cfg.projects[project] = { path: dir, captainName: `${project}-captain-not-running`, spokeVault: join(root, "hub", project), host: "local", commander: true };
  writeFileSync(config, JSON.stringify(cfg, null, 2) + "\n");
}
await ask({ kind: "config-reload" });

// As the dashboard will ask: the operator, through the board.
const OPERATOR = { role: "operator", via: "board" };
const act = (action, by = OPERATOR) => ask({ kind: "planner-do", project, action, by });
const board = () => ask({ kind: "planner-board", projects: [project] });
const card = async (id) => (await board()).tasks.find((t) => t.id === id);
const wait = async (id, ok, what) => { for (let i = 0; i < 100; i++) { const t = await card(id); if (ok(t)) return t; await new Promise((r) => setTimeout(r, 200)); } throw new Error(`${id}: ${what} did not happen`); };
const stepFailed = (t) => t.setup?.steps.some((s) => s.state === "failed");
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

const rows = [];
class NotProven extends Error {}
/** A goal of an earlier period cannot be made through the door, so its last day is set back in the dev root's file. */
function age(goal) {
  const file = join(root, "planner", "goals", `${goal.scope.replace(":", "-")}.json`);
  const all = JSON.parse(readFileSync(file, "utf8"));
  all.goals.find((g) => g.id === goal.id).deadline = day(-1);
  writeFileSync(file, JSON.stringify(all));
}
async function check(name, f) {
  try { rows.push(["pass", name, String((await f()) ?? "")]); } catch (e) { rows.push([e instanceof NotProven ? "not proven" : "FAIL", name, e.message]); }
}
const expect = (ok, what) => { if (!ok) throw new Error(`expected ${what}`); };
async function refused(p, re) { try { await p; } catch (e) { expect(re.test(e.message), `a refusal like ${re}, got: ${e.message}`); return e.message; } throw new Error("was accepted"); }

let n = 0;
/** A task whose session is up, as if one had been opened. */
async function running(as = "captain", more = {}) {
  const { task } = await act({ type: "task.create", title: `${as} task ${++n}`, difficulty: as === "captain" ? "hard" : "easy", start: true, ...more });
  await wait(task.id, stepFailed, "the start to stop (no captain runs)");
  await ask({ kind: "planner-holder", project, task: task.id, holder: { role: as, name: task.id, agent: "claude", sessionId: `gate-${Date.now()}-${task.id}` } });
  await ask({ kind: "planner-prompted", project, task: task.id, text: "📨 brief" });
  return { id: task.id, me: { role: as, via: "mcp", task: task.id } };
}

await check("new card, backlog", async () => { const r = await act({ type: "task.create", title: "Card", text: "whole text", due: day(1) }); expect(r.task.stage === "backlog" && r.task.due === day(1), "a backlog card with its date"); return r.message; });
await check("new card, start now, no difficulty: the butler judges", async () => { const r = await act({ type: "task.create", title: "Judge me", start: true }); const j = r.task.setup.steps.find((s) => s.key === "judge"); expect(j.state === "running", "a running judge step"); return r.message; });
let stuck;
await check("a failed start keeps the card, with the step and the reason", async () => { const { task } = await act({ type: "task.create", title: "Cannot start", start: true, difficulty: "hard" }); stuck = task.id; const t = await wait(task.id, stepFailed, "the failure"); expect(t.column === "planning" && t.facts.includes("setup-failed"), "the card in its column"); return t.setup.steps.find((s) => s.state === "failed").reason; });
await check("try again", async () => { const r = await act({ type: "task.retry", id: stuck }); await wait(stuck, stepFailed, "the second try"); return r.message; });
await check("back to backlog from a failed start", async () => { const r = await act({ type: "task.move", id: stuck, to: "backlog" }); expect((await card(stuck)).column === "backlog" && !(await card(stuck)).setup, "a clean backlog card"); return r.message; });
await check("Plan (Backlog to Planning)", async () => { const { task } = await act({ type: "task.create", title: "Plan me" }); const r = await act({ type: "task.move", id: task.id, to: "planning" }); expect(r.task.setup.as === "captain" && r.task.stage === "planning", "a captain being started"); return r.message; });
await check("Do it now (Backlog to In progress)", async () => { const { task } = await act({ type: "task.create", title: "Do me" }); const r = await act({ type: "task.move", id: task.id, to: "progress" }); expect(r.task.setup.as === "captain" && r.task.stage === "progress", "a captain without a plan step"); return r.message; });
await check("Do it now on a card a crew held: that crew comes back", async () => { const { id } = await running("crew"); const { holder } = await card(id); await act({ type: "task.move", id, to: "backlog" }); const r = await act({ type: "task.move", id, to: "progress" }); expect(r.task.setup.as === "crew" && r.task.holder?.sessionId === holder.sessionId, "the same crew session"); return r.message; });
await check("Approve plan", async () => { const { id, me } = await running(); await act({ type: "report.plan-ready", id, note: "three steps", path: "/plan.md" }, me); expect((await card(id)).waiting?.kind === "plan", "the card to wait"); const r = await act({ type: "task.accept-plan", id }); expect((await card(id)).stage === "progress", "In progress"); return r.message; });
await check("no building without a plan for a captain squadrant started", async () => { const { id, me } = await running(); const said = await refused(act({ type: "report.no-plan", id, why: "one line" }, me), /only the captain of a session the operator opened/); expect((await card(id)).stage === "planning", "the card still in Planning"); return said; });
await check("Revise plan", async () => { const { id, me } = await running(); await act({ type: "report.plan-ready", id, note: "three steps" }, me); const r = await act({ type: "task.revise-plan", id, comment: "two steps are enough" }); const t = await card(id); expect(t.stage === "planning" && !t.plan && t.messages.at(-1).text.includes("two steps"), "Planning, with the comment on its way"); return r.message; });
await check("Answer on the card", async () => { const { id, me } = await running(); await act({ type: "report.ask", id, question: "A or B?" }, me); const q = await card(id); expect(q.waiting?.kind === "question" && q.column === "planning", "the question on the card, still in Planning"); const r = await act({ type: "task.answer", id, text: "B" }); expect(!(await card(id)).question, "no open question"); return r.message; });
await check("a child's question: asked its captain, passed up, answered, and shown to the captain", async () => {
  const p = await running();
  const { task } = await act({ type: "task.create", title: "Child", parent: p.id, step: "2.1" }, p.me);
  await act({ type: "task.start", id: task.id }); await wait(task.id, stepFailed, "the start to stop");
  await ask({ kind: "planner-holder", project, task: task.id, holder: { role: "crew", name: task.id, agent: "claude", sessionId: `gate-${Date.now()}` } });
  await ask({ kind: "planner-prompted", project, task: task.id, text: "📨 brief" });
  const crew = { role: "crew", via: "mcp", task: task.id };
  await act({ type: "report.ask", id: task.id, question: "Drop it?" }, crew);
  const asked = await card(task.id);
  expect(asked.column === "progress" && asked.question.for === "captain", "the captain to be asked first");
  await act({ type: "report.pass-up", id: task.id, note: "I would keep it" }, p.me);
  expect((await card(task.id)).column === "waiting", "the operator to be asked");
  await act({ type: "task.answer", id: task.id, text: "keep it" });
  const parent = await card(p.id);
  expect(parent.messages.at(-1).text.includes("keep it") && parent.children.total === 1, "the captain to see the answer");
  return "step 2.1, both told";
});
await check("Pick an option of an open dialog", async () => { const { id } = await running("crew"); return refused(act({ type: "task.pick", id, option: "Yes" }), /only a crew's dialog/); });
await check("Done, with open children and an open PR named", async () => { const { id, me } = await running(); await act({ type: "task.create", title: "Left open", parent: id }, me); await act({ type: "report.finished", id, note: "ok", report: "/r.md", pr: "https://github.com/example/example/pull/1" }, me); const t = await card(id); expect(t.waiting.kind === "finished" && t.pr.number === 1, "the finished note and the PR"); const r = await act({ type: "task.done", id }); expect(/Still open: .*Left open.*PR is still open/.test(r.message), "both named"); return r.message; });
await check("Redo with a comment", async () => { const { id, me } = await running(); await act({ type: "report.finished", id, note: "ok" }, me); const r = await act({ type: "task.redo", id, comment: "the total is wrong" }); expect(!(await card(id)).finished, "no finished note"); return r.message; });
await check("Drop: the card is kept", async () => { const { id, me } = await running(); await act({ type: "report.finished", id, note: "ok" }, me); const r = await act({ type: "task.drop", id }); expect((await card(id)).column === "dropped", "a dropped card"); return r.message; });
await check("Undo a drop: the card is back where it was", async () => { const { id, me } = await running(); await act({ type: "report.finished", id, note: "ok" }, me); await act({ type: "task.drop", id }); const r = await act({ type: "task.undo-drop", id }); expect((await card(id)).finished, "its finished note"); return r.message; });
await check("an agent's new card names its ticket, or says that there is none; one ticket on two cards is named", async () => {
  const agent = { role: "session", via: "mcp" }, ticket = "https://github.com/example/example/issues/7";
  const why = await refused(act({ type: "task.create", title: "Found this" }, agent), /planner_find/);
  await act({ type: "task.create", title: "Found this", ticket: null }, agent);
  const { task } = await act({ type: "task.create", title: "With a ticket", ticket }, agent);
  await refused(act({ type: "task.create", title: "The same again", ticket }, agent), new RegExp(`on ${task.id} `));
  const mine = await act({ type: "task.create", title: "The operator's own", text: ticket });
  expect(mine.message.includes(task.id) && (await card(task.id)).tickets[0].key === "#7", "the operator to be told, and the ticket on the card");
  return why;
});
await check("Merge two cards: one has everything, the other is dropped as it was and comes back", async () => {
  const [a, b] = [await act({ type: "task.create", title: "Stays", text: "one https://github.com/example/example/issues/8" }), await act({ type: "task.create", title: "Goes", text: "two https://github.com/example/example/issues/9", due: day(2) })].map((r) => r.task.id);
  await act({ type: "task.attach", id: b, url: "https://example.invalid/page" });
  await refused(act({ type: "task.merge", id: b, into: a }, { role: "commander", via: "mcp" }), /own words/);
  const r = await act({ type: "task.merge", id: b, into: a });
  const [stays, goes] = [await card(a), await card(b)];
  expect(stays.text.includes("two https") && stays.tickets.length === 2 && stays.links.length === 1 && stays.due === day(2), "text, tickets, link and date");
  expect(goes.column === "dropped" && goes.mergedInto === a && goes.text.startsWith("two"), "the other one dropped, unchanged");
  await act({ type: "task.undo-drop", id: b });
  expect((await card(b)).column === "backlog" && !(await card(b)).mergedInto, "it to come back");
  const run = await running();
  await refused(act({ type: "task.merge", id: run.id, into: a }), /other way round/);
  await act({ type: "task.merge", id: a, into: run.id });
  return r.message;
});
await check("Resume a lost session", async () => { const { id } = await running(); const t = await wait(id, (x) => x.waiting?.kind === "lost", "the session to be seen as lost"); expect(t.holder.sessionId, "its session id"); return (await act({ type: "task.resume", id })).message; });
await check("pull a running card back to Backlog", async () => { const { id } = await running(); const r = await act({ type: "task.move", id, to: "backlog" }); expect((await card(id)).column === "backlog", "Backlog"); return r.message; });
await check("reopen a done card", async () => { const { task } = await act({ type: "task.create", title: "Again" }); await act({ type: "task.move", id: task.id, to: "done" }); await act({ type: "task.move", id: task.id, to: "backlog" }); expect((await card(task.id)).column === "backlog", "Backlog"); });
await check("a move that is not defined names the allowed ones", async () => { const { task } = await act({ type: "task.create", title: "Moves" }); await refused(act({ type: "task.move", id: task.id, to: "waiting" }), /by itself/); await act({ type: "task.move", id: task.id, to: "done" }); return refused(act({ type: "task.move", id: task.id, to: "progress" }), /can go to: Backlog/); });
await check("a session cannot mark its card done", async () => { const { id, me } = await running(); await act({ type: "report.finished", id, note: "ok" }, me); await refused(act({ type: "task.move", id, to: "done" }, me), /refused/); return refused(act({ type: "task.done", id }, me), /refused/); });

let goal, linked;
await check("add a goal", async () => { const r = await act({ type: "goal.create", text: "Four screens", horizon: "week" }); goal = r.goal.id; return r.message; });
await check("card onto a goal", async () => { const { task } = await act({ type: "task.create", title: "Linked" }); linked = task.id; const r = await act({ type: "task.link", id: task.id, goal }); expect((await card(task.id)).goalId === goal, "the goal on the card"); return r.message; });
await check("goal onto a child: the whole family, through its parent", async () => { const { id, me } = await running(); const { task } = await act({ type: "task.create", title: "Kid", parent: id }, me); const why = await refused(act({ type: "task.link", id: task.id, goal }), /link its parent/); await act({ type: "task.link", id, goal }); const kid = await card(task.id); expect(kid.goalId === goal && (await card(id)).tells.includes("Four screens"), "both to have it, and the session to be told"); return why; });
await check("goal removed from a card", async () => (await act({ type: "task.link", id: linked, goal: null })).message);
await check("edit a goal", async () => (await act({ type: "goal.edit", id: goal, text: "Three screens" })).message);
await check("goal onto another period", async () => { const r = await act({ type: "goal.edit", id: goal, horizon: "month" }); expect(r.goal.horizon === "month", "the month"); return r.message; });
await check("card onto a period: its due date, its goal stays", async () => { const t = (await board()).tasks.find((x) => x.goal === goal); await act({ type: "task.due", id: t.id, due: day(0) }); const c = await card(t.id); expect(c.due === day(0) && c.goal === goal, "both"); return `due ${c.due}`; });
await check("carry over a goal of an earlier period", async () => { const g = (await act({ type: "goal.create", text: "Old", horizon: "day" })).goal; age(g); expect((await board()).goals.find((x) => x.id === g.id).leftOver, "it to be left over"); return (await act({ type: "goal.carry", id: g.id })).message; });
await check("reopen a closed goal", async () => { const g = (await act({ type: "goal.create", text: "Again", horizon: "day" })).goal; await act({ type: "goal.let-go", id: g.id }); return (await act({ type: "goal.reopen", id: g.id })).message; });
await check("mark reached with open work: warned, then confirmed", async () => { const g = (await act({ type: "goal.create", text: "Early", horizon: "day" })).goal; await act({ type: "task.create", title: "Still open", goal: g.id }); const r = await act({ type: "goal.reach", id: g.id }); expect(r.open?.length === 1 && r.goal.state === "open", "a warning and no change"); return (await act({ type: "goal.reach", id: g.id, withOpen: true })).message; });
await check("let a goal go", async () => { const g = (await act({ type: "goal.create", text: "Gone", horizon: "day" })).goal; return (await act({ type: "goal.let-go", id: g.id })).message; });
await check("mark a goal reached", async () => { const g = (await act({ type: "goal.create", text: "Won", horizon: "day" })).goal; return (await act({ type: "goal.reach", id: g.id })).message; });
await check("delete a goal; it stays in the history", async () => { const g = (await act({ type: "goal.create", text: "Oops", horizon: "day" })).goal; await act({ type: "goal.delete", id: g.id }); const v = (await board()).goals.find((x) => x.id === g.id); expect(v.state === "deleted" && v.history.length === 2, "a deleted goal with two events"); });
await check("plan this goal", async () => { const r = await act({ type: "task.create", title: "Three screens", difficulty: "hard", goal, start: true }); expect(r.task.setup.as === "captain" && r.task.goal === goal, "a captain, linked"); return r.message; });
await check("the plan of a goal: three phases, started one after the other", async () => {
  const g = (await act({ type: "goal.create", text: "In phases", horizon: "week" })).goal.id;
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await act({ type: "task.create", title: `Phased ${i + 1}`, difficulty: "easy" })).task.id);
  const [a, b, c, d, e, f] = ids;
  await act({ type: "goal.order", id: g, order: `${a} ${b} ${c} > ${d} ${e} > ${f}` });
  const states = async () => (await board()).goals.find((x) => x.id === g).phases.map((p) => p.state).join(" ");
  const ready = async () => (await ask({ kind: "planner-events", project, goal: g })).filter((x) => x.kind === "goal.phase-ready").length;
  const announced = async (count) => { for (let i = 0; i < 100 && await ready() < count; i++) await new Promise((r) => setTimeout(r, 200)); expect(await ready() === count, `${count} announced phases`); };
  let news = 0;
  expect(await states() === "ready waits waits", "only the first phase to be ready");
  for (const [phase, next] of [[[a, b, c], "through ready waits"], [[d, e], "through through ready"], [[f], "through through through"]]) {
    await act({ type: "goal.start", id: g });
    await refused(act({ type: "goal.start", id: g }), /not through yet/);
    for (const id of phase) {
      await wait(id, stepFailed, "the start to stop (no captain runs)");
      await ask({ kind: "planner-holder", project, task: id, holder: { role: "crew", name: id, agent: "claude", sessionId: `gate-${Date.now()}-${id}` } });
      await ask({ kind: "planner-prompted", project, task: id, text: "📨 brief" });
      await act({ type: "report.finished", id, note: "ok" }, { role: "crew", via: "mcp", task: id });
    }
    expect(await states() === next, next);
    // The daemon looks on its own clock; a phase that is started before it looked is no news.
    if (next.includes("ready")) await announced(++news);
  }
  await new Promise((r) => setTimeout(r, 6_000));
  expect(await ready() === 2, "one event for each phase after the first, and no more");
  return refused(act({ type: "goal.start", id: g }), /every phase/);
});
// These two need an ordinary Claude session running in the project's folder; open two to prove both.
const loose = async () => { const s = (await board()).loose[0]; if (!s) throw new NotProven(`no ordinary session runs in ${join(root, project)}; open one there and run this again`); return s; };
await check("a session nobody knows is refused", async () => { await refused(act({ type: "session.adopt", sessionId: "none-such" }), /without a task/); return refused(act({ type: "session.dismiss", sessionId: "none-such" }), /without a task/); });
await check("session without a card: make a card", async () => { const s = await loose(); const r = await act({ type: "session.adopt", sessionId: s.sessionId, title: "Made from a session" }); expect((await card(r.task.id)).holder.sessionId === s.sessionId, "it to hold the card"); return r.message; });
await check("session without a card: dismiss", async () => { const s = await loose(); await act({ type: "session.dismiss", sessionId: s.sessionId }); expect(!(await board()).loose.some((x) => x.sessionId === s.sessionId), "it to be gone from the list"); return s.name; });
await check("notifications and history: every change with its time and who made it", async () => { const e = await ask({ kind: "planner-events", project }); expect(e.length > 60 && e.every((x) => x.at && x.by?.role && x.text) && e.every((x, i) => !i || x.seq === e[i - 1].seq + 1), "a whole log"); expect(e.some((x) => x.by.role === "operator" && x.by.via === "board"), "the board as the way in"); return `${e.length} events`; });

const b = await board();
await check("the board has everything a card and the sidebar draw", () => {
  const need = ["id", "project", "title", "text", "stage", "column", "light", "facts", "createdBy", "messages", "rollovers"];
  for (const t of b.tasks) for (const k of need) expect(t[k] !== undefined, `${t.id}.${k}`);
  for (const g of b.goals) for (const k of ["text", "horizon", "deadline", "daysLeft", "linked", "done", "leftOver", "history", "state"]) expect(g[k] !== undefined, `${g.id}.${k}`);
  const has = (f, what) => expect(b.tasks.some(f), what);
  has((t) => t.parent && t.step === "2.1", "a child with its step"); has((t) => t.holder?.sessionId, "a session id"); has((t) => t.setup, "setup steps");
  has((t) => t.waiting?.where, "where to answer"); has((t) => t.pr, "a PR"); has((t) => t.goalId, "a goal"); has((t) => t.due, "a due date"); has((t) => t.children, "child progress");
  return `${b.tasks.length} tasks, ${b.goals.length} goals, ${b.loose.length} sessions without a task`;
});

if (process.argv.includes("--json")) console.log(JSON.stringify(b, null, 2));
for (const [r, name, out] of rows) console.log(`${r}  ${name}${out ? `: ${out.slice(0, 150)}` : ""}`);
const n0 = (k) => rows.filter(([r]) => r === k).length;
console.log(`\n${n0("pass")} of ${rows.length} passed${n0("not proven") ? `, ${n0("not proven")} not proven` : ""}${n0("FAIL") ? `, ${n0("FAIL")} FAILED` : ""}`);
process.exit(n0("FAIL") ? 1 : 0);

import { describe, expect, it } from "vitest";
import type { PlannerBoard, PlannerCard, PlannerGoalView, PlannerMode } from "@squadrant/shared";
import { declinesOnly, findings, repairOf, type Finding, type PatrolFacts } from "../hanging.js";

const NOW = 100 * 3_600_000;
const MIN = 60_000;
const ago = (min: number) => NOW - min * MIN;

const card = (extra: Partial<PlannerCard> = {}): PlannerCard => ({
  id: "t1", project: "alpha", title: "Login", text: "x", stage: "progress", createdAt: 0, updatedAt: ago(120), createdBy: { role: "operator", via: "cli" },
  rollovers: 0, messages: [], column: "progress", light: "idle", facts: [], lastActivityAt: ago(5),
  holder: { role: "crew", name: "t1", agent: "claude", crewTaskId: "c1", startedBy: { role: "daemon", via: "daemon" }, startedAt: ago(300) },
  ...extra,
});
const captain = (extra: Partial<PlannerCard> = {}) => card({ holder: { role: "captain", name: "t1", side: "t1", agent: "claude", startedBy: { role: "daemon", via: "daemon" }, startedAt: ago(300) }, ...extra });

const board = (tasks: PlannerCard[], mode: PlannerMode = "manual", extra: Partial<PlannerBoard> = {}): PlannerBoard => ({
  at: NOW, today: "2026-12-27", loose: [], goals: [], tasks,
  projects: [{ name: "alpha", scope: "project:alpha", commander: "idle", ...(mode === "manual" ? {} : { mode: { is: mode, at: 0, by: { role: "operator", via: "cli" } } }) }],
  ...extra,
});
const causes = (tasks: PlannerCard[], mode?: PlannerMode, facts: PatrolFacts = { cards: {} }, extra?: Partial<PlannerBoard>) => findings(board(tasks, mode, extra), facts, NOW).map((f) => `${f.task} ${f.cause}`);
const facts = (f: PatrolFacts["cards"][string], awakeSince?: number): PatrolFacts => ({ cards: { "alpha/t1": f }, ...(awakeSince ? { awakeSince } : {}) });

describe("what a patrol finds", () => {
  it("a captain that left a question of its crew open for 30 minutes, also while another crew works", () => {
    const asked = card({ id: "t2", parent: "t1", light: "needs", question: { text: "which db?", askedAt: ago(30), for: "captain" } });
    const found = findings(board([captain(), asked, card({ id: "t3", parent: "t1", light: "working" })]), { cards: {} }, NOW);
    expect(found).toEqual([expect.objectContaining({ task: "t1", cause: "no-report", says: "its turn ended, and a question of its crew t2 is open for over 30 minutes" })]);
    // A captain in the middle of a turn may be about to answer.
    expect(causes([captain({ light: "working" }), asked])).toEqual([]);
  });

  it("a session that ended its turn with nothing reported, crews too", () => {
    expect(causes([card()])).toEqual(["t1 no-report"]);
    expect(causes([captain()])).toEqual(["t1 no-report"]);
    expect(causes([card({ lastActivityAt: NOW - 30_000 })])).toEqual([]);
    expect(causes([captain({ nudge: { at: ago(2) } })])).toEqual([]);
  });

  it("a captain that is silent after the first ask", () => {
    expect(causes([captain({ nudge: { at: ago(9), silentAt: ago(5) }, waiting: { kind: "silent", text: "", since: ago(5) } })])).toEqual(["t1 silent"]);
  });

  it("not a session whose turn a person cut off, while the operator decides; on Automatic and for a healer it is asked (t49)", () => {
    const cut = { began: ago(20) }, told = { began: ago(20), nudge: { at: ago(1), silentAt: ago(1), cut: true as const } };
    const inRun = { goals: [{ id: "g1", state: "open", run: { goAt: 1 } } as unknown as PlannerGoalView] };
    const fault = { key: "f-1" } as unknown as PlannerCard["fault"];
    for (const c of [cut, told]) {
      expect(causes([captain(c)])).toEqual([]);
      expect(causes([card(c)])).toEqual([]);
      expect(causes([captain({ ...c, goalId: "g1" })], "automatic", undefined, inRun)).toEqual(["t1 no-report"]);
      expect(causes([captain({ ...c, fault })])).toEqual(["t1 no-report"]);
    }
    // An API error clears `began`: nobody chose that stop.
    expect(causes([captain()])).toEqual(["t1 no-report"]);
  });

  it("not a captain whose turn a person cut off, also with a question of its crew open: the planner tells the operator (t49)", () => {
    const asks = card({ id: "t2", parent: "t1", light: "needs", question: { text: "which?", askedAt: ago(40), for: "captain" } });
    expect(causes([captain({ began: ago(50) }), asks])).toEqual([]);
    expect(causes([captain(), asks])).toEqual(["t1 no-report"]);
  });

  it("not a crew that the operator took over, nor its captain (t49)", () => {
    const both = [captain(), card({ id: "t2", parent: "t1" })];
    expect(causes(both)).toEqual(["t1 no-report", "t2 no-report"]);
    expect(causes(both, "manual", { cards: { "alpha/t2": { held: true } } })).toEqual([]);
  });

  it("not a captain whose crew is asked for its own report first (t49)", () => {
    const crew = (extra: Partial<PlannerCard>) => card({ id: "t2", parent: "t1", lastActivityAt: NOW - 30_000, ...extra });
    expect(causes([captain(), crew({ turn: { at: NOW - 30_000 } })])).toEqual([]);
    expect(causes([captain(), crew({ nudge: { at: ago(2) } })])).toEqual([]);
    expect(causes([captain(), crew({ turn: { at: ago(90), waits: true } })])).toEqual([]);
    expect(causes([captain(), crew({ turn: { at: NOW - 30_000 }, turnTold: NOW - 30_000 })])).toEqual(["t1 no-report"]);
    expect(causes([captain(), crew({ nudge: { at: ago(12) } })])).toContain("t1 no-report");
  });

  it("a session that is closed, failed or stalled", () => {
    for (const light of ["closed", "failed", "stalled"] as const) expect(causes([card({ light })])).toEqual(["t1 session-gone"]);
    expect(causes([card({ light: "closed", op: { what: "reopen", at: ago(1), by: { role: "daemon", via: "patrol" } } })])).toEqual([]);
    expect(causes([card({ light: "closed", finished: { note: "n", at: ago(9), for: "captain" } })])).toEqual([]);
  });

  it("not a crew that is called stalled while its process is there: one long command, until it shows no sign of life for an hour", () => {
    const long = card({ light: "stalled", lastActivityAt: ago(11) });
    expect(causes([long], "manual", facts({ pid: 42 }))).toEqual([]);
    expect(causes([card({ light: "stalled", lastActivityAt: ago(70) })], "manual", facts({ pid: 42, working: true }))).toEqual([]);
    expect(causes([card({ light: "stalled", lastActivityAt: ago(70) })], "manual", facts({ pid: 42 }))).toEqual(["t1 no-life"]);
  });

  it("not a session that was closed through squadrant, on Manual; one that ended later by itself is", () => {
    expect(causes([card({ light: "closed", closedAt: ago(30), end: { at: ago(30) } })])).toEqual([]);
    expect(causes([card({ light: "closed", closedAt: ago(300), end: { at: ago(30) } })])).toEqual(["t1 session-gone"]);
    expect(causes([card({ light: "closed", closedAt: ago(30), end: { at: ago(30) }, goalId: "g1" })], "automatic", undefined, { goals: [{ id: "g1", state: "open", run: { goAt: 1 } } as unknown as PlannerGoalView] })).toEqual(["t1 session-gone"]);
  });

  it("a session that stops, or opens a dialog, in the middle of a step it was given", () => {
    const step = { finished: { note: "n", at: ago(50), for: "operator" as const }, finishing: { at: ago(40), by: { role: "operator" as const, via: "cli" as const }, steps: [{ name: "Ask", session: "ask", timeoutMs: 1, state: "running" as const }] } };
    expect(causes([card({ ...step, light: "closed" })])).toEqual(["t1 session-gone"]);
    expect(causes([card({ ...step, light: "needs" })], "manual", facts({ dialogSince: ago(11) }))).toEqual(["t1 dialog"]);
    expect(causes([card({ ...step })])).toEqual([]); // idle: the daemon watches that itself
  });

  it("a start or another action of the daemon that failed", () => {
    expect(causes([card({ light: "failed", setup: { steps: [{ key: "start", who: "daemon", state: "failed", reason: "no tab", at: ago(5) }] } })])).toEqual(["t1 action-failed"]);
    expect(causes([card({ op: { what: "reopen", at: ago(5), by: { role: "daemon", via: "daemon" }, failed: "no" } })])).toEqual(["t1 action-failed"]);
    expect(causes([captain({ op: { what: "compact", at: ago(5), by: { role: "daemon", via: "daemon" }, failed: "no" }, nudge: { at: ago(1) } })])).toEqual([]);
  });

  it("not a failed pick, which no script can repeat, and not the idle session the operator adopted", () => {
    const op = { what: "answer" as const, at: ago(5), by: { role: "operator" as const, via: "cli" as const }, failed: "no such row" };
    expect(causes([card({ op, light: "needs" })])).toEqual([]);
    const own = { role: "session" as const, name: "mine", agent: "claude", startedBy: { role: "operator" as const, via: "cli" as const }, startedAt: 0 };
    expect(causes([card({ holder: own })])).toEqual([]);
  });

  it("a message that was not delivered", () => {
    const op = { what: "message" as const, at: ago(5), by: { role: "daemon" as const, via: "daemon" as const }, failed: "no socket" };
    expect(causes([card({ op })])).toEqual(["t1 not-delivered"]);
    expect(causes([card({ op, light: "closed" })])).toEqual(["t1 not-delivered"]);
  });

  it("a merged pull request that nobody reported", () => {
    const pr = { url: "https://github.com/x/y/pull/9", state: "open" as const, at: ago(50) };
    expect(causes([card({ pr: { ...pr, state: "merged" } })])).toEqual(["t1 merged-unreported"]);
    expect(causes([card({ pr })], "manual", facts({ merged: true }))).toEqual(["t1 merged-unreported"]);
    expect(causes([card({ pr, light: "working" })], "manual", facts({ merged: true }))).toEqual([]);
    // One of several pull requests is in, and the captain waits for the crew that builds the next.
    expect(causes([card({ pr: { ...pr, state: "merged" } }), card({ id: "t2", parent: "t1", light: "working", lastActivityAt: ago(1) })])).toEqual([]);
    expect(causes([card({ pr: { ...pr, state: "merged" } })], "manual", facts({ background: true }))).toEqual([]);
  });

  it("a dialog that has been open for longer than 10 minutes", () => {
    const t = card({ light: "needs", column: "waiting", waiting: { kind: "dialog", text: "Allow?", since: ago(0) } });
    expect(causes([t], "manual", facts({ dialogSince: ago(11) }))).toEqual(["t1 dialog"]);
    expect(causes([t], "manual", facts({ dialogSince: ago(9) }))).toEqual([]);
  });

  it("work with no sign of life for an hour", () => {
    const t = card({ light: "working", lastActivityAt: ago(70) });
    expect(causes([t])).toEqual(["t1 no-life"]);
    expect(causes([t], "manual", facts({ working: true }))).toEqual([]);
    expect(causes([t], "manual", facts({ background: true }))).toEqual([]);
    expect(causes([t], "manual", facts({ transcriptAt: ago(3) }))).toEqual([]);
    // It was asleep, not dead.
    expect(causes([t], "manual", facts({}, ago(10)))).toEqual([]);
  });
});

describe("what is not a finding", () => {
  it("parked, backlog, done, dropped, and a child of a parked card", () => {
    expect(causes([card({ parked: { at: 1, reason: "r", by: { role: "daemon", via: "automatic" } } })])).toEqual([]);
    for (const stage of ["backlog", "done", "dropped"] as const) expect(causes([card({ stage })])).toEqual([]);
    expect(causes([card({ id: "t1", parked: { at: 1, reason: "r", by: { role: "daemon", via: "automatic" } } }), card({ id: "t2", parent: "t1" })])).toEqual([]);
  });

  it("what waits for the operator", () => {
    for (const kind of ["question", "plan", "finished", "gave-up", "workflow"] as const) {
      expect(causes([card({ column: "waiting", waiting: { kind, text: "x", since: ago(100) } })])).toEqual([]);
    }
  });

  it("a captain whose plan is being reviewed (t57); once the plan is accepted it is looked at again", () => {
    const planned = (extra: object) => captain({ stage: "planning", plan: { note: "x", at: 5 }, planReview: { plan: 5, state: "running", at: 6, failed: 0, missed: 0 }, ...extra });
    expect(causes([planned({})])).toEqual([]);
    expect(causes([planned({ light: "closed" })])).toEqual([]);
    expect(causes([planned({ stage: "progress", plan: { note: "x", at: 5, acceptedAt: 7 } })])).toEqual(["t1 no-report"]);
  });

  it("a captain that waits for its crews", () => {
    expect(causes([captain(), card({ id: "t2", parent: "t1", light: "working" })])).toEqual([]);
    expect(causes([captain(), card({ id: "t2", parent: "t1", finished: { note: "n", at: ago(9), for: "captain" } })])).toEqual(["t1 no-report"]);
  });

  it("a captain whose crew asked it something less than 30 minutes ago, or asked the operator", () => {
    const asked = (min: number, who: "captain" | "operator") => card({ id: "t2", parent: "t1", light: "needs", question: { text: "which db?", askedAt: ago(min), for: who } });
    expect(causes([captain(), asked(29, "captain")])).toEqual([]);
    expect(causes([captain(), asked(300, "operator")])).toEqual([]);
    // The Mac woke ten minutes ago: nobody could answer before.
    expect(causes([captain(), asked(300, "captain")], "manual", { cards: {}, awakeSince: ago(10) })).toEqual([]);
  });

  it("a session with a background task or a wakeup, or a message on its way", () => {
    expect(causes([card({ turn: { at: ago(5), waits: true } })])).toEqual([]);
    expect(causes([card()], "manual", facts({ background: true }))).toEqual([]);
    expect(causes([card({ messages: [{ id: "m1", kind: "note", from: "daemon", text: "x", at: ago(1), state: "pending" }] })])).toEqual([]);
  });

  it("anything while the run is paused, and everything on Manual", () => {
    const paused = { runs: [{ scope: "project:alpha", project: "alpha", startedAt: 0, pausedUntil: NOW + MIN }] };
    expect(causes([card()], "automatic", { cards: {} }, paused)).toEqual([]);
    expect(causes([card()], "manual")).toEqual(["t1 no-report"]);
  });

  it("nothing is left out in Automatic: a card outside the run is looked at as on Manual, and is not marked as the run's (t150)", () => {
    const goal = { id: "g1", scope: "project:alpha", text: "g", horizon: "week", deadline: "2026-12-31", state: "open", createdAt: 0, carried: 0, history: [] as [], allDone: false, linked: 1, done: 0, daysLeft: 4, leftOver: false, run: { at: 1, place: 1, goAt: 2, by: { role: "operator", via: "cli" } } } as unknown as PlannerGoalView;
    const seen = (c: PlannerCard) => findings(board([c], "automatic", { goals: [goal] }), { cards: {} }, NOW).map((f) => [f.cause, f.run]);
    expect(seen(card())).toEqual([["no-report", undefined]]);
    expect(seen(card({ goalId: "g2", light: "closed" }))).toEqual([["session-gone", undefined]]);
    expect(seen(card({ goalId: "g1" }))).toEqual([["no-report", true]]);
    // What a person did by hand there stays: they decide about it.
    expect(seen(captain({ began: ago(20) }))).toEqual([]);
    expect(seen(card({ light: "closed", closedAt: ago(30), end: { at: ago(30) } }))).toEqual([]);
    expect(causes([card({ goalId: "g1" })], "automatic", { cards: {} }, { goals: [goal] })).toEqual(["t1 no-report"]);
    expect(causes([captain({ goalId: "g1" }), card({ id: "t2", parent: "t1", goalId: "g1" })], "automatic", { cards: {} }, { goals: [goal] })).toEqual(["t1 no-report", "t2 no-report"]);
  });
});

describe("a healer's card (t58)", () => {
  const fault = { id: "f-1a2b3c4d5e", attempt: 1 };
  it("is looked at on Automatic too, though it belongs to no goal, and so are its crews", () => {
    expect(causes([card({ fault, light: "closed" })], "automatic")).toEqual(["t1 session-gone"]);
    expect(causes([card({ fault, light: "closed" })])).toEqual(["t1 session-gone"]);
    expect(causes([captain({ fault }), card({ id: "t2", parent: "t1" })], "automatic")).toContain("t2 no-report");
  });
});

describe("what the script does first", () => {
  const f = (cause: Finding["cause"]): Finding => ({ project: "alpha", task: "t1", cause, says: "x", since: 0 });
  it("repairs at most twice, asks a silent captain once more, and leaves the rest to the commander", () => {
    for (const c of ["no-report", "session-gone", "action-failed", "not-delivered", "merged-unreported"] as const) {
      expect([0, 1, 2].map((n) => repairOf(f(c), n) !== "commander")).toEqual([true, true, false]);
    }
    expect([0, 1].map((n) => repairOf(f("silent"), n) !== "commander")).toEqual([true, false]);
    for (const c of ["dialog", "no-life"] as const) expect(repairOf(f(c), 0)).toBe("commander");
  });
});

describe("an option the commander may pick", () => {
  it("only turns the dialog down", () => {
    for (const no of ["No", "2. No", "3) Deny", "No, keep planning", "No, and tell Claude what to do differently (esc)", "Don't allow", "Cancel", "Skip.", "Not now"]) expect(declinesOnly(no)).toBe(true);
    for (const yes of ["Yes", "2", "", "Skip the tests and merge now", "Cancel the old release and deploy again", "No review needed, merge", "No, delete them all", "Reject the change and force push", "Allow"]) expect(declinesOnly(yes)).toBe(false);
  });
});

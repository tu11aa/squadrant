// t35: carries out what automatic.ts decides, keeps the record of the run, and holds starts back when the machine or
// the model API cannot take more. Everything it changes goes through the door, as the daemon and marked automatic.
import { existsSync } from "node:fs";
import { reportFault, type PlannerAction, type PlannerFollowUp, type PlannerGoal, type PlannerGoalView, type PlannerRunHistory, type PlannerRunReport, type PlannerRunView, type PlannerSettings, type PlannerTask, type SessionLight } from "@squadrant/shared";
import { AUTO_ANSWER, autoPlan, type AutoStep } from "./automatic.js";
import { hasEnded, inSetup, phaseOf } from "./board.js";
import { addDays, dayOf } from "./days.js";
import type { TaskView } from "./engine.js";
import { followUpRef, openFollowUps } from "./follow-ups.js";
import { REVIEW_OVER_MS, reviewOf, type PlanReviewResult } from "./plan-review.js";
import { foundBy, LIVE_RESULTS, workOf } from "./goal-live.js";
import type { Power, PowerState } from "./power.js";
import { reportData, reportShort, runReportPath, runRow, sinceEnd, writeRunReport, type ReportInput } from "./report.js";
import { buildsOn, needsAnswer } from "./stack.js";
import type { PlannerRunRecord, PlannerStore } from "./store.js";

export interface AutoRunDeps {
  store: PlannerStore;
  docsRoot: string;
  now(): number;
  log(line: string): void;
  projects(): string[];
  scopeOf(project: string): string;
  view(t: PlannerTask): TaskView;
  /** Through the door, as automatic mode. */
  act(project: string, action: PlannerAction): void;
  /** Does the project's done.yaml still have its review step? */
  reviewed(project: string): boolean;
  /** t94: does it have the step that stacks pull requests? */
  stacks(project: string): boolean;
  settings(): Pick<PlannerSettings, "sessions" | "keepAwake" | "waitMinutes">;
  /** Is a healer of Patrol's at work? Trouble with the model API counts then too, also without a run. */
  healing?(): boolean;
  /** Nobody said go in time (engine.internal). */
  saferRuns(project: string, goalId: string): PlannerGoal | undefined;
  noPlan(project: string, goalId: string): void;
  checkAsked(project: string, goalId: string): void;
  /** t57: a fresh agent reads the plan of this card. Rejects when none could be asked. */
  reviewPlan(t: PlannerTask, stop: AbortSignal): Promise<PlanReviewResult>;
  planReviewing(project: string, id: string): void;
  planReviewed(project: string, id: string, plan: number, r: PlanReviewResult): void;
  planReviewOff(project: string, id: string): void;
  /** All work of the goal is done: make the card that checks it live as a whole. */
  checkGoalLive(project: string, goalId: string, c: { title: string; text: string; doneWhen: string; step: string }): void;
  askCommander(project: string, text: string): void;
  power?: Power;
  toOperator(project: string, task: string | undefined, text: string): void;
}

const API_WITHIN_MS = 10 * 60_000;
const API_PAUSE_MS = 30 * 60_000;
const POWER_EVERY_MS = 60_000;
const LOW_BATTERY = 20;
/** Today and the 29 days before it. */
const REPORT_DAYS = 30;
/** Of the session itself, not of the API: a longer pause changes nothing about these. */
const ITS_OWN = /invalid_request|max_output_tokens/i;
/** "stalled": a crew that is some minutes in one command, a test run for example. */
const AT_WORK: readonly SessionLight[] = ["starting", "working", "stalled"];

const basesOf = (cards: PlannerTask[]) => [...new Set(cards.flatMap((t) => t.finished?.check?.base ?? []))].join(", ") || "the project's default branch";
/** Where the code of a card is, as the records say it. */
const codeOf = (t: PlannerTask): string => {
  const branch = t.finished?.check?.branch;
  return t.pr?.state === "merged" ? `merged (${t.pr.url})` : branch ? `on branch ${branch}${t.pr ? `, ${t.pr.url}` : ""}, not known to be merged` : "without code of its own";
};

/** t87: what is known to be open, for an agent that looks at the whole goal. */
const known = (left: PlannerFollowUp[], project: string, head: string): string[] => (left.length ? [head, ...left.map((f) => `- ${followUpRef(f, project)} (${f.says})`)] : []);

/** The card for the one live check of a goal. `left`: its open follow-ups. */
export function liveCheckCard(g: PlannerGoal, cards: PlannerTask[], project: string, left: PlannerFollowUp[] = [], stacked = false): { title: string; text: string; doneWhen: string; step: string } {
  const line = (t: PlannerTask) => `- ${t.project === project ? "" : `${t.project}/`}${t.id} "${t.title}": ${codeOf(t)}.${t.doneWhen ? ` Done when: ${t.doneWhen}` : ""}${t.finished?.check?.liveCheck ? ` Its own live check: ${t.finished.check.liveCheck}` : ""}`;
  return {
    title: `Live check of the whole goal ${g.id}`,
    step: String(Math.max(0, ...cards.map((t) => phaseOf(t) ?? 0)) + 1),
    doneWhen: "Every \"done when\" line of the goal's cards was tried on the running product, with all of them in it, and the report says which hold and which do not, with evidence.",
    text: [
      `All cards of the goal "${g.text}" [${g.id}] are done. Each was checked alone; you check them together, on the running product. Automatic mode made this card.`,
      "", ...cards.map(line), "",
      ...known(left, project, "Known and left open, with a card already. File none of these again; say in the report which of them you saw:"), ...(left.length ? [""] : []),
      `Your worktree was cut from ${basesOf(cards)}${stacked ? ", or from the branch named above" : ""}. First make sure that the work of every card is in it (git fetch, git log). Merge a branch that is missing into your worktree, locally, and say so in the report.`,
      "Then run the product from this worktree, isolated from the one that is in use, the way this project does its live checks (skill squadrant:live-check). Try every \"done when\" line, and what the cards do to each other.",
      "Change no code, push nothing and open no pull request. For each defect you find file a card (look first if there is one) and name it in the report.",
      "Save the evidence outside the worktree: ask 'squadrant workspace new --kind live-check' for the place. Before each check run 'squadrant live-check run <folder>': it prints the folder of this run, so that an earlier one stays. Write what you checked to review.json in it, one check per \"done when\" line at least, and run 'squadrant live-check page <folder>' (--help shows the format): it makes the review.html the operator opens. Report finished with <folder>, the one that holds the runs, also when something does not hold: squadrant crew signal done --message \"<which lines hold, which do not>\" --live-check <folder> --live-result \"<holds, partly or does not hold>\". When nothing can be run here, say why with --live-check-skipped \"<reason>\".",
      `The result is about the \"done when\" lines only; a defect outside them is a card and does not change it. ${Object.entries(LIVE_RESULTS).map(([k, v]) => `${k}: ${v}`).join(". ")}.`,
    ].join("\n"),
  };
}

/** What the commander is asked: the goal, the "done when" lines, and where the work is. */
function checkAsk(g: PlannerGoal, cards: PlannerTask[], project: string, left: PlannerFollowUp[]): string {
  const line = (t: PlannerTask) => {
    const where = codeOf(t);
    const live = t.checksGoal && t.finished ? `${foundBy(t) ? ` Its result: ${foundBy(t)}.` : ""} It says: ${t.finished.note}${t.finished.check?.liveCheck ? ` (${t.finished.check.liveCheck})` : ""}` : "";
    const state = t.stage === "done" ? "done" : t.finished ? "built, waits for the operator" : "not finished";
    return `- ${t.project === project ? "" : `${t.project}/`}${t.id} "${t.title}": ${state}, ${where}.${live || (t.doneWhen ? ` Done when: ${t.doneWhen}` : "")}`;
  };
  return [
    `Goal check for "${g.text}" [${g.id}]: nothing in it can move any more. Start a subagent that checks the combined result against the goal and the "done when" lines. It reads; it changes nothing.`,
    ...cards.map(line),
    ...known(left, project, "Its work left these follow-ups open. They are not work of the goal and do not hold it up by themselves; judge whether one of them breaks a \"done when\" line, and name it then:"),
    `Base branch: ${basesOf(cards)}. Where a card is not merged, read its branch. Whether it is merged, in a build and running here is looked up by squadrant and shown beside your answer; do not judge that.`,
    `Report what it found with planner_do, action {"type":"goal.check","id":"${g.id}","verdict":"met" or "partly" or "not met","text":"what is missing, or why it is met"}. Do not mark the goal reached: that is the operator's.`,
  ].join("\n");
}

export function createAutoRun(deps: AutoRunDeps) {
  const { store } = deps;
  const automatic = (project: string) => store.meta(project).mode?.is === "automatic";
  const event = (r: PlannerRunView, kind: "run.started" | "run.paused" | "run.ended", text: string) =>
    store.append({ at: deps.now(), project: r.project, kind, text, by: { role: "daemon", via: "automatic" } });
  const scopes = () => [...new Set(deps.projects().map(deps.scopeOf))];
  const inScope = (scope: string) => deps.projects().filter((p) => deps.scopeOf(p) === scope);

  /** Sessions at work on this machine, over all projects. One that waits for a person is not. */
  function atWork(): number {
    return deps.projects().flatMap((p) => store.list(p)).filter((t) => {
      if (hasEnded(t) || (!t.setup && !t.holder)) return false;
      if (inSetup(t)) return true;
      const v = deps.view(t);
      // An idle one with a message on its way is about to work.
      return !v.waiting && (AT_WORK.includes(v.light) || (v.light === "idle" && t.messages.some((m) => m.state === "pending")));
    }).length;
  }

  // ── trouble with the model API ─────────────────────────────────────────────

  const failures = new Map<string, number>();
  let pausedUntil = 0;
  /** A turn of this task's session died on an API error. */
  function turnFailed(t: PlannerTask, error: string): void {
    if (ITS_OWN.test(error) || !(deps.healing?.() || scopes().some((s) => { const r = store.run(s); return r && !r.endedAt; }))) return;
    const now = deps.now();
    failures.set(`${t.project}/${t.id}`, now);
    for (const [k, at] of failures) if (now - at > API_WITHIN_MS) failures.delete(k);
    if (failures.size < 2 || now < pausedUntil) return;
    pausedUntil = now + API_PAUSE_MS;
    failures.clear();
    const why = `two sessions failed on errors of the model API (last: ${error.replace(/\s+/g, " ").slice(0, 120)})`;
    for (const s of scopes()) {
      const r = store.run(s);
      if (!r || r.endedAt) continue;
      store.putRun({ ...r, pausedUntil, pausedWhy: why });
      event(r, "run.paused", `Nothing new is started for ${API_PAUSE_MS / 60_000} minutes: ${why}`);
      deps.toOperator(r.project, undefined, `Automatic mode starts nothing new for ${API_PAUSE_MS / 60_000} minutes: ${why}. What is at work goes on.`);
    }
  }

  // ── the machine ────────────────────────────────────────────────────────────

  let power: PowerState | undefined;
  let powerAt = 0;
  let toldBattery = false;
  function machine(active: PlannerRunView | undefined, counting: boolean, now: number): void {
    // Also while a plan waits for its yes: a machine that sleeps would not see the time pass.
    deps.power?.keep((!!active || counting) && deps.settings().keepAwake);
    if (!active || !deps.power || now - powerAt < POWER_EVERY_MS) return;
    powerAt = now;
    deps.power.read().then((p) => {
      power = p;
      if (!p?.onBattery) { toldBattery = false; return; }
      if (toldBattery) return;
      toldBattery = true;
      event(active, "run.paused", `The machine runs on battery (${p.percent} %); under ${LOW_BATTERY} % nothing new is started`);
      deps.toOperator(active.project, undefined, `Automatic mode is at work and the machine runs on battery (${p.percent} %). Under ${LOW_BATTERY} % nothing new is started.`);
    }).catch((e: Error) => deps.log(`planner: the battery could not be read: ${e.message}`));
  }
  const low = () => !!power?.onBattery && power.percent < LOW_BATTERY;

  // ── carrying it out ────────────────────────────────────────────────────────

  function actionOf(s: AutoStep): PlannerAction {
    const t = store.get(s.project, s.task)!;
    switch (s.do) {
      case "review": throw new Error("a review is not an action"); // carry() starts it
      case "accept": return { type: "task.accept-plan", id: t.id };
      case "answer": return { type: "task.answer", id: t.id, text: AUTO_ANSWER, ...(t.question ? { askedAt: t.question.askedAt } : {}) };
      case "park": return { type: "task.park", id: t.id, reason: s.reason };
      case "done":
        if (t.finished?.check?.code !== false && !deps.reviewed(t.project)) throw new Error(`the done.yaml of ${t.project} has no review step any more`);
        return { type: "task.done", id: t.id };
      // Nobody judged it: a captain finds out how hard it is, and the run does not depend on a commander that may not be there.
      case "start": return { type: "task.start", id: t.id, ...(t.difficulty || (t.holder && t.holder.role !== "session") ? {} : { as: "captain" as const }) };
    }
  }
  const DOING = { review: "have its plan reviewed", accept: "accept its plan", answer: "answer its question", done: "mark it done", start: "start it", park: "park it" } as const;
  function carry(s: AutoStep): void {
    if (s.do === "review") {
      try { review(store.get(s.project, s.task)!); } catch (e) { fault("the review of a plan could not begin", e); }
      return;
    }
    try { deps.act(s.project, actionOf(s)); } catch (e) {
      const why = (e as Error).message;
      deps.log(`planner: automatic mode could not ${DOING[s.do]}: ${s.project}/${s.task}: ${why}`);
      // The same refusal would come with every tick: a person looks at it once.
      if (s.do !== "park") carry({ project: s.project, task: s.task, do: "park", reason: `automatic mode could not ${DOING[s.do]}: ${why}` });
    }
  }

  // ── the review of a plan (t57) ─────────────────────────────────────────────

  /** The reviews that run, by card. */
  const reviews = new Map<string, { plan: number; stop: AbortController }>();
  function review(t: PlannerTask): void {
    const { project, id } = t, key = `${project}/${id}`, plan = t.plan!.at;
    if (reviews.has(key)) return; // one of an earlier plan is being stopped
    const run = { plan, stop: new AbortController() };
    deps.planReviewing(project, id); // first: when it fails, the next tick tries again
    reviews.set(key, run);
    deps.reviewPlan(store.get(project, id)!, run.stop.signal)
      .catch((e: Error): PlanReviewResult => ({ state: "missed", findings: [e.message.slice(0, 300)] }))
      .then((r) => { if (!run.stop.signal.aborted) deps.planReviewed(project, id, plan, r); })
      // The card still says that its review runs: `over` ends that.
      .catch((e: Error) => fault("the answer of a plan review was not kept", e))
      .finally(() => { if (reviews.get(key) === run) reviews.delete(key); });
  }
  /** t67: a review that is not over in its time counts as one without an answer. The next one does not wait for its process. */
  function over(t: PlannerTask, plan: number): void {
    const key = `${t.project}/${t.id}`;
    reviews.get(key)?.stop.abort();
    reviews.delete(key);
    try { deps.planReviewed(t.project, t.id, plan, { state: "missed", findings: [`no answer after ${REVIEW_OVER_MS / 60_000} minutes`] }); }
    catch (e) { fault("a plan review without an answer was not recorded", e); }
  }
  /** Reviews that are over their time, and those nobody waits for any more: the plan is another one, or automatic mode does not decide for the card now. */
  function stopReviews(): void {
    for (const p of deps.projects()) for (const t of store.list(p)) {
      const r = reviewOf(t);
      if (r?.state !== "running" && r?.state !== "missed") continue;
      const g = store.goals(deps.scopeOf(p)).find((x) => x.id === t.goal);
      if (!automatic(p) || g?.state !== "open" || !g.run?.goAt || t.stage !== "planning") deps.planReviewOff(p, t.id);
      else if (r.state === "running" && deps.now() - r.at > REVIEW_OVER_MS) over(t, r.plan);
    }
    for (const [key, run] of reviews) {
      const i = key.lastIndexOf("/"), t = store.get(key.slice(0, i), key.slice(i + 1)), r = t && reviewOf(t);
      if (r?.state !== "running" || r.plan !== run.plan) run.stop.abort();
    }
  }

  // ── the wait for the operator's go (D12) ───────────────────────────────────

  const planned = (g: PlannerGoal) => inScope(g.scope).some((p) => store.list(p).some((t) => t.goal === g.id && !t.parent && t.stage !== "dropped" && phaseOf(t)));
  /** When the wait for this goal is over. Nothing counts down unless a project of its cards is on Automatic. */
  function waitsFor(g: PlannerGoal): { until: number; project: string } | undefined {
    if (g.state !== "open" || !g.run || g.run.goAt || g.run.noPlanAt) return undefined;
    const projects = inScope(g.scope);
    const theirs = projects.filter((p) => store.list(p).some((t) => t.goal === g.id));
    const on = (theirs.length ? theirs : projects).filter(automatic);
    if (!on.length) return undefined;
    const since = Math.min(...on.map((p) => store.meta(p).mode!.at));
    return { until: Math.max(g.run.safer?.at ?? g.run.at, since) + deps.settings().waitMinutes * 60_000, project: on[0] };
  }
  /** Apply what is due; true while a goal still counts down. */
  function waits(scope: string, now: number): boolean {
    let counting = false;
    for (const g of store.goals(scope)) {
      const w = waitsFor(g);
      if (!w) continue;
      if (now < w.until) { counting = true; continue; }
      if (!planned(g)) {
        deps.noPlan(w.project, g.id);
        deps.toOperator(w.project, undefined, `Goal "${g.text}" [${g.id}]: no plan was made, so it waits. The goals behind it go on.`);
        continue;
      }
      if (deps.saferRuns(w.project, g.id)) deps.toOperator(w.project, undefined, `Goal "${g.text}" [${g.id}]: no go from you, so it runs by the ${g.run!.safer ? "safer plan" : "plan it has"}, one card at a time. Say go to run it like the others: squadrant goal go ${g.id}.`);
    }
    return counting;
  }

  /** A goal whose work is all done, some of it code, gets a card that checks it live as a whole; again when more work was done after that. */
  function liveChecks(goals: PlannerGoal[], tasks: PlannerTask[], on: string[]): boolean {
    let made = false;
    for (const g of goals) {
      const work = workOf(g, tasks), code = work.filter((t) => t.finished?.check?.code);
      const project = code.find((t) => on.includes(t.project))?.project;
      if (!project || !work.every((t) => t.stage === "done")) continue;
      const last = Math.max(...work.map((t) => t.endedAt ?? 0));
      if (tasks.some((t) => t.goal === g.id && t.checksGoal && (!hasEnded(t) || t.createdAt >= last))) continue;
      deps.checkGoalLive(project, g.id, liveCheckCard(g, work, project, openFollowUps(g, tasks), deps.stacks(project)));
      made = true;
    }
    return made;
  }

  /** Once per goal of the run, when nothing in it that ran can move any more (spec: goal check). */
  function goalChecks(goals: PlannerGoal[], tasks: PlannerTask[], on: string[]): void {
    for (const g of goals) {
      if (g.run!.checkAsked) continue;
      const cards = tasks.filter((t) => t.goal === g.id && !t.parent && t.stage !== "dropped");
      if (!cards.some((t) => t.stage === "done" || t.finished)) continue;
      // t67: it reads what the live check of the goal found. A card that waits for the operator holds it back until it reports or is dropped.
      if (cards.some((t) => t.checksGoal && !hasEnded(t) && !t.finished)) continue;
      const own = autoPlan({ now: deps.now(), goals: [g], tasks, view: deps.view, automatic: (p) => on.includes(p), stacks: deps.stacks });
      if (own.active || own.steps.length) continue;
      const project = cards.find((t) => on.includes(t.project))?.project;
      if (!project) continue;
      deps.checkAsked(project, g.id);
      deps.askCommander(project, checkAsk(g, cards, project, openFollowUps(g, tasks)));
    }
  }

  const goalsThatGo = (scope: string): PlannerGoal[] => store.goals(scope).filter((g) => g.state === "open" && g.run?.goAt).sort((a, b) => a.run!.place - b.run!.place);

  function tick(): void {
    const now = deps.now();
    stopReviews();
    let active: PlannerRunView | undefined;
    let counting = false;
    for (const scope of scopes()) {
      if (waits(scope, now)) counting = true;
      const on = inScope(scope).filter(automatic);
      const was = store.run(scope);
      if (!on.length && (!was || was.endedAt)) continue;
      const read = () => ({ goals: goalsThatGo(scope), tasks: inScope(scope).flatMap((p) => store.list(p)) });
      let { goals, tasks } = read();
      // Before the rules look: the run goes on with the new card.
      if (liveChecks(goals, tasks, on)) ({ goals, tasks } = read());
      const plan = autoPlan({ now, goals, tasks, view: deps.view, automatic: (p) => on.includes(p), stacks: deps.stacks });
      // Before the run is recorded as over: its report says that the check is out.
      goalChecks(goals, tasks, on);
      const run = keep(scope, on, was, plan.active, plan.steps.length > 0, now);
      if (run && !run.endedAt) active ??= run;
      const starts = plan.steps.filter((s) => s.do === "start");
      // A reviewer is a call of the model API too.
      for (const s of plan.steps) if (s.do !== "start" && !(s.do === "review" && now < pausedUntil)) carry(s);
      if (!starts.length || now < pausedUntil || low()) continue;
      for (const s of starts.slice(0, Math.max(0, deps.settings().sessions - atWork()))) carry(s);
    }
    machine(active, counting, now);
  }

  /** The record of the run follows what the rules see: it begins with an active goal and ends when nothing can move. */
  function keep(scope: string, on: string[], was: PlannerRunRecord | undefined, active: PlannerGoal | undefined, more: boolean, now: number): PlannerRunRecord | undefined {
    if (active) {
      if (was && !was.endedAt) {
        const paused = was.pausedUntil !== undefined && now < was.pausedUntil;
        if (was.active === active.id && (paused || was.pausedUntil === undefined)) { pausedUntil = Math.max(pausedUntil, was.pausedUntil ?? 0); return was; }
        const next: PlannerRunRecord = { ...was, active: active.id };
        if (!paused) { delete next.pausedUntil; delete next.pausedWhy; }
        store.putRun(next);
        return next;
      }
      // What the operator said since it ended still belongs to the run before; from here on nothing does.
      if (was) report(was, now);
      const r: PlannerRunRecord = { scope, project: on[0], startedAt: now, active: active.id };
      store.putRun(r);
      event(r, "run.started", `Automatic mode begins with the goal ${active.id}: ${active.text}`);
      return r;
    }
    if (!was || was.endedAt || more) return was;
    const { active: _a, pausedUntil: _p, pausedWhy: _w, ...rest } = was;
    const r: PlannerRunRecord = { ...rest, endedAt: now };
    rebuild(scope); // before it is over: a run that is over when reports are first kept was not reported by this version
    store.putRun(r);
    event(r, "run.ended", on.length ? "Nothing in the run can move without the operator" : "The mode was turned down");
    const said = report(r);
    if (said) deps.toOperator(r.project, undefined, said);
    return store.run(scope);
  }

  // ── the reports ────────────────────────────────────────────────────────────

  const viewOf = ({ toldAt: _t, ...view }: PlannerRunRecord): PlannerRunView => view;
  const fault = (what: string, error: unknown) => {
    deps.log(`planner: ${what}: ${(error as Error).message}`);
    reportFault({ area: "planner", what, error, first: true });
  };
  /** t94: why a card in the backlog has no branch to build on. */
  const heldBy = (tasks: PlannerTask[]) => (t: PlannerTask) => (t.stage === "backlog" && deps.stacks(t.project) && needsAnswer(t, tasks) ? buildsOn(t, tasks).blocked : undefined);
  /** What the report of a run is made from; `until`: when the next one began. */
  function inputOf(r: PlannerRunRecord, until?: number): ReportInput {
    const projects = inScope(r.scope);
    return {
      run: viewOf(r), now: deps.now(), goals: store.goals(r.scope), tasks: projects.flatMap((p) => store.list(p)), ...(until === undefined ? {} : { until }),
      events: projects.flatMap((p) => store.events(p, { since: r.startedAt, until })), waiting: (t) => deps.view(t).waiting, held: heldBy(projects.flatMap((p) => store.list(p))),
    };
  }
  /** A run that is over keeps what was saved when it ended (`sinceEnd`); `now`: with what waits at this moment. */
  function reportOn(r: PlannerRunRecord, o: { until?: number; now?: boolean } = {}): PlannerRunReport {
    rebuild(r.scope);
    const saved = r.endedAt === undefined ? undefined : reportAt(r.scope, r.startedAt), i = inputOf(r, o.until);
    return saved?.run.endedAt === undefined ? reportData(i) : sinceEnd(saved, i, o.now);
  }
  /** Keep the report and write its file; gives the short form, which says what waits now. A report that fails must not stop the tick. */
  function report(r: PlannerRunRecord, until?: number): string | undefined {
    try {
      const data = reportOn(r, { until }), path = (data.rebuilt ? undefined : fileOf(data)) ?? r.report;
      keepReport(path ? { ...data, run: { ...data.run, report: path } } : data);
      if (path) store.putRun({ ...r, report: path });
      return reportShort(reportOn(r, { until, now: true }), path ?? "its file could not be written");
    } catch (e) { fault("the report of a run was not made", e); return undefined; }
  }
  /** Never for a report that was put together afterwards: the file of that time knows more. */
  function fileOf(r: PlannerRunReport): string | undefined {
    try { return writeRunReport(deps.docsRoot, r); } catch (e) { fault("the file of a run report was not written", e); return undefined; }
  }
  /** The verdict on a goal that came only after the next run had begun: the run that asked for it says it. */
  function lateVerdict(last: PlannerRunRecord, goalId: string): void {
    const run = store.goals(last.scope).find((g) => g.id === goalId)?.run;
    if (!run?.check || run.checkAsked === undefined || run.checkAsked >= last.startedAt) return;
    const asked = run.checkAsked, at = store.runReports(last.scope).find((x) => x <= asked), r = at === undefined ? undefined : reportAt(last.scope, at);
    const g = r?.goals.find((x) => x.id === goalId);
    if (!r || !g) return;
    g.check = { verdict: run.check.verdict, text: run.check.text.replace(/\s+/g, " ").trim() };
    if (!r.rebuilt) fileOf(r);
    keepReport(r);
  }
  /** t63: the report as it is now, for the list of runs. Older ones than the page can show go. */
  function keepReport(r: PlannerRunReport): void {
    const { scope } = r.run;
    try {
      store.putRunReport(r);
      for (const at of store.runReports(scope)) if (!recent(at)) store.dropRunReport(scope, at);
    } catch (e) { fault("the report of a run could not be kept", e); }
  }
  const recent = (at: number) => dayOf(at) > addDays(dayOf(deps.now()), -REPORT_DAYS);
  function reportAt(scope: string, startedAt: number): PlannerRunReport | undefined {
    try { return store.runReport(scope, startedAt); } catch (e) { fault("a kept run report cannot be read", e); return undefined; }
  }
  /** Once per scope: the runs from before reports were kept, from the log. The last one is among them only when it is over. */
  function rebuild(scope: string): void {
    try {
      const last = store.run(scope);
      if (!last || !store.startRunReports(scope)) return;
      // What waits now is all that is known of what waited then; cards made since are not its own.
      if (last.endedAt !== undefined) store.putRunReport({ ...reportData(inputOf(last, last.endedAt + 1000)), rebuilt: true });
      const projects = inScope(scope), tasks = projects.flatMap((p) => store.list(p)), goals = store.goals(scope);
      const events = projects.flatMap((p) => store.events(p, { until: last.startedAt })).sort((a, b) => a.at - b.at);
      const starts = events.filter((e) => e.kind === "run.started");
      starts.forEach((s, n) => {
        if (!recent(s.at)) return;
        // What the first tick of a run did is in the log just before its start.
        const since = s.at - 1000, until = starts[n + 1] ? starts[n + 1].at - 1000 : last.startedAt;
        const its = events.filter((e) => e.at >= since && e.at < until), run: PlannerRunView = { scope, project: s.project, startedAt: s.at, endedAt: its.find((e) => e.kind === "run.ended")?.at ?? until };
        const path = runReportPath(deps.docsRoot, run);
        store.putRunReport(reportData({ run: { ...run, ...(existsSync(path) ? { report: path } : {}) }, now: deps.now(), goals, tasks, events: its, until, rebuilt: true, waiting: () => undefined }));
      });
    } catch (e) { fault("the earlier runs could not be put together from the log", e); }
  }

  return {
    tick, turnFailed, atWork,
    /** Nothing new starts before then, because of the model API; 0: no trouble. */
    pausedUntil: () => pausedUntil,
    waitsUntil(g: PlannerGoalView): PlannerGoalView {
      const w = waitsFor(g);
      return w && g.run ? { ...g, run: { ...g.run, waitsUntil: w.until } } : g;
    },
    /** News for the report of the scope's last run; `checked`: the goal whose check came in. */
    rewrite(project: string, checked?: string): void {
      const r = store.run(deps.scopeOf(project));
      if (!r) return;
      report(r);
      if (checked) lateVerdict(r, checked);
    },
    /** For the page: the last run of a scope as it stands now, and the line of every run that is kept. */
    reportsOf(scope: string): PlannerRunHistory {
      const r = store.run(scope);
      if (!r) return { last: null, runs: [] };
      const last = reportOn(r, { now: true });
      return { last, runs: [last, ...store.runReports(scope).filter((at) => at !== r.startedAt && recent(at)).flatMap((at) => reportAt(scope, at) ?? [])].map(runRow) };
    },
    /** One run in full; undefined when it is not kept. */
    reportOf(scope: string, startedAt: number): PlannerRunReport | undefined {
      const r = store.run(scope);
      return r?.startedAt === startedAt ? reportOn(r, { now: true }) : reportAt(scope, startedAt);
    },
    /** For the morning message: the run since the last morning, once. */
    morning(project: string): string | undefined {
      const r = store.run(deps.scopeOf(project));
      if (!r || r.project !== project || (r.endedAt && (r.toldAt ?? 0) >= r.endedAt)) return undefined;
      const told = { ...r, toldAt: deps.now() };
      store.putRun(told);
      return report(told);
    },
    /** Does the operator have nothing to start here? Then no notice asks them to. */
    startsItself: (project: string, g: PlannerGoal) => !!g.run?.goAt && automatic(project),
    runs: (wanted: string[]): PlannerRunView[] => wanted.flatMap((s) => { const r = store.run(s); return r ? [viewOf(r)] : []; }),
    stop: () => { for (const r of reviews.values()) r.stop.abort(); deps.power?.keep(false); },
  };
}

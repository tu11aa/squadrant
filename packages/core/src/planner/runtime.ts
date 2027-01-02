// #1298: what the daemon does with the records: carries out the engine's effects, delivers messages, watches
// the setup steps, and runs the daily work. Sessions are only ever touched through `PlannerHost`.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  crewSettles, isLinkedWorktree, plannerScope, reportFault, SILENT_CREW_MS, TERMINAL_STATES,
  type ControlEvent, type CrewTier, type Day, type PlannerAction, type PlannerActor, type PlannerBoard, type PlannerEvent, type PlannerHolder,
  type PlannerLooseSession, type PlannerReply, type PlannerTask, type PlannerWaiting, type SessionLight, type SquadrantConfig, type TaskRecord,
  type ContextBudget, type PlannerOp, type PlannerCheck, type PlannerClaim, type VerifyGatePolicy, type PlannerSettingsView, type PlannerRunHistory, type PlannerRunReport, patrolOn, patrolEveryMinutes, patrolHealers, patrolHealsPerDay, patrolAutoFix } from "@squadrant/shared";
import { isOverloaded, privateIn, readRunState, type CleanNames } from "@squadrant/patrol";
import { meterTask, type ContextMeter, type MeterableTask } from "../context-meter.js";
import { isHeldError } from "../control-channel.js";
import { keptReportsWait, type KeptReport } from "../crew-signal.js";
import { captainPaneAllows } from "../daemon/captain-noise.js";
import { REGISTRY_CLOSED, type PluginRoute, type PluginTarget } from "../plugin-control/types.js";
import type { SessionActivity } from "../session-activity.js";
import { parseAction, parseActor } from "./action.js";
import { buildBoard, columnOf, hasEnded, isOurs, lightOf, moreWork, oldStep, overLimit, sessionStep, waitingOf, type SessionFacts } from "./board.js";
import { planLines, taskBrief } from "./brief.js";
import { addDays, dayOf } from "./days.js";
import { createAutoRun } from "./auto-run.js";
import { knownOpen, staysOpen } from "./follow-ups.js";
import { saysLive } from "./goal-live.js";
import { createPatrol } from "./patrol-run.js";
import { PLAN_REVIEW_MS, type PlanReviewResult } from "./plan-review.js";
import { asksForWork, keptOf } from "./review.js";
import { openOf, roundsOf } from "./rounds.js";
import { whereCards, whereRows, type WhereCard } from "./where.js";
import { createPlannerEngine, moreSays, type PlannerEffect } from "./engine.js";
import { addReviewStep } from "./review-step.js";
import { createHealer, type Issues } from "./heal.js";
import { lookAtFix, ownWords } from "./fault-gate.js";
import { checkFinished, commitAt, conflictOf, conflictSays, contains, defaultBranch, fetchBranches, hasBelow, hasWork, howToMerge, movedSince, NotFinished, takeInBelow, UNREAD, wentInAnew, workChanged, type Conflict, type PrFacts } from "./finish-check.js";
import { readHookEntries, type PlannerHookEntry } from "./inbox.js";
import { ASK_ABOUT_DONE, writeReadme } from "./readme.js";
import { copyBrief, copyMessage, copyResult, taskDocsDir, writeDailyLog, writeRound } from "./records.js";
import type { Power } from "./power.js";
import { checkWorkflowText, plannerSettings, saveWorkflowText, saysWorkflow, withSettings, workflowView } from "./settings.js";
import { below, bottomOf, isMerged, isThrough, phaseOf, takeInSquash } from "./stack.js";
import { statusText } from "./status-text.js";
import { ticketsOf } from "./tickets.js";
import { createPlannerStore, type EventQuery } from "./store.js";
import { headline, Refused, whatHappened } from "./refused.js";
import { endLeftover, loadWorkflow, markAsked, runCommand } from "./workflow.js";
import { readSideRecord } from "../side-session.js";

/** One running agent session as its own status file shows it. */
export interface RunningSession {
  sessionId: string;
  agent: string;
  cwd: string;
  name?: string;
  activity: "busy" | "idle" | "waiting";
  since?: number;
  /** Its peer socket. */
  socket?: string;
  /** #1317: a captain without a task. It may take one, and is not asked about as "a session without a task". */
  openCaptain?: boolean;
}

/** Everything that touches a session or the network. The daemon host builds it; tests pass a fake. */
export interface PlannerHost {
  /** Open the task's session, or reopen the recorded one. Resolves once it is launched. */
  start(project: string, task: string): Promise<void>;
  /** #1317: find or make the folder the operator's own session works in once it has this task. It still runs meanwhile. */
  place?(project: string, task: string): Promise<void>;
  /** Reopen a closed session, with `message` as its next turn. */
  resume(project: string, task: string, message?: string): Promise<void>;
  deliver(project: string, task: string, from: string, text: string): Promise<void>;
  close(project: string, task: string): Promise<void>;
  /** The task is over: close its session and its tab, and its worktree when nothing in it would be lost. Resolves with one line for the history. */
  end(project: string, task: string): Promise<string>;
  /** `prompt`: the words of the dialog the option was picked for; another one that is open by now is left alone. */
  pick(project: string, task: string, option: string, prompt?: string): Promise<void>;
  prState(url: string): Promise<"open" | "merged" | "closed" | undefined>;
  /** #1327: title and state of a GitHub issue. */
  issue?(url: string): Promise<{ title: string; state: "open" | "closed" } | undefined>;
  /** The pull request of the branch checked out in `cwd`, when there is one. */
  prOf(cwd: string): Promise<{ url: string; state: "open" | "merged" | "closed"; draft?: boolean } | undefined>;
  /** The same pull request with its newest commit and what its checks say. */
  prFacts?(cwd: string): Promise<PrFacts | undefined>;
  sessions(): RunningSession[];
  /** #1306: does an agent process run this conversation now? Asked when nothing else tells. */
  runs?(sessionId: string): boolean;
  /** The options of the dialog that is open in the crew's tab; empty when none is. */
  options(project: string, task: string): Promise<string[]>;
  /** Bring the task's tab to the front. Only ever on the operator's own click. */
  showTab(project: string, task: string): Promise<void>;
  /** Show the operator a notice on the task's tab; without a task, on the commander's. */
  notice(project: string, task: string | undefined, text: string): Promise<void>;
  /** Patrol's "Run now": start a run that looks at everything. */
  patrolNow?(): void;
  /** t57: the shell line that has a fresh agent read the plan of a card and prints what it says. */
  planReviewCommand?(project: string, task: string): string;
  /** The commit a merged pull request became in its base. */
  mergeCommit?(url: string): Promise<string | undefined>;
  /** t94: the newest commit of a pull request; of a merged one: the last that went in. */
  prHead?(url: string): Promise<string | undefined>;
  /** The tickets of the repository in `root`. */
  issues?(root: string): Issues;
  /** Is the project's workspace open, so that a session can be started in it? */
  canOpen?(project: string): Promise<boolean>;
  /** How full the machine is. */
  load?(): { load: number; cores: number };
  /** The version of the project's product that is installed on this machine and the one that runs, where the host knows it. */
  builds?(root: string): { installed?: string; running?: string } | undefined;
}

export interface PlannerDeps {
  stateRoot: string;
  docsRoot: string;
  config(): SquadrantConfig;
  now(): number;
  log(line: string): void;
  crew(project: string, id: string): TaskRecord | undefined;
  activity(paneKey: string): SessionActivity | undefined;
  /** Take a finished crew's own record back to waiting for input, so that its next report counts. */
  reopenCrew?(project: string, id: string): void;
  /** Follow a session that reports through no hook of ours. */
  bind(paneKey: string, project: string, h: PlannerHolder): void;
  host(): PlannerHost | undefined;
  /** Restart the session in `h.pane` into its role. */
  intoRole(project: string, task: string): void;
  /** Queue a message for the commander (the project's captain slot). */
  toCommander(project: string, text: string, from?: string): Promise<unknown>;
  /** t35: the same for a message that wakes an idle commander: a large one is compacted first. */
  wakeCommander?(project: string, text: string, from: string): Promise<unknown>;
  /** A notice on the task's tab (without a task: the commander's), and Telegram where linked. */
  toOperator(project: string, task: string | undefined, text: string): void;
  /** Telegram only. */
  morning(project: string, text: string): void;
  crewTier(project: string): CrewTier;
  /** #1320: the module inside a session; without it no captain is compacted. */
  plugin?(): PluginRoute | undefined;
  meter?(session: MeterableTask): ContextMeter;
  /** t86: compact an idle crew through the module in its session; resolves with the reason when it did not happen. */
  compactCrew?(project: string, crewTaskId: string, keep: string): Promise<string | undefined>;
  /** t86: the sizes over which a session at work is compacted; without it none is. */
  budget?(project: string): ContextBudget;
  /** How long a reopened session may take until its module answers. */
  moduleWaitMs?: number;
  /** The wait before a reopening that failed is tried again; it doubles each time. */
  reopenAgainMs?: number;
  /** How strict the evidence gate is; only `off` differs here. */
  verifyGate?(project: string): VerifyGatePolicy;
  /** Where Patrol's reports go; without it none is written. */
  patrolReports?: string;
  /** t35: keeps the machine awake while automatic mode has something to do. */
  power?: Power;
  /** Write the operator's config. */
  saveConfig?(config: SquadrantConfig): void;
  /** t35: has the commander been handed the mailbox entry with this number? */
  commanderTook?(project: string, seq: number): Promise<boolean>;
}

const JUDGE_TIMEOUT_MS = 10 * 60_000;
const PICKUP_TIMEOUT_MS = 2 * 60_000;
const DELIVER_FOR_MS = 5 * 60_000;
const DELIVER_EVERY_MS = 10_000;
const PR_EVERY_MS = 5 * 60_000;
const SOURCE_EVERY_MS = 60_000;
const WORKSPACE_EVERY_MS = 30_000;
/** The base and the branch changed the same files: no step may run on that. */
class Conflicted extends Refused {
  constructor(base: string, readonly conflict: Conflict) { const says = conflictSays(base, conflict); super(says, [headline(says)]); }
}
/** #1320: a smaller context is not worth a compact. */
export const ROLL_FROM_TOKENS = 100_000;
const MODULE_WAIT_MS = 60_000;
/** #1325: a reopening that fails is tried again after 5, 10 and 20 s. */
const REOPEN_AGAIN_MS = 5_000;
const REOPEN_AGAIN = 3;
/** How long the daemon may take to note everywhere that a session is gone. */
const END_NOTED_MS = 60_000;
/** A message with this reason was dropped only because nobody was there: a start sends it after all. */
const SESSION_CLOSED = "its session is closed; it gets this when it is resumed";
const KEEP = "Keep the task, the accepted plan and its file, the decisions made, the dead ends and the first step to build.";
const KEEP_FOR: Record<NonNullable<PlannerOp["for"]>, string> = {
  findings: "Keep the task, the accepted plan and its file, the worktree, the decisions made, the dead ends, what was built and where, and how it is tested. A review looked at the work; what it found comes next, in full.",
  work: "Keep the task, the accepted plan and its file, the worktree, the decisions made, the dead ends, what is built and committed, what is left, and the next step.",
};
/** t86: a session that is over its limit is measured this often, and set out to compact again only after it grew by this much. */
const SIZE_EVERY_MS = 30_000;
const TRIM_AGAIN_TOKENS = 100_000;
/** t86: that long after the operator typed in a tab it is theirs: nothing is compacted there while it works. */
const TALKING_MS = 10 * 60_000;
/** A session that got a message and is still idle after this long has nothing more to say. */
const SETTLED_MS = 10_000;
/** A pane that follows another session for this long does not just have a /clear behind it: what runs is known every 2 s. */
const ASTRAY_MS = 5000;
/** How long after a captain's turn end it is asked for a missing report: the operator may be about to type. */
const SILENT_AFTER_MS = 60_000;
/** How close to an end of a session squadrant's own closing of it explains that end. */
const OURS_FOR_MS = 5 * 60_000;
/** How long a resume of a crew holds off the closing of its card: it has reopened the crew well within this. */
const RESUME_HOLD_MS = 60_000;
/** A dialog a gate answers by itself, or a session that is only restarting, is no news. */
const SETTLE_MS: Partial<Record<PlannerWaiting["kind"], number>> = { dialog: 15_000, lost: 30_000 };
/** A session that got a step of the Done workflow and has been idle this long since has forgotten to report it. */
const STEP_SILENT_MS = 60_000;
const DEFAULT_TIMES = { morning: "08:30", evening: "21:00" };

export const taskPaneKey = (project: string, task: string) => `task:${project}/${task}`;

/**
 * Text that is not the operator's word: a message squadrant framed, an envelope or notice Claude Code wrote (they
 * start with a tag), a wakeup sentinel, or a slash command, which says nothing about a plan or a question. The hook
 * payload does not tell typed text from the rest, so these forms are named here.
 */
export const isRelayedPrompt = (text: string): boolean =>
  /^\s*(📨|<<?[a-z]|\/[\w:-]+(\s|$)|Another Claude session|\[SYSTEM NOTIFICATION)/iu.test(text);

export function createPlanner(deps: PlannerDeps) {
  const store = createPlannerStore({ stateRoot: deps.stateRoot, docsRoot: deps.docsRoot });
  const enabled = (project: string): boolean => deps.config().projects[project]?.commander === true;
  const projects = (): string[] => Object.keys(deps.config().projects).filter(enabled);
  const scopeOf = (project: string) => plannerScope(project, deps.config().projects[project]?.group);
  const need = (project: unknown): string => {
    if (typeof project !== "string" || !deps.config().projects[project]) throw new Error(`no project '${String(project)}'`);
    if (!enabled(project)) throw new Error(`the commander is off for ${project}; switch it on with 'squadrant commander on ${project}'`);
    return project;
  };

  /** t94: does its done.yaml have the step that stacks the pull requests of a goal? */
  function stacks(project: string): boolean {
    try { return !!loadWorkflow(deps.docsRoot, project)?.pre?.some((s) => s.stack); } catch { /* harmless: the board says that done.yaml cannot be read */ return false; }
  }

  const factsOf = (t: PlannerTask): SessionFacts => {
    const id = t.holder?.crewTaskId;
    if (!id) return { activity: deps.activity(taskPaneKey(t.project, t.id)) };
    const crew = deps.crew(t.project, id);
    let activity = deps.activity(`crew:${id}`);
    // #1306: a restarted daemon knows nothing of an agent that ended before; its own status files do.
    const sessionId = crew?.sessionId ?? t.holder?.sessionId;
    if (!activity && crew?.provider === "claude" && sessionId && deps.host()?.runs?.(sessionId) === false) activity = { activity: "gone" } as SessionActivity;
    return { crew, activity };
  };
  const parentOf = (t: PlannerTask) => (t.parent ? store.get(t.project, t.parent) : undefined);
  const view = (t: PlannerTask) => {
    const f = factsOf(t);
    const light = lightOf(t, f);
    const waiting = waitingOf(t, light, f, parentOf(t));
    return { light, column: columnOf(t, waiting), ...(waiting ? { waiting } : {}), ...(f.activity?.backgroundWork ? { background: true } : {}) };
  };
  /** The session's own light, whatever step the task is in. */
  const sessionLight = (t: PlannerTask): SessionLight => lightOf({ ...t, setup: undefined }, factsOf(t));
  const isOpen = (l: SessionLight) => !["none", "closed", "failed"].includes(l);
  /** Is there a live session to talk to? Its own report says so before any state of the task does. */
  const isUp = (t: PlannerTask): boolean => {
    const a = factsOf(t).activity?.activity;
    return a && a !== "unknown" ? a !== "ended" && a !== "gone" : isOpen(sessionLight(t));
  };

  function loose(project: string): PlannerLooseSession[] {
    const cfg = deps.config().projects[project];
    if (!cfg) return [];
    const held = new Set(store.list(project).flatMap((t) => (t.holder?.sessionId && !(hasEnded(t) && !isOurs(t.holder)) ? [t.holder.sessionId] : [])));
    const ignored = new Set(store.meta(project).dismissed);
    const commander = deps.activity(`captain:${project}`)?.sessionId;
    return (deps.host()?.sessions() ?? [])
      .filter((s) => (s.cwd === cfg.path || s.cwd.startsWith(`${cfg.path}/`)) && s.sessionId !== commander && !s.openCaptain && !held.has(s.sessionId) && !ignored.has(s.sessionId))
      .map((s) => ({
        project, sessionId: s.sessionId, agent: s.agent, name: s.name ?? `session ${s.sessionId.slice(0, 8)}`, cwd: s.cwd,
        light: ({ busy: "working", idle: "idle", waiting: "needs" } as const)[s.activity], ...(s.since ? { since: s.since } : {}),
      }));
  }

  const engine = createPlannerEngine({
    store, now: deps.now, scopeOf, view, loose,
    workflow: (project) => loadWorkflow(deps.docsRoot, project),
    // The card keeps the text: the session's own file may go with its folder.
    keepText(t, path) {
      const file = join(taskDocsDir(deps.docsRoot, t), "pr.md");
      if (path === file) return file;
      try { mkdirSync(taskDocsDir(deps.docsRoot, t), { recursive: true }); writeFileSync(file, readFileSync(path, "utf-8")); return file; } catch (e) { deps.log(`planner: the pull request text of ${t.project}/${t.id} was not copied: ${(e as Error).message}`); return path; }
    },
    projectsOf: (scope) => projects().filter((p) => scopeOf(p) === scope),
    copy(t, what, entry) {
      try {
        if (what === "brief") copyBrief(deps.docsRoot, t);
        else if (what === "result") copyResult(deps.docsRoot, t);
        else if (entry) copyMessage(deps.docsRoot, t, entry, deps.now());
      } catch (e) { deps.log(`planner: copy of ${t.project}/${t.id} failed: ${(e as Error).message}`); }
    },
    keepRound(t, n, text) {
      try { return writeRound(deps.docsRoot, t, n, text); } catch (e) {
        reportFault({ area: "planner", what: "the file of a review was not written", error: e, project: t.project, first: true });
        return undefined;
      }
    },
    failed: (t, what, reason, by) => tellFailure(t, what, reason, by),
    cap: () => plannerSettings(deps.config()).sessions,
    saveSettings: (patch) => { if (!deps.saveConfig) throw new Error("this daemon cannot change the config"); deps.saveConfig(withSettings(deps.config(), patch)); },
    saveWorkflow: (project, text, was) => { const w = saveWorkflowText(deps.docsRoot, project, text, was); return { says: saysWorkflow(w), review: !!w.pre?.some((s) => s.review) }; },
    waitMinutes: () => plannerSettings(deps.config()).waitMinutes,
    patrolOn: () => patrolOn(deps.config()),
    addReview: (project) => addReviewStep(deps.docsRoot, project),
    rolls(t) {
      if (!canCompact(t)) return false;
      const size = sizeOf(t);
      if (size === undefined) deps.log(`planner: ${t.project}/${t.id}: the size of its context is unknown; it is not compacted before it builds`);
      return size !== undefined && size >= ROLL_FROM_TOKENS;
    },
  });
  /** Is there a way to compact its session? A crew goes through the queue of `crew compact`, which holds what is sent to it. */
  function canCompact({ holder: h }: PlannerTask): boolean { return !!deps.plugin?.() && !!(h?.side || (h?.crewTaskId && deps.compactCrew)); }
  /** Live context of its session in tokens; undefined when it cannot be read. */
  function sizeOf({ holder: h }: PlannerTask): number | undefined {
    const size = (deps.meter ?? meterTask)({ provider: h!.agent, sessionId: h!.sessionId, cwd: h!.cwd });
    return size === "unknown" ? undefined : size.tokens;
  }
  const { internal } = engine;
  const auto = createAutoRun({
    saferRuns: internal.saferRuns, noPlan: internal.noPlan, checkAsked: internal.checkAsked, checkGoalLive: internal.checkGoalLive,
    reviewPlan, planReviewing: internal.planReviewing, planReviewOff: internal.planReviewOff,
    planReviewed: (project, id, plan, r) => { for (const e of internal.planReviewed(project, id, plan, r)) carryOut(e); },
    askCommander: (project, text) => forget(deps.toCommander(project, text), `asking the commander for a goal check in ${project}`),
    store, docsRoot: deps.docsRoot, now: deps.now, log: deps.log, projects, scopeOf, view, toOperator: deps.toOperator, ...(deps.power ? { power: deps.power } : {}),
    act: (project, action) => { take(project, action, { role: "daemon", via: "automatic" }); },
    reviewed: (project) => { try { return !!loadWorkflow(deps.docsRoot, project)?.pre?.some((s) => s.review); } catch { /* harmless: the board says that done.yaml cannot be read */ return false; } },
    stacks,
    settings: () => plannerSettings(deps.config()),
    healing: () => projects().some((p) => store.list(p).some((t) => t.fault && !hasEnded(t))),
  });

  /** The project squadrant is developed in: its package.json has the name. */
  let source: { at: number; name?: string } | undefined;
  function sourceProject(): string | undefined {
    if (!source || deps.now() - source.at >= SOURCE_EVERY_MS) {
      source = { at: deps.now() };
      for (const p of projects()) {
        // harmless: a project without a readable package.json is not squadrant
        try { if ((JSON.parse(readFileSync(join(deps.config().projects[p].path, "package.json"), "utf-8")) as { name?: string }).name === "squadrant") { source.name = p; break; } } catch { continue; }
      }
    }
    return source.name && enabled(source.name) ? source.name : undefined;
  }
  /** A session opens in the workspace of its project. Asked every half minute at most; what is not known yet is not open. */
  let workspace: { project: string; at: number; open: boolean } | undefined;
  function workspaceOpen(project: string): boolean {
    const ask = deps.host()?.canOpen;
    if (!ask) return true;
    if (workspace?.project !== project || deps.now() - workspace.at >= WORKSPACE_EVERY_MS) {
      workspace = { project, at: deps.now(), open: workspace?.project === project && workspace.open };
      forget(ask(project).then((open) => { workspace = { project, at: deps.now(), open }; }), `looking for the workspace of ${project}`);
    }
    return workspace.open;
  }
  const PATROL_ACTS: PlannerActor = { role: "daemon", via: "patrol" };
  const healer = createHealer({
    store, stateRoot: deps.stateRoot, ...(deps.patrolReports ? { reports: deps.patrolReports } : {}), now: deps.now, log: deps.log, view,
    on: () => patrolOn(deps.config()), project: sourceProject,
    limits: () => ({ healers: patrolHealers(deps.config()), perDay: patrolHealsPerDay(deps.config()), autoFix: patrolAutoFix(deps.config()) }),
    held(project) {
      const paused = auto.pausedUntil(), full = plannerSettings(deps.config()).sessions, machine = deps.host()?.load?.();
      if (deps.now() < paused) return `the model API is in trouble; nothing new starts before ${new Date(paused).toTimeString().slice(0, 5)}`;
      if (readRunState(deps.stateRoot)?.offline) return "there is no network";
      if (machine && isOverloaded(machine)) return "the machine is overloaded";
      if (auto.atWork() >= full) return `${full} session${full === 1 ? " is" : "s are"} at work, which is the limit`;
      return workspaceOpen(project) ? undefined : `the workspace of ${project} is not open here (squadrant launch ${project})`;
    },
    act: (project, action) => { take(project, action, PATROL_ACTS); },
    heal(project, c) { const { task, effects } = internal.heal(project, c); for (const e of effects) carryOut(e); return task; },
    causeKnown: internal.causeKnown,
    secondAttempt: (project, id, reason) => { for (const e of internal.secondAttempt(project, id, reason)) carryOut(e); stopSteps(); },
    faultBack: internal.faultBack,
    note(project, id, text) {
      const t = store.get(project, id)!;
      if (isUp(t)) internal.post(project, id, "note", "patrol", text);
      else engine.apply(project, { type: "task.edit", id, text: `${t.text}\n\n${text}` }, { role: "daemon", via: "daemon" });
    },
    heldBy: engine.heldBy, names: cleanNames,
    issues: (project) => deps.host()?.issues?.(deps.config().projects[project].path),
    where: whereCommit,
    toCommander: (project, text) => forget(deps.toCommander(project, text, "patrol"), `telling the commander of ${project} about a fault`),
  });
  /** One commit, looked up as the work of a card is. */
  async function whereCommit(project: string, c: { sha: string; pr?: string }): Promise<{ merged?: boolean; running?: boolean }> {
    const root = deps.config().projects[project].path, here = deps.host()?.builds?.(root);
    const base = loadWorkflow(deps.docsRoot, project)?.base ?? await defaultBranch(root);
    const running = (await runningOf(project, root)) ?? here?.running;
    const card = { project, id: "", title: "", finished: { check: { sha: c.sha, ...(base ? { base } : {}) } }, ...(c.pr ? { pr: { url: c.pr, state: "merged" } } : {}) } as unknown as PlannerTask;
    const [found] = await whereCards({ root, cards: [card], mergeCommit, ...(here?.installed ? { installed: here.installed } : {}), ...(running ? { running } : {}) });
    return { ...(found.merged === undefined ? {} : { merged: found.merged }), ...(found.running === undefined ? {} : { running: found.running }) };
  }

  const patrol = createPatrol({
    store, now: deps.now, log: deps.log, board: (names) => board(names),
    projects: () => (patrolOn(deps.config()) ? projects() : []),
    everyMs: () => patrolEveryMinutes(deps.config()) * 60_000,
    look: (project) => store.list(project).filter((t) => t.stage === "planning" || t.stage === "progress").map((t) => {
      const f = factsOf(t), w = view(t).waiting;
      return { id: t.id, ...(w?.kind === "dialog" ? { dialog: w.text } : {}), ...(f.activity?.backgroundWork ? { background: true } : {}), ...(f.crew?.operatorHold ? { held: true } : {}), ...(f.activity?.pid ? { pid: f.activity.pid } : {}) };
    }),
    park: (project, id, reason) => { take(project, { type: "task.park", id, reason }, { role: "daemon", via: "patrol" }); },
    repair: (project, id, cause) => { for (const e of internal.repair(project, id, cause)) carryOut(e); },
    told: (project, id, cause) => internal.patrolTold(project, id, cause),
    commanderUp: (project) => { const a = deps.activity(`captain:${project}`)?.activity; return !!a && a !== "ended" && a !== "gone"; },
    toCommander: (project, text) => (deps.wakeCommander ?? deps.toCommander)(project, text, "patrol"),
    commanderTook: async (project, seq) => (await deps.commanderTook?.(project, seq)) ?? true,
  });

  /** The card and the history have it already. The operator gets a notice; a commander or a captain who asked, a message. */
  function tellFailure(t: PlannerTask, what: string, reason: string, by?: PlannerActor): void {
    const text = `${t.id} "${t.title}": ${what} failed. ${reason}`;
    deps.log(`planner: ${t.project}/${text}`);
    deps.toOperator(t.project, t.id, text);
    if (by?.role === "commander" || by?.via === "commander") forget(deps.toCommander(t.project, text), `telling the commander about ${t.project}/${t.id}`);
    else if (by?.role === "captain" && by.task) {
      const c = store.get(t.project, by.task);
      // A message about a message that failed would only fail again.
      if (c && !hasEnded(c)) internal.post(t.project, c.id, "note", "daemon", text);
    }
  }

  // ── effects ────────────────────────────────────────────────────────────────

  const key = (p: string, id: string) => `${p}/${id}`;
  /** What is being done to a task's session: opened, closed, messaged. One thing at a time, in order, none dropped. */
  const busy = new Map<string, Promise<void>>();
  const lastTry = new Map<string, number>();

  function exclusive(project: string, id: string, f: () => Promise<void>): Promise<void> {
    const k = key(project, id);
    const run = (busy.get(k) ?? Promise.resolve()).then(f);
    const quiet: Promise<void> = run.catch(() => { /* harmless: whoever asked for it got the failure */ }).then(() => { if (busy.get(k) === quiet) busy.delete(k); });
    busy.set(k, quiet);
    return run;
  }
  /** Nothing the daemon starts and forgets may reject unheard: that would end the daemon. */
  const forget = (p: Promise<unknown>, what: string): void => { p.catch((e: unknown) => deps.log(`planner: ${what}: ${(e as Error).message}`)); };

  /** A closed session reads as open for a few seconds more; what comes next must not take it for a live one. */
  async function closed(project: string, id: string): Promise<void> {
    for (let i = 0; i < 40; i++) {
      const t = store.get(project, id);
      if (!t || !isUp(t)) return;
      await new Promise((r) => { setTimeout(r, 250).unref?.(); });
    }
  }

  /** What a reopened session is told: everything it has not seen since the last message that arrived. */
  function undelivered(t: PlannerTask) {
    const last = t.messages.map((m) => m.state).lastIndexOf("delivered");
    return t.messages.slice(last + 1).filter((m) => m.kind !== "stop" && m.kind !== "nudge" && !oldStep(t, m));
  }

  async function reopen(project: string, id: string): Promise<void> {
    const t = store.get(project, id)!;
    const host = deps.host();
    const missed = undelivered(t);
    if (!host) throw new Error("the daemon has no way to open sessions");
    if (isUp(t)) { internal.requeue(project, id); return; }
    await host.resume(project, id, missed.map((m) => m.text).join("\n\n---\n\n") || undefined);
    for (const m of missed) internal.settle(project, id, m.id, "delivered");
  }

  /** A reopen or a close: the record says it is on until it is done or has failed. */
  async function session(project: string, id: string, what: "reopen" | "close", f: () => Promise<void>): Promise<void> {
    try {
      await f();
      internal.opDone(project, id, what);
    } catch (e) {
      const why = (e as Error).message;
      for (const m of store.get(project, id)?.messages ?? []) if (m.state === "pending") internal.settle(project, id, m.id, "not-delivered", why);
      internal.opFailed(project, id, what, why);
    }
  }

  /**
   * #1320: compact the captain of an accepted plan, through the module in its session and never by typing. A closed
   * session is opened first, with no turn. However it ends, the message that waits on the record goes out after.
   */
  async function compact(project: string, id: string): Promise<void> {
    const on = () => { const t = store.get(project, id); return t?.op?.what === "compact" && !t.op.failed ? t : undefined; };
    const t = on();
    if (!t) return;
    try {
      const plugin = deps.plugin!()!;
      const { side, crewTaskId } = t.holder!;
      const target: PluginTarget = side ? { role: "side", project, name: side } : { role: "crew", taskId: crewTaskId! };
      const keep = t.op!.for ? KEEP_FOR[t.op!.for] : KEEP;
      if (!isUp(t)) {
        const host = deps.host();
        if (!host) throw new Error("the daemon has no way to open sessions");
        await host.resume(project, id);
        // It says hello a few seconds after it started.
        for (let waited = 0; waited < (deps.moduleWaitMs ?? MODULE_WAIT_MS); waited += 250) {
          const now = on();
          if (!now || (isUp(now) && plugin.answering(target, "compact") !== undefined)) break;
          await new Promise((r) => { setTimeout(r, 250).unref?.(); });
        }
      }
      if (!on()) return; // dropped or closed meanwhile
      if (!side) {
        const why = await deps.compactCrew!(project, crewTaskId!, keep);
        if (why !== REGISTRY_CLOSED) internal.compactOver(project, id, why);
        return;
      }
      const offer = await plugin.offer(target, { verb: "compact", args: { instructions: keep } });
      if (!offer.picked) {
        internal.compactOver(project, id, offer.why === "off" ? "plugin control is off"
          : "no module answered in its session; a session opened by an older version has to be closed and resumed once");
        return;
      }
      const r = await offer.result;
      // The daemon is stopping: the next one records it.
      if (r.reason === REGISTRY_CLOSED) return;
      internal.compactOver(project, id, r.status === "done" ? undefined : r.reason ?? r.status);
    } catch (e) {
      internal.compactOver(project, id, (e as Error).message);
      wake(project, id); // it could not be opened for the compact: tried once more, for what it has to solve
    }
  }

  /** t86: is its turn over, with nothing of its own still running? */
  const isIdle = (t: PlannerTask) => { const a = factsOf(t).activity; return a?.activity === "idle" && !a.backgroundWork; };
  /** t86: the crews of a captain that gets findings: they get their part of them next, so the large ones are compacted now. */
  function compactCrews(t: PlannerTask): void {
    for (const c of store.list(t.project)) {
      if (c.parent !== t.id || hasEnded(c) || c.question || c.setup || c.stopping || c.closing || !c.holder || !isIdle(c) || !isLarge(c)) continue;
      if (internal.compactAsked(c.project, c.id, "findings")) carryOut({ kind: "compact", project: c.project, task: c.id });
    }
  }
  const isLarge = (t: PlannerTask) => canCompact(t) && (sizeOf(t) ?? 0) >= ROLL_FROM_TOKENS;

  /** When each session at work was last measured. */
  const measured = new Map<string, number>();
  /**
   * t86: a session that grew over its limit while it works is compacted at a safe point: between two turns. One that is
   * in a turn is asked to end it; one that idles while its crews or a background task work is compacted as it is.
   */
  function watchSize(t: PlannerTask, now: number): void {
    const { project, id, holder: h, trim } = t, k = key(project, id);
    if (!h || !canCompact(t)) return;
    const busyWith = t.stage !== "progress" || t.finished || t.finishing || t.question || t.gaveUp || t.more || t.parked || t.setup || t.stopping || t.closing || !isUp(t);
    if (busyWith) { if (trim?.asked) internal.trimOff(project, id); return; }
    if ((t.op && !t.op.failed) || busy.has(k) || t.messages.some((m) => m.state === "pending")) return;
    const { activity: a, crew } = factsOf(t);
    if (crew?.operatorHold || now - (t.operatorPrompt?.at ?? -Infinity) < TALKING_MS) return;
    const idle = a?.activity === "idle";
    if (trim?.asked) {
      const got = t.messages.filter((m) => m.kind === "note" && m.state === "delivered").at(-1)?.settledAt ?? 0;
      // The turn that read it is over, and stays over. It can end before the delivery is confirmed: then it is idle since before that.
      if (idle && (a.at > got ? now - a.at >= SETTLED_MS : now - got >= SILENT_AFTER_MS) && internal.compactAsked(project, id, "work")) carryOut({ kind: "compact", project, task: id });
      return;
    }
    if (now - (measured.get(k) ?? -Infinity) < SIZE_EVERY_MS) return;
    measured.set(k, now);
    const budget = deps.budget?.(project);
    if (!budget?.enabled) return;
    const tokens = sizeOf(t), limit = h.role === "captain" ? budget.captainHard : budget.crewGate;
    if (tokens !== undefined && tokens < limit && trim) internal.trimOff(project, id); // compacted by hand, or a new session
    if (tokens === undefined || tokens < Math.max(limit, trim ? trim.tokens + TRIM_AGAIN_TOKENS : 0)) return;
    if (a?.activity === "busy") internal.trimAsked(project, id, tokens);
    else if (idle && now - a.at >= SETTLED_MS && internal.compactAsked(project, id, "work", tokens)) carryOut({ kind: "compact", project, task: id });
  }

  /** The task's worktree first (it may install dependencies for minutes), then the restart: the tab never sits empty for it. */
  async function placeThenRole(project: string, id: string): Promise<void> {
    await deps.host()!.place!(project, id);
    if (store.get(project, id)?.setup) intoRole(project, id); // not dropped or finished meanwhile
  }

  /** The daemon must follow the operator's session before it can tell when it is idle and when it has ended. */
  function intoRole(project: string, id: string): void {
    const h = store.get(project, id)?.holder;
    const pane = taskPaneKey(project, id);
    const a = deps.activity(pane);
    if (h && (a?.sessionId !== h.sessionId || a?.activity === "ended" || a?.activity === "gone")) deps.bind(pane, project, h);
    deps.intoRole(project, id);
  }

  /**
   * #1325: open the session of a task. Only one that ran before is tried again: a reopening refuses while an agent runs
   * the conversation, a first start could open a second tab.
   */
  async function open(host: PlannerHost, t: PlannerTask): Promise<void> {
    const { project, id } = t;
    const a = factsOf(t).activity?.activity;
    const tries = t.holder && (t.closedAt !== undefined || a === "ended" || a === "gone") ? REOPEN_AGAIN : 0;
    for (let n = 0; ; n++) {
      try { await host.start(project, id); return; } catch (e) {
        if (n === tries) throw e;
        const wait = (deps.reopenAgainMs ?? REOPEN_AGAIN_MS) * 2 ** n;
        deps.log(`planner: reopening ${project}/${id} failed (${(e as Error).message}); trying again in ${wait / 1000} s`);
        await new Promise((r) => { setTimeout(r, wait).unref?.(); });
        if (leaving || !store.get(project, id)?.setup) throw e; // dropped or finished meanwhile
      }
    }
  }

  async function start(project: string, id: string): Promise<void> {
    const t = store.get(project, id);
    if (!t?.setup) return;
    const before = t.holder && { ...t.holder };
    try {
      const host = deps.host();
      if (!host) throw new Error("the daemon has no way to open sessions");
      // The operator's own session is still running: it only needs its role.
      if (t.holder?.pane && !t.holder.side && host.sessions().some((s) => s.sessionId === t.holder!.sessionId)) {
        if (host.place) await placeThenRole(project, id); else intoRole(project, id);
        return;
      }
      const why = t.stack && await fillsBelow(t);
      if (why && !t.holder) { internal.startsLater(project, id, `${why}. It can start after that`); return; }
      if (!(t.holder && isUp(t))) await open(host, t);
      internal.stepOk(project, id, "start");
      const now = store.get(project, id)?.holder;
      if (before && now?.sessionId === before.sessionId && now?.crewTaskId === before.crewTaskId) internal.requeue(project, id, SESSION_CLOSED);
    } catch (e) {
      internal.stepFailed(project, id, "start", (e as Error).message, { before });
    }
  }

  /** Tasks whose dialog is being answered right now: a second pick could land in the dialog after it. */
  const picking = new Set<string>();

  function carryOut(e: PlannerEffect): void {
    if (e.kind === "chat") {
      void deps.toCommander(e.project, `${e.text}\n\n(The operator wrote this in the chat box of the board and reads the answer there, not in this tab. Answer with planner_do, action {"type":"chat.reply","text":"..."}.)`, "dashboard")
        .catch((err: unknown) => internal.chatFailed(e.project, (err as Error).message));
      return;
    }
    if (e.kind === "patrol") { deps.host()?.patrolNow?.(); return; }
    if (e.kind === "notice") { deps.toOperator(e.project, undefined, e.text); return; }
    if (e.kind === "report") { auto.rewrite(e.project, e.goal); return; }
    const { project, task: id } = e;
    const host = deps.host();
    switch (e.kind) {
      case "judge": {
        const t = store.get(project, id)!;
        void deps.toCommander(project, `Judge this task: hard (a captain plans it with the operator) or easy (straight to a crew). Read it, decide, and call planner_do with action {"type":"task.judge","id":"${id}","difficulty":"hard" or "easy","why":"one line"}. Do nothing else for it.\n\n${taskBrief(t)}`)
          .catch((err: unknown) => internal.stepFailed(project, id, "judge", (err as Error).message)).catch((err: unknown) => deps.log(`planner: judging ${project}/${id}: ${(err as Error).message}`));
        return;
      }
      case "compact": forget(exclusive(project, id, () => compact(project, id)), `compacting ${project}/${id}`); return;
      case "start": forget(exclusive(project, id, () => start(project, id)), `starting ${project}/${id}`); return;
      case "into-role":
        if (!host?.place) { intoRole(project, id); return; }
        forget(exclusive(project, id, () => placeThenRole(project, id).catch((e: Error) => internal.stepFailed(project, id, "start", e.message))), `the folder of ${project}/${id}`);
        return;
      case "bind": { const t = store.get(project, id); if (t?.holder) deps.bind(taskPaneKey(project, id), project, t.holder); return; }
      case "resume": forget(exclusive(project, id, () => session(project, id, "reopen", async () => { const t = store.get(project, id)!; if (t.stack) await fillsBelow(t); await reopen(project, id); })), `reopening ${project}/${id}`); return;
      case "close":
        forget(exclusive(project, id, () => session(project, id, "close", async () => {
          if (!host) throw new Error("the daemon has no way to close sessions");
          await host.close(project, id); await closed(project, id);
        })), `closing ${project}/${id}`);
        return;
      case "pick": {
        const k = key(project, id);
        picking.add(k);
        const pick = async () => {
          if (!host) throw new Error("the daemon has no way to reach sessions");
          await host.pick(project, id, e.option, e.prompt);
        };
        forget(pick().then(() => internal.opDone(project, id, "answer"), (err: Error) => internal.opFailed(project, id, "answer", err.message)).finally(() => picking.delete(k)), `the dialog of ${project}/${id}`);
        return;
      }
    }
  }

  // ── the ticking part ───────────────────────────────────────────────────────

  function pump(t: PlannerTask, now: number): void {
    const m = t.messages.find((x) => x.state === "pending");
    const step = t.setup?.steps.find((s) => s.state === "running" || s.state === "failed");
    if (!m || !t.holder || busy.has(key(t.project, t.id)) || (step && step.key !== "pickup")) return;
    if (sessionLight(t) === "starting") return;
    if (!isUp(t)) {
      // #1325: just started, it reads as closed until its hook reports. The pickup step has the time limit.
      if (step?.state === "running") return;
      if (m.opens && !t.op && t.stage !== "backlog" && !hasEnded(t)) {
        // After a restart its tab and its process are found gone one after the other, and either ends the crew's record: also one that was opened again in between.
        // The look at the tabs comes after the last kept report, so nothing is opened before that.
        if (keptReportsWait(deps.stateRoot)) return;
        const { crew, activity } = factsOf(t);
        const noted = (!crew || TERMINAL_STATES.has(crew.state)) && (!activity || activity.activity === "ended" || activity.activity === "gone");
        if (!noted && now - m.at < END_NOTED_MS) return;
        internal.reopenFor(t.project, t.id);
        carryOut({ kind: "resume", project: t.project, task: t.id });
        return;
      }
      internal.settle(t.project, t.id, m.id, "not-delivered", SESSION_CLOSED);
      return;
    }
    const k = `${key(t.project, t.id)}/${m.id}`;
    if (now - (lastTry.get(k) ?? 0) < DELIVER_EVERY_MS) return;
    lastTry.set(k, now);
    const host = deps.host();
    if (!host) return;
    forget(exclusive(t.project, t.id, async () => {
      try {
        await host.deliver(t.project, t.id, m.from, m.text);
        internal.settle(t.project, t.id, m.id, "delivered");
        lastTry.delete(k);
      } catch (e) {
        // Held at an approval prompt in the session: a person decides there, and each new try would add a prompt (#1266).
        if (!isHeldError(e) && deps.now() - m.at < DELIVER_FOR_MS) return; // tried again
        internal.settle(t.project, t.id, m.id, "not-delivered", (e as Error).message);
        // A note the daemon wrote about a failure is not tried again; an undelivered nudge shows as a silent captain.
        if (!(m.from === "daemon" && (m.kind === "note" || m.kind === "nudge"))) internal.opFailed(t.project, t.id, "message", (e as Error).message, m.by);
        lastTry.delete(k);
      }
    }), `a message to ${k}`);
  }

  function watchSetup(t: PlannerTask, now: number): void {
    if (!t.setup) return;
    // At work means it has its task, also when the report was lost (the daemon was down) and a step says otherwise.
    const a = t.holder && factsOf(t).activity;
    if (a && (a.activity === "busy" || a.activity === "waiting") && a.at > t.holder!.startedAt && !(t.holder!.pane && !t.holder!.side)) { internal.stepOk(t.project, t.id, "pickup"); return; }
    const s = t.setup?.steps.find((x) => x.state === "running");
    if (!s?.at) return;
    if (s.key === "judge" && now - s.at > JUDGE_TIMEOUT_MS) internal.stepFailed(t.project, t.id, "judge", "the commander did not answer. Is it running?");
    if (s.key === "pickup" && now - s.at > PICKUP_TIMEOUT_MS) internal.stepFailed(t.project, t.id, "pickup", `no sign of the ${s.who} after ${PICKUP_TIMEOUT_MS / 1000} s`);
  }

  /** #1306: a resume that was given up on, whose session then came up: it is reopened after all. */
  function watchResume(t: PlannerTask): void {
    if (t.op?.what !== "reopen" || !t.op.failed) return;
    const a = factsOf(t).activity;
    if (a && ["idle", "busy", "waiting"].includes(a.activity) && a.at > t.op.at) internal.opDone(t.project, t.id, "reopen");
  }

  /** t112: a failed compact is no news once its session works on the message that waited for it. */
  function watchCompactFailed(t: PlannerTask): void {
    if (t.op?.what !== "compact" || !t.op.failed) return;
    const built = t.messages.filter((m) => m.kind === "plan-accepted").at(-1);
    const a = factsOf(t).activity;
    if (built?.state !== "delivered" || !a) return;
    // `a.at` is when the turn started or ended. The turn of the message starts before its delivery is confirmed, so a
    // running one counts from when the message was let go; an ended one only when it ended after the confirmation.
    const worked = a.activity === "busy" || a.activity === "waiting" ? a.at >= built.at : a.activity === "idle" && a.at > built.settledAt!;
    if (worked) internal.compactPassed(t.project, t.id);
  }

  function watchStop(t: PlannerTask): void {
    if (!t.stopping) return;
    const stop = t.messages.filter((m) => m.kind === "stop").at(-1);
    if (!stop?.settledAt) return;
    const a = factsOf(t).activity;
    if (!isUp(t) || (a?.activity === "idle" && a.at > stop.settledAt)) internal.turnEnded(t.project, t.id);
  }

  /** A child that still works (also "stalled": minutes in one command), is being started, was taken over by the operator, or has a question out to them: its captain waits for it. */
  const childAtWork = (t: PlannerTask, now: number) => store.list(t.project).some((c) => {
    if (c.parent !== t.id || hasEnded(c)) return false;
    if (c.setup?.steps.some((s) => s.state === "running") || c.question?.for === "operator") return true;
    const light = sessionLight(c), { activity, crew } = factsOf(c);
    return ["starting", "working", "needs", "stalled"].includes(light) || (light === "idle" && (!!crew?.operatorHold || crewSettles(c, activity?.at, now)));
  });
  /** Is its goal in the run, or that of its captain's card? */
  const inRun = (t: PlannerTask) => { const id = (parentOf(t) ?? t).goal; return !!id && store.goals(scopeOf(t.project)).some((g) => g.id === id && g.state === "open" && !!g.run?.goAt); };
  /** Does Patrol ask its session, whoever cut its turn off? On Automatic for the cards of the run, and for a healer. */
  const patrolAsks = (t: PlannerTask) => (store.meta(t.project).mode?.is === "automatic" && inRun(t)) || !!(parentOf(t) ?? t).fault;

  /** A captain or a crew whose turn is over while its record says it is at work, with nothing that explains it (planner phase 1, t49). */
  function watchSilent(t: PlannerTask, now: number): void {
    const { project, id, turn, nudge } = t;
    if (!t.holder || t.holder.role === "session" || (t.stage !== "planning" && t.stage !== "progress")) return;
    // The operator drives a crew they took over: nothing is asked or told until they hand it back.
    if (nudge?.cut || factsOf(t).crew?.operatorHold) return;
    // A captain whose turn was cut off answers no crew: one that asks it is no reason to wait.
    const asks = t.began === undefined ? undefined : store.list(project).find((c) => c.parent === id && !hasEnded(c) && c.question?.for === "captain")?.id;
    if (turn?.waits || (!asks && childAtWork(t, now))) { if (nudge?.silentAt) internal.notSilent(project, id); return; }
    // A healer without a cause to fix reported all there is: its card waits for the operator.
    if (t.fault && t.parked) return;
    if (t.trim?.asked || t.question || t.finished || t.gaveUp || (t.stage === "planning" && t.plan && !t.plan.acceptedAt)) return;
    if (t.setup || t.stopping || t.closing || t.messages.some((m) => m.state === "pending")) return;
    const a = factsOf(t).activity;
    // Codex and OpenCode crews have no session status of their own; their record says it.
    if (nudge?.silentAt || (a ? a.activity !== "idle" || a.backgroundWork : sessionLight(t) !== "idle")) return;
    // Idle in a turn that never ended: a person stopped it. It is not asked to go on; somebody hears of it.
    if (t.began !== undefined) {
      const since = Math.max(a?.at ?? now, ...t.messages.map((m) => m.settledAt ?? 0));
      if (a && a.at > t.began && now - since >= SILENT_CREW_MS && !patrolAsks(t)) internal.silent(project, id, true, asks);
      return;
    }
    if (t.turnTold) return; // its captain has its last words
    if (!nudge) { if (turn && now - turn.at >= SILENT_AFTER_MS) internal.askForReport(project, id); return; }
    const asked = t.messages.filter((m) => m.kind === "nudge").at(-1);
    const over = turn && turn.at > nudge.at ? turn.at : undefined;
    if (asked?.state === "not-delivered" || (over && now - over >= SETTLED_MS)) internal.silent(project, id);
  }

  /** Cards whose work is being compared with what was checked. */
  const comparing = new Set<string>();
  /** #1318: the turn on the operator's words is over, with nothing that is still to come: did it change anything? */
  function watchMore(t: PlannerTask, now: number): void {
    const { project, id, more, turn } = t;
    const k = key(project, id);
    if (!more || !moreWork(t) || t.question || t.setup || (t.op && !t.op.failed) || comparing.has(k)) return;
    if (t.messages.some((m) => m.state === "pending") || childAtWork(t, now)) return;
    const { activity: a, crew } = factsOf(t);
    if (isUp(t)) {
      if (turn?.waits || a?.backgroundWork || (a ? a.activity !== "idle" : sessionLight(t) !== "idle")) return;
      const last = Math.max(more.at, ...t.messages.map((m) => (m.state === "delivered" ? m.settledAt ?? 0 : 0)));
      const idle = a?.at ?? crew?.lastHeartbeat ?? 0;
      // Words that began no turn, a slip of the Enter key for one, leave it idle since before them.
      if (idle > last ? now - idle < SETTLED_MS : now - last < SILENT_AFTER_MS) return;
    } else if (now - more.at < SETTLED_MS) return;
    comparing.add(k);
    const check = t.finished?.check;
    forget((async () => internal.moreOver(project, id, more.at, !!more.edited || (!!check && await workChanged(check))))().finally(() => comparing.delete(k)), `looking at what changed in ${k}`);
  }

  /** A session that started while the daemon was down never reported it: without this it reads as closed for good. */
  function watchUnheard(t: PlannerTask): void {
    const h = t.holder;
    if (!h?.sessionId || h.crewTaskId || hasEnded(t)) return;
    const pane = taskPaneKey(t.project, t.id);
    if (!deps.activity(pane) && deps.host()?.sessions().some((s) => s.sessionId === h.sessionId)) deps.bind(pane, t.project, h);
  }

  /** Panes that follow another session than the card's own: which one, and since when. */
  const astray = new Map<string, { sessionId: string; since: number }>();
  /**
   * #1460: the card's own session runs, and its pane follows another one: a `claude` it started itself spoke in its
   * name. Unheard it would read as closed once that one ends. Back to its own, whatever the card waits for; Patrol hears of it.
   */
  function watchAstray(t: PlannerTask, now: number): void {
    const k = key(t.project, t.id), { crew, activity } = factsOf(t);
    const own = crew?.sessionId ?? t.holder?.sessionId;
    if (!own || !activity?.sessionId || activity.sessionId === own || hasEnded(t) || !deps.host()?.runs?.(own)) { astray.delete(k); return; }
    const seen = astray.get(k);
    if (seen?.sessionId !== activity.sessionId) { astray.set(k, { sessionId: activity.sessionId, since: now }); return; }
    if (now - seen.since < ASTRAY_MS) return;
    astray.delete(k);
    deps.log(`planner: ${k} followed session ${activity.sessionId.slice(0, 8)}; its own, ${own.slice(0, 8)}, runs and is followed again`);
    reportFault({ area: "planner", what: "a card followed another session than its own", project: t.project, task: t.id, first: true }, { stateRoot: deps.stateRoot });
    deps.bind(activity.paneKey, t.project, { ...t.holder!, sessionId: own });
  }

  /**
   * One history line for a session of an open task that ended without squadrant closing or restarting it: a tab
   * closed by hand, Ctrl+C, a crash (#1311). A line waits a few seconds, for a closing of ours to say so.
   */
  function watchEnded(t: PlannerTask, now: number): void {
    const { project, id, end } = t;
    if (!t.holder) return;
    const a = factsOf(t).activity;
    if (a && ["starting", "busy", "idle", "waiting"].includes(a.activity)) { if (end && a.at > end.at) internal.sessionBack(project, id); return; }
    if (hasEnded(t)) return;
    if (!end) { if (a?.activity === "ended" || a?.activity === "gone") internal.sessionGone(project, id, a.at); return; }
    if (end.told || now - end.at < SETTLED_MS) return;
    const ours = (t.closedAt !== undefined && Math.abs(end.at - t.closedAt) < OURS_FOR_MS)
      || !!t.closing || !!t.setup || t.op?.what === "close" || t.op?.what === "reopen" || t.op?.what === "compact"
      || (!!t.holder.side && (readSideRecord(deps.stateRoot, project, t.holder.side)?.state ?? "open") !== "open");
    internal.endSeen(project, id, ours ? undefined
      : `The session of ${t.holder.role} "${t.holder.name}" ended, not closed by squadrant${a?.source === "pid-floor" ? " (noticed then; when exactly is not known)" : ""}`);
  }

  /** Is the turn over that ran when the task ended? */
  function turnOver(t: PlannerTask, now: number): boolean {
    const a = factsOf(t).activity;
    // After a daemon restart nothing is known for a few seconds.
    if (a?.activity !== "idle") return !a && !["starting", "working", "needs"].includes(sessionLight(t));
    const stop = t.messages.filter((m) => m.kind === "stop" && m.at >= t.closing!.at).at(-1);
    if (stop?.state === "pending") return false;
    // The message starts a turn of its own, or is read in the running one; a session that stays idle has had it.
    return stop?.state !== "delivered" || a.at > stop.settledAt! || now - stop.settledAt! > SETTLED_MS;
  }

  /** Cards whose ended session is being closed right now, and cards whose crew is being resumed (since when). */
  const ending = new Set<string>();
  const resuming = new Map<string, number>();

  /** `crew resume` asks before it touches anything: a running closing goes first, one not started waits for it. */
  function resumeWait(project: string, crewTaskId: string): { wait: boolean } {
    const t = enabled(project) ? heldBy(project, { crewTaskId }) : undefined;
    if (!t) return { wait: false };
    const k = key(project, t.id);
    resuming.set(k, deps.now());
    return { wait: ending.has(k) };
  }

  /** The task ended: close its session once its turn is over. One that never ends its turn stays, and the card says so. */
  function watchClosing(t: PlannerTask, now: number): void {
    const { project, id } = t;
    const host = deps.host();
    const aside = t.stage === "backlog";
    if (!t.closing || t.closing.failed || !(aside || hasEnded(t)) || !host || busy.has(key(project, id))) return;
    if (!t.closing.now && isUp(t) && !turnOver(t, now)) return;
    if (now - (resuming.get(key(project, id)) ?? -Infinity) < RESUME_HOLD_MS) return;
    // #1318: it may go on later, so only its session is closed: never the worktree. A failure can be tried again like any close.
    if (aside) {
      const gone = !isUp(t);
      internal.asideCloses(project, id, gone);
      if (!gone) carryOut({ kind: "close", project, task: id });
      return;
    }
    ending.add(key(project, id));
    forget(exclusive(project, id, async () => {
      if (!store.get(project, id)?.closing) return; // reopened meanwhile
      try {
        const text = await host.end(project, id);
        await closed(project, id);
        internal.sessionEnded(project, id, text);
      } catch (e) { internal.closeFailed(project, id, (e as Error).message); }
    }).finally(() => ending.delete(key(project, id))), `ending the session of ${key(project, id)}`);
  }

  /** The waiting each task was last announced for, so the operator hears of each once. */
  let announced: Map<string, string> | undefined;
  function announce(now: number): void {
    const first = !announced;
    announced ??= new Map();
    for (const p of projects()) for (const t of store.list(p)) {
      const w = view(t).waiting;
      const k = key(p, t.id);
      // Patrol goes on with it by itself.
      if (w && healer.goesOn(t)) continue;
      // A silent captain is one notice, however often it runs and stops again until someone says something.
      // Nor is a card news that waits again with what it waited with before (#1318).
      if (!w) { if (!t.nudge?.silentAt && !moreWork(t)) announced.delete(k); continue; }
      if (now - w.since < (SETTLE_MS[w.kind] ?? 0)) continue;
      // #1312: a dialog is told apart by its words; its time moves with every reading of the session.
      const mark = w.kind === "lost" ? w.kind : w.kind === "dialog" ? `dialog:${w.text}` : `${w.kind}:${w.since}`;
      if (announced.get(k) === mark) continue;
      announced.set(k, mark);
      if (first) continue; // after a daemon restart nothing here is new
      // cmux keeps one notice per tab: "stopped" must not replace the one that says why resuming failed.
      if (w.kind === "lost" && t.op?.failed) continue;
      const says = { question: "asks", dialog: "has an open dialog", plan: "has a plan ready", finished: "finished", "gave-up": "gave up", lost: "stopped", silent: "is silent", workflow: t.finishing?.phase === "pre" ? "did not pass the steps before review" : "could not finish Done", parked: "is parked" }[w.kind];
      const over = w.kind === "workflow" ? overLimit(t) : undefined;
      deps.toOperator(p, t.id, `"${t.title}" [${t.id}] ${says}: ${w.text}${w.where ? ` (${w.where})` : ""}${over ? `. ${over.failure}. Say in its tab: ${over.choices}` : ""}`);
    }
  }

  // ── what Done runs ─────────────────────────────────────────────────────────

  /** The step of a task that is being carried out, and how to stop it. */
  const steps = new Map<string, { run: number; stop: AbortController }>();
  /** The daemon is going: nothing new begins. */
  let leaving = false;
  const runsDir = (t: PlannerTask) => join(deps.stateRoot, "_planner", t.project, "runs", t.id);

  /** One log per try: a retry must not write over what the failed one said. */
  function newLog(t: PlannerTask, name: string): string {
    let file = join(runsDir(t), `${name}.log`);
    for (let n = 2; existsSync(file); n++) file = join(runsDir(t), `${name}-${n}.log`);
    return file;
  }

  /** t57: the reviewer is a sub-process with a time limit, like a patrol; its last word is one line of JSON. */
  async function reviewPlan(t: PlannerTask, signal: AbortSignal): Promise<PlanReviewResult> {
    const command = deps.host()?.planReviewCommand?.(t.project, t.id);
    if (!command) throw new Error("the daemon has no way to ask a reviewer");
    const logFile = newLog(t, "plan");
    const cwd = t.holder?.cwd && existsSync(t.holder.cwd) ? t.holder.cwd : deps.config().projects[t.project].path;
    await runCommand(command, { cwd, env: {}, timeoutMs: PLAN_REVIEW_MS, logFile, signal });
    const line = readFileSync(logFile, "utf-8").split("\n").reverse().find((l) => l.startsWith('{"planReview"'));
    if (!line) throw new Error("the reviewer printed no answer");
    return (JSON.parse(line) as { planReview: PlanReviewResult }).planReview;
  }

  /** t94: the branch the work of a card is compared with: that of the card below it while that one is not merged, else its base. */
  const baseOf = (t: PlannerTask, c: PlannerCheck | undefined): string | undefined => below(t, store.list(t.project))?.branch ?? c?.base;

  /** What the commands know about the task. Only ever variables: a title is never part of a command. */
  async function stepEnv(t: PlannerTask, c: PlannerCheck, pr?: string): Promise<Record<string, string>> {
    // Without a text both stay empty: the title of a task is private.
    const text = c.prText ? readFileSync(c.prText, "utf-8") : "";
    const [title, ...body] = text.split("\n");
    const file = join(runsDir(t), "pr-body.md");
    mkdirSync(runsDir(t), { recursive: true });
    // What its reviews left open goes along (t87); without a text of its own there is nothing to add it to. The gate looked
    // at the session's text only, so these words are looked at here.
    const names = await cleanNames(t.project);
    const parts = [body.join("\n").trim(), text && knownOpen(t, store.list(t.project), (x) => privateIn(x, names).length > 0)].filter(Boolean);
    writeFileSync(file, `${parts.join("\n\n")}\n`);
    return {
      SQUADRANT_PROJECT: t.project, SQUADRANT_TASK: t.id, SQUADRANT_BRANCH: c.branch ?? "", SQUADRANT_SHA: c.sha ?? "", SQUADRANT_BASE: baseOf(t, c) ?? "", SQUADRANT_TRUNK: c.base ?? "",
      SQUADRANT_PR: pr ?? "", SQUADRANT_PR_TITLE: title.trim(), SQUADRANT_PR_BODY: file,
    };
  }

  /** Take the next step of every task the operator marked done. Asked often: what runs, waits or stopped is left alone. */
  function drive(project: string, id: string, now: number): void {
    const t = store.get(project, id);
    const run = t?.finishing;
    const k = key(project, id);
    if (leaving || !t || !run || steps.has(k) || run.steps.some((s) => s.state === "failed")) return;
    const i = run.steps.findIndex((s) => s.state !== "ok");
    const s = run.steps[i];
    if (!s) {
      const ended = internal.workflowDone(project, id, run.at);
      // t94: what passed here is new for the cards above it.
      if (ended) forget(checkStacks(), "looking at what builds on it");
      if (ended === "done" || (ended && store.get(project, id)?.stage === "done")) {
        // What Patrol did by itself is in its report.
        if (run.by.via !== "patrol") deps.toOperator(project, id, `"${t.title}" [${id}] is done: ${run.steps.map((x) => x.name).join(", ")}.`);
        // What it merged may be in the way of work that waits for the operator.
        forget(checkConflicts(project), `looking for conflicts in ${project}`);
        forget(lookWhere(), "looking up where the work is");
      } else if (ended) drive(project, id, now); // a "done" that was said before goes on
      return;
    }
    if (sessionStep(t)) { watchStep(t, now); return; }
    // #1318: its session is on the operator's words: whether these steps still fit is known when that turn is over.
    if (t.more) return;
    const stop = new AbortController();
    steps.set(k, { run: run.at, stop });
    const carry = async () => {
      const c = t.finished!.check!, host = deps.host();
      const facts = async () => (host?.prFacts ? host.prFacts(c.cwd) : undefined);
      if (!run.begun) {
        // The card's own word on its pull request can be old, or about another one: GitHub is asked about this branch.
        const pr = await facts();
        // t94: GitHub writes a branch of a stack anew when the one below goes in; then the same changes went in as other commits.
        if (pr?.state === "merged" && (pr.head === c.sha || (stacks(project) && c.sha && c.base && await wentInAnew(c.cwd, c.sha, c.base)))) { internal.workflowPr(project, id, pr.url, pr.state); internal.workflowSkip(project, id, run.at, `${pr.url} is merged with exactly this ${pr.head === c.sha ? "commit" : "work"}`); return; }
        if (pr?.state !== "open" && !c.prText) throw new Refused("there is no pull request yet, and no text for one was reported. Send it back, so that its session reports again", ["there is no pull request yet"]);
        // The base may have moved since the work was checked: found here, nothing is pushed or merged on top of it.
        const base = baseOf(t, c), conflict = base ? await conflictOf(c.cwd, base) : undefined;
        if (conflict) throw new Conflicted(base!, conflict);
      }
      // A session step may commit; everything else that was checked must still hold, before every step.
      const moved = s.reported ? undefined : await movedSince(c, { commits: run.steps.slice(0, i).some((x) => x.session) });
      if (moved) { const says = `${moved}. Send it back, so that its work is checked again`; throw moved === UNREAD ? new Error(says) : new Refused(says, [moved]); }
      if (stop.signal.aborted) return;
      // Only now: a session is told of its step when this is written.
      if (s.state === "waiting") internal.workflowStep(project, id, run.at, s.name, "running");
      if (s.session && !s.reported) { if (!isUp(t)) { internal.reopenFor(project, id); carryOut({ kind: "resume", project, task: id }); } return; }
      const command = s.run ?? s.check;
      // A merged one counts only when this run merged it: on a branch that is used again it is an old one.
      const mergedNow = (url: string) => { const p = store.get(project, id)?.pr; return p?.url === url && p.state === "merged" && p.at >= run.at; };
      const before = command ? await host?.prOf(c.cwd).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined) : undefined;
      const env = command ? await stepEnv(t, c, before && (before.state === "open" || mergedNow(before.url)) ? before.url : undefined) : {};
      if (stop.signal.aborted) return;
      const ran = command ? runCommand(command, { onStart: (p) => internal.workflowProc(project, id, run.at, s.name, p), cwd: c.cwd, env, timeoutMs: s.timeoutMs, logFile, signal: stop.signal }) : Promise.resolve();
      if (!await reviewed(await ran.then(() => undefined, (e: Error) => e))) return;
      const pr = await host?.prOf(c.cwd).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined);
      if (pr) internal.workflowPr(project, id, pr.url, pr.state, pr.draft);
      internal.workflowStep(project, id, run.at, s.name, "ok");
    };
    const logFile = newLog(t, `${run.phase === "pre" ? "pre" : "step"}-${i + 1}`);
    const conflictNow = async (c: PlannerCheck | undefined) => (c && baseOf(t, c) ? await conflictOf(c.cwd, baseOf(t, c)!).catch(() => /* harmless: the step itself did not pass, and that is told */ undefined) : undefined);
    /**
     * t86: is the step through, once its command is? Throws what broke it. A review that was completed says what it found,
     * and what follows from that is counted on the card, not told by the exit code. One that was not made, and a command of
     * the operator's own, pass or fail like any step.
     */
    const reviewed = async (broke: Error | undefined): Promise<boolean> => {
      if (stop.signal.aborted) { if (broke) throw broke; return false; }
      const c = t.finished!.check!;
      const said = s.review && c.sha && existsSync(logFile) ? keptOf(readFileSync(logFile, "utf-8")) : undefined;
      if (!said) { if (broke) throw broke; return true; }
      const asks = asksForWork(said, openOf(roundsOf(t)));
      // Why there is more to solve than the findings: the base moved meanwhile.
      const conflict = asks ? await conflictNow(c) : undefined;
      if (stop.signal.aborted) return false;
      const end = internal.reviewed(project, id, run.at, s.name, c.sha!, said, conflict && { says: `${conflictSays(baseOf(t, c)!, conflict)} ${howToMerge(conflict)}`, files: conflict.files });
      // The review left nothing to solve, so something else in the command failed.
      if (end === "ok" && broke && !asks) throw broke;
      if (end === "back" || end === "stop") sentBack(`the review found something to solve`);
      return end === "ok";
    };
    /** The step did not pass, and the card says what follows: its session hears it, and the operator when it was their "done". */
    const sentBack = (why: string) => {
      const now = store.get(project, id);
      if (now?.op?.what === "compact" && now.op.for === "findings" && !now.op.failed) carryOut({ kind: "compact", project, task: id });
      if (now?.messages.some((m) => m.state === "pending")) wake(project, id);
      if (now?.fixing?.review && !now.finishing) compactCrews(now);
      if (!now?.fixing || now.finishing) return; // it stays on the card, for the operator
      // Their "done" did not go through: they hear it once, and that nothing is asked of them.
      if (!run.phase && run.by.via !== "patrol") deps.toOperator(project, id, `"${t.title}" [${id}] Done stopped at "${s.name}": ${why}. Its session was told and solves it; Done goes on by itself after that.`);
    };
    const failed = async (e: Error) => {
      if (stop.signal.aborted) return;
      const c = t.finished?.check;
      // Why a push, a check or a merge failed is often this: the base moved meanwhile.
      const conflict = e instanceof Conflicted ? e.conflict : await conflictNow(c);
      if (stop.signal.aborted) return;
      const reason = conflict && !(e instanceof Conflicted) ? `${e.message}. ${conflictSays(baseOf(t, c)!, conflict)}` : e.message;
      // A step that broke, broke; a conflict found then is what stands in the way besides.
      const happened = { ...whatHappened(e, s.name), ...(conflict ? { said: [headline(conflictSays(baseOf(t, c)!, conflict))] } : {}) };
      internal.workflowFailed(project, id, run.at, s.name, conflict ? `${reason} ${howToMerge(conflict)}` : reason, { happened, ...(conflict ? { files: conflict.files } : {}), ...(existsSync(logFile) ? { log: logFile } : {}) });
      sentBack(e.message);
    };
    forget(carry().catch(failed).finally(() => { steps.delete(k); drive(project, id, deps.now()); }), `${run.phase === "pre" ? "the steps before review" : "Done"} of ${k}`);
  }
  /** A step failed and the task's session was told, to solve it or to explain it: one that is closed is opened for it. */
  function wake(project: string, id: string): void {
    const t = store.get(project, id);
    if (!t?.fixing || (t.finished && !overLimit(t)) || !t.holder || t.op || isUp(t)) return;
    internal.reopenFor(project, id);
    carryOut({ kind: "resume", project, task: id });
  }
  /** Its session has the step, ended its turn and said nothing. */
  function watchStep(t: PlannerTask, now: number): void {
    const a = factsOf(t).activity;
    const sent = t.messages.filter((m) => m.kind === "step").at(-1);
    if (sent?.state === "not-delivered" && !t.op) { internal.workflowFailed(t.project, t.id, t.finishing!.at, sessionStep(t)!.name, `its session could not be told: ${sent.reason ?? "not delivered"}`, { stay: true }); return; }
    if (t.question || t.turn?.waits || t.messages.some((m) => m.state === "pending") || !sent?.settledAt) return;
    if (a?.activity !== "idle" || a.backgroundWork || a.at <= sent.settledAt || now - a.at < STEP_SILENT_MS) return;
    internal.workflowFailed(t.project, t.id, t.finishing!.at, sessionStep(t)!.name, "its session ended its turn without reporting the step", { stay: true });
  }
  /** A task sent back, dropped or put aside: what still runs for it ends. */
  function stopSteps(): void {
    for (const [k, s] of steps) { const i = k.lastIndexOf("/"); if (store.get(k.slice(0, i), k.slice(i + 1))?.finishing?.at !== s.run) s.stop.abort(); }
  }

  /** Look at the work of a task that is being reported finished. Throws what is missing. */
  async function checkWork(t: PlannerTask, claim: PlannerClaim): Promise<PlannerCheck> {
    const root = deps.config().projects[t.project].path;
    let workflow = true, pre = false, base: string | undefined;
    try { const w = loadWorkflow(deps.docsRoot, t.project); pre = !!w?.pre?.length; workflow = pre || !!w?.steps.length; base = w?.base; } catch { /* harmless: a file that cannot be read stops Done, not the report */ }
    const parent = parentOf(t), under = below(t, store.list(t.project));
    return checkFinished({
      ...(under ? { below: { card: `${under.card.id} "${under.card.title}"`, branch: under.branch, ...(isThrough(under.card) && under.card.finished?.check?.sha ? { sha: under.card.finished.check.sha } : {}) } } : {}),
      ...(t.stack?.squash ? { squash: t.stack.squash, ...(t.stack.tip ? { tip: t.stack.tip } : {}) } : {}), stacks: stacks(t.project),
      root, claim, workflow, pre, ...(t.checksGoal ? { checksGoal: true } : {}), ...(base ? { base } : {}), child: !!parent && !hasEnded(parent), policy: deps.verifyGate?.(t.project) ?? "warn", now: deps.now(), since: t.createdAt,
      ...(t.holder?.cwd ? { cwd: t.holder.cwd } : {}),
      prOf: async (cwd) => deps.host()?.prFacts?.(cwd),
    });
  }

  /** What no ticket and no fix of Patrol's may contain. A project that has the name of a folder in this repository says nothing private. */
  async function cleanNames(project: string): Promise<CleanNames> {
    const all = Object.entries(deps.config().projects).filter(([name]) => name !== project);
    const own = await ownWords(deps.config().projects[project].path);
    const names = [...new Set(all.flatMap(([name, p]) => [name, ...(p.group ? [p.group] : [])]))].filter((n) => !own.has(n.toLowerCase()) && n !== deps.config().projects[project].group);
    return { user: basename(homedir()), names };
  }

  /** The local gate. What it refuses is told to the session, and stands on the card. */
  async function gate(t: PlannerTask, claim: PlannerClaim): Promise<PlannerCheck> {
    try {
      const stale = engine.notEdited(t);
      const check = await checkWork(t, claim).catch((e: unknown) => { throw stale && e instanceof NotFinished ? new NotFinished([stale, ...e.missing], e.unread) : e; });
      if (stale) throw new NotFinished([stale]);
      // Before the first step that pushes: a fix of Patrol's must leak nothing, and says what of the dangerous list it is.
      if (t.fault && check.code) check.dangers = await lookAtFix(check, await cleanNames(t.project));
      return check;
    } catch (e) {
      internal.refused(t.project, t.id, e instanceof NotFinished ? e.missing.join(" ") : (e as Error).message, whatHappened(e as Error));
      throw e;
    }
  }

  /** Ask once per project what Done should do. The answer is the operator's file; until there is one, Done does nothing more. */
  function askAboutDone(project: string): void {
    const a = deps.activity(`captain:${project}`)?.activity;
    if (!a || a === "unknown" || a === "ended" || a === "gone" || a === "starting") return;
    try {
      if (loadWorkflow(deps.docsRoot, project) !== undefined || !markAsked(deps.docsRoot, project)) return;
    } catch { /* harmless: the board says that done.yaml cannot be read */ return; }
    forget(deps.toCommander(project, ASK_ABOUT_DONE), `asking about Done in ${project}`);
  }

  let prAt = 0;
  let checkingPrs = false;
  async function checkPrs(): Promise<void> {
    const host = deps.host();
    if (!host || checkingPrs) return;
    checkingPrs = true;
    try {
      for (const p of projects()) for (const t of store.list(p)) {
        if (t.stage === "dropped") continue;
        if (t.pr) {
          // t94: a closed one holds the card that would build on it, until it is open again.
          const s = t.pr.state === "open" || (t.pr.state === "closed" && phaseOf(t) && stacks(p)) ? await host.prState(t.pr.url).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined) : undefined;
          if (s) internal.prState(p, t.id, s);
        } else if (t.holder?.cwd && t.holder.cwd !== deps.config().projects[p]?.path && (t.stage === "planning" || t.stage === "progress")) {
          // Nobody told us about a PR: the task's own branch does.
          const pr = await host.prOf(t.holder.cwd).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined);
          if (pr) internal.prFound(p, t.id, pr.url, pr.state, pr.draft);
        }
      }
      // #1327: the tickets of open cards. One ticket can be on several.
      const read = new Map<string, ReturnType<NonNullable<PlannerHost["issue"]>>>();
      for (const p of projects()) for (const t of host.issue ? store.list(p) : []) {
        if (hasEnded(t)) continue;
        for (const { url } of ticketsOf(t)) {
          if (!url.startsWith("https://github.com/")) continue;
          if (!read.has(url)) read.set(url, host.issue!(url).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined));
          const is = await read.get(url);
          if (is) internal.ticketRead(p, t.id, url, is);
        }
      }
    } finally { checkingPrs = false; }
  }

  function workflowOf(project: string): { workflow?: string[]; pre?: string[]; workflowError?: string } {
    try { const w = loadWorkflow(deps.docsRoot, project); return { workflow: w?.steps.map((s) => s.name) ?? [], pre: w?.pre?.map((s) => s.name) ?? [] }; } catch (e) { return { workflowError: (e as Error).message }; }
  }

  let checkingConflicts = false;
  /**
   * Work that waits for the operator while its base moves on: a conflict is found now, and its session merges the
   * base in before anybody says done. Asked after every Done that went through, and with the pull request poll.
   */
  async function checkConflicts(only?: string): Promise<void> {
    if (checkingConflicts) return;
    checkingConflicts = true;
    try {
      for (const p of only ? [only] : projects()) {
        let w: ReturnType<typeof loadWorkflow>;
        try { w = loadWorkflow(deps.docsRoot, p); } catch { /* harmless: the board says that done.yaml cannot be read */ continue; }
        if (!w?.steps.length && !w?.pre?.length) continue;
        for (const t of store.list(p)) {
          const c = t.finished?.check;
          // Finished work waits in whatever stage it was reported from: a captain may report before its plan was accepted.
          if (hasEnded(t) || t.finishing || t.more || t.finished?.for !== "operator" || !c?.code || !c.base) continue;
          // t94: the card below was merged and that is not taken in yet: checkStacks has the better words for it.
          if (t.stack && !below(t, store.list(p))) continue;
          // Nor is a change of the card below one while its steps run: checkStacks tells it when that passed.
          const u = below(t, store.list(p)), sha = u?.card.finished?.check?.sha;
          if (u && (!isThrough(u.card) || (sha && c.sha && (await hasBelow(c.cwd, { card: u.card.id, branch: u.branch, sha }, c.sha)) === false))) continue;
          const base = baseOf(t, c)!, conflict = await conflictOf(c.cwd, base);
          if (conflict && internal.conflicted(p, t.id, base, `${conflictSays(base, conflict)} ${howToMerge(conflict)}`, conflict.files, { said: [headline(conflictSays(base, conflict))] })) wake(p, t.id);
        }
      }
    } finally { checkingConflicts = false; }
  }

  let checkingStacks: Promise<void> | undefined, stacksAgain = false;
  /**
   * t94: what changed under the cards that build on others: the one below passed again, or was merged. Asked after the
   * steps before review and Done of any card, and with the pull request poll. What cannot be told now is asked again.
   * One look at a time; news that comes meanwhile is looked at right after.
   */
  function checkStacks(): Promise<void> {
    if (checkingStacks) { stacksAgain = true; return checkingStacks; }
    checkingStacks = (async () => {
      do {
        stacksAgain = false;
        for (const p of projects()) for (const { id } of store.list(p)) await checkStack(p, id, deps.config().projects[p].path);
      } while (stacksAgain && !leaving);
    })().finally(() => { checkingStacks = undefined; });
    return checkingStacks;
  }
  /** t94: did this commit start from, or take in, the branch as GitHub wrote it anew, and did that go into the base? */
  const tookAnew = async (root: string, branch: string, base: string, cwd: string, commit: string): Promise<boolean> =>
    !!await contains(root, `refs/remotes/origin/${branch}`, `origin/${base}`) && !!await contains(cwd, `refs/remotes/origin/${branch}`, commit);
  async function checkStack(p: string, id: string, root: string): Promise<void> {
    let t = store.get(p, id)!;
    const c = t.finished?.check;
    // A card of a goal that was merged without a pull request has nobody to say so.
    if (stacks(p) && phaseOf(t) && isThrough(t) && c?.code && c.sha && c.base && !t.pr && !c.landed && store.goals(scopeOf(p)).some((g) => g.id === t.goal && g.state === "open")) {
      await fetchBranches(root, c.base);
      if (await contains(root, c.sha, `origin/${c.base}`)) internal.landed(p, id);
    }
    if (!t.stack || t.checksGoal || t.stage === "dropped") return;
    if (isMerged(t)) { internal.stackOver(p, id); return; } // it went in itself, so everything below it did
    const lower = store.get(p, t.stack.on), its = lower?.finished?.check;
    if (!lower) return;
    if (!t.stack.squash && isMerged(lower)) {
      const base = its?.base ?? t.stack.into ?? await defaultBranch(root);
      if (!base) return;
      await fetchBranches(root, base, its?.branch ?? t.stack.branch);
      const at = c?.sha ? [root, c.sha] : t.holder?.cwd ? [t.holder.cwd, "HEAD"] : undefined;
      const same = (!!its?.sha && await contains(root, its.sha, `origin/${base}`)) || (!!at && await tookAnew(root, its?.branch ?? t.stack.branch, base, at[0], at[1]));
      if (same) internal.stackMerged(p, id);
      else {
        const commit = lower.pr && await mergeCommit(lower.pr.url);
        // The commits are not there as they were, or not known: only the merge commit says how it went in.
        if (!commit || (await contains(root, commit, `origin/${base}`)) !== true) return;
        const tip = await mergedTip(root, lower, its?.branch ?? t.stack.branch);
        if (!tip) return;
        if (await contains(root, tip, `origin/${base}`)) internal.stackMerged(p, id); // merged as it was, after its last report
        else internal.stackMerged(p, id, commit, at && await hasWork(at[0], tip, commit, at[1]) ? undefined : tip);
      }
    }
    t = store.get(p, id)!;
    const mine = t.finished?.check;
    if (!t.stack || !mine?.sha || !mine.branch) return;
    if (t.stack.squash) {
      await fetchBranches(root, mine.branch);
      if (await contains(root, t.stack.squash, mine.sha)) { internal.stackOver(p, id); return; }
      // GitHub may have written the branch anew on top of it: the pull request is right then, and the local branch follows with the next report.
      if (await contains(root, t.stack.squash, `origin/${mine.branch}`)) return;
      if (internal.takesIn(p, id, `the card below it, ${lower.id} "${lower.title}", was merged as a new commit`, takeInSquash(t.stack.squash, t.stack.tip))) wake(p, id);
      return;
    }
    if (!isThrough(lower) || !its?.sha) return;
    const b = { card: lower.id, branch: its.branch ?? t.stack.branch, sha: its.sha };
    if ((await hasBelow(root, b, mine.sha)) === false && internal.takesIn(p, id, `${lower.id} "${lower.title}", which it builds on, has changed`, await takeInBelow(root, b))) wake(p, id);
  }
  /** t94: the last commit of a merged card as it went in: also what others put on its pull request after its last report. Undefined: not known now. */
  async function mergedTip(root: string, lower: PlannerTask, branch: string): Promise<string | undefined> {
    const sha = lower.finished?.check?.sha, host = deps.host();
    if (lower.pr && host?.prHead) {
      const head = await host.prHead(lower.pr.url).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined);
      // The branch may be deleted by now; GitHub keeps what the pull request had.
      if (head && !(await commitAt(root, head)) && lower.pr.number) await fetchBranches(root, `refs/pull/${lower.pr.number}/head`);
      return head && commitAt(root, head);
    }
    const remote = `refs/remotes/origin/${branch}`;
    return sha && !(await contains(root, sha, remote)) ? sha : commitAt(root, remote);
  }
  /**
   * t94: `t` is about to start on the branch of `lower`. A card of an earlier phase that is merged already, but not in that
   * branch, has to come in first: from the bottom of the stack, as only that one takes the base in, and it is sent for it
   * here. Returns why `t` waits; undefined: it need not.
   */
  async function lacksMerged(t: PlannerTask, lower: PlannerTask): Promise<string | undefined> {
    const { project: p, id } = t, tasks = store.list(p), root = deps.config().projects[p].path, sha = lower.finished?.check?.sha;
    if (!sha) return undefined;
    const lacks: PlannerTask[] = [];
    for (const m of tasks.filter((c) => c.goal === t.goal && !c.parent && !c.checksGoal && (phaseOf(c) ?? Infinity) < phaseOf(t)! && isMerged(c) && c.finished?.check?.code)) {
      const { base, branch } = m.finished!.check!;
      if (base) await fetchBranches(root, base);
      if (await contains(root, m.finished!.check!.sha!, sha) || (base && branch && await tookAnew(root, branch, base, root, sha))) continue;
      const commit = m.pr && await mergeCommit(m.pr.url);
      if (commit && (await contains(root, commit, sha)) === false) lacks.push(m);
    }
    if (!lacks.length) return undefined;
    const bottom = bottomOf(lower, tasks), base = bottom.finished?.check?.base;
    const what = `${id} "${t.title}" builds on it and needs ${lacks.map((m) => `${m.id} "${m.title}"`).join(", ")} too, which is merged into ${base} and not in this branch`;
    if (!base || !internal.takesIn(p, bottom.id, what, `Take the base in: git fetch origin && git merge origin/${base}. Solve the conflicts if there are any, and commit.`)) throw new Error(`${lower.id} has to take in ${base ?? "its base"} first, which has ${lacks.map((m) => m.id).join(", ")}; send ${bottom.id} back with that, then start this card again`);
    wake(p, bottom.id);
    return `${bottom.id} "${bottom.title}" takes in ${base} first, which has ${lacks.map((m) => `${m.id} "${m.title}"`).join(", ")}`;
  }
  /**
   * The same for a card on its way to its session. One that has a branch already goes on meanwhile: it may have that work
   * itself, but its pull request shows only its own changes once the branch below has it too.
   */
  async function fillsBelow(t: PlannerTask): Promise<string | undefined> {
    const lower = t.stack && !t.checksGoal ? below(t, store.list(t.project))?.card : undefined;
    if (!lower) return undefined;
    try { return await lacksMerged(t, lower); } catch (e) {
      if (!t.holder) throw e;
      deps.log(`planner: ${t.project}/${t.id}: ${(e as Error).message}`); // harmless: it is worked on already, and nothing is lost
      return undefined;
    }
  }
  /** The same for a session that is there already, or a crew started by hand: refused before anything is on the card. */
  async function mayStart(project: string, id: string, how: { take: "captain" | "crew" } | "crew", by: PlannerActor): Promise<void> {
    if (!stacks(project)) return;
    const lower = engine.startsFrom(project, id, how, by), t = store.get(project, id)!, why = lower && await lacksMerged(t, lower);
    if (why) throw new Error(`${id} "${t.title}" cannot start yet: ${why}. Try again after that`);
  }

  /** t57: what the project itself says runs on this machine. */
  function runningOf(project: string, root: string): Promise<string | undefined> {
    let command: string | undefined;
    try { command = loadWorkflow(deps.docsRoot, project)?.running; } catch { /* harmless: said on the board */ }
    if (!command) return Promise.resolve(undefined);
    return new Promise((done) => {
      execFile("/bin/sh", ["-c", command], { cwd: root, timeout: 20_000 }, (err, out) => {
        if (err) deps.log(`planner: 'running' of ${project}: ${err.message.split("\n")[0]}`);
        done((!err && out.trim().split("\n").at(-1)?.trim()) || undefined);
      });
    });
  }
  const mergeCommits = new Map<string, string>();
  async function mergeCommit(url: string): Promise<string | undefined> {
    const known = mergeCommits.get(url) ?? await deps.host()?.mergeCommit?.(url).catch(() => /* harmless: not known now; it is asked again at the next look */ undefined);
    if (known) mergeCommits.set(url, known);
    return known;
  }
  /** One look at a time; a Done that goes through meanwhile is looked up right after. */
  let looking: Promise<void> | undefined, lookAgain = false;
  /** t57: where the work of the open goals of the run is: merged, in a build, running here. Never decides anything. */
  function lookWhere(): Promise<void> {
    if (looking) { lookAgain = true; return looking; }
    looking = (async () => {
      do { lookAgain = false; await lookOnce(); } while (lookAgain && !leaving);
    })().finally(() => { looking = undefined; });
    return looking;
  }
  async function lookOnce(): Promise<void> {
    for (const scope of new Set(projects().map(scopeOf))) {
      const names = projects().filter((p) => scopeOf(p) === scope);
      const ids = store.goals(scope).filter((g) => g.state === "open" && g.run?.goAt).map((g) => g.id);
      const cards = names.flatMap((p) => store.list(p)).filter((t) => t.goal && ids.includes(t.goal) && t.stage === "done" && t.finished?.check?.code);
      const found: WhereCard[] = [];
      for (const p of new Set(cards.map((t) => t.project))) {
        const root = deps.config().projects[p].path, here = deps.host()?.builds?.(root);
        const running = (await runningOf(p, root)) ?? here?.running;
        found.push(...await whereCards({ root, cards: cards.filter((t) => t.project === p), mergeCommit, ...(here?.installed ? { installed: here.installed } : {}), ...(running ? { running } : {}) }));
      }
      for (const id of ids) {
        const its = found.filter((c) => cards.some((t) => t.goal === id && t.project === c.project && t.id === c.id));
        if (its.length && internal.whereIs(its[0].project, id, { at: deps.now(), rows: whereRows(its, its[0].project) })) auto.rewrite(its[0].project);
      }
    }
  }

  function board(only?: string[]): PlannerBoard {
    const names = only?.length ? only.map(need) : projects();
    const list = names.map((name) => ({ name, scope: scopeOf(name), commander: deps.activity(`captain:${name}`), ...workflowOf(name), ...(store.meta(name).mode ? { mode: store.meta(name).mode } : {}) }));
    const scopes = [...new Set(list.map((p) => p.scope))];
    // A goal counts the tasks of its whole group, also when one project of it is asked for.
    const all = [...new Set([...names, ...projects().filter((p) => scopes.includes(scopeOf(p)))])];
    const runs = auto.runs(scopes);
    const b = buildBoard({
      now: deps.now(), projects: all.map((name) => list.find((p) => p.name === name) ?? { name, scope: scopeOf(name) }),
      tasks: all.flatMap((p) => store.list(p)), goals: scopes.flatMap((s) => store.goals(s)), factsOf, loose: names.flatMap(loose), isWorktree: isLinkedWorktree, stacks,
    });
    const patrols = patrol.view(names);
    return { ...b, goals: b.goals.map((g) => auto.waitsUntil(g)), ...(runs.length ? { runs } : {}), ...(patrols ? { patrol: patrols } : {}), ...(patrolOn(deps.config()) ? {} : { patrolOff: true as const }), projects: b.projects.filter((p) => names.includes(p.name)), tasks: b.tasks.filter((t) => names.includes(t.project)) };
  }

  function writeLog(project: string, day: Day): string {
    const [y, m, d] = day.split("-").map(Number);
    const since = new Date(y, m - 1, d).getTime();
    const until = new Date(y, m - 1, d + 1).getTime();
    return writeDailyLog(deps.docsRoot, project, day, store.events(project, { since, until }), store.list(project));
  }

  function daily(now: number): void {
    const today = dayOf(now);
    const d = new Date(now);
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const times = deps.config().defaults.planner;
    for (const p of projects()) {
      internal.roll(p, today);
      const meta = store.meta(p);
      // A day that is over is written once more, whole: work after the evening run, or a machine that slept through it.
      if (meta.closedUpTo !== today) {
        for (let x = meta.closedUpTo ?? today; x < today; x = addDays(x, 1)) writeLog(p, x);
        store.patchMeta(p, { closedUpTo: today });
      }
      if (hm >= (times?.eveningAt ?? DEFAULT_TIMES.evening) && meta.lastEvening !== today) { writeLog(p, today); store.patchMeta(p, { lastEvening: today }); }
      if (hm >= (times?.morningAt ?? DEFAULT_TIMES.morning) && meta.lastMorning !== today) {
        store.patchMeta(p, { lastMorning: today, lastMorningAt: now });
        // The day the project was switched on has had its morning.
        const ran = auto.morning(p), healed = healer.morning(p, meta.lastMorningAt ?? now - 86_400_000);
        if (meta.lastMorning) deps.morning(p, `Good morning.\n\n${ran ? `${ran}\n\n` : ""}${healed ? `${healed}\n\n` : ""}${statusText(board([p]))}`);
      }
    }
  }

  const heldBy = (project: string, o: { task?: string; crewTaskId?: string }) =>
    (o.task ? store.get(project, o.task) : store.list(project).find((x) => x.holder?.crewTaskId === o.crewTaskId));

  /** A prompt reached a session that holds a task. */
  function prompted(project: unknown, o: { task?: string; crewTaskId?: string; text: string; at?: number }): void {
    if (typeof project !== "string" || !enabled(project)) return;
    const t = heldBy(project, o);
    if (!t) return;
    if (t.setup) internal.stepOk(project, t.id, "pickup");
    internal.turnStarted(project, t.id, o.at ?? deps.now());
    if (o.text.trim() && !isRelayedPrompt(o.text) && !t.ownPrompts?.includes(o.text.trim())) typed(t, o.text, o.at);
  }
  function typed(t: PlannerTask, text: string, at?: number): void {
    internal.operatorTyped(t.project, t.id, text, at);
    const now = store.get(t.project, t.id)!;
    // A crew that signalled done has a closed record, which takes no question and no second report (#1318).
    const rec = moreWork(now) && now.holder?.crewTaskId ? deps.crew(t.project, now.holder.crewTaskId) : undefined;
    if (rec && TERMINAL_STATES.has(rec.state)) deps.reopenCrew?.(t.project, rec.id);
  }
  /** A person picked or typed an answer in the session's question dialog. */
  function answered(project: string, o: { task?: string; crewTaskId?: string; text: string; at: number }): void {
    const t = enabled(project) ? heldBy(project, o) : undefined;
    if (t && !internal.takeCarried(project, t.id, o.at)) typed(t, o.text, o.at);
  }
  /** A session set a wakeup or a loop with this prompt. */
  function scheduled(project: string, o: { task?: string; crewTaskId?: string; text: string }): void {
    const t = enabled(project) ? heldBy(project, o) : undefined;
    if (t) internal.scheduled(project, t.id, o.text);
  }
  function stopped(project: string, o: { task?: string; crewTaskId?: string; waits: boolean; at: number }): void {
    const t = enabled(project) ? heldBy(project, o) : undefined;
    if (t) internal.turnReported(project, t.id, o.at, o.waits);
  }
  function made(project: string, o: { task?: string; crewTaskId?: string; links: { url: string; at: number }[] }): void {
    const t = enabled(project) ? heldBy(project, o) : undefined;
    if (t) internal.made(project, t.id, o.links);
  }
  function carried(project: string, o: { task?: string; crewTaskId?: string; at: number }): void {
    const t = enabled(project) ? heldBy(project, o) : undefined;
    if (t) internal.answerCarried(project, t.id, o.at);
  }

  function captainSent(project: string, o: { crewTaskId?: string; crew?: string }, text: string, by: unknown, sentAt?: number): void {
    const named = () => store.list(project).filter((t) => t.holder?.role === "crew" && [t.holder.name, t.holder.crewTaskId].includes(o.crew)).sort((a, b) => b.holder!.startedAt - a.holder!.startedAt)[0];
    const t = o.crewTaskId ? heldBy(project, { crewTaskId: o.crewTaskId }) : o.crew ? named() : undefined;
    if (!t?.parent) return;
    internal.captainSent(project, t.id, text, parseActor(by), sentAt);
    // Sent while the daemon was down: nobody reopened the crew's own record, and a finished one takes no report.
    const rec = t.holder?.crewTaskId ? deps.crew(project, t.holder.crewTaskId) : undefined;
    if (rec && sentAt !== undefined && TERMINAL_STATES.has(rec.state) && rec.lastHeartbeat < sentAt) deps.reopenCrew?.(project, rec.id);
  }

  function ended(project: string, o: { task?: string; crewTaskId?: string; text: string; at: number }): void {
    const t = enabled(project) ? heldBy(project, o) : undefined;
    // After /clear and /resume the session goes on.
    if (t && !["clear", "resume"].includes(o.text)) internal.sessionGone(project, t.id, o.at);
  }
  function closing(project: string, o: { task?: string; crewTaskId?: string; at: number }): void {
    if (!enabled(project)) return;
    const all = o.task || o.crewTaskId ? [heldBy(project, o)] : store.list(project).filter((t) => t.holder);
    for (const t of all) if (t) internal.closingByUs(project, t.id, o.at);
  }

  /** Apply what the hooks kept on disk, oldest first. Each entry is removed once it is applied. */
  function drain(): void {
    // What a captain sent its crew comes after the report the crew kept before it, and looking at that work takes seconds.
    const reportsWait = keptReportsWait(deps.stateRoot);
    const apply: Record<PlannerHookEntry["kind"], (e: never) => void> = {
      prompted: (e: PlannerHookEntry & { kind: "prompted" }) => prompted(e.project, e),
      answered: (e: PlannerHookEntry & { kind: "answered" }) => answered(e.project, e),
      scheduled: (e: PlannerHookEntry & { kind: "scheduled" }) => scheduled(e.project, e),
      stopped: (e: PlannerHookEntry & { kind: "stopped" }) => stopped(e.project, e),
      made: (e: PlannerHookEntry & { kind: "made" }) => made(e.project, e),
      carried: (e: PlannerHookEntry & { kind: "carried" }) => carried(e.project, e),
      sent: (e: PlannerHookEntry & { kind: "sent" }) => { if (enabled(e.project)) captainSent(e.project, e, e.text, e.by, e.at); },
      ended: (e: PlannerHookEntry & { kind: "ended" }) => ended(e.project, e),
      closing: (e: PlannerHookEntry & { kind: "closing" }) => closing(e.project, e),
    };
    for (const { file, entry } of readHookEntries(deps.stateRoot)) {
      if (entry.kind === "sent" && reportsWait) continue;
      // One that cannot be applied is dropped with a line in the log; it must not hold the ones behind it.
      try { apply[entry.kind](entry as never); } catch (e) { deps.log(`planner: a ${entry.kind} report of ${entry.project} was not applied: ${(e as Error).message}`); }
      rmSync(file, { force: true });
    }
  }

  /** The guide is there as soon as a project has task records; once per run of the daemon is enough to keep it current. */
  let guided = false;
  function guide(): void {
    if (guided || !projects().length) return;
    guided = true;
    try { writeReadme(deps.docsRoot); } catch (e) { deps.log(`planner: the README was not written: ${(e as Error).message}`); }
  }

  let dailyAt = 0;
  function tick(): void {
    const now = deps.now();
    drain();
    guide();
    for (const p of projects()) internal.syncScope(p);
    for (const p of projects()) for (const t of store.list(p)) { watchUnheard(t); watchAstray(t, now); watchEnded(store.get(p, t.id)!, now); watchSetup(t, now); watchResume(t); watchCompactFailed(t); watchStop(t); watchMore(store.get(p, t.id)!, now); watchSilent(store.get(p, t.id)!, now); watchSize(store.get(p, t.id)!, now); pump(store.get(p, t.id)!, now); watchClosing(store.get(p, t.id)!, now); drive(p, t.id, now); }
    stopSteps();
    // Before the notices: what they decide is not asked of the operator. A healer takes a free place before a goal's card.
    healer.tick();
    auto.tick();
    if (!patrolOn(deps.config())) for (const p of projects()) internal.patrolOff(p);
    patrol.tick();
    announce(now);
    // Not on the tab of the task done last: that one closes in a moment and takes the notice with it.
    for (const p of projects()) for (const { goal, task, followUps, live } of internal.goalsAllDone(p)) deps.toOperator(task.project, undefined, `Goal "${goal.text}" [${goal.id}]: all its tasks are done. Mark it reached?${live ? ` Live check: ${saysLive(live)}.` : ""}${followUps ? ` ${staysOpen(followUps, task.project)}.` : ""}`);
    for (const p of projects()) for (const { goal, phase, project } of internal.phasesReady(p)) {
      if (auto.startsItself(project, goal)) continue;
      const says = `Goal "${goal.text}" [${goal.id}]: phase ${phase.n} can start: ${phase.cards.filter((c) => c.startable).map((c) => `${c.project === project ? "" : `${c.project}/`}${c.id} "${c.title}"`).join(", ")}.`;
      deps.toOperator(project, undefined, `${says} Start it on the board, or tell the commander.`);
      forget(deps.toCommander(project, `${says} What comes before it is finished. Nothing starts by itself: the operator says when. After their word send goal.start with id ${goal.id}.`), `telling the commander about ${goal.id}`);
    }
    if (now - dailyAt >= 60_000) { dailyAt = now; daily(now); for (const p of projects()) askAboutDone(p); }
    if (now - prAt >= PR_EVERY_MS) { prAt = now; forget(checkPrs().then(() => checkStacks()).then(lookWhere), "checking pull requests"); forget(checkConflicts(), "looking for conflicts"); }
  }

  // ── requests ───────────────────────────────────────────────────────────────

  /** A session says who it is; what it says is checked against what runs, and the folder and socket come from there. */
  function runningIn(project: string, id: string): RunningSession {
    const s = (deps.host()?.sessions() ?? []).find((x) => x.sessionId === id);
    if (!s) throw new Error(`no running session ${id} was found`);
    const root = deps.config().projects[project].path;
    if (s.cwd !== root && !s.cwd.startsWith(`${root}/`)) throw new Error(`that session runs in ${s.cwd}, outside ${project}`);
    return s;
  }
  function act(project: unknown, action: unknown, by: unknown, check?: PlannerCheck): PlannerReply {
    const p = need(project);
    internal.syncScope(p);
    drain(); // what was typed before this request must count in it
    let a = parseAction(action);
    // Known at once, so refused at once. A start records its failed step instead: the task is saved first.
    if (["task.resume", "task.close-session", "task.pick"].includes(a.type) && !deps.host()) throw new Error("the daemon has no way to reach sessions");
    if (a.type === "session.take") {
      const s = runningIn(p, a.sessionId);
      a = { ...a, cwd: s.cwd, ...(s.socket ? { socket: s.socket } : {}) };
    }
    if (a.type === "task.pick" && picking.has(key(p, a.id))) throw new Error(`a pick for ${a.id} is on its way`);
    return take(p, a, parseActor(by), check);
  }
  /** Apply it and carry out what follows. */
  function take(p: string, a: PlannerAction, by: PlannerActor, check?: PlannerCheck): PlannerReply {
    const { effects, ...reply } = engine.apply(p, a, by, check);
    for (const e of effects) carryOut(e);
    stopSteps();
    if ("id" in a && a.id) drive(p, a.id, deps.now());
    return reply;
  }

  /** The door as the outside uses it: finished work is looked at before the report counts. */
  async function door(project: unknown, action: unknown, by: unknown): Promise<PlannerReply> {
    const a = parseAction(action);
    if (a.type === "session.take" && a.id) { const p = need(project); drain(); runningIn(p, a.sessionId); await mayStart(p, a.id, { take: a.as }, parseActor(by)); }
    if (a.type !== "report.finished") return act(project, action, by);
    const p = need(project);
    drain();
    engine.mayReport(p, a, parseActor(by));
    return act(project, action, by, await gate(store.get(p, a.id)!, a));
  }
  /** A crew is about to signal that it is done. False: this crew holds no task here, the old gate counts. */
  async function checkCrew(project: unknown, crewTaskId: string, claim: PlannerClaim): Promise<{ checked: boolean }> {
    if (typeof project !== "string" || !enabled(project)) return { checked: false };
    drain();
    const t = store.list(project).find((x) => x.holder?.crewTaskId === crewTaskId);
    if (!t || hasEnded(t) || (t.finishing && !t.more && t.finishing.steps.every((s) => s.state !== "failed"))) return { checked: !!t };
    internal.checked(t.project, t.id, await gate(t, claim));
    return { checked: true };
  }
  /**
   * The same look at a done or review that was kept while the daemon was down. Its crew was told not to signal again and
   * has ended its turn, so what is missing goes to its session as a message, unless it signalled `again` after this: then
   * that one decides.
   */
  async function checkKept(r: KeptReport, again = false): Promise<void> {
    // A crew whose own record has ended: its signal is refused for that, and the captain gets the text.
    const rec = deps.crew(r.project, r.taskId);
    if (rec && TERMINAL_STATES.has(rec.state)) return;
    const { liveCheck, noLiveCheck, liveResult, prText, worktree, leftWork } = r;
    try { await checkCrew(r.project, r.taskId, { liveCheck, noLiveCheck, liveResult, prText, worktree, leftWork }); }
    catch (e) {
      const t = heldBy(r.project, { crewTaskId: r.taskId });
      if (t && !again) {
        const missing = e instanceof NotFinished ? e.missing.map((m) => `- ${m}`).join("\n") : (e as Error).message;
        internal.post(t.project, t.id, "redo", "daemon", `You signalled ${r.signal} for ${t.id} while the daemon was down. The local gate has looked at the work now, and the signal does not count yet:\n${missing}\n\nSolve this in your worktree, then signal again.`, { opens: true });
      }
      throw e;
    }
  }

  /** t35: the pull requests whose state the daemon follows itself (merged, closed, in conflict). */
  function quietPrs(project: string): string[] {
    if (!enabled(project) || store.meta(project).mode?.is !== "automatic") return [];
    return store.list(project).flatMap((t) => (t.pr && inRun(t) ? [t.pr.url] : []));
  }

  return {
    enabled, act, door, checkCrew, checkKept, board, tick, checkPrs, checkConflicts, checkStacks, lookWhere, writeLog, quietPrs,
    events: (project: unknown, q: EventQuery = {}): PlannerEvent[] => store.events(need(project), q),
    /** t35: what the Settings tab shows of a project besides the board. */
    async settings(project: unknown): Promise<PlannerSettingsView> {
      const p = need(project), power = await deps.power?.read();
      return { settings: plannerSettings(deps.config()), mac: !!deps.power?.can, ...(power ? { power } : {}), file: workflowView(deps.docsRoot, p) };
    },
    /** For the Report view: the runs of a goal scope, or the one that began at `at`. */
    runReport(scope: string, at?: number): PlannerRunHistory | PlannerRunReport | { run: null } {
      const known = projects().some((p) => scopeOf(p) === scope);
      if (at === undefined) return known ? auto.reportsOf(scope) : { last: null, runs: [] };
      return (known ? auto.reportOf(scope, at) : undefined) ?? { run: null };
    },
    checkWorkflow: (project: unknown, text: string) => { need(project); return { message: checkWorkflowText(text) }; },
    task: (project: unknown, id: string): PlannerTask | undefined => store.get(need(project), id),
    /** What the board asks about the tab of one task: the options of its open dialog, or to bring it to the front. */
    async tab(project: unknown, id: string, what: "options" | "show"): Promise<{ options: string[] }> {
      const t = store.get(need(project), id);
      if (!t?.holder) throw new Error(`${id} has no session`);
      const host = deps.host();
      if (!host) throw new Error("the daemon has no way to reach sessions");
      if (what === "options") return { options: t.holder.crewTaskId ? await host.options(t.project, id) : [] };
      await host.showTab(t.project, id);
      return { options: [] };
    },
    /** The brief of a session that is about to be opened. */
    brief(project: unknown, id: string): { task: PlannerTask; brief: string; base?: string } {
      const t = store.get(need(project), id);
      if (!t) throw new Error(`no task '${id}' in ${String(project)}`);
      const tells = engine.tells(t);
      const parent = parentOf(t);
      // The same facts as `checkWork`, so that the brief asks for what the gate will.
      let prText = !t.checksGoal;
      try { const w = loadWorkflow(deps.docsRoot, t.project); prText &&= !!w?.pre?.length || !!w?.steps.length; } catch { /* harmless: the gate wants the text then too */ }
      const alone = (t.setup?.as ?? t.holder?.role) !== "captain" && !(parent && !hasEnded(parent));
      const base = below(t, store.list(t.project))?.branch, stack = engine.stackLines(t);
      return { task: t, ...(base ? { base } : {}), brief: taskBrief(t, { ...(stack.length ? { stack } : {}), ...(alone ? { alone: { prText } } : {}), local: engine.localOnly(t), ...(tells ? { tells } : {}), ...(parent ? { parent } : {}), related: engine.relatedLines(t) }) };
    },
    async crewStarting(o: { project: string; task?: string; parent?: string; title: string; text: string; step?: string; by: unknown; internal?: boolean }): Promise<PlannerTask> {
      const project = need(o.project), by = parseActor(o.by);
      if (o.task && !o.internal && stacks(project)) await mayStart(project, o.task, "crew", by);
      return internal.crewStarting({ ...o, project, by });
    },
    /** A crew that could not be spawned: its step says why. */
    startFailed: (project: string, id: string, reason: string) => internal.stepFailed(need(project), id, "start", reason, { quiet: true }),
    startOk: (project: string, id: string) => internal.stepOk(need(project), id, "start"),
    holder: (project: string, id: string, h: Omit<PlannerHolder, "startedBy" | "startedAt">, inPlace = false) => {
      const t = store.get(need(project), id);
      return internal.holder(project, id, { ...h, startedBy: t?.holder?.startedBy ?? { role: "daemon", via: "daemon" }, startedAt: deps.now() }, inPlace);
    },
    captainSent: (project: string, crewTaskId: string, text: string, by: unknown, sentAt?: number) => captainSent(need(project), { crewTaskId }, text, by, sentAt),
    prompted, answered, scheduled, stopped, carried,
    /** Takes in what the hooks wrote. With a session: what it has to hear about the words that just reached it. */
    drain(project?: string, o: { task?: string; crewTaskId?: string } = {}): string | undefined {
      drain();
      const t = project && enabled(project) ? heldBy(project, o) : undefined;
      return t && internal.moreTold(t.project, t.id);
    },
    /** What a session is told when it starts, resumes or was compacted. */
    remind(project: unknown, o: { task?: string; crewTaskId?: string }): string | undefined {
      if (typeof project !== "string" || !enabled(project)) return undefined;
      const t = o.task ? store.get(project, o.task) : store.list(project).find((x) => x.holder?.crewTaskId === o.crewTaskId);
      if (!t || hasEnded(t)) return undefined;
      const tells = engine.tells(t);
      return [`You hold task ${t.id} "${t.title}" of ${project} (${t.stage}). The task record is the truth: 'squadrant task show ${t.id} --project ${project}'.`, ...(tells ? [tells] : []), ...engine.stackLines(t), ...engine.relatedLines(t), ...planLines(t), ...(moreWork(t) ? [moreSays(t), `The operator wrote: ${t.more!.words}`] : [])].join("\n");
    },
    onCrewEvent(rec: TaskRecord, ev: ControlEvent, at?: number): void {
      if (!enabled(rec.project)) return;
      const t = ev.type === "task.reopened" ? heldBy(rec.project, { crewTaskId: rec.id }) : undefined;
      // Only a resume: a message sent to a crew reopens its record too, the stop message of this card included.
      if (t && resuming.delete(key(rec.project, t.id))) internal.resumed(rec.project, t.id);
      internal.crewEvent(rec, ev, at);
      if (ev.type === "task.turn.failed") { const held = heldBy(rec.project, { crewTaskId: rec.id }); if (held) auto.turnFailed(held, ev.error); }
    },
    /** t35: a turn in this pane died on an API error. A crew's comes through its own events too. */
    turnFailed(paneKey: string, error: string): void {
      const m = /^task:(.+)\/([^/]+)$/.exec(paneKey);
      const t = m && enabled(m[1]) ? store.get(m[1], m[2]) : undefined;
      if (t) { internal.turnFailed(t.project, t.id); auto.turnFailed(t, error); }
    },
    resumeWait,
    /**
     * A crew notice in a project that runs the commander never goes to the commander's pane: a captain's crew
     * reports to that captain, and any other crew shows in the records. True ⇒ taken care of here.
     */
    routeNotice(a: { project: string; message: string; record: TaskRecord; event: ControlEvent }): boolean {
      if (!enabled(a.project)) return false;
      const t = store.list(a.project).find((x) => x.holder?.crewTaskId === a.record.id);
      if (!t) return false;
      // Its task is over and its session is being closed: only a report is news, and only for its captain.
      if (hasEnded(t) && !["task.done", "task.review", "task.failed"].includes(a.event.type)) return true;
      const its = parentOf(t);
      const parent = its && !hasEnded(its) ? its : undefined;
      if (!captainPaneAllows(deps.crewTier(a.project), a.event)) return true;
      const reported = ["task.blocked", "task.done", "task.review", "task.failed"].includes(a.event.type);
      // t86: it ended its turn because squadrant asked for that, and is told to go on in a moment.
      if (!reported && t.trim?.asked) return true;
      if (parent) {
        if (a.event.type === "task.turn.completed" || a.event.type === "task.turn.failed") internal.turnTold(a.project, t.id);
        const asks = a.event.type === "task.blocked" && !a.event.permission;
        const how = asks ? `\n\nAnswer it with crew_send if you can. If it is the operator's decision, or you are not sure, pass it up: planner_do with action {"type":"report.pass-up","id":"${t.id}","note":"what you would choose"}, and ask the operator in your tab.` : "";
        internal.post(a.project, parent.id, asks ? "crew-question" : "crew-report", `crew:${a.record.name ?? a.record.id.slice(0, 8)}`, `${t.id}${t.step ? ` (step ${t.step})` : ""}: ${a.message}${how}`);
      } else if (!reported) deps.toOperator(a.project, t.id, `"${t.title}" [${t.id}] ${a.message}`); // the reported ones are announced from the records
      return true;
    },
    intoRoleDone(project: string, id: string, error?: string): void {
      if (error) internal.stepFailed(project, id, "start", error); else internal.stepOk(project, id, "pickup");
    },
    /** The daemon goes: nothing it runs for a task may go on without it. */
    stop(): void { leaving = true; for (const s of steps.values()) s.stop.abort(); auto.stop(); },
    /** What a healer, a captain or the operator asks of the healing. */
    heal: {
      cause: (project: unknown, by: unknown, a: Parameters<typeof healer.cause>[2]) => healer.cause(need(project), parseActor(by), a),
      same: (project: unknown, by: unknown, a: Parameters<typeof healer.same>[2]) => healer.same(sourceProject() ?? need(project), parseActor(by), a),
      next: (by: unknown, fault: string) => healer.healNext(parseActor(by), fault),
      tell: (project: unknown, by: unknown, text: string) => healer.tell(need(project), parseActor(by), text),
    },
    /** What Patrol's run reads here, and hands back to be checked and repaired. */
    patrolFacts: () => patrol.facts(),
    /** Cards with a step before review or of Done that runs now: a restart of the daemon would cut it off. */
    runningSteps: (): string[] => [...steps.keys()],
    patrolFindings: (reported: Parameters<typeof patrol.found>[0], looked?: Parameters<typeof patrol.found>[1]) => patrol.found(reported, looked),
    boot(): void {
      for (const p of projects()) {
        // A daemon that was killed could not end its commands; they must not go on beside a card that says they stopped.
        for (const t of store.list(p)) for (const s of t.finishing?.steps ?? []) if (s.proc && endLeftover(s.proc)) deps.log(`planner: ended a command left from before: ${p}/${t.id} ${s.name}`);
        internal.syncScope(p);
        internal.recover(p);
        for (const t of store.list(p)) if (t.holder?.role === "session") deps.bind(taskPaneKey(p, t.id), p, t.holder);
      }
      drain();
      // What waits now is old news; a report kept while the daemon was down is applied after this and is told.
      announce(deps.now());
    },
  };
}

export type Planner = ReturnType<typeof createPlanner>;

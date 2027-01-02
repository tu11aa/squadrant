// #1298: the planner wired to the daemon's own parts.
import { statSync } from "node:fs";
import { reportFault, DEFAULT_CONFIG_PATH, loadProjectOverride, patrolReports, plannerRoot, resolveCaptainCrewTier, resolveContextBudget, resolveVerifyGate, saveConfig, type PaneRef, type SquadrantConfig } from "@squadrant/shared";
import { contextTokens, readClaudeContext } from "../context-meter.js";
import { loadConfigOrLastGood } from "../daemon-config.js";
import type { DaemonSurfaceDriver } from "../interfaces.js";
import { appendCaptainMessage, readCursor } from "../mailbox.js";
import { createPower } from "../planner/power.js";
import { createPlanner, ROLL_FROM_TOKENS, taskPaneKey, type Planner } from "../planner/runtime.js";
import { sideSocketPath } from "../session-delivery.js";
import { leaveOpenCaptain, openCaptainName, openCaptainPaneKey } from "../side-session.js";
import { COMMANDER_COMPACT_FOCUS } from "./captain-compact.js";
import { createCaptainHold } from "./captain-hold.js";
import { createCaptainRestart } from "./captain-restart.js";
import type { DaemonContext } from "./context.js";

/** The planner asks for the config many times a second; read it again only when the file changed. */
function configByMtime(): () => SquadrantConfig {
  let seen: { mark: string; cfg: SquadrantConfig } | undefined;
  return () => {
    let mark = "";
    try { const s = statSync(DEFAULT_CONFIG_PATH); mark = `${s.mtimeMs}:${s.size}:${s.ino}`; } catch { /* harmless: no file: the defaults */ }
    if (seen?.mark !== mark) seen = { mark, cfg: loadConfigOrLastGood() };
    return seen.cfg;
  };
}

/** A commander that is not idle by then gets the message as it is. */
const COMPACT_FIRST_MS = 2 * 60_000;

/**
 * t35: a message that wakes the commander. Every call sends its whole context again, so a large one is compacted
 * first, and the message follows. Without a compact it goes at once: at work, small, not Claude, no way to compact.
 */
export function wakeCommander(ctx: Pick<DaemonContext, "opts" | "activity" | "requestCaptainCompact" | "log">, project: string, send: () => Promise<unknown>): Promise<unknown> {
  const activity = ctx.activity.get(`captain:${project}`)?.activity;
  const file = activity === "idle" || activity === "unknown" ? ctx.opts.captainTranscript?.(project) : undefined;
  const tokens = file ? contextTokens(readClaudeContext(file)) : null;
  if (!ctx.requestCaptainCompact || tokens === null || tokens < ROLL_FROM_TOKENS) return send();
  ctx.log(`planner: the commander of ${project} is at ${Math.round(tokens / 1000)}k; compacted before it is woken`);
  return new Promise((ok, no) => { ctx.requestCaptainCompact!(project, COMMANDER_COMPACT_FOCUS, { after: () => send().then(ok, no), timeoutMs: COMPACT_FIRST_MS }); });
}

/** t65: what became of it is in the log, so that "was I told?" can be answered later. */
export function noticeOperator(ctx: Pick<DaemonContext, "log" | "plannerHost" | "telegramBridge">, project: string, task: string | undefined, text: string): void {
  const what = `planner: notice for ${project}${task ? `/${task}` : ""}`;
  const sent = ctx.plannerHost ? ctx.plannerHost.notice(project, task, text) : Promise.reject(new Error("the daemon has no way to reach cmux"));
  void sent.then(() => ctx.log(`${what} given to cmux: ${text.replace(/\s+/g, " ").slice(0, 300)}`), (e: Error) => ctx.log(`${what} failed: ${e.message}`));
  ctx.telegramBridge?.pushRaw(project, text);
}

export function createDaemonPlanner(ctx: DaemonContext): Planner {
  const { stateRoot, log } = ctx;
  const toCommander = (project: string, text: string, from?: string) => appendCaptainMessage({ stateRoot, project, text, source: "daemon", ...(from ? { from } : {}) });
  return createPlanner({
    stateRoot, log, toCommander,
    wakeCommander: (project, text, from) => wakeCommander(ctx, project, () => toCommander(project, text, from)),
    docsRoot: plannerRoot(),
    patrolReports: patrolReports(),
    config: configByMtime(),
    now: () => Date.now(),
    power: createPower(),
    saveConfig: (config) => { saveConfig(config); },
    // One that is being compacted has not failed to look.
    commanderTook: async (project, seq) => ctx.captainHoldReason?.(project) === "compact" || ((await readCursor({ stateRoot, project, subscriber: "captain" }))?.lastAckedSeq ?? 0) >= seq,
    crew: (project, id) => ctx.store.get(project, id),
    reopenCrew: (project, id) => { void ctx.d.handle({ kind: "event", project, event: { type: "task.reopened", id, awaitingInput: true } }).catch((e: Error) => log(`planner: the record of crew ${id} was not reopened: ${e.message}`)); },
    activity: (key) => ctx.activity.get(key),
    // The session's own status file does the rest once the pane is bound to its id.
    bind: (paneKey, project, h) => {
      if (h.sessionId) ctx.activity.applyHook({ kind: "hook", at: Date.now(), paneKey, agent: h.agent, project, role: paneKey.startsWith("crew:") ? "crew" : "task", event: "SessionStart", source: "resume", sessionId: h.sessionId });
    },
    host: () => ctx.plannerHost,
    plugin: () => ctx.plugin,
    compactCrew: async (project, crewTaskId, keep) => (ctx.compactCrewNow ? ctx.compactCrewNow(project, crewTaskId, keep) : "the daemon has no way to compact a crew"),
    budget: (project) => resolveContextBudget(loadConfigOrLastGood().defaults.contextBudget, loadProjectOverride(project)),
    intoRole: (project, task) => ctx.plannerIntoRole?.(project, task),
    toOperator: (project, task, text) => noticeOperator(ctx, project, task, text),
    morning: (project, text) => {
      ctx.telegramBridge?.pushRaw(project, text);
      // `unknown` is a commander the daemon has not heard from since its own start. None at all: nobody to tell it.
      const a = ctx.activity.get(`captain:${project}`)?.activity;
      if (a && a !== "ended" && a !== "gone") void toCommander(project, `Morning. Tell the operator this in short, with what waits first:\n\n${text}`).catch((error) => reportFault({ area: "messages", what: "the morning report did not reach the commander", error, project, first: true }));
    },
    crewTier: (project) => resolveCaptainCrewTier(loadProjectOverride(project)),
    verifyGate: (project) => resolveVerifyGate(loadConfigOrLastGood().defaults.verifyGate, loadProjectOverride(project)),
  });
}

/** #1317: an ordinary session that becomes a captain without a task. */
export interface SessionJoin {
  project: string;
  name: string;
  sessionId: string;
  cwd: string;
  /** The tab it runs in, and stays in. */
  pane: { workspaceId: string; surfaceId: string };
  /** Where it listens now. */
  socket?: string;
}

/**
 * Restart the operator's own session, in its own tab and with its own conversation, into the role of the task it
 * took, or into a captain without one (#1317). The captain restart does the work; its key is `<project>/<task>`
 * here, or the pane key of the captain it becomes. Nothing here asks if the project runs the commander.
 */
export function createRoleRestart(ctx: DaemonContext, cmux: DaemonSurfaceDriver, notify: (project: string, text: string) => Promise<void> = async () => {}) {
  const split = (key: string): [string, string] => { const i = key.lastIndexOf("/"); return [key.slice(0, i), key.slice(i + 1)]; };
  const joins = new Map<string, SessionJoin>();
  const restart = createCaptainRestart({
    cmux, log: ctx.log, hold: createCaptainHold(), keepsSession: true,
    resolveSurface: async (key) => {
      const j = joins.get(key);
      if (j) return j.pane as PaneRef;
      // Dropped or finished while the restart waited: its session is left alone.
      const t = ctx.planner!.task(...split(key));
      return (t?.setup && (t.holder?.pane as PaneRef | undefined)) || null;
    },
    activity: (key) => ctx.activity.get(joins.has(key) ? key : taskPaneKey(...split(key))),
    agentFor: () => "claude",
    signal: (pid) => { process.kill(pid, "SIGTERM"); },
    channelExpected: () => true,
    host: () => {
      const base = ctx.captainRestartHost;
      const planner = ctx.plannerHost;
      return base && planner && {
        ...base,
        retitle: undefined, // its tab is not the slot's
        launchLine: (key) => { const j = joins.get(key); return j ? planner.joinLaunchLine(j) : planner.roleLaunchLine(...split(key)); },
        launchFresh: async () => { throw new Error("the session is not tracked, so it cannot be restarted in place"); },
        // Before the restart the session listens where it always did; after it, on the socket of its role.
        captainSocket: (key) => {
          const j = joins.get(key);
          if (j) return restart.state(key)?.phase === "relaunching" ? sideSocketPath(j.project, j.name) : j.socket;
          const [project, task] = split(key);
          const held = ctx.planner!.task(project, task)?.holder;
          return restart.state(key)?.phase === "relaunching" ? planner.roleSocket(project, task) : held?.socket;
        },
      };
    },
    notify: async (key, text) => {
      const why = restart.state(key)?.error ?? `the session never went idle (${/last: ([^)]*)\)/.exec(text)?.[1] ?? "busy"}), so it was not restarted`;
      const j = joins.get(key);
      if (!j) { ctx.planner!.intoRoleDone(...split(key), why); return; }
      // Nothing was lost: the conversation is Claude's own, whether or not the old process is still there.
      await notify(j.project, `Session "${j.name}" did not become a captain of ${j.project}: ${why}. Its conversation is kept: if the session has ended, reopen it with 'claude --resume ${j.sessionId}' in ${j.cwd}, then join again.`);
    },
  });
  ctx.plannerIntoRole = (project, task) => {
    try { restart.request(`${project}/${task}`); } catch (e) { ctx.planner!.intoRoleDone(project, task, (e as Error).message); }
  };
  ctx.joinSession = (project, o) => {
    const root = loadConfigOrLastGood().projects[project]?.path;
    if (!root) throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);
    const s = ctx.plannerHost?.sessions().find((x) => x.sessionId === o.sessionId);
    if (!s) throw new Error(`no running session ${o.sessionId} was found`);
    if (s.cwd !== root && !s.cwd.startsWith(`${root}/`)) throw new Error(`that session runs in ${s.cwd}, outside ${project}`);
    // What is over is forgotten here; what still runs keeps its name and its session.
    for (const [key, j] of joins) {
      const phase = restart.state(key)?.phase;
      if (!phase || phase === "failed") joins.delete(key);
      else if (j.sessionId === o.sessionId) return { name: j.name };
    }
    // It asks because it has no role. A record that says otherwise is of a join that came to nothing.
    const before = leaveOpenCaptain(ctx.stateRoot, project, s.sessionId);
    const name = openCaptainName(ctx.stateRoot, project, o.name ?? before);
    const key = openCaptainPaneKey(project, name);
    if (joins.has(key)) throw new Error(`another session is just becoming '${name}'; pick another name`);
    joins.set(key, { project, name, sessionId: s.sessionId, cwd: s.cwd, pane: o.pane, ...(s.socket ? { socket: s.socket } : {}) });
    // The session reports through no hook of ours yet; its own status file does, once the pane is bound to its id.
    ctx.activity.applyHook({ kind: "hook", at: Date.now(), paneKey: key, agent: s.agent, project, role: "task", event: "SessionStart", source: "resume", sessionId: s.sessionId });
    restart.request(key);
    return { name };
  };
  return restart;
}

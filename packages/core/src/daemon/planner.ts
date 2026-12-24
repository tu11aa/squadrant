// #1298: the planner wired to the daemon's own parts.
import { statSync } from "node:fs";
import { DEFAULT_CONFIG_PATH, loadProjectOverride, plannerRoot, resolveCaptainCrewTier, resolveVerifyGate, type PaneRef, type SquadrantConfig } from "@squadrant/shared";
import { loadConfigOrLastGood } from "../daemon-config.js";
import type { DaemonSurfaceDriver } from "../interfaces.js";
import { appendCaptainMessage } from "../mailbox.js";
import { createPlanner, taskPaneKey, type Planner } from "../planner/runtime.js";
import { createCaptainHold } from "./captain-hold.js";
import { createCaptainRestart } from "./captain-restart.js";
import type { DaemonContext } from "./context.js";

/** The planner asks for the config many times a second; read it again only when the file changed. */
function configByMtime(): () => SquadrantConfig {
  let seen: { mark: string; cfg: SquadrantConfig } | undefined;
  return () => {
    let mark = "";
    try { const s = statSync(DEFAULT_CONFIG_PATH); mark = `${s.mtimeMs}:${s.size}:${s.ino}`; } catch { /* no file: the defaults */ }
    if (seen?.mark !== mark) seen = { mark, cfg: loadConfigOrLastGood() };
    return seen.cfg;
  };
}

export function createDaemonPlanner(ctx: DaemonContext): Planner {
  const { stateRoot, log } = ctx;
  const toCommander = (project: string, text: string, from?: string) => appendCaptainMessage({ stateRoot, project, text, source: "daemon", ...(from ? { from } : {}) });
  return createPlanner({
    stateRoot, log, toCommander,
    docsRoot: plannerRoot(),
    config: configByMtime(),
    now: () => Date.now(),
    crew: (project, id) => ctx.store.get(project, id),
    activity: (key) => ctx.activity.get(key),
    // The session's own status file does the rest once the pane is bound to its id.
    bind: (paneKey, project, h) => {
      if (h.sessionId) ctx.activity.applyHook({ kind: "hook", at: Date.now(), paneKey, agent: h.agent, project, role: "task", event: "SessionStart", source: "resume", sessionId: h.sessionId });
    },
    host: () => ctx.plannerHost,
    plugin: () => ctx.plugin,
    intoRole: (project, task) => ctx.plannerIntoRole?.(project, task),
    toOperator: (project, task, text) => {
      void ctx.plannerHost?.notice(project, task, text).catch((e: Error) => log(`planner: notice for ${project}/${task} failed: ${e.message}`));
      ctx.telegramBridge?.pushRaw(project, text);
    },
    morning: (project, text) => {
      ctx.telegramBridge?.pushRaw(project, text);
      // `unknown` is a commander the daemon has not heard from since its own start. None at all: nobody to tell it.
      const a = ctx.activity.get(`captain:${project}`)?.activity;
      if (a && a !== "ended" && a !== "gone") void toCommander(project, `Morning. Tell the operator this in short, with what waits first:\n\n${text}`).catch(() => {});
    },
    crewTier: (project) => resolveCaptainCrewTier(loadProjectOverride(project)),
    verifyGate: (project) => resolveVerifyGate(loadConfigOrLastGood().defaults.verifyGate, loadProjectOverride(project)),
  });
}

/**
 * Restart the operator's own session, in its own tab and with its own conversation, into the role of the task it
 * took. The captain restart does the work; its key is `<project>/<task>` here.
 */
export function createRoleRestart(ctx: DaemonContext, cmux: DaemonSurfaceDriver) {
  const split = (key: string): [string, string] => { const i = key.lastIndexOf("/"); return [key.slice(0, i), key.slice(i + 1)]; };
  const restart = createCaptainRestart({
    cmux, log: ctx.log, hold: createCaptainHold(), keepsSession: true,
    resolveSurface: async (key) => (ctx.planner!.task(...split(key))?.holder?.pane as PaneRef | undefined) ?? null,
    activity: (key) => ctx.activity.get(taskPaneKey(...split(key))),
    agentFor: () => "claude",
    signal: (pid) => { process.kill(pid, "SIGTERM"); },
    channelExpected: () => true,
    host: () => {
      const base = ctx.captainRestartHost;
      const planner = ctx.plannerHost;
      return base && planner && {
        ...base,
        retitle: undefined, // its tab is not the slot's
        launchLine: (key) => planner.roleLaunchLine(...split(key)),
        launchFresh: async () => { throw new Error("the session is not tracked, so it cannot be restarted in place"); },
        // Before the restart the session listens where it always did; after it, on the socket of its role.
        captainSocket: (key) => {
          const [project, task] = split(key);
          const held = ctx.planner!.task(project, task)?.holder;
          return restart.state(key)?.phase === "relaunching" ? planner.roleSocket(project, task) : held?.socket;
        },
      };
    },
    notify: async (key, text) => {
      ctx.planner!.intoRoleDone(...split(key), restart.state(key)?.error ?? `the session never went idle (${/last: ([^)]*)\)/.exec(text)?.[1] ?? "busy"}), so it was not restarted`);
    },
  });
  ctx.plannerIntoRole = (project, task) => {
    try { restart.request(`${project}/${task}`); } catch (e) { ctx.planner!.intoRoleDone(project, task, (e as Error).message); }
  };
  return restart;
}

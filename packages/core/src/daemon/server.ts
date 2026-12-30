// src/control/daemon/server.ts
// IPC socket server: message router + attach fan-in.
// All state lives on DaemonContext; callbacks that can't yet be on ctx are
// passed via ServerHandlers (built once in squadrantd.ts/start.ts).
import { startServer, encodeFrame } from "../protocol.js";
import type { AttachFrame, AttachInbound } from "../protocol.js";
import type { ComponentHealth } from "@squadrant/patrol";
import type { DaemonSnapshotInputs } from "../snapshot.js";
import type { DaemonContext } from "./context.js";
import { resolveRouterCredentials } from "../router/credentials.js";
import { reloadDaemonConfig } from "./config-reload.js";
import { parseSubmitTarget, parseSubmitText } from "../plugin-control/submit.js";
import { parseThreadRef } from "../plugin-control/thread-rpc.js";
import { plannerRequest } from "../planner/requests.js";
import { reportFault, isCrash, captainTabTitle } from "@squadrant/shared";
import { tabOf } from "../planner/board.js";
import { slotRoleOf } from "../daemon-config.js";

export interface ServerHandlers {
  /** Build per-component health list (optionally filtered to one project). */
  buildHealth: (project?: string) => ComponentHealth[] | Promise<ComponentHealth[]>;
  /** Gather full snapshot inputs (all I/O). */
  gatherSnapshotInputs: (now: number) => Promise<DaemonSnapshotInputs>;
  /** Cancel pending gate-promotion timers when a client attaches. */
  cancelPromotionsFor: (taskId: string) => void;
  /** Fan-out an AttachFrame to all clients watching a task. */
  broadcast: (taskId: string, f: AttachFrame) => void;
}

function assertDispatchRecord(r: any): void {
  const bad = ["id", "project", "provider", "mode", "state", "task"].filter((k) => typeof r?.[k] !== "string" || !r[k]);
  if (typeof r?.createdAt !== "number") bad.push("createdAt");
  if (typeof r?.lastHeartbeat !== "number") bad.push("lastHeartbeat");
  if (!Array.isArray(r?.attempts)) bad.push("attempts");
  if (bad.length) throw new Error(`dispatch: the record's ${bad.join(", ")} ${bad.length === 1 ? "is" : "are"} missing or not valid`);
}

export function createServer(
  ctx: DaemonContext,
  handlers: ServerHandlers,
) {
  const { store, log, attachConns } = ctx;
  const { buildHealth, gatherSnapshotInputs, cancelPromotionsFor, broadcast } = handlers;
  /** A session that holds a task (`<project>/<task>`) is called what its tab is called. */
  const taskLabel = (project: string, paneKey: string): string => {
    // A captain without a task (#1317) has no record to ask for, also where the commander is off.
    if (paneKey.startsWith("side:")) return captainTabTitle(project, paneKey.slice(`side:${project}/`.length));
    const key = paneKey.replace(/^task:/, "");
    const t = ctx.planner?.task(project, key.slice(project.length + 1));
    return (t && tabOf(t)) ?? key;
  };

  const handle = async (msg: any): Promise<unknown> => {
      // A malformed record would be stored and then break every sweep that reads it.
      if (msg.kind === "dispatch") assertDispatchRecord(msg.record);
      if (msg.kind === "seed") { store.put(msg.record); return { ok: true }; }
      // Crew-close teardown for codex: the cmux pane only hosts the `crew attach`
      // renderer — the thread lives on the shared app-server, so closing the pane
      // doesn't reap it. `squadrant crew close` calls this to archive the thread and
      // its per-thread MCP servers (else they leak ~53MB/crew). Fires for terminal
      // and non-terminal crews alike.
      if (msg.kind === "codex-close") {
        await ctx.codexDriver.close(msg.taskId).catch((e: unknown) => log(`codex close err: ${e}`));
        return { ok: true };
      }
      // #77 service-health surface: per-component liveness for the queried project (or all).
      if (msg.kind === "health") {
        return buildHealth(msg.project as string | undefined);
      }
      // #1178: a squadrant hook reports a session's lifecycle (captains too) into the activity tracker.
      if (msg.kind === "session-activity") {
        const signal = { ...(msg.signal as object), kind: "hook" } as import("../session-activity.js").HookSignal;
        ctx.activity.applyHook(signal);
        if (signal.agent === "claude" && signal.event === "SessionStart" && (signal.source === "startup" || signal.source === "resume")) ctx.expectPluginHello?.(signal.paneKey, signal.project);
        if (signal.event === "StopFailure") ctx.planner?.turnFailed(signal.paneKey, signal.detail ?? "");
        return { ok: true };
      }
      // #1178: `squadrant status` — per-session activity + source (crew labels resolved from the store).
      if (msg.kind === "activity") {
        const only = msg.project as string | undefined;
        return ctx.activity.all()
          .filter((a) => !only || a.project === only)
          .map((a) => {
            // #1179: a captain restart in progress (or failed) rides on the captain's row.
            const restart = a.role === "captain" ? ctx.captainRestartState?.(a.project) : undefined;
            return {
              ...a,
              label: a.role === "captain" ? slotRoleOf(a.project) : a.role === "task" ? taskLabel(a.project, a.paneKey) : (store.get(a.project, a.paneKey.replace(/^crew:/, ""))?.name ?? a.paneKey.replace(/^crew:/, "").slice(0, 8)),
              ...(restart ? { restart } : {}),
            };
          });
      }
      // #1298: the one read, the one door, and what the CLI and the hooks report about sessions that hold a task.
      if (typeof msg.kind === "string" && msg.kind.startsWith("planner-")) return plannerRequest(ctx, msg);
      // Patrol asks whether the daemon lives.
      if (msg.kind === "patrol-ping") return { ok: true, pid: process.pid };
      if (typeof msg.kind === "string" && msg.kind.startsWith("patrol-")) return plannerRequest(ctx, msg);
      // #1179: why captain delivery is held — senders that bypass the mailbox (ping, Telegram) queue during a restart.
      if (msg.kind === "captain-hold") {
        return { reason: ctx.captainHoldReason?.(msg.project as string) ?? null };
      }
      // #1179: queue a captain restart (quick in-surface, or --fresh whole-workspace); the daemon owns the wait.
      if (msg.kind === "captain-restart") {
        if (!ctx.requestCaptainRestart) throw new Error("captain restart needs the cmux runtime — the daemon has no pane driver");
        return ctx.requestCaptainRestart(msg.project as string, { fresh: !!msg.fresh, timeoutMs: typeof msg.timeoutMs === "number" ? msg.timeoutMs : undefined });
      }
      // #1317: an ordinary session becomes a captain without a task, in its own tab once its turn ends.
      if (msg.kind === "session-join") {
        if (!ctx.joinSession) throw new Error("joining needs the cmux runtime — the daemon has no pane driver");
        const text = (k: string): string => { const v = msg[k]; if (typeof v !== "string" || !v) throw new Error(`session-join: '${k}' must be a non-empty text`); return v; };
        return ctx.joinSession(text("project"), { sessionId: text("sessionId"), ...(msg.name === undefined ? {} : { name: text("name") }), pane: { workspaceId: text("workspaceId"), surfaceId: text("surfaceId") } });
      }
      // #44 dashboard: read-only full system snapshot (Tier 0/1/2).
      if (msg.kind === "snapshot") {
        const now = Date.now();
        const { assembleDaemonSnapshot } = await import("../snapshot.js");
        return assembleDaemonSnapshot(await gatherSnapshotInputs(now), now);
      }
      // #1010: queue a captain /compact; the daemon types it once the captain is idle.
      if (msg.kind === "captain-compact") {
        if (!ctx.requestCaptainCompact) throw new Error("captain compact needs the cmux runtime — the daemon has no pane driver");
        return ctx.requestCaptainCompact(msg.project as string, msg.focus as string | undefined);
      }
      // #1015: SessionStart(source=compact) reached this captain — end the delivery hold.
      if (msg.kind === "captain-compact-done") {
        ctx.captainCompactDone?.(msg.project as string);
        return { ok: true };
      }
      // #1051: queue a crew /compact; the daemon types it once the crew is idle.
      if (msg.kind === "crew-compact") {
        if (!ctx.requestCrewCompact) throw new Error("crew compact needs the cmux runtime — the daemon has no pane driver");
        return ctx.requestCrewCompact(msg.project as string, msg.crew as string, msg.keep as string | undefined);
      }
      // #1051: `crew send` asks whether a compact is queued/running for the crew before delivering.
      if (msg.kind === "crew-compact-cancel") {
        return ctx.cancelCrewCompact?.(msg.project as string, msg.crew as string) ?? { cancelled: false };
      }
      if (msg.kind === "crew-compact-state") {
        return { holding: ctx.crewCompactHolds?.(msg.project as string, msg.crew as string) ?? false };
      }
      if (msg.kind === "crew-compact-begin") {
        ctx.crewCompactBegin?.(msg.project as string, msg.taskId as string);
        return { ok: true };
      }
      if (msg.kind === "crew-compact-done") {
        ctx.crewCompactDone?.(msg.taskId as string);
        return { ok: true };
      }
      // #1246: a CLI sender asks the daemon to try the in-session module before its own typed path.
      if (msg.kind === "plugin-submit") {
        const target = parseSubmitTarget(msg.target);
        const text = parseSubmitText(msg.text);
        if (!ctx.pluginSubmit) return { sent: false, why: "not-answering" };
        const wait = typeof msg.waitAnsweringMs === "number" && msg.waitAnsweringMs > 0 ? msg.waitAnsweringMs : undefined;
        return ctx.pluginSubmit(target, text, typeof msg.label === "string" && msg.label ? msg.label : "plugin-submit", wait);
      }
      // #1196: pane threads run as agents inside the captain's own session.
      if (msg.kind === "plugin-thread-open") {
        const project = parseThreadRef(msg, "project");
        const topic = parseThreadRef(msg, "topic");
        if (!ctx.pluginThread) return { opened: false, why: "not-answering" };
        const crews = Array.isArray(msg.crews) ? msg.crews.filter((c: unknown): c is string => typeof c === "string") : [];
        const captainSessionId = typeof msg.captainSessionId === "string" && msg.captainSessionId ? msg.captainSessionId : null;
        return ctx.pluginThread.open({ project, topic, crews, captainSessionId });
      }
      if (msg.kind === "plugin-thread-park") {
        const project = parseThreadRef(msg, "project");
        const id = parseThreadRef(msg, "id");
        if (typeof msg.decision !== "string") throw new Error("plugin-thread-park: decision must be a string");
        if (!ctx.pluginThread) throw new Error("plugin-thread-park: plugin control is not running in this daemon");
        return ctx.pluginThread.park(project, id, msg.decision);
      }
      if (msg.kind === "plugin-thread-close") {
        const project = parseThreadRef(msg, "project");
        const id = parseThreadRef(msg, "id");
        if (!ctx.pluginThread) throw new Error("plugin-thread-close: plugin control is not running in this daemon");
        return ctx.pluginThread.close(project, id);
      }
      if (msg.kind === "plugin-thread-park-request") {
        const project = parseThreadRef(msg, "project");
        const id = parseThreadRef(msg, "id");
        if (!ctx.pluginThread) return { picked: false, why: "not-answering" };
        return ctx.pluginThread.parkRequest(project, id);
      }
      // Live config reload: `projects add` etc. apply without bouncing the daemon.
      if (msg.kind === "config-reload") {
        return reloadDaemonConfig(ctx);
      }
      if (msg.kind === "event") {
        return ctx.d.handle(msg);
      }
      // U3: a routed claude spawn cannot derive the shim port/token locally
      // (they are daemon-internal), so it asks the daemon that owns the shim.
      if (msg.kind === "router-credentials") {
        const service = ctx.routerService;
        if (!service) {
          throw new Error(
            "router backend selected but squadrantd has no router service — configure defaults.router and restart the daemon",
          );
        }
        return resolveRouterCredentials(
          service,
          msg.project as string,
          msg.backend as "direct" | "proxy",
        );
      }
      // U5: read-only per-project routed usage/cost accumulated by the shim tee.
      if (msg.kind === "router-usage") {
        return ctx.routerService?.usage(msg.project as string) ?? null;
      }
      return ctx.d.handle(msg);
  };

  return startServer(ctx.sockPath, {
    handler: async (msg: any) => {
      try {
        return await handle(msg);
      } catch (error) {
        // A refusal is an answer to the one who asked; a programming or system error is a fault.
        if (isCrash(error)) reportFault({ area: "daemon", what: `a request to the daemon failed: ${String(msg?.kind)}`, error, first: true });
        throw error;
      }
    },
    onAttach: (conn, frame) => {
      let set = attachConns.get(frame.taskId);
      if (!set) { set = new Set(); attachConns.set(frame.taskId, set); }
      set.add(conn);
      // A client arriving within the 5s window defuses any pending gate timer.
      cancelPromotionsFor(frame.taskId);
      // Immediately ack the attach so the client knows it's live.
      try { conn.write(encodeFrame({ type: "reattached", taskId: frame.taskId })); } catch { /* harmless: the client is gone already */ }
    },
    onAttachInbound: (_conn, frame) => {
      const f = frame as AttachInbound;
      if (f.op === "say")
        void ctx.codexDriver.say(f.taskId, f.text).catch((e: unknown) => log(`say err: ${e}`));
      else if (f.op === "steer")
        void ctx.codexDriver.steer(f.taskId, f.text).catch((e: unknown) => log(`steer err: ${e}`));
      else if (f.op === "interrupt")
        void ctx.codexDriver.interrupt(f.taskId).catch((e: unknown) => log(`interrupt err: ${e}`));
      else if (f.op === "answer")
        void ctx.codexDriver.answer(f.taskId, f.payload).catch((e: unknown) => log(`answer err: ${e}`));
    },
    onAttachClose: (conn) => {
      for (const set of attachConns.values()) set.delete(conn);
    },
  });
}

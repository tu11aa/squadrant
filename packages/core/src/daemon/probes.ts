// src/control/daemon/probes.ts
// Surface-liveness probe logic for the daemon-direct delivery path.
import { createInteractiveProbe } from "./interactive-probe.js";
import type { ProbeErrorClass } from "@squadrant/patrol";
import { createDirectCrewPaneReader, createDirectSurfaceLivenessProbe } from "../crew-pane-reader.js";
import { loadConfigOrLastGood } from "../daemon-config.js";
import { workspaceTitles, type TaskRecord } from "@squadrant/shared";
import type { DaemonSurfaceDriver } from "../interfaces.js";
import type { DaemonContext } from "./context.js";

export interface ProbeHandlers {
  /** Build the probe-tick function for the daemon-direct delivery loop.
   *  Call once after the surface driver is resolved; returns a guarded tick. */
  buildInteractiveProbe: (deps: { cmux: DaemonSurfaceDriver; onError?: (rec: TaskRecord, cls: ProbeErrorClass, text: string) => void }) => () => Promise<void>;
  /** Direct-cmux surface liveness probe for interactive task reaping. */
  directSurfaceProbe: (rec: TaskRecord) => Promise<"alive" | "gone" | "unknown">;
}

/** The titles a project's workspace may be open under, from the config. */
function workspaceTitlesForProject(project: string): string[] {
  return workspaceTitles(project, loadConfigOrLastGood().projects?.[project]);
}

export function createProbes(ctx: DaemonContext): ProbeHandlers {
  const { store, log } = ctx;

  // ── Daemon-direct: direct cmux surface probe ──────────────────────────────
  const directSurfaceProbe = (_rec: TaskRecord): Promise<"alive" | "gone" | "unknown"> => {
    return Promise.resolve("unknown");
  };

  // ── Daemon-direct: blocked-crew detection ─────────────────────────────────
  // Reuses createInteractiveProbe with a direct cmux pane reader injected as
  // the readPaneTail dep. The returned tick must be called from the delivery
  // loop's interval.
  function buildInteractiveProbe(deps: { cmux: DaemonSurfaceDriver; onError?: (rec: TaskRecord, cls: ProbeErrorClass, text: string) => void }): () => Promise<void> {
    const directPaneReader = createDirectCrewPaneReader(deps.cmux, workspaceTitlesForProject);
    // #704: ground truth for a pane-detected "error" verdict — same surface
    // liveness check buildSurfaceProbe already uses for reaping (reduce.ts's
    // task.session.ended guard), reused so a scraped error string never
    // terminalizes a crew whose pane is still there.
    const checkAlive = createDirectSurfaceLivenessProbe(deps.cmux, workspaceTitlesForProject);
    const probe = createInteractiveProbe({
      project: "_all_",
      listTasks: async () => store.listAll(),
      readPaneTail: directPaneReader,
      sendEvent: async (event) => {
        const rec = store.listAll().find((r) => r.id === event.id);
        if (rec) {
          await ctx.d.handle({ kind: "event", project: rec.project, event });
        }
      },
      now: () => Date.now(),
      log,
      checkAlive,
      notify: ctx.notify,
      onError: deps.onError,
    });
    let probing = false;
    return async () => {
      if (probing) return;
      probing = true;
      try { await probe.tick(); }
      finally { probing = false; }
    };
  }

  return { buildInteractiveProbe, directSurfaceProbe };
}

/** Build the surface-liveness probe used by createDaemon — always uses the
 *  direct cmux path when a driver is available. Pure: no side effects. */
export function buildSurfaceProbe(
  ctx: DaemonContext,
  probes: ProbeHandlers,
  daemonCmux: DaemonSurfaceDriver | undefined,
): (rec: TaskRecord) => Promise<"alive" | "gone" | "unknown"> {
  if (ctx.opts.isSurfaceAlive) return ctx.opts.isSurfaceAlive;
  if (daemonCmux) {
    return createDirectSurfaceLivenessProbe(daemonCmux, workspaceTitlesForProject);
  }
  return probes.directSurfaceProbe;
}

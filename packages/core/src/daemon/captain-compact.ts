// #1010: `squadrant captain compact` — queue a /compact for a Claude captain and
// type it into the pane only once the captain is idle. Claude Code has no API to
// compact itself and the peer socket can't run slash commands, so this goes
// through the pane, behind the same send guard as every other pane delivery
// (draft / modal / no-box all defer via DeferDelivery).
import { loadConfigOrLastGood } from "../daemon-config.js";
import { targetTitles, type PaneRef } from "@squadrant/shared";
import type { DaemonSurfaceDriver } from "../interfaces.js";
import type { DeliveryOutcome } from "../control-channel.js";
import { DeferDelivery, DraftStability, SubmitUnconfirmed } from "../delivery/defer-delivery.js";
import { discoverCaptainSurface } from "./delivery-loop.js";
import { readNewForReader } from "../mailbox.js";
import type { SessionActivity } from "../session-activity.js";
import { captainIdleVerdict, CAPTAIN_IDLE_POLLS, CC_WORKING_RE } from "./captain-idle.js";
import { createCaptainHold, type CaptainHold } from "./captain-hold.js";
import type { PluginRoute } from "../plugin-control/types.js";
import { moduleInputDefer } from "../plugin-control/input-defer.js";
import { MAX_COMPACT_INSTRUCTIONS, REGISTRY_CLOSED } from "../plugin-control/types.js";

export { CC_WORKING_RE };

export const DEFAULT_COMPACT_FOCUS =
  "Keep the active task, open PRs/crews and decisions; the full state is in the handoff";
export const COMPACT_TIMEOUT_MS = 10 * 60_000;
/** #1015: how long after `/compact` is typed we keep holding delivery waiting for the
 *  SessionStart(source=compact) hook. If it never arrives the hold lapses on its own. */
export const COMPACT_HOLD_MS = 3 * 60_000;
/** #1216: how long a compact keeps its hold waiting for a delivery pass that began before the hold to finish. */
export const DELIVERY_WAIT_MS = 5_000;
const DELIVERY_WAIT_STEP_MS = 50;
/**
 * #1015/#1177: the backlog a compact waits on — entries not yet handed to the captain. A handed-but-unacked entry
 * does not hold the compact: it stays `handed` and is re-offered after the compact (#1026), so waiting on it would
 * only stall the compact until it times out.
 */
export async function compactBacklogCount(stateRoot: string, project: string): Promise<number> {
  return (await readNewForReader(stateRoot, project, "captain")).length;
}

/** The commander keeps nothing in its context: the records hold it. */
export const COMMANDER_COMPACT_FOCUS = "Keep only what the operator asked in the last exchange. The task records hold everything else.";

/** `quiet`: asked by the daemon for a message that follows; no notice and no resume turn, that message is the turn. */
interface Pending { focus: string; deadline: number; idlePolls: number; draft: DraftStability; lastReason?: string; quiet: boolean }

export interface CompactFirst {
  /** Called once, however the compact goes: it runs now (what is put in the mailbox waits for its end), or it will not run. */
  after: () => unknown;
  /** How long to wait for an idle captain. */
  timeoutMs: number;
}

export interface CaptainCompactDeps {
  cmux: DaemonSurfaceDriver;
  log: (line: string) => void;
  now?: () => number;
  timeoutMs?: number;
  /** Fallback surfaces when workspace discovery finds nothing (tests / config-less projects). */
  injectedSurfaces?: Record<string, PaneRef>;
  /** Override for tests; defaults to the loaded config's captain title. */
  captainTitle?: (project: string) => string;
  /** #1015: undelivered mailbox entries for the project. A compact waits for 0 so no
   *  message is ever in flight across the compact boundary. Absent ⇒ not consulted. */
  undeliveredCount?: (project: string) => Promise<number>;
  /** #1015/#1034: true while the delivery loop is mid-pass for this project (it may be about to type). */
  deliveryBusy?: (project: string) => boolean;
  holdMs?: number;
  /** #1038: right after `/compact` is typed, queue the "continue" message to the captain's peer
   *  channel (Claude Code holds it until the compact ends) — `/compact` is a local command, so
   *  nothing else starts a turn afterwards. Absent ⇒ no resume message. */
  resume?: (project: string) => Promise<void>;
  /** #1179: the delivery hold shared with captain restart. Absent ⇒ a private one (tests). */
  hold?: CaptainHold;
  /** #1179: the captain's tracked session (#1178 native activity) for the shared idle check. Absent ⇒ pane check only. */
  activity?: (project: string) => SessionActivity | undefined;
  /** #1245: the in-session plugin module. Absent ⇒ typed path only. */
  plugin?: PluginRoute;
  /** #1245: captain mailbox line when a compact did not run or is unconfirmed. Absent ⇒ log only. */
  notify?: (project: string, text: string) => void | Promise<unknown>;
}

/** #1038: the captain message that starts the post-compact turn. */
export const COMPACT_RESUME_TEXT = "Compact finished — continue from the handoff nextSteps.";

/**
 * #1100: hand the resume message to the captain over the peer channel; when the channel does not
 * take it (no channel yet, gone, off) put it in the mailbox instead of only logging — the mailbox
 * is held during the compact and drains into the captain when the hold ends, so it is delivered
 * after the compact, never typed over it.
 */
export async function deliverCompactResume(
  project: string,
  text: string,
  deps: {
    sendOverChannel(): Promise<{ handled: boolean; outcome?: DeliveryOutcome }>;
    enqueue(project: string, text: string): Promise<unknown>;
    log(line: string): void;
  },
): Promise<void> {
  const r = await deps.sendOverChannel().catch((e: unknown) => {
    deps.log(`captain-compact ${project}: resume message channel threw — ${(e as Error).message}`);
    return { handled: false, outcome: undefined };
  });
  if (r.handled && r.outcome?.status !== "held") return; // #1266: a hold can expire; the mailbox keeps it
  deps.log(`captain-compact ${project}: resume message not taken by the captain channel — queued in the mailbox`);
  await deps.enqueue(project, text);
}

export function createCaptainCompact(deps: CaptainCompactDeps) {
  const { cmux, log } = deps;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? COMPACT_TIMEOUT_MS;
  const holdMs = deps.holdMs ?? COMPACT_HOLD_MS;
  const pending = new Map<string, Pending>();
  /** t35: what waits for the compact of a project. By project, so that a request that replaces another loses none. */
  const waiting = new Map<string, (() => unknown)[]>();
  function flush(project: string): Promise<unknown> {
    const all = waiting.get(project) ?? [];
    waiting.delete(project);
    return Promise.allSettled(all.map(async (f) => f()));
  }
  /** #1015: delivery is frozen from the moment the idle check passes until the post-compact
   *  SessionStart hook (or the lapse) ends the window. #1179: one hold, shared with restart. */
  const holds = deps.hold ?? createCaptainHold({ now });

  async function resolveSurface(project: string): Promise<PaneRef | null> {
    const own = deps.captainTitle?.(project);
    const titles = own ? { workspace: own, tab: own } : targetTitles(loadConfigOrLastGood(), project);
    const wsId = cmux.findWorkspaceId ? await cmux.findWorkspaceId(titles.workspace) : null;
    if (!wsId) return deps.injectedSurfaces?.[project] ?? null;
    return discoverCaptainSurface(await cmux.listSurfaces(wsId), titles.tab) ?? deps.injectedSurfaces?.[project] ?? null;
  }

  /** Queue (or re-arm) a compact for the project's captain; returns immediately. */
  function request(project: string, focus?: string, first?: CompactFirst): { queued: true } {
    const trimmed = focus?.trim();
    if (trimmed && trimmed.length > MAX_COMPACT_INSTRUCTIONS) throw new Error(`focus text too long (max ${MAX_COMPACT_INSTRUCTIONS} chars)`);
    if (first) {
      waiting.set(project, [...(waiting.get(project) ?? []), first.after]);
      // It is being compacted or restarted right now: the mailbox waits for that already.
      if (holds.held(project)) { void flush(project); return { queued: true }; }
      // Somebody asked for a compact before: that one is enough, with its own focus.
      if (pending.has(project)) return { queued: true };
    }
    pending.set(project, { focus: trimmed || DEFAULT_COMPACT_FOCUS, deadline: now() + (first?.timeoutMs ?? timeoutMs), idlePolls: 0, draft: new DraftStability(), quiet: !!first });
    log(`captain-compact ${project}: queued, waiting for idle captain`);
    return { queued: true };
  }

  /** #1015: delivery must not type or send for this project while this is true. */
  function holdsDelivery(project: string): boolean {
    return holds.held(project);
  }
  /** #1225: false when a restart owns the captain — its hold stays, and the compact yields. */
  const holdCompact = (project: string, quiet: boolean, onLapse?: () => void): boolean => holds.set(project, "compact", now() + holdMs, () => {
    onLapse?.();
    log(`captain-compact ${project}: hold lapsed (no SessionStart(compact) within ${Math.round(holdMs / 1000)}s) — delivery resumed`);
    if (!quiet) tell(project, `CAPTAIN COMPACT UNCONFIRMED — no finish signal within ${Math.round(holdMs / 60_000)}min; delivery resumes now.`);
  });
  /** #1245: one captain mailbox line (best effort; absent notify ⇒ log only). */
  function tell(project: string, text: string): Promise<unknown> {
    return Promise.resolve(deps.notify?.(project, text)).catch(() => { /* harmless: the daemon logs a notice that was not shown */ });
  }
  /** SessionStart(compact) arrived: the captain is compacted, whatever a module result says later. */
  const finished = new Set<string>();
  const dropCompact = (project: string) => { holds.release(project, "compact"); };

  /** #1015: SessionStart(source=compact) arrived for this captain — the window is over. */
  function compactDone(project: string): void {
    finished.add(project);
    if (holds.release(project, "compact")) log(`captain-compact ${project}: compact finished — delivery resumed`);
  }

  const yieldToRestart = (p: Pending) => { p.idlePolls = 0; p.lastReason = "restart"; };

  // #1246: a live module's own session state is the idle truth; the screen is only read without it.
  async function idleVerdict(project: string, surface: Parameters<typeof cmux.readPaneScreen>[0]) {
    const module = deps.plugin?.moduleState?.({ role: "captain", project })?.session;
    return captainIdleVerdict({ activity: deps.activity?.(project), screen: module ? null : await cmux.readPaneScreen(surface), module });
  }

  async function tryOne(project: string, p: Pending): Promise<void> {
    if (now() > p.deadline) {
      pending.delete(project);
      log(`captain-compact ${project}: timed out waiting for an idle captain (last: ${p.lastReason ?? "busy"}) — not compacted`);
      void flush(project);
      if (!p.quiet) tell(project, `CAPTAIN COMPACT NOT RUN — timed out after ${Math.round(timeoutMs / 60_000)}min waiting for an idle captain (last: ${p.lastReason ?? "busy"}). Nothing was compacted.`);
      return;
    }
    // #1179: a restart owns the captain — never type /compact into it (or into the shell it leaves behind).
    if (holds.reason(project) === "restart") { yieldToRestart(p); return; }
    const surface = await resolveSurface(project);
    if (!surface) { p.lastReason = "no-surface"; return; }
    const verdict = await idleVerdict(project, surface);
    if (!verdict.idle || verdict.exited) {
      p.idlePolls = 0;
      p.lastReason = verdict.idle ? `session-${verdict.exited}` : verdict.reason;
      return;
    }
    if (++p.idlePolls < CAPTAIN_IDLE_POLLS) return;
    // #1015: never let a message be in flight across the compact. Wait for the durable
    // backlog to drain (delivery is still running), then freeze delivery synchronously —
    // no await between the final check and setting the hold — and re-verify.
    if (deps.undeliveredCount && (await deps.undeliveredCount(project)) > 0) {
      p.idlePolls = 0;
      p.lastReason = "undelivered-mail";
      return;
    }
    // #1225: a restart requested during the awaits above keeps its hold.
    if (!holdCompact(project, p.quiet)) { yieldToRestart(p); return; }
    if (deps.deliveryBusy?.(project)) {
      // #1216: keep the hold and wait for the pass to end. The hold already blocks a new pass and stops this one
      // before its next entry. Dropping it and retrying next tick never worked when the check always lands at the
      // same point of every delivery tick (both timers are 1 s and start together): it lands in the same pass again.
      for (let waited = 0; deps.deliveryBusy(project) && waited < DELIVERY_WAIT_MS; waited += DELIVERY_WAIT_STEP_MS) {
        await new Promise((r) => setTimeout(r, DELIVERY_WAIT_STEP_MS));
      }
      if (deps.deliveryBusy(project)) {
        dropCompact(project);
        p.lastReason = "delivery-in-flight";
        log(`captain-compact ${project}: delivery pass still running after ${DELIVERY_WAIT_MS / 1000}s — hold dropped, retrying`);
        return;
      }
      // The pass may have typed to the captain before it stopped: check it is still idle.
      const again = await idleVerdict(project, surface);
      if (!again.idle || again.exited) {
        dropCompact(project);
        p.idlePolls = 0;
        p.lastReason = again.idle ? `session-${again.exited}` : again.reason;
        return;
      }
    }
    // #1225: last check before typing, after the final await — a restart requested meanwhile owns the captain (its hold replaced ours).
    if (holds.reason(project) === "restart") { yieldToRestart(p); return; }
    // #1245: the captain's in-session module takes the compact itself; not picked ⇒ typed path below, same tick.
    if (deps.plugin) {
      let offer;
      try { offer = await deps.plugin.offer({ role: "captain", project }, { verb: "compact", args: { instructions: p.focus } }); }
      catch (e) { log(`captain-compact ${project}: plugin offer failed (${(e as Error).message}) — typed path`); }
      if (offer?.picked) {
        pending.delete(project);
        finished.delete(project);
        // The hold stays until the result; a restart that took it meanwhile keeps it.
        let lapsed = false;
        if (!holdCompact(project, p.quiet, () => { lapsed = true; })) log(`captain-compact ${project}: compact picked up, but a restart now owns the captain`);
        else log(`captain-compact ${project}: sent via plugin`);
        void flush(project);
        // Settles after this tick: never awaited here. The module waits 2 min < hold 3 min < result timeout 10 min.
        void offer.result.then(
          (r) => r,
          (e: unknown) => ({ status: "failed" as const, reason: (e as Error)?.message ?? "plugin error" }),
        ).then((r) => {
          if (r.reason === REGISTRY_CLOSED) { log(`captain-compact ${project}: plugin control closed (daemon stopping) — no notice`); return; }
          if (r.status === "done") {
            compactDone(project);
            // SessionStart(compact) already released the hold with DONE: nothing more to say.
            if (lapsed) {
              log(`captain-compact ${project}: plugin finished after the hold lapsed`);
              if (!p.quiet) tell(project, "CAPTAIN COMPACT DONE (late) — the module finished after the hold lapsed.");
            }
            // A restart owns the captain now: it stops this session, so no resume turn.
            if (!p.quiet && holds.reason(project) !== "restart") {
              deps.resume?.(project).catch((e: unknown) => log(`captain-compact ${project}: resume message failed: ${(e as Error).message}`));
            }
            return;
          }
          // A hold already released (lapse) or taken by a restart is not ours to drop; the notice still goes.
          // SessionStart(compact) already ended the hold (a DONE-equivalent): a NOT RUN now would contradict it, so log only.
          if (!holds.release(project, "compact") && !lapsed && finished.has(project)) { log(`captain-compact ${project}: plugin ${r.status} after the hold ended — no notice`); return; }
          const why = (r.reason ?? r.status).replace(/\.$/, "");
          log(`captain-compact ${project}: plugin ${r.status} (${why}) — not compacted`);
          if (!p.quiet) tell(project, `CAPTAIN COMPACT NOT RUN — ${why}. Nothing was compacted.`);
        });
        return;
      }
      if (offer) log(`captain-compact ${project}: plugin ${offer.why} — typed path`);
      // The offer can wait out the pickup window: a restart requested meanwhile owns the captain.
      if (holds.reason(project) === "restart") { yieldToRestart(p); return; }
      // A not-picked offer took ~5 s: the idle verdict from before it is stale.
      if (offer?.picked === false && offer.why === "not-picked") {
        const fresh = await idleVerdict(project, surface);
        if (!fresh.idle || fresh.exited) {
          dropCompact(project);
          p.idlePolls = 0;
          p.lastReason = fresh.idle ? `session-${fresh.exited}` : fresh.reason;
          return;
        }
        // #1225: last check before typing, after the final await.
        if (holds.reason(project) === "restart") { yieldToRestart(p); return; }
      }
    }
    try {
      const busy = moduleInputDefer(deps.plugin, { role: "captain", project });
      if (busy) throw busy;
      await cmux.send(surface, `/compact ${p.focus}`, { agent: "claude", ...(p.draft.probe ? { probe: true } : {}) });
    } catch (e) {
      dropCompact(project);
      // #1087: Enter never confirmed — not "sent"; stay pending (the draft guard holds retries off).
      if (e instanceof SubmitUnconfirmed) {
        log(`captain-compact ${project}: /compact submit unconfirmed — still pending`);
        p.idlePolls = 0;
        p.lastReason = "submit-unconfirmed";
        return;
      }
      if (!(e instanceof DeferDelivery)) throw e;
      p.draft.note(e); // a stable screen-parsed draft (e.g. a prompt suggestion) earns the liveness probe next time
      p.idlePolls = 0;
      p.lastReason = e.reason === "draft" ? `draft (${e.draft === null ? "native" : "screen"})` : e.reason;
      return;
    }
    // Restart the window from the actual send; the hold persists until compactDone.
    pending.delete(project);
    const held = holdCompact(project, p.quiet);
    void flush(project);
    if (!held) {
      // #1225: a restart was requested while /compact was being typed. Its hold stays; no resume turn — the restart stops this session.
      log(`captain-compact ${project}: /compact sent, but a restart now owns the captain — no resume message`);
      return;
    }
    log(`captain-compact ${project}: /compact sent`);
    // Only compacts squadrant queued reach here; a hand-typed /compact never does.
    if (!p.quiet) deps.resume?.(project).catch((e: unknown) => log(`captain-compact ${project}: resume message failed: ${(e as Error).message}`));
  }

  // The daemon fires tick() every 1s without awaiting it, and cmux.send can take longer than
  // that: an overlapping tick would re-run the same pending entry and type /compact twice.
  let ticking = false;
  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      for (const [project, p] of [...pending]) {
        try { await tryOne(project, p); }
        catch (e) { log(`captain-compact ${project}: ${(e as Error).message}`); }
      }
    } finally { ticking = false; }
  }

  /** #1306: the queue is in memory; a daemon that stops says what it will never run. */
  async function abandon(): Promise<void> {
    const lost = [...pending].filter(([, p]) => !p.quiet).map(([project]) => project);
    pending.clear();
    await Promise.all([...waiting.keys()].map(flush));
    await Promise.all(lost.map((project) => tell(project, "CAPTAIN COMPACT NOT RUN — the daemon stopped before it ran. Nothing was compacted.")));
  }

  return { request, abandon, tick, holdsDelivery, compactDone, resolveSurface, pendingCount: () => pending.size };
}

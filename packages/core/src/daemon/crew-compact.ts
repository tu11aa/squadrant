// #1051: `squadrant crew compact` — queue a /compact for a crew and type it into the crew's pane
// only once the crew is idle. Mirrors captain-compact.ts: no API compacts a Claude/opencode
// session from outside and `crew send "/compact"` arrives as a peer message that never runs the
// slash command, so the daemon types it through the pane behind the usual send guard.
// Crew-bound delivery (`crew send`, a CLI-side path) asks `holdsCrew` and waits while a compact is
// queued or running, so a message sent meanwhile lands after the compact, never inside its summary.
import { loadConfigOrLastGood } from "../daemon-config.js";
import { reportFault, TERMINAL_STATES, targetTitles } from "@squadrant/shared";
import type { PaneRef, TaskRecord } from "@squadrant/shared";
import type { DaemonSurfaceDriver } from "../interfaces.js";
import { DeferDelivery, DraftStability, SubmitUnconfirmed } from "../delivery/defer-delivery.js";
import { titleFor } from "../crew-protocol.js";
import type { PluginRoute } from "../plugin-control/types.js";
import { moduleInputDefer } from "../plugin-control/input-defer.js";
import { MAX_COMPACT_INSTRUCTIONS, REGISTRY_CLOSED } from "../plugin-control/types.js";
import { CC_WORKING_RE, COMPACT_HOLD_MS, COMPACT_TIMEOUT_MS } from "./captain-compact.js";

/** #1125: how long a queued crew compact may wait to run before it counts as failed and is dropped
 *  (with a captain notice), so the captain and operator can react. Same 10 min as the captain compact. */
export const CREW_COMPACT_QUEUE_MAX_MS = COMPACT_TIMEOUT_MS;
/** #1087/#1125: unconfirmed submits (Enter never confirmed) before the compact is dropped and reported. */
const MAX_UNCONFIRMED = 3;
/** #1125: ack budget for the pane check in `request` — a slow cmux must not make the caller time out
 *  (the protocol client gives up at 5s) on a request the daemon has already queued. */
const SURFACE_CHECK_MS = 3000;

const IDLE_POLLS = 2;
/** Agents whose pane takes a typed `/compact`. codex crews render an app-server thread (typed text
 *  becomes a turn, not a slash command); gemini crews are one-shot headless (#81). */
const COMPACTABLE = new Set(["claude", "opencode"]);
/** Task states in which the crew is mid-turn or waiting on something — never type over them. A `blocked` crew at its prompt still compacts through its module (`blockedAtPrompt`). */
const BUSY_STATES = new Set(["submitted", "working", "blocked", "stalled"]);

/** `viaPlugin`: the in-session module owns the compact (it cannot be cancelled). `lapsed`: the hold ran out before the result. `quiet`: squadrant asked for it itself, and the card has it: no notice. */
interface Hold { until: number; project: string; name: string; viaPlugin?: true; lapsed?: true; quiet?: true }

interface Pending { taskId: string; agent: string; keep: string | undefined; deadline: number; idlePolls: number; moduleIdlePolls: number; unconfirmed: number; draft: DraftStability; lastReason?: string; lastNoteAt?: number }

export interface CrewCompactDeps {
  cmux: DaemonSurfaceDriver;
  log: (line: string) => void;
  /** All task records of a project (the daemon store). */
  tasks: (project: string) => TaskRecord[];
  now?: () => number;
  timeoutMs?: number;
  /** Max wait for an idle crew before a queued compact is dropped. */
  queueMaxMs?: number;
  holdMs?: number;
  /** #1125/#1227: captain mailbox line when a crew compact finishes, lapses unconfirmed, or is dropped. Absent ⇒ log only. */
  notify?: (project: string, text: string) => void | Promise<unknown>;
  /** Override for tests; defaults to the loaded config's captain title (the crew's workspace). */
  captainTitle?: (project: string) => string;
  /** Fallback crew surfaces when workspace discovery finds nothing (tests). Keyed `project:crew`. */
  injectedSurfaces?: Record<string, PaneRef>;
  /** #1089: a compact is a turn that never emits `Stop`; close it with a turn-end (liveness, never terminal). */
  endTurn?: (project: string, taskId: string) => void;
  /** #1245: the in-session plugin module. Absent ⇒ typed path only. */
  plugin?: PluginRoute;
}

export function createCrewCompact(deps: CrewCompactDeps) {
  const { cmux, log } = deps;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? COMPACT_TIMEOUT_MS;
  const holdMs = deps.holdMs ?? COMPACT_HOLD_MS;
  const queueMaxMs = deps.queueMaxMs ?? CREW_COMPACT_QUEUE_MAX_MS;
  /** Keyed by task id. */
  const pending = new Map<string, Pending & { project: string; name: string }>();
  const holds = new Map<string, Hold>();
  /** #1089: tasks whose PreCompact(manual) fired (typed by the daemon or by hand). Expires after the
   *  compact timeout, pruned in tick: a compact that errors ("not enough messages") sends no SessionStart, and must not mark a later auto-compact. */
  const compacting = new Map<string, { project: string; until: number }>();

  const titleOf = (project: string): string | string[] =>
    deps.captainTitle ? deps.captainTitle(project) : targetTitles(loadConfigOrLastGood(), project).workspace;

  /** The crew's live record: the most recently created task with this name. */
  function taskFor(project: string, name: string): TaskRecord | undefined {
    const matches = deps.tasks(project).filter((t) => t.name === name);
    return matches.length ? matches.reduce((a, b) => ((b.createdAt ?? 0) > (a.createdAt ?? 0) ? b : a)) : undefined;
  }

  async function resolveSurface(project: string, name: string): Promise<PaneRef | null> {
    const wsId = await cmux.findWorkspaceId(titleOf(project));
    if (wsId) {
      const want = titleFor(project, name);
      const hit = (await cmux.listSurfaces(wsId)).find((s) => s.title === want);
      if (hit) return hit;
    }
    return deps.injectedSurfaces?.[`${project}:${name}`] ?? null;
  }

  /** #1125: one captain notice when a queued compact is dropped — it never ran, so the captain must not assume it did. */
  function dropped(label: string, project: string, why: string): Promise<unknown> {
    log(`crew-compact ${label}: ${why} — not compacted`);
    return tell(project, `CREW COMPACT DROPPED [${label}] — ${why}. The crew was NOT compacted; re-run 'squadrant crew compact ${project} ${label.split(":")[1]}' when you want it.`);
  }

  /** #1125/#1227: one captain mailbox line (best effort; absent notify ⇒ log only). */
  function tell(project: string, text: string): Promise<unknown> {
    return Promise.resolve(deps.notify?.(project, text)).catch((error) => reportFault({ area: "messages", what: "a captain was not told how the compact of a crew went", error, project, first: true }));
  }

  /** True when the crew still has a live pane (the same lookup `crew compact` uses). */
  async function hasPane(project: string, name: string): Promise<boolean> {
    return (await resolveSurface(project, name)) !== null;
  }

  /** Validate and queue; returns once queued (the daemon owns the wait and the typing).
   *  `joined`: a compact was already pending for this crew — this request merged into it. */
  async function request(project: string, name: string, keep?: string): Promise<{ queued: true; agent: string; joined: boolean }> {
    const task = taskFor(project, name);
    if (!task) throw new Error(`Crew '${name}' not found for ${project}. Run 'squadrant crew list ${project}'.`);
    if (task.operatorHold) {
      throw new Error(`Crew '${name}' is under operator takeover — the operator is working in that tab. Ask them to run 'squadrant crew handback ${project} ${name}' first.`);
    }
    if (task.state === "cancelled") throw new Error(`Crew '${name}' has ended (its session is gone) — there is nothing to compact.`);
    if (!COMPACTABLE.has(task.provider)) {
      throw new Error(`Crew '${name}' runs ${task.provider}, which squadrant cannot compact from outside — spawn a fresh crew with a brief instead.`);
    }
    const kept = keep?.trim() || undefined;
    if (kept && kept.length > MAX_COMPACT_INSTRUCTIONS) throw new Error(`keep text too long (max ${MAX_COMPACT_INSTRUCTIONS} chars)`);
    // #1125: at most one queued compact per crew — a repeat request joins it (a new --keep replaces the old one).
    const existing = pending.get(task.id);
    if (existing) {
      if (kept) existing.keep = kept;
      log(`crew-compact ${project}:${name}: already queued — request joined it${kept ? " (--keep updated)" : ""}`);
      return { queued: true, agent: task.provider, joined: true };
    }
    // A slow pane lookup must not outlast the caller's timeout: only a definite "no pane" refuses.
    const surface = await Promise.race([resolveSurface(project, name), new Promise<undefined>((r) => setTimeout(r, SURFACE_CHECK_MS, undefined))]);
    if (surface === null) throw new Error(`Crew '${name}' has no live pane to compact. Run 'squadrant crew list ${project}'.`);
    // A concurrent request may have queued while the pane check awaited.
    const raced = pending.get(task.id);
    if (raced) {
      if (kept) raced.keep = kept;
      return { queued: true, agent: task.provider, joined: true };
    }
    pending.set(task.id, { project, name, taskId: task.id, agent: task.provider, keep: kept, deadline: now() + queueMaxMs, idlePolls: 0, moduleIdlePolls: 0, unconfirmed: 0, draft: new DraftStability() });
    log(`crew-compact ${project}:${name}: queued, waiting for idle crew (gives up after ${Math.round(queueMaxMs / 60_000)}min)`);
    return { queued: true, agent: task.provider, joined: false };
  }

  /** True while a compact is queued or running for this crew — `crew send` waits. */
  function holdsCrew(project: string, name: string): boolean {
    const task = taskFor(project, name);
    if (!task) return false;
    // #1133: a queued compact holds sends only once it is about to run (crew idle). While the crew is
    // busy — incl. blocked on a question the captain must answer — it waits without blocking sends.
    if (pending.has(task.id) && !BUSY_STATES.has(task.state)) return true;
    const h = holds.get(task.id);
    if (!h) return false;
    if (now() <= h.until) return true;
    lapse(task.id, h);
    return false;
  }

  /** #1227: the hold ran out with no SessionStart(compact) (opencode has no such hook, or the compact errored) — resume delivery and tell the captain, once. */
  function lapse(taskId: string, h: Hold): void {
    if (!holds.delete(taskId)) return;
    h.lapsed = true;
    log(`crew-compact ${h.project}:${h.name}: hold lapsed (no SessionStart(compact) within ${Math.round(holdMs / 1000)}s) — delivery resumed`);
    if (!h.quiet) tell(h.project, `CREW COMPACT UNCONFIRMED [${h.project}:${h.name}] — no finish signal within ${Math.round(holdMs / 60_000)}min; sends to the crew resume now. Check the crew's pane if you need to be sure it compacted.`);
  }

  /** Drop a queued compact and release its send hold; false (and no log) when nothing was queued. */
  function cancel(project: string, name: string): { cancelled: boolean; running?: true } {
    let cancelled = false;
    let running = false;
    for (const [id, p] of [...pending]) if (p.project === project && p.name === name) { pending.delete(id); cancelled = true; }
    for (const [id, h] of [...holds]) {
      if (h.project !== project || h.name !== name) continue;
      // The module already runs the compact inside the session: it cannot be stopped. The hold ends on SessionStart / the result.
      if (h.viaPlugin) { log(`crew-compact ${project}:${name}: already running in the session — cannot be cancelled`); running = true; continue; }
      holds.delete(id);
      cancelled = true;
    }
    if (cancelled) log(`crew-compact ${project}:${name}: cancelled — delivery resumed`);
    return running && !cancelled ? { cancelled, running: true } : { cancelled };
  }

  /** PreCompact(trigger=manual) fired in the crew's session — a `/compact` typed by the daemon or by hand. */
  function compactBegin(project: string, taskId: string): void {
    compacting.set(taskId, { project, until: now() + timeoutMs });
    log(`crew-compact ${project}: manual compact started (task ${taskId.slice(0, 8)})`);
  }

  /** SessionStart(source=compact) arrived for this crew's session — the window is over. */
  function compactDone(taskId: string): void {
    const h = holds.get(taskId);
    if (h && holds.delete(taskId)) {
      log(`crew-compact ${h.project}:${h.name}: compact finished — delivery resumed`);
      if (!h.quiet) tell(h.project, `CREW COMPACT DONE [${h.project}:${h.name}] — the crew is compacted; sends to it resume now.`);
    }
    // #1089: a compact never emits `Stop`, yet other lifecycle sources leave the task `working`, so
    // close the turn here. Only a manual compact we saw start: an auto-compact inside a live turn
    // has no PreCompact(manual) and must leave the task working.
    const begun = compacting.get(taskId);
    if (!begun) return;
    compacting.delete(taskId);
    if (now() > begun.until) return;
    // Only a crew still reading `working` needs closing; an idle one has no turn-end to consume a pending reply.
    if (deps.tasks(begun.project).find((t) => t.id === taskId)?.state !== "working") return;
    log(`crew-compact ${begun.project}: compact turn closed (task ${taskId.slice(0, 8)})`);
    deps.endTurn?.(begun.project, taskId);
  }

  /**
   * t86: compact an idle crew now, through the module in its session and never by typing. `crew send` waits meanwhile.
   * Resolves with the reason when it did not happen; the caller has the record, so nobody else is told.
   */
  async function compactNow(project: string, taskId: string, keep: string): Promise<string | undefined> {
    const task = deps.tasks(project).find((t) => t.id === taskId);
    if (!task || task.state === "cancelled") return "the crew ended";
    if (task.operatorHold) return "the operator works in its tab";
    if (pending.has(taskId) || holds.has(taskId)) return "it is being compacted already";
    if (!deps.plugin) return "plugin control is off";
    const hold: Hold = { until: now() + holdMs, project, name: task.name ?? taskId.slice(0, 8), viaPlugin: true, quiet: true };
    holds.set(taskId, hold);
    const over = () => { if (holds.get(taskId) === hold) holds.delete(taskId); };
    try {
      const offer = await deps.plugin.offer({ role: "crew", taskId }, { verb: "compact", args: { instructions: keep } });
      if (!offer.picked) { over(); return offer.why === "off" ? "plugin control is off" : "no module answered in its session"; }
      compactBegin(project, taskId);
      const r = await offer.result;
      if (r.status === "done") { compactDone(taskId); return undefined; }
      compacting.delete(taskId);
      over();
      return r.reason ?? r.status;
    } catch (e) { over(); compacting.delete(taskId); return (e as Error).message; }
  }

  /** Say why a queued compact is still waiting, at most once a minute, so a stuck one is diagnosable. */
  function noteWaiting(p: Pending & { project: string; name: string }): void {
    if (p.lastNoteAt !== undefined && now() - p.lastNoteAt < 60_000) return;
    p.lastNoteAt = now();
    log(`crew-compact ${p.project}:${p.name}: still waiting (${p.lastReason})`);
  }

  /** A blocked crew may have asked and ended its turn, or have a dialog open: the record is the same, only the session knows. */
  function blockedAtPrompt(task: TaskRecord): boolean {
    if (task.state !== "blocked" || task.provider !== "claude") return false;
    const module = deps.plugin?.moduleState?.({ role: "crew", taskId: task.id });
    return module?.session?.status === "idle" && module.input !== "dialog";
  }

  async function tryOne(taskId: string, p: Pending & { project: string; name: string }): Promise<void> {
    const label = `${p.project}:${p.name}`;
    if (now() > p.deadline) {
      pending.delete(taskId);
      dropped(label, p.project, `timed out after ${Math.round(queueMaxMs / 60_000)}min waiting for an idle crew (last: ${p.lastReason ?? "busy"})`);
      return;
    }
    const task = deps.tasks(p.project).find((t) => t.id === taskId);
    if (!task || task.state === "cancelled") {
      pending.delete(taskId);
      dropped(label, p.project, "the crew ended");
      return;
    }
    if (task.operatorHold) {
      pending.delete(taskId);
      dropped(label, p.project, "the operator took over the crew");
      return;
    }
    // A terminal task can carry a stale pendingTool (the signal tool that ended it never got its
    // PostToolUse), so an open tool only counts while the task is live; the pane decides after that.
    const live = !TERMINAL_STATES.has(task.state);
    const busy = BUSY_STATES.has(task.state) && !blockedAtPrompt(task);
    if (busy || (live && (task.pendingTool || task.pendingMonitor))) {
      p.idlePolls = 0;
      p.moduleIdlePolls = 0;
      p.lastReason = busy ? `state-${task.state}` : "tool-open";
      noteWaiting(p);
      return;
    }
    // #1245: a claude crew whose in-session module answers takes the compact itself; the module waits
    // between turns, so idle polls come from task state alone (no screen read). Not picked ⇒ typed path below.
    if (deps.plugin && p.agent === "claude") {
      if (++p.moduleIdlePolls < IDLE_POLLS) return;
      let offer;
      try { offer = await deps.plugin.offer({ role: "crew", taskId }, { verb: "compact", args: { instructions: p.keep } }); }
      catch (e) { log(`crew-compact ${label}: plugin offer failed (${(e as Error).message}) — typed path`); }
      if (offer?.picked) {
        pending.delete(taskId);
        compactBegin(p.project, taskId);
        const hold: Hold = { until: now() + holdMs, project: p.project, name: p.name, viaPlugin: true };
        holds.set(taskId, hold);
        log(`crew-compact ${label}: sent via plugin`);
        // Settles after this tick: never awaited here. The module waits 2 min < hold 3 min < result timeout 10 min,
        // so a result normally lands while the hold is active; one after it lapsed gets a correction notice.
        void offer.result.then(
          (r) => r,
          (e: unknown) => ({ status: "failed" as const, reason: (e as Error)?.message ?? "plugin error" }),
        ).then((r) => {
          if (r.reason === REGISTRY_CLOSED) { log(`crew-compact ${label}: plugin control closed (daemon stopping) — no notice`); return; }
          const current = holds.get(taskId) === hold;
          if (r.status === "done") {
            compactDone(taskId);
            // SessionStart(compact) already released the hold with DONE: nothing more to say.
            if (hold.lapsed) {
              log(`crew-compact ${label}: plugin finished after the hold lapsed`);
              tell(p.project, `CREW COMPACT DONE (late) [${label}] — the module finished after the hold lapsed.`);
            }
            return;
          }
          compacting.delete(taskId);
          // SessionStart(compact) already released the hold with DONE: a NOT RUN now would contradict it, so log only.
          if (!current && !hold.lapsed) { log(`crew-compact ${label}: plugin ${r.status} after the hold ended — no notice`); return; }
          holds.delete(taskId);
          const why = (r.reason ?? r.status).replace(/\.$/, "");
          log(`crew-compact ${label}: plugin ${r.status} (${why}) — not compacted`);
          tell(p.project, `CREW COMPACT NOT RUN [${label}] — ${why}. The crew was NOT compacted; re-run 'squadrant crew compact ${p.project} ${p.name}' when you want it.`);
        });
        return;
      }
      // Never typed into a blocked crew: a dialog may have opened since. Ask the module again.
      if (task.state === "blocked") { p.moduleIdlePolls = 0; p.lastReason = "state-blocked"; noteWaiting(p); return; }
      if (offer) log(`crew-compact ${label}: plugin ${offer.why} — typed path`);
    }
    const surface = await resolveSurface(p.project, p.name);
    if (!surface) { p.lastReason = "no-surface"; noteWaiting(p); return; }
    const screen = await cmux.readPaneScreen(surface);
    // The Claude spinner regex is only meaningful on a Claude pane; other agents rely on task state.
    if (screen == null || (p.agent === "claude" && CC_WORKING_RE.test(screen))) {
      p.idlePolls = 0;
      p.lastReason = screen == null ? "unreadable" : "turn-in-flight";
      noteWaiting(p);
      return;
    }
    if (++p.idlePolls < IDLE_POLLS) return;
    try {
      const busy = p.agent === "claude" ? moduleInputDefer(deps.plugin, { role: "crew", taskId }) : undefined;
      if (busy) throw busy;
      await cmux.send(surface, p.keep ? `/compact ${p.keep}` : "/compact", { agent: p.agent, ...(p.draft.probe ? { probe: true } : {}) });
    } catch (e) {
      // #1087: Enter never confirmed — /compact may sit in the box. Not "sent": stay pending;
      // the draft guard defers further retries until the box clears, then the deadline applies.
      if (e instanceof SubmitUnconfirmed) {
        if (++p.unconfirmed >= MAX_UNCONFIRMED) {
          pending.delete(taskId);
          dropped(label, p.project, `/compact was typed but Enter never confirmed ${MAX_UNCONFIRMED} times (it may be sitting in the crew's input box — check the pane)`);
          return;
        }
        log(`crew-compact ${label}: /compact submit unconfirmed — still pending`);
        p.idlePolls = 0;
        p.lastReason = "submit-unconfirmed";
        noteWaiting(p);
        return;
      }
      if (!(e instanceof DeferDelivery)) throw e;
      // A prompt suggestion reads as a draft on the screen path; a stable one earns the liveness probe next time.
      p.draft.note(e);
      p.idlePolls = 0;
      // A draft verdict with content came from the screen parse; without content, from cmux's native input state.
      p.lastReason = e.reason === "draft" ? `draft (${e.draft === null ? "native" : "screen"})` : e.reason;
      noteWaiting(p);
      return;
    }
    // The hold persists until SessionStart(compact) (claude) or until it lapses (opencode has no such hook).
    holds.set(taskId, { until: now() + holdMs, project: p.project, name: p.name });
    pending.delete(taskId);
    log(`crew-compact ${label}: /compact sent`);
  }

  // Same overlap guard as captain-compact: an interval tick mid-send must not type /compact again.
  let ticking = false;
  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      for (const [id, m] of [...compacting]) if (now() > m.until) compacting.delete(id);
      for (const [id, h] of [...holds]) if (now() > h.until) lapse(id, h);
      for (const [taskId, p] of [...pending]) {
        try { await tryOne(taskId, p); }
        catch (e) { log(`crew-compact ${p.project}:${p.name}: ${(e as Error).message}`); }
      }
    } finally { ticking = false; }
  }

  /** #1306: the queue is in memory; a daemon that stops says what it will never run. */
  async function abandon(): Promise<void> {
    const lost = [...pending.values()];
    pending.clear();
    await Promise.all(lost.map((p) => dropped(`${p.project}:${p.name}`, p.project, "the daemon stopped before it ran")));
  }

  return { request, cancel, compactNow, abandon, tick, holdsCrew, hasPane, compactBegin, compactDone, pendingCount: () => pending.size };
}

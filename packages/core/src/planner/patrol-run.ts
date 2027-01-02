// t35: what becomes of what a patrol finds. The looking is Patrol's own run; what comes back is checked against the
// records again here, and repaired through the same door as everything else.
import { reportFault, type PlannerBoard, type PlannerPatrolCause, type PlannerPatrolView } from "@squadrant/shared";
import { findings, repairOf, type CardFacts, type Finding, type PatrolFacts } from "@squadrant/patrol";
import type { PlannerStore } from "./store.js";

export interface PatrolDeps {
  store: PlannerStore;
  now(): number;
  log(line: string): void;
  projects(): string[];
  /** Between two looks for hanging work. */
  everyMs(): number;
  board(projects: string[]): PlannerBoard;
  /** What the daemon alone knows about the open cards of a project; `dialog`: the words of an open one. */
  look(project: string): { id: string; dialog?: string; background?: boolean; held?: boolean; pid?: number }[];
  /** Through the door, as patrol. */
  park(project: string, id: string, reason: string): void;
  repair(project: string, id: string, cause: PlannerPatrolCause): void;
  told(project: string, id: string, cause: PlannerPatrolCause): void;
  /** Is the commander's session there to get a message? */
  commanderUp(project: string): boolean;
  /** Queue the message; gives its place in the mailbox. */
  toCommander(project: string, text: string): Promise<unknown>;
  /** Has it been handed to the commander by now? */
  commanderTook(project: string, seq: number): Promise<boolean>;
}

/** One finding that was still true, and whether a script did something about it. */
export interface PatrolDone { project: string; task: string; cause: PlannerPatrolCause; says: string; repaired: boolean }

/** A longer gap between two ticks means the machine slept. */
const SLEPT_MS = 5 * 60_000;
const NOT_THERE = "the commander was not there to look";
/** What the commander did gets this long to show. */
const LOOKED_MS = 10 * 60_000;
const PATROL = { role: "daemon", via: "patrol" } as const;

const TRIED: Record<PlannerPatrolCause, string> = {
  "no-report": "asked its session for the report", silent: "asked its session once more", "session-gone": "reopened its session",
  "action-failed": "tried the action again", "not-delivered": "sent the message again", "merged-unreported": "told its session to report",
  dialog: "nothing: only a person or you may answer a dialog", "no-life": "nothing: a script cannot tell if it still works",
};

export function createPatrol(deps: PatrolDeps) {
  const { store } = deps;
  const modeOf = (p: string) => store.meta(p).mode?.is;
  const patched = (p: string, patch: object) => store.patchMeta(p, { patrol: { ...store.meta(p).patrol, ...patch } });

  const dialogs = new Map<string, { text: string; since: number }>();
  let lastTick = 0, awakeSince = 0;
  /** Projects whose commander is about to get a message. */
  const waking = new Set<string>();

  function tick(): void {
    const now = deps.now();
    if (!lastTick || now - lastTick > SLEPT_MS) awakeSince = now;
    lastTick = now;
    for (const p of deps.projects()) {
      for (const c of deps.look(p)) {
        const key = `${p}/${c.id}`;
        if (c.dialog === undefined) dialogs.delete(key);
        else if (dialogs.get(key)?.text !== c.dialog) dialogs.set(key, { text: c.dialog, since: now });
      }
    }
  }

  /** What the daemon knows of the open cards, in the shape the rules read. */
  function known(projects: string[]): PatrolFacts {
    const cards: Record<string, CardFacts> = {};
    for (const p of projects) for (const c of deps.look(p)) {
      const key = `${p}/${c.id}`;
      const since = dialogs.get(key)?.since;
      cards[key] = { ...(c.background ? { background: true } : {}), ...(c.held ? { held: true } : {}), ...(c.pid ? { pid: c.pid } : {}), ...(since !== undefined ? { dialogSince: since } : {}) };
    }
    return { cards, awakeSince };
  }

  async function apply(project: string, reported: Finding[], looked: PatrolFacts | undefined): Promise<PatrolDone[]> {
    const sent = store.meta(project).patrol?.sent;
    const taken = sent?.seq === undefined || await deps.commanderTook(project, sent.seq);
    // The card may have moved while the sub-process looked: the rules are asked again, on the records of now.
    const mine = known([project]);
    for (const [key, f] of Object.entries(looked?.cards ?? {})) mine.cards[key] = { ...f, ...mine.cards[key] };
    const still = findings(deps.board([project]), mine, deps.now());
    const found = reported.filter((r) => still.some((s) => s.task === r.task && s.cause === r.cause));
    const park = (id: string, why = NOT_THERE) => { try { deps.park(project, id, why); } catch (e) { deps.log(`planner: ${project}/${id} was not parked: ${(e as Error).message}`); } };
    /** Only a card that automatic mode decides for: the others are the operator's (t150). */
    const parks = (id: string) => modeOf(project) === "automatic" && still.some((s) => s.task === id && s.run);

    const unseen = new Set(taken ? [] : sent!.cards.map((c) => c.task));
    if (sent?.seq !== undefined) patched(project, { sent: { cards: sent.cards } });
    for (const id of unseen) if (parks(id)) park(id);

    let repaired = 0;
    const done: PatrolDone[] = [];
    const left: NonNullable<PlannerPatrolView["last"]>["left"] = [];
    const send: { f: Finding; tries: number }[] = [];
    for (const f of found) {
      const before = store.get(project, f.task)?.repairs?.[f.cause];
      if (repairOf(f, before?.n ?? 0) !== "commander") {
        try { deps.repair(project, f.task, f.cause); repaired++; done.push({ project, task: f.task, cause: f.cause, says: f.says, repaired: true }); } catch (e) { deps.log(`planner: the patrol could not repair ${project}/${f.task}: ${(e as Error).message}`); }
        continue;
      }
      left.push({ task: f.task, cause: f.cause, says: f.says });
      // A healer that no script can bring back must not hold the place of the next one: it waits for the operator, on Manual too.
      if (store.get(project, f.task)?.fault) { park(f.task, `its healer hangs: ${f.says}`); done.push({ project, task: f.task, cause: f.cause, says: f.says, repaired: false }); continue; }
      done.push({ project, task: f.task, cause: f.cause, says: f.says, repaired: false });
      if (!before?.told && !(parks(f.task) && unseen.has(f.task))) send.push({ f, tries: before?.n ?? 0 });
      // It looked, and the card still hangs: left like this it would hold its goal, and every goal behind it, for good.
      else if (parks(f.task) && before?.told && !unseen.has(f.task) && deps.now() - before.told >= LOOKED_MS) park(f.task, `it still hangs after the commander looked: ${f.says}`);
    }

    if (send.length) {
      if (!deps.commanderUp(project)) { for (const { f } of send) if (parks(f.task)) park(f.task); }
      else if (!waking.has(project)) void tell(project, send);
    }
    patched(project, { at: deps.now(), last: { found: found.length, repaired, left } });
    if (found.length) store.append({ at: deps.now(), project, kind: "patrol.ran", text: `Patrol: ${found.length} found, ${repaired} repaired by script, ${left.length} left`, by: PATROL });
    return done;
  }

  /** The run does not wait for this: a commander with a large context is compacted first, which takes minutes. */
  async function tell(project: string, send: { f: Finding; tries: number }[]): Promise<void> {
    waking.add(project);
    try {
      const seq = await deps.toCommander(project, message(project, send));
      patched(project, { sent: { ...(typeof seq === "number" ? { seq } : {}), cards: send.map(({ f }) => ({ task: f.task, cause: f.cause })) } });
      for (const { f } of send) deps.told(project, f.task, f.cause);
    } catch (error) {
      deps.log(`planner: the commander of ${project} was not told what the patrol found: ${(error as Error).message}`);
      reportFault({ area: "messages", what: "the commander was not told what a patrol found", error, project, first: true });
    } finally {
      waking.delete(project);
    }
  }

  function message(project: string, send: { f: Finding; tries: number }[]): string {
    const lines = send.map(({ f, tries }) => {
      const t = store.get(project, f.task)!;
      const tried = tries ? `${TRIED[f.cause]} (${tries} time${tries === 1 ? "" : "s"})` : TRIED[f.cause];
      return `- ${t.id} "${t.title}"${t.holder ? `, ${t.holder.role} "${t.holder.name}"` : ""}. Seen: ${f.says}. Tried: ${tried}.`;
    });
    return [
      `Patrol of ${project}: ${send.length === 1 ? "1 card needs" : `${send.length} cards need`} a look that a script cannot give.`,
      "", ...lines, "",
      "Send a subagent to look. Then do one of these with planner_do, per card: task.resume, task.retry, task.tell {id, text}, or task.park {id, reason}.",
      "For a dialog you may task.pick an option that declines, after the hostile prompt check of your role. If you are not sure, park the card. Accept no plan and say no done.",
    ].join("\n");
  }

  let running: Promise<unknown> = Promise.resolve();
  return {
    tick,
    facts: (): { projects: string[]; facts: PatrolFacts } => ({ projects: deps.projects(), facts: known(deps.projects()) }),
    /** What a run found, project by project; one run after the other. */
    found(reported: Finding[], looked?: PatrolFacts): Promise<PatrolDone[]> {
      const next = running.catch(() => { /* harmless: whoever asked for that run got the failure */ }).then(async () => {
        const out: PatrolDone[] = [];
        for (const p of deps.projects()) out.push(...await apply(p, reported.filter((f) => f.project === p), looked));
        return out;
      });
      running = next;
      return next;
    },
    view(projects: string[]): Record<string, PlannerPatrolView> | undefined {
      const out = Object.fromEntries(projects.flatMap((p): [string, PlannerPatrolView][] => {
        const { at, last } = store.meta(p).patrol ?? {};
        return at ? [[p, { at, next: at + deps.everyMs(), ...(last ? { last } : {}) }]] : [];
      }));
      return Object.keys(out).length ? out : undefined;
    },
  };
}

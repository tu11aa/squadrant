// t35: when a patrol runs, and what becomes of what it finds. The looking is a sub-process with a time limit, so
// that nothing the daemon waits for can block it; what comes back is checked against the records again.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PlannerBoard, PlannerPatrolCause, PlannerPatrolView } from "@squadrant/shared";
import { findings, repairOf, type CardFacts, type Finding, type PatrolFacts } from "@squadrant/patrol";
import type { PlannerStore } from "./store.js";
import { endLeftover, runCommand } from "./workflow.js";

/** The environment variable that names the file with what only the daemon knows. */
export const PATROL_FACTS_ENV = "SQUADRANT_PATROL_FACTS";

export interface PatrolDeps {
  store: PlannerStore;
  stateRoot: string;
  now(): number;
  log(line: string): void;
  projects(): string[];
  settings(): { everyMs: number; limitMs: number };
  board(projects: string[]): PlannerBoard;
  /** What the daemon alone knows about the open cards of a project; `dialog`: the words of an open one. */
  look(project: string): { id: string; dialog?: string; background?: boolean; pid?: number }[];
  /** The shell line of the sub-process; undefined while the daemon cannot run one. */
  command(projects: string[]): string | undefined;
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
  toOperator(project: string, task: string | undefined, text: string): void;
}

/** Sessions are not heard from right after a start of the daemon. */
const SETTLE_AFTER_BOOT_MS = 60_000;
/** A longer gap between two ticks means the machine slept. */
const SLEPT_MS = 5 * 60_000;
const FAILURES_TOLD = 3;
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
  const dir = () => join(deps.stateRoot, "_planner");
  const modeOf = (p: string) => store.meta(p).mode?.is;
  const patched = (p: string, patch: object) => store.patchMeta(p, { patrol: { ...store.meta(p).patrol, ...patch } });
  const event = (project: string, kind: "patrol.ran" | "patrol.failed", text: string) => store.append({ at: deps.now(), project, kind, text, by: PATROL });

  const asked = new Set<string>();
  const dialogs = new Map<string, { text: string; since: number }>();
  let running: { projects: string[]; stop: AbortController } | undefined;
  let bootAt: number | undefined, lastTick = 0, awakeSince = 0, failures = 0, leaving = false;

  function tick(): void {
    const now = deps.now();
    if (bootAt === undefined) bootAt = awakeSince = now;
    else if (now - lastTick > SLEPT_MS) awakeSince = now;
    lastTick = now;
    for (const p of deps.projects()) {
      if (!modeOf(p)) continue;
      for (const c of deps.look(p)) {
        const key = `${p}/${c.id}`;
        if (c.dialog === undefined) dialogs.delete(key);
        else if (dialogs.get(key)?.text !== c.dialog) dialogs.set(key, { text: c.dialog, since: now });
      }
    }
    launch(now - bootAt >= SETTLE_AFTER_BOOT_MS);
  }

  /** What the daemon knows of the open cards, in the shape the rules read. */
  function known(projects: string[]): PatrolFacts {
    const cards: Record<string, CardFacts> = {};
    for (const p of projects) for (const c of deps.look(p)) {
      const key = `${p}/${c.id}`;
      const since = dialogs.get(key)?.since;
      cards[key] = { ...(c.background ? { background: true } : {}), ...(c.pid ? { pid: c.pid } : {}), ...(since !== undefined ? { dialogSince: since } : {}) };
    }
    return { cards, awakeSince };
  }

  /** Start one, when one is asked for or due. Never two at once. */
  function launch(due: boolean): void {
    if (running || leaving) return;
    const now = deps.now();
    const { everyMs, limitMs } = deps.settings();
    const projects = deps.projects().filter((p) => modeOf(p) && (asked.has(p) || (due && now - (store.meta(p).patrol?.at ?? 0) >= everyMs)));
    const command = projects.length ? deps.command(projects) : undefined;
    if (!command) return;
    for (const p of projects) { asked.delete(p); patched(p, { at: now }); }
    const run = running = { projects, stop: new AbortController() };
    const logFile = join(dir(), "patrol.log");
    const factsFile = join(dir(), "patrol-facts.json");
    const carry = async () => {
      mkdirSync(dir(), { recursive: true });
      writeFileSync(factsFile, JSON.stringify(known(projects)), { mode: 0o600 });
      await runCommand(command, { cwd: dir(), env: { [PATROL_FACTS_ENV]: factsFile }, timeoutMs: limitMs, logFile, signal: run.stop.signal, onStart: (proc) => patched(projects[0], { proc }) });
      const line = readFileSync(logFile, "utf-8").split("\n").reverse().find((l) => l.startsWith('{"findings"'));
      if (!line) throw new Error("it printed no findings");
      const out = JSON.parse(line) as { findings: Finding[]; facts?: PatrolFacts };
      failures = 0;
      for (const p of projects) if (modeOf(p)) await apply(p, out.findings.filter((f) => f.project === p), out.facts);
    };
    const failed = (e: Error) => {
      if (leaving) return;
      const why = e.message.slice(0, 300);
      deps.log(`planner: the patrol failed: ${why}`);
      for (const p of projects) {
        patched(p, { last: { found: 0, repaired: 0, left: [], failed: why } });
        event(p, "patrol.failed", `Patrol failed: ${why}`);
      }
      if (++failures === FAILURES_TOLD) deps.toOperator(projects[0], undefined, `The patrol failed ${FAILURES_TOLD} times in a row, so hanging work is not looked for. Last: ${why}`);
    };
    void carry().catch(failed).finally(() => { patched(projects[0], { proc: undefined }); running = undefined; })
      .catch((e: Error) => deps.log(`planner: after the patrol: ${e.message}`));
  }

  async function apply(project: string, reported: Finding[], looked: PatrolFacts | undefined): Promise<void> {
    const sent = store.meta(project).patrol?.sent;
    const taken = sent?.seq === undefined || await deps.commanderTook(project, sent.seq);
    // The card may have moved while the sub-process looked: the rules are asked again, on the records of now.
    const mine = known([project]);
    for (const [key, f] of Object.entries(looked?.cards ?? {})) mine.cards[key] = { ...f, ...mine.cards[key] };
    const still = findings(deps.board([project]), mine, deps.now());
    const found = reported.filter((r) => still.some((s) => s.task === r.task && s.cause === r.cause));
    const park = (id: string, why = NOT_THERE) => { try { deps.park(project, id, why); } catch (e) { deps.log(`planner: ${project}/${id} was not parked: ${(e as Error).message}`); } };
    const parks = modeOf(project) === "automatic";

    const unseen = new Set(taken ? [] : sent!.cards.map((c) => c.task));
    if (sent?.seq !== undefined) patched(project, { sent: { cards: sent.cards } });
    if (parks) for (const id of unseen) if (still.some((s) => s.task === id)) park(id);

    let repaired = 0;
    const left: NonNullable<PlannerPatrolView["last"]>["left"] = [];
    const send: { f: Finding; tries: number }[] = [];
    for (const f of found) {
      const before = store.get(project, f.task)?.repairs?.[f.cause];
      if (repairOf(f, before?.n ?? 0) !== "commander") {
        try { deps.repair(project, f.task, f.cause); repaired++; } catch (e) { deps.log(`planner: the patrol could not repair ${project}/${f.task}: ${(e as Error).message}`); }
        continue;
      }
      left.push({ task: f.task, cause: f.cause, says: f.says });
      if (!before?.told && !(parks && unseen.has(f.task))) send.push({ f, tries: before?.n ?? 0 });
      // It looked, and the card still hangs: left like this it would hold its goal, and every goal behind it, for good.
      else if (parks && before?.told && !unseen.has(f.task) && deps.now() - before.told >= LOOKED_MS) park(f.task, `it still hangs after the commander looked: ${f.says}`);
    }

    if (send.length) {
      if (!deps.commanderUp(project)) { if (parks) for (const { f } of send) park(f.task); }
      else {
        const seq = await deps.toCommander(project, message(project, send));
        patched(project, { sent: { ...(typeof seq === "number" ? { seq } : {}), cards: send.map(({ f }) => ({ task: f.task, cause: f.cause })) } });
        for (const { f } of send) deps.told(project, f.task, f.cause);
      }
    }
    patched(project, { last: { found: found.length, repaired, left } });
    if (found.length) event(project, "patrol.ran", `Patrol: ${found.length} found, ${repaired} repaired by script, ${left.length} left`);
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

  return {
    tick,
    /** "Run now". While one runs, the next follows it. */
    now(project: string): void { asked.add(project); launch(false); },
    view(projects: string[]): Record<string, PlannerPatrolView> | undefined {
      const out = Object.fromEntries(projects.filter(modeOf).map((p): [string, PlannerPatrolView] => {
        const { at, last } = store.meta(p).patrol ?? {};
        return [p, { ...(at ? { at, next: at + deps.settings().everyMs } : {}), ...(running?.projects.includes(p) ? { running: true as const } : {}), ...(last ? { last } : {}) }];
      }));
      return Object.keys(out).length ? out : undefined;
    },
    /** A daemon that was killed could not end its patrol. */
    boot(): void {
      for (const p of deps.projects()) {
        const proc = store.meta(p).patrol?.proc;
        if (!proc) continue;
        if (endLeftover(proc)) deps.log("planner: ended a patrol left from before");
        patched(p, { proc: undefined });
      }
    },
    stop(): void { leaving = true; running?.stop.abort(); },
  };
}

// One run of Patrol: it looks, does the workarounds, and ends. It works with the daemon down, because what it needs
// from others is handed in and nothing of it goes through the daemon unless the daemon answers.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { patrolInbox, patrolRoot, reportDamaged, writeFileAtomicSync, type FaultEntry, type PlannerPatrolCause, type TaskRecord } from "@squadrant/shared";
import { crewFindings, type CrewFacts, type CrewFinding } from "./crew-hang.js";
import { createFaults } from "./faults.js";
import { keepRunning, type KeepState } from "./keep.js";
import { isOverloaded, type Probe } from "./probe.js";
import { countRefusals, type Refusal } from "./refusals.js";
import { countRepeats, type Repeats } from "./repeats.js";
import { collect, type Cursors } from "./sources.js";
import { followDevelop, type FollowDeps } from "./update.js";

export interface TakenBack { bad: string; back: string; /** The daemon answers on it. */ answers: boolean }

export interface Hanging { project: string; task: string; cause: string; says: string; repaired: boolean }

export interface RunDeps {
  stateRoot: string;
  daemonLog: string;
  version?: string;
  now(): number;
  log(line: string): void;
  on(): boolean;
  /** Between two looks for hanging work. */
  everyMs(): number;
  daemon: {
    job(): { registered: boolean; runs?: number; pid?: number; asked?: boolean };
    answers(): Promise<Probe>;
    /** How full the machine is. */
    load(): { load: number; cores: number };
    /** An update or a restart is under way. */
    busy(): boolean;
    restart(): void | Promise<void>;
    /** Put the build back that ran before the last update, and restart the daemon on it. Nothing: there is none to take back. */
    takeBack(why: string): Promise<TakenBack | undefined>;
  };
  /** This Mac follows develop. */
  follow: Omit<FollowDeps, "stateRoot" | "now">;
  /** The copy of Patrol that launchd runs. It is not part of the installed build, so a build that breaks Patrol does not stop this one. */
  own: {
    /** What tells one installed build from another; nothing: none is known. */
    build(): string | undefined;
    /** Take the installed build's Patrol, after a trial. Gives what was wrong with it. */
    adopt(): Promise<string | undefined>;
  };
  /** Tell the operator, without the daemon. */
  notify(text: string): void | Promise<void>;
  /** Is there a network? Without one the agents can do nothing, so what stands still does not hang. */
  online(): Promise<boolean>;
  /** The hanging cards: looked for, checked and repaired by the daemon. Nothing before `since` counts. */
  look(since: number): Promise<Hanging[]>;
  /** Crew records of the projects without the commander. */
  crews(): TaskRecord[] | Promise<TaskRecord[]>;
  crewFacts(r: TaskRecord): CrewFacts;
  tellCaptain(project: string, text: string): Promise<void>;
}

export interface RunState {
  /** When the last run ended. */
  at: number;
  /** Since when the machine is awake and has a network. */
  awakeSince: number;
  /** The last run found no network: hanging work is not looked for. */
  offline?: true;
  cursors?: Cursors;
  keep?: KeepState;
  lookedAt?: number;
  /** Crew findings a captain has been told of. */
  told: string[];
  /** What said no to the work of the last days. */
  refusals?: Refusal[];
  /** How often each kind of log line came. */
  repeats?: Repeats;
  /** Since when the installed build runs without trouble, and the one whose Patrol was tried last. */
  good?: { build: string; since: number };
  tried?: string;
  last: { at: number; ms: number; found: number; did: string[] };
}

export type RunResult = { joined: true } | { joined?: false; off?: true; found: number; did: string[] };

/** A lock older than this is from a run that is gone, whatever its process number says. */
const LOCK_MS = 10 * 60_000;
const SLEPT_MS = 3 * 60_000;
/** The installed build has to run this long without trouble before Patrol takes its own copy from it. */
const GOOD_MS = 10 * 60_000;
const SLOW = "the daemon answers too slowly: the machine is overloaded";
/** The words of the board for what hangs. */
const CAUSES: Record<PlannerPatrolCause, string> = {
  "no-report": "nothing reported", silent: "no report, also after it was asked", "session-gone": "session closed, failed or stalled",
  "action-failed": "an action failed", "not-delivered": "last message not delivered", "merged-unreported": "PR merged, nobody reported",
  dialog: "a dialog is open", "no-life": "no sign of life for an hour",
};
const hangs = (cause: string) => `a card hangs: ${CAUSES[cause as PlannerPatrolCause] ?? cause}`;

const stateFile = (root: string) => join(patrolRoot(root), "run-state.json");
export const runLockFile = (root: string): string => join(patrolRoot(root), "run.lock");
export function readRunState(root: string): RunState | undefined {
  try { return JSON.parse(readFileSync(stateFile(root), "utf-8")) as RunState; } catch (e) { reportDamaged("patrol", stateFile(root), e, { stateRoot: root }); return undefined; }
}

function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { /* harmless: an error is the answer: the process is gone */ return false; } }

/** Never two at once: gives the way to let go, or nothing while another process holds it. */
export function takeLock(file: string, ms = LOCK_MS): (() => void) | undefined {
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" });
      return () => rmSync(file, { force: true });
    } catch {
      // harmless: there is a lock already, and whether its run still lives is looked at here
      let held: { pid: number; at: number } | undefined;
      try { held = JSON.parse(readFileSync(file, "utf-8")) as { pid: number; at: number }; } catch { /* harmless: a damaged lock counts as a stale one */ }
      if (held && Date.now() - held.at < ms && alive(held.pid)) return undefined;
      rmSync(file, { force: true });
    }
  }
  return undefined;
}

/**
 * Off means nothing is collected: the next run starts at the end of every file, with an empty inbox, and no gap of
 * the time off counts for the daemon, the crews or the late run.
 */
export function forgetRun(root: string, now = Date.now()): void {
  for (const d of [patrolInbox(root), join(patrolRoot(root), "told")]) rmSync(d, { recursive: true, force: true });
  if (!existsSync(stateFile(root))) return;
  const was = readRunState(root);
  const state: RunState = { at: now, awakeSince: now, told: was?.told ?? [], last: was?.last ?? { at: now, ms: 0, found: 0, did: [] } };
  writeFileAtomicSync(stateFile(root), JSON.stringify(state), 0o600);
}

export async function runPatrol(d: RunDeps, o: { now?: boolean } = {}): Promise<RunResult> {
  if (!d.on()) {
    forgetRun(d.stateRoot, d.now());
    return { off: true, found: 0, did: [] };
  }
  const free = takeLock(runLockFile(d.stateRoot));
  if (!free) return { joined: true };
  try {
    return await run(d, o);
  } finally {
    free();
  }
}

async function run(d: RunDeps, o: { now?: boolean }): Promise<RunResult> {
  const started = d.now();
  const was = readRunState(d.stateRoot);
  const ask = () => d.online().catch(() => /* harmless: when nobody can say, it counts as online */ true);
  let asked = ask();
  const faults = createFaults(d.stateRoot);
  const did: string[] = [];
  let found = 0;
  const add = (e: Omit<FaultEntry, "at">, at = d.now(), lines?: string[]) => {
    const f = faults.add({ at, ...e }, { ...(lines ? { lines } : {}), ...(d.version ? { version: d.version } : {}) });
    found++;
    return f;
  };
  /** One part that fails must not take the others with it. */
  const part = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      const err = e as Error;
      d.log(`patrol: ${name} failed: ${err.message}`);
      add({ area: "patrol", what: `Patrol could not ${name}: ${err.message}`, error: { name: err.name, message: err.message, ...(err.stack ? { stack: err.stack } : {}) }, first: true });
    }
  };

  // ── keeping squadrant running, before anything else ──
  let keep = was?.keep;
  let answers = false;
  let able = false;
  await part("keep the daemon running", async () => {
    const probe = await d.daemon.answers();
    answers = probe.answer === "answered";
    const job = d.daemon.job();
    const machine = d.daemon.load();
    const busy = d.daemon.busy();
    const k = keepRunning(keep, {
      now: d.now(), registered: job.registered, answers, busy, late: probe.late, timedOut: probe.answer === "timeout", overloaded: isOverloaded(machine),
      ...(job.runs !== undefined ? { runs: job.runs } : {}), ...(job.pid !== undefined ? { pid: job.pid } : {}), ...(job.asked ? { asked: true } : {}),
    });
    keep = k.state;
    able = answers && !busy && !k.loop && !isOverloaded(machine);
    const silent = { area: "daemon" as const, what: "the daemon did not answer", first: true };
    for (const w of k.do) {
      if (w === "restart") {
        did.push("restarted the daemon");
        add(silent);
        await d.daemon.restart();
      } else if (w === "slow") {
        add({ area: "daemon", what: SLOW, first: true }, d.now(), [`load ${Math.round(machine.load * 10) / 10} on ${machine.cores} cores, daemon process ${job.pid}`]);
      } else if (w === "repaired") {
        const f = faults.all().find((x) => x.area === "daemon" && x.title === silent.what);
        if (f) faults.repaired(f.id, "restarted the daemon", d.now());
      } else {
        const loop = k.loop;
        const f = add(loop ? { area: "daemon", what: "the daemon starts again and again", first: true } : silent);
        // An update can be the reason: the build before goes back in, before anybody has to do something.
        const says = loop ? "the daemon kept crashing" : "the daemon did not answer";
        let taken: TakenBack | undefined;
        await part("take the last update back", async () => { taken = await d.daemon.takeBack(says); });
        if (taken) {
          did.push("took the last update back");
          // The swap and the restart held this process up, so the answer from before may only have come too late.
          asked = ask();
          // One problem, one healer: the fault of the update has both versions.
          if (taken.answers) faults.repaired(f.id, "took the last update back", d.now());
          add({ area: "update", what: `an update was taken back: ${says}`, first: true }, d.now(), [`${taken.bad} was installed, ${taken.back} is back`]);
          await d.notify(`squadrant ${taken.bad} was taken back: ${says}. ${taken.back} ${taken.answers ? "runs again" : "is installed again, and does not answer yet"}. Updating is stopped. See: squadrant patrol status`);
          // It is another daemon now. Does that one not come up either, the operator is told as always.
          keep = { at: d.now(), silent: 0, restarts: 0, told: false, starts: [], own: true, ...(job.runs !== undefined ? { runs: job.runs } : {}) };
          continue;
        }
        did.push("told the operator");
        await d.notify(loop
          ? "squadrant's daemon keeps starting again (crash loop). Restarting it does not help. See: squadrant patrol list"
          : "squadrant's daemon does not answer, and restarting it did not help. See: squadrant patrol list");
      }
    }
  });

  // ── collecting ──
  let cursors = was?.cursors;
  let refusals = was?.refusals ?? [];
  let repeats = was?.repeats ?? {};
  await part("read the faults", async () => {
    const c = collect({ stateRoot: d.stateRoot, daemonLog: d.daemonLog, ...(cursors ? { cursors } : {}), now: d.now(), ...(d.version ? { version: d.version } : {}) });
    for (const s of c.seen) { faults.add(s.entry, { ...(s.lines ? { lines: s.lines } : {}), ...(s.version ? { version: s.version } : {}) }); found++; }
    const { kept, many } = countRefusals(refusals, c.refusals, d.now());
    for (const r of many) add({ area: "done-steps", what: `the same refusal on many cards: ${r.said}`, project: r.project, task: r.task, look: "cards" }, r.at, [`card ${r.task}: ${r.text}`]);
    const lines = countRepeats(repeats, c.plain);
    for (const r of lines.often) add({ area: r.area, what: r.what, raw: true, ...(r.repair ? { first: true } : { look: "line" as const }) }, r.at, [r.line]);
    c.done();
    cursors = c.cursors;
    refusals = kept;
    repeats = lines.kept;
  });

  // ── this Mac follows develop ──
  const online = await asked;
  await part("follow develop", async () => {
    const says = await followDevelop({ ...d.follow, stateRoot: d.stateRoot, now: d.now }, able && online, d.notify);
    if (says) did.push(says);
  });

  // ── its own copy ──
  let good = was?.good, tried = was?.tried;
  await part("keep its own copy", async () => {
    const build = d.own.build();
    const trouble = !able || !!keep?.starts.length || !!keep?.restarts;
    if (!build || trouble || good?.build !== build || started - was!.at > SLEPT_MS) good = build && !trouble ? { build, since: d.now() } : undefined;
    else if (d.now() - good.since >= GOOD_MS && tried !== build) {
      tried = build;
      const wrong = await d.own.adopt();
      if (wrong) add({ area: "patrol", what: "the installed build's Patrol does not run, so the copy from before stays", first: true }, d.now(), [`build ${build}`, ...wrong.split("\n").slice(-20)]);
    }
  });

  // ── hanging work ──
  // A new installation may look back; after a sleep, or without a network, nothing is older than its end.
  const awakeSince = !was && online ? 0 : !was || !online || started - was.at > SLEPT_MS ? started : was.awakeSince;
  let lookedAt = was?.lookedAt;
  let told = was?.told ?? [];
  if (online && (o.now || !lookedAt || d.now() - lookedAt >= d.everyMs())) {
    lookedAt = d.now();
    if (answers) {
      await part("look at the hanging cards", async () => {
        const hanging = await d.look(awakeSince);
        const at = d.now();
        for (const h of hanging.filter((x) => x.repaired)) {
          const f = add({ area: "planner", what: hangs(h.cause), project: h.project, task: h.task, first: true }, at);
          faults.repaired(f.id, `${h.project} ${h.task}: ${h.says}`, at);
          did.push(`repaired ${h.project} ${h.task}`);
        }
        for (const h of hanging.filter((x) => !x.repaired)) add({ area: "planner", what: hangs(h.cause), project: h.project, task: h.task, first: true }, at + 1);
      });
    }
    await part("look at the crews", async () => {
      const key = (f: CrewFinding) => `${f.project}/${f.id}/${f.cause}/${f.since}`;
      const crews = await d.crews();
      const seen = new Map(crews.map((r) => [r, d.crewFacts(r)]));
      const all = crewFindings(crews, (r) => seen.get(r)!, d.now(), awakeSince);
      const fresh = all.filter((f) => !told.includes(key(f)));
      for (const project of new Set(fresh.map((f) => f.project))) {
        const mine = fresh.filter((f) => f.project === project);
        for (const f of mine.filter((x) => x.cause === "no-life")) add({ area: "crews", what: "a crew hangs: no sign of life", project, task: f.id, first: true });
        await d.tellCaptain(project, [
          `Patrol: ${mine.length === 1 ? "1 crew needs" : `${mine.length} crews need`} a look that a script cannot give.`,
          "",
          ...mine.map((f) => `- ${f.name}: ${f.says}.`),
          "",
          `Look with 'squadrant crew read ${project} <name>', then answer it, send it on or close it.`,
        ].join("\n"));
        did.push(`told the captain of ${project}`);
      }
      // One message per hang: it is remembered while the crew's last sign is the same, also over a sleep or a busy moment.
      const standing = crewFindings(crews, (r) => ({ ...seen.get(r), working: false }), d.now());
      told = standing.map(key).filter((k) => told.includes(k) || fresh.some((f) => key(f) === k));
    });
  }

  const at = d.now();
  const state: RunState = { at, awakeSince, ...(online ? {} : { offline: true as const }), ...(cursors ? { cursors } : {}), ...(keep ? { keep } : {}), ...(lookedAt ? { lookedAt } : {}), told, ...(refusals.length ? { refusals } : {}), ...(Object.keys(repeats).length ? { repeats } : {}), ...(good ? { good } : {}), ...(tried ? { tried } : {}), last: { at, ms: at - started, found, did } };
  writeFileAtomicSync(stateFile(d.stateRoot), JSON.stringify(state), 0o600);
  return { found, did };
}

/** Patrol watches, the daemon watches Patrol: should the daemon start it? Once per time it stopped. */
export function watchPatrol(o: { lastRunAt?: number; awakeSince: number; now: number; startedFor?: number }): boolean {
  const LATE = 10 * 60_000;
  return o.now - Math.max(o.lastRunAt ?? 0, o.awakeSince) >= LATE && (o.startedFor === undefined || o.startedFor !== (o.lastRunAt ?? 0));
}

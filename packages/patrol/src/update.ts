// This Mac follows develop: when the build of the newest merges may be installed, what is written down about it, and
// when the build before is taken back. The installing itself is `squadrant update --develop`, handed in by the CLI.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { patrolRoot, reportDamaged, reportFault, writeFileAtomicSync } from "@squadrant/shared";

const HOUR = 3_600_000;
const LOOK_MS = 5 * 60_000;
/** At most one restart of the daemon for an update in this time. */
export const RESTART_EVERY_MS = 4 * HOUR;
/** An update that waits this long is told to the operator, once. */
const WAITS_LONG_MS = 24 * HOUR;
/** An update older than this is not what broke the daemon now. */
const TAKE_BACK_MS = 24 * HOUR;
/** A commit that could not be built or installed is tried again after an hour, three times at most. */
const TRY_AGAIN_MS = HOUR;
const TRIES = 3;
const LOG_MAX = 60;

export interface UpdateState {
  /** The last look at develop, and the commit it found. */
  lookedAt?: number;
  newest?: string;
  /** Starts for a commit that has not been installed. */
  tried?: { commit: string; at: number; n: number };
  /** It changes the daemon, and something is in the way of a restart. */
  waits?: { commit: string; since: number; why: string; told?: true };
  /** The last update that was installed. `captains`: projects whose captain ran then, on the code of before. */
  last?: { at: number; from: string; to: string; daemon: boolean; captains: string[] };
  restartedAt?: number;
  /** `bad` was taken back and `back` runs instead: nothing is updated until the operator says so. */
  stopped?: { at: number; bad: string; back: string; why: string };
  /** The commit that was taken back. It is never installed again by itself, also after the operator said to go on. */
  bad?: string;
  /** What happened, for the report of a day. */
  log?: { at: number; text: string }[];
}

export interface Installed { version: string; npm: boolean }

const file = (root: string) => join(patrolRoot(root), "update.json");

export function readUpdateState(root: string): UpdateState {
  try { return JSON.parse(readFileSync(file(root), "utf-8")) as UpdateState; } catch (e) { reportDamaged("update", file(root), e, { stateRoot: root }); return {}; }
}

/** Read, change, write: the run and the update command both do it, never at the same time. `says` goes into the report of the day. */
export function changeUpdateState(root: string, change: (s: UpdateState) => void, says?: string, now = Date.now()): UpdateState {
  const s = readUpdateState(root);
  change(s);
  if (says) s.log = [...(s.log ?? []), { at: now, text: says }].slice(-LOG_MAX);
  mkdirSync(patrolRoot(root), { recursive: true });
  writeFileAtomicSync(file(root), JSON.stringify(s), 0o600);
  return s;
}

export const developCommit = (version: string): string | undefined => /-dev\.g([0-9a-f]{8})$/.exec(version)?.[1];
const buildName = (version: string): string => { const c = developCommit(version); return c ? `develop ${c}` : version; };

/** Does this Mac follow develop? The installed version says so, there is no setting for it. */
export type Follows = "yes" | "release" | "not-npm" | "off" | "stopped";
export function follows(i: Installed, on: boolean, s: UpdateState): Follows {
  if (s.stopped?.back === i.version) return "stopped";
  if (!developCommit(i.version)) return "release";
  if (!i.npm) return "not-npm";
  return on ? "yes" : "off";
}

const two = (n: number) => String(n).padStart(2, "0");
const clock = (at: number) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const some = (names: string[]) => `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;

/** What would be cut off by a restart of the daemon now: crews with a sign of life, and steps before review or of Done that run. */
export interface Quiet { crews: string[]; steps: string[] }
export function whyWait(q: Quiet, now: number, restartedAt?: number): string | undefined {
  if (q.crews.length) return `${q.crews.length} crew${q.crews.length === 1 ? " is" : "s are"} live (${some(q.crews)})`;
  if (q.steps.length) return `steps run for ${some(q.steps)}`;
  if (restartedAt !== undefined && now - restartedAt < RESTART_EVERY_MS) return `the daemon was restarted for an update at ${clock(restartedAt)}, and is again after ${clock(restartedAt + RESTART_EVERY_MS)} at the earliest`;
  return undefined;
}

export interface FollowDeps {
  stateRoot: string;
  now(): number;
  installed(): Installed | undefined;
  /** The setting "update by itself". */
  on(): boolean;
  /** The newest commit of develop. Leaves this Mac. */
  newest(): Promise<string>;
  quiet(): Promise<Quiet>;
  /** Start the update in a process of its own. */
  start(): void;
}

/** One look of Patrol's run. `able`: network there, the daemon answers, the machine is not full, no update under way. */
export async function followDevelop(d: FollowDeps, able: boolean, notify: (text: string) => void | Promise<void>): Promise<string | undefined> {
  const did = await look(d, able);
  // After the look, so that the notice says what is in the way now.
  const w = readUpdateState(d.stateRoot).waits, now = d.now();
  if (!did && w && !w.told && now - w.since >= WAITS_LONG_MS) {
    const says = `an update of squadrant has waited for a day: ${w.why}`;
    changeUpdateState(d.stateRoot, (x) => { if (x.waits) x.waits.told = true; }, says, now);
    await notify(`${says[0]!.toUpperCase()}${says.slice(1)}. To install it now: squadrant update --develop --force`);
  }
  return did;
}

async function look(d: FollowDeps, able: boolean): Promise<string | undefined> {
  const i = d.installed();
  let s = readUpdateState(d.stateRoot);
  if (!i) return undefined;
  if (follows(i, d.on(), s) !== "yes") {
    if (s.waits || s.tried) changeUpdateState(d.stateRoot, (x) => { delete x.waits; delete x.tried; });
    return undefined;
  }
  const now = d.now();
  if (!able) return undefined;
  if (s.lookedAt === undefined || now - s.lookedAt >= LOOK_MS || now < s.lookedAt) {
    let newest: string | undefined;
    try { newest = await d.newest(); } catch (e) {
      reportFault({ area: "update", what: "the newest develop could not be looked up", error: e, outside: true }, { stateRoot: d.stateRoot });
    }
    s = changeUpdateState(d.stateRoot, (x) => { x.lookedAt = now; if (newest) x.newest = newest; });
    if (!newest) return undefined;
  }
  const commit = s.newest;
  if (!commit) return undefined;
  if (commit.startsWith(developCommit(i.version)!)) {
    if (s.waits || s.tried) changeUpdateState(d.stateRoot, (x) => { delete x.waits; delete x.tried; });
    return undefined;
  }
  if (s.bad && commit.startsWith(s.bad)) return undefined;
  const again = s.tried?.commit === commit ? s.tried : undefined;
  const tooSoon = !!again && (again.n >= TRIES || now - again.at < TRY_AGAIN_MS);
  if (s.waits) {
    // Built already, and it changes the daemon: nothing is built again before it can go in, then all merges at once.
    const inTheWay = whyWait(await d.quiet(), now, s.restartedAt);
    const why = inTheWay ?? (tooSoon ? `develop ${commit.slice(0, 8)} could not be built or installed (${again!.n === 1 ? "tried once" : `tried ${again!.n} times`}): squadrant patrol list` : "it is being installed");
    if (why !== s.waits.why || commit !== s.waits.commit) changeUpdateState(d.stateRoot, (x) => { if (x.waits) Object.assign(x.waits, { why, commit }); });
    if (inTheWay) return undefined;
  }
  if (tooSoon) return undefined;
  changeUpdateState(d.stateRoot, (x) => { x.tried = { commit, at: now, n: (again?.n ?? 0) + 1 }; });
  d.start();
  return `started the update to develop ${commit.slice(0, 8)}`;
}

/** May the last update be taken back? `installed` is not known when that build is too broken to say it. */
export function takesBack(s: UpdateState, installed: string | undefined, before: string | undefined): UpdateState["last"] | undefined {
  const l = s.last;
  return l && !s.stopped && (installed === undefined || installed === l.to) && before === l.from ? l : undefined;
}
/** Patrol does it by itself only when the update can be what broke the daemon. */
export const isRecent = (l: NonNullable<UpdateState["last"]>, now: number): boolean => now - l.at < TAKE_BACK_MS;

// ── what the operator sees ───────────────────────────────────────────────────

export interface UpdateView {
  version: string;
  is: Follows | "waits";
  /** Since when this build is installed, when an update did it. */
  since?: number;
  /** Captains that still run the code of before. */
  captains: string[];
  /** The build that can be put back. */
  before?: string;
  waits?: { why: string; since: number };
  stopped?: { at: number; bad: string; why: string };
}

export function updateView(o: { installed: Installed; on: boolean; state: UpdateState; before?: string; /** Runs its captain still the code of before `at`? */ stale(project: string, at: number): boolean }): UpdateView {
  const { state: s, installed: i } = o;
  const is = follows(i, o.on, s), last = s.last?.to === i.version ? s.last : undefined;
  return {
    version: i.version, is: is === "yes" && s.waits ? "waits" : is, captains: last ? last.captains.filter((p) => o.stale(p, last.at)) : [],
    ...(last ? { since: last.at } : {}), ...(takesBack(s, i.version, o.before) ? { before: o.before! } : {}),
    ...(is === "yes" && s.waits ? { waits: { why: s.waits.why, since: s.waits.since } } : {}),
    ...(is === "stopped" ? { stopped: { at: s.stopped!.at, bad: s.stopped!.bad, why: s.stopped!.why } } : {}),
  };
}

/** The state in one or two sentences, the same words for the tab and the terminal. */
export function updateSays(v: UpdateView, now: number): { runs: string; more: string; /** The build before, by its name. */ back?: string } {
  const when = (at: number) => { const d = new Date(at); return d.toDateString() === new Date(now).toDateString() ? clock(at) : `${d.getDate()} ${d.toLocaleString("en", { month: "short" })} ${clock(at)}`; };
  const more = {
    yes: "It follows develop by itself.",
    waits: v.waits ? `A newer build waits since ${when(v.waits.since)}: ${v.waits.why}.` : "",
    off: "It does not update itself: that is switched off.",
    stopped: v.stopped ? `${buildName(v.stopped.bad)} was taken back at ${when(v.stopped.at)}: ${v.stopped.why}. Nothing is updated until you say so${developCommit(v.version) ? "" : ": squadrant update --develop"}.` : "",
    release: "A release does not follow develop.",
    "not-npm": "Only an npm install updates itself: use squadrant update --develop.",
  }[v.is];
  return {
    runs: `This Mac runs ${buildName(v.version)}${v.since ? ` since ${when(v.since)}` : ""}.`,
    more: `${more}${v.captains.length ? ` Captains to restart for the new code: ${v.captains.join(", ")}.` : ""}`,
    ...(v.before ? { back: buildName(v.before) } : {}),
  };
}

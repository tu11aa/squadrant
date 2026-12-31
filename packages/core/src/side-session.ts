// Side-session orchestration — driver-agnostic algorithm (#367 command-thinning).
// CLI-edge concerns (concrete driver construction, agent command building,
// sendFirstTurnWhenReady) are injected as closures; core only imports from
// @squadrant/shared (and node built-ins).

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  loadConfig,
  type SquadrantConfig,
  type PaneRef,
  type PanePlacement,
  type RuntimeDriver,
  addWorktree,
  removeWorktree,
  restoreWorktree,
  worktreeBranch,
  crewBranch,
  worktreePath,
  resolveWorktreeBase,
  workspacePath,
  stateRoot,
  isolatedSessionEnvPrefix,
  captainTabTitle,
  workspaceTitle,
  workspaceTitles,
  reportDamaged,
} from "@squadrant/shared";
import { shellQuote } from "./crew-protocol.js";
import { claimResume, clearForReopen } from "./session-alive.js";
import { boundedLaunchLine } from "./launch-line.js";
import { roleEnvPrefix } from "./router/env.js";
import { SIDE_SESSION_ENV } from "./permission-gate.js";
import { spillOversizedFirstTurn } from "./first-turn-spill.js";
import { frameMessage, frameFirstTurn } from "./squadrant-message.js";
import { isTypedPrompt } from "./knowledge/inject.js";
import { sideStateDir, writeSideInitPrompt } from "./first-turn-init.js";
import { deliverToSession, isSidePinned, markSidePinned, prepareSessionSocket, sideSocketPath, type SessionDelivery, type SessionDeliveryDeps } from "./session-delivery.js";

// ─── naming primitives ────────────────────────────────────────────────────────
// These parallel the crew naming helpers in crew-protocol.ts but use the 🗒
// prefix. Prefixed with "side" to avoid barrel-level name conflicts.

export function sideTitleFor(project: string, name: string): string {
  return `🗒 ${project}:${name}`;
}

export function isSideTitle(project: string, title: string): boolean {
  return title.startsWith(`🗒 ${project}:`);
}

export function sideNameFromTitle(project: string, title: string): string {
  return title.slice(`🗒 ${project}:`.length);
}

export function sideNextAutoName(existingTitles: string[], project: string): string {
  const used = new Set<number>();
  for (const title of existingTitles) {
    const n = sideNameFromTitle(project, title).match(/^side-(\d+)$/);
    if (n) used.add(Number(n[1]));
  }
  let i = 1;
  while (used.has(i)) i++;
  return `side-${i}`;
}

// ─── first-turn builder ───────────────────────────────────────────────────────

/** Builds the first-turn message: topic + injected context the agent needs
 *  for handoff (workspace dir, project, role). For debug sessions, scratchWorktree
 *  is the isolated worktree path the session is running in. */
export function buildSideFirstTurn(
  topic: string,
  project: string,
  role: string,
  workspace: string,
  scratchWorktree?: string,
  name?: string,
): string {
  const lines = [
    topic,
    "",
    "---",
    "Side-session context (for handoff use):",
    `Project: ${project}`,
    `Role: ${role}`,
    `Workspace: ${workspace}`,
  ];
  if (name) lines.push(`Side name: ${name}`);
  if (scratchWorktree) {
    lines.push(`Scratch worktree: ${scratchWorktree}`);
  }
  return lines.join("\n");
}

// ─── side record (#1065) ──────────────────────────────────────────────────────
// One record per side session, next to its init.md: what `side resume` and the
// launch-time auto-resume need to bring it back. A session is finished only when
// it is ended on purpose (handoff sent, `side close`, `side done`); a tab closed
// by hand or a workspace that went away leaves it open.

export type SideState = "open" | "finished";
/** `task`: the session took a task, whose own record goes on (#1317). */
export type SideFinishedBy = "handoff" | "close" | "done" | "task";

export interface SideRecord {
  name: string;
  project: string;
  role: string;
  topic: string;
  /** Agent CLI the session runs (agent-neutral; only claude can be resumed today). */
  agent: string;
  /** Where it runs: the project root (research) or its scratch worktree (debug). */
  cwd: string;
  /** debug: the scratch worktree's branch, to recreate a pruned worktree on resume. */
  branch?: string;
  /** claude: the session id given at spawn (`--session-id`); resume reopens it (`--resume`). */
  sessionId?: string;
  /** #1298: the task record this session holds (role `captain`, or `crew` for a session that took a task itself). */
  plannerTask?: string;
  /** #1317: the operator's own tab, where a session that joined was restarted. A resume opens a tab of ours instead. */
  pane?: { workspaceId: string; surfaceId: string };
  /** #1317: the folder it left when it took its task, or why it could not leave it. */
  left?: { from: string; problem?: string };
  state: SideState;
  createdAt: string;
  lastActiveAt: string;
  /** squadrant reopened it by itself, and nobody has typed in it since: no launch reopens it again. */
  autoResumedAt?: string;
  finishedAt?: string;
  finishedBy?: SideFinishedBy;
}

const SIDE_RECORD_FILE = "record.json";

export function readSideRecord(stateRoot: string, project: string, name: string): SideRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(sideStateDir(stateRoot, project, name), SIDE_RECORD_FILE), "utf-8")) as SideRecord;
  } catch (e) {
    reportDamaged("captains", path.join(sideStateDir(stateRoot, project, name), SIDE_RECORD_FILE), e, { project, stateRoot });
    return undefined;
  }
}

export function writeSideRecord(stateRoot: string, rec: SideRecord): void {
  const dir = sideStateDir(stateRoot, rec.project, rec.name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dest = path.join(dir, SIDE_RECORD_FILE);
  fs.writeFileSync(`${dest}.tmp`, JSON.stringify(rec, null, 2), { mode: 0o600 });
  fs.renameSync(`${dest}.tmp`, dest);
}

/** Every side record of `project`, oldest first. Dirs without a (readable) record are skipped. */
export function listSideRecords(stateRoot: string, project: string): SideRecord[] {
  const dir = path.join(stateRoot, project, "side");
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    // harmless: there is no side session yet
    return [];
  }
  const out: SideRecord[] = [];
  for (const n of names) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, n, SIDE_RECORD_FILE), "utf-8")) as SideRecord);
    } catch (e) { reportDamaged("captains", path.join(dir, n, SIDE_RECORD_FILE), e, { project, stateRoot }); /* no record (pre-#1065 session) or corrupt */ }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Mark a side session finished (idempotent: the first reason wins). Undefined when it has no record. */
export function markSideFinished(stateRoot: string, project: string, name: string, by: SideFinishedBy, now: Date = new Date()): SideRecord | undefined {
  const rec = readSideRecord(stateRoot, project, name);
  if (!rec) return undefined;
  if (rec.state === "finished") return rec;
  const done: SideRecord = { ...rec, state: "finished", finishedAt: now.toISOString(), finishedBy: by, lastActiveAt: now.toISOString() };
  writeSideRecord(stateRoot, done);
  return done;
}

export const SIDE_HANDOFF_PREFIX = "🗒 Side handoff";

/**
 * A side session sends its handoff with `runtime send --from side:<name> <project> "🗒 Side handoff …"`
 * (side templates). Once that is sent the session is finished. Returns the record it finished, if any.
 */
export function noteSideHandoff(stateRoot: string, project: string, from: string | undefined, text: string): SideRecord | undefined {
  if (!from?.startsWith("side:") || !text.trimStart().startsWith(SIDE_HANDOFF_PREFIX)) return undefined;
  return markSideFinished(stateRoot, project, from.slice("side:".length), "handoff");
}

/** Unfinished side sessions auto-resume can reopen: open, with a session to resume that no agent runs. */
export function sidesToResume(records: SideRecord[], running: ReadonlySet<string>): SideRecord[] {
  return records.filter((r) => r.state === "open" && !running.has(r.name) && !!r.sessionId);
}

/** Note that auto-resume reopened this session; the next launch leaves it closed. */
export function markSideAutoResumed(stateRoot: string, project: string, name: string, now: Date = new Date()): void {
  const rec = readSideRecord(stateRoot, project, name);
  if (rec) writeSideRecord(stateRoot, { ...rec, autoResumedAt: now.toISOString() });
}

/** A prompt the operator typed puts the session in use again: it gets one more automatic resume. */
export function noteSidePrompt(stateRoot: string, project: string, name: string, prompt: string): void {
  if (!isTypedPrompt(prompt)) return;
  const rec = readSideRecord(stateRoot, project, name);
  if (!rec?.autoResumedAt) return;
  const { autoResumedAt: _, ...inUse } = rec;
  writeSideRecord(stateRoot, { ...inUse, lastActiveAt: new Date().toISOString() });
}

export interface SideListRow {
  name: string;
  /** "untracked": a live tab with no record (spawned before #1065). */
  state: SideState | "untracked";
  live: boolean;
  surfaceId?: string;
  record?: SideRecord;
}

/** `side list`: live tabs plus open records; `all` adds finished ones. */
export function sideListRows(records: SideRecord[], live: Array<{ name: string; surfaceId: string }>, all = false): SideListRow[] {
  const liveBy = new Map(live.map((l) => [l.name, l.surfaceId]));
  const rows: SideListRow[] = records
    .filter((r) => all || r.state === "open" || liveBy.has(r.name))
    .map((r) => ({ name: r.name, state: r.state, live: liveBy.has(r.name), ...(liveBy.has(r.name) ? { surfaceId: liveBy.get(r.name) } : {}), record: r }));
  const tracked = new Set(records.map((r) => r.name));
  for (const l of live) if (!tracked.has(l.name)) rows.push({ name: l.name, state: "untracked", live: true, surfaceId: l.surfaceId });
  return rows;
}

// ─── spawn / resume orchestration ─────────────────────────────────────────────

/** #1317: a captain that holds no task: it researches, discusses and writes documents, and may take a task later. */
export const isOpenCaptain = (rec: Pick<SideRecord, "role" | "plannerTask"> | undefined): boolean => rec?.role === "captain" && !rec.plannerTask;

/** The pane key of an open captain, as its hooks report it. */
export const openCaptainPaneKey = (project: string, name: string): string => `side:${project}/${name}`;

/**
 * The name of a new open captain. Its tab is `⚓ <project>:<name>` like every captain's, so it may be neither the
 * slot's name nor look like a task's.
 */
export function openCaptainName(stateRoot: string, project: string, wanted?: string): string {
  const open = new Set(listSideRecords(stateRoot, project).filter((r) => r.state === "open").map((r) => r.name));
  if (wanted === undefined) {
    let n = 1;
    while (open.has(`captain-${n}`)) n++;
    return `captain-${n}`;
  }
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/i.test(wanted)) throw new Error(`'${wanted}' cannot be a name: use letters, digits and dashes, at most 40`);
  if (/^(captain|commander|t\d+(-.*)?)$/i.test(wanted)) throw new Error(`the name '${wanted}' is kept for the project's own captain and for tasks; pick another`);
  if (open.has(wanted)) throw new Error(`an unfinished session of ${project} is called '${wanted}'; pick another name, or reopen that one with 'squadrant side resume ${project} ${wanted}'`);
  return wanted;
}

/** Finish the open captain's record this session has, if any; returns the name it had. */
export function leaveOpenCaptain(stateRoot: string, project: string, sessionId: string, by: SideFinishedBy = "done"): string | undefined {
  const mine = listSideRecords(stateRoot, project).filter((r) => r.state === "open" && r.sessionId === sessionId && isOpenCaptain(r));
  for (const r of mine) markSideFinished(stateRoot, project, r.name, by);
  return mine.at(-1)?.name;
}

/** The tab of a side record: a task's captain looks like a captain. */
export const sideRecordTitle = (rec: Pick<SideRecord, "project" | "name" | "role">): string =>
  rec.role === "captain" ? captainTabTitle(rec.project, rec.name) : sideTitleFor(rec.project, rec.name);

/** Who works in a worktree of their own: a debug session, and a captain as soon as it has a task. */
const ownWorktree = (rec: Pick<SideRecord, "role" | "plannerTask">) => rec.role === "debug" || (rec.role === "captain" && !!rec.plannerTask);

const SIDE_ROLES = ["research", "debug", "captain"] as const;
type SideRole = (typeof SIDE_ROLES)[number];

export interface SideSpawnInput {
  project: string;
  topic: string;
  role: string;
  name?: string;
  direction?: PanePlacement;
  /** The resolved agent CLI, recorded on the side record. */
  agent?: string;
  /** #1298: role `captain` only: the task record it holds. */
  plannerTask?: string;
  /** t94: its worktree starts from this branch, of the card below it in a stack; else from the project's base. */
  base?: string;
  /** #1317: role `captain` only: it holds no task, on purpose. */
  withoutTask?: boolean;
}

/** How the agent session starts: a new one with this id, or the recorded one reopened. */
export type SideSessionLaunch = { kind: "new" | "resume"; id: string };

export interface SideSpawnDeps {
  runtime: RuntimeDriver;
  /**
   * CLI-edge factory: called with the resolved spawn CWD (proj.path for research,
   * scratch worktree path for debug) so @squadrant/agents can set workdir correctly.
   * `messagingSocketPath` (#1096) pins the claude peer socket so `side send` can find it.
   * `session` (#1065, claude only): `--session-id` for a new session, `--resume` for a resumed one.
   */
  agentCmdFactory: (spawnCwd: string, init?: { initPromptFile: string }, messagingSocketPath?: string, session?: SideSessionLaunch) => string;
  /** CLI-edge: deliver the first turn when the agent pane is ready. */
  sendFirstTurn: (pane: PaneRef, firstTurn: string, preLaunchScreen: string) => Promise<{ delivered: boolean }>;
  /**
   * CLI-edge, set only for agents that take a launch-time init prompt (claude).
   * When present, the first turn is written to init.md and passed as the launch
   * positional; this watcher answers the folder-trust panel until the agent is
   * up. `booted: false` (or an init.md that cannot be written) falls back to
   * `sendFirstTurn` — the pane path. Its presence also marks an agent squadrant
   * can resume (a pinned socket and a recorded session id).
   */
  watchBoot?: (pane: PaneRef) => Promise<{ booted: boolean }>;
  /** #1298: called with the finished record before the tab is opened; a throw stops the spawn. */
  beforeLaunch?: (rec: SideRecord) => Promise<void>;
  /** #1306: does an agent process run this session id right now? */
  agentRuns?: (sessionId: string) => boolean;
}

async function requireCaptain(config: SquadrantConfig, project: string, runtime: RuntimeDriver) {
  const proj = config.projects[project];
  if (!proj) throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);
  const captain = await runtime.status(workspaceTitles(project, proj));
  if (!captain) {
    throw new Error(`Workspace '${workspaceTitle(project, proj)}' is not running. Run 'squadrant launch ${project}' first.`);
  }
  return { proj, captain };
}

/** The line that starts a side record's agent in a shell (typed into a new tab, or into the tab an old session left). */
export function sideLaunchLine(rec: SideRecord, config: SquadrantConfig, agentCmd: string): string {
  const role = rec.role === "captain" || rec.role === "crew" ? rec.role : "side";
  // #1298: the hooks and the MCP server know the task a session holds from here.
  const task = rec.plannerTask
    ? `SQUADRANT_PLANNER_TASK=${shellQuote(rec.plannerTask)} SQUADRANT_PLANNER_ROLE=${role} SQUADRANT_PANE_KEY=${shellQuote(`task:${rec.project}/${rec.plannerTask}`)} `
    : isOpenCaptain(rec)
      ? `SQUADRANT_SIDE_ROLE=captain SQUADRANT_PANE_KEY=${shellQuote(openCaptainPaneKey(rec.project, rec.name))} `
      : "";
  // #782: mark the tab so the permission gate (commands/gate.ts) can identify a
  // squadrant side session without a crew task id. Harmless for non-claude agents.
  return boundedLaunchLine(`cd ${shellQuote(rec.cwd)} && ${roleEnvPrefix(config.defaults.roles?.[role]?.env)}${isolatedSessionEnvPrefix()}${SIDE_SESSION_ENV}=1 SQUADRANT_SIDE_PROJECT=${shellQuote(rec.project)} SQUADRANT_SIDE_NAME=${shellQuote(rec.name)} ${task}${agentCmd}`);
}

/** Pin the claude peer socket of a side record and note the pin; undefined when it cannot be pinned. */
export function pinSideSocket(rec: SideRecord): string | undefined {
  try {
    const socketPath = sideSocketPath(rec.project, rec.name);
    prepareSessionSocket(socketPath);
    markSidePinned(sideStateDir(stateRoot(), rec.project, rec.name), socketPath);
    return socketPath;
  } catch (e) {
    process.stderr.write(`(side socket not pinned, sends will use the pane: ${(e as Error).message})\n`);
    return undefined;
  }
}

/**
 * The one launch path spawn and resume share (#1065: resume behaves exactly like
 * spawn): pinned socket, env, agent command, tab, boot watch. A resume differs
 * only in `session.kind` and in having no first turn.
 */
async function launchSideTab(
  rec: SideRecord,
  config: SquadrantConfig,
  deps: SideSpawnDeps,
  workspaceId: string,
  o: { direction: PanePlacement; session?: SideSessionLaunch; initPath?: string; firstTurn?: string },
): Promise<PaneRef & { booted: boolean; warning?: string }> {
  const { runtime } = deps;
  // Only claude (the agent with a boot watcher) honours a pinned socket. The pin is recorded next to
  // init.md so a later send never falls back to the pane once claude has exited (#1096); if it cannot
  // be recorded, launch unpinned rather than pinned-but-unrecorded.
  const socketPath = deps.watchBoot ? pinSideSocket(rec) : undefined;
  const agentCmd = deps.agentCmdFactory(rec.cwd, o.initPath ? { initPromptFile: o.initPath } : undefined, socketPath, o.session);

  const title = sideRecordTitle(rec);
  const pane = await runtime.newPane({ workspaceId, direction: o.direction, title });

  await runtime.sendToPane(pane, sideLaunchLine(rec, config, agentCmd));
  const preLaunchScreen = (await runtime.readPaneScreen(pane)) ?? "";

  // No task record and no crew lifecycle here, so nothing confirms delivery; the
  // boot watcher is the only signal that the queued init prompt is being submitted.
  // A resume runs it too: it answers a folder-trust panel the same way.
  const booted = deps.watchBoot && (o.initPath || o.session?.kind === "resume")
    ? await deps.watchBoot(pane).then((b) => b.booted, () => /* harmless: not booted is the answer, and it is looked at below */ false)
    : false;
  let warning: string | undefined;
  if (o.firstTurn !== undefined && !(booted && o.initPath)) {
    // #864: same spill as the crew path (#730) — a long multi-line topic pasted
    // into the pane gets truncated mid-render; send a pointer to a temp file instead.
    const sent = await deps.sendFirstTurn(pane, frameFirstTurn(spillOversizedFirstTurn(o.firstTurn, `side-${rec.project}-${rec.name}`), { project: rec.project, kind: "side.open" }), preLaunchScreen);
    // #1100: the tab is open, but a miss must not look like a delivered topic.
    if (!sent.delivered) {
      // A task's captain has no 'side send' tab title: its card sends the brief again.
      warning = rec.plannerTask
        ? `First turn not delivered to captain '${rec.name}': it is open but does not have its brief. Send it with: squadrant task retry ${rec.plannerTask} --project ${rec.project}`
        : `First turn not delivered to side session '${rec.name}': it is open but does not have its topic. Send it with: squadrant side send ${rec.project} ${rec.name} "<the topic>"`;
    }
  }
  return { ...pane, title, booted, ...(warning ? { warning } : {}) };
}

export async function runSideSpawn(
  input: SideSpawnInput,
  config: SquadrantConfig,
  deps: SideSpawnDeps,
): Promise<PaneRef & { warning?: string }> {
  const claims: (() => void)[] = [];
  try {
    return await spawnSide(input, config, deps, claims);
  } finally {
    claims.forEach((release) => release());
  }
}

async function spawnSide(
  input: SideSpawnInput,
  config: SquadrantConfig,
  deps: SideSpawnDeps,
  claims: (() => void)[],
): Promise<PaneRef & { warning?: string }> {
  // A task's captain is opened from its task record, never by hand.
  if (!SIDE_ROLES.includes(input.role as SideRole) || (input.role === "captain") !== (!!input.plannerTask || !!input.withoutTask)) {
    throw new Error(
      `Unknown side role '${input.role}'. Valid roles: ${SIDE_ROLES.filter((r) => r !== "captain").join(", ")}.`,
    );
  }
  const { proj, captain } = await requireCaptain(config, input.project, deps.runtime);
  const root = stateRoot();

  const existing = await deps.runtime.listSurfaces(captain.id);
  const existingTitles = existing
    .filter((s) => s.title && isSideTitle(input.project, s.title))
    .map((s) => s.title!);
  // An unfinished session keeps its name even with no tab: it can still be resumed.
  const unfinished = listSideRecords(root, input.project).filter((r) => r.state === "open");

  if (input.name) {
    const wantTitle = sideRecordTitle({ project: input.project, name: input.name, role: input.role });
    if (existing.some((s) => s.title === wantTitle)) {
      throw new Error(
        `Side session '${input.name}' already exists for ${input.project}. If its agent has ended, resume it with 'squadrant side resume ${input.project} ${input.name}'.`,
      );
    }
    if (unfinished.some((r) => r.name === input.name)) {
      throw new Error(
        `Side session '${input.name}' is unfinished (its tab is gone). Resume it with 'squadrant side resume ${input.project} ${input.name}', or mark it finished with 'squadrant side done ${input.project} ${input.name}'.`,
      );
    }
  }
  const name = input.withoutTask ? openCaptainName(root, input.project, input.name) : input.name ?? sideNextAutoName([...existingTitles, ...unfinished.map((r) => sideTitleFor(input.project, r.name))], input.project);
  // A finished session's dir (record, init.md, socket marker) never carries over to a new one.
  try {
    fs.rmSync(sideStateDir(root, input.project, name), { recursive: true, force: true });
  } catch { /* harmless: the writes below throw when the folder cannot be written */ }

  // Debug sessions run in an isolated scratch git worktree so instrumentation
  // edits never touch the captain's checkout. Research sessions share the root
  // checkout. The #279 fix (cd into spawnCwd before launching CLI) applies to both.
  // A task's captain may write code itself, beside other captains: its own worktree too (#1298).
  const spawnCwd = ownWorktree(input)
    ? addWorktree({
        repoRoot: proj.path,
        worktreeDir: config.defaults.worktreeDir ?? ".worktrees",
        project: input.project,
        name,
        base: input.base ?? resolveWorktreeBase(proj.path),
        ...(input.base ? { stacked: true } : {}),
        ...(input.plannerTask ? { reuse: true } : {}),
      })
    : proj.path;

  // A captain's topic is its whole brief; the handoff context of a side session is not for it.
  const firstTurn = input.plannerTask ? input.topic : buildSideFirstTurn(
    input.topic,
    input.project,
    input.role,
    workspacePath(input.project),
    input.role === "debug" ? spawnCwd : undefined,
    name,
  );
  const framedFirstTurn = frameFirstTurn(firstTurn, { project: input.project, kind: "side.open" });
  // Launch-time init prompt (claude): a real user turn, no paste. The whole topic
  // goes in the file; a launch arg has no size limit, so no spill either.
  let initPath: string | undefined;
  if (deps.watchBoot) {
    try {
      initPath = writeSideInitPrompt({ stateRoot: root, project: input.project, name, text: framedFirstTurn }).initPath;
    } catch (e) {
      process.stderr.write(`(side init prompt not written, falling back to a first-turn send: ${(e as Error).message})\n`);
    }
  }

  // #1065: the record that lets the session come back. Claude gets its session id
  // up front (`--session-id`), so a later resume knows exactly which session to reopen.
  const now = new Date().toISOString();
  const rec: SideRecord = {
    name,
    project: input.project,
    role: input.role,
    topic: input.topic,
    agent: input.agent ?? "claude",
    cwd: spawnCwd,
    ...(ownWorktree(input) ? { branch: worktreeBranch(spawnCwd) ?? crewBranch(path.basename(spawnCwd).slice(input.project.length + 1)) } : {}),
    ...(deps.watchBoot ? { sessionId: randomUUID() } : {}),
    ...(input.plannerTask ? { plannerTask: input.plannerTask } : {}),
    state: "open",
    createdAt: now,
    lastActiveAt: now,
  };
  // #1311: claimed before the record can be resumed.
  if (rec.sessionId) claims.push(claimResume(rec.sessionId, `${input.role === "captain" ? "Captain" : "Side session"} '${name}'`, "started"));
  try {
    writeSideRecord(root, rec);
  } catch (e) {
    process.stderr.write(`(side record not written, this session cannot be resumed: ${(e as Error).message})\n`);
  }
  await deps.beforeLaunch?.(rec);

  const { booted: _, ...pane } = await launchSideTab(rec, config, deps, captain.id, {
    direction: input.direction ?? "tab",
    ...(rec.sessionId ? { session: { kind: "new", id: rec.sessionId } } : {}),
    ...(initPath ? { initPath } : {}),
    firstTurn,
  });
  return pane;
}

/**
 * #1065: reopen an unfinished side session in a new tab with its recorded agent
 * session (claude `--resume <id>`), through the same launch path as spawn. Never
 * a finished session, never one that is already in a live tab. A debug session's
 * pruned scratch worktree is recreated from its branch; a gone branch refuses.
 */
export async function runSideResume(
  /** `message` (#1298): the resumed session's next turn. Absent ⇒ it opens idle. */
  input: { project: string; name: string; direction?: PanePlacement; message?: string },
  config: SquadrantConfig,
  deps: SideSpawnDeps,
): Promise<PaneRef> {
  const claims: (() => void)[] = [];
  try {
    return await resumeSide(input, config, deps, claims);
  } finally {
    claims.forEach((release) => release());
  }
}

async function resumeSide(
  input: { project: string; name: string; direction?: PanePlacement; message?: string },
  config: SquadrantConfig,
  deps: SideSpawnDeps,
  claims: (() => void)[],
): Promise<PaneRef> {
  const root = stateRoot();
  const rec = readSideRecord(root, input.project, input.name);
  if (!rec) {
    throw new Error(`No record for side session '${input.name}' in ${input.project} (only sessions spawned since #1065 have one). Run 'squadrant side list ${input.project} --all'.`);
  }
  if (rec.state === "finished") {
    throw new Error(`Side session '${rec.name}' is finished (${rec.finishedBy ?? "done"}) and is never resumed. Spawn a new one.`);
  }
  if (!rec.sessionId || !deps.watchBoot) {
    throw new Error(`Side session '${rec.name}' runs agent '${rec.agent}', which squadrant cannot resume (no recorded session to reopen). Mark it finished with 'squadrant side done ${rec.project} ${rec.name}'.`);
  }
  const { proj, captain } = await requireCaptain(config, input.project, deps.runtime);
  const tab = (await deps.runtime.listSurfaces(captain.id)).find((s) => s.title === sideRecordTitle(rec));
  const what = `${rec.role === "captain" ? "Captain" : rec.role === "crew" ? "Crew" : "Side session"} '${rec.name}'`;
  claims.push(claimResume(rec.sessionId, what));
  await clearForReopen(deps, { what, sessionId: rec.sessionId, tab });
  // A session that took a task as a crew has the worktree it was moved to (#1317).
  if ((ownWorktree(rec) || rec.branch) && !fs.existsSync(rec.cwd)) {
    restoreWorktree(proj.path, rec.cwd, rec.branch ?? crewBranch(rec.name));
  }
  const initPath = input.message
    ? writeSideInitPrompt({ stateRoot: root, project: rec.project, name: rec.name, text: frameMessage({ from: "daemon", project: rec.project, kind: "side.resume" }, input.message) }).initPath
    : undefined;
  const { booted, ...pane } = await launchSideTab(rec, config, deps, captain.id, {
    direction: input.direction ?? "tab",
    session: { kind: "resume", id: rec.sessionId },
    ...(initPath ? { initPath } : {}),
  });
  // Claude draws no input box when it cannot reopen the conversation: that is not a resume.
  if (!booted && !deps.agentRuns?.(rec.sessionId)) {
    throw new Error(`claude did not come up in the tab '${pane.title}'; look at that tab for its own message`);
  }
  const { pane: _own, ...now } = rec; // from here on it runs in a tab squadrant opened
  writeSideRecord(root, { ...now, lastActiveAt: new Date().toISOString() });
  return pane;
}

/** `side done`: mark a side session finished without a handoff, so it never auto-resumes. Its tab, if any, stays. */
export function runSideDone(project: string, name: string): SideRecord {
  const rec = markSideFinished(stateRoot(), project, name, "done");
  if (!rec) throw new Error(`No record for side session '${name}' in ${project}. Run 'squadrant side list ${project} --all'.`);
  return rec;
}

// ─── send / list / close ─────────────────────────────────────────────────────

/**
 * The live tab of a side session, or a refusal. A task's captain is reached through its task, never here. A session
 * that joined (#1317) may sit in another workspace than the project's: its record says where.
 */
async function sideTab(runtime: RuntimeDriver, workspaceId: string, project: string, name: string): Promise<PaneRef> {
  const rec = readSideRecord(stateRoot(), project, name);
  const want = isOpenCaptain(rec) ? sideRecordTitle(rec!) : sideTitleFor(project, name);
  const find = async (ws: string) => (await runtime.listSurfaces(ws)).find((s) => s.title === want);
  const own = isOpenCaptain(rec) ? rec!.pane : undefined;
  const pane = (await find(workspaceId)) ?? (own && own.workspaceId !== workspaceId ? await find(own.workspaceId).catch(() => /* harmless: its workspace is gone, and its tab with it */ undefined) : undefined);
  if (!pane) {
    throw new Error(
      `Side session '${name}' not found for ${project}. Run 'squadrant side list ${project}'.`,
    );
  }
  return pane;
}

export async function runSideSend(
  runtime: RuntimeDriver,
  workspaceId: string,
  project: string,
  name: string,
  message: string,
  delivery: SessionDeliveryDeps,
): Promise<SessionDelivery> {
  const pane = await sideTab(runtime, workspaceId, project, name);
  return deliverToSession(pane, sideSocketPath(project, name), isSidePinned(sideStateDir(stateRoot(), project, name)), frameMessage({ from: `captain:${project}`, project, kind: "side.send" }, message), delivery);
}

export async function runSideList(
  runtime: RuntimeDriver,
  workspaceId: string,
  project: string,
): Promise<Array<{ name: string; surfaceId: string }>> {
  const surfaces = [...(await runtime.listSurfaces(workspaceId))];
  const open = listSideRecords(stateRoot(), project).filter((r) => r.state === "open" && isOpenCaptain(r));
  const captains = new Map(open.map((r) => [sideRecordTitle(r), r.name]));
  // One that joined in a tab of another workspace is only there.
  for (const ws of new Set(open.flatMap((r) => (r.pane && r.pane.workspaceId !== workspaceId ? [r.pane.workspaceId] : [])))) surfaces.push(...(await runtime.listSurfaces(ws).catch(() => /* harmless: its workspace is gone, and its tabs with it */ [])).filter((s) => captains.has(s.title ?? "")));
  return surfaces
    .filter((s) => s.title && (isSideTitle(project, s.title) || captains.has(s.title)))
    .map((s) => ({
      name: captains.get(s.title!) ?? sideNameFromTitle(project, s.title!),
      surfaceId: s.surfaceId,
    }));
}

export async function runSideClose(
  runtime: RuntimeDriver,
  workspaceId: string,
  project: string,
  name: string,
  projPath: string | undefined,
  worktreeDir: string,
): Promise<void> {
  const pane = await sideTab(runtime, workspaceId, project, name);
  // closePane force-closes the surface, which tears down the agent's pty (#895).
  let tabLeft: Error | undefined;
  try {
    await runtime.closePane(pane);
  } catch (e) {
    tabLeft = e as Error;
    process.stderr.write(`(pane close failed: ${(e as Error).message})\n`);
  }
  // #1065: closing is a deliberate end — keep the record (finished, never auto-resumed);
  // drop the init.md and the socket pin (best-effort).
  markSideFinished(stateRoot(), project, name, "close");
  const dir = sideStateDir(stateRoot(), project, name);
  for (const f of ["init.md", "socket"]) fs.rmSync(path.join(dir, f), { force: true });
  // Prune the scratch worktree if this was a debug session. Detection is
  // filesystem-based: debug spawns create a worktree at the deterministic path;
  // research spawns do not. If the path exists, remove it (best-effort).
  // A captain without a task never has one: what is there under its name is a crew's.
  if (projPath && !isOpenCaptain(readSideRecord(stateRoot(), project, name))) {
    const wtPath = worktreePath(projPath, worktreeDir, project, name);
    if (fs.existsSync(wtPath)) {
      try {
        removeWorktree(projPath, wtPath);
      } catch (e) {
        process.stderr.write(`(worktree remove failed: ${(e as Error).message})\n`);
      }
    }
  }
  // The cleanup above is done either way; a tab that is still there is not a close that worked.
  if (tabLeft) throw new Error(`Side session '${name}' was marked finished, but its tab could not be closed: ${tabLeft.message}`);
}

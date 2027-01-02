// #1298: opening, reopening, messaging and closing the session that holds a task. Runs as `squadrant task _…`,
// started by the daemon (planner-host.ts): the drivers live at the CLI edge.
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import {
  addWorktree, crewBranch, isLinkedWorktree, loadConfig, removeGeneratedWorktreeFiles, removeWorktree, resolveWorktreeBase, restoreWorktree, stateRoot,
  worktreeBranch, worktreePath, worktreeUnsaved, type PlannerHolder, type PlannerTask,
} from "@squadrant/shared";
import {
  createStore, deliverToSession, findCrewPane, frameMessage, LAUNCH_LINE_MARKER, leaveOpenCaptain, listSideRecords, pinSideSocket, readCrewResumeInfo, readSideRecord, runSideResume as coreRunSideResume,
  runSideSpawn as coreRunSideSpawn, sessionName, sideLaunchLine, sideRecordTitle, sideSocketPath, writeCrewResumeInfo, writeSideInitPrompt, writeSideRecord,
  type SideRecord,
} from "@squadrant/core";
import { findTranscript, listClaudeSessions } from "@squadrant/agents";
import { cmuxLocal, createCmuxDriver, readModalOptions, resolveCaptainWorkspace, RuntimeRegistry } from "@squadrant/workspaces";
import { buildCrewSpawnInput, runCrewAnswer, runCrewClose, runCrewResume, runCrewSend, runCrewSpawn } from "../commands/crew.js";
import { squadrantdCall } from "../commands/crew-control.js";
import { sideDeps } from "../commands/side.js";
import { captainRunsOn } from "./captain-model.js";
import { plannerBoard, plannerBrief } from "./planner-client.js";
import { withSessionDelivery } from "./session-delivery-factory.js";

const setHolder = (t: PlannerTask, holder: Partial<PlannerHolder>, inPlace = false) =>
  squadrantdCall({ kind: "planner-holder", project: t.project, task: t.id, holder, inPlace });

/** A session that never wrote a line has nothing to reopen. */
const hasConversation = (h: PlannerHolder | undefined): boolean => {
  return !!(h?.sessionId && h.cwd && findTranscript(h.sessionId, h.cwd));
};

/** The side record of a task's session; made now for a session the operator opened. */
export function sideRecordOf(t: PlannerTask): SideRecord {
  const h = t.holder!;
  const base = h.side ?? sessionName(t.id, t.title);
  // A record of that name may belong to another session that held the task before; its conversation stays its own.
  let name = base;
  for (let n = 2; ; n++) {
    const known = readSideRecord(stateRoot(), t.project, name);
    if (!known) break;
    if (known.sessionId === h.sessionId) {
      // Before t73 a session could take a task as its crew.
      if (known.role !== "captain") writeSideRecord(stateRoot(), { ...known, role: "captain" });
      return { ...known, role: "captain" };
    }
    name = `${base}-${n}`;
  }
  const now = new Date().toISOString();
  const rec: SideRecord = {
    name, project: t.project, role: "captain", topic: t.title, agent: h.agent,
    cwd: h.cwd ?? loadConfig().projects[t.project].path, ...(h.sessionId ? { sessionId: h.sessionId } : {}), plannerTask: t.id,
    state: "open", createdAt: now, lastActiveAt: now,
  };
  writeSideRecord(stateRoot(), rec);
  return rec;
}

/** How it is launched: a session that took its task itself goes on with its own model (t73), any other with the configured one. */
const captainDeps = (t: PlannerTask, rec: SideRecord) =>
  sideDeps(t.project, rec.agent, rec.role, rec.topic, rec.name, t.holder?.startedBy.role === "session" ? { runsOn: captainRunsOn(rec.sessionId, rec.cwd) } : {});
const asCaptain = (rec: SideRecord, model: string | undefined): Partial<PlannerHolder> =>
  ({ role: "captain", name: rec.name, side: rec.name, agent: rec.agent, sessionId: rec.sessionId, cwd: rec.cwd, ...(model ? { model } : {}) });

/** Open the task's session: reopen the recorded conversation, else a new captain or crew with the brief. */
export async function startTaskSession(project: string, id: string): Promise<void> {
  const { task: t, brief, base } = await plannerBrief(project, id);
  if (hasConversation(t.holder)) return resumeTaskSession(project, id);
  const name = sessionName(t.id, t.title);
  if ((t.setup?.as ?? t.holder?.role) !== "captain") {
    const input = await buildCrewSpawnInput(project, brief, { name }, false);
    const crew = await runCrewSpawn(input, { plannerTask: t.id });
    if (crew.warning) throw new Error(crew.warning);
    return;
  }
  const agent = loadConfig().defaults.roles?.captain?.agent ?? "claude";
  if (agent !== "claude") throw new Error(`a task's captain needs an agent whose session can be reopened; '${agent}' cannot (set defaults.roles.captain.agent to claude)`);
  // A first try that never got a conversation left its record behind (one that has a conversation is reopened above).
  const stale = readSideRecord(stateRoot(), project, name);
  if (stale?.state === "open") writeSideRecord(stateRoot(), { ...stale, state: "finished", finishedBy: "done" });
  const { config, deps, model } = sideDeps(project, agent, "captain", brief, name);
  const pane = await coreRunSideSpawn({ project, topic: brief, role: "captain", name, direction: "tab", agent, plannerTask: t.id, ...(base ? { base } : {}) }, config, {
    ...deps,
    beforeLaunch: async (rec) => {
      await setHolder(t, { role: "captain", name, side: name, agent, sessionId: rec.sessionId, cwd: rec.cwd, ...(model ? { model } : {}) });
    },
  });
  if (pane.warning) throw new Error(pane.warning);
}

export async function resumeTaskSession(project: string, id: string, message?: string): Promise<void> {
  const { task: t } = await plannerBrief(project, id);
  const h = t.holder;
  if (!h) throw new Error(`${id} has no session`);
  if (h.crewTaskId) { await runCrewResume(project, h.crewTaskId, message ? { message } : {}); return; }
  const rec = sideRecordOf(t);
  const { config, deps, model } = captainDeps(t, rec);
  // From here on it runs in a tab squadrant opened.
  await setHolder(t, asCaptain(rec, model));
  await coreRunSideResume({ project, name: rec.name, ...(message ? { message } : {}) }, config, deps);
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "ignore"] }).toString().trimEnd();

/** What git said, not the command line it was given. */
const reason = (e: unknown): string => {
  const said = String((e as { stderr?: unknown }).stderr ?? "").trim().split("\n").at(-1);
  return (said || (e as Error).message.trim().split("\n")[0]).replace(/^fatal: /, "");
};

/**
 * The worktree a task already has: of an earlier captain or crew of it, whatever that was called, brought back when it
 * was tidied away. A branch with work that cannot be checked out is an error: starting anew would hide that work.
 */
function worktreeOf(t: PlannerTask, root: string, worktreeDir: string, base: string): string | undefined {
  const named = sessionName(t.id, t.title);
  const made: { at: string; cwd: string; branch: string }[] = [
    ...listSideRecords(stateRoot(), t.project).flatMap((r) => (r.plannerTask === t.id && r.branch ? [{ at: r.createdAt, cwd: r.cwd, branch: r.branch }] : [])),
    ...createStore(stateRoot()).list(t.project).flatMap((r) => (r.plannerTask === t.id && r.cwd
      ? [{ at: new Date(r.createdAt).toISOString(), cwd: r.cwd, branch: readCrewResumeInfo(t.project, r.id)?.branch ?? crewBranch(basename(r.cwd).slice(t.project.length + 1)) }] : [])),
  ].filter((w) => w.cwd !== root).sort((a, b) => b.at.localeCompare(a.at));
  made.push({ at: "", cwd: worktreePath(root, worktreeDir, t.project, named), branch: crewBranch(named) }); // when no record is left

  const here = made.find((w) => isLinkedWorktree(w.cwd));
  if (here) return here.cwd;
  for (const w of made) {
    let work = "";
    try { work = git(root, "log", "--oneline", "-1", `${base}..${w.branch}`); } catch { /* harmless: there is no such branch */ }
    if (!work) continue;
    if (existsSync(w.cwd)) throw new Error(`the work of this task is on the branch ${w.branch}, but ${w.cwd} is in the way and is no worktree`);
    try { return restoreWorktree(root, w.cwd, w.branch); } catch (e) { throw new Error(`the work of this task is on the branch ${w.branch}, which could not be checked out: ${reason(e)}`); }
  }
  return undefined;
}

/**
 * #1317: where the operator's own session works once it has a task: in the worktree of that task when there is one,
 * else in a new one. A session that sits in another worktree of its own stays there. Never fails: a session that
 * cannot be moved keeps its folder, and is told why.
 */
export async function placeTaskSession(project: string, id: string): Promise<void> {
  const { task: t, base: under } = await plannerBrief(project, id);
  const rec = sideRecordOf(t);
  const cfg = loadConfig();
  const root = cfg.projects[project].path, base = under ?? resolveWorktreeBase(root);
  const worktreeDir = cfg.defaults.worktreeDir ?? ".worktrees";
  try {
    const top = git(rec.cwd, "rev-parse", "--show-toplevel");
    const known = worktreeOf(t, root, worktreeDir, base);
    if (known && realpathSync(known) === realpathSync(top)) return;
    if (!known && isLinkedWorktree(top) && realpathSync(top) !== realpathSync(root)) return;
    const cwd = known ?? addWorktree({ repoRoot: root, worktreeDir, project, name: sessionName(t.id, t.title), base, ...(under ? { stacked: true } : {}) });
    const branch = worktreeBranch(cwd);
    writeSideRecord(stateRoot(), { ...rec, cwd, ...(branch ? { branch } : {}), left: { from: rec.cwd } });
  } catch (e) {
    writeSideRecord(stateRoot(), { ...rec, left: { from: rec.cwd, problem: reason(e) } });
  }
}

/** What a session is told about the folder it is in now. */
export function folderNote(rec: Pick<SideRecord, "cwd" | "left">): string {
  if (!rec.left) return "";
  if (rec.left.problem) return `\n\nYou could not be moved to a worktree of this task (${rec.left.problem}), so you are still in ${rec.cwd}. Tell the operator. Before you change code, go to the branch named here, or make a worktree yourself when none is named.`;
  const lines = [`\n\nYou now work in the task's own worktree, ${rec.cwd}. Before, you were in ${rec.left.from}: file paths from the conversation so far point there.`];
  let files: string[] = [];
  // A project may not ignore the folder squadrant keeps its worktrees in; that is no work of anybody.
  const ours = `?? ${loadConfig().defaults.worktreeDir ?? ".worktrees"}/`;
  try { files = git(rec.left.from, "status", "--porcelain").split("\n").filter((l) => l && l !== ours); } catch { /* harmless: not a repository any more */ }
  if (files.length) {
    lines.push(`These files are not committed there and were not moved. Name them to the operator, and bring over only what belongs to this task:`, ...files.slice(0, 20));
    if (files.length > 20) lines.push(`… and ${files.length - 20} more`);
  }
  return lines.join("\n");
}

/** The line that restarts the operator's own session, in the tab it runs in, into the role of its task. */
export async function roleLaunchLine(project: string, id: string): Promise<string> {
  const { task: t, brief } = await plannerBrief(project, id);
  const rec = sideRecordOf(t);
  const { config, deps, model } = captainDeps(t, rec);
  const socket = pinSideSocket(rec);
  const { initPath } = writeSideInitPrompt({
    stateRoot: stateRoot(), project, name: rec.name,
    text: frameMessage({ from: "daemon", project, kind: "task.role" }, `This session is now the captain of its task; your role is in your system prompt. The conversation so far still counts. Go on with the task.${folderNote(rec)}\n\n${brief}`),
  });
  await setHolder(t, asCaptain(rec, model), true);
  // A captain without a task (#1317) has one now: the task's record goes on with the conversation.
  if (rec.sessionId) leaveOpenCaptain(stateRoot(), project, rec.sessionId, "task");
  if (t.holder?.pane) {
    // Its tab was named by the operator's shell; from now on it is found by its task.
    try { await cmuxLocal(["rename-tab", "--workspace", t.holder.pane.workspaceId, "--surface", t.holder.pane.surfaceId, "--title", sideRecordTitle(rec)]); } catch { /* harmless: the name is only for people */ }
  }
  return `${LAUNCH_LINE_MARKER}${sideLaunchLine(rec, config, deps.agentCmdFactory(rec.cwd, { initPromptFile: initPath }, socket, { kind: "resume", id: rec.sessionId! }))}`;
}

export async function deliverToTask(project: string, id: string, from: string, text: string): Promise<void> {
  const { task: t } = await plannerBrief(project, id);
  const h = t.holder;
  if (!h) throw new Error(`${id} has no session`);
  if (h.crewTaskId) {
    // A state warning says the crew's record lags behind; the message itself has arrived.
    const r = await runCrewSend(project, h.name, text);
    if (r.stateWarning) console.error(r.stateWarning);
    return;
  }
  const socket = h.side ? sideSocketPath(project, h.side) : h.socket;
  if (!socket) throw new Error("the session has no address");
  const runtime = new RuntimeRegistry({ cmux: createCmuxDriver() }).forProject(project, loadConfig());
  await withSessionDelivery(
    runtime,
    (d) => deliverToSession({ workspaceId: "", surfaceId: id }, socket, true, frameMessage({ from, project, kind: "task.message", task: id }, text), d),
    h.side ? { target: { role: "side", project, name: h.side }, label: `task ${project}/${id}` } : undefined,
  );
}

/** Close the tab (or only end the session, in a tab the operator opened). The record, the conversation and the worktree stay, so the task can be resumed. */
export async function closeTaskSession(project: string, id: string): Promise<void> {
  const { task: t } = await plannerBrief(project, id);
  const h = t.holder;
  if (!h) throw new Error(`${id} has no session`);
  if (h.crewTaskId) { await runCrewClose(project, h.name, { keepWorktree: true }); return; }
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  const title = h.side ? sideRecordTitle({ project, name: h.side, role: h.role }) : undefined;
  const pane = (await runtime.listSurfaces(workspaceId)).find((s) => s.title === title);
  if (pane) { await runtime.closePane(pane); return; }
  // The tab is the operator's own: end the session and leave the tab with its shell.
  const running = listClaudeSessions().find((s) => s.id === h.sessionId && s.status !== "stale");
  if (!running?.pid) throw new Error("its session was not found");
  process.kill(running.pid, "SIGTERM");
}

/** Remove the worktree squadrant made for this session when nothing in it would be lost. Says what became of it. */
export function tidyWorktree(t: PlannerTask, sessions: () => { cwd?: string }[]): string {
  const h = t.holder!;
  const root = loadConfig().projects[t.project].path;
  const rec = h.side ? readSideRecord(stateRoot(), t.project, h.side) : undefined;
  // A side record names a branch only for a worktree that was made for it.
  if (!h.cwd || h.cwd === root || !existsSync(h.cwd) || !(h.crewTaskId || rec?.branch)) return "";
  const other = sessions().some((s) => s.cwd === h.cwd || s.cwd?.startsWith(`${h.cwd}/`));
  const why = other ? "another session runs in it" : worktreeUnsaved(h.cwd);
  const kept = (reason: string) => `; its worktree ${h.cwd} is kept: ${reason}`;
  if (why) return kept(why);
  // Resume brings the worktree back on the branch it had last.
  const branch = worktreeBranch(h.cwd);
  if (!branch) return kept("no branch is checked out");
  if (rec) writeSideRecord(stateRoot(), { ...rec, branch });
  else writeCrewResumeInfo(t.project, h.crewTaskId!, { branch });
  try {
    removeGeneratedWorktreeFiles(h.cwd);
    removeWorktree(root, h.cwd);
  } catch (e) { return kept((e as Error).message.trim().split("\n").at(-1)!); }
  return `; its worktree had nothing unsaved and is removed, the branch ${branch} stays`;
}

/** The task is over: end its session, close its tab, tidy its worktree. The record and the conversation stay. Returns the line for the history. */
export async function endTaskSession(project: string, id: string): Promise<string> {
  const { task: t } = await plannerBrief(project, id);
  const h = t.holder;
  if (!h) throw new Error(`${id} has no session`);
  const sessions = () => listClaudeSessions().filter((s) => s.status !== "stale");
  const running = () => sessions().find((s) => s.id === h.sessionId);
  try {
    if (h.crewTaskId) await runCrewClose(project, h.name, { keepWorktree: true });
    else {
      const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
      const title = sideRecordTitle({ project, name: h.side!, role: h.role });
      const pane = (await runtime.listSurfaces(workspaceId)).find((s) => s.title === title);
      if (pane) await runtime.closePane(pane);
      else if (running()) throw new Error("its tab was not found");
    }
  } catch (e) {
    // Its workspace or its tab is gone and so is the session: nothing is left to close.
    const still = running();
    if (still) {
      // t70: in a tab the operator opened, maybe in another workspace: end the session, the tab keeps its shell.
      if (!h.pane || !still.pid) throw e;
      process.kill(still.pid, "SIGTERM");
    }
  }
  for (let i = 0; i < 40 && running(); i++) await new Promise((r) => setTimeout(r, 250));
  if (running()) throw new Error("its session did not end");
  return `Closed ${h.role} "${h.name}"${tidyWorktree(t, sessions)}`;
}

async function openDialog(project: string, crew: string): Promise<{ index: number; label: string }[]> {
  const { runtime, workspaceId } = await resolveCaptainWorkspace(project);
  const pane = await findCrewPane(runtime, workspaceId, project, crew);
  return (pane && (await readModalOptions(runtime, pane)))?.options ?? [];
}

/** What the dialog open in a crew's tab offers. A row that wants typed text is left to the tab. */
export async function dialogOptions(project: string, id: string): Promise<string[]> {
  const { task: t } = await plannerBrief(project, id);
  if (!t.holder?.crewTaskId) return [];
  return (await openDialog(project, t.holder.name)).map((o) => o.label).filter((l) => !/^(type something|chat about this)/i.test(l));
}

/** The row of an option: its whole label first, for a label can be a number too; then a row number. Never a guess. */
export function rowOf(options: { index: number; label: string }[], option: string): { index: number; label: string } {
  const row = options.find((o) => o.label === option) ?? (/^\d+$/.test(option) ? options.find((o) => o.index === Number(option)) : undefined);
  if (!row) throw new Error(options.length ? `the open dialog has no option "${option}"` : "no dialog is open");
  return row;
}

/** `prompt`: the words of the dialog the option was picked for. Another one that opened since must not get it. */
export async function pickForTask(project: string, id: string, option: string, prompt?: string): Promise<void> {
  const { task: t } = await plannerBrief(project, id);
  if (!t.holder?.crewTaskId) throw new Error(`${id} is not held by a crew`);
  const confirm = async () => {
    if (!prompt) return;
    const w = (await plannerBoard([project])).tasks.find((x) => x.id === id)?.waiting;
    if (w?.kind !== "dialog" || w.text !== prompt) throw new Error(`the dialog it was picked for is no longer the open one${w?.kind === "dialog" ? `; open now: "${w.text}"` : ""}. Nothing was typed`);
  };
  await confirm(); // before the record hears of an answer
  const row = rowOf(await openDialog(project, t.holder.name), option);
  await runCrewAnswer(project, t.holder.name, String(row.index), { expect: row.label, confirm });
}

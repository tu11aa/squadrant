// #1317: an ordinary Claude session becomes a captain without a task: the same tab, the same conversation. The daemon
// waits for the end of the turn and restarts it (core/daemon/planner.ts); what it is restarted with is built here.
import { rmSync } from "node:fs";
import { loadConfig, stateRoot, workspacePath } from "@squadrant/shared";
import {
  frameMessage, LAUNCH_LINE_MARKER, leaveOpenCaptain, openCaptainName, pinSideSocket, projectForPath, sideLaunchLine, sideRecordTitle, sideStateDir, writeSideInitPrompt, writeSideRecord,
  type SessionJoin, type SideRecord,
} from "@squadrant/core";
import { cmuxLocal } from "@squadrant/workspaces";
import { squadrantdCall } from "../commands/crew-control.js";
import { sideDeps } from "../commands/side.js";
import { captainChange, captainRunsOn } from "./captain-model.js";

/** The line that starts the session again as a captain. From here on it is a side session of the project. */
export async function joinLaunchLine(j: Omit<SessionJoin, "pane"> & Partial<Pick<SessionJoin, "pane">>): Promise<string> {
  const now = new Date().toISOString();
  // A finished session of the same name leaves nothing behind for this one.
  rmSync(sideStateDir(stateRoot(), j.project, j.name), { recursive: true, force: true });
  const rec: SideRecord = {
    name: j.name, project: j.project, role: "captain", topic: "a session the operator opened", agent: "claude", cwd: j.cwd, sessionId: j.sessionId,
    ...(j.pane ? { pane: j.pane } : {}), joined: true, state: "open", createdAt: now, lastActiveAt: now,
  };
  writeSideRecord(stateRoot(), rec);
  const { config, deps } = sideDeps(j.project, rec.agent, rec.role, rec.topic, rec.name, { withoutTask: true, runsOn: captainRunsOn(j.sessionId, j.cwd) });
  const socket = pinSideSocket(rec);
  const { initPath } = writeSideInitPrompt({
    stateRoot: stateRoot(), project: j.project, name: j.name,
    text: frameMessage({ from: "daemon", project: j.project, kind: "captain.join" }, [
      "This session is now a captain of the project, without a task; your role is in your system prompt. The conversation so far still counts.",
      "Say in one or two lines that you are ready and where the conversation stood, then wait for the operator. If they asked for something you had not finished, go on with that.",
      "", `Project: ${j.project}`, `Side name: ${j.name}`, `Workspace: ${workspacePath(j.project)}`,
    ].join("\n")),
  });
  if (j.pane) {
    // Its tab was named by the operator's shell; from now on it is found by this name.
    try { await cmuxLocal(["rename-tab", "--workspace", j.pane.workspaceId, "--surface", j.pane.surfaceId, "--title", sideRecordTitle(rec)]); } catch { /* harmless: the name is only for people */ }
  }
  return `${LAUNCH_LINE_MARKER}${sideLaunchLine(rec, config, deps.agentCmdFactory(rec.cwd, { initPromptFile: initPath }, socket, { kind: "resume", id: rec.sessionId! }))}`;
}

/** `squadrant captain join`: what the session prints and tells the operator. */
export async function runCaptainJoin(project: string, name?: string, env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<string> {
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  if (!sessionId) throw new Error("run this inside the Claude session that joins (no CLAUDE_CODE_SESSION_ID here). In another agent, write a handoff file and run: squadrant captain open --brief-file <file>");
  if (env.SQUADRANT_CREW_TASK_ID || env.SQUADRANT_PLANNER_TASK || env.SQUADRANT_ROLE || env.SQUADRANT_SIDE_SESSION) throw new Error("this session already has a role in squadrant");
  const change = captainChange(sessionId, cwd), changes = change ? ` ${change}` : "";
  if (env.CMUX_WORKSPACE_ID && env.CMUX_SURFACE_ID) {
    const r = (await squadrantdCall({ kind: "session-join", project, sessionId, ...(name ? { name } : {}), workspaceId: env.CMUX_WORKSPACE_ID, surfaceId: env.CMUX_SURFACE_ID })) as { name: string };
    return `✔ This session becomes the captain "${r.name}" of ${project}. End your turn now: it restarts in this tab, with the same conversation.${changes}`;
  }
  // No tab the daemon could restart: the operator does it.
  if (projectForPath(cwd, loadConfig().projects) !== project) throw new Error(`this session runs in ${cwd}, outside ${project}`);
  const before = leaveOpenCaptain(stateRoot(), project, sessionId); // the line of an earlier try was never run
  const line = await joinLaunchLine({ project, name: openCaptainName(stateRoot(), project, name ?? before), sessionId, cwd });
  return `This terminal is not a cmux tab, so squadrant cannot restart the session here. The operator ends it (/exit) and runs this in the same terminal; the conversation is kept.${changes}\n\n${line.slice(LAUNCH_LINE_MARKER.length)}`;
}

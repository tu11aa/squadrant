// src/commands/crew-control.ts
import { Command } from "commander";
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { sendRequest, isSocketUnreachableError } from "@squadrant/core";
import { ensureDaemon, buildStatusRequest, runCrewSignal, logSignalCitations, signalConfirmation, buildSignalRequest, performCrewSignal, type CrewSignalState } from "@squadrant/core";
export { buildStatusRequest, buildSignalRequest, runCrewSignal, logSignalCitations, signalConfirmation };
import type { ProjectUsage } from "@squadrant/core";
import { formatContext, meterTask, readTaskBrief } from "@squadrant/core";
import type { ControlEvent, Mode, Provider, TaskRecord } from "@squadrant/shared";
import { reportFault, DAEMON_SOCK_PATH, TERMINAL_STATES, loadConfig, stateRoot, crewBranch, resolveWorktreeBase, resolveTextInput } from "@squadrant/shared";
import { mapClaudeHookToEvent } from "@squadrant/agents";
import { filterTasks, formatCompactTasks } from "./crew-output.js";
import { crewAttachCommand } from "./crew-attach.js";
import { crewChatCommand } from "./crew-chat.js";
import { runCrewSend } from "./crew.js";
import { reportLostSignal } from "../lib/cli-failure.js";

const SOCK = DAEMON_SOCK_PATH;

// Codex thread setup is async after `dispatch` returns; let startThread finish
// before sending the first turn. Empirically codex handshake completes in well
// under a second; 1.5s is a safe margin without blocking the spawn return for
// long (this function is invoked fire-and-forget).
const CODEX_FIRST_TURN_DELAY_MS = 1500;

/**
 * Send the spawn task arg to a freshly-dispatched codex interactive task as
 * the first turn — mirrors how `squadrant crew spawn --agent claude "<task>"`
 * sends the task arg into the claude CLI's first prompt.
 *
 * Reuses the existing attach-socket `say` op (same one used by `crew send` and
 * `crew attach` follow-ups). Opens a transient socket, attaches, sends say,
 * closes. The renderer running in the captain tab attaches independently and
 * receives the streamed reply.
 */
export async function sendCodexFirstTurn(taskId: string, text: string): Promise<void> {
  await new Promise((r) => setTimeout(r, CODEX_FIRST_TURN_DELAY_MS));
  await new Promise<void>((resolve, reject) => {
    const conn = createConnection(SOCK);
    conn.setEncoding("utf-8");
    conn.on("data", () => { /* drain attach frames; we just want to send */ });
    conn.on("error", reject);
    conn.once("connect", () => {
      try {
        conn.write(JSON.stringify({ op: "attach", taskId }) + "\n");
        conn.write(JSON.stringify({ op: "say", taskId, text }) + "\n");
      } catch (e) {
        reject(e);
        return;
      }
      // Brief flush window before close so the daemon processes both frames.
      setTimeout(() => { conn.end(); resolve(); }, 100);
    });
  });
}

export function buildDispatchRequest(o: {
  project: string; provider: Provider; mode: Mode; task: string; budgetMs?: number; cwd?: string;
  approvalPolicy?: string; roleInstructions?: string; name?: string; serverPort?: number; messagingSocketPath?: string;
  sessionId?: string; originProject?: string; plannerTask?: string;
}): { kind: "dispatch"; record: TaskRecord } {
  const now = Date.now();
  const attemptId = randomUUID();
  return {
    kind: "dispatch",
    record: {
      id: randomUUID(), project: o.project, provider: o.provider, mode: o.mode,
      state: "submitted", task: o.task, cwd: o.cwd, createdAt: now, lastHeartbeat: now,
      lastEvent: "dispatch", heartbeatBudgetMs: o.budgetMs ?? 300000,
      attempts: [{ attemptId, startedAt: now, lastHeartbeatAt: now }],
      ...(o.approvalPolicy ? { approvalPolicy: o.approvalPolicy } : {}),
      ...(o.roleInstructions ? { roleInstructions: o.roleInstructions } : {}),
      ...(o.name ? { name: o.name } : {}),
      ...(o.serverPort ? { serverPort: o.serverPort } : {}),
      ...(o.messagingSocketPath ? { messagingSocketPath: o.messagingSocketPath } : {}),
      ...(o.sessionId ? { sessionId: o.sessionId } : {}),
      ...(o.originProject ? { originProject: o.originProject } : {}),
      ...(o.plannerTask ? { plannerTask: o.plannerTask } : {}),
    },
  };
}

export function buildGateResolveRequest(o: { project: string; gateId: string; message: string }) {
  const lower = o.message.toLowerCase().trim();
  const decision = lower.startsWith("approve") ? "approve" : lower.startsWith("deny") ? "deny" : undefined;
  return {
    kind: "gate-resolve" as const,
    project: o.project,
    gateId: o.gateId,
    resolvedBy: "captain",
    payload: { text: o.message, ...(decision ? { decision } : {}) },
  };
}

export async function runCrewTakeover(
  mode: "start" | "end",
  opts: { project?: string; crew?: string; taskId?: string; note?: string },
  deps: {
    listTasks: (project?: string) => Promise<TaskRecord[]>;
    emitEvent: (project: string, event: ControlEvent) => Promise<void>;
    runtimeSend: (project: string, message: string) => Promise<void>;
    printError: (msg: string) => void;
    printSuccess: (msg: string) => void;
  }
): Promise<TaskRecord> {
  const taskId = opts.taskId ?? process.env.SQUADRANT_CREW_TASK_ID;
  let project = opts.project ?? process.env.SQUADRANT_CREW_PROJECT;
  let target: TaskRecord | undefined;

  if (taskId) {
    if (!project) {
       // if we don't have project, list all tasks across all projects? No, `squadrant crew signal` requires both to be set from env or explicitly.
       throw new Error("not running under a crew (SQUADRANT_CREW_PROJECT unset)");
    }
    const tasks = await deps.listTasks(project);
    target = tasks.find(t => t.id === taskId);
    if (!target) throw new Error(`Task '${taskId}' not found for project '${project}'`);
  } else if (project && opts.crew) {
    const tasks = await deps.listTasks(project);
    target = resolveApproveTarget(tasks, opts.crew) || undefined;
    if (!target) throw new Error(`Crew '${opts.crew}' not found for ${project}. Run 'squadrant crew list ${project}'.`);
  } else {
    throw new Error("must provide either <project> <crew> or --task-id");
  }

  const nameDisp = (project && opts.crew) ? `${project}/${opts.crew}` : (target.name ? `${target.project}/${target.name}` : `${target.project}/${target.id}`);

  if (mode === "start") {
    const event: ControlEvent = { type: "crew.takeover.started", id: target.id, ...(opts.note !== undefined ? { note: opts.note } : {}) };
    await deps.emitEvent(target.project, event);
    const msg = `CREW TAKEOVER [${nameDisp}] — operator is driving this tab. Do not send, do not close, do not act on its signals until handback.`;
    await deps.runtimeSend(target.project, msg);
    deps.printSuccess(msg);
  } else {
    const event: ControlEvent = { type: "crew.takeover.ended", id: target.id };
    await deps.emitEvent(target.project, event);
    const msg = `CREW HANDBACK [${nameDisp}] — operator returned control. State: ${target.state}. Run 'squadrant crew read ${target.project} ${target.name || target.id}' before acting; the tab has history you did not see.`;
    await deps.runtimeSend(target.project, msg);
    deps.printSuccess(msg);
  }

  return target;
}

export async function squadrantdCall(req: unknown, opts: { timeoutMs?: number } = {}): Promise<unknown> {
  try {
    return await sendRequest(SOCK, req, opts.timeoutMs);
  } catch (e) {
    // Only an unreachable socket means the request never landed: then re-sending is safe and
    // starting a down daemon helps. A timeout (busy daemon) or a daemon-reported error means it
    // got the request — re-sending would deliver it twice and a daemon reconcile can't help.
    if (!isSocketUnreachableError(e)) throw e;
    ensureDaemon(undefined, { caller: "squadrantdCall fallback" }); // resolves its own entrypoint — never pass a path here
    // kickstart→socket is racy; bounded backoff. If all attempts fail,
    // throw the last error (fail loud, no scrape fallback).
    let lastErr: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        return await sendRequest(SOCK, req, opts.timeoutMs);
      } catch (e) {
        // Only a still-unreachable socket is retried. A retry that reached the daemon (its error reply, a timeout, a
        // lost connection) may have been acted on: stop, never re-send it.
        if (!isSocketUnreachableError(e)) throw e;
        lastErr = e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw lastErr;
  }
}

/** The `crew tasks` listing (the non-purge path), shared with the MCP `crew_tasks` tool. */
export async function renderCrewTasks(
  project: string,
  opts: { json?: boolean; id?: string; state?: string; stateOnly?: string },
): Promise<string> {
  const raw = (await squadrantdCall({ kind: "list", project })) as TaskRecord[];
  let records = raw;
  if (opts.stateOnly) {
    records = filterTasks(records, { id: opts.stateOnly, stateOnly: true });
    return formatCompactTasks(records, { stateOnly: true });
  }
  records = filterTasks(records, { id: opts.id, state: opts.state });
  const compact = opts.json !== true;
  // U5: routed cost footer. Only queried when a router is configured (avoids
  // an unknown-verb round trip for the common non-router case).
  let usage: ProjectUsage | undefined;
  if (compact && loadConfig().defaults.router) {
    const u = (await squadrantdCall({ kind: "router-usage", project }).catch(() => /* harmless: the line is shown without the use of the model */ null)) as ProjectUsage | null;
    usage = u ?? undefined;
  }
  // #1015: live context per non-terminal task ("unknown" where it can't be measured).
  const ctxLabel = (r: TaskRecord) => (TERMINAL_STATES.has(r.state as any) && !r.reviewStage ? undefined : formatContext(meterTask(r)));
  return formatCompactTasks(records, { compact, ctxLabel, ...(usage ? { usage } : {}) });
}

/**
 * Pure. Resolve a crew name to its most-recent task record (#574 tie-break —
 * same rule as diff.ts's resolveDiffTarget / crew-spawn.ts's pickMostRecentTask).
 * Approve needs the full record (id + state), not just the worktree cwd.
 */
export function resolveApproveTarget(tasks: TaskRecord[], crew: string): TaskRecord | null {
  const matches = tasks.filter((t) => t.name === crew);
  if (matches.length === 0) return null;
  return matches.reduce((a, b) => ((b.createdAt ?? 0) > (a.createdAt ?? 0) ? b : a));
}

/** Default push: `git push -u origin <branch>` from the crew's worktree. */
function defaultPushBranch(cwd: string, branch: string): void {
  execFileSync("git", ["-C", cwd, "push", "-u", "origin", branch], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
}

/** Default PR creation via `gh pr create`; returns the created PR's URL (gh's stdout). */
function defaultCreatePr(cwd: string, o: { base: string; branch: string; title: string; body: string }): string {
  return execFileSync(
    "gh", ["pr", "create", "--base", o.base, "--head", o.branch, "--title", o.title, "--body", o.body],
    { cwd, encoding: "utf-8" },
  ).trim();
}

/** Default commit-subject lookup: the crew worktree's last commit subject, or "" if unavailable. */
function defaultGetCommitSubject(cwd: string): string {
  try {
    return execFileSync("git", ["-C", cwd, "log", "-1", "--format=%s"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    // harmless: no repository or no commit: there is no subject to show
    return "";
  }
}

/** #748: what exists for the crew branch before approve pushes anything. */
export interface BranchInspection {
  /** URL of an open PR whose head is the crew branch. */
  openPrUrl?: string;
  /** URL of a merged PR whose head is the crew branch. */
  mergedPrUrl?: string;
  /** Commits on the crew branch not reachable from the base. */
  aheadOfBase: number;
  /** Commits on the local crew branch not on origin/<branch> (open-PR case). */
  aheadOfRemote?: number;
  /** Head commit of the merged PR, and the local crew branch HEAD, to tell "crew kept working after the merge". */
  mergedPrHeadOid?: string;
  localHead?: string;
}

export type ApproveResult =
  | { outcome: "opened"; prUrl: string }
  | { outcome: "reused"; prUrl: string }
  | { outcome: "already-merged"; prUrl: string }
  | { outcome: "nothing-new"; reportedPrs: string[] };

/** Default inspection: `gh pr list --head` for open/merged PRs plus `git rev-list --count` against the base. */
function defaultInspectBranch(cwd: string, branch: string, base: string): BranchInspection {
  const run = (cmd: string, args: string[]) =>
    execFileSync(cmd, args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const prs = JSON.parse(run("gh", ["pr", "list", "--head", branch, "--state", "all", "--json", "url,state,headRefOid"]) || "[]") as
    Array<{ url: string; state: string; headRefOid?: string }>;
  const out = (args: string[]) => { try { return run("git", args); } catch { /* harmless: undefined says that git has no answer */ return undefined; } };
  out(["fetch", "origin", branch]);
  const remoteAhead = out(["rev-list", "--count", `origin/${branch}..${branch}`]);
  let aheadOfBase = 1; // unknown → assume work exists, i.e. the normal path
  try { run("git", ["fetch", "origin", base]); } catch { /* harmless: offline; the local ref is used */ }
  for (const ref of [`origin/${base}`, base]) {
    try { aheadOfBase = Number(run("git", ["rev-list", "--count", `${ref}..${branch}`])); break; } catch { /* harmless: no such ref; the next one is tried */ }
  }
  const merged = prs.find((p) => p.state === "MERGED");
  return {
    openPrUrl: prs.find((p) => p.state === "OPEN")?.url,
    mergedPrUrl: merged?.url,
    mergedPrHeadOid: merged?.headRefOid,
    localHead: out(["rev-parse", branch]),
    aheadOfBase,
    aheadOfRemote: remoteAhead === undefined ? undefined : Number(remoteAhead),
  };
}

/** #748: PR URLs the crew mentioned in its review note, in order, deduplicated. */
function reportedPrUrls(note: string | undefined): string[] {
  return [...new Set(note?.match(/https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/\d+/g) ?? [])];
}

/** #1015: the PR number from the URL `gh pr create` prints (`…/pull/<n>`), if it has one. */
function parsePrNumber(url: string): number | undefined {
  const m = /\/pull\/(\d+)/.exec(url);
  return m ? Number(m[1]) : undefined;
}

/**
 * `squadrant crew approve` — the accept side of the #599 review gate. Only
 * valid on a task in 'review' state (set by `squadrant crew signal review`):
 * pushes crew/<name> to origin, opens the PR via `gh pr create`, then emits
 * task.done to terminalize. The reject path is the EXISTING `crew send`
 * feedback loop — no new machinery there (runCrewSend already clears
 * 'review' back to 'working' before delivering the captain's message).
 */
export async function runCrewApprove(
  project: string,
  crew: string,
  deps: {
    call: (req: unknown) => Promise<unknown>;
    pushBranch?: (cwd: string, branch: string) => void;
    createPr?: (cwd: string, o: { base: string; branch: string; title: string; body: string }) => string;
    getCommitSubject?: (cwd: string) => string;
    inspectBranch?: (cwd: string, branch: string, base: string) => BranchInspection;
  },
): Promise<ApproveResult> {
  const config = loadConfig();
  const proj = config.projects[project];
  if (!proj) throw new Error(`Project '${project}' not found. Run 'squadrant projects list'.`);

  const tasks = (await deps.call({ kind: "list", project })) as TaskRecord[];
  const task = resolveApproveTarget(tasks, crew);
  if (!task) throw new Error(`Crew '${crew}' not found for ${project}. Run 'squadrant crew list ${project}'.`);
  if (task.state !== "review") {
    throw new Error(
      `Crew '${crew}' is not awaiting review (state=${task.state}). Only a crew that signaled 'review' can be approved.`,
    );
  }

  const cwd = task.cwd ?? proj.path;
  const base = resolveWorktreeBase(proj.path);
  const branch = crewBranch(crew);
  // The PR body falls back to the whole brief; the record only holds its title.
  const body = (task.reviewNote ?? (await readTaskBrief(stateRoot(), task)).text ?? "").trim();

  const getCommitSubject = deps.getCommitSubject ?? defaultGetCommitSubject;
  const commitSubject = getCommitSubject(cwd).trim();
  const reviewNoteFirstLine = (task.reviewNote ?? "").split(/\r?\n/)[0].trim();
  const taskFirstLine = (task.task ?? branch).split(/\r?\n/)[0].trim();
  const title = (commitSubject || reviewNoteFirstLine || taskFirstLine).slice(0, 100);

  const terminalize = (message: string, prUrl?: string) =>
    deps.call({
      kind: "event",
      project,
      event: {
        type: "task.done", id: task.id, resultRef: "", message, source: "approve",
        ...(prUrl ? { pr: { url: prUrl, number: parsePrNumber(prUrl), branch } } : {}),
      },
    });

  // #748: look before pushing — the crew may already have a PR, or shipped through other branches.
  const found = (deps.inspectBranch ?? defaultInspectBranch)(cwd, branch, base);
  const pushBranch = deps.pushBranch ?? defaultPushBranch;
  if (found.openPrUrl) {
    if ((found.aheadOfRemote ?? 0) > 0) {
      try { pushBranch(cwd, branch); } catch (e) {
        throw new Error(`${branch} has commits not on its remote branch and a plain push failed (not a fast-forward?); approve never force-pushes. Resolve it, then re-run. ${(e as Error).message}`);
      }
    }
    await terminalize(`Approved — PR already open: ${found.openPrUrl}`, found.openPrUrl);
    return { outcome: "reused", prUrl: found.openPrUrl };
  }
  // Merged counts only if the crew did not keep working after the merge (squash merges leave aheadOfBase > 0, so compare heads).
  if (found.mergedPrUrl && (found.aheadOfBase === 0 || (found.localHead !== undefined && found.localHead === found.mergedPrHeadOid))) {
    await terminalize(`Approved — PR already merged: ${found.mergedPrUrl}`, found.mergedPrUrl);
    return { outcome: "already-merged", prUrl: found.mergedPrUrl };
  }
  if (found.aheadOfBase === 0) {
    const reportedPrs = reportedPrUrls(task.reviewNote);
    await terminalize(`Approved — ${branch} has no commits beyond ${base}; nothing to push${reportedPrs.length ? ` (reported PRs: ${reportedPrs.join(", ")})` : ""}`);
    return { outcome: "nothing-new", reportedPrs };
  }

  const createPr = deps.createPr ?? defaultCreatePr;
  pushBranch(cwd, branch);
  const prUrl = createPr(cwd, { base, branch, title, body });
  await terminalize(`Approved — PR opened: ${prUrl}`, prUrl);
  return { outcome: "opened", prUrl };
}

/**
 * #592: `crew reply` — resolve a task id to its crew name, deliver through the
 * SAME path `crew send` uses (deps.sendCrew, normally runCrewSend), and only
 * report the resulting task record. Delivery happening first is the whole
 * fix: the old command transitioned state unconditionally then printed a
 * warning that the message body was dropped, so a captain could believe a
 * crew had been answered while its prompt sat untouched. If deps.sendCrew
 * throws (e.g. an interactive prompt is open — runCrewSend's own
 * isBlockedByModal precheck refuses before touching state), this throws too
 * and deps.getStatus is never called — no transition on a message that never
 * landed. runCrewSend already performs the blocked→working transition as
 * part of a normal send, so there is nothing left for a separate transition
 * step to do here.
 */
export async function runCrewReply(
  project: string,
  id: string,
  message: string,
  deps: {
    listTasks: (project: string) => Promise<TaskRecord[]>;
    sendCrew: (project: string, name: string, message: string) => Promise<unknown>;
    getStatus: (project: string, id: string) => Promise<unknown>;
  },
): Promise<unknown> {
  const tasks = await deps.listTasks(project);
  const matches = tasks.filter((t) => t.id === id || t.id.startsWith(id));
  if (matches.length === 0) throw new Error(`unknown task ${id}`);
  if (matches.length > 1) {
    throw new Error(`task id '${id}' is ambiguous — matches ${matches.map((t) => t.id).join(", ")}`);
  }
  const target = matches[0];
  if (!target.name) {
    throw new Error(`task ${id} has no crew name on record — cannot deliver via 'crew reply'`);
  }
  await deps.sendCrew(project, target.name, message);
  return deps.getStatus(project, target.id);
}

/**
 * Attach the control-plane verbs onto an existing `squadrant crew` command so
 * they coexist with the legacy cmux-scrape verbs (spawn/send/read/close/list).
 * The control-plane task listing is `tasks` (not `list`) to avoid colliding
 * with the legacy `list` that captains' playbook still uses. This is the
 * deferred-legacy coexistence state — wired so PR #85 does not break live
 * captains. Migrating captain-ops to the control-plane verbs is the deferred
 * legacy-re-pointing spec's job.
 */
export function addControlPlaneCrewCommands(crew: Command): void {
  crew
    .command("dispatch <project> <task>")
    .description("Dispatch a crew task via the control-plane daemon")
    .requiredOption("--provider <p>", "claude|opencode|codex (gemini: experimental, headless not supported)")
    .option("--mode <m>", "headless|interactive", "interactive")
    .option("--cwd <dir>", "working dir for the crew (project/worktree); required for codex to edit code")
    .action(async (project: string, task: string, opts: { provider: Provider; mode: Mode; cwd?: string }) => {
      const req = buildDispatchRequest({ project, task, provider: opts.provider, mode: opts.mode, cwd: opts.cwd });
      const r = await squadrantdCall(req);
      process.stdout.write(JSON.stringify(r) + "\n");
    });

  crew
    .command("status <project> <id>")
    .description("Read a control-plane task's state")
    .action(async (project: string, id: string) => {
      const r = await squadrantdCall(buildStatusRequest(project, id));
      process.stdout.write(JSON.stringify(r) + "\n");
    });

  crew
    .command("tasks <project>")
    .description("List control-plane tasks for a project (control-plane analogue of legacy `list`), or purge a task with --purge")
    .option("--json", "Full JSON output (one or more records)")
    .option("--id <taskId>", "Show only tasks matching this id prefix")
    .option("--state <state>", "Filter by task state")
    .option("--state-only <taskId>", "Print just the state string for a single task")
    .option("--purge <taskId>", "Purge a task record from the store (default: only terminal records)")
    .option("--force", "Force-purge a non-terminal record (use with --purge)")
    .option("--all-terminal", "Purge all terminal (done/cancelled/failed) records for the project")
    .action(async (project: string, opts: { json?: boolean; id?: string; state?: string; stateOnly?: string; purge?: string; force?: boolean; allTerminal?: boolean }) => {
      if (opts.allTerminal) {
        const tasks = (await squadrantdCall({ kind: "list", project })) as TaskRecord[];
        const terminal = tasks.filter((t) => TERMINAL_STATES.has(t.state as any));
        for (const t of terminal) {
          await squadrantdCall({ kind: "purge", project, id: t.id, force: false });
        }
        console.log(`purged ${terminal.length} terminal record(s)`);
        return;
      }
      if (opts.purge) {
        const r = await squadrantdCall({ kind: "purge", project, id: opts.purge, force: opts.force ?? false }) as TaskRecord;
        console.log(`purged ${r.provider}/${r.id} (was ${r.state})`);
        return;
      }
      process.stdout.write(await renderCrewTasks(project, opts) + "\n");
    });

  // #592: delivery goes through the SAME path 'crew send' uses (runCrewSend)
  // BEFORE the state transition — never the other way around. The old code
  // transitioned state unconditionally then printed a warning that the body
  // was dropped; that let a captain believe a crew was answered when its
  // prompt was still open and untouched. If delivery throws (e.g. an
  // interactive prompt is open — runCrewSend's own isBlockedByModal precheck
  // runs first and refuses before touching state), this command exits
  // non-zero and NO transition happens. runCrewSend already performs the
  // blocked→working transition as part of a normal send (task.started), so
  // there is nothing left for the daemon's 'reply' verb to do afterward —
  // calling it would just fail its own "state=blocked" guard a second time.
  // --gate <gateId> routes through the gate-resolve verb instead (spec §4.9)
  // — that path is unrelated to pane delivery.
  crew
    .command("reply <project> <id> [message]")
    .description("Reply to a blocked crew task — delivers the message first, then transitions state; never transitions on a dropped message. Resolve a gate via --gate.")
    .option("--message-file <path>", "Read message from file instead of positional arg ('-' for stdin)")
    .option("--gate <gateId>", "resolve a pending gate by id (codex interactive, spec §4.9)")
    .action(async (project: string, id: string, message: string | undefined, opts: { gate?: string; messageFile?: string }) => {
      const resolvedMessage = await resolveTextInput({ positional: message, filePath: opts.messageFile, label: "message" });
      if (opts.gate) {
        const r = await squadrantdCall(buildGateResolveRequest({ project, gateId: opts.gate, message: resolvedMessage }));
        process.stdout.write(JSON.stringify(r) + "\n");
        return;
      }
      const r = await runCrewReply(project, id, resolvedMessage, {
        listTasks: async (p) => (await squadrantdCall({ kind: "list", project: p })) as TaskRecord[],
        sendCrew: (p, name, msg) => runCrewSend(p, name, msg),
        getStatus: (p, taskId) => squadrantdCall(buildStatusRequest(p, taskId)),
      });
      process.stdout.write(JSON.stringify(r) + "\n");
    });

  // Bridge from Claude's native Stop/SubagentStop/SessionEnd hooks to the
  // squadrant control plane. Reads hook payload JSON on stdin (Claude hook
  // contract); env-gated on SQUADRANT_CREW_TASK_ID/SQUADRANT_CREW_PROJECT so the
  // hook is a no-op outside spawned crews. Anti-#2576: maps only to
  // task.progress (liveness), never task.done — terminal state comes from
  // `squadrant crew signal` (explicit, post-settle-check).
  crew
    .command("_hook <event>", { hidden: true })
    .description("internal: bridge from claude Stop/SubagentStop/SessionEnd hooks to squadrantd")
    .action(async (event: string) => {
      const taskId = process.env.SQUADRANT_CREW_TASK_ID;
      const project = process.env.SQUADRANT_CREW_PROJECT;
      if (!taskId || !project) { process.exit(0); }
      // Drain stdin (Claude posts hook JSON there). Tolerate missing/malformed.
      let stdin = "";
      try {
        for await (const chunk of process.stdin) stdin += chunk;
      } catch { /* harmless: the input was closed, and what came before is read */ }
      // #782: the PermissionRequest event is owned by the global permission gate
      // (`squadrant gate claude permission-request` → commands/gate.ts), which is
      // reconciled into ~/.claude/settings.json on every daemon boot. Emitting a
      // second decision / task.blocked here would race an auto-approval. No-op.
      if (event === "PermissionRequest") { process.exit(0); }
      let payload: unknown = undefined;
      if (stdin.trim()) {
        try { payload = JSON.parse(stdin); } catch (error) { reportFault({ area: "hooks", what: "Claude gave a hook an input that cannot be read", error, first: false }); }
      }
      const ev = mapClaudeHookToEvent(event, payload, taskId);
      if (!ev) { process.exit(0); }
      try {
        await squadrantdCall({ kind: "event", project, event: ev });
      } catch (error) {
        if (ev.type !== "task.progress") reportLostSignal({ area: "hooks", what: `a crew's signal was lost: ${ev.type}`, error, project, task: taskId, first: true });
        // Daemon down: do NOT block Claude. Hook contract requires exit 0;
        // a non-zero exit would block the conversation.
      }
      process.exit(0);
    });

  // The explicit done/blocked/failed signal — the anti-#2576 escape from
  // liveness-only Stop hooks. The crew runs this AFTER its own settle-check
  // (git status clean, etc.) to declare terminal state to the captain.
  crew
    .command("signal <state>")
    .description("Emit explicit terminal/review signal from a crew session: done|blocked|failed|review (reads SQUADRANT_CREW_* env, or --task-id/--project for codex)")
    .option("--message <m>", "Summary written to resultRef (done), or review summary (review)")
    .option("--question <q>", "Question to surface to captain (blocked)")
    .option("--error <e>", "Error message (failed)")
    .option("--live-check <path>", "Folder of the live check of this work, with its review.html (squadrant live-check page <folder>) (done, review)")
    .option("--live-check-skipped <reason>", "Why there was no live check; the operator sees it (done, review)")
    .option("--pr-text <file>", "Title (first line) and body for the pull request, when there is none yet (done, review)")
    .option("--task-id <id>", "Explicit task id (codex; overrides SQUADRANT_CREW_TASK_ID env)")
    .option("--project <p>", "Explicit project (codex; overrides SQUADRANT_CREW_PROJECT env)")
    .option("--idempotency-key <k>", "A retry of this signal with the same key is applied once (#1177)")
    .action(async (state: string, opts: { message?: string; question?: string; error?: string; taskId?: string; project?: string; idempotencyKey?: string; liveCheck?: string; liveCheckSkipped?: string; prText?: string }) => {
      if (state !== "done" && state !== "blocked" && state !== "failed" && state !== "review") {
        process.stderr.write(`unknown signal '${state}' (expected: done|blocked|failed|review)\n`);
        process.exit(2);
      }
      try {
        const line = await performCrewSignal(state as CrewSignalState, {
          ...(opts.message !== undefined ? { message: opts.message } : {}),
          ...(opts.question !== undefined ? { question: opts.question } : {}),
          ...(opts.error !== undefined ? { error: opts.error } : {}),
          ...(opts.liveCheck !== undefined ? { liveCheck: opts.liveCheck } : {}),
          ...(opts.liveCheckSkipped !== undefined ? { noLiveCheck: opts.liveCheckSkipped } : {}),
          ...(opts.prText !== undefined ? { prText: opts.prText } : {}),
          ...(opts.taskId !== undefined ? { taskId: opts.taskId } : {}),
          ...(opts.project !== undefined ? { project: opts.project } : {}),
          ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
        }, { call: squadrantdCall });
        process.stdout.write(`${line}\n`);
        process.exit(0);
      } catch (e) {
        process.stderr.write(`${(e as Error).message}\n`);
        process.exit(1);
      }
    });

  // #599: accept side of the review gate. `squadrant crew signal review` puts
  // the task in 'review'; this command is the only path out besides `crew send`
  // (reject/feedback) — push + open the PR, then terminalize DONE.
  crew
    .command("approve <project> <crew>")
    .description("Approve a crew's reviewed work: push crew/<name> + open a PR, then terminalize DONE (#599)")
    .action(async (project: string, crewName: string) => {
      try {
        const res = await runCrewApprove(project, crewName, { call: squadrantdCall });
        const b = crewBranch(crewName);
        const line = res.outcome === "opened" ? `pushed + PR opened: ${res.prUrl}`
          : res.outcome === "reused" ? `PR already open, nothing pushed: ${res.prUrl}`
          : res.outcome === "already-merged" ? `PR already merged, nothing pushed: ${res.prUrl}`
          : `no commits beyond base, nothing pushed${res.reportedPrs.length ? `; reported PRs: ${res.reportedPrs.join(", ")}` : ""}`;
        process.stdout.write(`✔ Approved ${b} — ${line}\n`);
      } catch (e) {
        process.stderr.write(`${(e as Error).message}\n`);
        process.exit(1);
      }
    });

  // #649: operator takeover and handback
  crew
    .command("takeover [project] [crewName]")
    .description("Take over a crew's tab explicitly, suppressing captain action until handback (#649)")
    .option("--task-id <id>", "Explicit task id (overrides SQUADRANT_CREW_TASK_ID env)")
    .option("--note <note>", "Optional note explaining the takeover")
    .action(async (project: string | undefined, crewName: string | undefined, opts: { taskId?: string; note?: string }) => {
      try {
        await runCrewTakeover("start", { project, crew: crewName, taskId: opts.taskId, note: opts.note }, {
          listTasks: async (p) => (await squadrantdCall({ kind: "list", project: p })) as TaskRecord[],
          emitEvent: async (p, event) => { await squadrantdCall({ kind: "event", project: p, event }); },
          runtimeSend: async (p, msg) => {
            const { runRuntimeSend } = await import("./runtime.js");
            await runRuntimeSend(p, msg, {});
          },
          printError: (msg) => { process.stderr.write(`${msg}\n`); },
          printSuccess: (msg) => { process.stdout.write(`✔ ${msg}\n`); }
        });
        process.exit(0);
      } catch (e) {
        process.stderr.write(`${(e as Error).message}\n`);
        process.exit(1);
      }
    });

  crew
    .command("handback [project] [crewName]")
    .description("Return control of a held crew tab to the captain (#649)")
    .option("--task-id <id>", "Explicit task id (overrides SQUADRANT_CREW_TASK_ID env)")
    .action(async (project: string | undefined, crewName: string | undefined, opts: { taskId?: string }) => {
      try {
        await runCrewTakeover("end", { project, crew: crewName, taskId: opts.taskId }, {
          listTasks: async (p) => (await squadrantdCall({ kind: "list", project: p })) as TaskRecord[],
          emitEvent: async (p, event) => { await squadrantdCall({ kind: "event", project: p, event }); },
          runtimeSend: async (p, msg) => {
            const { runRuntimeSend } = await import("./runtime.js");
            await runRuntimeSend(p, msg, {});
          },
          printError: (msg) => { process.stderr.write(`${msg}\n`); },
          printSuccess: (msg) => { process.stdout.write(`✔ ${msg}\n`); }
        });
        process.exit(0);
      } catch (e) {
        process.stderr.write(`${(e as Error).message}\n`);
        process.exit(1);
      }
    });

  crew.addCommand(crewAttachCommand);
  crew.addCommand(crewChatCommand);
}

// Standalone control-plane-only command (kept for back-compat / direct use;
// the CLI composes these onto the legacy `crew` command via the function above).
export const crewControlCommand = new Command("crew")
  .description("Dispatch and track crew via the squadrant control plane");
addControlPlaneCrewCommands(crewControlCommand);

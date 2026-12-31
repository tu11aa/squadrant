// The crew signal path (`squadrant crew signal <state>`), shared by the CLI verb and the `squadrant mcp` tools
// so there is one implementation (#1029). Only the daemon transport (`call`) is injected.
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { appendCaptainMessage } from "./mailbox.js";
import { isSocketUnreachableError } from "./protocol.js";
import { EXPLICIT_BLOCK_REASON } from "./state-machine.js";
import type { ControlEvent, TaskRecord } from "@squadrant/shared";
import { reportDamaged, TERMINAL_STATES, loadConfig, stateRoot, appliedKeyFor, writeFileAtomicSync, type PlannerClaim } from "@squadrant/shared";
import { scanCitations, readBranchOnlyMessages, type CiteText } from "./knowledge/cite.js";
import { applyEvidenceGate } from "./evidence-gate.js";
import type { AuditSink } from "./knowledge/audit.js";

export type CrewSignalState = "done" | "blocked" | "failed" | "review";

export function buildStatusRequest(project: string, id: string) {
  return { kind: "status" as const, project, id };
}

/**
 * Build an explicit terminal/blocked event request from a crew's `signal`
 * verb. Defaults to reading `SQUADRANT_CREW_TASK_ID` and `SQUADRANT_CREW_PROJECT`
 * from env so the claude/opencode crew templates can run e.g.
 * `squadrant crew signal done --message "…"` without knowing their own ids.
 *
 * Explicit `taskId`/`project` (from `--task-id`/`--project` flags) take
 * precedence over env. This is the codex path: a single long-lived app-server
 * child serves all codex tasks as threads, so a process-level env var is
 * unsafe (wrong for concurrent tasks). The codex crew is told its concrete ids
 * via per-thread developerInstructions and signals with the explicit flags.
 *
 * Anti-#2576 invariant lives at the OTHER end (the hook bridge in
 * `_hook`). This builder is the *explicit* path: a crew running this verb
 * has *intentionally* declared terminal state after its own settle-check.
 */
export function buildSignalRequest(
  signal: CrewSignalState,
  o: {
    message?: string;
    question?: string;
    error?: string;
    /** Explicit override (codex); falls back to SQUADRANT_CREW_TASK_ID env. */
    taskId?: string;
    /** Explicit override (codex); falls back to SQUADRANT_CREW_PROJECT env. */
    project?: string;
    /** Injectable for tests; defaults to writing under stateRoot()/_results. */
    writeResult?: (id: string, payload: string) => string;
    /** #1177: a retried signal with the same key is applied once. */
    idempotencyKey?: string;
  },
): { kind: "event"; project: string; event: ControlEvent; idempotencyKey?: string } {
  const taskId = o.taskId ?? process.env.SQUADRANT_CREW_TASK_ID;
  const project = o.project ?? process.env.SQUADRANT_CREW_PROJECT;
  if (!taskId)
    throw new Error("not running under a crew (SQUADRANT_CREW_TASK_ID unset)");
  if (!project)
    throw new Error("not running under a crew (SQUADRANT_CREW_PROJECT unset)");
  let event: ControlEvent;
  if (signal === "done") {
    const resultRef = o.writeResult ? o.writeResult(taskId, o.message ?? "") : "";
    event = {
      type: "task.done",
      id: taskId,
      resultRef,
      ...(o.message !== undefined ? { message: o.message } : {}),
    };
  } else if (signal === "blocked") {
    event = { type: "task.blocked", id: taskId, reason: EXPLICIT_BLOCK_REASON, question: o.question ?? "" };
  } else if (signal === "review") {
    // #599: review-gate checkpoint — crew has committed to crew/<name> and
    // wants the captain to inspect the diff before push+PR. Not terminal.
    event = { type: "task.review", id: taskId, ...(o.message !== undefined ? { message: o.message } : {}) };
  } else {
    event = { type: "task.failed", id: taskId, error: o.error ?? "crew signaled failed" };
  }
  return { kind: "event", project, event, ...(o.idempotencyKey ? { idempotencyKey: o.idempotencyKey } : {}) };
}

/** Default writer used by the `signal done` subcommand. Tests inject their own. */
export function defaultWriteResult(id: string, payload: string): string {
  const dir = join(stateRoot(), "_results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.txt`);
  writeFileSync(file, payload);
  return file;
}

/**
 * #557: `squadrant crew signal <state>` used to emit its event and exit 0
 * unconditionally — but the daemon's reduce() treats terminal states as
 * absorbing (any event on an already-terminal task record is a silent no-op,
 * see state-machine.ts). A signal that lands on a task record which is
 * already done/failed/cancelled therefore changed nothing while still
 * reporting success, exactly the class of bug #566 fixed for `crew send`:
 * a call site must confirm its effect landed or fail loudly, never
 * silent-succeed. This wraps buildSignalRequest with an upfront status check
 * so the CLI throws instead of emitting an event doomed to be ignored.
 */
/** Bound on the git read at signal time, so a slow or huge repo can never hold up a signal. */
const CITE_GIT_TIMEOUT_MS = 2000;
const citeGit = (args: string[]): string => {
  const r = spawnSync("git", args, { encoding: "utf8", timeout: CITE_GIT_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] });
  if (r.error) throw r.error;
  return r.status === 0 ? r.stdout : "";
};

/** item.cited (#901) at `signal done|review`: rule ids named in the message or in the crew branch's own commits
 *  (deduped by sha). Lives in the CLI signal path, so it works for every agent. Never throws: a failure is one
 *  stderr note, and the signal itself has already been sent. */
export function logSignalCitations(
  state: string,
  o: { message?: string; taskId?: string; project?: string; cwd?: string; env?: NodeJS.ProcessEnv; git?: (args: string[]) => string; audit?: AuditSink },
): string[] {
  const env = o.env ?? process.env;
  const project = o.project ?? env.SQUADRANT_CREW_PROJECT;
  if ((state !== "done" && state !== "review") || !project) return [];
  const texts: CiteText[] = o.message ? [{ text: o.message, ref: `crew-${state}:${o.taskId ?? env.SQUADRANT_CREW_TASK_ID}` }] : [];
  try {
    texts.push(...readBranchOnlyMessages(o.cwd ?? process.cwd(), o.git ?? citeGit).map((c) => ({ text: c.text, ref: `git:${c.sha}`, at: c.at })));
  } catch (e) {
    process.stderr.write(`squadrant: rule citation scan of commits skipped: ${(e as Error).message}\n`);
  }
  try {
    return scanCitations(texts, { project, sink: o.audit });
  } catch (e) {
    process.stderr.write(`squadrant: rule citation scan skipped: ${(e as Error).message}\n`);
    return [];
  }
}

// ── a report that finds no daemon ────────────────────────────────────────────
// Kept on disk until the daemon applies it, one file each, read in the order they were made.

/** With what the crew said about its work, for the local gate. */
export interface KeptReport extends PlannerClaim {
  project: string;
  at: number;
  taskId: string;
  signal: CrewSignalState;
  message?: string;
  question?: string;
  error?: string;
  idempotencyKey?: string;
}

const keptDir = (root: string) => join(root, "_crew-inbox");
let keptN = 0;

function readKept(root: string): { file: string; report: KeptReport }[] {
  let names: string[];
  try { names = readdirSync(keptDir(root)).filter((f) => f.endsWith(".json")).sort(); } catch { /* harmless: no report was ever kept */ return []; }
  return names.flatMap((name) => {
    const file = join(keptDir(root), name);
    try { return [{ file, report: JSON.parse(readFileSync(file, "utf-8")) as KeptReport }]; }
    catch (e) { reportDamaged("messages", file, e, { stateRoot: root }); rmSync(file, { force: true }); return []; } // written atomically, so this is damage
  });
}

export function keepCrewReport(root: string, report: KeptReport): void {
  // A crew that signals the same thing again while the daemon is still down has said it once.
  const said = (r: KeptReport) => JSON.stringify({ ...r, at: 0 });
  if (readKept(root).some((k) => said(k.report) === said(report))) return;
  mkdirSync(keptDir(root), { recursive: true });
  writeFileAtomicSync(join(keptDir(root), `${report.at}-${process.pid}-${String(keptN++).padStart(4, "0")}.json`), JSON.stringify(report));
}

/** Is a report, of this crew if one is named, still waiting to be applied, or being looked at right now? */
export const keptReportsWait = (root: string, taskId?: string): boolean => readKept(root).some((k) => !taskId || k.report.taskId === taskId);

const finishes = (r: KeptReport) => r.signal === "done" || r.signal === "review";
let applying: Promise<void> | undefined;
/** Called after each report, and with `true` when the run is over. */
const onApplied = new Set<(over: boolean) => void>();

/**
 * The daemon applies what was kept, oldest first. A signal goes through the same checks as a live one: `check` looks at
 * the work of a done or review before it counts, and throws what is missing; `again` when the same crew said it once
 * more after that. Its file stays until that is over.
 */
export function applyKeptReports(root: string, handle: (req: never) => Promise<unknown>, check: (report: KeptReport, again: boolean) => Promise<void>, log: (m: string) => void): Promise<void> | undefined {
  const call = handle as (req: unknown) => Promise<unknown>;
  if (applying) return applying;
  if (!keptReportsWait(root)) return undefined; // nothing to wait for
  return (applying = (async () => {
    for (let kept = readKept(root); kept.length; kept = readKept(root)) {
      const { file, report } = kept[0];
      try {
        const { at, signal, ...o } = report;
        if (finishes(report)) await check(report, kept.slice(1).some((k) => k.report.taskId === report.taskId && finishes(k.report)));
        await runCrewSignal(signal, { ...o, idempotencyKey: o.idempotencyKey ?? basename(file), writeResult: defaultWriteResult }, {
          call: (req) => call((req as { kind: string }).kind === "event" ? { ...(req as object), at } : req),
        });
      } catch (e) {
        log(`kept ${report.signal} of ${report.project} was not applied: ${(e as Error).message}`);
      }
      rmSync(file, { force: true });
      for (const tell of [...onApplied]) tell(false);
    }
  })().finally(() => { applying = undefined; for (const tell of [...onApplied]) tell(true); }));
}

/**
 * What a crew said counts before the end of its session. Looking at its work takes seconds, and meanwhile the pid floor
 * or a hook may report that end, which would end the crew's record: it waits until that crew's kept reports are applied.
 */
export function endsAfterKeptReports<Q extends { kind: string }, R>(root: string, handle: (req: Q) => Promise<R>, apply: () => unknown): (req: Q) => Promise<R> {
  return async (req) => {
    const event = req.kind === "event" ? (req as { event?: { type?: string; id?: string } }).event : undefined;
    if (event?.type === "task.session.ended" && event.id && keptReportsWait(root, event.id)) {
      await new Promise<void>((go) => {
        const tell = (over: boolean) => { if (over || !keptReportsWait(root, event.id)) { onApplied.delete(tell); go(); } };
        onApplied.add(tell);
        apply();
      });
    }
    return handle(req);
  };
}

export async function runCrewSignal(
  signal: CrewSignalState,
  o: {
    message?: string;
    question?: string;
    error?: string;
    taskId?: string;
    project?: string;
    writeResult?: (id: string, payload: string) => string;
    idempotencyKey?: string;
  } & PlannerClaim,
  deps: { call: (req: unknown) => Promise<unknown> },
): Promise<"kept" | void> {
  const taskId = o.taskId ?? process.env.SQUADRANT_CREW_TASK_ID;
  const project = o.project ?? process.env.SQUADRANT_CREW_PROJECT;
  if (!taskId)
    throw new Error("not running under a crew (SQUADRANT_CREW_TASK_ID unset)");
  if (!project)
    throw new Error("not running under a crew (SQUADRANT_CREW_PROJECT unset)");
  // Principle (#1069): state handling never blocks a message. Whatever refuses the signal, the crew's text still
  // reaches the captain (mailbox = a file write, so even a dead daemon can't drop it).
  const text = o.message ?? o.question ?? o.error;
  const forward = async (name: string | undefined, why: string) => {
    try {
      await forwardRefusedSignal(project, taskId, name, signal, text, why);
    } catch {
      /* harmless: the original refusal is the error to surface */
    }
  };
  // The record can legitimately be missing (a dropped/pruned task id, #554 —
  // terminal records are pruned past a per-project cap, or a fresh daemon
  // hasn't registered it yet). That is NOT evidence the task is terminal, so
  // it must never be treated as such — and never dereferenced blindly, or a
  // crash here drops CREW DONE exactly like #574 did, just via a new door.
  // Fall through to the normal emit, which surfaces its own clear error if the
  // id truly doesn't exist.
  const keep = (): "kept" => {
    const { message, question, error, idempotencyKey, liveCheck, noLiveCheck, liveResult, prText, worktree, leftWork } = o;
    keepCrewReport(stateRoot(), { project, at: Date.now(), taskId, signal, message, question, error, idempotencyKey, liveCheck, noLiveCheck, liveResult, prText, worktree, leftWork });
    return "kept";
  };
  let current: TaskRecord | null | undefined;
  try {
    current = (await deps.call(buildStatusRequest(project, taskId))) as TaskRecord | null | undefined;
  } catch (e) {
    if (isSocketUnreachableError(e)) return keep();
    await forward(undefined, `daemon unreachable: ${(e as Error).message}`);
    throw new Error(`${(e as Error).message} — your message was queued in the captain's mailbox and is delivered when the daemon is back.`);
  }
  // #1177: this exact signal (same key, same signal) already landed — a retry is a no-op, not an "already terminal" refusal.
  if (o.idempotencyKey && current?.appliedKeys?.includes(appliedKeyFor(`task.${signal}`, o.idempotencyKey))) return;
  if (current && TERMINAL_STATES.has(current.state)) {
    await forward(current.name, `task is already ${current.state} — the captain can reopen it with 'squadrant crew send'`);
    throw new Error(
      `Task ${taskId} is already terminal (state=${current.state}) — signal '${signal}' would be silently ignored by the daemon. ` +
        `Your message was forwarded to the captain, who can reopen the task with 'squadrant crew send' — its output confirms with \"↻ Task was terminal — reopened to working\" (#595). Stop here; don't signal again.`,
    );
  }
  // #1069: `done` while in review is liveness-only (#605), so it would answer success and change nothing. Only the
  // state change is refused: the crew's message still goes to the captain, and the crew is told it did.
  if (current?.state === "review" && signal === "done") {
    await forward(current.name, "task is in review — approve with 'squadrant crew approve' or send feedback");
    throw new Error(
      `Task ${taskId} is in review (held for captain approval) — done not applied. ` +
        `Your message was forwarded to the captain; wait for the captain's feedback or approval. Don't signal done again.`,
    );
  }
  if (signal === "review") rmSync(reviewNoticeMarker(taskId), { force: true });
  const req = buildSignalRequest(signal, { ...o, writeResult: o.writeResult ?? defaultWriteResult });
  // The daemon answers an event with the post-reduce record: a receipt. If it did not land in the state this
  // signal asks for (a race past the pre-check above), the caller must not see success (#1069). A repeat
  // `blocked` stays a silent no-op (#174), so only done/failed/review are checked.
  let after: TaskRecord | null | undefined;
  try {
    after = (await deps.call(req)) as TaskRecord | null | undefined;
  } catch (e) {
    if (isSocketUnreachableError(e)) return keep();
    const why = current ? `daemon error: ${(e as Error).message}` : `task record not found: ${(e as Error).message}`;
    await forward(current?.name, why);
    throw new Error(`${(e as Error).message} — signal not applied; your message was forwarded to the captain (mailbox).`);
  }
  const wanted = { done: "done", failed: "failed", review: "review" }[signal as string];
  if (wanted && after && typeof after.state === "string" && after.state !== wanted) {
    await forward(after.name ?? current?.name, `task is in state '${after.state}'`);
    throw new Error(`Signal '${signal}' not applied: task ${taskId} is in state '${after.state}'. Your message was forwarded to the captain; if the task needs to continue, they will 'squadrant crew send'.`);
  }
}

const reviewNoticeMarker = (taskId: string) => join(stateRoot(), "_review-done-notified", taskId);

/** Forward a refused signal's message to the captain. Only an exact repeat (same signal, same text) since the last
 *  forward is dropped: the marker holds a hash of it, and a fresh `review` signal clears it. */
async function forwardRefusedSignal(
  project: string,
  taskId: string,
  name: string | undefined,
  signal: string,
  message: string | undefined,
  why: string,
): Promise<void> {
  const marker = reviewNoticeMarker(taskId);
  const hash = createHash("sha256").update(`${signal}\0${message ?? ""}`).digest("hex");
  if (existsSync(marker) && readFileSync(marker, "utf8") === hash) return;
  mkdirSync(join(marker, ".."), { recursive: true });
  writeFileSync(marker, hash);
  const who = name ?? taskId.slice(0, 8);
  try {
    await appendCaptainMessage({
      stateRoot: stateRoot(),
      project,
      text: `crew ${who} → ${signal} (not applied: ${why})${message ? `: ${message}` : ""}`,
      source: "cli",
      from: `crew:${who}`,
    });
  } catch (e) {
    rmSync(marker, { force: true }); // a failed forward must not suppress the retry (R4)
    throw e;
  }
}

/** #1039: one-line success confirmation for `crew signal`, so a crew can tell the signal landed. */
export function signalConfirmation(signal: string, project: string, taskId: string): string {
  return `✔ signalled ${signal} for ${project} (task ${taskId.slice(0, 8)})`;
}

/** Looking at the work asks git and GitHub. */
export const CHECK_TIMEOUT_MS = 90_000;

/**
 * In a project with task records the daemon looks at the work of a crew before its done or review counts. True: it
 * did, and nothing is missing. It throws what is. False: it is not its business, so the evidence gate decides.
 */
async function checkedByPlanner(signal: string, project: string | undefined, crewTaskId: string | undefined, claim: PlannerClaim, call: SignalCall): Promise<boolean> {
  if ((signal !== "done" && signal !== "review") || !project || !crewTaskId) return false;
  try { if (loadConfig().projects[project]?.commander !== true) return false; } catch { /* harmless: loadConfig tells of a config that cannot be read */ return false; }
  try {
    return ((await call({ kind: "planner-check", project, crewTaskId, ...claim }, { timeoutMs: CHECK_TIMEOUT_MS })) as { checked?: boolean }).checked === true;
  } catch (e) {
    // The signal itself is kept for a daemon that is down; one from before this request does not know it.
    if (isSocketUnreachableError(e) || /unknown request|keeps no task records/.test((e as Error).message)) return false;
    throw e;
  }
}

type SignalCall = (req: unknown, opts?: { timeoutMs?: number }) => Promise<unknown>;

/** One full signal: emit via `runCrewSignal`, scan citations (#901), return the #1039 confirmation line. */
export async function performCrewSignal(
  signal: CrewSignalState,
  o: { message?: string; question?: string; error?: string; taskId?: string; project?: string; idempotencyKey?: string } & PlannerClaim,
  deps: { call: SignalCall },
): Promise<string> {
  // #1136: done/review need green verify evidence for HEAD (policy off|warn|refuse). Refusal happens before any
  // event is emitted; the crew keeps working and re-signals once `squadrant verify` is green at HEAD.
  const { liveCheck, noLiveCheck, liveResult, prText, worktree, leftWork } = o;
  const checked = await checkedByPlanner(signal, o.project ?? process.env.SQUADRANT_CREW_PROJECT, o.taskId ?? process.env.SQUADRANT_CREW_TASK_ID, { liveCheck, noLiveCheck, liveResult, prText, worktree, leftWork }, deps.call);
  const gate = checked ? {} as ReturnType<typeof applyEvidenceGate> : applyEvidenceGate(signal, { project: o.project ?? process.env.SQUADRANT_CREW_PROJECT });
  if (gate.refuse) throw new Error(gate.refuse);
  const kept = await runCrewSignal(signal, { ...o, writeResult: defaultWriteResult }, deps);
  logSignalCitations(signal, o);
  return (gate.warn ? `${gate.warn}\n` : "") + signalConfirmation(signal, o.project ?? process.env.SQUADRANT_CREW_PROJECT ?? "", o.taskId ?? process.env.SQUADRANT_CREW_TASK_ID ?? "")
    + (kept ? ". The daemon is down: kept; it counts once the daemon is back, and you are told if something is missing. Don't signal again." : "");
}

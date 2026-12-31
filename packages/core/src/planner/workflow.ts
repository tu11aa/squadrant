// What "done" does in a project: the operator's own list of steps (`<plannerRoot>/<project>/done.yaml`), and how one
// command of it is run. The file is the operator's; squadrant writes it once, to say that the question was asked.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import yaml from "js-yaml";
import type { PlannerWorkflowStep } from "@squadrant/shared";
import { Refused } from "./refused.js";
import { NOT_MADE, REVIEW_LINE } from "./review.js";

export const DEFAULT_STEP_MS = 10 * 60_000;
const UNIT = { s: 1000, m: 60_000, h: 3_600_000 } as const;

/**
 * `pre`: what runs when the work passed the local gate, before the operator is asked to look at it (`pre-done:`).
 * `steps`: what runs when the operator said done (`done:`, or `steps:`, its old name). `base`: the branch the work
 * goes into, when squadrant should not work it out. `running` (t57): a command that prints the version or commit of the
 * product that runs on this machine. Nothing in either: the file says "ignore".
 */
export interface Workflow { base?: string; running?: string; pre?: PlannerWorkflowStep[]; steps: PlannerWorkflowStep[] }

export const workflowPath = (docsRoot: string, project: string) => join(docsRoot, project, "done.yaml");

export const IGNORED = `# What "done" does in this project. Now: it only marks the task done.
# To set it up, say "set up the done workflow" in a session of this project. How it works: ../README.md
workflow: ignore
`;

function step(raw: unknown, n: number, list = ""): PlannerWorkflowStep {
  const bad = (why: string): never => { throw new Error(`${list}step ${n}: ${why}`); };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("must be a list item with 'run' or 'session'");
  const s = raw as Record<string, unknown>;
  const unknown = Object.keys(s).filter((k) => !["name", "run", "session", "check", "timeout", "review", "stack"].includes(k));
  if (unknown.length) bad(`does not know '${unknown[0]}'. Known: name, run, session, check, timeout, review, stack`);
  for (const k of ["name", "run", "session", "check"]) if (s[k] !== undefined && (typeof s[k] !== "string" || !(s[k] as string).trim())) bad(`'${k}' must be a text`);
  if ((s.run === undefined) === (s.session === undefined)) bad("needs one of 'run' (a command) and 'session' (an instruction for the task's session)");
  if (s.check !== undefined && s.session === undefined) bad("'check' belongs to a 'session' step; a 'run' step is checked by its exit code");
  if (s.review !== undefined && s.review !== true) bad("'review' can only be true: this step is the review by a fresh agent");
  if (s.review && !list) bad("'review' belongs to a step of 'pre-done:', which runs before the work counts as finished");
  if (s.stack !== undefined && s.stack !== true) bad("'stack' can only be true: this step puts the pull request in the stack of its goal");
  if (s.stack && !list) bad("'stack' belongs to a step of 'pre-done:', after the one that opens the pull request");
  let timeoutMs = DEFAULT_STEP_MS;
  if (s.timeout !== undefined) {
    const m = /^(\d+)\s*([smh])$/.exec(String(s.timeout));
    if (!m || !Number(m[1])) return bad("'timeout' must look like 90s, 30m or 2h");
    timeoutMs = Number(m[1]) * UNIT[m[2] as "s"];
  }
  const first = String(s.run ?? s.session).trim().split("\n")[0];
  return {
    name: ((s.name as string | undefined) ?? (first.length > 60 ? `${first.slice(0, 59)}…` : first)).trim(),
    ...(s.run ? { run: s.run as string } : {}), ...(s.session ? { session: (s.session as string).trim() } : {}), ...(s.check ? { check: s.check as string } : {}), timeoutMs, ...(s.review ? { review: true as const } : {}), ...(s.stack ? { stack: true as const } : {}),
  };
}

/** The steps; none for a file that says "ignore"; undefined when the project was never asked. Throws one sentence for a bad file. */
export function loadWorkflow(docsRoot: string, project: string): Workflow | undefined {
  const file = workflowPath(docsRoot, project);
  let text: string;
  try { text = readFileSync(file, "utf-8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`${file} cannot be read: ${(e as Error).message}`);
  }
  return parseWorkflow(text, file);
}

/** The same for a text that is not saved yet; `file` is what a refusal calls it. */
export function parseWorkflow(text: string, file: string): Workflow {
  try {
    const y = yaml.load(text) as Record<string, unknown> | null | undefined;
    if (!y || typeof y !== "object" || Array.isArray(y)) throw new Error("it must say 'pre-done:', 'done:' or 'workflow: ignore'");
    const lists = ["pre-done", "done", "steps"].filter((k) => y[k] !== undefined);
    const unknown = Object.keys(y).filter((k) => !lists.includes(k) && k !== "workflow" && k !== "base" && k !== "running");
    if (unknown.length) throw new Error(`it does not know '${unknown[0]}'. Known: pre-done, done, base, running, workflow`);
    if (y.workflow !== undefined) {
      if (y.workflow !== "ignore") throw new Error("'workflow' can only be 'ignore'; list what to do under 'pre-done:' and 'done:'");
      if (lists.length) throw new Error(`it says both 'workflow: ignore' and '${lists[0]}:'`);
      return { steps: [] };
    }
    if (y.base !== undefined && (typeof y.base !== "string" || !/^[\w][\w./-]*$/.test(y.base))) throw new Error("'base' must be the name of a branch");
    if (y.running !== undefined && (typeof y.running !== "string" || !y.running.trim())) throw new Error("'running' must be a command that prints the version or commit that runs here");
    if (y.steps !== undefined && y.done !== undefined) throw new Error("it says both 'steps:' and 'done:'; 'steps' is the old name of 'done'");
    if (!lists.length) throw new Error("it lists no steps: say 'pre-done:', 'done:' or 'workflow: ignore'");
    const list = (k: string) => {
      const l = y[k];
      if (l === undefined) return undefined;
      if (!Array.isArray(l) || !l.length) throw new Error(`'${k}:' must be a list with at least one step`);
      return l.map((s, i) => step(s, i + 1, k === "pre-done" ? "pre-done " : ""));
    };
    const pre = list("pre-done");
    return { ...(pre ? { pre } : {}), steps: list("done") ?? list("steps") ?? [], ...(y.base ? { base: y.base as string } : {}), ...(y.running ? { running: y.running as string } : {}) };
  } catch (e) { throw new Error(`${file}: ${(e as Error).message.split("\n")[0]}`); }
}

/** The operator is being asked now: until they answer, "done" only marks the task done. Never writes over a file. */
export function markAsked(docsRoot: string, project: string): boolean {
  const file = workflowPath(docsRoot, project);
  if (existsSync(file)) return false;
  mkdirSync(dirname(file), { recursive: true });
  try { writeFileSync(file, IGNORED, { flag: "wx" }); return true; } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/** The last lines a command printed. */
function lastLines(file: string): string[] {
  let text = "";
  try { text = readFileSync(file, "utf-8"); } catch { /* harmless: the command wrote no output */ return []; }
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !l.startsWith("$ ") && !l.startsWith(REVIEW_LINE)).slice(-4);
}

/** gh without a login or without the right, and a review that gave no answer: the tool did not work, the work was not judged. */
const TOOL_BROKE = new RegExp([NOT_MADE, "\\bgh auth (?:login|refresh)\\b", "\\bHTTP 40[134]: .*api\\.github\\.com", "\\bgh: .*\\(HTTP 40[134]\\)"].join("|"));
/** The shell's own codes begin here: not runnable, not found, ended by a signal; and git's "fatal". */
const BROKE_FROM = 126;

export interface CommandRun {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** All it prints; written anew for every run. */
  logFile: string;
  signal?: AbortSignal;
  onStart?(proc: { pid: number; start: string }): void;
}

/** When this process started, as `ps` says it; empty when it is not there. A pid alone may be someone else's by now. */
function startOf(pid: number): string {
  try { return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf-8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).trim(); } catch { /* harmless: the process is gone already */ return ""; }
}
/** End a command an earlier daemon left behind, with what it started. Only when it is still that very process. */
export function endLeftover(proc: { pid: number; start: string }): boolean {
  if (!proc.start || startOf(proc.pid) !== proc.start) return false;
  try { process.kill(-proc.pid, "SIGKILL"); return true; } catch { /* harmless: the process is gone already */ return false; }
}

/** Run one command in a shell of its own. Resolves on exit 0; rejects with the end of its output, as `Refused` when it said no to the work. Nobody is there to answer it. */
export function runCommand(command: string, o: CommandRun): Promise<void> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) { reject(new Error("stopped")); return; }
    mkdirSync(dirname(o.logFile), { recursive: true });
    const fd = openSync(o.logFile, "w", 0o600);
    writeFileSync(fd, `$ ${command.trim().replace(/\n/g, "\n$ ")}\n`);
    const child = spawn("/bin/sh", ["-c", command], {
      cwd: o.cwd, detached: true, stdio: ["ignore", fd, fd],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GIT_EDITOR: "true", ...o.env },
    });
    closeSync(fd);
    if (child.pid && o.onStart) o.onStart({ pid: child.pid, start: startOf(child.pid) });
    let why = "";
    // The whole group: what the shell started ends with it.
    const kill = (sig: NodeJS.Signals) => { try { process.kill(-child.pid!, sig); } catch { /* harmless: the process is gone already */ } };
    let hard: NodeJS.Timeout | undefined;
    const end = (reason: string) => { if (why) return; why = reason; kill("SIGTERM"); hard = setTimeout(() => kill("SIGKILL"), 3000); };
    const minutes = Math.round(o.timeoutMs / 6000) / 10;
    const timer = setTimeout(() => end(`not done after ${minutes >= 1 ? `${minutes} min` : `${o.timeoutMs / 1000} s`}`), o.timeoutMs);
    const stop = () => end("stopped");
    o.signal?.addEventListener("abort", stop, { once: true });
    const settle = (error?: string, code = BROKE_FROM) => {
      clearTimeout(timer); clearTimeout(hard); o.signal?.removeEventListener("abort", stop);
      if (error === undefined) { resolve(); return; }
      const lines = lastLines(o.logFile), all = lines.join(" / ");
      const said = all.length > 400 ? `…${all.slice(-399)}` : all;
      const message = said ? `${error}: ${said}` : error;
      reject(code >= BROKE_FROM || TOOL_BROKE.test(all) ? new Error(message) : new Refused(message, [(lines.at(-1) ?? error).slice(0, 200)]));
    };
    child.on("error", (e) => settle(`it could not be started (${e.message})`));
    child.on("exit", (code, sig) => { if (why) { kill("SIGKILL"); settle(why); } else settle(code === 0 ? undefined : code === null ? `ended by ${sig}` : `exit ${code}`, code ?? undefined); });
  });
}

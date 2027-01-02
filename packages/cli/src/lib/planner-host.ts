// #1298: the daemon's hands for task sessions. Each operation is one run of this CLI, like a captain restart: a
// daemon that stops in the middle leaves the run and the task record behind, never a half-known session.
import { machineLoad, startPatrolRun } from "./patrol-host.js";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isOpenCaptain, listSideRecords, listThreads, parseLaunchLine, sideSocketPath, tabOf, type DaemonContext, type RunningSession } from "@squadrant/core";
import { CLAUDE_SESSIONS_DIR, parseClaudeSessionFile, sameProcessStart } from "@squadrant/agents";
import { findTitled, resolveCmuxBin, slotTabTitles, workspaceTitles } from "@squadrant/shared";
import { createCmuxDriver } from "@squadrant/workspaces";
import { PLANNER_INTERNAL_ENV } from "./planner-client.js";

const START_TIMEOUT_MS = 6 * 60_000;

function run(cliBin: string, argv: string[], timeoutMs: number, stdin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [cliBin, ...argv], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, [PLANNER_INTERNAL_ENV]: "1" } }, (err, stdout, stderr) => {
      if (!err) { resolve(stdout); return; }
      const last = `${stderr}\n${stdout}`.split("\n").map((l) => l.trim()).filter(Boolean);
      reject(new Error((last.find((l) => l.startsWith("error:")) ?? last.at(-1) ?? err.message).replace(/^error: /, "")));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin ?? "");
  });
}

const VERIFY_EVERY_MS = 10 * 60_000;

/**
 * Which of these processes are the ones their status files name. A board read must stay cheap: a pid is only asked
 * for with signal 0, and its start time is compared once in ten minutes, all new pids in one `ps`.
 */
export function createAliveCheck(ps = (pids: number[]) => execFileSync("ps", ["-o", "pid=,lstart=", "-p", pids.join(",")], { encoding: "utf-8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, TZ: "UTC" } })) {
  const verified = new Map<string, number>();
  return (list: { pid: number; procStart: string }[], now = Date.now()): Set<number> => {
    const up = list.filter(({ pid }) => { try { process.kill(pid, 0); return true; } catch (e) { /* harmless: an error is the answer: the process is gone */ return (e as NodeJS.ErrnoException).code === "EPERM"; } });
    const key = (s: { pid: number; procStart: string }) => `${s.pid}:${s.procStart}`;
    const ask = up.filter((s) => now - (verified.get(key(s)) ?? -Infinity) > VERIFY_EVERY_MS);
    if (ask.length) {
      let out = "";
      try { out = ps(ask.map((s) => s.pid)); } catch (e) { out = String((e as { stdout?: string }).stdout ?? ""); }
      const start = new Map(out.split("\n").flatMap((l) => { const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(l); return m ? [[Number(m[1]), m[2].replace(/\s+/g, " ")] as const] : []; }));
      for (const s of ask) { const at = start.get(s.pid); if (at && sameProcessStart(at, s.procStart)) verified.set(key(s), now); else verified.delete(key(s)); }
    }
    for (const [k, at] of verified) if (now - at > 2 * VERIFY_EVERY_MS) verified.delete(k);
    return new Set(up.filter((s) => verified.has(key(s))).map((s) => s.pid));
  };
}

/** Interactive Claude sessions a person opened in a terminal, from Claude's own status files. */
export function runningClaudeSessions(alive: ReturnType<typeof createAliveCheck>, dir = CLAUDE_SESSIONS_DIR, now = Date.now()): RunningSession[] {
  let files: string[];
  try { files = readdirSync(dir); } catch { /* harmless: no folder: no Claude session was ever started here */ return []; }
  const out: (RunningSession & { pid: number })[] = [];
  const procs: { pid: number; procStart: string }[] = [];
  for (const f of files) {
    try {
      const raw = readFileSync(join(dir, f), "utf-8");
      const p = parseClaudeSessionFile(f, raw, now);
      const j = JSON.parse(raw) as { kind?: string; entrypoint?: string; name?: string; startedAt?: number; messagingSocketPath?: string };
      if (!p.ok || !p.cwd || j.kind !== "interactive" || j.entrypoint !== "cli") continue;
      procs.push(p.signal);
      out.push({ pid: p.signal.pid, sessionId: p.signal.sessionId, agent: "claude", cwd: p.cwd, activity: p.signal.activity, ...(j.name ? { name: j.name } : {}), ...(j.startedAt ? { since: j.startedAt } : {}), ...(j.messagingSocketPath ? { socket: j.messagingSocketPath } : {}) });
    } catch { /* harmless: the session ended, or Claude is writing the file now */ }
  }
  const up = alive(procs, now);
  return out.filter((s) => up.has(s.pid)).map(({ pid: _pid, ...s }) => s);
}

/** #1306: does an agent run this conversation now, by its own status file with a verified pid? */
export const claudeSessionRuns = (sessionId: string): boolean => runningClaudeSessions(createAliveCheck()).some((s) => s.sessionId === sessionId);

/** The dashboard will read the board every few seconds; the list of sessions need not be newer than this. */
const SESSIONS_FRESH_MS = 2000;

const real = (p: string) => { try { return realpathSync(p); } catch { /* harmless: a path that is not there is used as it is */ return p; } };

/** t57: of squadrant's own repo the daemon knows what runs here: itself. Not when it runs from a checkout: that is no build. */
export function squadrantBuilds(root: string, version: { running(): string; installed(): string } | undefined): { installed: string; running: string } | undefined {
  if (!version) return undefined;
  try { if ((JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { name?: string }).name !== "squadrant") return undefined; } catch { /* harmless: no such file: not a checkout of squadrant */ return undefined; }
  return { installed: version.installed(), running: version.running() };
}

/** Tickets of the repository in `root`, through gh. A text goes in over stdin, never as an argument others can read. */
export function githubIssues(root: string, gh = "gh"): ReturnType<NonNullable<NonNullable<DaemonContext["plannerHost"]>["issues"]>> {
  const call = (args: string[], stdin?: string) => new Promise<string>((resolve, reject) => {
    const child = execFile(gh, args, { cwd: root, timeout: 60_000 }, (err, out, errs) =>
      (err ? reject(new Error(`GitHub did not take it (gh ${args.slice(0, 2).join(" ")}): ${(err.killed ? "operation timed out after 60 s" : errs.trim() || err.message).split("\n")[0].slice(0, 300)}`)) : resolve(out.trim())));
    child.stdin?.on("error", () => {}); // harmless: gh ended before it read all, and its own error says why
    child.stdin?.end(stdin ?? "");
  });
  return {
    home: () => call(["repo", "view", "--json", "url", "--jq", ".url"]),
    async create(title, body) {
      const url = (await call(["issue", "create", "--title", title, "--body-file", "-"], body)).split("\n").at(-1) ?? "";
      if (!/^https:\/\/\S+\/issues\/\d+$/.test(url)) throw new Error(`GitHub gave no address for the new ticket: ${url.slice(0, 200)}`);
      // The label may not exist in every repository; the ticket is there either way.
      await call(["issue", "edit", url, "--add-label", "bug"]).catch(() => { /* harmless: the ticket is made, only its label is missing */ });
      return url;
    },
    comment: async (url, body) => { await call(["issue", "comment", url, "--body-file", "-"], body); },
    close: async (url, comment) => { await call(["issue", "close", url, "--comment", comment]); },
    reopen: async (url, comment) => { await call(["issue", "reopen", url, "--comment", comment]); },
  };
}

export function buildPlannerHost(ctx: DaemonContext, o: { cliBin: string; version?: { running(): string; installed(): string }; projects: () => Record<string, { path: string; captainName: string; commander?: boolean }> }): NonNullable<DaemonContext["plannerHost"]> {
  const alive = createAliveCheck();
  const runtime = createCmuxDriver();
  let sessions: { at: number; list: RunningSession[] } | undefined;
  const task = (verb: string, project: string, id: string, more: string[] = [], stdin?: string, ms = START_TIMEOUT_MS) =>
    run(o.cliBin, ["task", verb, project, id, ...more], ms, stdin);
  /** The tab of a task's session, or without a task the commander's; and the project's workspace when the tab is not there. */
  async function tabFor(project: string, id: string | undefined) {
    const proj = o.projects()[project];
    const ws = await runtime.status(workspaceTitles(project, proj));
    if (!id) return { ws, pane: ws ? findTitled(await runtime.listSurfaces(ws.id), slotTabTitles(project, proj), (x) => x.title) : undefined };
    const t = ctx.planner?.task(project, id);
    const tab = t && tabOf(t);
    return { ws, pane: t?.holder?.pane ?? (ws ? (await runtime.listSurfaces(ws.id)).find((x) => x.title === tab) : undefined) };
  }
  const cmux = (args: string[]) => new Promise<void>((resolve, reject) => {
    execFile(resolveCmuxBin(), args, { timeout: 10_000 }, (err) => (err ? reject(err) : resolve()));
  });
  let running: { at: number; ids: Set<string> } | undefined;
  /** A shell line that runs a hidden command of this CLI. */
  const own = (...args: string[]) => `${PLANNER_INTERNAL_ENV}=1 exec ${[process.execPath, o.cliBin, "task", ...args].map((s) => `'${s.replace(/'/g, `'\\''`)}'`).join(" ")}`;
  return {
    patrolNow: () => startPatrolRun(o.cliBin),
    planReviewCommand: (project, id) => own("_review-plan", project, id),
    builds: (root) => squadrantBuilds(root, o.version),
    canOpen: async (project) => !!(await runtime.status(workspaceTitles(project, o.projects()[project]))),
    load: () => machineLoad(),
    issues: (root) => githubIssues(root),
    mergeCommit: (url) => new Promise((resolve) => {
      execFile("gh", ["pr", "view", url, "--json", "mergeCommit", "--jq", ".mergeCommit.oid"], { timeout: 20_000 }, (err, stdout) => resolve((!err && stdout.trim()) || undefined));
    }),
    prHead: (url) => new Promise((resolve) => {
      execFile("gh", ["pr", "view", url, "--json", "headRefOid", "--jq", ".headRefOid"], { timeout: 20_000 }, (err, stdout) => resolve((!err && stdout.trim()) || undefined));
    }),
    runs(sessionId) {
      if (!running || Date.now() - running.at >= SESSIONS_FRESH_MS) running = { at: Date.now(), ids: new Set(runningClaudeSessions(alive).map((s) => s.sessionId)) };
      return running.ids.has(sessionId);
    },
    start: async (project, id) => { await task("_start", project, id); },
    place: async (project, id) => { await task("_place", project, id); },
    resume: async (project, id, message) => { await task("_resume", project, id, [], message ?? ""); },
    deliver: async (project, id, from, text) => { await task("_deliver", project, id, [from], text, 60_000); },
    close: async (project, id) => { await task("_close", project, id, [], undefined, 60_000); },
    end: async (project, id) => (await task("_end", project, id, [], undefined, 60_000)).trim().split("\n").at(-1)!,
    pick: async (project, id, option, prompt) => { await task("_pick", project, id, [option], prompt, 60_000); },
    options: async (project, id) => JSON.parse(await task("_options", project, id, [], undefined, 20_000)) as string[],
    async showTab(project, id) {
      const { pane } = await tabFor(project, id);
      if (!pane) throw new Error("its tab was not found; the session may be closed");
      await cmux(["select-workspace", "--workspace", pane.workspaceId]);
      await cmux(["focus-panel", "--panel", pane.surfaceId, "--workspace", pane.workspaceId]);
      // The operator clicked in a browser: the terminal comes to the front too.
      await new Promise<void>((resolve) => { execFile("open", ["-a", "cmux"], { timeout: 5_000 }, () => resolve()); });
    },
    async notice(project, id, text) {
      const { ws, pane } = await tabFor(project, id);
      const target = pane ? ["--workspace", pane.workspaceId, "--surface", pane.surfaceId] : ws ? ["--workspace", ws.id] : [];
      await cmux(["notify", "--title", project, "--body", text, ...target]);
    },
    prState: (url) => new Promise((resolve) => {
      execFile("gh", ["pr", "view", url, "--json", "state", "--jq", ".state"], { timeout: 20_000 }, (err, stdout) => {
        const s = stdout.trim().toLowerCase();
        resolve(!err && (s === "open" || s === "merged" || s === "closed") ? s : undefined);
      });
    }),
    issue: (url) => new Promise((resolve) => {
      execFile("gh", ["issue", "view", url, "--json", "state,title"], { timeout: 20_000 }, (err, stdout) => {
        try {
          const r = JSON.parse(stdout) as { state: string; title: string };
          const state = r.state.toLowerCase();
          resolve(!err && (state === "open" || state === "closed") ? { title: r.title, state } : undefined);
        } catch { /* harmless: GitHub gave no answer; it is asked again at the next look */ resolve(undefined); }
      });
    }),
    prOf: (cwd) => new Promise((resolve) => {
      execFile("gh", ["pr", "view", "--json", "url,state,isDraft"], { cwd, timeout: 20_000 }, (err, stdout) => {
        try {
          const r = JSON.parse(stdout) as { url: string; state: string; isDraft?: boolean };
          const state = r.state.toLowerCase();
          resolve(!err && (state === "open" || state === "merged" || state === "closed") ? { url: r.url, state, draft: !!r.isDraft } : undefined);
        } catch { /* harmless: GitHub gave no answer; it is asked again at the next look */ resolve(undefined); }
      });
    }),
    async prFacts(cwd) {
      const gh = (args: string[]) => new Promise<{ ok: boolean; out: string; err: string }>((resolve) => {
        execFile("gh", args, { cwd, timeout: 20_000 }, (e, out, err) => resolve({ ok: !e, out, err: (e as NodeJS.ErrnoException | null)?.code === "ENOENT" ? "gh is not installed" : err.trim() || e?.message || "" }));
      });
      const unsure = (err: string) => new Error(`GitHub could not say how the pull request stands (${err.split("\n")[0].slice(0, 200)})`);
      const pr = await gh(["pr", "view", "--json", "url,state,headRefOid"]);
      if (!pr.ok) {
        // Only these mean that there is none; anything else is no answer.
        if (!/HTTP \d{3}/.test(pr.err) && /no pull requests found|gh is not installed|to get started with GitHub CLI|no git remotes|none of the git remotes|not a git repository/i.test(pr.err)) return undefined;
        throw unsure(pr.err);
      }
      const { url, state, headRefOid } = JSON.parse(pr.out) as { url: string; state: string; headRefOid: string };
      const facts = { url, state: state.toLowerCase() as "open" | "merged" | "closed", head: headRefOid };
      if (facts.state !== "open") return { ...facts, ci: "none" };
      // Just after a push GitHub lists no checks yet; a repo that has workflows is asked again.
      const tries = existsSync(join(cwd, ".github", "workflows")) ? 4 : 1;
      for (let n = 0; n < tries; n++) {
        if (n) await new Promise((r) => { setTimeout(r, 5000); });
        // The required checks decide; a repo that requires none is judged by all of them.
        for (const only of [["--required"], []]) {
          const r = await gh(["pr", "checks", url, ...only, "--json", "bucket"]);
          let buckets: string[] | undefined;
          try { buckets = (JSON.parse(r.out) as { bucket: string }[]).map((c) => c.bucket); } catch { if (!/checks reported/i.test(r.err)) throw unsure(r.err); }
          if (buckets?.length) return { ...facts, ci: buckets.some((b) => b === "fail" || b === "cancel") ? "red" : buckets.includes("pending") ? "running" : "green" };
        }
      }
      return { ...facts, ci: "none" };
    },
    sessions() {
      if (sessions && Date.now() - sessions.at < SESSIONS_FRESH_MS) return sessions.list;
      const projects = o.projects();
      // Sessions squadrant opened for something else are not "without a task": they have their own records.
      const openCaptains = new Set<string>();
      const known = new Set<string>(ctx.store.listAll().flatMap((r) => (r.sessionId ? [r.sessionId] : [])));
      for (const p of Object.keys(projects)) {
        for (const r of listSideRecords(ctx.stateRoot, p)) {
          if (!r.sessionId || r.plannerTask) continue;
          if (isOpenCaptain(r)) { if (r.state === "open") openCaptains.add(r.sessionId); } else known.add(r.sessionId);
        }
        for (const r of listThreads(ctx.stateRoot, p)) if (r.sessionId) known.add(r.sessionId);
      }
      // Claude reports the real path; the config may name a link to it.
      const spelled = Object.values(projects).map((p) => [real(p.path), p.path] as const);
      const list = runningClaudeSessions(alive).filter((s) => !known.has(s.sessionId)).map((s) => {
        const hit = spelled.find(([r]) => s.cwd === r || s.cwd.startsWith(`${r}/`));
        return { ...s, ...(hit ? { cwd: hit[1] + s.cwd.slice(hit[0].length) } : {}), ...(openCaptains.has(s.sessionId) ? { openCaptain: true } : {}) };
      });
      sessions = { at: Date.now(), list };
      return list;
    },
    async roleLaunchLine(project, id) {
      const line = parseLaunchLine(await task("_role-line", project, id, [], undefined, 60_000));
      if (!line) throw new Error("no launch line was printed");
      return line;
    },
    async joinLaunchLine(join) {
      const line = parseLaunchLine(await run(o.cliBin, ["captain", "_join-line"], 60_000, JSON.stringify(join)));
      if (!line) throw new Error("no launch line was printed");
      return line;
    },
    roleSocket: (project, id) => { const side = ctx.planner?.task(project, id)?.holder?.side; return side ? sideSocketPath(project, side) : undefined; },
  };
}

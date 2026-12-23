// #1298: the daemon's hands for task sessions. Each operation is one run of this CLI, like a captain restart: a
// daemon that stops in the middle leaves the run and the task record behind, never a half-known session.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { listSideRecords, listThreads, parseLaunchLine, sideSocketPath, type DaemonContext, type RunningSession } from "@squadrant/core";
import { CLAUDE_SESSIONS_DIR, makeFloorProbe, parseClaudeSessionFile } from "@squadrant/agents";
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

/** Interactive Claude sessions a person opened in a terminal, from Claude's own status files. */
export function runningClaudeSessions(alive: (pid: number, start: string | null) => boolean, dir = CLAUDE_SESSIONS_DIR, now = Date.now()): RunningSession[] {
  let files: string[];
  try { files = readdirSync(dir); } catch { return []; }
  const out: RunningSession[] = [];
  for (const f of files) {
    try {
      const raw = readFileSync(join(dir, f), "utf-8");
      const p = parseClaudeSessionFile(f, raw, now);
      const j = JSON.parse(raw) as { kind?: string; entrypoint?: string; name?: string; startedAt?: number; messagingSocketPath?: string };
      if (!p.ok || !p.cwd || j.kind !== "interactive" || j.entrypoint !== "cli" || !alive(p.signal.pid, p.signal.procStart)) continue;
      out.push({ sessionId: p.signal.sessionId, agent: "claude", cwd: p.cwd, activity: p.signal.activity, ...(j.name ? { name: j.name } : {}), ...(j.startedAt ? { since: j.startedAt } : {}), ...(j.messagingSocketPath ? { socket: j.messagingSocketPath } : {}) });
    } catch { /* torn or gone */ }
  }
  return out;
}

const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };

export function buildPlannerHost(ctx: DaemonContext, o: { cliBin: string; projects: () => Record<string, { path: string }> }): NonNullable<DaemonContext["plannerHost"]> {
  const floor = makeFloorProbe();
  const task = (verb: string, project: string, id: string, more: string[] = [], stdin?: string, ms = START_TIMEOUT_MS) =>
    run(o.cliBin, ["task", verb, project, id, ...more], ms, stdin);
  return {
    start: async (project, id) => { await task("_start", project, id); },
    resume: async (project, id, message) => { await task("_resume", project, id, [], message ?? ""); },
    deliver: async (project, id, from, text) => { await task("_deliver", project, id, [from], text, 60_000); },
    close: async (project, id) => { await task("_close", project, id, [], undefined, 60_000); },
    pick: async (project, id, option) => { await task("_pick", project, id, [option], undefined, 60_000); },
    prState: (url) => new Promise((resolve) => {
      execFile("gh", ["pr", "view", url, "--json", "state", "--jq", ".state"], { timeout: 20_000 }, (err, stdout) => {
        const s = stdout.trim().toLowerCase();
        resolve(!err && (s === "open" || s === "merged" || s === "closed") ? s : undefined);
      });
    }),
    sessions() {
      const projects = o.projects();
      // Sessions squadrant opened for something else are not "without a task": they have their own records.
      const known = new Set<string>(ctx.store.listAll().flatMap((r) => (r.sessionId ? [r.sessionId] : [])));
      for (const p of Object.keys(projects)) {
        for (const r of listSideRecords(ctx.stateRoot, p)) if (r.sessionId && !r.plannerTask) known.add(r.sessionId);
        for (const r of listThreads(ctx.stateRoot, p)) if (r.sessionId) known.add(r.sessionId);
      }
      // Claude reports the real path; the config may name a link to it.
      const spelled = Object.values(projects).map((p) => [real(p.path), p.path] as const);
      return runningClaudeSessions((pid, start) => floor(pid, start) === "alive").filter((s) => !known.has(s.sessionId)).map((s) => {
        const hit = spelled.find(([r]) => s.cwd === r || s.cwd.startsWith(`${r}/`));
        return hit ? { ...s, cwd: hit[1] + s.cwd.slice(hit[0].length) } : s;
      });
    },
    async roleLaunchLine(project, id) {
      const line = parseLaunchLine(await task("_role-line", project, id, [], undefined, 60_000));
      if (!line) throw new Error("no launch line was printed");
      return line;
    },
    roleSocket: (project, id) => { const side = ctx.planner?.task(project, id)?.holder?.side; return side ? sideSocketPath(project, side) : undefined; },
  };
}

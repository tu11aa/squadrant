// t35: the patrol's looking, as a run of its own: the daemon starts it with a time limit and kills it when it runs
// over. It reads the board over the socket, the process list, each session's last turn and GitHub, prints what hangs
// and changes nothing.
import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { crewTranscriptPath, PATROL_FACTS_ENV } from "@squadrant/core";
import { findings, type CardFacts, type Finding, type PatrolFacts } from "@squadrant/patrol";
import type { PlannerBoard, PlannerCard } from "@squadrant/shared";
import { plannerBoard } from "./planner-client.js";

export interface PatrolLooks {
  env: NodeJS.ProcessEnv;
  now(): number;
  board(projects: string[]): Promise<PlannerBoard>;
  /** `pid ppid pcpu command`, one process a line. */
  ps(): Promise<string>;
  prState(url: string): Promise<string | undefined>;
  transcriptAt(t: PlannerCard): number | undefined;
}

const out = (cmd: string, args: string[]) => new Promise<string>((resolve) => {
  execFile(cmd, args, { timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? "" : stdout));
});

const real: PatrolLooks = {
  env: process.env,
  now: () => Date.now(),
  board: (projects) => plannerBoard(projects),
  ps: () => out("ps", ["-A", "-o", "pid=,ppid=,pcpu=,command="]),
  prState: async (url) => (await out("gh", ["pr", "view", url, "--json", "state", "--jq", ".state"])).trim().toLowerCase() || undefined,
  // Claude only: the other agents keep no file that is known here; their process tree and their hooks speak for them.
  transcriptAt(t) {
    const h = t.holder;
    if (h?.agent !== "claude") return undefined;
    const file = crewTranscriptPath({ provider: h.agent, sessionId: h.sessionId, cwd: h.cwd, createdAt: h.startedAt });
    try { return file ? statSync(file).mtimeMs : undefined; } catch { return undefined; }
  },
};

/** Does something under this process work? A command of Claude's shell tool, or anything that uses the CPU. */
export function busyUnder(ps: string, pid: number): boolean {
  const all = ps.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(l);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), cpu: Number(m[3]), command: m[4] }] : [];
  });
  const under = new Set([pid]);
  for (let grown = true; grown;) {
    grown = false;
    for (const p of all) if (under.has(p.parent) && !under.has(p.pid)) { under.add(p.pid); grown = true; }
  }
  return all.some((p) => p.pid !== pid && under.has(p.pid) && (p.cpu >= 1 || p.command.includes("shell-snapshots")));
}

export async function lookForHanging(projects: string[], o: PatrolLooks = real): Promise<{ findings: Finding[]; facts: PatrolFacts }> {
  const file = o.env[PATROL_FACTS_ENV];
  const given = file ? JSON.parse(readFileSync(file, "utf-8")) as PatrolFacts : { cards: {} };
  const board = await o.board(projects);
  const ps = await o.ps();
  const cards: Record<string, CardFacts> = { ...given.cards };
  // GitHub is asked for all at once, and an answer that is late is no answer: the other findings do not wait for it.
  await Promise.all(board.tasks.map(async (t) => {
    if (t.stage !== "planning" && t.stage !== "progress") return;
    const key = `${t.project}/${t.id}`;
    const f: CardFacts = { ...cards[key] };
    if (t.light === "working" || t.light === "stalled") {
      if (f.pid && busyUnder(ps, f.pid)) f.working = true;
      const at = o.transcriptAt(t);
      if (at) f.transcriptAt = at;
    }
    if (t.pr?.state === "open" && t.light === "idle" && !t.finished && await o.prState(t.pr.url) === "merged") f.merged = true;
    cards[key] = f;
  }));
  const facts = { ...given, cards };
  return { findings: findings(board, facts, o.now()), facts };
}

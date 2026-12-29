// What Patrol's run looks up about the cards of the commander projects: the board, the process list, each session's
// last turn and GitHub. It changes nothing; the daemon checks the findings against its records before it repairs.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { crewTranscriptPath } from "@squadrant/core";
import { busyUnder, findings, type CardFacts, type Finding, type PatrolFacts } from "@squadrant/patrol";
import type { PlannerBoard, PlannerCard } from "@squadrant/shared";
import { plannerBoard } from "./planner-client.js";

export interface PatrolLooks {
  now(): number;
  board(projects: string[]): Promise<PlannerBoard>;
  /** `pid ppid pcpu command`, one process a line. */
  ps(): Promise<string>;
  prState(url: string): Promise<string | undefined>;
  transcriptAt(t: PlannerCard): number | undefined;
}

export const out = (cmd: string, args: string[]) => new Promise<string>((resolve) => {
  execFile(cmd, args, { timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? "" : stdout));
});

export const psText = () => out("ps", ["-A", "-o", "pid=,ppid=,pcpu=,command="]);

/** When a Claude session last wrote its conversation. The other agents keep no file that is known here. */
export function claudeWroteAt(s: { sessionId?: string; cwd?: string; createdAt: number }): number | undefined {
  const file = crewTranscriptPath({ provider: "claude", ...s });
  try { return file ? statSync(file).mtimeMs : undefined; } catch { /* harmless: there is no transcript yet */ return undefined; }
}

export const realLooks: PatrolLooks = {
  now: () => Date.now(),
  board: (projects) => plannerBoard(projects),
  ps: psText,
  prState: async (url) => (await out("gh", ["pr", "view", url, "--json", "state", "--jq", ".state"])).trim().toLowerCase() || undefined,
  transcriptAt(t) {
    const h = t.holder;
    return h?.agent === "claude" ? claudeWroteAt({ sessionId: h.sessionId, cwd: h.cwd, createdAt: h.startedAt }) : undefined;
  },
};

export async function lookForHanging(projects: string[], given: PatrolFacts, o: PatrolLooks = realLooks): Promise<{ findings: Finding[]; facts: PatrolFacts }> {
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

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerBoard, PlannerCard } from "@squadrant/shared";
import { busyUnder, lookForHanging } from "../planner-patrol.js";

const NOW = 100 * 3_600_000;
const card = (id: string, extra: Partial<PlannerCard>): PlannerCard => ({
  id, project: "alpha", title: id, text: "x", stage: "progress", createdAt: 0, updatedAt: 0, createdBy: { role: "operator", via: "cli" }, rollovers: 0, messages: [],
  column: "progress", light: "working", facts: [], lastActivityAt: NOW - 2 * 3_600_000,
  holder: { role: "crew", name: id, agent: "codex", crewTaskId: id, startedBy: { role: "daemon", via: "daemon" }, startedAt: 0 }, ...extra,
});

describe("a process under the agent that works", () => {
  const ps = ["1 0 0.0 launchd", "10 1 0.3 claude", "11 10 0.0 node mcp-server", "12 10 0.0 /bin/zsh -c source /h/.claude/shell-snapshots/s.sh && eval 'pnpm test'", "20 1 0.0 codex", "21 20 40.0 cargo test"].join("\n");
  it("is a command of its shell tool, or anything that burns CPU", () => {
    expect([10, 20, 11].map((pid) => busyUnder(ps, pid))).toEqual([true, true, false]);
  });
});

describe("the sub-process", () => {
  it("adds what it looked up to what the daemon told it, and prints the findings", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "patrol-")), "facts.json");
    writeFileSync(file, JSON.stringify({ cards: { "alpha/t1": { pid: 10 }, "alpha/t2": { pid: 20 } } }));
    const board: PlannerBoard = {
      at: NOW, today: "2026-12-27", goals: [], loose: [],
      projects: [{ name: "alpha", scope: "project:alpha", commander: "idle", mode: { is: "patrol", at: 0, by: { role: "operator", via: "cli" } } }],
      tasks: [card("t1", {}), card("t2", {}), card("t3", { light: "idle", pr: { url: "https://github.com/x/y/pull/9", state: "open", at: 0 } })],
    };
    const out = await lookForHanging(["alpha"], {
      env: { SQUADRANT_PATROL_FACTS: file }, now: () => NOW, board: async () => board,
      ps: async () => "10 1 0.0 claude\n20 1 0.0 codex\n21 20 40.0 cargo test", prState: async () => "merged", transcriptAt: () => undefined,
    });
    expect(out.findings.map((f) => `${f.task} ${f.cause}`)).toEqual(["t1 no-life", "t3 merged-unreported"]);
    expect(out.facts.cards["alpha/t2"].working).toBe(true);
    expect(out.facts.cards["alpha/t3"].merged).toBe(true);
  });
  it("asks GitHub for every pull request at once: one slow answer does not add up", async () => {
    let open = 0, most = 0;
    const board: PlannerBoard = {
      at: NOW, today: "2026-12-27", goals: [], loose: [],
      projects: [{ name: "alpha", scope: "project:alpha", commander: "idle", mode: { is: "patrol", at: 0, by: { role: "operator", via: "cli" } } }],
      tasks: ["t1", "t2", "t3"].map((id) => card(id, { light: "idle", pr: { url: `https://github.com/x/y/pull/${id.slice(1)}`, state: "open", at: 0 } })),
    };
    const out = await lookForHanging(["alpha"], { env: {}, now: () => NOW, board: async () => board, ps: async () => "", transcriptAt: () => undefined,
      prState: async () => { most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 5)); open--; return undefined; } });
    expect(most).toBe(3); expect(out.findings).toHaveLength(3);
  });
});

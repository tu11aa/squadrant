import { describe, expect, it } from "vitest";
import type { TaskRecord } from "@squadrant/shared";
import { busyUnder, crewFindings } from "../index.js";

const NOW = 100 * 3_600_000;
const MIN = 60_000;
const crew = (over: Partial<TaskRecord> = {}): TaskRecord => ({
  id: "c1", name: "login", project: "demo", provider: "claude", mode: "interactive", state: "working", task: "x",
  createdAt: NOW - 300 * MIN, lastHeartbeat: NOW - 70 * MIN, lastEvent: "task.progress", heartbeatBudgetMs: 1, attempts: [], ...over,
});
const causes = (r: TaskRecord, facts = {}, awakeSince = 0) => crewFindings([r], () => facts, NOW, awakeSince).map((f) => f.cause);

describe("crews of projects without the commander", () => {
  it("at work with no sign of life for an hour, the process and the conversation checked", () => {
    expect(causes(crew())).toEqual(["no-life"]);
    expect(causes(crew({ state: "stalled" }))).toEqual(["no-life"]);
    expect(causes(crew({ lastHeartbeat: NOW - 50 * MIN }))).toEqual([]);
    expect(causes(crew(), { working: true })).toEqual([]);
    expect(causes(crew(), { transcriptAt: NOW - MIN })).toEqual([]);
    expect(causes(crew(), {}, NOW - MIN)).toEqual([]); // the machine just woke
  });
  it("keeps the time of the crew's own last sign over a sleep", () => {
    const at = crewFindings([crew()], () => ({}), NOW, NOW - 65 * MIN);
    expect(at.map((f) => f.since)).toEqual([NOW - 70 * MIN]);
  });
  it("a question open for 30 minutes", () => {
    const q = crew({ state: "blocked", question: "which?", lastHeartbeat: NOW - 31 * MIN });
    expect(causes(q)).toEqual(["question-open"]);
    expect(causes({ ...q, lastHeartbeat: NOW - 20 * MIN })).toEqual([]);
  });
  it("not a crew the operator drives, one that ended, one that waits, or one that has a task record", () => {
    expect(causes(crew({ operatorHold: { since: 0 } }))).toEqual([]);
    expect(causes(crew({ state: "done" }))).toEqual([]);
    expect(causes(crew({ state: "awaiting-input" }))).toEqual([]);
    expect(causes(crew({ plannerTask: "t1" }))).toEqual([]);
  });
});

describe("busyUnder", () => {
  it("sees a shell command or CPU under the process, not the process itself", () => {
    const ps = "10 1 90.0 claude\n11 10 0.0 node mcp\n20 1 0.0 claude\n21 20 0.0 /bin/zsh shell-snapshots/x";
    expect(busyUnder(ps, 10)).toBe(false);
    expect(busyUnder(ps, 20)).toBe(true);
  });
});

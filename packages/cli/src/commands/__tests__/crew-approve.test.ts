import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskRecord } from "@squadrant/shared";
import { writeInitPrompt } from "@squadrant/core";
import { resolveApproveTarget } from "../crew-control.js";

// ─── resolveApproveTarget (pure) ───────────────────────────────────────────

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "task-1",
    project: "brove",
    provider: "claude",
    mode: "interactive",
    state: "review",
    task: "add the flag",
    createdAt: 0,
    lastHeartbeat: 0,
    lastEvent: "task.review",
    heartbeatBudgetMs: 300000,
    attempts: [],
    ...overrides,
  };
}

describe("resolveApproveTarget (#599)", () => {
  it("returns null when no task record matches the crew name", () => {
    expect(resolveApproveTarget([], "fix-579")).toBeNull();
    expect(resolveApproveTarget([makeTask({ name: "other-crew" })], "fix-579")).toBeNull();
  });

  it("resolves the matching record", () => {
    const task = makeTask({ name: "fix-579" });
    expect(resolveApproveTarget([task], "fix-579")).toEqual(task);
  });

  it("picks the most-recently-created record when duplicates exist (#574 tie-break)", () => {
    const older = makeTask({ id: "old", name: "fix-579", createdAt: 100 });
    const newer = makeTask({ id: "new", name: "fix-579", createdAt: 200 });
    expect(resolveApproveTarget([older, newer], "fix-579")).toEqual(newer);
  });
});

// ─── runCrewApprove (integration, mocked seams) ────────────────────────────

const loadConfig = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/shared", async () => {
  const actual = await vi.importActual<typeof import("@squadrant/shared")>("@squadrant/shared");
  return { ...actual, loadConfig };
});

describe("runCrewApprove (#599)", () => {
  beforeEach(() => {
    loadConfig.mockReset();
    loadConfig.mockReturnValue({ projects: { brove: { path: "/repo", captainName: "brove-captain" } } });
  });

  async function runAction(
    project: string,
    crew: string,
    deps: Partial<Parameters<typeof import("../crew-control.js").runCrewApprove>[2]> = {},
  ) {
    const { runCrewApprove } = await import("../crew-control.js");
    return runCrewApprove(project, crew, {
      call: vi.fn().mockResolvedValue(undefined),
      pushBranch: vi.fn(),
      createPr: vi.fn().mockReturnValue("https://github.com/x/y/pull/1"),
      getCommitSubject: vi.fn().mockReturnValue(""),
      inspectBranch: vi.fn().mockReturnValue({ aheadOfBase: 3 }),
      ...deps,
    });
  }

  it("throws the standard 404 when the project isn't registered", async () => {
    loadConfig.mockReturnValue({ projects: {} });
    await expect(runAction("ghost", "crew-1")).rejects.toThrow("Project 'ghost' not found. Run 'squadrant projects list'.");
  });

  it("throws a clear error when the crew name has no task record", async () => {
    const call = vi.fn().mockResolvedValue([]);
    await expect(runAction("brove", "ghost-crew", { call })).rejects.toThrow(
      "Crew 'ghost-crew' not found for brove. Run 'squadrant crew list brove'.",
    );
  });

  it("throws when the crew is not in 'review' state — approve is only valid after signal review", async () => {
    const call = vi.fn().mockResolvedValue([
      { id: "t1", name: "fix-579", state: "working", cwd: "/repo/.worktrees/brove-fix-579", createdAt: 1 },
    ]);
    await expect(runAction("brove", "fix-579", { call })).rejects.toThrow(
      "Crew 'fix-579' is not awaiting review (state=working). Only a crew that signaled 'review' can be approved.",
    );
  });

  it("pushes the branch, opens the PR, then emits task.done with source:'approve' to terminalize (#605)", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce([
        { id: "t1", name: "fix-579", state: "review", cwd: "/repo/.worktrees/brove-fix-579", task: "add the flag", reviewNote: "done, tests green", createdAt: 1 },
      ])
      .mockResolvedValueOnce(undefined);
    const pushBranch = vi.fn();
    const createPr = vi.fn().mockReturnValue("https://github.com/x/y/pull/42");

    const prUrl = await runAction("brove", "fix-579", { call, pushBranch, createPr });

    expect(pushBranch).toHaveBeenCalledWith("/repo/.worktrees/brove-fix-579", "crew/fix-579");
    expect(createPr).toHaveBeenCalledWith("/repo/.worktrees/brove-fix-579", {
      base: "develop",
      branch: "crew/fix-579",
      title: "done, tests green",
      body: "done, tests green",
    });
    expect(call).toHaveBeenLastCalledWith({
      kind: "event",
      project: "brove",
      event: { type: "task.done", id: "t1", resultRef: "", message: "Approved — PR opened: https://github.com/x/y/pull/42", source: "approve", pr: { url: "https://github.com/x/y/pull/42", number: 42, branch: "crew/fix-579" } },
    });
    expect(prUrl).toEqual({ outcome: "opened", prUrl: "https://github.com/x/y/pull/42" });
  });

  it("falls back to the task text as the PR body when the crew gave no review note", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce([
        { id: "t1", name: "fix-579", state: "review", cwd: "/repo", task: "add the flag", createdAt: 1 },
      ])
      .mockResolvedValueOnce(undefined);
    const createPr = vi.fn().mockReturnValue("https://x/1");
    await runAction("brove", "fix-579", { call, createPr });
    expect(createPr).toHaveBeenCalledWith("/repo", expect.objectContaining({ body: "add the flag" }));
  });

  it("the PR body falls back to the whole brief (brief.md), not the record's title", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "approve-brief-"));
    const prev = process.env.SQUADRANT_STATE_DIR;
    process.env.SQUADRANT_STATE_DIR = stateDir;
    try {
      writeInitPrompt({ stateRoot: stateDir, project: "brove", taskId: "t1", brief: "## Objective\nadd the flag\nand the tests\n", fromFile: true, completionProtocol: "P" });
      const call = vi.fn()
        .mockResolvedValueOnce([
          { id: "t1", project: "brove", name: "fix-579", state: "review", cwd: "/repo", task: "## Objective", createdAt: 1 },
        ])
        .mockResolvedValueOnce(undefined);
      const createPr = vi.fn().mockReturnValue("https://x/1");
      await runAction("brove", "fix-579", { call, createPr });
      expect(createPr).toHaveBeenCalledWith("/repo", expect.objectContaining({ body: "## Objective\nadd the flag\nand the tests" }));
    } finally {
      if (prev === undefined) delete process.env.SQUADRANT_STATE_DIR; else process.env.SQUADRANT_STATE_DIR = prev;
    }
  });

  it("falls back to the project root as cwd for a --shared crew with no recorded cwd", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce([{ id: "t1", name: "quick-fix", state: "review", task: "x", createdAt: 1 }])
      .mockResolvedValueOnce(undefined);
    const pushBranch = vi.fn();
    await runAction("brove", "quick-fix", { call, pushBranch });
    expect(pushBranch).toHaveBeenCalledWith("/repo", "crew/quick-fix");
  });

  it("prefers the branch's last commit subject as the PR title (#611)", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce([
        { id: "t1", name: "fix-579", state: "review", cwd: "/repo/.worktrees/brove-fix-579", task: "REVIEW-GATE DEMO — long noisy task prompt", reviewNote: "done, tests green", createdAt: 1 },
      ])
      .mockResolvedValueOnce(undefined);
    const createPr = vi.fn().mockReturnValue("https://x/1");
    const getCommitSubject = vi.fn().mockReturnValue("fix: make review state sticky (#608)");

    await runAction("brove", "fix-579", { call, createPr, getCommitSubject });

    expect(getCommitSubject).toHaveBeenCalledWith("/repo/.worktrees/brove-fix-579");
    expect(createPr).toHaveBeenCalledWith(
      "/repo/.worktrees/brove-fix-579",
      expect.objectContaining({ title: "fix: make review state sticky (#608)" }),
    );
  });

  it("falls back to reviewNote when there is no commit subject", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce([
        { id: "t1", name: "fix-579", state: "review", cwd: "/repo", task: "long noisy task prompt", reviewNote: "done, tests green", createdAt: 1 },
      ])
      .mockResolvedValueOnce(undefined);
    const createPr = vi.fn().mockReturnValue("https://x/1");
    await runAction("brove", "fix-579", { call, createPr, getCommitSubject: vi.fn().mockReturnValue("") });
    expect(createPr).toHaveBeenCalledWith("/repo", expect.objectContaining({ title: "done, tests green" }));
  });

  it("falls back to the task-prompt first line only as a last resort", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce([
        { id: "t1", name: "fix-579", state: "review", cwd: "/repo", task: "add the flag\nmore detail", createdAt: 1 },
      ])
      .mockResolvedValueOnce(undefined);
    const createPr = vi.fn().mockReturnValue("https://x/1");
    await runAction("brove", "fix-579", { call, createPr, getCommitSubject: vi.fn().mockReturnValue("") });
    expect(createPr).toHaveBeenCalledWith("/repo", expect.objectContaining({ title: "add the flag" }));
  });

  it("never emits task.done when pushBranch throws (push failure aborts before terminalizing)", async () => {
    const call = vi.fn().mockResolvedValueOnce([
      { id: "t1", name: "fix-579", state: "review", cwd: "/repo", task: "x", createdAt: 1 },
    ]);
    const pushBranch = vi.fn().mockImplementation(() => { throw new Error("push rejected"); });
    await expect(runAction("brove", "fix-579", { call, pushBranch })).rejects.toThrow("push rejected");
    expect(call).toHaveBeenCalledTimes(1); // only the initial list — no task.done emitted
  });

  describe("existing PR / nothing new (#748)", () => {
    const review = (extra: Record<string, unknown> = {}) => [
      { id: "t1", name: "fix-579", state: "review", cwd: "/repo/wt", task: "x", createdAt: 1, ...extra },
    ];

    it("reuses an open PR: no push, no new PR, terminalizes with that PR", async () => {
      const call = vi.fn().mockResolvedValueOnce(review()).mockResolvedValueOnce(undefined);
      const pushBranch = vi.fn();
      const createPr = vi.fn();
      const inspectBranch = vi.fn().mockReturnValue({ openPrUrl: "https://github.com/x/y/pull/7", aheadOfBase: 2 });
      const res = await runAction("brove", "fix-579", { call, pushBranch, createPr, inspectBranch });
      expect(pushBranch).not.toHaveBeenCalled();
      expect(createPr).not.toHaveBeenCalled();
      expect(res).toEqual({ outcome: "reused", prUrl: "https://github.com/x/y/pull/7" });
      expect(call).toHaveBeenLastCalledWith(expect.objectContaining({
        event: expect.objectContaining({ type: "task.done", source: "approve", pr: { url: "https://github.com/x/y/pull/7", number: 7, branch: "crew/fix-579" } }),
      }));
    });

    it("an already-merged PR just terminalizes: nothing pushed or opened", async () => {
      const call = vi.fn().mockResolvedValueOnce(review()).mockResolvedValueOnce(undefined);
      const pushBranch = vi.fn();
      const createPr = vi.fn();
      const inspectBranch = vi.fn().mockReturnValue({ mergedPrUrl: "https://github.com/x/y/pull/9", aheadOfBase: 0 });
      const res = await runAction("brove", "fix-579", { call, pushBranch, createPr, inspectBranch });
      expect(pushBranch).not.toHaveBeenCalled();
      expect(createPr).not.toHaveBeenCalled();
      expect(res).toEqual({ outcome: "already-merged", prUrl: "https://github.com/x/y/pull/9" });
      expect(call).toHaveBeenCalledTimes(2);
    });

    it("no commits beyond base: terminalizes and lists the PRs the crew reported", async () => {
      const call = vi.fn()
        .mockResolvedValueOnce(review({ reviewNote: "shipped via https://github.com/x/y/pull/11 and https://github.com/x/y/pull/12." }))
        .mockResolvedValueOnce(undefined);
      const pushBranch = vi.fn();
      const createPr = vi.fn();
      const res = await runAction("brove", "fix-579", { call, pushBranch, createPr, inspectBranch: vi.fn().mockReturnValue({ aheadOfBase: 0 }) });
      expect(pushBranch).not.toHaveBeenCalled();
      expect(createPr).not.toHaveBeenCalled();
      expect(res).toEqual({
        outcome: "nothing-new",
        reportedPrs: ["https://github.com/x/y/pull/11", "https://github.com/x/y/pull/12"],
      });
      expect(call).toHaveBeenLastCalledWith(expect.objectContaining({
        event: expect.objectContaining({ type: "task.done", source: "approve" }),
      }));
    });

    it("open PR + local commits not on the remote branch: plain push first, then reuse the PR", async () => {
      const call = vi.fn().mockResolvedValueOnce(review()).mockResolvedValueOnce(undefined);
      const pushBranch = vi.fn();
      const createPr = vi.fn();
      const inspectBranch = vi.fn().mockReturnValue({ openPrUrl: "https://github.com/x/y/pull/7", aheadOfBase: 2, aheadOfRemote: 1 });
      const res = await runAction("brove", "fix-579", { call, pushBranch, createPr, inspectBranch });
      expect(pushBranch).toHaveBeenCalledWith("/repo/wt", "crew/fix-579");
      expect(createPr).not.toHaveBeenCalled();
      expect(res).toEqual({ outcome: "reused", prUrl: "https://github.com/x/y/pull/7" });
    });

    it("open PR + non-fast-forward push: fails clearly and never terminalizes", async () => {
      const call = vi.fn().mockResolvedValueOnce(review());
      const pushBranch = vi.fn().mockImplementation(() => { throw new Error("! [rejected] (non-fast-forward)"); });
      const inspectBranch = vi.fn().mockReturnValue({ openPrUrl: "https://github.com/x/y/pull/7", aheadOfBase: 2, aheadOfRemote: 1 });
      await expect(runAction("brove", "fix-579", { call, pushBranch, inspectBranch })).rejects.toThrow(/crew\/fix-579.*not.*fast-forward|non-fast-forward/);
      expect(call).toHaveBeenCalledTimes(1);
    });

    it("merged PR but the crew kept working (HEAD != merged head): normal path, push + new PR", async () => {
      const call = vi.fn().mockResolvedValueOnce(review()).mockResolvedValueOnce(undefined);
      const pushBranch = vi.fn();
      const createPr = vi.fn().mockReturnValue("https://github.com/x/y/pull/20");
      const inspectBranch = vi.fn().mockReturnValue({ mergedPrUrl: "https://github.com/x/y/pull/9", mergedPrHeadOid: "aaa", localHead: "bbb", aheadOfBase: 2 });
      const res = await runAction("brove", "fix-579", { call, pushBranch, createPr, inspectBranch });
      expect(pushBranch).toHaveBeenCalled();
      expect(res).toEqual({ outcome: "opened", prUrl: "https://github.com/x/y/pull/20" });
    });

    it("merged PR whose head equals local HEAD (squash-merged): already-merged", async () => {
      const call = vi.fn().mockResolvedValueOnce(review()).mockResolvedValueOnce(undefined);
      const pushBranch = vi.fn();
      const inspectBranch = vi.fn().mockReturnValue({ mergedPrUrl: "https://github.com/x/y/pull/9", mergedPrHeadOid: "aaa", localHead: "aaa", aheadOfBase: 3 });
      const res = await runAction("brove", "fix-579", { call, pushBranch, inspectBranch });
      expect(pushBranch).not.toHaveBeenCalled();
      expect(res).toEqual({ outcome: "already-merged", prUrl: "https://github.com/x/y/pull/9" });
    });
  });
});

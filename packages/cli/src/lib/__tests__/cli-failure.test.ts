import { describe, expect, it, vi } from "vitest";
import { cliFailure, reportLostSignal } from "../cli-failure.js";

const run = (args: string[], error: unknown) => {
  const report = vi.fn();
  const code = cliFailure(["node", "squadrant", ...args], error, report);
  return { code, reported: report.mock.calls.map((c) => c[0]) };
};

describe("a command that fails", () => {
  it("reports a programming or system error as a fault of the commands", () => {
    expect(run(["status"], new TypeError("x of undefined"))).toMatchObject({ code: 1, reported: [{ area: "commands", what: "squadrant status crashed", first: true }] });
    expect(run(["launch", "p"], Object.assign(new Error("open"), { code: "EACCES", syscall: "open" })).reported).toHaveLength(1);
  });
  it("says nothing of a plain sentence, which is an answer, or of a daemon that is not there", () => {
    expect(run(["launch", "nope"], new Error("no project 'nope'")).reported).toEqual([]);
    expect(run(["status"], Object.assign(new Error("connect ENOENT"), { code: "ENOENT", syscall: "connect" })).reported).toEqual([]);
  });
  it("does not blame a hook for a daemon that is down or restarting: that is a fault of its own", () => {
    for (const e of [
      new Error("control plane unavailable: cannot reach squadrantd socket"),
      new Error("control plane unavailable: request timed out"),
      new Error("control plane: connection lost after the request was sent — it may or may not have been delivered; check (e.g. `squadrant crew list`) before retrying (closed without a reply)"),
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", syscall: "connect" }),
    ]) {
      expect(run(["hooks", "claude", "stop"], e)).toMatchObject({ code: 0, reported: [] });
      const report = vi.fn();
      reportLostSignal({ area: "gate", what: "a permission signal was lost", error: e }, report);
      expect(report).not.toHaveBeenCalled();
    }
    const report = vi.fn();
    reportLostSignal({ area: "gate", what: "a permission signal was lost", error: new Error("plain") }, report);
    expect(report).toHaveBeenCalledOnce();
  });

  it("a hook stays fail-open and every error counts there", () => {
    for (const args of [["hooks", "claude", "stop"], ["crew", "_hook", "post-tool-use"], ["gate", "claude", "permission-request"]]) {
      expect(run(args, new Error("plain"))).toMatchObject({ code: 0, reported: [{ area: "hooks", first: true }] });
    }
    expect(run(["gate", "mode", "on"], new Error("plain"))).toMatchObject({ code: 1, reported: [] });
  });
});

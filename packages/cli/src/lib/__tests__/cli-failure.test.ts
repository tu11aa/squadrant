import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  it("says nothing of a wrong argument", () => {
    const parse = (x: string) => { try { JSON.parse(x); } catch (e) { return e; } };
    expect(run(["task", "do", "{bad"], parse("{bad")).reported).toEqual([]);
    expect(run(["profile", "add", "--file", "nope/x.md"], Object.assign(new Error("ENOENT"), { code: "ENOENT", syscall: "open", path: resolve("nope/x.md") })).reported).toEqual([]);
    expect(run(["profile", "add", "--file=/nope/x.md"], Object.assign(new Error("ENOENT"), { code: "ENOENT", syscall: "open", path: "/nope/x.md" })).reported).toEqual([]);
    const file = join(mkdtempSync(join(tmpdir(), "cli-failure-")), "c.json");
    writeFileSync(file, "{bad: file");
    expect(run(["knowledge", "apply", "kb", file], parse("{bad: file")).reported).toEqual([]);
    expect(run(["crew", "send", "c1", "[urgent] look"], parse("{damaged state")).reported).toHaveLength(1);
    expect(run(["status"], parse("{damaged state")).reported).toHaveLength(1);
    expect(run(["task", "do", '{"type":"x"}'], parse("{damaged state")).reported).toHaveLength(1);
  });
  it("a signal lost while the daemon is away is kept, and counts when it keeps happening", () => {
    for (const e of [
      new Error("control plane unavailable: cannot reach squadrantd socket"),
      new Error("control plane unavailable: request timed out"),
      new Error("control plane: connection lost after the request was sent — it may or may not have been delivered; check (e.g. `squadrant crew list`) before retrying (closed without a reply)"),
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", syscall: "connect" }),
    ]) {
      const { code, reported } = run(["hooks", "claude", "stop"], e);
      expect(code).toBe(0);
      expect(reported).toEqual([{ area: "hooks", what: "a signal of a hook was lost while the daemon was away" }]);
      const report = vi.fn();
      reportLostSignal({ area: "gate", what: "a permission signal was lost", error: e, project: "p", task: "t", first: true }, report);
      expect(report).toHaveBeenCalledWith({ area: "gate", what: "a signal of a hook was lost while the daemon was away", project: "p", task: "t" });
    }
    const report = vi.fn();
    reportLostSignal({ area: "gate", what: "a permission signal was lost", error: new Error("plain"), first: true }, report);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ what: "a permission signal was lost", first: true }));
  });

  it("a hook stays fail-open and every error counts there", () => {
    for (const args of [["hooks", "claude", "stop"], ["crew", "_hook", "post-tool-use"], ["gate", "claude", "permission-request"]]) {
      expect(run(args, new Error("plain"))).toMatchObject({ code: 0, reported: [{ area: args[0] === "gate" ? "gate" : "hooks", first: true }] });
    }
    expect(run(["gate", "mode", "on"], new Error("plain"))).toMatchObject({ code: 1, reported: [] });
  });
});

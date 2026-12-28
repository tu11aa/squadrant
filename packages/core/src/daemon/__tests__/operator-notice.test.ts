// t65: every notice for the operator leaves one line in the daemon log, so that "was I told?" can be answered later.
import { describe, expect, it } from "vitest";
import type { DaemonContext } from "../context.js";
import { noticeOperator } from "../planner.js";

function setup(notice?: () => Promise<void>) {
  const log: string[] = [], phone: string[] = [];
  const ctx = { log: (l: string) => log.push(l), plannerHost: notice && { notice }, telegramBridge: { pushRaw: (_p: string, t: string) => { phone.push(t); } } } as unknown as DaemonContext;
  return { log, phone, say: async (task?: string) => { noticeOperator(ctx, "alpha", task, "\"Fix\" [t1] did not pass:\nCI"); await new Promise((r) => setTimeout(r, 0)); } };
}

describe("a notice for the operator", () => {
  it("is in the log with the task and the words, in one line, once cmux took it", async () => {
    const x = setup(async () => {});
    await x.say("t1"); await x.say();
    expect(x.log).toEqual(['planner: notice for alpha/t1 given to cmux: "Fix" [t1] did not pass: CI', 'planner: notice for alpha given to cmux: "Fix" [t1] did not pass: CI']);
    expect(x.phone).toHaveLength(2);
  });
  it("that could not be shown is in the log too", async () => {
    const x = setup(async () => { throw new Error("no cmux"); });
    await x.say("t1");
    expect(x.log[0]).toMatch(/^planner: notice for alpha\/t1 failed: no cmux/);
    const y = setup();
    await y.say("t1");
    expect(y.log[0]).toMatch(/^planner: notice for alpha\/t1 failed: the daemon has no way to reach cmux/);
  });
});

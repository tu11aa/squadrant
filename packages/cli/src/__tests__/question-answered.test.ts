import { describe, it, expect } from "vitest";
import { mapClaudeHookToEvent } from "@squadrant/agents";
import { reduce, EXPLICIT_BLOCK_REASON } from "@squadrant/core";
import type { ControlEvent, TaskRecord } from "@squadrant/shared";

// #1286: a crew's AskUserQuestion prompt, through the events its hooks really send.
const ask = { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Red or blue?", options: [{ label: "Red" }, { label: "Blue" }] }] } };
const asked = mapClaudeHookToEvent("PreToolUse", ask, "t1")!;
const answered = mapClaudeHookToEvent("PostToolUse", ask, "t1")!;
const turnEnd = mapClaudeHookToEvent("Stop", {}, "t1")!;
const signal = (question: string): ControlEvent => ({ type: "task.blocked", id: "t1", reason: EXPLICIT_BLOCK_REASON, question });
const permission = mapClaudeHookToEvent("PermissionRequest", ask, "t1")!;

const after = (...events: ControlEvent[]) =>
  events.reduce((r, ev, i) => reduce(r, ev, 1000 + i), { id: "t1", project: "p", state: "working", attempts: [] } as unknown as TaskRecord);

describe("an answered AskUserQuestion prompt (#1286)", () => {
  it("clears its block, and the turn then ends idle", () => {
    expect(after(asked).state).toBe("blocked");
    expect(after(asked, answered)).toMatchObject({ state: "working", question: undefined });
    expect(after(asked, answered, turnEnd).state).toBe("awaiting-input");
  });

  it("clears it in either order of the prompt's two hooks", () => {
    expect(after(permission, asked, answered).state).toBe("working");
    expect(after(asked, permission, answered).state).toBe("working");
  });

  it("leaves a block from crew signal blocked, before or during the prompt", () => {
    expect(after(signal("which db?"), answered)).toMatchObject({ state: "blocked", question: "which db?" });
    expect(after(signal("which db?"), asked, answered).state).toBe("blocked");
    expect(after(asked, signal("which db?"), answered)).toMatchObject({ state: "blocked", question: "which db?" });
  });

  it("is not cleared by another tool's end", () => {
    const bash = mapClaudeHookToEvent("PostToolUse", { tool_name: "Bash" }, "t1")!;
    expect(after(asked, bash).state).toBe("blocked");
  });
});

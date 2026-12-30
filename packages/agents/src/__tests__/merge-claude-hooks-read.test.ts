import { describe, it, expect } from "vitest";
import { mergeClaudeHooks, crewHookEvent } from "../interactive/claude.js";

const BARE = "squadrant crew _hook";
const FILE = "'/n/node' '/x/squadrant/dist/hook.js' '/x/squadrant/dist/index.js' crew _hook";
const post = (s: any) => s.hooks.PostToolUse.flatMap((m: any) => m.hooks.map((h: any) => [m.matcher, h.command]));

describe("the crew's PostToolUse hook and Read", () => {
  it("replaces what an earlier spawn wrote, in either form", () => {
    const old = mergeClaudeHooks({}, BARE, { globalHooks: true });
    expect(post(old)).toEqual([["", `${BARE} PostToolUse`]]);
    const next = mergeClaudeHooks(old, FILE, { globalHooks: true, globalReadSignals: true });
    expect(post(next)).toEqual([["^(?!Read$)", `${FILE} PostToolUse`]]);
    expect(mergeClaudeHooks(next, FILE, { globalHooks: true, globalReadSignals: true })).toEqual(next);
    expect(post(mergeClaudeHooks(next, BARE, { globalHooks: true }))).toEqual([["", `${BARE} PostToolUse`]]);
  });

  it("runs after a Read too without the global set, and a user's hook stays", () => {
    const mine = { matcher: "", hooks: [{ type: "command", command: "say read" }] };
    const next = mergeClaudeHooks({ hooks: { PostToolUse: [mine] } }, FILE, { globalHooks: true, globalReadSignals: true });
    const full = mergeClaudeHooks(next, FILE);
    expect(post(full)).toEqual([["", "say read"], ["", `${FILE} PostToolUse`]]);
  });

  it("knows its own commands", () => {
    expect(crewHookEvent(`${BARE} Stop`)).toBe("Stop");
    expect(crewHookEvent(`${FILE} Stop`)).toBe("Stop");
    expect(crewHookEvent("my-tool crew _hook Stop")).toBeUndefined();
  });
});

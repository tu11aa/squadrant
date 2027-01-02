import { describe, it, expect } from "vitest";
import { isChildClaudeHook, isClaudeCommand, isHeadlessClaude, type ProcInfo } from "../captain-own-session.js";

const reader = (chain: ProcInfo[]) => (pid: number) => chain.find((p) => p.pid === pid);
const NOPE = () => undefined;
const hook: ProcInfo = { pid: 10, ppid: 9, command: "node /x/squadrant hooks claude session-start" };
const sh = (pid: number, ppid: number): ProcInfo => ({ pid, ppid, command: "/bin/sh -c squadrant hooks claude session-start" });

describe("isClaudeCommand", () => {
  it("matches the claude binary and the node-run cli, not a shell mentioning claude", () => {
    expect(isClaudeCommand("/Users/x/.local/bin/claude --append-system-prompt-file a/captain.md")).toBe(true);
    expect(isClaudeCommand("claude -p say hi")).toBe(true);
    expect(isClaudeCommand("node /lib/node_modules/@anthropic-ai/claude-code/cli.js")).toBe(true);
    expect(isClaudeCommand("/bin/sh -c squadrant hooks claude stop")).toBe(false);
  });
});

describe("isChildClaudeHook (#1199)", () => {
  it("the captain's own claude (shell above it, no claude ancestor) is accepted", () => {
    const chain: ProcInfo[] = [hook, sh(9, 8), { pid: 8, ppid: 7, command: "claude --append-system-prompt-file x/captain.md" }, { pid: 7, ppid: 6, command: "-zsh" }, { pid: 6, ppid: 1, command: "cmux" }];
    expect(isChildClaudeHook(10, reader(chain))).toBe(false);
  });
  it("a child claude -p started from the captain's Bash is ignored", () => {
    const chain: ProcInfo[] = [
      hook, sh(9, 8), { pid: 8, ppid: 7, command: "claude -p say hi" }, { pid: 7, ppid: 6, command: "/bin/zsh -c claude -p say hi" },
      { pid: 6, ppid: 5, command: "claude --append-system-prompt-file x/captain.md" }, { pid: 5, ppid: 1, command: "-zsh" },
    ];
    expect(isChildClaudeHook(10, reader(chain))).toBe(true);
  });
  it("the shell of a global hook command between claude and node changes nothing", () => {
    const line = `/bin/sh -c H='/x/squadrant/dist/hook.js'; [ -e "$H" ] || H=; '/n/node' \${H:+"$H"} '/x/squadrant/dist/index.js' hooks claude stop`;
    const own: ProcInfo[] = [hook, { pid: 9, ppid: 8, command: line }, { pid: 8, ppid: 1, command: "claude" }];
    expect(isChildClaudeHook(10, reader(own))).toBe(false);
    const child: ProcInfo[] = [...own.slice(0, 2), { pid: 8, ppid: 7, command: "claude -p hi" }, { pid: 7, ppid: 1, command: "claude" }];
    expect(isChildClaudeHook(10, reader(child))).toBe(true);
  });
  it("first launch: needs no tracker or daemon state, so a brand-new captain session is accepted", () => {
    const chain: ProcInfo[] = [hook, { pid: 9, ppid: 8, command: "claude" }, { pid: 8, ppid: 1, command: "-zsh" }];
    expect(isChildClaudeHook(10, reader(chain))).toBe(false);
  });
  it("an unreadable chain fails open (the real captain is never locked out)", () => {
    expect(isChildClaudeHook(10, NOPE)).toBe(false);
    const cut: ProcInfo[] = [hook, { pid: 9, ppid: 8, command: "claude" }]; // pid 8 unreadable
    expect(isChildClaudeHook(10, reader(cut))).toBe(false);
  });
  it("a ppid loop terminates", () => {
    expect(isChildClaudeHook(10, () => ({ pid: 10, ppid: 10, command: "sh" }), 8)).toBe(false);
  });
});

describe("isHeadlessClaude (#1460)", () => {
  it("knows `claude -p`, also one whose parent is gone, and never an interactive session", () => {
    expect(isHeadlessClaude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" })).toBe(true);
    expect(isHeadlessClaude({ CLAUDE_CODE_ENTRYPOINT: "sdk-ts" })).toBe(true);
    expect(isHeadlessClaude({ CLAUDE_CODE_ENTRYPOINT: "cli" })).toBe(false);
    expect(isHeadlessClaude({})).toBe(false);
  });
});

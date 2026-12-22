import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createClaudeDriver } from "../claude.js";
import { createCodexDriver } from "../codex.js";
import { createGeminiDriver } from "../gemini.js";
import { createOpencodeDriver } from "../opencode.js";

// The built command is typed into a pane shell, and task text can come from Telegram or an issue.
const prompt = "a $(echo INJECTED) b `echo INJECTED` c 'quoted' \"double\" $HOME";

describe.each([
  ["claude", createClaudeDriver],
  ["codex", createCodexDriver],
  ["gemini", createGeminiDriver],
  ["opencode", createOpencodeDriver],
])("%s driver prompt quoting", (name, create) => {
  it("hands the prompt to the CLI byte for byte", () => {
    const cmd = create().buildCommand({ prompt, workdir: "/tmp", role: "crew" });
    // Stand a shell function in for the agent binary and print the argument that is the prompt.
    const script = `${name}() { for a in "$@"; do printf '%s\\0' "$a"; done; }; ${cmd}`;
    const argv = execFileSync("sh", ["-c", script], { encoding: "utf-8" }).split("\0");
    expect(argv).toContain(prompt);
  });
});

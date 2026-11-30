import { describe, it, expect } from "vitest";
import { decideHeavyCommand } from "../interactive/claude.js";

const bash = (command: string) => ({ command });
const deny = (cmd: string, cfg?: Parameters<typeof decideHeavyCommand>[3]) => decideHeavyCommand("Bash", bash(cmd), true, cfg).decision === "deny";

describe("decideHeavyCommand (light mode)", () => {
  it("allows everything when not in light mode", () => {
    expect(decideHeavyCommand("Bash", bash("npm run build"), false).decision).toBe("allow");
  });
  it("ignores non-Bash tools", () => {
    expect(decideHeavyCommand("Edit", { file_path: "a.ts" }, true).decision).toBe("allow");
  });
  it.each([
    "npm run build", "npm test", "pnpm test", "yarn build", "npx vitest run", "vitest", "pytest -q", "tsc --noEmit",
    "cargo build --release", "go test ./...", "make ci", "docker build .", "cd x && npm run build && echo ok", "squadrant verify", "./node_modules/.bin/vitest run", "pnpm exec tsc -b", "git status && jest",
  ])("denies %s", (c) => expect(deny(c)).toBe(true));
  it.each([
    "git status", "git commit -m 'fix npm test flake'", 'git commit -m "run vitest in CI"', "rg tsc src", "ls", "gh pr create --title 'make ci faster'",
    "npm install", "cat package.json", "git push",
  ])("allows %s", (c) => expect(deny(c)).toBe(false));
  it("allowPatterns exempt a single-file test", () => {
    const cfg = { allowPatterns: ["vitest run \\S+\\.test\\.ts"] };
    expect(deny("npx vitest run src/a.test.ts", cfg)).toBe(false);
    expect(deny("npx vitest run", cfg)).toBe(true);
  });
  it("denyPatterns extend the list; a bad regex is skipped", () => {
    expect(deny("./scripts/full-e2e.sh", { denyPatterns: ["full-e2e"] })).toBe(true);
    expect(deny("npm test", { denyPatterns: ["(["] })).toBe(true);
  });
  it("the deny reason tells the agent what to do instead", () => {
    const r = decideHeavyCommand("Bash", bash("npm test"), true);
    expect(r.reason).toMatch(/commit and push/i);
  });
});

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// t133: what a session reads without opening the live-check skill. Each text that says where to write a check by
// hand has it make a run folder first, or the next check replaces the one before.
const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../../../${path}`, import.meta.url)), "utf-8");

describe("a live check by hand keeps the runs before it", () => {
  it.each([
    "templates/task-captain.claude.md",
    "templates/task-crew.claude.md",
    "templates/crew.claude.md",
    "templates/crew.generic.md",
    "templates/crew.opencode.md",
    "packages/core/src/planner/auto-run.ts",
    "packages/core/src/crew-signal-tools.ts",
    "packages/cli/src/commands/live-check.ts",
    "plugin/skills/workspace/SKILL.md",
  ])("%s says to make a run folder first", (path) => {
    expect(read(path)).toContain("squadrant live-check run <");
  });
});

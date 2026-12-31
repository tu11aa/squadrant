import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeHooks } from "@squadrant/workspaces";
import { writeCrewHooks } from "../crew.js";

describe("the hooks a claude crew gets", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "sq-crew-hooks-")); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const CLI = "'/n/node' '/g/squadrant/dist/index.js'";
  const HOOK = `H='/g/squadrant/dist/hook.js'; [ -e "$H" ] || H=; '/n/node' \${H:+"$H"} '/g/squadrant/dist/index.js'`;

  it.each([["from before hook.js", CLI, ""], ["that runs through hook.js", HOOK, "^(?!Read$)"]])(
    "with a global set %s the PostToolUse matcher is '%s'", (_name, cliCmd, matcher) => {
      installClaudeHooks({ settingsPath: path.join(os.homedir(), ".claude", "settings.json"), cliCmd });
      const written = JSON.parse(fs.readFileSync(writeCrewHooks(dir), "utf-8"));
      expect(written.hooks.PostToolUse.map((m: { matcher: string }) => m.matcher)).toEqual([matcher]);
      expect(Object.keys(written.hooks).sort()).toEqual(["PostToolUse", "SubagentStop"]);
    });
});

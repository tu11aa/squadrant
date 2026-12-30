import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeHooks, globalClaudeHooksInstalled, globalReadHookSignals } from "../native-hook-source.js";

const CLI = "'/n/node' '/g/node_modules/squadrant/dist/index.js'";
const HOOK = "'/n/node' '/g/node_modules/squadrant/dist/hook.js' '/g/node_modules/squadrant/dist/index.js'";

describe("hooks through dist/hook.js", () => {
  it("swap to it, back to a build before it and on again: one handler each, others untouched", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sq-hooks-"));
    const file = path.join(dir, "settings.json");
    const foreign = { matcher: "", hooks: [{ type: "command", command: "say done" }] };
    fs.writeFileSync(file, JSON.stringify({ model: "x", hooks: { Stop: [foreign] } }));
    const install = (cliCmd: string) => installClaudeHooks({ settingsPath: file, cliCmd });
    const commands = () => Object.values(JSON.parse(fs.readFileSync(file, "utf-8")).hooks as Record<string, { hooks: { command: string }[] }[]>)
      .flat().flatMap((m) => m.hooks.map((h) => h.command)).filter((c) => c !== "say done");

    install(CLI);
    const count = commands().length;
    expect(globalReadHookSignals(file)).toBe(false);
    for (const cliCmd of [HOOK, CLI, HOOK]) {
      install(cliCmd);
      expect(commands()).toHaveLength(count);
      expect(commands().every((c) => c.startsWith(`${cliCmd} hooks claude `) || c.startsWith(`${cliCmd} gate claude `))).toBe(true);
      expect(globalClaudeHooksInstalled(file)).toBe(true);
    }
    expect(globalReadHookSignals(file)).toBe(true);
    const after = JSON.parse(fs.readFileSync(file, "utf-8"));
    expect(after.model).toBe("x");
    expect(after.hooks.Stop).toContainEqual(foreign);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeHooks, globalClaudeHooksInstalled, globalReadHookSignals } from "../native-hook-source.js";

const CLI = "'/n/node' '/g/node_modules/squadrant/dist/index.js'";
const HOOK = `H='/g/node_modules/squadrant/dist/hook.js'; [ -e "$H" ] || H=; '/n/node' \${H:+"$H"} '/g/node_modules/squadrant/dist/index.js'`;

// How a build from before hook.js tells its own entries, copied from develop at 9c9ac22b.
const ownedByOlderBuild = (command: string, sub: string) => {
  const m = command.match(/^(.*) (?:hooks|gate) claude (\S+)$/);
  return !!m && m[2] === sub && (m[1] === "squadrant" || /squadrant\/dist\/index\.js'?$/.test(m[1]));
};
const installedByOlderBuild = (command: string, sub: string) => new RegExp(`(^squadrant|dist/index\\.js'?) (hooks|gate) claude ${sub}$`).test(command);

describe("hooks through dist/hook.js", () => {
  it.each(["/g/node_modules", "/my tools", "/it's here"])("a build from before it knows the command as its own (%s)", (folder) => {
    const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
    const cli = `H=${q(`${folder}/squadrant/dist/hook.js`)}; [ -e "$H" ] || H=; '/n/node' \${H:+"$H"} ${q(`${folder}/squadrant/dist/index.js`)}`;
    for (const [verb, sub] of [["hooks", "stop"], ["gate", "permission-request"]]) {
      expect(ownedByOlderBuild(`${cli} ${verb} claude ${sub}`, sub)).toBe(true);
      expect(installedByOlderBuild(`${cli} ${verb} claude ${sub}`, sub)).toBe(true);
    }
  });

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
      expect(commands().every((c) => c.replace(": some tools; ", "").replace(/^\[ -z .*? && exit 0; /, "").startsWith(cliCmd) && / (hooks|gate) claude \S+$/.test(c))).toBe(true);
      expect(globalClaudeHooksInstalled(file)).toBe(true);
    }
    expect(globalReadHookSignals(file)).toBe(true);
    const after = JSON.parse(fs.readFileSync(file, "utf-8"));
    expect(after.model).toBe("x");
    expect(after.hooks.Stop).toContainEqual(foreign);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeHooks } from "../native-hook-source.js";

describe("installClaudeHooks on a settings file it cannot use", () => {
  let dir: string;
  let settingsPath: string;
  let logs: string[];
  const install = () => installClaudeHooks({ settingsPath, log: (m) => logs.push(m) });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sq-hooks-"));
    settingsPath = path.join(dir, "settings.json");
    logs = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each([['{"permissions": {"allow": ["Bash"]},}'], ["[1, 2]"], ["null"], ['{"hooks": {"Stop": [{"matcher": "", "hooks": [{"type": "command", "command": "squadrant hooks claude workspace-turn-end"}]}]},}']])("leaves %s byte-identical and logs one line", (body) => {
    fs.writeFileSync(settingsPath, body);
    install();
    expect(fs.readFileSync(settingsPath, "utf-8")).toBe(body);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(settingsPath);
  });

  it("does not replace a file it cannot read", () => {
    fs.writeFileSync(settingsPath, '{"model":"x"}', { mode: 0o000 });
    install();
    fs.chmodSync(settingsPath, 0o600);
    expect(fs.readFileSync(settingsPath, "utf-8")).toBe('{"model":"x"}');
    expect(logs).toHaveLength(1);
  });

  it("writes atomically through a symlink, keeping the file mode", () => {
    const real = path.join(dir, "dotfiles-settings.json");
    fs.writeFileSync(real, '{"model":"x"}', { mode: 0o640 });
    fs.symlinkSync(real, settingsPath);
    install();
    expect(fs.lstatSync(settingsPath).isSymbolicLink()).toBe(true);
    expect(fs.statSync(real).mode & 0o777).toBe(0o640);
    const written = JSON.parse(fs.readFileSync(real, "utf-8"));
    expect(written.model).toBe("x");
    expect(written.hooks.Stop).toBeDefined();
  });
});

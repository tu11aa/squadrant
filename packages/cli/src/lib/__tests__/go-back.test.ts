import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lockUpdate, startGoBack } from "../daemon-job.js";
import { asOperator, plannerActor } from "../planner-client.js";
import { backChangesDaemon } from "../swap-install.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "go-back-")); vi.stubEnv("SQUADRANT_CONFIG", path.join(root, "config.json")); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("going back from the tab", () => {
  const start = vi.fn(() => ({ unref() {} }));
  const go = (ok = true) => startGoBack("/pkg/dist/index.js", true, async () => ({ ok, message: ok ? "" : "no build" }), start as never);
  beforeEach(() => { start.mockClear(); });

  it("says that an update is at work instead of a yes that does nothing", async () => {
    const free = lockUpdate()!;
    expect(await go()).toEqual({ ok: false, message: expect.stringMatching(/at work right now/) });
    expect(start).not.toHaveBeenCalled();
    free();
    expect(await go()).toMatchObject({ ok: true });
    // The process that does it can take the lock.
    lockUpdate()!();
  });
  it("starts nothing when there is nothing to go back to", async () => {
    expect(await go(false)).toMatchObject({ ok: false });
    expect(start).not.toHaveBeenCalled();
  });
  it("is the operator's click, also when the dashboard was started from an agent's session", async () => {
    for (const [k, v] of Object.entries({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s", SQUADRANT_ROLE: "captain", SQUADRANT_COMMANDER: "1", SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_CREW_TASK_ID: "c", SQUADRANT_SIDE_NAME: "x", SQUADRANT_PATROL_DAEMON_LABEL: "com.x" })) vi.stubEnv(k, v);
    await go();
    const [, args, o] = start.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
    expect(args.slice(1)).toEqual(["patrol", "back", "--yes"]);
    expect(plannerActor("cli", undefined, o.env)).toEqual({ role: "operator", via: "cli" });
    expect(o.env).toMatchObject({ SQUADRANT_CONFIG: path.join(root, "config.json"), SQUADRANT_PATROL_DAEMON_LABEL: "com.x" });
    expect(asOperator({ PATH: "/bin", AI_AGENT: "x" })).toEqual({ PATH: "/bin" });
  });
});

it("an installed build that cannot be read counts as another daemon, instead of an error of the file", () => {
  expect(backChangesDaemon(path.join(root, "lib", "node_modules", "squadrant"))).toBe(true);
});

// A cmux call that fails while cmux runs reaches Patrol; cmux that is closed does not, and no message text leaves with it.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { _resetReportCapForTest, stateRoot, type FaultEntry } from "@squadrant/shared";

const cmux = vi.hoisted(() => ({ bin: "", timeout: 0 }));
// Node's own kill, only sooner than the 15 s of the driver.
vi.mock("node:child_process", async (real) => {
  const cp = await real<typeof import("node:child_process")>();
  const execFile = (file: string, args: string[], o: object, done: () => void) => cp.execFile(file, args, cmux.timeout ? { ...o, timeout: cmux.timeout } : o, done);
  return { ...cp, execFile };
});
vi.mock("@squadrant/shared", async (real) => ({ ...(await real<object>()), resolveCmuxBin: () => cmux.bin }));
const { createCmuxDriver } = await import("../cmux.js");
const { DaemonCmux } = await import("../../cmux-daemon/daemon-cmux.js");

const patrol = join(stateRoot(), "patrol");
const reports = (): FaultEntry[] => { try { return readdirSync(join(patrol, "inbox")).sort().map((f) => JSON.parse(readFileSync(join(patrol, "inbox", f), "utf-8")) as FaultEntry); } catch { return []; } };
/** A cmux that runs this shell line. */
const runs = (script: string) => { cmux.bin = join(mkdtempSync(join(tmpdir(), "sq-cmux-")), "cmux"); writeFileSync(cmux.bin, `#!/bin/sh\n${script}\n`); chmodSync(cmux.bin, 0o755); };
const driver = createCmuxDriver();

beforeEach(() => { cmux.timeout = 0; rmSync(patrol, { recursive: true, force: true }); _resetReportCapForTest(); });

describe("what fails in cmux", () => {
  it("an error or an answer that cannot be read is told, for the third time", async () => {
    runs("echo 'internal error' >&2; exit 1");
    expect(await driver.list()).toEqual([]);
    runs("echo nonsense");
    expect(await driver.list()).toEqual([]);
    expect(await driver.listSurfaces("workspace:1")).toEqual([]);
    expect(reports()).toMatchObject([
      { area: "cmux", what: "cmux: the workspaces were not listed", first: false, error: { message: expect.stringMatching(/^Command failed: \S+ workspace list\ninternal error/) } },
      { area: "cmux", what: "cmux: the list of workspaces cannot be read", first: false },
      { area: "cmux", what: "cmux: the list of tabs cannot be read", first: false },
    ]);
  });

  it("a call that the time limit ends says so, without the words that were sent", async () => {
    runs("exec sleep 30");
    cmux.timeout = 100;
    expect(await driver.list()).toEqual([]);
    await expect(driver.send("workspace:1", "SECRET WORDS")).rejects.toThrow(/^cmux timeout after 15000ms on: send --workspace$/);
    expect(reports()[0]).toMatchObject({ what: "cmux: the workspaces were not listed", error: { name: "CmuxTimeoutError", message: "cmux timeout after 15000ms on: workspace list" } });
    expect(JSON.stringify(reports())).not.toContain("SECRET");
  });

  it("not cmux that is closed, nor a workspace that is gone", async () => {
    for (const said of ["Error: Failed to connect to socket at /x/cmux.sock (Connection refused, errno 61)", "Error: not_found: Workspace not found"]) {
      runs(`echo '${said}' >&2; exit 1`);
      expect(await driver.listSurfaces("workspace:1")).toEqual([]);
    }
    cmux.bin = "/nowhere/cmux";
    expect(await driver.list()).toEqual([]);
    expect(reports()).toEqual([]);
  });

  it("a text that was not put into a pane is lost: told at once, without its words", async () => {
    const error = Object.assign(new Error("Command failed: cmux send --surface s SECRET WORDS\nbroken pipe"), { cmd: "cmux send --surface s SECRET WORDS" });
    const d = new DaemonCmux({ ...driver, sendToSurface: async () => { throw error; } });
    await d.send({ workspaceId: "w", surfaceId: "s", title: "" }, "SECRET WORDS");
    expect(reports()).toMatchObject([{ area: "cmux", first: true, error: { message: "Command failed: cmux send --surface\nbroken pipe" } }]);
    expect(JSON.stringify(reports())).not.toContain("SECRET");
  });
});

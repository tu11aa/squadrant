// captain-restart-host.ts — #1179: the CLI-edge half of the daemon's captain restart.
//
// The restart operation itself lives in @squadrant/core (daemon/captain-restart.ts). Core may not import
// the agents/workspaces packages, so the daemon host wires these operations in: the launch line comes
// from `squadrant launch --print-command` (the one place a captain command is built), the shell typing
// and the CMUX ids from the cmux runtime, the peer socket from the tracked-session resolver.
import { execFile } from "node:child_process";
import { parseLaunchLine, isDaemonSocketLive, type CaptainRestartHost } from "@squadrant/core";
import { loadConfig, slotTabTitle, workspaceTitle } from "@squadrant/shared";
import { makeFloorProbe, movedSession } from "@squadrant/agents";
import { createCmuxDriver, parseDraftFromScreen } from "@squadrant/workspaces";

/** Run the CLI; resolve stdout, reject with the captured output on a non-zero exit. */
export function runCli(cliBin: string, argv: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [cliBin, ...argv], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const out = `${stdout ?? ""}${stderr ?? ""}`.trim().split("\n").slice(-5).join(" | ");
        reject(new Error(`squadrant ${argv.join(" ")} failed: ${out || err.message}`));
        return;
      }
      resolve(stdout ?? "");
    });
  });
}

export function buildCaptainRestartHost(o: {
  cliBin: string;
  captainSocket: (project: string) => string | undefined;
  run?: (argv: string[], timeoutMs: number) => Promise<string>;
}): CaptainRestartHost {
  const run = o.run ?? ((argv, ms) => runCli(o.cliBin, argv, ms));
  const runtime = createCmuxDriver();
  const floor = makeFloorProbe();
  return {
    async launchLine(project) {
      const out = await run(["launch", project, "--fresh", "--print-command"], 30_000);
      const line = parseLaunchLine(out);
      if (!line) throw new Error(`launch --print-command printed no launch line: ${out.trim().split("\n").slice(-3).join(" | ")}`);
      return line;
    },
    // What the operator typed into the bare shell since the old session ended would prefix the command.
    async typeLine(surface, line) {
      await runtime.sendKeyToPane(surface, "ctrl+u");
      await runtime.sendToPane(surface, line);
    },
    async retitle(project, surface) {
      const proj = loadConfig().projects[project];
      await runtime.renamePane?.(surface, slotTabTitle(project, proj));
      await runtime.renameWorkspace?.(surface.workspaceId, workspaceTitle(project, proj));
    },
    paneEnv: async (surface) => runtime.paneEnv?.(surface),
    launchFresh: async (project) => { await run(["launch", project, "--fresh", "--headless"], 120_000); },
    captainSocket: o.captainSocket,
    async inputState(surface) {
      const s = await runtime.inputState?.(surface);
      if (s === "empty" || s === "draft" || s === "dialog") return s;
      const text = parseDraftFromScreen(await runtime.readPaneScreen(surface).catch(() => /* harmless: an empty screen has no draft in it */ ""));
      return text === null ? undefined : text ? "draft" : "empty";
    },
    movedAway(socket) {
      const to = movedSession(socket);
      return to && { idle: to.status !== "busy" && to.status !== "waiting" };
    },
    socketLive: (path) => isDaemonSocketLive(path),
    processAlive: (pid, procStart) => floor(pid, procStart) === "alive",
  };
}

// t52: at boot the daemon looks at a kept done before it takes in that the crew's process or tab is gone.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/sq-kept-${process.pid}-${Date.now()}`;
  process.env.SQUADRANT_CONFIG = `${dir}/config.json`; // read when shared is imported
  return { dir };
});

import { createStore, keepCrewReport, sendRequest } from "@squadrant/core";
import { getDefaultConfig, type PlannerTask, type TaskRecord } from "@squadrant/shared";
import type { DaemonCmux } from "@squadrant/workspaces";
import { startSquadrantd } from "../squadrantd.js";

const repo = path.join(env.dir, "app"), wt = path.join(env.dir, "wt"), state = path.join(env.dir, "state"), sock = path.join(env.dir, "c.sock");
let stop: (() => Promise<void>) | undefined;
afterEach(async () => { await stop?.(); fs.rmSync(env.dir, { recursive: true, force: true }); });

it.each(["the pid floor", "the SessionEnd hook", "a captain that is gone"])("a kept done counts although the end of its crew is noticed first (%s)", async (how) => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { stdio: "ignore" });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(env.dir, "config.json"), JSON.stringify({ ...getDefaultConfig(), projects: { app: { path: repo, captainName: "c", commander: true } } }));
  git(repo, "init", "-q", "-b", "main"); git(repo, "commit", "-q", "--allow-empty", "-m", "init"); git(repo, "worktree", "add", "-q", "-b", "crew/t1", wt);
  fs.writeFileSync(path.join(wt, "f"), "x"); git(wt, "add", "-A"); git(wt, "commit", "-qm", "work");
  const start = () => startSquadrantd({ stateRoot: state, sockPath: sock, sweepMs: 0, isSurfaceAlive: async () => "gone", daemonCmux: cmux });
  const cmux = { send: async () => {}, listSurfaces: async () => [], readScreen: async () => null, isAvailable: async () => true, findWorkspaceId: async () => null } as unknown as DaemonCmux;
  const crew: TaskRecord = { id: "c1", name: "t1", project: "app", provider: "claude", mode: "interactive", state: "working", task: "x", plannerTask: "t1", cwd: wt, createdAt: 1, lastHeartbeat: Date.now(), lastEvent: "", heartbeatBudgetMs: 1e6, attempts: [] };

  stop = start().stop;
  await sendRequest(sock, { kind: "planner-do", project: "app", action: { type: "task.create", title: "Fix it", difficulty: "easy" }, by: { role: "operator", via: "cli" } });
  await sendRequest(sock, { kind: "dispatch", record: crew });
  await stop();
  keepCrewReport(state, { project: "app", at: Date.now(), taskId: "c1", signal: "done", message: "built", noLiveCheck: "a test" });

  fs.writeFileSync(path.join(state, "activity.json"), JSON.stringify([{ paneKey: "captain:app", agent: "claude", project: "app", role: "captain", sessionId: "s", pid: 424242, procStart: null, activity: "idle", source: "hook", at: 1 }]));

  const again = start();
  stop = again.stop;
  if (how === "a captain that is gone") await again.tickDelivery!();
  else await sendRequest(sock, { kind: "event", project: "app", event: { type: "task.session.ended", id: "c1", ...(how === "the pid floor" ? { source: "pid-floor" } : {}) } });
  await vi.waitFor(() => expect(createStore(state).get("app", "c1")!.state).not.toBe("working"), 10_000);
  const { tasks } = (await sendRequest(sock, { kind: "planner-board", projects: ["app"] })) as { tasks: PlannerTask[] };
  expect(createStore(state).get("app", "c1")!.state).toBe("done");
  expect(tasks[0]).toMatchObject({ finished: { note: "built", check: { noLiveCheck: "a test" } } });
}, 30_000);

// #1298: the commander is off unless a project switches it on. Off: every notice, launch line and tool is what it was.
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captainLaunchLine, readUndelivered, sendRequest, sideLaunchLine, type SideRecord } from "@squadrant/core";
import { buildAgentCmd, CapabilityRegistry, createClaudeDriver } from "@squadrant/agents";
import { getDefaultConfig, type ControlEvent, type TaskRecord } from "@squadrant/shared";
import { startSquadrantd } from "../squadrantd.js";

let dir: string;
let stop: (() => Promise<void> | void) | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cmdr-")); });
afterEach(async () => { await stop?.(); stop = undefined; rmSync(dir, { recursive: true, force: true }); });

const bridge = () => ({ start: vi.fn(), stop: vi.fn(), pushLifecycle: vi.fn(), pushRaw: vi.fn(), health: vi.fn(() => ({ polling: false, lastSuccessfulPollAt: null, lastError: null, lastErrorAt: null })) });
const rec = (id: string): TaskRecord => ({ id, name: "one", project: "shop", provider: "claude", mode: "interactive", state: "working", task: "x", createdAt: 1, lastHeartbeat: Date.now(), lastEvent: "", heartbeatBudgetMs: 1e6, attempts: [] });
const EVENTS: ControlEvent[] = [
  { type: "task.blocked", id: "c1", reason: "explicit", question: "Which one?" },
  { type: "task.review", id: "c1", message: "look" },
  { type: "task.done", id: "c1", resultRef: "", message: "all good", source: "approve" },
];

describe("a project with the switch off", () => {
  it("sends every crew notice to the captain's mailbox and to Telegram, and keeps no task records", async () => {
    const tg = bridge();
    const sock = join(dir, "c.sock");
    stop = startSquadrantd({ stateRoot: join(dir, "state"), sockPath: sock, sweepMs: 0, telegramBridge: tg as never }).stop;
    await sendRequest(sock, { kind: "seed", record: rec("c1") });
    for (const event of EVENTS) await sendRequest(sock, { kind: "event", project: "shop", event });
    await new Promise((r) => setTimeout(r, 100));
    const box = await readUndelivered(join(dir, "state"), "shop");
    expect(box.map((e) => e.kind)).toEqual(["task.blocked", "task.review", "task.done"]);
    expect(box[0].message).toContain("CREW BLOCKED");
    expect(tg.pushLifecycle.mock.calls.map((c) => c[1].type)).toEqual(["task.blocked", "task.review", "task.done"]);
    expect(tg.pushRaw).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "state", "_planner"))).toBe(false);
    await expect(sendRequest(sock, { kind: "planner-do", project: "shop", action: { type: "task.create", title: "x" }, by: { role: "operator", via: "cli" } })).rejects.toThrow(/no project|commander is off/);
    expect(await sendRequest(sock, { kind: "planner-board" })).toMatchObject({ projects: [], tasks: [], goals: [], loose: [] });
  });
});

describe("launch lines", () => {
  const launch = (roleFile?: string) => {
    const templates = join(dir, "templates");
    mkdirSync(templates, { recursive: true });
    for (const r of ["captain", "commander"]) writeFileSync(join(templates, `${r}.claude.md`), r);
    const registry = new CapabilityRegistry({ claude: createClaudeDriver() } as never);
    return captainLaunchLine({
      workspaceName: "w", role: "captain", ...(roleFile ? { roleFile } : {}), cwd: "/p", forceFreshOverride: true, sessionsPath: join(dir, "sessions.json"), templatesDir: templates,
      paneKey: "captain:shop", runtime: {} as never, agentCmdFactory: () => buildAgentCmd("claude", registry, roleFile ?? "captain", true, "auto", "opus", templates, "/s.sock", "squadrant-captain-shop"),
    });
  };
  it("a captain's is byte for byte what it was", () => {
    expect(launch()).toBe(`cd '/p' && SQUADRANT_PANE_KEY=captain:shop SQUADRANT_ROLE=captain claude -n squadrant-captain-shop --permission-mode auto --model opus --append-system-prompt-file ${dir}/templates/captain.claude.md --messaging-socket-path /s.sock`);
  });
  it("the commander's differs only in its marker and its role file", () => {
    expect(launch("commander")).toBe(launch().replace("SQUADRANT_ROLE=captain ", "SQUADRANT_ROLE=captain SQUADRANT_COMMANDER=1 ").replace("captain.claude.md", "commander.claude.md"));
  });
  it("a research session's is byte for byte what it was, and a task's captain adds its task", () => {
    const base: SideRecord = { name: "n", project: "shop", role: "research", topic: "t", agent: "claude", cwd: "/p", state: "open", createdAt: "", lastActiveAt: "" };
    expect(sideLaunchLine(base, getDefaultConfig(), "claude x")).toBe("cd '/p' && SQUADRANT_SIDE_SESSION=1 SQUADRANT_SIDE_PROJECT='shop' SQUADRANT_SIDE_NAME='n' claude x");
    expect(sideLaunchLine({ ...base, role: "captain", plannerTask: "t1" }, getDefaultConfig(), "claude x"))
      .toBe("cd '/p' && SQUADRANT_SIDE_SESSION=1 SQUADRANT_SIDE_PROJECT='shop' SQUADRANT_SIDE_NAME='n' SQUADRANT_PLANNER_TASK='t1' SQUADRANT_PLANNER_ROLE=captain SQUADRANT_PANE_KEY='task:shop/t1' claude x");
  });
});

it("the switch is absent from a new config", () => {
  expect(JSON.stringify(getDefaultConfig())).not.toMatch(/commander"|planner"/);
  expect(readFileSync(new URL("../../../../templates/captain.claude.md", import.meta.url), "utf-8")).not.toMatch(/commander|planner_/i);
});

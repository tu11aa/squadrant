// t73: the operator's own session keeps its model when it becomes a captain, and is never weaker than Opus.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultConfig, saveConfig, stateRoot, type PlannerTask } from "@squadrant/shared";
import { readSideRecord, writeSideRecord, type SideRecord, type SideSpawnDeps } from "@squadrant/core";

const h = vi.hoisted(() => ({ task: undefined as unknown, holders: [] as Record<string, unknown>[], resumed: [] as { rec: unknown; line: string }[] }));
vi.mock("../planner-client.js", async (orig) => ({ ...(await orig<object>()), plannerBrief: async () => ({ task: h.task, brief: "THE BRIEF" }) }));
vi.mock("../squadrantd-call.js", async (orig) => ({ ...(await orig<object>()), squadrantdCall: async (m: { kind: string; holder?: Record<string, unknown> }) => { if (m.holder) h.holders.push(m.holder); return { name: "ideas" }; } }));
vi.mock("@squadrant/core", async (orig) => {
  const core = await orig<typeof import("@squadrant/core")>();
  return { ...core, runSideResume: async (i: { project: string; name: string }, _c: unknown, deps: SideSpawnDeps) => {
    h.resumed.push({ rec: core.readSideRecord(process.env.SQUADRANT_STATE_DIR!, i.project, i.name), line: deps.agentCmdFactory("/w", undefined, undefined, { kind: "resume", id: "S" }) });
    return { workspaceId: "w", surfaceId: "s" };
  } };
});
const { resumeTaskSession, roleLaunchLine } = await import("../planner-session.js");
const { joinLaunchLine, runCaptainJoin } = await import("../captain-join.js");
const { runSideResume } = await import("../../commands/side.js");
const { captainChange } = await import("../captain-model.js");

let repo = "";
/** The conversation of session S: its answers, the last one last. */
const ran = (...models: [model: string, effort?: string][]) => {
  const dir = join(homedir(), ".claude", "projects", "-any"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "S.jsonl"), models.map(([model, effort]) => JSON.stringify({ type: "assistant", requestedModel: model, ...(effort ? { effort } : {}), message: { model } })).join("\n"));
};
beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "cm-")));
  const cfg = getDefaultConfig();
  cfg.projects.shop = { path: repo, captainName: "c", spokeVault: "", host: "local", commander: true };
  cfg.defaults.roles = { ...cfg.defaults.roles, captain: { agent: "claude", model: "opus", thinking: "high" }, crew: { agent: "claude", model: "sonnet" } };
  saveConfig(cfg);
  rmSync(join(stateRoot(), "shop"), { recursive: true, force: true }); rmSync(join(homedir(), ".claude"), { recursive: true, force: true });
  h.holders = []; h.resumed = [];
});
/** A card held by session S. `by`: who started that session. */
const held = (by: "session" | "daemon", role: "captain" | "crew" | "session" = "captain") => {
  h.task = { id: "t1", project: "shop", title: "Price list", messages: [], holder: { role, name: "t1-price-list", agent: "claude", sessionId: "S", cwd: repo, startedBy: { role: by, via: "cli" }, startedAt: 1 } } as unknown as PlannerTask;
};
/** A long line is typed as a file that is run; this is what runs. */
const typed = (line: string) => { const f = /'([^']*\/launch\/[^']*)'/.exec(line); return f ? readFileSync(f[1], "utf-8") : line; };
const flags = (line: string) => /--model (\S+)(?: --effort (\S+))?/.exec(typed(line))!.slice(1, 3);

describe("a session that takes a task", () => {
  it.each([
    ["Fable with its thinking level", [["claude-fable-5-2", "medium"]], ["claude-fable-5-2", "medium"]],
    ["Opus with its thinking level", [["claude-opus-5-6", "max"]], ["claude-opus-5-6", "max"]],
    ["the model it was switched to", [["claude-sonnet-5-6", "low"], ["claude-fable-5-2", "low"]], ["claude-fable-5-2", "low"]],
    ["Opus instead of Sonnet, with the captain's thinking level", [["claude-sonnet-5-6", "low"]], ["opus", "high"]],
    ["Opus instead of Haiku", [["claude-haiku-5-5", "low"]], ["opus", "high"]],
    ["a model nobody here knows", [["claude-next-1", "xhigh"]], ["claude-next-1", "xhigh"]],
    ["the captain's thinking level when its own is not known", [["claude-fable-5-2", "ultra"]], ["claude-fable-5-2", "high"]],
  ] as [string, [string, string?][], string[]][])("comes back on %s, and again after a close", async (_what, models, want) => {
    ran(...models); held("session");
    expect(flags(await roleLaunchLine("shop", "t1"))).toEqual(want);
    await resumeTaskSession("shop", "t1");
    expect(flags(h.resumed[0].line)).toEqual(want);
    expect(h.holders.map((x) => x.model)).toEqual([want[0], want[0]]);
  });
  it("comes back on the configured captain model when its conversation does not say", async () => {
    held("session");
    expect(flags(await roleLaunchLine("shop", "t1"))).toEqual(["opus", "high"]);
  });
});

it("a captain the commander started stays on the configured model, whatever was typed in it", async () => {
  ran(["claude-fable-5-2", "low"]); held("daemon");
  await resumeTaskSession("shop", "t1");
  expect(flags(h.resumed[0].line)).toEqual(["opus", "high"]);
  expect(h.holders).toMatchObject([{ role: "captain", model: "opus" }]);
});

it.each(["crew", "session"] as const)("a session held as %s from before comes back as the captain", async (role) => {
  ran(["claude-fable-5-2", "low"]); held("session", role);
  if (role === "crew") writeSideRecord(stateRoot(), { name: "t1-price-list", project: "shop", role: "crew", topic: "Price list", agent: "claude", cwd: repo, sessionId: "S", plannerTask: "t1", state: "open", createdAt: "2026", lastActiveAt: "2026" });
  await resumeTaskSession("shop", "t1");
  expect(h.resumed[0].rec).toMatchObject({ role: "captain", sessionId: "S" });
  expect(h.resumed[0].line).toContain("-n squadrant-captain-shop-t1-price-list");
  expect(h.holders).toMatchObject([{ role: "captain" }]);
});

describe("a captain without a task", () => {
  it("keeps the model of the session that joined, and again when it is reopened", async () => {
    ran(["claude-fable-5-2", "medium"]);
    expect(flags(await joinLaunchLine({ project: "shop", name: "ideas", sessionId: "S", cwd: repo }))).toEqual(["claude-fable-5-2", "medium"]);
    await runSideResume("shop", "ideas");
    expect(flags(h.resumed[0].line)).toEqual(["claude-fable-5-2", "medium"]);
  });
  it("is never weaker than Opus", async () => {
    ran(["claude-sonnet-5-6", "low"]);
    expect(flags(await joinLaunchLine({ project: "shop", name: "ideas", sessionId: "S", cwd: repo }))).toEqual(["opus", "high"]);
  });
  it("that squadrant opened stays on the configured model", async () => {
    ran(["claude-fable-5-2", "low"]);
    const rec: SideRecord = { name: "opened", project: "shop", role: "captain", topic: "", agent: "claude", cwd: repo, sessionId: "S", state: "open", createdAt: "2026", lastActiveAt: "2026" };
    writeSideRecord(stateRoot(), rec);
    await runSideResume("shop", "opened");
    expect(flags(h.resumed[0].line)).toEqual(["opus", "high"]);
    expect(readSideRecord(stateRoot(), "shop", "opened")).toMatchObject({ role: "captain" });
  });
});

it("a change of model is said before the restart, and only then", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: "S", CMUX_WORKSPACE_ID: "ws", CMUX_SURFACE_ID: "sf" };
  ran(["claude-sonnet-5-6", "low"]);
  expect(captainChange("S", repo)).toBe("This session runs on Sonnet; as a captain it comes back on Opus.");
  expect(await runCaptainJoin("shop", "ideas", env, repo)).toContain("This session runs on Sonnet; as a captain it comes back on Opus.");
  ran(["claude-fable-5-2"]);
  expect(captainChange("S", repo)).toBeUndefined();
  expect(await runCaptainJoin("shop", "ideas", env, repo)).not.toContain("comes back on");
});

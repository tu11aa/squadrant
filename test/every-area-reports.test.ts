// Every module of squadrant can be seen to fail (Patrol, part 3): one failure planted in each, run through its own
// code, and one look of Patrol. A new name in FAULT_AREAS does not compile without its failure here.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeActivityAdapter } from "../packages/agents/src/claude/activity-adapter.js";
import { claudeHeadless } from "../packages/agents/src/headless/claude.js";
import { updateAndTell, type UpdateDeps } from "../packages/cli/src/commands/update.js";
import { cliFailure } from "../packages/cli/src/lib/cli-failure.js";
import { plannerHook } from "../packages/cli/src/lib/planner-hook.js";
import { reportSessionActivity } from "../packages/cli/src/lib/session-activity-report.js";
import { sendRequest } from "../packages/core/src/protocol.js";
import { runReactorTick } from "../packages/cli/src/lib/reactor/tick.js";
import { consumeExitMarker } from "../packages/core/src/daemon/exit-marker.js";
import { evidenceVerdict } from "../packages/core/src/evidence-gate.js";
import { readSchedule, scheduleFile } from "../packages/core/src/knowledge/schedule.js";
import { appendCaptainMessage, readFromCursor } from "../packages/core/src/mailbox.js";
import { matchTier1Deny } from "../packages/core/src/permission-gate.js";
import { createPlannerStore } from "../packages/core/src/planner/store.js";
import { createPluginControl } from "../packages/core/src/plugin-control/index.js";
import { createRouterService } from "../packages/core/src/router/service.js";
import { sideStateDir } from "../packages/core/src/first-turn-init.js";
import { readSideRecord } from "../packages/core/src/side-session.js";
import { createStore } from "../packages/core/src/store.js";
import { createTelegramBridge } from "../packages/core/src/telegram/bridge.js";
import { TelegramApiError, type TelegramClient } from "../packages/core/src/telegram/client.js";
import { setTopic } from "../packages/core/src/telegram/state.js";
import { collect } from "../packages/patrol/src/sources.js";
import { createFaults } from "../packages/patrol/src/faults.js";
import { readRunState } from "../packages/patrol/src/run.js";
import { readSummaries } from "../packages/web/src/panels.js";
import { openStore } from "../packages/workspace-catalog/src/store.js";
import { createCmuxDriver } from "../packages/workspaces/src/runtimes/cmux.js";
import { FAULT_AREAS, _resetReportCapForTest, getDefaultConfig, loadConfig, patrolRoot, resetCmuxBinCache, stateRoot, type Fault, type FaultArea } from "@squadrant/shared";

let tmp: string;
const root = stateRoot();
const put = (file: string, text: string): string => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
const daemonLog = join(root, "logs", "squadrantd.log");
const log = () => {};

beforeEach(() => {
  for (const f of readdirSync(root)) rmSync(join(root, f), { recursive: true, force: true });
  _resetReportCapForTest();
  tmp = mkdtempSync(join(tmpdir(), "sq-area-"));
});
afterEach(() => {
  delete process.env.SQUADRANT_CMUX_BIN;
  resetCmuxBinCache();
  rmSync(tmp, { recursive: true, force: true });
});

/** What Patrol's next look puts into its list. */
function look(): Fault[] {
  const faults = createFaults(root);
  const c = collect({ stateRoot: root, daemonLog, cursors: {}, now: Date.now() });
  for (const s of c.seen) faults.add(s.entry);
  c.done();
  return faults.all();
}

const telegram = async (error: Error) => {
  const client = { getUpdates: async () => [], createForumTopic: async () => 1, sendMessage: async () => { throw error; }, getMe: async () => ({ id: 0, username: "" }) } as unknown as TelegramClient;
  setTopic(root, "demo", 5);
  createTelegramBridge({ cfg: { botToken: "T-area", supergroupId: -1, chats: [], pollMs: 1 }, stateRoot: root, client, appendCaptainMessage: async () => {}, log }).pushRaw("demo", "SECRET");
  await new Promise((r) => setTimeout(r, 20));
};

/** Two polls with 31 minutes between them, both failing with these words. */
const github = async (message: string) => {
  const config = getDefaultConfig();
  config.projects = { demo: { path: tmp, captainName: "demo", spokeVault: "", host: "" } };
  config.reactor = { enabled: true };
  for (const minutes of [0, 31]) {
    await runReactorTick({
      stateRoot: root, config, log, loadOverride: async () => ({}), isOpen: async () => true, appendCaptainMessage: async () => 1, isDelivered: async () => true,
      sources: [{ id: "github", label: "GitHub", poll: async () => { throw new Error(message); } }] as never,
      repoOf: async () => "acme/demo", now: () => new Date(Date.parse("2027-01-10T09:00:00Z") + minutes * 60_000), wakeMs: async () => undefined, isOnline: async () => true,
    });
  }
};

const update = (message: string, online = true, to?: string) => updateAndTell({ ...(to ? { to } : {}) }, {
  modulePath: "/usr/local/lib/node_modules/squadrant/dist/index.js", current: "0.1.0", manager: "npm", fetchRelease: async () => ({ version: "9.9.9", level: "normal" }), health: async () => [],
  exec: () => { throw new Error(message); }, develop: {} as UpdateDeps["develop"], sleep: async () => {}, now: () => 0, out: log, err: log,
}, async () => online);

const PLANTED: Record<FaultArea, () => unknown> = {
  daemon: () => { put(join(root, "exit-marker.json"), "{torn"); consumeExitMarker(root); },
  messages: async () => {
    await appendCaptainMessage({ stateRoot: root, project: "demo", text: "hello", source: "daemon" });
    put(join(root, "inbox", "demo.log"), "{torn\n");
    for await (const _ of readFromCursor({ stateRoot: root, project: "demo", fromSeq: 0 })) { /* only read */ }
  },
  crews: () => { put(join(root, "demo", "abc.json"), "{torn"); createStore(root).get("demo", "abc"); },
  planner: () => { put(join(root, "_planner", "demo", "meta.json"), "{torn"); createPlannerStore({ stateRoot: root, docsRoot: tmp }).meta("demo"); },
  "done-steps": () => {
    const git = (...a: string[]) => execFileSync("git", ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "ignore" });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    put(join(tmp, ".squadrant", "verify.json"), "{torn");
    evidenceVerdict(tmp);
  },
  hooks: () => cliFailure(["node", "squadrant", "hooks", "claude", "stop"], new Error("no such column")),
  commands: () => cliFailure(["node", "squadrant", "status"], new TypeError("x is undefined")),
  patrol: () => { put(join(patrolRoot(root), "run-state.json"), "{torn"); readRunState(root); },
  captains: () => { put(join(sideStateDir(root, "demo", "s1"), "record.json"), "{torn"); readSideRecord(root, "demo", "s1"); },
  gate: () => matchTier1Deny("Bash", { command: "rm -rf /" }, [{ match: "rm (", reason: "no" }]),
  "plugin-control": async () => {
    const c = createPluginControl({ socketPath: join(put(join(tmp, "a-file"), ""), "control.sock"), log, mode: () => "on" });
    await c.ready;
    await c.close();
  },
  agents: () => {
    const status = { sessionId: "s", procStart: "Thu Jan 1 00:00:00 2027", version: "99.0.0", status: "dreaming" };
    const adapter = new ClaudeActivityAdapter({ projects: () => ({}), readdir: () => ["7.json"], readFile: () => JSON.stringify(status), probe: () => "alive", argvOf: () => undefined, pollMs: 0 });
    adapter.start({ applyFile: () => "bound", applyIdentity: () => {}, sweep: () => {} } as never);
    adapter.poll();
    adapter.stop();
  },
  cmux: async () => {
    process.env.SQUADRANT_CMUX_BIN = put(join(tmp, "cmux"), "#!/bin/sh\necho 'internal error' >&2\nexit 1\n");
    chmodSync(process.env.SQUADRANT_CMUX_BIN, 0o755);
    resetCmuxBinCache();
    expect(await createCmuxDriver().list()).toEqual([]);
  },
  github: () => github("gh: Bad credentials (HTTP 401)"),
  telegram: () => telegram(new TelegramApiError(400, "Bad Request: message thread not found")),
  router: async () => {
    const taken = createServer();
    await new Promise<void>((r) => taken.listen(0, "127.0.0.1", r));
    const port = (taken.address() as { port: number }).port;
    await expect(createRouterService({ kind: "openrouter", baseUrl: "https://example.com", apiKey: "k", port } as never, ["demo"]).start()).rejects.toThrow();
    await new Promise((r) => taken.close(r));
  },
  knowledge: () => { put(scheduleFile(root), "{torn"); expect(readSchedule(root)).toEqual({}); },
  documents: () => { put(join(tmp, "catalog.db"), "this is no database at all, and long enough for SQLite to say so. ".repeat(20)); expect(() => openStore(tmp)).toThrow(); },
  dashboard: () => readSummaries([{ id: "x", title: "X", order: 1, summary: () => { throw new Error("a table is missing"); }, page: () => "" }], 1000),
  config: () => loadConfig(put(join(tmp, "config.json"), JSON.stringify({ projects: { broken: null } }))),
  update: () => update("Command failed: npm i -g squadrant@9.9.9\nEACCES: permission denied"),
};

describe("a failure of each module reaches the list", () => {
  it.each(FAULT_AREAS)("%s", async (area) => {
    expect(look()).toEqual([]);
    await PLANTED[area]();
    const faults = look();
    expect(faults.map((f) => f.area)).toEqual([area]);
    // What may be a moment of another program waits for the third time; all the rest is a fault now.
    expect(faults[0].state).toBe(["done-steps", "cmux", "dashboard"].includes(area) ? "seen" : "fault");
    expect(JSON.stringify(faults)).not.toContain("SECRET");
  });
});

describe("an outage is no fault", () => {
  const OUTAGES = ["fetch failed", "HTTP 429: rate limit exceeded", "HTTP 503: Service Unavailable", "Could not resolve host: api.example.com"];
  it.each<[string, (message: string) => unknown]>([
    ["telegram", (m) => telegram(new Error(m))],
    ["github", (m) => github(m)],
    ["update", (m) => update(m)],
    ["agents: an answer in plain words", (m) => claudeHeadless.parseResult(`API Error: ${m}`, 0 as never)],
    ["the lines of the daemon log about it", (m) => put(daemonLog, ["telegram inbound poll failed: telegram getUpdates failed (502): Bad Gateway", 'router upstream 503: {"type":"error","error":{"message":"no capacity"}}', `telegram inbound poll failed: ${m}`].flatMap((l) => [l, l, l]).map((l) => `[squadrantd] 2027-01-02T00:00:00.000Z ${l}\n`).join(""))],
    ["knowledge: a pass that is due", (m) => put(daemonLog, `[squadrantd] 2027-01-02T00:00:00.000Z knowledge schedule error (demo): git failed: ${m}\n`)],
    ["router: the caller gets the answer", async (m) => {
      const s = createRouterService({ kind: "openrouter", baseUrl: "https://example.com", apiKey: "k", port: 0 } as never, ["demo"], { log, fetch: (async () => { throw new TypeError(m); }) as never });
      await s.start();
      const c = s.credentialsFor("demo", "proxy");
      const r = await fetch(`${c.baseUrl}/v1/messages`, { method: "POST", headers: { authorization: `Bearer ${c.token}`, "x-api-key": c.token! }, body: JSON.stringify({ model: "m", messages: [] }) });
      expect(r.status).toBeGreaterThanOrEqual(500);
      await s.stop();
    }],
  ])("%s", async (_, call) => {
    for (const m of OUTAGES) await call(m);
    expect(look()).toEqual([]);
  });
  it("nor is a hook while the daemon is away for a moment", async () => {
    process.env.SQUADRANT_CREW_TASK_ID = "t1";
    process.env.SQUADRANT_CREW_PROJECT = "demo";
    try {
      const env = { SQUADRANT_SIDE_PROJECT: "demo", SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_PLANNER_ROLE: "captain" } as NodeJS.ProcessEnv;
      for (let i = 0; i < 3; i++) {
        await reportSessionActivity("stop", { session_id: "s", cwd: tmp });
        await plannerHook("prompt-submit", { prompt: "x" }, env, (m) => sendRequest(join(tmp, "no.sock"), m as never), () => true, root);
      }
    } finally {
      delete process.env.SQUADRANT_CREW_TASK_ID;
      delete process.env.SQUADRANT_CREW_PROJECT;
    }
    expect(look()).toEqual([]);
  });
  it("nor is a version that does not exist", async () => {
    await update("Command failed: npm i -g squadrant@99.0.0", true, "99.0.0");
    expect(look()).toEqual([]);
  });
  it("nor is an update without a network, whatever npm said", async () => {
    await update("Command failed: npm i -g squadrant@9.9.9", false);
    expect(look()).toEqual([]);
  });
});

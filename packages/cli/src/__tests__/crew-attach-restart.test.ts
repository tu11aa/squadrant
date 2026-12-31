// The real `crew attach` program through a restart of the daemon (t121). Needs `pnpm build`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sendRequest } from "@squadrant/core";
import { startSquadrantd } from "../squadrantd.js";
import { stripAnsi } from "../commands/crew-attach.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "../../../../dist/index.js");

let dir: string;
let sock: string;
let screen: string;
let tab: ChildProcess | undefined;
let daemon: ReturnType<typeof startSquadrantd> | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cp-restart-"));
  sock = join(dir, "c.sock");
  screen = "";
});
afterEach(async () => {
  tab?.kill("SIGKILL");
  await daemon?.stop();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** A daemon whose codex gets the lines and accepts them, or not. */
function start(accepts: boolean): string[] {
  const got: string[] = [];
  const driver = {
    dispatch: vi.fn(), reattach: vi.fn(async () => {}), steer: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), close: vi.fn(),
    say: (_task: string, text: string, onTaken?: () => void) => { got.push(text); if (accepts) onTaken?.(); return new Promise<void>(() => {}); },
  };
  daemon = startSquadrantd({ stateRoot: join(dir, "state"), sockPath: sock, sweepMs: 0, codexDriver: driver } as never);
  return got;
}

function openTab(): void {
  tab = spawn(process.execPath, [cli, "crew", "attach", "t1"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir, SQUADRANT_CONFIG: join(dir, "config.json"), SQUADRANT_DAEMON_SKIP: "1", SQUADRANTD_SOCK: sock },
    stdio: ["pipe", "pipe", "pipe"],
  });
  tab.stdout!.on("data", (d) => { screen += stripAnsi(String(d)); });
  tab.stderr!.on("data", (d) => { screen += stripAnsi(String(d)); });
}
const shows = (text: string) => vi.waitFor(() => expect(screen).toContain(text), 15_000);
const type = (text: string) => tab!.stdin!.write(text + "\n");

it("a line typed while the daemon is away, and one it never confirmed, reach the next daemon once and in order", async () => {
  const first = start(true);
  openTab();

  await shows("(attached)");
  type("taken by the first");
  await vi.waitFor(() => expect(first).toEqual(["taken by the first"]));
  await daemon!.stop("SIGTERM");
  await shows("connection lost");
  type("typed in the gap");
  await shows("your line is kept");

  const second = start(false);
  await shows("(reattached)");
  type("never confirmed");
  await vi.waitFor(() => expect(second).toEqual(["typed in the gap", "never confirmed"]));
  await daemon!.stop("SIGTERM");

  const third = start(true);
  await vi.waitFor(() => expect(third).toEqual(["typed in the gap", "never confirmed"]), 15_000);
  expect(screen).not.toContain("not sent");
}, 60_000);

/** A `codex` for the real driver: writes down each turn, and holds back an answer while the file for it exists. */
const FAKE_CODEX = `#!${process.execPath}
const { appendFileSync, existsSync } = require("node:fs");
const dir = require("node:path").dirname(__dirname);
let turn = 0;
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", async (l) => {
  const { id, method, params } = JSON.parse(l);
  if (id === undefined) return;
  if (method === undefined) return;
  if (method === "turn/start") {
    const text = params.input[0].text;
    if (text.startsWith("ask")) send({ id: 0, method: "item/commandExecution/requestApproval", params: { threadId: "TH-1", question: "run it?" } });
    appendFileSync(dir + "/turns", text + "\\n");
    if (text.startsWith("refuse")) return send({ id, error: { code: -1, message: "codex says no" } });
  }
  while (existsSync(dir + "/hold " + method.replace("/", " "))) await new Promise((r) => setTimeout(r, 20));
  send({ id, result: method === "turn/start" ? { turn: { id: "turn" + ++turn } } : {} });
});
`;

it("the real driver resuming the thread under a connected tab sends no line twice, and later lines are still kept", async () => {
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "codex"), FAKE_CODEX, { mode: 0o755 });
  vi.stubEnv("PATH", join(dir, "bin") + delimiter + process.env.PATH);
  const hold = (method: string) => writeFileSync(join(dir, `hold ${method}`), "");
  const go = (method: string) => rmSync(join(dir, `hold ${method}`));
  const turns = () => (existsSync(join(dir, "turns")) ? readFileSync(join(dir, "turns"), "utf8").trim().split("\n") : []);
  const boot = () => { daemon = startSquadrantd({ stateRoot: join(dir, "state"), sockPath: sock, sweepMs: 0 } as never); };

  boot();
  const now = Date.now();
  await sendRequest(sock, { kind: "seed", record: {
    id: "t1", project: "p", provider: "codex", mode: "interactive", state: "working", task: "x", createdAt: now,
    lastHeartbeat: now, lastEvent: "task.started", heartbeatBudgetMs: 999_999,
    attempts: [{ attemptId: "a0", startedAt: now, lastHeartbeatAt: now, resumeRef: "TH-1" }],
  } } as never);
  await daemon!.stop("SIGTERM");

  hold("thread resume");
  boot();
  openTab();
  await shows("(attached)");
  type("before the resume");
  await new Promise((r) => setTimeout(r, 300)); // it reaches the daemon, and waits there for the thread
  go("thread resume");
  await shows("(reattached)");
  await vi.waitFor(() => expect(turns()).toContain("before the resume"));
  type("refuse this");
  await shows("codex says no");
  expect(turns()).toEqual(["before the resume", "refuse this"]);

  hold("turn start");
  type("never accepted");
  await vi.waitFor(() => expect(turns()).toHaveLength(3));
  const stopped = daemon!.stop("SIGTERM");
  type("typed during the stop");
  await stopped;
  go("turn start");
  boot();
  await vi.waitFor(() => expect(turns().slice(3)).toEqual(["never accepted", "typed during the stop"]), 15_000);
  expect(turns()).toHaveLength(5);
}, 60_000);

it("after a restart with a question open, the next line is said to codex and not sent as its answer (t127)", async () => {
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "codex"), FAKE_CODEX, { mode: 0o755 });
  vi.stubEnv("PATH", join(dir, "bin") + delimiter + process.env.PATH);
  const turns = () => (existsSync(join(dir, "turns")) ? readFileSync(join(dir, "turns"), "utf8").trim().split("\n") : []);
  const boot = () => { daemon = startSquadrantd({ stateRoot: join(dir, "state"), sockPath: sock, sweepMs: 0 } as never); };

  boot();
  const now = Date.now();
  await sendRequest(sock, { kind: "seed", record: {
    id: "t1", project: "p", provider: "codex", mode: "interactive", state: "working", task: "x", createdAt: now,
    lastHeartbeat: now, lastEvent: "task.started", heartbeatBudgetMs: 999_999,
    attempts: [{ attemptId: "a0", startedAt: now, lastHeartbeatAt: now, resumeRef: "TH-1" }],
  } } as never);
  await daemon!.stop("SIGTERM");
  boot();
  openTab();
  await shows("(attached)");
  type("ask me first");
  await shows("run it?");
  await daemon!.stop("SIGTERM");
  await shows("connection lost");
  boot();
  await shows("(reattached)");
  type("an ordinary line");
  await vi.waitFor(() => expect(turns()).toEqual(["ask me first", "an ordinary line"]), 15_000);
  expect(screen).not.toContain("not sent");
}, 60_000);

import { afterAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crewHookCmd, hookCliCmd } from "../lib/hook-command.js";

// dist/hook.js beside the CLI: the same answer for the same input (needs `pnpm build`).
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../dist");
const cli = path.join(dist, "index.js");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqh-"));
// hook.js alone, with no package.json and no node_modules anywhere above it.
const alone = path.join(root, "alone");
fs.mkdirSync(alone);
fs.copyFileSync(path.join(dist, "hook.js"), path.join(alone, "hook.js"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const CREW = { SQUADRANT_CREW_TASK_ID: "task-1", SQUADRANT_CREW_PROJECT: "shop", SQUADRANT_ROLE: "crew" };
const ENVS: Record<string, Record<string, string>> = {
  crew: CREW,
  "crew, gate on": { ...CREW, SQUADRANT_GATE: "on" },
  captain: { SQUADRANT_ROLE: "captain" },
  side: { SQUADRANT_ROLE: "side", SQUADRANT_SIDE_PROJECT: "shop", SQUADRANT_SIDE_NAME: "ideas" },
  plain: {},
};

interface Run { out: string; code: number | null; sent: unknown[] }

/** One hook in a home of its own, with a daemon that takes every request down (or none). */
async function run(command: string[], words: string[], input: string, env: Record<string, string>, o: { daemon?: boolean; settings?: object } = {}): Promise<Run> {
  const home = fs.mkdtempSync(path.join(root, "h-"));
  fs.mkdirSync(path.join(home, ".claude"));
  if (o.settings) fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify(o.settings));
  const sent: unknown[] = [];
  const server = net.createServer((conn) => {
    let buffer = "";
    conn.setEncoding("utf-8");
    conn.on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      const message = JSON.parse(buffer.slice(0, buffer.indexOf("\n"))) as { kind: string };
      sent.push(message);
      conn.end(JSON.stringify({ ok: true, reply: message.kind === "list" ? [] : null }) + "\n");
    });
  });
  if (o.daemon !== false) await new Promise<void>((done) => server.listen(path.join(home, "squadrant.sock"), done));
  // An isolated config: its own socket and state, and never a start of the machine's daemon.
  const child = spawn(process.execPath, [...command, ...words], {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, SQUADRANT_CONFIG: path.join(home, "config.json"), SQUADRANT_DAEMON_SKIP: "1", ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stdin.on("error", () => { /* harmless: a hook may leave before it reads */ });
  child.stdin.end(input.replaceAll("__HOME__", home));
  const code = await new Promise<number | null>((done) => child.on("close", done));
  server.close();
  // What differs between two runs of the same thing: the home folder and the clock.
  const same = (s: string) => s.replaceAll(fs.realpathSync(home), "~").replaceAll(home, "~").replace(/\b1\d{12}\b/g, "0").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "0");
  return { out: same(out), code, sent: JSON.parse(same(JSON.stringify(sent))) as unknown[] };
}

const viaCli = [cli];
const viaHook = [path.join(dist, "hook.js"), cli];
const viaCopy = [path.join(alone, "hook.js"), path.join(alone, "index.js")];

const payload = JSON.stringify({
  session_id: "s1", cwd: "/tmp", tool_name: "Read", tool_input: { file_path: "/tmp/a.ts" }, source: "startup",
  trigger: "manual", prompt: "hello", notification_type: "permission_prompt", message: "needs your permission",
});

const CLAUDE_SUBS = ["session-start", "profile-session-start", "captain-core", "workspace-session-start", "prompt-submit", "pre-tool-use",
  "stop", "workspace-turn-end", "notification", "ask-question", "session-end", "permission-request", "stop-failure", "pre-compact",
  "post-tool-use", "workspace-record", "dialog-answered", "post-tool-failure", "no-such-sub"];
const CREW_EVENTS = ["Stop", "SubagentStop", "SessionEnd", "PostToolUse", "PreToolUse", "Notification", "UserPromptSubmit",
  "PermissionRequest", "StopFailure", "PostToolUseFailure", "NoSuchEvent"];
const WORDS = [
  ...CLAUDE_SUBS.map((s) => ["hooks", "claude", s]),
  ["gate", "claude", "permission-request"], ["gate", "claude", "no-such-event"],
  ...CREW_EVENTS.map((e) => ["crew", "_hook", e]),
  ...["codex", "gemini", "opencode"].map((a) => ["hooks", a, "session-start"]),
];

async function compare(words: string[], input: string, env: Record<string, string>, daemon = true): Promise<void> {
  const [a, b] = await Promise.all([run(viaCli, words, input, env, { daemon }), run(viaHook, words, input, env, { daemon })]);
  expect({ words, ...b }).toEqual({ words, ...a });
}

async function inBatches<T>(items: T[], each: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += 4) await Promise.all(items.slice(i, i + 4).map(each));
}

describe("dist/hook.js answers like the CLI", () => {
  it.each(Object.keys(ENVS))("every hook command in a %s session", async (name) => {
    await inBatches(WORDS, (words) => compare(words, payload, ENVS[name]));
  }, 180_000);

  it.each([["empty stdin", ""], ["broken JSON", "{nope"], ["no daemon", payload]])("with %s", async (name, input) => {
    await inBatches(WORDS, (words) => compare(words, input, CREW, name !== "no daemon"));
  }, 180_000);

  it("with words that are not a hook's", async () => {
    await inBatches([
      ["hooks", "claude"], ["hooks", "nobody", "stop"], ["hooks", "claude", "stop", "--nope"], ["hooks", "claude", "stop", "--project=shop"],
      ["gate", "claude"], ["gate", "status"], ["crew", "_hook"], ["crew", "_hook", "Stop", "more"],
    ], (words) => compare(words, payload, CREW));
  }, 60_000);

  it("sends the alive signal of a crew after a Read", async () => {
    const r = await run(viaHook, ["hooks", "claude", "post-tool-use"], payload, CREW);
    expect(r.sent).toContainEqual(expect.objectContaining({ kind: "event", event: expect.objectContaining({ type: "task.progress", id: "task-1" }) }));
  });
});

// A `claude -p` that a captain or crew runs in its own Bash has all of its environment (#1460, #1145).
describe("the hooks of a child claude", () => {
  const TASK = { SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "shop", SQUADRANT_SIDE_NAME: "t1-x", SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_PLANNER_ROLE: "captain", SQUADRANT_PANE_KEY: "task:shop/t1" };
  const OPEN = { SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "shop", SQUADRANT_SIDE_NAME: "ideas", SQUADRANT_SIDE_ROLE: "captain", SQUADRANT_PANE_KEY: "side:shop/ideas" };
  const SLOT = { SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:shop" };
  const CHILD = { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" };
  // What speaks for a session; the rules hooks may still ask the daemon for things.
  const SPEAKS = new Set(["event", "session-activity", "planner-inbox", "planner-remind", "crew-compact-begin", "crew-compact-done", "captain-compact-done"]);
  const spoken = (r: Run) => r.sent.map((m) => (m as { kind: string }).kind).filter((k) => SPEAKS.has(k));
  const words = WORDS.filter((w) => w[1] !== "codex" && w[1] !== "gemini" && w[1] !== "opencode");

  it.each([["a crew", CREW], ["a task's captain", TASK], ["a captain without a task", OPEN], ["the project's captain", SLOT]])("say nothing in the name of %s", async (_who, env) => {
    await inBatches(words, async (w) => {
      for (const input of [payload, payload.replace('"startup"', '"compact"')]) expect({ w, spoken: spoken(await run(viaHook, w, input, { ...env, ...CHILD })) }).toEqual({ w, spoken: [] });
    });
  }, 120_000);

  it("while the session's own hooks do", async () => {
    const own = { CLAUDE_CODE_ENTRYPOINT: "cli" };
    for (const [env, w] of [[CREW, ["hooks", "claude", "session-end"]], [TASK, ["hooks", "claude", "session-start"]], [OPEN, ["hooks", "claude", "prompt-submit"]], [CREW, ["crew", "_hook", "PostToolUse"]]] as const) {
      expect(spoken(await run(viaHook, [...w], payload, { ...env, ...own })), w.join(" ")).not.toEqual([]);
    }
  });

  it("still refuse what a crew may not do", async () => {
    const r = await run(viaHook, ["hooks", "claude", "pre-tool-use"], JSON.stringify({ tool_name: "Write", tool_input: { file_path: "__HOME__/.claude/projects/-x/memory/MEMORY.md", content: "x" } }), { ...CREW, ...CHILD });
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});

describe("dist/hook.js alone in a folder", () => {
  const memory = "__HOME__/.claude/projects/-x/memory/MEMORY.md";
  const noAttribution = { attribution: { commit: "", pr: "" } };
  const trailer = 'git commit -m "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>"';
  const deny = async (tool_name: string, tool_input: object, more: object = {}) => {
    const ask = (command: string[]) =>
      run(command, ["hooks", "claude", "pre-tool-use"], JSON.stringify({ tool_name, tool_input, ...more }), CREW, { settings: noAttribution });
    const r = await ask(viaCopy);
    expect(r).toEqual(await ask(viaCli));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecision).toBe("deny");
  };

  it.each([
    ["captain memory by Write", "Write", { file_path: memory, content: "x" }, {}],
    ["captain memory by Edit", "Edit", { file_path: memory, old_string: "a", new_string: "b" }, {}],
    ["captain memory by Bash", "Bash", { command: `echo x >> ${memory}` }, {}],
    ["an AI attribution line in a commit", "Bash", { command: trailer }, {}],
    ["a subagent's crew signal by MCP", "mcp__squadrant__crew_signal_done", {}, { agent_id: "a1" }],
    ["a subagent's crew signal by Bash", "Bash", { command: "squadrant crew signal done" }, { agent_id: "a1" }],
  ])("denies %s", async (_name, tool, input, more) => {
    await deny(tool, input, more);
  });

  it("runs the other hooks", async () => {
    for (const words of WORDS.filter((w) => !w.includes("NoSuchEvent"))) {
      expect((await run(viaCopy, words, payload, CREW)).code, words.join(" ")).toBe(0);
    }
  }, 120_000);

  it("loads without a command", async () => {
    expect((await run([path.join(alone, "hook.js")], ["--help"], "", {})).code).toBe(0);
  });

  it("stays small", () => {
    expect(fs.statSync(path.join(dist, "hook.js")).size).toBeLessThanOrEqual(850 * 1024);
  });
});

// The commands of a settings file, run as Claude runs them, after a swap back took hook.js away.
describe("the commands in a settings file when hook.js is gone", () => {
  const sh = (command: string, input: string, env: Record<string, string>) => new Promise<{ out: string; code: number | null }>((done) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd: root, env: { PATH: process.env.PATH!, SQUADRANT_DAEMON_SKIP: "1", ...env }, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stdin.on("error", () => { /* harmless: a hook may leave before it reads */ });
    child.stdin.end(input);
    child.on("close", (code) => done({ out, code }));
  });

  it.each(["a b", "it's"])("a safety check still denies and the crew's signal still arrives (folder %s)", async (folder) => {
    const home = fs.mkdtempSync(path.join(root, "f-"));
    const build = path.join(home, folder, "squadrant", "dist");
    fs.mkdirSync(build, { recursive: true });
    fs.copyFileSync(path.join(dist, "hook.js"), path.join(build, "hook.js"));
    fs.symlinkSync(cli, path.join(build, "index.js"));
    const bin = path.join(home, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "squadrant"), `#!/bin/sh\necho "$@" >> "$HOME/called"\n`, { mode: 0o755 });
    const env = { ...CREW, HOME: home, SQUADRANT_CONFIG: path.join(home, "config.json"), PATH: `${bin}:${process.env.PATH}` };

    const gate = `${hookCliCmd(build)} hooks claude pre-tool-use`;
    const signal = crewHookCmd(build)!("Stop");
    const write = JSON.stringify({ tool_name: "Write", tool_input: { file_path: `${home}/.claude/projects/-x/memory/MEMORY.md`, content: "x" } });
    const denies = async () => {
      const r = await sh(gate, write, env);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).hookSpecificOutput.permissionDecision).toBe("deny");
    };

    // With the file: hook.js answers and the bare command is not called.
    await denies();
    expect((await sh(signal, "{}", env)).code).toBe(0);
    expect(fs.existsSync(path.join(home, "called"))).toBe(false);

    fs.rmSync(path.join(build, "hook.js"));
    await denies();
    expect((await sh(signal, "{}", env)).code).toBe(0);
    expect(fs.readFileSync(path.join(home, "called"), "utf-8")).toBe("crew _hook Stop\n");
  }, 30_000);
});

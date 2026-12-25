import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// #983 6b: the handoff scripts keep their argv shape but write to
// workspace/<basename(arg)>/; the learnings/wiki scripts stay on the spoke
// until phase 4b and must cope with a project that has no spoke dir yet.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const script = (name: string) => path.resolve(__dirname, "../../../../../scripts", name);

describe("workspace-backed scripts (#983)", () => {
  let tmp: string;
  let env: NodeJS.ProcessEnv;
  const sh = (name: string, ...args: string[]) =>
    execFileSync("bash", [script(name), ...args], { encoding: "utf8", env, cwd: tmp });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "squadrant-ws-scripts-"));
    env = { ...process.env, HOME: path.join(tmp, "home"), SQUADRANT_WORKSPACE_DIR: path.join(tmp, "ws") };
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it.each([
    ["an old spoke path", () => path.join(tmp, "hub", "spokes", "p")],
    ["a workspace path", () => path.join(tmp, "ws", "p")],
    ["a bare project name", () => "p"],
  ])("write-handoff.sh given %s writes workspace/p/handoff.json", (_label, arg) => {
    sh("write-handoff.sh", arg(), '{"a": 1}');
    const written = JSON.parse(fs.readFileSync(path.join(tmp, "ws", "p", "handoff.json"), "utf8"));
    expect(written.session).toEqual({ a: 1 });
    expect(fs.existsSync(path.join(tmp, "hub"))).toBe(false);
  });

  /** Only this squadrant is on the PATH, never the installed one. */
  const cli = (body: string) => {
    fs.mkdirSync(path.join(tmp, "bin"));
    fs.writeFileSync(path.join(tmp, "bin", "squadrant"), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    env.PATH = `${path.join(tmp, "bin")}:/usr/bin:/bin`;
  };

  it("record-side-handoff.sh writes where workspace new says", () => {
    const to = path.join(tmp, "handoff.md");
    cli(`echo "$*" > "${tmp}/args"; echo "${to}"`);
    expect(sh("record-side-handoff.sh", path.join(tmp, "hub", "spokes", "p"), "KB Paths", "research", "summary")).toContain(to);
    expect(fs.readFileSync(to, "utf8")).toContain("summary");
    expect(fs.readFileSync(path.join(tmp, "args"), "utf8").trim()).toBe("workspace new --kind report --project p --title handoff KB Paths");
    expect(fs.existsSync(path.join(tmp, "ws"))).toBe(false);
  });

  it("record-side-handoff.sh without that command writes workspace/p/side-handoffs/<slug>.md", () => {
    cli("echo 'unknown project' >&2; exit 1");
    sh("record-side-handoff.sh", path.join(tmp, "hub", "spokes", "p"), "KB Paths", "research", "summary");
    expect(fs.readFileSync(path.join(tmp, "ws", "p", "side-handoffs", "kb-paths.md"), "utf8")).toContain("summary");
    expect(fs.existsSync(path.join(tmp, "hub"))).toBe(false);
  });

  const BODY = [
    "## Decided",
    "- Use \"quotes\", 'single', $HOME, ${x}, $(date) and `backticks` \\n as is (operator).",
    "",
    "| Đã chốt | Lý do |",
    "|---|---|",
    "| Tiếng Việt | đủ dấu |",
    "EOF",
    "",
    "",
  ].join("\n");
  const record = (input: string | undefined, ...extra: string[]) =>
    execFileSync("bash", [script("record-side-handoff.sh"), "p", "KB Paths", "research", "the summary", ...extra], {
      encoding: "utf8", env, cwd: tmp, input,
    }).trim().replace("Recorded side handoff: ", "");

  it("record-side-handoff.sh with '-' writes stdin under the summary, byte for byte", () => {
    const to = path.join(tmp, "handoff.md");
    cli(`cat >/dev/null; echo "${to}"`); // a squadrant that reads stdin must not eat the report
    record(BODY, "-");
    expect(fs.readFileSync(to, "utf8").endsWith(`## Summary\nthe summary\n\n${BODY}`)).toBe(true);
  });

  it.each([
    ["four arguments", undefined, []],
    ["empty stdin", "", ["-"]],
  ])("record-side-handoff.sh with %s ends at the summary", (_label, input, extra) => {
    cli("exit 1");
    const file = record(input, ...extra);
    expect(fs.readFileSync(file, "utf8").endsWith("## Summary\nthe summary\n")).toBe(true);
  });

  it.each([
    ["the fallback path", "exit 1"],
    ["a path workspace new repeats", undefined],
  ])("record-side-handoff.sh never overwrites a report (%s)", (_label, body) => {
    cli(body ?? `echo "${path.join(tmp, "same.md")}"`);
    const first = record("first\n", "-");
    const second = record("second\n", "-");
    expect(second).not.toBe(first);
    expect(fs.readFileSync(first, "utf8")).toContain("first");
    expect(fs.readFileSync(second, "utf8")).toContain("second");
  });

  it("record-learning.sh creates a missing spoke dir instead of crashing (spoke-bound until 4b)", () => {
    const spoke = path.join(tmp, "hub", "spokes", "new-project");
    sh("record-learning.sh", spoke, "pattern", "a learning", "x");
    expect(fs.readdirSync(path.join(spoke, "learnings"))).toHaveLength(1);
  });

  it("wiki-query.sh / wiki-log.sh are a graceful no-op on a missing spoke", () => {
    const spoke = path.join(tmp, "hub", "spokes", "new-project");
    expect(sh("wiki-query.sh", spoke, "kw")).toContain("No wiki found");
    expect(sh("wiki-log.sh", spoke)).toContain("No wiki log found");
  });
});

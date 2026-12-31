import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { README } from "../readme.js";
import { Refused, whatHappened } from "../refused.js";
import { endLeftover, loadWorkflow, markAsked, parseWorkflow, runCommand, workflowPath } from "../workflow.js";

const docs = (text?: string) => {
  const root = mkdtempSync(join(tmpdir(), "wf-"));
  if (text !== undefined) { mkdirSync(dirname(workflowPath(root, "p")), { recursive: true }); writeFileSync(workflowPath(root, "p"), text); }
  return root;
};
const load = (text?: string) => loadWorkflow(docs(text), "p");

describe("done.yaml", () => {
  it("gives the steps in order, with a name and a time limit for each", () => {
    expect(load("steps:\n  - name: Push\n    run: git push\n  - session: Ask a reviewer.\n    check: test 1 = 1\n    timeout: 2h\n")).toEqual({ steps: [
      { name: "Push", run: "git push", timeoutMs: 600_000 },
      { name: "Ask a reviewer.", session: "Ask a reviewer.", check: "test 1 = 1", timeoutMs: 7_200_000 },
    ] });
    expect(load("base: trunk\nsteps:\n  - run: ls\n")?.base).toBe("trunk");
  });
  it("can be copied from the README that squadrant writes: every example there loads", () => {
    const blocks = [...README.matchAll(/```yaml\n([^]*?)```/g)].map((m) => m[1]);
    const steps = blocks.filter((b) => /^(pre-done|done):/m.test(b)).flatMap((b) => { const w = parseWorkflow(b, "done.yaml"); return [...(w.pre ?? []), ...w.steps]; });
    expect(steps.find((s) => s.stack)?.run).toBe('"${SQUADRANT_CLI:-squadrant}" task stack');
    expect(steps.find((s) => s.review)?.run).toBe('"${SQUADRANT_CLI:-squadrant}" task review');
  });
  it("is undefined without a file, and has no steps when it says ignore", () => {
    expect(load()).toBeUndefined();
    expect(load("workflow: ignore\n")).toEqual({ steps: [] });
  });
  it.each([
    ["", "it must say 'pre-done:', 'done:' or 'workflow: ignore'"],
    ["base: develop", "it lists no steps"],
    ["steps: []", "at least one step"],
    ["workflow: later", "can only be 'ignore'"],
    ["workflow: ignore\nsteps:\n  - run: ls", "both"],
    ["step:\n  - run: ls", "does not know 'step'"],
    ["steps:\n  - name: x", "step 1: needs one of 'run'"],
    ["steps:\n  - run: ls\n  - run: ls\n    session: hi", "step 2: needs one of 'run'"],
    ["steps:\n  - run: ls\n    check: ls", "'check' belongs to a 'session' step"],
    ["steps:\n  - run: ls\n    timeout: soon", "'timeout' must look like"],
    ["steps:\n  - run: ls\n    cwd: /", "does not know 'cwd'"],
    ["steps:\n  - ls", "step 1: must be a list item"],
    ["steps: [", "done.yaml: "],
    ["base: \"$(id)\"\nsteps:\n  - run: ls", "'base' must be the name of a branch"],
  ])("refuses %j with a sentence that names the file", (text, says) => {
    expect(() => load(text)).toThrow(says);
    expect(() => load(text)).toThrow("done.yaml");
  });
  it("takes two lists: what runs before the operator is asked, and what Done runs", () => {
    expect(load("base: develop\npre-done:\n  - name: Push\n    run: git push\n  - session: Ask a reviewer.\n    check: test 1 = 1\ndone:\n  - name: Merge\n    run: gh pr merge\n")).toEqual({
      base: "develop",
      pre: [{ name: "Push", run: "git push", timeoutMs: 600_000 }, { name: "Ask a reviewer.", session: "Ask a reviewer.", check: "test 1 = 1", timeoutMs: 600_000 }],
      steps: [{ name: "Merge", run: "gh pr merge", timeoutMs: 600_000 }],
    });
  });
  it("'steps' is the old name of 'done', and either list may be left out", () => {
    expect(load("pre-done:\n  - run: ls\nsteps:\n  - run: pwd\n")).toMatchObject({ pre: [{ name: "ls" }], steps: [{ name: "pwd" }] });
    expect(load("pre-done:\n  - run: ls\n")).toMatchObject({ pre: [{ name: "ls" }], steps: [] });
    expect(load("done:\n  - run: pwd\n")).toEqual({ steps: [{ name: "pwd", run: "pwd", timeoutMs: 600_000 }] });
  });
  it.each([
    ["steps:\n  - run: ls\ndone:\n  - run: ls", "both 'steps:' and 'done:'"],
    ["workflow: ignore\npre-done:\n  - run: ls", "both"],
    ["pre-done: []\ndone:\n  - run: ls", "'pre-done:' must be a list with at least one step"],
    ["pre-done:\n  - run: ls\ndone: 3", "'done:' must be a list with at least one step"],
    ["pre-done:\n  - name: x\ndone:\n  - run: ls", "pre-done step 1: needs one of 'run'"],
    ["predone:\n  - run: ls", "does not know 'predone'. Known: pre-done, done, base, running, workflow"],
    ["running: 3\ndone:\n  - run: ls", "'running' must be a command"],
  ])("refuses %j", (text, says) => {
    expect(() => load(text)).toThrow(says);
  });
  it("is written once, to say that the operator was asked, and never over a file", () => {
    const root = docs();
    expect(markAsked(root, "p")).toBe(true);
    expect(loadWorkflow(root, "p")).toEqual({ steps: [] });
    const mine = docs("steps:\n  - run: ls\n");
    expect(markAsked(mine, "p")).toBe(false);
    expect(readFileSync(workflowPath(mine, "p"), "utf-8")).toContain("run: ls");
  });
});

describe("one command", () => {
  const dir = mkdtempSync(join(tmpdir(), "run-"));
  const run = (cmd: string, o: Partial<Parameters<typeof runCommand>[1]> = {}) => runCommand(cmd, { cwd: dir, env: {}, timeoutMs: 10_000, logFile: join(dir, "log"), ...o });

  it("passes on exit 0 and keeps the output", async () => {
    await run("echo hello");
    expect(readFileSync(join(dir, "log"), "utf-8")).toBe("$ echo hello\nhello\n");
  });
  it("fails with the exit code and the last words", async () => {
    await expect(run("echo a; echo no rights >&2; exit 3")).rejects.toThrow("exit 3: a / no rights");
  });
  it("takes task text as a variable, never as part of the command", async () => {
    const title = `a "b" $(touch ${join(dir, "bad")}) \`id\`; 'c'`;
    await run('printf %s "$SQUADRANT_PR_TITLE" > title', { env: { SQUADRANT_PR_TITLE: title } });
    expect(readFileSync(join(dir, "title"), "utf-8")).toBe(title);
    expect(existsSync(join(dir, "bad"))).toBe(false);
  });
  it("has nobody to answer it: reading input ends at once", async () => {
    await expect(run("read x")).rejects.toThrow("exit 1");
  });
  it("ends at its time limit, with what it started", async () => {
    await expect(run("(sleep 1; touch late) & sleep 30", { timeoutMs: 200 })).rejects.toThrow("not done after 0.2 s");
    await new Promise((r) => setTimeout(r, 1200));
    expect(existsSync(join(dir, "late"))).toBe(false);
  });
  it("can be stopped", async () => {
    const stop = new AbortController();
    const p = run("sleep 30", { signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    await expect(p).rejects.toThrow("stopped");
    await expect(run("true", { signal: stop.signal })).rejects.toThrow("stopped");
  });
  it("left behind by a daemon that was killed is ended, and nothing else with its number", async () => {
    let proc = { pid: 0, start: "" };
    const p = run("sleep 0.6; touch left; sleep 30", { onStart: (x) => { proc = x; } }).catch((e: Error) => e.message);
    expect(endLeftover({ ...proc, start: "Mon Jan  1 00:00:00 2001" })).toBe(false);
    expect(endLeftover(proc)).toBe(true);
    expect(await p).toContain("SIGKILL");
    await new Promise((r) => setTimeout(r, 700));
    expect(existsSync(join(dir, "left"))).toBe(false);
  });
  it("says when it cannot start", async () => {
    await expect(run("true", { cwd: join(dir, "gone") })).rejects.toThrow("could not be started");
  });
});

describe("a command that said no, and one that broke by itself (t81)", () => {
  const dir = mkdtempSync(join(tmpdir(), "said-"));
  const failed = (cmd: string, o: Partial<Parameters<typeof runCommand>[1]> = {}) =>
    runCommand(cmd, { cwd: dir, env: {}, timeoutMs: 10_000, logFile: join(dir, "log"), ...o }).then(() => { throw new Error("it passed"); }, (e: Error) => e);

  it("an ordinary exit is a refusal, and its last line is what it said", async () => {
    const e = await failed("echo a; echo 2 rules broken; exit 1");
    expect(e).toBeInstanceOf(Refused);
    expect(whatHappened(e, "Lint")).toEqual({ step: "Lint", said: ["Lint: 2 rules broken"] });
    expect(whatHappened(await failed("exit 3"), "Lint")).toEqual({ step: "Lint", said: ["Lint: exit 3"] });
  });
  it.each([
    ["a time limit", "sleep 30", { timeoutMs: 100 }, "not done after 0.1 s"],
    ["a signal", "kill -9 $$", {}, "ended by SIGKILL"],
    ["a command that is not there", "no-such-command-t81", {}, "exit 127"],
    ["git's own fatal", "echo 'fatal: not a git repository'; exit 128", {}, "exit 128"],
    ["a folder that is gone", "true", { cwd: join(dir, "gone") }, "could not be started"],
    ["a review that was not made", "echo 'The review was not made: x. This says nothing about the work.'; exit 1", {}, "The review was not made"],
    ["gh without a login", "echo 'To get started with GitHub CLI, please run:  gh auth login'; exit 4", {}, "gh auth login"],
    ["gh without the right", "echo 'gh: Not Found (HTTP 404)'; exit 1", {}, "HTTP 404"],
    ["gh with a bad token", "echo 'HTTP 401: Bad credentials (https://api.github.com/graphql)'; exit 1", {}, "HTTP 401"],
  ] as const)("%s broke", async (_n, cmd, o, says) => {
    const e = await failed(cmd, o);
    expect(e).not.toBeInstanceOf(Refused);
    const w = whatHappened(e, "Step");
    expect(w.said).toBeUndefined();
    expect(w.broke).toContain(says);
  });
  it("a test of the project that prints an HTTP answer said no", async () => {
    expect(await failed("echo 'expected 200, got HTTP 404'; exit 1")).toBeInstanceOf(Refused);
  });
  it("takes one step before review as the one that stacks (t94)", () => {
    const w = (y: string) => parseWorkflow(y, "done.yaml");
    expect(w("pre-done:\n  - run: squadrant task stack\n    stack: true\n").pre).toMatchObject([{ stack: true }]);
    expect(() => w("done:\n  - run: x\n    stack: true\n")).toThrow("'stack' belongs to a step of 'pre-done:'");
    expect(() => w("pre-done:\n  - run: x\n    stack: yes please\n")).toThrow("'stack' can only be true");
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapClaudeHookToEvent } from "@squadrant/agents";
import { reduce } from "@squadrant/core";
import type { ControlEvent, TaskRecord } from "@squadrant/shared";
import { addItem, allRoots, catalogExists, DEFAULT_KINDS_YAML, loadKinds, openStore, type Ctx } from "@squadrant/workspace-catalog";

const cfg = vi.hoisted(() => ({ defaults: {} as Record<string, unknown> }));
vi.mock("@squadrant/shared", async (orig) => ({
  ...(await orig<typeof import("@squadrant/shared")>()),
  loadConfig: () => ({ projects: { alpha: { path: "/nope", group: "g" }, beta: { path: "/nope2", group: "g" }, gamma: { path: "/nope3", group: "h" } }, defaults: cfg.defaults }),
}));
import { sessionStartText, turnEndReason } from "../workspace-hook.js";

let ws: string, before: string | undefined, transcript: string;
const CREW = { SQUADRANT_CREW_TASK_ID: "t1", SQUADRANT_CREW_PROJECT: "alpha" };
beforeEach(() => {
  cfg.defaults = {};
  ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-turn-")));
  before = process.env.SQUADRANT_WORKSPACE_DIR;
  process.env.SQUADRANT_WORKSPACE_DIR = ws;
  transcript = path.join(ws, "t.jsonl");
  fs.writeFileSync(transcript, "");
});
afterEach(() => { process.env.SQUADRANT_WORKSPACE_DIR = before; fs.rmSync(ws, { recursive: true, force: true }); });

const start = () => openStore().close();
let calls = 0;
const line = (type: "assistant" | "user", block: object, at: number, more: object = {}) =>
  fs.appendFileSync(transcript, JSON.stringify({ type, ...more, timestamp: new Date(at).toISOString(), message: { role: type, content: [block] } }) + "\n");
/** One tool call of the session, as the transcript keeps it; `during` is what happens on disk while it runs. */
const call = (name: string, input: object, during: () => void = () => {}, later = 0) => {
  const id = `toolu_${++calls}`;
  line("assistant", { type: "tool_use", id, name, input }, Date.now() + later);
  during();
  line("user", { type: "tool_result", tool_use_id: id, content: "ok" }, Date.now() + later);
};
/** A file on disk, however it got there. */
const put = (rel: string) => {
  const p = path.join(ws, rel), from = Date.now();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  // Linux stamps ctime from a coarse clock, up to a few ms behind Date.now(): write until the stamp is past the call.
  do fs.writeFileSync(p, rel); while (fs.statSync(p).ctimeMs <= from);
  return p;
};
/** A file the session made with a shell command that names `said`. */
const shell = (rel: string, said = rel) => { let p = ""; call("Bash", { command: `echo x > ${said}` }, () => { p = put(rel); }); return p; };
/** A minute on: whatever runs now did not make the file. */
const LATER = 60_000;
const stop = (more: object = {}) => ({ session_id: "s1", transcript_path: transcript, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done.", ...more });
const end = (more: object = {}, env: NodeJS.ProcessEnv = CREW) => turnEndReason(stop(more), env, () => false);
const items = () => { const s = openStore(undefined, { readOnly: true }); try { return s.list(); } finally { s.close(); } };
const withCtx = <T>(fn: (ctx: Ctx) => T): T => { const kinds = loadKinds(undefined, { create: false }), store = openStore(); try { return fn({ store, kinds, roots: allRoots(kinds, ["alpha", "beta", "gamma"]), by: "u", now: () => new Date() }); } finally { store.close(); } };

describe("turnEndReason", () => {
  describe.each([["the same group", "beta"], ["another group", "gamma"]])("a document of another project, in %s", (_, other) => {
    const rel = `${other}/artifacts/odd/pricing.md`;

    it("listed, read, or named in a message or a tool answer is not asked about", () => {
      start();
      const p = put(rel);
      call("Bash", { command: `ls ${other}/artifacts/odd; cat ${rel}` }, undefined, LATER);
      call("Read", { file_path: p });
      line("assistant", { type: "text", text: `see ${p}` }, Date.now());
      line("user", { type: "tool_result", tool_use_id: "toolu_x", content: p }, Date.now());
      expect(end()).toBeUndefined();
      expect(items()).toEqual([]);
    });

    it.each([["the file", rel], ["its folder", `${other}/artifacts/odd`]])("made by a shell command naming %s is asked about", (__, said) => {
      start();
      shell(rel, said);
      expect(end()).toContain(`${rel}: no kind yet`);
    });

    it("made by Write is asked about", () => {
      start();
      call("Write", { file_path: path.join(ws, rel) }, () => put(rel));
      expect(end()).toContain(`${rel}: no kind yet`);
    });

    it("changed by Edit is asked about once, however often it is changed again", () => {
      start();
      const p = put(rel);
      withCtx((ctx) => { addItem(ctx, p); ctx.store.setState("turn:s1", new Date().toISOString()); });
      call("Edit", { file_path: p }, () => put(rel));
      expect(end()).toContain(`${rel}: no kind yet`);
      call("Edit", { file_path: p }, () => put(rel));
      expect(end()).toBeUndefined();
    });

    it("sorted and edited from here is not asked about", () => {
      start();
      const p = put(`${other}/artifacts/reports/c.md`);
      call("Edit", { file_path: p });
      expect(end()).toBeUndefined();
    });

    it("made by someone else while a long command of this session ran, which names nothing, is not asked about", () => {
      start();
      call("Bash", { command: "sleep 600" }, () => put(rel));
      call("Read", { file_path: path.join(ws, rel) });
      expect(end()).toBeUndefined();
      expect(items()).toEqual([]);
    });
  });

  it("in its own project, one it only read, made meanwhile by someone else, is not asked about", () => {
    start();
    const p = put("alpha/artifacts/odd/theirs.md");
    call("Read", { file_path: p }, undefined, LATER);
    expect(end()).toBeUndefined();
  });

  it("in its own project, a script that alone holds the path is enough when another call named the folder", () => {
    start();
    call("Write", { file_path: "/nope/gen.py", content: "out = 'alpha/artifacts/odd'" });
    call("Bash", { command: "python3 /nope/gen.py" }, () => put("alpha/artifacts/odd/made.md"), LATER);
    expect(end()).toBeUndefined(); // the file did not change while that command ran
    call("Bash", { command: "python3 /nope/gen.py" }, () => put("alpha/artifacts/odd/again.md"));
    expect(end()).toContain("alpha/artifacts/odd/again.md: no kind yet");
  });

  it("a call made from inside a script ran from the script's start; a cut first line does no harm", () => {
    start();
    fs.writeFileSync(transcript, '_use","name":"Bash"}]}}\n');
    const began = Date.now() - LATER;
    line("assistant", { type: "tool_use", id: "outer", name: "REPL", input: { code: "run()" } }, began);
    put("beta/a.md");
    line("assistant", { type: "tool_use", id: "poll", name: "Poll", input: {} }, Date.now() + LATER);
    line("assistant", { type: "tool_use", id: "inner", name: "Bash", input: { command: "make beta/a.md" } }, Date.now() + LATER, { isVirtual: true });
    line("user", { type: "tool_result", tool_use_id: "inner", content: "ok" }, Date.now() + LATER, { isVirtual: true });
    expect(end()).toContain("beta/a.md: no kind yet");
  });

  it.each(["alpha", "beta"])("a document with a kind that was there before is not asked about when changed (%s/tools)", (project) => {
    start();
    const p = put(`${project}/tools/kit/run.sh`), kit = path.dirname(p);
    withCtx((ctx) => { addItem(ctx, kit); ctx.store.setState("turn:s1", new Date().toISOString()); });
    expect(items()).toMatchObject([{ location: kit, kind: "tool", inbox: false }]);
    call("Edit", { file_path: p }, () => put(`${project}/tools/kit/run.sh`));
    call("Bash", { command: `touch ${project}/tools/kit/new.sh` }, () => put(`${project}/tools/kit/new.sh`));
    expect(end()).toBeUndefined();
  });

  it("a later line that repeats calls run side by side, without a time, takes nothing away", () => {
    start();
    const a = { type: "tool_use", id: "a", name: "Bash", input: { command: "make beta/a.md" } };
    const result = { type: "tool_result", tool_use_id: "a", content: "ok" };
    line("assistant", a, Date.now());
    put("beta/a.md");
    line("user", result, Date.now());
    for (const content of [[{ type: "thinking" }, a], [result]])
      fs.appendFileSync(transcript, JSON.stringify({ type: "api-request-blob", message: { content } }) + "\n");
    expect(end()).toContain("beta/a.md: no kind yet");
  });

  it("one that another session is on record for is its own, unless a command or edit of this one shows the change", () => {
    start();
    call("Bash", { command: "python3 gen.py" }, () => put("alpha/artifacts/odd/a.md"));
    call("Read", { file_path: path.join(ws, "alpha/artifacts/odd/a.md") });
    withCtx((ctx) => addItem(ctx, path.join(ws, "alpha/artifacts/odd/a.md"), { meta: { session: "s2" } }));
    expect(end()).toBeUndefined();
    call("Edit", { file_path: path.join(ws, "alpha/artifacts/odd/a.md") });
    expect(end()).toContain("alpha/artifacts/odd/a.md");
  });

  it("what the Write hook recorded for the session is asked about, wherever it is", () => {
    start();
    const p = put("beta/a.md");
    withCtx((ctx) => addItem(ctx, p, { meta: { session: "s1" } }));
    expect(end()).toContain("beta/a.md");
  });

  it("asks once about a file a shell command made: recorded, with the command to sort it; then the session may stop", () => {
    start();
    const p = shell("alpha/artifacts/odd/pricing.md");
    const text = end()!;
    expect(text).toContain("alpha/artifacts/odd/pricing.md: no kind yet");
    expect(text).toContain(`squadrant workspace add ${p} --kind <kind>`);
    expect(text).toContain("report (What was done or found");
    expect(items()).toMatchObject([{ location: p, inbox: true, meta: { session: "s1" } }]);
    expect(end({ stop_hook_active: true })).toBeUndefined();
    expect(end()).toBeUndefined();
  });

  it("a second document in a later turn is asked about, the first is not repeated; one that is sorted is only recorded", () => {
    start();
    shell("alpha/a.md");
    end();
    shell("alpha/b.md"); shell("alpha/artifacts/reports/c.md");
    const text = end()!;
    expect([text.includes("alpha/b.md"), text.includes("alpha/a.md"), text.includes("c.md")]).toEqual([true, false, false]);
    expect(items().map((i) => i.kind).sort()).toEqual(["report", "unsorted", "unsorted"]);
  });

  it("a document made during the turn this check prolonged is asked about at the next turn end", () => {
    start();
    shell("alpha/a.md");
    end();
    shell("alpha/b.md");
    expect(end({ stop_hook_active: true })).toBeUndefined();
    expect(end()).toContain("alpha/b.md");
  });

  it("a sorted document outside artifacts/ gets the move; an older name inside artifacts/ is fine", () => {
    start();
    const p = shell("alpha/report/x.md"); shell("alpha/artifacts/crew-reports/y.md");
    const text = end()!;
    expect(text).toContain(`squadrant workspace move ${p} alpha/artifacts/reports/ --recent --apply`);
    expect(text).not.toContain("y.md");
    expect(text).not.toContain("Kinds:");
  });

  it("asks about what the Write hook recorded and nobody sorted, not about what was proposed", () => {
    start();
    const p = shell("alpha/a.md"), q = shell("alpha/b.md");
    withCtx((ctx) => { addItem(ctx, p, { meta: { session: "s1" } }); addItem(ctx, q, { proposeKind: "cv", meta: { session: "s1" } }); });
    const text = end()!;
    expect([text.includes("alpha/a.md"), text.includes("alpha/b.md")]).toEqual([true, false]);
  });

  it("leaves other sessions' documents, old ones, repositories and outside roots alone", () => {
    fs.writeFileSync(path.join(ws, "kinds.yaml"), DEFAULT_KINDS_YAML.replace("roots: []", `roots: [{ path: "${ws}/out", from: helper }]`));
    start();
    fs.mkdirSync(path.join(ws, "alpha"));
    fs.writeFileSync(path.join(ws, "alpha/theirs.md"), "x"); // no session said so
    withCtx((ctx) => addItem(ctx, put("alpha/other.md"), { meta: { session: "s2" } }));
    shell("alpha/repo/a.md"); fs.mkdirSync(path.join(ws, "alpha/repo/.git"));
    shell("out/o.md");
    expect(end()).toBeUndefined();
    withCtx((ctx) => ctx.store.setState("turn:s1", new Date(Date.now() + 60_000).toISOString()));
    shell("alpha/old.md");
    expect(end()).toBeUndefined();
  });

  it("a turn that ends on a question records the document for the session; the next turn end asks", () => {
    start();
    shell("alpha/artifacts/odd/q.md");
    expect(end({ last_assistant_message: "Do you want A or B?" })).toBeUndefined();
    expect(items()).toMatchObject([{ location: path.join(ws, "alpha/artifacts/odd/q.md"), meta: { session: "s1" } }]);
    expect(end()).toContain("alpha/artifacts/odd/q.md: no kind yet");
    expect(end()).toBeUndefined();
    shell("alpha/artifacts/reports/r.md");
    expect(end({ last_assistant_message: "Ok?" })).toBeUndefined();
    expect(end()).toBeUndefined(); // it has its place
  });

  it("only sessions of a project; not a subagent, a child, a waiting question, nor when it is off", () => {
    start();
    shell("alpha/a.md");
    expect(end({}, {})).toBeUndefined();
    expect(end({ agent_id: "x" })).toBeUndefined();
    expect(end({ last_assistant_message: "Which one do you want?" })).toBeUndefined();
    cfg.defaults = { documentTurnCheck: "off" };
    expect(end()).toBeUndefined();
    cfg.defaults = {};
    expect(end({}, { SQUADRANT_SIDE_NAME: "n", SQUADRANT_SIDE_PROJECT: "alpha" })).toContain("alpha/a.md");
    shell("alpha/b.md");
    expect(turnEndReason(stop(), CREW, () => true)).toBeUndefined();
  });

  it("fails open: no catalog, a broken kinds.yaml, a busy catalog (briefly), no transcript, nonsense", () => {
    shell("alpha/a.md");
    expect(end()).toBeUndefined();
    expect(catalogExists()).toBe(false);
    start();
    fs.writeFileSync(path.join(ws, "kinds.yaml"), "kinds: [");
    expect(end()).toBeUndefined();
    fs.rmSync(path.join(ws, "kinds.yaml"));
    const holder = openStore();
    try { holder.transaction(() => { const t = Date.now(); expect(end()).toBeUndefined(); expect(Date.now() - t).toBeLessThan(1000); }); } finally { holder.close(); }
    for (const p of [undefined, null, "x", {}, stop({ transcript_path: "/nope" }), stop({ session_id: 3 })]) expect(turnEndReason(p, CREW, () => false)).toBeUndefined();
    expect(end()).toContain("alpha/a.md"); // a skipped check forgets nothing
  });
});

describe("beside the lifecycle Stop hook", () => {
  const rec = (state: TaskRecord["state"], more: object = {}) => ({ id: "t1", state, attempts: [], ...more }) as unknown as TaskRecord;
  const events = (last: string): ControlEvent[] => [
    mapClaudeHookToEvent("Stop", stop({ last_assistant_message: last }), "t1")!,
    { type: "task.progress", id: "t1", note: "pre-tool-use" }, { type: "task.progress", id: "t1", note: "posttooluse" },
    mapClaudeHookToEvent("Stop", stop({ last_assistant_message: "Sorted.", stop_hook_active: true }), "t1")!,
  ];
  it("the turn end is still reported with the crew's own message, and the prolonged turn ends idle again", () => {
    const [first, ...rest] = events("Report: all green.");
    expect(first).toMatchObject({ type: "task.turn.completed", lastMessage: "Report: all green." });
    const states: string[] = [];
    [first, ...rest].reduce((r, e) => { const n = reduce(r, e, 1); states.push(n.state); return n; }, rec("working"));
    expect(states).toEqual(["awaiting-input", "working", "working", "awaiting-input"]);
  });
  it.each(["blocked", "review", "done"] as const)("a crew that is %s stays so", (state) => {
    expect(events("x").reduce((r, e) => reduce(r, e, 1), rec(state, { question: "q" })).state).toBe(state);
  });
});

describe("sessionStartText", () => {
  it("one line each for the command, how to classify, the kinds and the features; only for a project session with a catalog, and not on resume", () => {
    expect(sessionStartText({}, CREW)).toBeUndefined();
    start();
    fs.writeFileSync(path.join(ws, "kinds.yaml"), DEFAULT_KINDS_YAML.replace("features: {}", "features: { alpha: [order, sign-in] }"));
    const lines = sessionStartText({ source: "startup" }, CREW)!.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("squadrant workspace new --kind <kind> --project alpha");
    expect(lines[1]).toContain("the one question the document answers");
    expect(lines[2]).toContain("draft (Text to paste elsewhere");
    expect(lines[3]).toBe("Features of alpha: order, sign-in");
    expect(sessionStartText({ source: "resume" }, CREW)).toBeUndefined();
    expect(sessionStartText({}, {})).toBeUndefined();
  });
  it("a plain session inside a project folder gets its project; outside every project, nothing", () => {
    start();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue("/nope2/src");
    try {
      expect(sessionStartText({}, {})).toContain("--project beta");
      shell("beta/a.md");
      expect(end({}, {})).toContain("beta/a.md");
      expect(sessionStartText({}, CREW)).toContain("--project alpha"); // the session's own project wins over the folder
      cwd.mockReturnValue("/elsewhere");
      expect(sessionStartText({}, {})).toBeUndefined();
    } finally { cwd.mockRestore(); }
  });
  it("is bounded", () => {
    start();
    fs.writeFileSync(path.join(ws, "kinds.yaml"), DEFAULT_KINDS_YAML.replace("features: {}", `features: { alpha: [${Array.from({ length: 900 }, (_, n) => `feature-${n}`).join(", ")}] }`));
    expect(sessionStartText({}, CREW)!.length).toBeLessThanOrEqual(2500);
  });
});

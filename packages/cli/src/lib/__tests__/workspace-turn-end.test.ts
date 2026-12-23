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
  loadConfig: () => ({ projects: { alpha: { path: "/nope" }, beta: { path: "/nope2" } }, defaults: cfg.defaults }),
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
/** A file the session made with a shell command: on disk, and its command is in the transcript. */
const shell = (rel: string, said = rel) => { const p = path.join(ws, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, rel); fs.appendFileSync(transcript, JSON.stringify({ command: `echo x > ${said}` }) + "\n"); return p; };
const stop = (more: object = {}) => ({ session_id: "s1", transcript_path: transcript, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done.", ...more });
const end = (more: object = {}, env: NodeJS.ProcessEnv = CREW) => turnEndReason(stop(more), env, () => false);
const items = () => { const s = openStore(undefined, { readOnly: true }); try { return s.list(); } finally { s.close(); } };
const withCtx = <T>(fn: (ctx: Ctx) => T): T => { const kinds = loadKinds(undefined, { create: false }), store = openStore(); try { return fn({ store, kinds, roots: allRoots(kinds, ["alpha", "beta"]), by: "u", now: () => new Date() }); } finally { store.close(); } };

describe("turnEndReason", () => {
  const BETA = { SQUADRANT_CREW_TASK_ID: "t2", SQUADRANT_CREW_PROJECT: "beta" };

  it.each([["folder", "beta/artifacts/odd"], ["file name", "pricing.md"]])("a file in another project is not this session's, though its transcript names the %s", (_, said) => {
    start();
    shell("beta/artifacts/odd/pricing.md", said);
    expect(end()).toBeUndefined();
    expect(items()).toEqual([]);
  });

  it("the session of that project which names it is asked", () => {
    start();
    shell("beta/artifacts/odd/pricing.md");
    expect(end({}, BETA)).toContain("beta/artifacts/odd/pricing.md: no kind yet");
  });

  it("what the Write hook recorded for the session in another project is still asked about", () => {
    start();
    const p = shell("beta/a.md");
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
    withCtx((ctx) => addItem(ctx, shell("alpha/other.md"), { meta: { session: "s2" } }));
    shell("alpha/repo/a.md"); fs.mkdirSync(path.join(ws, "alpha/repo/.git"));
    shell("out/o.md");
    expect(end()).toBeUndefined();
    withCtx((ctx) => ctx.store.setState("turn:s1", new Date(Date.now() + 60_000).toISOString()));
    shell("alpha/old.md");
    expect(end()).toBeUndefined();
  });

  it("only captain, crew and side sessions; not a subagent, a child, a waiting question, nor when it is off", () => {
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
  it("one line each for the command, the kinds and the features; only for a squadrant session with a catalog, and not on resume", () => {
    expect(sessionStartText({}, CREW)).toBeUndefined();
    start();
    fs.writeFileSync(path.join(ws, "kinds.yaml"), DEFAULT_KINDS_YAML.replace("features: {}", "features: { alpha: [order, sign-in] }"));
    const lines = sessionStartText({ source: "startup" }, CREW)!.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("squadrant workspace new --kind <kind> --project alpha");
    expect(lines[1]).toContain("draft (Text to paste elsewhere");
    expect(lines[2]).toBe("Features of alpha: order, sign-in");
    expect(sessionStartText({ source: "resume" }, CREW)).toBeUndefined();
    expect(sessionStartText({}, {})).toBeUndefined();
  });
  it("is bounded", () => {
    start();
    fs.writeFileSync(path.join(ws, "kinds.yaml"), DEFAULT_KINDS_YAML.replace("features: {}", `features: { alpha: [${Array.from({ length: 900 }, (_, n) => `feature-${n}`).join(", ")}] }`));
    expect(sessionStartText({}, CREW)!.length).toBeLessThanOrEqual(2500);
  });
});

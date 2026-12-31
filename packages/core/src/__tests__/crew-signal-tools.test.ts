import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readUndelivered } from "../mailbox.js";
import { CREW_SIGNAL_TOOLS, callCrewSignalTool, crewSignalToolList } from "../crew-signal-tools.js";

/** Set by a test: the project is known and runs the commander or not. The config file itself is never touched. */
const config = vi.hoisted(() => ({ commander: undefined as boolean | undefined }));
vi.mock("@squadrant/shared", async (original) => {
  const real = await original<typeof import("@squadrant/shared")>();
  return { ...real, loadConfig: (...a: Parameters<typeof real.loadConfig>) => (config.commander === undefined ? real.loadConfig(...a) : { projects: { proj: { commander: config.commander } }, defaults: {} }) };
});

let root: string;
const saved = { ...process.env };
const savedCwd = process.cwd();
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "sq-mcp-"));
  process.chdir(root); // #1136: not a git repo ⇒ the evidence gate is skipped, keeping these tests hermetic
  process.env.SQUADRANT_STATE_DIR = root;
  process.env.SQUADRANT_CREW_TASK_ID = "11111111-aaaa";
  process.env.SQUADRANT_CREW_PROJECT = "proj";
});
afterEach(() => {
  process.chdir(savedCwd);
  process.env = { ...saved };
  fs.rmSync(root, { recursive: true, force: true });
});

const daemon = (state: string | null) =>
  vi.fn(async (req: any) => (req.kind === "status" ? (state ? { id: "11111111-aaaa", state } : null) : undefined));

describe("crew signal MCP tools (#1029)", () => {
  it("lists done/blocked/failed/review", () => {
    expect(CREW_SIGNAL_TOOLS.map((t) => t.name)).toEqual(["crew_signal_done", "crew_signal_blocked", "crew_signal_failed", "crew_signal_review"]);
  });

  it("done: emits task.done with a _results file, ids from env", async () => {
    const call = daemon("working");
    const r = await callCrewSignalTool("crew_signal_done", { message: "all good" }, { call });
    expect(r).toEqual({ text: "✔ signalled done for proj (task 11111111)", isError: false });
    const ev = call.mock.calls.map((c) => c[0] as any).find((q) => q.kind === "event");
    expect(ev.project).toBe("proj");
    expect(ev.event).toMatchObject({ type: "task.done", id: "11111111-aaaa", message: "all good" });
    expect(fs.readFileSync(ev.event.resultRef, "utf8")).toBe("all good");
  });

  it("blocked / failed / review emit their events", async () => {
    for (const [tool, args, expected] of [
      ["crew_signal_blocked", { question: "which?" }, { type: "task.blocked", question: "which?" }],
      ["crew_signal_failed", { error: "boom" }, { type: "task.failed", error: "boom" }],
      ["crew_signal_review", { message: "look" }, { type: "task.review", message: "look" }],
    ] as const) {
      const call = daemon("working");
      const r = await callCrewSignalTool(tool, args, { call });
      expect(r.isError).toBe(false);
      expect((call.mock.calls.map((c) => c[0] as any).find((q) => q.kind === "event")).event).toMatchObject(expected);
    }
  });

  it("explicit task_id/project override env", async () => {
    const call = daemon("working");
    await callCrewSignalTool("crew_signal_blocked", { question: "q", task_id: "t2", project: "p2" }, { call });
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ kind: "event", project: "p2" }));
  });

  it("already terminal is a tool error", async () => {
    const call = daemon("done");
    const r = await callCrewSignalTool("crew_signal_done", { message: "x" }, { call });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/already terminal \(state=done\)/);
    expect(call.mock.calls.some((c) => (c[0] as any).kind === "event")).toBe(false);
  });

  it("missing crew env is a tool error", async () => {
    delete process.env.SQUADRANT_CREW_TASK_ID;
    const r = await callCrewSignalTool("crew_signal_done", {}, { call: daemon("working") });
    expect(r).toEqual({ text: "not running under a crew (SQUADRANT_CREW_TASK_ID unset)", isError: true });
  });

  it("daemon failure is a tool error", async () => {
    const r = await callCrewSignalTool("crew_signal_done", {}, { call: vi.fn(async () => { throw new Error("connect ECONNREFUSED"); }) });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("connect ECONNREFUSED");
  });

  it("unknown tool is a tool error", async () => {
    expect((await callCrewSignalTool("nope", {}, { call: daemon(null) })).isError).toBe(true);
  });
});

describe("crewSignalToolList (MCP tools/list payload)", () => {
  it("under a crew, lists all four crew_signal_* tools marked alwaysLoad so Claude skips the ToolSearch step", () => {
    const list = crewSignalToolList({ SQUADRANT_CREW_TASK_ID: "t1" });
    expect(list.map((x) => x.name)).toEqual(["crew_signal_done", "crew_signal_blocked", "crew_signal_failed", "crew_signal_review"]);
    for (const tool of list) {
      expect(tool._meta).toEqual({ "anthropic/alwaysLoad": true });
      expect(tool.inputSchema.type).toBe("object");
      expect(Object.keys(tool.inputSchema.properties)).toEqual(expect.arrayContaining(["task_id", "project"]));
    }
  });
  it("outside a crew (captain / operator session) the tools stay deferred: no _meta", () => {
    for (const tool of crewSignalToolList({})) expect(tool).not.toHaveProperty("_meta");
  });
});

describe("done while in review is not a success (#1069)", () => {
  const entries = async () => (await readUndelivered(root, "proj")).filter((e) => e.kind === "captain.message");

  it("is an error with guidance, emits no event, and tells the captain once across repeats", async () => {
    const call = daemon("review");
    for (let i = 0; i < 2; i++) {
      const r = await callCrewSignalTool("crew_signal_done", { message: "x" }, { call });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("in review (held for captain approval) — done not applied");
    }
    expect(call.mock.calls.some((c) => (c[0] as any).kind === "event")).toBe(false);
    const msgs = await entries();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.message).toContain("→ done (not applied: task is in review");
    expect(msgs[0]!.message).toContain(": x");
  });

  it("forwards the crew's message text, and tells the crew it was forwarded", async () => {
    const r = await callCrewSignalTool("crew_signal_done", { message: "shipped PR #9" }, { call: daemon("review") });
    expect(r.text).toContain("Your message was forwarded to the captain");
    const msgs = await entries();
    expect(msgs[0]!.message).toContain("shipped PR #9");
    expect((msgs[0]!.payload as any).from).toBe("crew:11111111");
  });

  it("a different second message is forwarded too", async () => {
    const call = daemon("review");
    await callCrewSignalTool("crew_signal_done", { message: "one" }, { call });
    await callCrewSignalTool("crew_signal_done", { message: "two" }, { call });
    expect((await entries()).map((e) => e.message)).toEqual([expect.stringContaining(": one"), expect.stringContaining(": two")]);
  });

  it("done with no message still sends the notice", async () => {
    await callCrewSignalTool("crew_signal_done", {}, { call: daemon("review") });
    const msgs = await entries();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.message).toContain("not applied");
  });

  it("a fresh review signal re-arms the captain notice", async () => {
    await callCrewSignalTool("crew_signal_done", {}, { call: daemon("review") });
    await callCrewSignalTool("crew_signal_review", { message: "again" }, { call: daemon("working") });
    await callCrewSignalTool("crew_signal_done", {}, { call: daemon("review") });
    expect(await entries()).toHaveLength(2);
  });

  it("done from working still succeeds with the ✔ line and no captain notice", async () => {
    const r = await callCrewSignalTool("crew_signal_done", {}, { call: daemon("working") });
    expect(r).toEqual({ text: "✔ signalled done for proj (task 11111111)", isError: false });
    expect(await entries()).toHaveLength(0);
  });
});

describe("state never blocks a message (#1069)", () => {
  const entries = async () => (await readUndelivered(root, "proj")).filter((e) => e.kind === "captain.message");

  it("terminal pre-check forwards the message and says so", async () => {
    const r = await callCrewSignalTool("crew_signal_done", { message: "late result" }, { call: daemon("done") });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("already terminal (state=done)");
    expect(r.text).toContain("forwarded to the captain");
    const msgs = await entries();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.message).toContain("task is already done");
    expect(msgs[0]!.message).toContain("late result");
  });

  it("terminal pre-check dedups an exact repeat but not a different message", async () => {
    const call = daemon("failed");
    await callCrewSignalTool("crew_signal_done", { message: "a" }, { call });
    await callCrewSignalTool("crew_signal_done", { message: "a" }, { call });
    await callCrewSignalTool("crew_signal_done", { message: "b" }, { call });
    expect(await entries()).toHaveLength(2);
  });

  it("an emit error on a missing record still forwards the message", async () => {
    const call = vi.fn(async (req: any) => {
      if (req.kind === "status") return null;
      throw new Error("unknown task 11111111-aaaa");
    });
    const r = await callCrewSignalTool("crew_signal_blocked", { question: "which db?" }, { call });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("forwarded to the captain");
    const msgs = await entries();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.message).toContain("task record not found");
    expect(msgs[0]!.message).toContain("which db?");
  });

  it("an unreachable daemon queues the message in the mailbox and says so", async () => {
    const r = await callCrewSignalTool("crew_signal_done", { message: "done anyway" }, { call: vi.fn(async () => { throw new Error("connect ECONNREFUSED"); }) });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("ECONNREFUSED");
    expect(r.text).toContain("queued in the captain's mailbox");
    const msgs = await entries();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.message).toContain("daemon unreachable");
    expect(msgs[0]!.message).toContain("done anyway");
  });
});

describe("signal receipt (#1069)", () => {
  const receipt = (state: string) => vi.fn(async (req: any) => (req.kind === "status" ? { id: "11111111-aaaa", state: "working" } : { id: "11111111-aaaa", state }));

  it("done that the daemon answers with a non-done record is an error", async () => {
    const r = await callCrewSignalTool("crew_signal_done", {}, { call: receipt("stalled") });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not applied");
  });

  it("a post-reduce mismatch forwards the message to the captain", async () => {
    await callCrewSignalTool("crew_signal_done", { message: "finished it" }, { call: receipt("stalled") });
    const msgs = (await readUndelivered(root, "proj")).filter((e) => e.kind === "captain.message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.message).toContain("not applied: task is in state 'stalled'");
    expect(msgs[0]!.message).toContain("finished it");
  });

  it("a repeat blocked stays a silent success (#174)", async () => {
    const r = await callCrewSignalTool("crew_signal_blocked", { question: "q" }, { call: receipt("blocked") });
    expect(r.isError).toBe(false);
  });
});

describe("a crew's signal in a project with task records", () => {
  const on = (commander: boolean) => { config.commander = commander; };
  afterEach(() => { config.commander = undefined; });
  const call = (check: () => unknown) => vi.fn(async (req: any, _o?: unknown) => (req.kind === "planner-check" ? check() : req.kind === "status" ? { id: "11111111-aaaa", state: "working" } : undefined));
  const sent = (c: ReturnType<typeof call>) => c.mock.calls.map((x) => (x[0] as any).kind);

  it("has the work looked at first, with what the crew says about it", async () => {
    on(true);
    const c = call(() => ({ checked: true }));
    expect((await callCrewSignalTool("crew_signal_review", { message: "m", no_live_check: "docs", pr_text: "/p", left_work: "not mine" }, { call: c })).isError).toBe(false);
    expect(c.mock.calls[0]![0]).toMatchObject({ kind: "planner-check", project: "proj", crewTaskId: "11111111-aaaa", noLiveCheck: "docs", prText: "/p", leftWork: "not mine" });
    expect(sent(c)).toContain("event");
    // The live check of a whole goal says what it found (t67).
    const goal = call(() => ({ checked: true }));
    await callCrewSignalTool("crew_signal_done", { message: "m", live_check: "/x", live_result: "does not hold" }, { call: goal });
    expect(goal.mock.calls[0]![0]).toMatchObject({ kind: "planner-check", liveCheck: "/x", liveResult: "does not hold" });
  });
  it("is refused with what is missing, and nothing is sent", async () => {
    on(true);
    const c = call(() => { throw new Error("Not recorded as finished yet:\n- No live check."); });
    expect(await callCrewSignalTool("crew_signal_done", { message: "m" }, { call: c })).toEqual({ text: "Not recorded as finished yet:\n- No live check.", isError: true });
    expect(sent(c)).toEqual(["planner-check"]);
  });
  it("goes through with an older daemon, and is not looked at when it asks or the commander is off", async () => {
    on(true);
    const old = call(() => { throw new Error("unknown request 'planner-check'"); });
    expect((await callCrewSignalTool("crew_signal_done", { message: "m" }, { call: old })).isError).toBe(false);
    const asks = call(() => { throw new Error("no"); });
    await callCrewSignalTool("crew_signal_blocked", { question: "q" }, { call: asks });
    expect(sent(asks)).not.toContain("planner-check");
    on(false);
    const off = call(() => { throw new Error("no"); });
    expect((await callCrewSignalTool("crew_signal_done", { message: "m" }, { call: off })).isError).toBe(false);
    expect(sent(off)).not.toContain("planner-check");
  });
});

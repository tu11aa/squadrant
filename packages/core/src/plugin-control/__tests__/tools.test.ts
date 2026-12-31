import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDefaultConfig, toolMarksDir } from "@squadrant/shared";
import { createToolSignals, HELLO_WITHIN_MS } from "../tools.js";
import type { PluginHello } from "../types.js";

const h = vi.hoisted(() => ({ faults: [] as { what: string }[], rules: undefined as undefined | ((i: any) => string | null) }));
vi.mock("@squadrant/shared", async (orig) => ({ ...(await orig<object>()), reportFault: (f: { what: string }) => { h.faults.push(f); } }));
vi.mock("../../knowledge/inject.js", async (orig) => ({ ...(await orig<object>()), computeRulesInjection: (i: any) => h.rules?.(i) ?? null }));

const crew: PluginHello = { protocol: 1, role: "crew", taskId: "t1", project: "shop", verbs: [] };
const captain: PluginHello = { protocol: 1, role: "captain", project: "shop", paneKey: "captain:shop", verbs: [] };

describe("tool signals of the module", () => {
  let root: string;
  let on: boolean;
  let events: object[];
  const make = () => createToolSignals({ stateRoot: root, config: getDefaultConfig, on: () => on, log: () => {}, applyEvent: async (project, event) => { events.push({ project, ...event }); } });
  const marked = (name = "t1") => existsSync(join(toolMarksDir(root), name));
  const call = async (t: ReturnType<typeof make>, handle: string, hello: PluginHello, more: object = {}) => {
    await t.signal(handle, hello, { phase: "start", tool: "Read", sessionId: "s", ...more });
    return t.signal(handle, hello, { phase: "end", tool: "Read", sessionId: "s", ...more });
  };
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "sq-tools-")); on = true; events = []; h.faults.length = 0; h.rules = undefined; });
  afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); });

  it("a crew's calls are the events its hooks sent", async () => {
    const t = make();
    t.hello("S", crew);
    await call(t, "S", crew);
    await t.signal("S", crew, { phase: "end", tool: "Bash", failed: true });
    expect(events.map((e: any) => [e.project, e.type, e.id, e.note])).toEqual([
      ["shop", "task.progress", "t1", "pre-tool-use"], ["shop", "task.progress", "t1", "posttooluse"], ["shop", "task.progress", "t1", "posttoolusefailure"]]);
  });

  it("the mark comes when both ends of a call were heard, not at the hello", async () => {
    const t = make();
    t.hello("S", crew);
    expect(marked()).toBe(false);
    await t.signal("S", crew, { phase: "start", tool: "Read" });
    expect(marked()).toBe(false);
    await t.signal("S", crew, { phase: "end", tool: "Read" });
    expect(marked()).toBe(true);
    t.close();
    expect(marked()).toBe(false);
  });

  it("a tool hook that failed takes the mark away for this session, and a new one starts anew", async () => {
    const t = make();
    t.hello("S", crew);
    await call(t, "S", crew);
    await t.signal("S", crew, { phase: "broken" });
    expect(marked()).toBe(false);
    await call(t, "S", crew);
    expect(marked()).toBe(false);
    t.hello("S2", crew);
    await call(t, "S2", crew);
    expect(marked()).toBe(true);
  });

  it("the mark goes when the module does not answer, when plugin control is off and at a new hello, and comes back with the next call", async () => {
    const t = make();
    t.hello("S", crew);
    await call(t, "S", crew);
    t.sweep(() => true);
    expect(marked()).toBe(true);
    t.sweep(() => false);
    expect(marked()).toBe(false);
    await call(t, "S", crew);
    expect(marked()).toBe(true);
    on = false;
    t.sweep(() => true);
    expect(marked()).toBe(false);
    expect(await call(t, "S", crew)).toEqual({ ok: false, reason: "off" });
    expect(marked()).toBe(false);
    on = true;
    await call(t, "S", crew);
    t.hello("S2", crew);
    expect(marked()).toBe(false);
  });

  it("marks of an earlier daemon are gone at the start", () => {
    mkdirSync(toolMarksDir(root), { recursive: true });
    writeFileSync(join(toolMarksDir(root), "t1"), "");
    make();
    expect(marked()).toBe(false);
  });

  it("the captain of a task has a mark by its pane key; a key that leaves the folder has none", async () => {
    const t = make();
    const side: PluginHello = { protocol: 1, role: "side", project: "shop", side: "x", paneKey: "task:shop/t104", verbs: [] };
    await call(t, "A", side);
    expect(marked("task:shop/t104")).toBe(true);
    await call(t, "B", { ...side, paneKey: "../../x" });
    expect(existsSync(join(root, "x"))).toBe(false);
    expect(events).toEqual([]);
  });

  it("a captain's call refreshes its busy mark, and an open question opens the prompt mark", async () => {
    const t = make();
    const file = join(root, "inbox", "shop.generation.json");
    mkdirSync(join(root, "inbox"));
    writeFileSync(file, JSON.stringify({ generation: "s", since: "x" }));
    await t.signal("S", captain, { phase: "start", tool: "Read", sessionId: "s" });
    expect(JSON.parse(readFileSync(file, "utf-8")).busyAt).toBeGreaterThan(0);
    await t.signal("S", captain, { phase: "start", tool: "AskUserQuestion", sessionId: "s" });
    expect(JSON.parse(readFileSync(file, "utf-8")).promptAt).toBeGreaterThan(0);
  });

  it("the rules come with the end of a Read that named its file, for the session's project", async () => {
    const asked: any[] = [];
    h.rules = (i) => { asked.push(i); return "RULES"; };
    const t = make();
    expect(await call(t, "S", crew, { file: "/w/a.ts", cwd: "/w" })).toEqual({ ok: true, context: "RULES" });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ event: "post-read", cwd: "/w", payload: { session_id: "s", tool_name: "Read", tool_input: { file_path: "/w/a.ts" } }, env: { SQUADRANT_CREW_PROJECT: "shop" } });
    expect(await call(t, "S", crew)).toEqual({ ok: true });
  });

  it("a second session of the same name does not bring the mark of a failed one back", async () => {
    const t = make();
    t.hello("A", crew);
    t.hello("B", crew);
    await t.signal("B", crew, { phase: "broken" });
    await call(t, "A", crew);
    expect(marked()).toBe(false);
  });

  it("a mark that somebody removed is written again", async () => {
    const t = make();
    t.hello("S", crew);
    await call(t, "S", crew);
    rmSync(toolMarksDir(root), { recursive: true });
    await call(t, "S", crew);
    expect(marked()).toBe(true);
  });

  it("the word of a call that comes after its own permission dialog leaves the dialog's mark; a later call takes it away", async () => {
    const t = make();
    const file = join(root, "inbox", "shop.generation.json");
    mkdirSync(join(root, "inbox"));
    writeFileSync(file, JSON.stringify({ generation: "s", since: "x", busyAt: 1, promptAt: 2_000 }));
    const promptAt = () => JSON.parse(readFileSync(file, "utf-8")).promptAt;
    await t.signal("S", captain, { phase: "start", tool: "Bash", sessionId: "s", at: 1_990 });
    expect(promptAt()).toBe(2_000);
    await t.signal("S", captain, { phase: "start", tool: "Bash", sessionId: "s", at: 2_010 });
    expect(promptAt()).toBeUndefined();
  });

  it("a session that started and says no hello is a fault", () => {
    vi.useFakeTimers();
    const t = make();
    const live = new Set<string>();
    const start = (key: string) => { t.expect(key, "shop", (x) => live.has(x)); vi.advanceTimersByTime(HELLO_WITHIN_MS + 1); };
    // No session of this machine ever said hello: its Claude may have no modules.
    start("crew:t2");
    expect(h.faults).toEqual([]);
    // A hello after the start, and one before it.
    t.hello("S", crew);
    t.expect("crew:t9", "shop", () => false);
    t.hello("S9", { ...crew, taskId: "t9" });
    t.hello("C", captain);
    start("captain:shop");
    expect(h.faults).toEqual([]);
    // A claude that the crew runs itself, while the crew's own module answers.
    live.add("S");
    start("crew:t1");
    expect(h.faults).toEqual([]);
    start("crew:t2");
    expect(h.faults).toHaveLength(1);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPluginThread } from "../thread-rpc.js";
import { createPluginRegistry } from "../registry.js";
import { writeThread } from "../../threads.js";
import type { PluginRoute } from "../types.js";

let root: string;
const logs: string[] = [];
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ptr-")); logs.length = 0; });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const make = (route: PluginRoute) => createPluginThread({
  route, stateRoot: root, maxThreads: () => 3, workspaceDir: () => join(root, "ws"), now: () => new Date("2026-12-09T00:00:00Z"), log: (l) => logs.push(l),
});

describe("createPluginThread", () => {
  it("open with pluginControl off returns opened:false, why off", async () => {
    const reg = createPluginRegistry({ mode: () => "off", log: () => {} });
    expect(await make(reg).open({ project: "p", topic: "t", crews: [], captainSessionId: null })).toEqual({ opened: false, why: "off" });
  });

  it("open with no captain module answering returns not-answering", async () => {
    const reg = createPluginRegistry({ mode: () => "on", log: () => {} });
    expect(await make(reg).open({ project: "p", topic: "t", crews: [], captainSessionId: null })).toEqual({ opened: false, why: "not-answering" });
  });

  it("park of an unknown thread is refused and logged", async () => {
    const reg = createPluginRegistry({ mode: () => "on", log: () => {} });
    const r = await make(reg).park("p", "nope", "{}");
    expect(r.parked).toBe(false);
    expect(logs.join("\n")).toContain("plugin-control: thread nope park refused (");
  });

  it("close of a pane thread is logged", async () => {
    writeThread(root, { id: "i", project: "p", topic: "t", crews: [], state: "open", agent: "claude", mode: "fork", surface: "pane", agentId: "a1", forkedAt: "", lastActiveAt: "", decisions: [] });
    const reg = createPluginRegistry({ mode: () => "off", log: () => {} });
    expect((await make(reg).close("p", "i")).state).toBe("closed");
    expect(logs).toContain("plugin-control: thread i closed");
  });

  it("parkRequest reports the refusal reason and logs it", async () => {
    const reg = createPluginRegistry({ mode: () => "off", log: () => {} });
    expect(await make(reg).parkRequest("p", "i")).toEqual({ picked: false, why: "off" });
    expect(logs).toContain("plugin-control: thread i park refused (off)");
  });

  it("parkRequest offers thread.park to the captain and reports picked", async () => {
    const offer = vi.fn(async () => ({ picked: true as const, result: new Promise<never>(() => {}), dropped: new Promise<string>(() => {}) }));
    const route = { offer, answering: vi.fn(), moduleState: vi.fn() } as unknown as PluginRoute;
    expect(await make(route).parkRequest("p", "i")).toEqual({ picked: true });
    expect(offer).toHaveBeenCalledWith({ role: "captain", project: "p" }, { verb: "thread.park", args: { threadId: "i" } });
  });
});

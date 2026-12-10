import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPluginControl } from "../../plugin-control/index.js";
import { sendRequest } from "../../protocol.js";
import { createServer } from "../server.js";
import type { DaemonContext } from "../context.js";

let root: string;
let sock: string;
const logs: string[] = [];

function post(path: string, obj: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: sock, method: "POST", path }, (res) => {
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode!, json: JSON.parse(s) }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(obj));
  });
}

describe("createPluginControl", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pcw-"));
    sock = join(root, "plugin-control", "control.sock");
    logs.length = 0;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("serves hello on the socket, logs the path, and close stops the listener", async () => {
    const pc = createPluginControl({ socketPath: sock, log: (l) => logs.push(l), mode: () => "on" });
    await pc.ready;
    expect(existsSync(sock)).toBe(true);
    expect(logs.join("\n")).toContain(sock);
    const r = await post("/v1/hello", { protocol: 1, role: "crew", taskId: "t1", verbs: ["compact"] });
    expect(r.status).toBe(200);
    expect(typeof r.json.session).toBe("string");
    await pc.close();
    await expect(post("/v1/hello", {})).rejects.toBeDefined();
  });

  it("a sync failure preparing the socket dir is logged, not thrown", async () => {
    writeFileSync(join(root, "plugin-control"), "a file where the dir should be");
    let pc!: ReturnType<typeof createPluginControl>;
    expect(() => { pc = createPluginControl({ socketPath: sock, log: (l) => logs.push(l), mode: () => "on" }); }).not.toThrow();
    await pc.ready;
    expect(logs.join("\n")).toContain("cannot listen");
    await pc.close();
  });

  it("two instances on different roots both answer hello", async () => {
    const root2 = mkdtempSync(join(tmpdir(), "pcw2-"));
    const sock2 = join(root2, "plugin-control", "control.sock");
    const a = createPluginControl({ socketPath: sock, log: () => {}, mode: () => "on" });
    const b = createPluginControl({ socketPath: sock2, log: () => {}, mode: () => "on" });
    await Promise.all([a.ready, b.ready]);
    const h = (s: string) => new Promise<number>((resolve, reject) => {
      const req = request({ socketPath: s, method: "POST", path: "/v1/hello" }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
      req.on("error", reject);
      req.end(JSON.stringify({ protocol: 1, role: "crew", taskId: "t1", verbs: ["compact"] }));
    });
    expect(await h(sock)).toBe(200);
    expect(await h(sock2)).toBe(200);
    await a.close();
    await b.close();
    rmSync(root2, { recursive: true, force: true });
  });

  it("logs a listen failure and still returns a usable registry", async () => {
    mkdirSync(join(root, "plugin-control"), { recursive: true });
    // a directory at the socket path cannot be unlinked as a file, so listen fails
    mkdirSync(sock);
    writeFileSync(join(sock, "x"), "");
    const pc = createPluginControl({ socketPath: sock, log: (l) => logs.push(l), mode: () => "on" });
    await pc.ready;
    expect(logs.join("\n")).toContain("cannot listen");
    expect(typeof pc.registry.hello).toBe("function");
    await pc.close();
  });
});

describe("plugin-submit RPC", () => {
  let dir: string;
  let server: { close(): void } | undefined;
  afterEach(() => { server?.close(); server = undefined; rmSync(dir, { recursive: true, force: true }); });
  const start = (pluginSubmit?: DaemonContext["pluginSubmit"]) => {
    dir = mkdtempSync(join(tmpdir(), "pcs-"));
    const s = join(dir, "s.sock");
    const ctx = { sockPath: s, store: { put: vi.fn(), get: vi.fn() }, log: vi.fn(), attachConns: new Map(), d: { handle: vi.fn() }, pluginSubmit } as unknown as DaemonContext;
    server = createServer(ctx, { buildHealth: () => [], gatherSnapshotInputs: vi.fn(), cancelPromotionsFor: vi.fn(), broadcast: vi.fn() });
    return s;
  };

  it("reaches ctx.pluginSubmit with target, text, label and wait", async () => {
    const fn = vi.fn(async () => ({ sent: true }));
    const s = start(fn as never);
    const t = { role: "side", project: "p", name: "n" };
    expect(await sendRequest(s, { kind: "plugin-submit", target: t, text: "hi", label: "l", waitAnsweringMs: 100 })).toEqual({ sent: true });
    expect(fn).toHaveBeenCalledWith(t, "hi", "l", 100);
  });

  it.each([
    ["no target", { text: "hi", label: "l" }],
    ["bad role", { target: { role: "nope" }, text: "hi", label: "l" }],
    ["crew without taskId", { target: { role: "crew" }, text: "hi", label: "l" }],
    ["empty text", { target: { role: "captain", project: "p" }, text: "", label: "l" }],
    ["oversized text", { target: { role: "captain", project: "p" }, text: "x".repeat(100_001), label: "l" }],
    ["non-string text", { target: { role: "captain", project: "p" }, text: 5, label: "l" }],
  ])("rejects %s without offering", async (_n, body) => {
    const fn = vi.fn();
    const s = start(fn as never);
    await expect(sendRequest(s, { kind: "plugin-submit", ...body })).rejects.toThrow();
    expect(fn).not.toHaveBeenCalled();
  });

  it("a daemon without plugin control answers not-answering", async () => {
    const s = start(undefined);
    expect(await sendRequest(s, { kind: "plugin-submit", target: { role: "captain", project: "p" }, text: "hi", label: "l" })).toEqual({ sent: false, why: "not-answering" });
  });
});

describe("plugin-thread RPCs", () => {
  let dir: string;
  let server: { close(): void } | undefined;
  afterEach(() => { server?.close(); server = undefined; rmSync(dir, { recursive: true, force: true }); });
  const start = (pluginThread?: DaemonContext["pluginThread"]) => {
    dir = mkdtempSync(join(tmpdir(), "pct-"));
    const s = join(dir, "s.sock");
    const ctx = { sockPath: s, store: { put: vi.fn(), get: vi.fn() }, log: vi.fn(), attachConns: new Map(), d: { handle: vi.fn() }, pluginThread } as unknown as DaemonContext;
    server = createServer(ctx, { buildHealth: () => [], gatherSnapshotInputs: vi.fn(), cancelPromotionsFor: vi.fn(), broadcast: vi.fn() });
    return s;
  };
  const handlers = () => ({
    open: vi.fn(async () => ({ opened: false as const, why: "off" })),
    park: vi.fn(async () => ({ parked: true as const, seq: 1 })),
    close: vi.fn(async () => ({ id: "t" })),
    parkRequest: vi.fn(async () => ({ picked: true })),
  });

  it("plugin-thread-open reaches open with project, topic, crews and captain session", async () => {
    const h = handlers();
    const s = start(h as never);
    expect(await sendRequest(s, { kind: "plugin-thread-open", project: "p", topic: "x", crews: ["a"], captainSessionId: "sid" })).toEqual({ opened: false, why: "off" });
    expect(h.open).toHaveBeenCalledWith({ project: "p", topic: "x", crews: ["a"], captainSessionId: "sid" });
  });

  it("plugin-thread-open defaults crews to [] and the session to null", async () => {
    const h = handlers();
    const s = start(h as never);
    await sendRequest(s, { kind: "plugin-thread-open", project: "p", topic: "x" });
    expect(h.open).toHaveBeenCalledWith({ project: "p", topic: "x", crews: [], captainSessionId: null });
  });

  it("park, close and park-request route to their handlers", async () => {
    const h = handlers();
    const s = start(h as never);
    expect(await sendRequest(s, { kind: "plugin-thread-park", project: "p", id: "i", decision: "d" })).toEqual({ parked: true, seq: 1 });
    expect(h.park).toHaveBeenCalledWith("p", "i", "d");
    expect(await sendRequest(s, { kind: "plugin-thread-close", project: "p", id: "i" })).toEqual({ id: "t" });
    expect(h.close).toHaveBeenCalledWith("p", "i");
    expect(await sendRequest(s, { kind: "plugin-thread-park-request", project: "p", id: "i" })).toEqual({ picked: true });
    expect(h.parkRequest).toHaveBeenCalledWith("p", "i");
  });

  it("a handler error is an error reply, not a success", async () => {
    const h = handlers();
    h.open.mockRejectedValueOnce(new Error("thread cap reached"));
    const s = start(h as never);
    await expect(sendRequest(s, { kind: "plugin-thread-open", project: "p", topic: "x" })).rejects.toThrow("thread cap reached");
  });

  it.each([
    ["open without project", { kind: "plugin-thread-open", topic: "x" }],
    ["open without topic", { kind: "plugin-thread-open", project: "p" }],
    ["park without id", { kind: "plugin-thread-park", project: "p", decision: "d" }],
    ["park with non-string decision", { kind: "plugin-thread-park", project: "p", id: "i", decision: 5 }],
    ["close without project", { kind: "plugin-thread-close", id: "i" }],
    ["park-request without id", { kind: "plugin-thread-park-request", project: "p" }],
  ])("rejects %s without calling a handler", async (_n, body) => {
    const h = handlers();
    const s = start(h as never);
    await expect(sendRequest(s, body)).rejects.toThrow();
    expect(h.open).not.toHaveBeenCalled();
    expect(h.park).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
    expect(h.parkRequest).not.toHaveBeenCalled();
  });

  it("a daemon without plugin control answers open/park-request as not-answering", async () => {
    const s = start(undefined);
    expect(await sendRequest(s, { kind: "plugin-thread-open", project: "p", topic: "x" })).toEqual({ opened: false, why: "not-answering" });
    expect(await sendRequest(s, { kind: "plugin-thread-park-request", project: "p", id: "i" })).toEqual({ picked: false, why: "not-answering" });
    await expect(sendRequest(s, { kind: "plugin-thread-park", project: "p", id: "i", decision: "d" })).rejects.toThrow();
  });
});

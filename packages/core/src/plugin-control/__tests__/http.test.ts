import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startPluginControlServer } from "../http.js";
import { createPluginRegistry } from "../registry.js";

let root: string;
let sock: string;
let server: { close(): Promise<void> };
let registry: ReturnType<typeof createPluginRegistry>;

function call(method: string, path: string, body?: string): Promise<{ status: number; json?: any }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: sock, method, path }, (res) => {
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode!, json: s ? JSON.parse(s) : undefined }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const post = (path: string, obj: unknown) => call("POST", path, JSON.stringify(obj));
const helloBody = { protocol: 1, role: "crew", taskId: "t1", verbs: ["compact"] };
const target = { role: "crew", taskId: "t1" } as const;

describe("plugin-control http server", () => {
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "pc-"));
    sock = join(root, "plugin-control", "control.sock");
    registry = createPluginRegistry();
    server = await startPluginControlServer({ socketPath: sock, registry, log: () => {}, pollHoldMs: 50 });
  });
  afterEach(async () => {
    await server.close();
    registry.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("creates dir 0700 and socket 0600", () => {
    expect(statSync(join(root, "plugin-control")).mode & 0o777).toBe(0o700);
    expect(statSync(sock).mode & 0o777).toBe(0o600);
  });

  it("replaces a stale file at the path", async () => {
    await server.close();
    writeFileSync(sock, "stale");
    server = await startPluginControlServer({ socketPath: sock, registry, log: () => {}, pollHoldMs: 50 });
    expect((await post("/v1/hello", helloBody)).status).toBe(200);
  });

  it("round trips hello, next, ack, result", async () => {
    const { json: h } = await post("/v1/hello", helloBody);
    expect(typeof h.session).toBe("string");
    const q = "?session=" + h.session;
    const empty = await call("GET", "/v1/next" + q);
    expect(empty.status).toBe(204);
    const poll = call("GET", "/v1/next" + q);
    const offered = registry.offer(target, { verb: "compact", args: { instructions: "x" } });
    const got = await poll;
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ verb: "compact", args: { instructions: "x" } });
    expect((await post("/v1/ack" + q, { id: got.json.id })).status).toBe(200);
    const o = await offered;
    expect(o.picked).toBe(true);
    expect((await post("/v1/result" + q, { id: got.json.id, status: "done" })).status).toBe(200);
    if (o.picked) await expect(o.result).resolves.toEqual({ status: "done" });
  });

  it("accepts session in the body too", async () => {
    const { json: h } = await post("/v1/hello", helloBody);
    expect((await post("/v1/ack", { session: h.session, id: "nope" })).status).toBe(400);
  });

  it("404 for unknown session and unknown route", async () => {
    const r = await call("GET", "/v1/next?session=nope");
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: "unknown session" });
    expect((await post("/v1/ack?session=nope", { id: "x" })).status).toBe(404);
    expect((await call("GET", "/v1/other")).status).toBe(404);
  });

  it("400 for malformed JSON and bad hello/result bodies", async () => {
    expect((await call("POST", "/v1/hello", "{nope")).status).toBe(400);
    expect((await post("/v1/hello", { role: "crew", verbs: [] })).status).toBe(400);
    expect((await post("/v1/hello", { protocol: 1, verbs: [] })).status).toBe(400);
    expect((await post("/v1/hello", { protocol: 1, role: "crew" })).status).toBe(400);
    expect((await post("/v1/hello", { protocol: 1, role: "bogus", verbs: [] })).status).toBe(400);
    expect((await call("GET", "/v1/next")).status).toBe(400);
    const { json: h } = await post("/v1/hello", helloBody);
    expect((await post("/v1/result?session=" + h.session, { id: "x", status: "weird" })).status).toBe(400);
  });

  it("413 for a body over 64 KiB", async () => {
    const r = await call("POST", "/v1/hello", JSON.stringify({ ...helloBody, pad: "x".repeat(70_000) }));
    expect(r.status).toBe(413);
  });

  it("a client that hangs up mid-poll stops counting as polling", async () => {
    await server.close();
    server = await startPluginControlServer({ socketPath: sock, registry, log: () => {}, pollHoldMs: 5_000 });
    const { json: h } = await post("/v1/hello", helloBody);
    const req = request({ socketPath: sock, method: "GET", path: "/v1/next?session=" + h.session });
    req.on("error", () => {});
    req.end();
    await new Promise((r) => setTimeout(r, 50));
    expect(registry.answering(target, "compact")).toBe(h.session);
    req.destroy();
    await new Promise((r) => setTimeout(r, 50));
    // still "recently polled" (30s window), but the waiter is gone: an offer queues, not delivers
    const offered = registry.offer(target, { verb: "compact", args: {} });
    const poll = await call("GET", "/v1/next?session=" + h.session);
    expect(poll.status).toBe(200);
    await post("/v1/ack?session=" + h.session, { id: poll.json.id });
    expect((await offered).picked).toBe(true);
  });

  it("event round trip over the socket", async () => {
    const h = await post("/v1/hello", helloBody);
    void registry.next(h.json.session, 50);
    const e = await post("/v1/event?session=" + h.json.session, { kind: "input", state: "draft" });
    expect(e.status).toBe(200);
    expect(e.json).toEqual({ ok: true });
    expect(registry.moduleState(target)).toEqual({ input: "draft" });
    const bad = await post("/v1/event?session=" + h.json.session, { kind: "input", state: "typing" });
    expect(bad.status).toBe(400);
  });

  it("a thread event reply carries the handler's ok:false with HTTP 200", async () => {
    const reg2 = createPluginRegistry({ threads: { openPane: () => [], onEvent: async () => ({ ok: false, reason: "no pane" }) } });
    await server.close();
    server = await startPluginControlServer({ socketPath: sock, registry: reg2, log: () => {}, pollHoldMs: 50 });
    const h = await post("/v1/hello", { protocol: 1, role: "captain", project: "p", verbs: ["thread.park"] });
    expect(h.json.threads).toEqual([]);
    const e = await post("/v1/event?session=" + h.json.session, { kind: "thread.park", threadId: "t", agentId: "a", decision: "{}" });
    expect(e.status).toBe(200);
    expect(e.json).toEqual({ ok: false, reason: "no pane" });
    reg2.close();
  });

  it("event with unknown session is 404", async () => {
    const e = await post("/v1/event?session=nope", { kind: "input", state: "draft" });
    expect(e.status).toBe(404);
  });
});

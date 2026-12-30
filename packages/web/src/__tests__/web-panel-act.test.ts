// POST /panel/<id>/act on a real server: the three checks in front of act(), the
// body limits, and a panel that throws or hangs.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { request, type IncomingHttpHeaders } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DashboardPanel } from "@squadrant/shared";
import { startWebServer, type WebServerHandle } from "../web-server.js";
import type { ProbeRunners } from "../probes.js";

const runners: ProbeRunners = {
  probeCmuxBin: async () => true,
  probeOnPath: async () => true,
  pathExists: () => true,
  loadConfig: () => { throw new Error("no config in test"); },
  loadSessionsHashes: () => [],
};

const calls: [string, unknown][] = [];
const base = { order: 1, summary: () => ({ level: "ok" as const, lines: [] }), page: () => "<p>page</p>" };
const acting: DashboardPanel = {
  ...base, id: "acting", title: "Acting",
  act: async (action, input) => {
    if (action === "throw") throw new Error("database is locked");
    if (action === "hang") return new Promise(() => {});
    if (action === "junk") return undefined as never;
    calls.push([action, input]);
    if (action === "made") return { ok: true, message: "Done.", id: "w1", mark: "m1" };
    if (action === "asks") return { ok: false, message: "2 documents.", deletes: 2 };
    if (action === "held") return { ok: true, message: "Not yet.", open: ["t1 \"x\""] };
    return action === "refuse" ? { ok: false, message: "Not that one." } : { ok: true, message: "Done." };
  },
};
const large: DashboardPanel = { ...acting, id: "large", title: "Large", maxActBytes: 100 * 1024 };
const readOnly: DashboardPanel = { ...base, id: "plain", title: "Plain" };

describe("panel actions", () => {
  let handle: WebServerHandle;
  let dir: string;
  let own: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sq-act-"));
    handle = await startWebServer({
      port: 0,
      intervalMs: 60_000,
      sockPath: join(dir, "no.sock"),
      runners,
      panels: [acting, readOnly, large],
      panelTimeoutMs: 20,
      actTimeoutMs: 200,
      prioritiesPath: join(dir, "priorities.md"),
    });
    own = `http://127.0.0.1:${handle.port}`;
  });
  afterAll(async () => {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => { calls.length = 0; });

  it("passes on what held an action back (#1308)", async () => {
    const r = await post({ body: '{"action":"held","input":{}}' });
    expect(JSON.parse(r.body)).toEqual({ ok: true, message: "Not yet.", open: ['t1 "x"'] });
  });

  interface Sent { path?: string; method?: string; origin?: string | null; type?: string | null; host?: string; body?: string; chunked?: boolean }
  function post({ path = "/panel/acting/act", method = "POST", origin = own, type = "application/json", host, body = '{"action":"save","input":{"a":1}}', chunked }: Sent = {}) {
    const headers: Record<string, string | number> = {};
    if (origin !== null) headers.Origin = origin;
    if (type !== null) headers["Content-Type"] = type;
    if (host) headers.Host = host;
    if (chunked) headers["Transfer-Encoding"] = "chunked";
    else headers["Content-Length"] = Buffer.byteLength(body);
    return new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: handle.port, path, method, headers }, (res) => {
        let out = "";
        res.setEncoding("utf-8");
        res.on("data", (c) => (out += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: out, headers: res.headers }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }

  it("runs the action and answers its result as JSON, with no CORS header", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, message: "Done." });
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(Object.keys(res.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
    expect(calls).toEqual([["save", { a: 1 }]]);
  });

  it("passes on the id an action answers", async () => {
    expect(JSON.parse((await post({ body: '{"action":"asks"}' })).body)).toEqual({ ok: false, message: "2 documents.", deletes: 2 });
    expect(JSON.parse((await post({ body: '{"action":"made"}' })).body)).toEqual({ ok: true, message: "Done.", id: "w1", mark: "m1" });
  });

  it("takes a larger body only where the panel says how large", async () => {
    const big = JSON.stringify({ action: "save", input: { data: "x".repeat(70 * 1024) } });
    expect((await post({ body: big })).status).toBe(413);
    expect((await post({ path: "/panel/large/act", body: big })).status).toBe(200);
    expect((await post({ path: "/panel/large/act", body: big, origin: "https://evil.example" })).status).toBe(403);
  });

  it("answers 200 when the panel refuses the action", async () => {
    const res = await post({ body: '{"action":"refuse"}' });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: false, message: "Not that one." });
  });

  it("accepts a charset on the content type and a localhost origin that matches its Host", async () => {
    const host = `localhost:${handle.port}`;
    expect((await post({ host, origin: `http://${host}`, type: "application/json; charset=utf-8" })).status).toBe(200);
  });

  it.each([
    ["no Origin", { origin: null }],
    ["Origin null", { origin: "null" }],
    ["another site", { origin: "https://evil.example" }],
    ["another local port", { origin: "http://127.0.0.1:1" }],
    ["another loopback name than Host", { origin: "http://localhost:80" }],
    ["https on the same address", { origin: "https://same" }],
  ])("refuses %s", async (_, sent) => {
    const origin = sent.origin === "https://same" ? own.replace("http:", "https:") : sent.origin;
    const res = await post({ origin });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("refuses a foreign Host even when Origin matches it", async () => {
    const res = await post({ host: "evil.example", origin: "http://evil.example" });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it.each([["text/plain"], ["application/x-www-form-urlencoded"], ["application/jsonp"], [null]])("refuses content type %s", async (type) => {
    expect((await post({ type })).status).toBe(415);
    expect(calls).toEqual([]);
  });

  const big = JSON.stringify({ action: "save", input: "x".repeat(65 * 1024) });
  it.each([["with a length", false], ["chunked", true]])("refuses a body over 64 KB sent %s", async (_, chunked) => {
    expect((await post({ body: big, chunked })).status).toBe(413);
    expect(calls).toEqual([]);
  });

  it.each([["not JSON", "{action"], ["empty", ""], ["not an object", '"save"'], ["null", "null"], ["without an action", '{"input":1}'], ["with a numeric action", '{"action":1}']])("refuses a body that is %s", async (_, body) => {
    expect((await post({ body })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("is 404 for an unknown panel and for a panel without act", async () => {
    expect((await post({ path: "/panel/nope/act" })).status).toBe(404);
    expect((await post({ path: "/panel/plain/act" })).status).toBe(404);
  });

  it.each([["POST", "/panel/acting/"], ["POST", "/panel/acting/act/more"], ["POST", "/events"], ["PUT", "/panel/acting/act"], ["DELETE", "/panel/acting/act"], ["OPTIONS", "/panel/acting/act"]])("%s %s stays 405", async (method, path) => {
    expect((await post({ method, path })).status).toBe(405);
    expect(calls).toEqual([]);
  });

  it("reports an act that throws or returns nothing usable", async () => {
    const thrown = await post({ body: '{"action":"throw"}' });
    expect(thrown.status).toBe(500);
    expect(JSON.parse(thrown.body)).toEqual({ ok: false, message: "database is locked" });
    expect((await post({ body: '{"action":"junk"}' })).status).toBe(500);
  });

  it("gives an action its own timeout and says it may still finish", async () => {
    const res = await post({ body: '{"action":"hang"}' });
    expect(res.status).toBe(504);
    expect(JSON.parse(res.body)).toEqual({ ok: false, message: "no answer after 0.2 seconds; it may still finish" });
  });
});

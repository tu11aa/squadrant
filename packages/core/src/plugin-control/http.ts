import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { reportFault } from "@squadrant/shared";
import { BadRequest, UnknownSession, type PluginRegistry } from "./registry.js";
import { POLL_HOLD_MS, type PluginEvent, type PluginHello, type PluginResult, type PluginToolSignal } from "./types.js";

const MAX_BODY = 64 * 1024;
const ROLES = ["crew", "captain", "side", "thread", "command"];
const STATUSES = ["done", "rejected", "failed"];

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "body too large"));
        chunks.length = 0;
        return;
      }
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on("end", () => {
      if (size > MAX_BODY) return;
      try {
        const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
        if (isObject(v)) resolve(v);
        else reject(new HttpError(400, "body must be a JSON object"));
      } catch {
        reject(new HttpError(400, "malformed JSON"));
      }
    });
    req.on("error", () => reject(new HttpError(400, "read error")));
  });
}

function parseHello(b: Record<string, unknown>): PluginHello {
  if (typeof b.protocol !== "number") throw new HttpError(400, "protocol must be a number");
  if (typeof b.role !== "string" || !ROLES.includes(b.role)) throw new HttpError(400, "bad role");
  if (!Array.isArray(b.verbs) || !b.verbs.every((v) => typeof v === "string")) {
    throw new HttpError(400, "verbs must be a string array");
  }
  return b as unknown as PluginHello;
}

function parseResult(b: Record<string, unknown>): { id: string; result: PluginResult } {
  if (typeof b.id !== "string") throw new HttpError(400, "id must be a string");
  if (typeof b.status !== "string" || !STATUSES.includes(b.status)) throw new HttpError(400, "bad status");
  if (b.reason !== undefined && typeof b.reason !== "string") throw new HttpError(400, "reason must be a string");
  if (b.detail !== undefined && !isObject(b.detail)) throw new HttpError(400, "detail must be an object");
  const result: PluginResult = { status: b.status as PluginResult["status"] };
  if (b.reason !== undefined) result.reason = b.reason as string;
  if (b.detail !== undefined) result.detail = b.detail as Record<string, unknown>;
  return { id: b.id, result };
}

function parseTool(b: Record<string, unknown>): PluginToolSignal {
  if (b.phase === "broken") return { phase: "broken" };
  if (b.phase !== "start" && b.phase !== "end") throw new HttpError(400, "bad phase");
  if (typeof b.tool !== "string" || b.tool === "") throw new HttpError(400, "tool must be a non-empty string");
  for (const k of ["agentId", "sessionId", "cwd", "file"]) if (b[k] !== undefined && typeof b[k] !== "string") throw new HttpError(400, k + " must be a string");
  if (b.at !== undefined && typeof b.at !== "number") throw new HttpError(400, "at must be a number");
  if (b.failed !== undefined && typeof b.failed !== "boolean") throw new HttpError(400, "failed must be a boolean");
  return b as PluginToolSignal;
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  try {
    if (body === undefined) {
      res.writeHead(status).end();
    } else {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    }
  } catch {
    /* harmless: the client is gone already */
  }
}

export interface PluginControlServerOptions {
  socketPath: string;
  registry: PluginRegistry;
  log: (line: string) => void;
  pollHoldMs?: number;
}

export function startPluginControlServer(o: PluginControlServerOptions): Promise<{ close(): Promise<void> }> {
  const { registry, log } = o;
  const holdMs = o.pollHoldMs ?? POLL_HOLD_MS;

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = req.method + " " + url.pathname;
    switch (route) {
      case "POST /v1/hello": {
        send(res, 200, registry.hello(parseHello(await readJson(req))));
        return;
      }
      case "GET /v1/next": {
        const session = url.searchParams.get("session");
        if (!session) throw new HttpError(400, "session query param required");
        const ac = new AbortController();
        res.on("close", () => ac.abort());
        const next = await registry.next(session, holdMs, ac.signal);
        if (next) send(res, 200, next);
        else send(res, 204);
        return;
      }
      case "POST /v1/ack": {
        const b = await readJson(req);
        const session = url.searchParams.get("session") ?? b.session;
        if (typeof session !== "string") throw new HttpError(400, "session required");
        if (typeof b.id !== "string") throw new HttpError(400, "id must be a string");
        send(res, 200, registry.ack(session, b.id));
        return;
      }
      case "POST /v1/result": {
        const b = await readJson(req);
        const session = url.searchParams.get("session") ?? b.session;
        if (typeof session !== "string") throw new HttpError(400, "session required");
        const { id, result } = parseResult(b);
        registry.result(session, id, result);
        send(res, 200, { ok: true });
        return;
      }
      case "POST /v1/event": {
        const b = await readJson(req);
        const session = url.searchParams.get("session") ?? b.session;
        if (typeof session !== "string") throw new HttpError(400, "session required");
        send(res, 200, await registry.event(session, b as unknown as PluginEvent));
        return;
      }
      case "POST /v1/tool": {
        const b = await readJson(req);
        const session = url.searchParams.get("session");
        if (!session) throw new HttpError(400, "session query param required");
        send(res, 200, await registry.tool(session, parseTool(b)));
        return;
      }
      default:
        throw new HttpError(404, "not found");
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (e instanceof HttpError) send(res, e.status, { error: e.message });
      else if (e instanceof UnknownSession) send(res, 404, { error: "unknown session" });
      else if (e instanceof BadRequest) send(res, 400, { error: e.message });
      else {
        reportFault({ area: "plugin-control", what: "the control socket could not answer a session", error: e });
        log("plugin-control: unexpected " + (e instanceof Error ? e.message : String(e)));
        send(res, 500, { error: "internal error" });
      }
    });
  });

  return new Promise((resolve, reject) => {
    // Inside the promise: a sync failure here rejects (logged by createPluginControl) instead of throwing.
    try {
      mkdirSync(dirname(o.socketPath), { recursive: true, mode: 0o700 });
      chmodSync(dirname(o.socketPath), 0o700);
      try {
        unlinkSync(o.socketPath);
      } catch {
        /* harmless: no stale socket */
      }
    } catch (e) {
      reject(e);
      return;
    }
    server.once("error", reject);
    server.on("listening", () => {
      try {
        chmodSync(o.socketPath, 0o600);
      } catch {
        /* harmless: its folder lets only the owner in */
      }
      server.off("error", reject);
      server.on("error", (e) => log("plugin-control: server error " + e.message));
      resolve({
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
    server.listen(o.socketPath);
  });
}

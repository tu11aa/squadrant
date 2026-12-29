// packages/core/src/router/shim.ts
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { RouterHealth, RouterShim, RouterShimOptions, RouterUpstream, RouterUsage } from "./types.js";
export type { RouterShim } from "./types.js";
import { resolveProject } from "./auth.js";
import { anthropicError } from "./errors.js";
import { sanitizeRequest } from "./sanitize.js";
import { createUsageTee, usageFromJson } from "./stream.js";
import { reportFault } from "@squadrant/shared";

/** Append an Anthropic path to a base URL without dropping a base path
 *  (https://opencode.ai/zen/go + /v1/messages => https://opencode.ai/zen/go/v1/messages). */
export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** The pathname of a request URL, ignoring any query string. Claude Code sends
 *  `POST /v1/messages?beta=true`, so an exact `req.url` match would 404 the real
 *  request (#772). */
function pathnameOf(url: string | undefined): string {
  if (!url) return "";
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}

/** #772: a minimal, valid Anthropic `GET /v1/models` list. Claude Code probes
 *  this when it does not recognize `ANTHROPIC_MODEL`; a 404 there surfaces as
 *  "There's an issue with the selected model (…)" even though the model is
 *  served fine. `id` is what Claude matches against, so it must be exact. */
function modelsList(ids: string[]): Record<string, unknown> {
  const data = ids.map((id) => ({
    type: "model",
    id,
    display_name: id,
    created_at: "1970-01-01T00:00:00Z",
  }));
  return {
    data,
    has_more: false,
    first_id: ids[0] ?? null,
    last_id: ids[ids.length - 1] ?? null,
  };
}

const DEFAULT_AUTH_HEADER = "Authorization";

/** Build upstream request headers: content negotiation, configured auth
 *  (authHeader + extraHeaders), and a whitelist of client `anthropic-*`
 *  headers (so `anthropic-beta` rides along). */
function buildUpstreamHeaders(
  req: IncomingMessage,
  upstream: RouterUpstream,
  stream: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: stream ? "text/event-stream" : "application/json",
  };
  for (const [k, v] of Object.entries(req.headers)) {
    const key = k.toLowerCase();
    if (key.startsWith("anthropic-") && typeof v === "string") headers[key] = v;
  }
  for (const [k, v] of Object.entries(upstream.extraHeaders ?? {})) headers[k.toLowerCase()] = v;
  const authName = (upstream.authHeader ?? DEFAULT_AUTH_HEADER).toLowerCase();
  headers[authName] = authName === "authorization" ? `Bearer ${upstream.apiKey}` : upstream.apiKey;
  if (!headers["anthropic-version"]) headers["anthropic-version"] = "2023-06-01";
  return headers;
}

export function createRouterShim(opts: RouterShimOptions): RouterShim {
  const fetchImpl = opts.fetch ?? fetch;
  const log = opts.log ?? (() => {});
  let server: Server | undefined;
  let starting: Promise<void> | undefined;
  let boundPort = 0;
  let lastError: string | undefined;
  let upstreamReachable = true;
  const upstreamUrl = joinUrl(opts.upstream.baseUrl, "/v1/messages");
  // #772: ids advertised on GET /v1/models — configured aliases plus whatever
  // model a proxied request has actually used.
  const advertisedModels = new Set<string>(opts.models ?? []);

  function emitUsage(u: RouterUsage): void {
    try {
      opts.onUsage?.(u);
    } catch (error) {
      reportFault({ area: "router", what: "the use of a model could not be counted", error });
    }
  }

  async function handleMessages(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const project = resolveProject(opts.projectTokens, req.headers.authorization);
    if (!project) {
      const e = anthropicError(401, "authentication_error", "invalid squadrant router token");
      writeJson(res, e.status, e.body);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      const e = anthropicError(400, "invalid_request_error", "malformed JSON body");
      writeJson(res, e.status, e.body);
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      const e = anthropicError(400, "invalid_request_error", "request body must be a JSON object");
      writeJson(res, e.status, e.body);
      return;
    }
    const body = parsed as Record<string, unknown>;
    const wantsStream = body.stream === true;
    const model = typeof body.model === "string" ? body.model : undefined;
    if (model) advertisedModels.add(model);
    const sanitized = sanitizeRequest(body, opts.upstream);

    let upstreamRes: Response;
    try {
      upstreamRes = await fetchImpl(upstreamUrl, {
        method: "POST",
        headers: buildUpstreamHeaders(req, opts.upstream, wantsStream),
        body: JSON.stringify(sanitized),
      });
    } catch (err) {
      upstreamReachable = false;
      lastError = err instanceof Error ? err.message : String(err);
      const e = anthropicError(502, "api_error", `router upstream unreachable: ${lastError}`);
      writeJson(res, e.status, e.body);
      return;
    }
    upstreamReachable = true;

    if (!upstreamRes.ok) {
      const text = await upstreamRes.text();
      log(`router upstream ${upstreamRes.status}: ${text.slice(0, 500)}`);
      let message = text.slice(0, 500);
      try {
        const parsedErr = JSON.parse(text) as { error?: { message?: string } };
        message = parsedErr.error?.message ?? message;
      } catch {
        /* harmless: the raw text is the message then */
      }
      if (upstreamRes.status >= 500) {
        upstreamReachable = false;
        lastError = message || "upstream error";
        const e = anthropicError(502, "api_error", lastError);
        writeJson(res, e.status, e.body);
        return;
      }
      const e = anthropicError(upstreamRes.status, "api_error", message || "upstream error");
      writeJson(res, e.status, e.body);
      return;
    }

    if (wantsStream && upstreamRes.body) {
      res.writeHead(upstreamRes.status, {
        "content-type": upstreamRes.headers.get("content-type") || "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as Parameters<typeof Readable.fromWeb>[0],
      );
      nodeStream.on("error", (err) => {
        log(`router upstream stream error: ${err instanceof Error ? err.message : String(err)}`);
        try {
          res.end();
        } catch {
          /* harmless: the client is gone already */
        }
      });
      const tee = createUsageTee(project, emitUsage, model);
      tee.on("error", (err) => {
        log(`router usage tee error: ${err instanceof Error ? err.message : String(err)}`);
      });
      nodeStream.pipe(tee).pipe(res);
      res.on("close", () => nodeStream.destroy());
      return;
    }

    const text = await upstreamRes.text();
    let upstreamBody: Record<string, unknown>;
    try {
      upstreamBody = JSON.parse(text) as Record<string, unknown>;
    } catch {
      const e = anthropicError(502, "api_error", "upstream returned non-JSON");
      writeJson(res, e.status, e.body);
      return;
    }
    const usage = usageFromJson(project, upstreamBody, model);
    if (usage) emitUsage(usage);
    writeJson(res, upstreamRes.status, upstreamBody);
  }

  /** #772: the upstream does not serve count_tokens, and a 404 there makes
   *  Claude Code treat the model as unavailable. Answer synthetically with a
   *  rough chars/4 estimate so context accounting stays sane without a
   *  round-trip. Loopback-only + synthetic ⇒ no token check. */
  async function handleCountTokens(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let text: string;
    try {
      text = await readBody(req);
    } catch {
      const e = anthropicError(400, "invalid_request_error", "malformed request body");
      writeJson(res, e.status, e.body);
      return;
    }
    writeJson(res, 200, { input_tokens: Math.max(1, Math.ceil(text.length / 4)) });
  }

  function handler(req: IncomingMessage, res: ServerResponse): void {
    const path = pathnameOf(req.url);
    if (req.method === "POST" && path === "/v1/messages") {
      void handleMessages(req, res).catch((err) => {
        log(`router internal error: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) {
          const e = anthropicError(502, "api_error", "router internal error");
          writeJson(res, e.status, e.body);
        } else {
          res.end();
        }
      });
      return;
    }
    // #772: Claude Code probes these when it does not recognize the model.
    // Serving them (never 404) stops the "issue with the selected model" error.
    if (req.method === "POST" && path === "/v1/messages/count_tokens") {
      void handleCountTokens(req, res).catch((error) => {
        reportFault({ area: "router", what: "the router could not count tokens", error });
        if (!res.headersSent) writeJson(res, 502, anthropicError(502, "api_error", "router internal error").body);
      });
      return;
    }
    if (req.method === "GET" && path === "/v1/models") {
      writeJson(res, 200, modelsList([...advertisedModels]));
      return;
    }
    if (req.method === "GET" && path === "/healthz") {
      writeJson(res, 200, { ready: server?.listening === true, upstreamReachable, lastError } satisfies RouterHealth);
      return;
    }
    writeJson(res, 404, anthropicError(404, "not_found_error", "not found").body);
  }

  return {
    async start() {
      if (server) return;
      if (starting) return starting;
      starting = new Promise<void>((resolve, reject) => {
        const s = createServer(handler);
        const onStartupError = (err: Error): void => {
          s.off("error", onStartupError);
          reject(err);
        };
        s.once("error", onStartupError);
        s.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => {
          s.off("error", onStartupError);
          s.on("error", (err: Error) => {
            lastError = err instanceof Error ? err.message : String(err);
            log(`router server error: ${lastError}`);
          });
          server = s;
          const addr = s.address();
          boundPort = typeof addr === "object" && addr ? addr.port : 0;
          resolve();
        });
      });
      try {
        await starting;
      } finally {
        starting = undefined;
      }
    },
    async stop() {
      try {
        await starting;
      } catch {
        /* harmless: whoever started it got the failure */
      }
      const s = server;
      if (!s) return;
      server = undefined;
      boundPort = 0;
      s.closeAllConnections?.();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    },
    url() {
      return `http://${opts.host ?? "127.0.0.1"}:${boundPort}`;
    },
    async health(): Promise<RouterHealth> {
      return { ready: server?.listening === true, upstreamReachable, lastError };
    },
  };
}

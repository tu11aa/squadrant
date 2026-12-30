// GET /panel/<id>[/] returns the panel's page(); GET /panel/<id>/<path> returns
// its get(); POST /panel/<id>/act runs its act(). Every call runs behind the guard.
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { changeHeavy, loadConfig, saveConfig, type DashboardPanel, type PanelActResult } from "@squadrant/shared";
import { panelFailed, takePageFault, withFaults } from "./page-faults.js";
import { errorPage, errorStatus, errorText, guard, withTheme } from "./panels.js";

// No page may reach the network: only inline content and, for the panel's own
// page, this server.
// Nor may another site frame a page and guide the operator's clicks onto its buttons.
const PAGE_CSP = "default-src 'self' 'unsafe-inline' data: blob:; frame-ancestors 'self'";
// A file served through get() must not run with the dashboard's origin. Not
// applied to other types: a sandbox stops the browser's PDF viewer.
const FILE_CSP = "sandbox allow-scripts; default-src 'unsafe-inline' data: blob:";

function send(res: ServerResponse, status: number, type: string, body: string | Uint8Array, csp?: string, more?: Record<string, string>): void {
  res.writeHead(status, {
    ...more,
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(csp ? { "Content-Security-Policy": csp } : {}),
  });
  res.end(body);
}

/** A video is read in parts: some browsers play or seek it only then. */
function sendMedia(res: ServerResponse, type: string, body: Uint8Array, asked: string | undefined): void {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(asked ?? "") ?? [];
  if (!from && !to) return send(res, 200, type, body, undefined, { "Accept-Ranges": "bytes" });
  const size = body.byteLength;
  const start = from ? Number(from) : Math.max(size - Number(to), 0);
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (start > end) return send(res, 416, type, "", undefined, { "Content-Range": `bytes */${size}` });
  send(res, 206, type, body.subarray(start, end + 1), undefined, { "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${size}` });
}

export async function servePanel(panels: DashboardPanel[], url: string, res: ServerResponse, ms: number, headers: IncomingHttpHeaders = {}): Promise<void> {
  const { pathname, searchParams } = new URL(url, "http://127.0.0.1");
  const match = /^\/panel\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  const panel = match && panels.find((p) => p.id === match[1]);
  if (!panel) { res.writeHead(404).end(); return; }

  let path: string;
  try {
    path = decodeURIComponent(match[2] ?? "");
  } catch {
    // harmless: a wrong address; the reader gets a 404
    res.writeHead(404).end();
    return;
  }

  if (path === "") {
    const asked = searchParams.get("theme");
    const theme = asked === "light" || asked === "dark" ? asked : undefined;
    let status = 200, html: string;
    try {
      html = await guard(() => panel.page(), ms);
    } catch (err) {
      status = errorStatus(err);
      if (status === 500) panelFailed(panel.title, "be shown", err);
      html = errorPage(panel.title, errorText(err));
    }
    send(res, status, "text/html; charset=utf-8", withFaults(withTheme(html, theme)), PAGE_CSP);
    return;
  }

  try {
    const reply = await guard(async () => (await panel.get?.(path, searchParams)) ?? null, ms);
    if (!reply) { res.writeHead(404).end(); return; }
    const active = /html|svg|xml/i.test(reply.contentType);
    if (/^(video|audio)\//.test(reply.contentType) && typeof reply.body !== "string") return sendMedia(res, reply.contentType, reply.body, headers.range);
    // The Host was checked by the server: a loopback name, or nothing was served.
    const own = reply.folder ? ` http://${headers.host}/panel/${panel.id}/${path.slice(0, path.lastIndexOf("/") + 1).split("/").map(encodeURIComponent).join("/")}` : "";
    send(res, 200, reply.contentType, reply.body, active ? FILE_CSP + own : undefined);
  } catch (err) {
    panelFailed(panel.title, "read what was asked", err, true);
    send(res, errorStatus(err), "text/plain; charset=utf-8", errorText(err));
  }
}

const MAX_ACT_BYTES = 64 * 1024;

/** The body as text, or null once it passes `max` bytes. */
function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"]) > max) return resolve(null);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) resolve(null);
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

function parseAction(body: string): { action: string; input: unknown } | null {
  try {
    const data = JSON.parse(body) as { action?: unknown; input?: unknown } | null;
    return typeof data?.action === "string" ? { action: data.action, input: data.input } : null;
  } catch {
    // harmless: text from outside; the sender gets a 400
    return null;
  }
}

/** Why a post is refused, if it is. */
function foreign(req: IncomingMessage): [number, string] | undefined {
  if (req.headers.origin !== `http://${req.headers.host}`) return [403, "Only the dashboard's own pages can change things."];
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return [415, "An action must be sent as JSON."];
  return undefined;
}

/** A script error of one of our pages, behind the same checks as an action. */
export async function servePageFault(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const no = foreign(req);
  if (no) { req.resume(); res.writeHead(no[0]).end(); return; }
  const body = await readBody(req, 16 * 1024);
  res.writeHead(body !== null && takePageFault(body) ? 204 : 400).end();
}

/** POST /slots: a change of the test slots' settings, from the box in System > Live. True when it was saved. */
export async function serveSlotsChange(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const answer = (status: number, message: string) => { send(res, status, "application/json", JSON.stringify({ ok: status === 200, message })); return status === 200; };
  const no = foreign(req);
  if (no) { req.resume(); return answer(...no); }
  const body = await readBody(req, 16 * 1024);
  try {
    const change = JSON.parse(body ?? "null") as Record<string, unknown> | null;
    if (typeof change !== "object" || change === null) return answer(400, "That is not a change.");
    const config = loadConfig();
    changeHeavy(config, change);
    saveConfig(config);
  } catch (e) {
    // harmless: told to the person in the box; a config that cannot be read or saved was reported where that happened
    return answer(400, (e as Error).message);
  }
  return answer(200, "Saved.");
}

/**
 * The caller has already checked Host. Origin must be this server's own: another
 * site sends its own, and a sandboxed or file:// page sends "null". The JSON
 * content type means a cross-origin page cannot send it without a preflight,
 * which gets no CORS headers. None of this stops another program on the machine.
 */
export async function servePanelAction(panels: DashboardPanel[], id: string, req: IncomingMessage, res: ServerResponse, ms: number): Promise<void> {
  const answer = (status: number, result: PanelActResult) => send(res, status, "application/json", JSON.stringify(result));
  const refuse = (status: number, message: string) => {
    req.resume(); // drain an unread body so the client can read the answer
    answer(status, { ok: false, message });
  };

  const no = foreign(req);
  if (no) return refuse(...no);
  const panel = panels.find((p) => p.id === id);
  if (!panel?.act) return refuse(404, "There is no such action.");

  const body = await readBody(req, panel.maxActBytes ?? MAX_ACT_BYTES);
  if (body === null) return refuse(413, "That is too much to send at once.");
  const asked = parseAction(body);
  if (!asked) return refuse(400, "That is not an action.");

  try {
    const result = await guard(async () => {
      const r = await panel.act!(asked.action, asked.input);
      if (typeof r?.ok !== "boolean" || typeof r.message !== "string") throw new Error(`${panel.title} gave no result`);
      return { ok: r.ok, message: r.message, ...(typeof r.id === "string" ? { id: r.id } : {}), ...(Array.isArray(r.open) ? { open: r.open } : {}), ...(typeof r.deletes === "number" ? { deletes: r.deletes } : {}), ...(typeof r.mark === "string" ? { mark: r.mark } : {}) };
    }, ms);
    answer(200, result);
  } catch (err) {
    const status = errorStatus(err);
    panelFailed(panel.title, "do what was asked", err, true);
    answer(status, { ok: false, message: errorText(err) + (status === 504 ? "; it may still finish" : "") });
  }
}

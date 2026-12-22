// GET /panel/<id>[/] returns the panel's page(); GET /panel/<id>/<path> returns
// its get(). Read-only, and every call runs behind the guard.
import type { ServerResponse } from "node:http";
import type { DashboardPanel } from "@squadrant/shared";
import { errorPage, errorStatus, errorText, guard, withTheme } from "./panels.js";

// No page may reach the network: only inline content and, for the panel's own
// page, this server.
const PAGE_CSP = "default-src 'self' 'unsafe-inline' data: blob:";
// A file served through get() must not run with the dashboard's origin. Not
// applied to other types: a sandbox stops the browser's PDF viewer.
const FILE_CSP = "sandbox allow-scripts; default-src 'unsafe-inline' data: blob:";

function send(res: ServerResponse, status: number, type: string, body: string | Uint8Array, csp?: string): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(csp ? { "Content-Security-Policy": csp } : {}),
  });
  res.end(body);
}

export async function servePanel(panels: DashboardPanel[], url: string, res: ServerResponse, ms: number): Promise<void> {
  const { pathname, searchParams } = new URL(url, "http://127.0.0.1");
  const match = /^\/panel\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  const panel = match && panels.find((p) => p.id === match[1]);
  if (!panel) { res.writeHead(404).end(); return; }

  let path: string;
  try {
    path = decodeURIComponent(match[2] ?? "");
  } catch {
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
      html = errorPage(panel.title, errorText(err));
    }
    send(res, status, "text/html; charset=utf-8", withTheme(html, theme), PAGE_CSP);
    return;
  }

  try {
    const reply = await guard(async () => (await panel.get?.(path, searchParams)) ?? null, ms);
    if (!reply) { res.writeHead(404).end(); return; }
    const active = /html|svg|xml/i.test(reply.contentType);
    send(res, 200, reply.contentType, reply.body, active ? FILE_CSP : undefined);
  } catch (err) {
    send(res, errorStatus(err), "text/plain; charset=utf-8", errorText(err));
  }
}

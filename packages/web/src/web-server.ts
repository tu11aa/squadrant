// src/dashboard/web-server.ts
//
// The `squadrant dashboard --web` process: a localhost-only HTTP + SSE server that,
// on each tick, queries the daemon's read-only `snapshot` verb, runs the Tier 3/4
// external probes (which the daemon cannot — lineage wall), merges them, and
// pushes the result to every connected browser. Crash-isolated from the daemon
// (separate PID, read-only socket client) and bound to 127.0.0.1 with no auth.
// Zero new deps: Node's built-in `http` + `EventSource` on the client.
import { createHash } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sendRequest } from "@squadrant/core";
import { daemonLogPath, heavySettings, isCrash, legacyDaemonLogPath, loadConfig, readHeavySlots, reportFault, resolveReadPath, workspaceRoot, type DashboardPanel } from "@squadrant/shared";
import type { DaemonSnapshot } from "@squadrant/core";
import { mergeSnapshot, type FullSnapshot } from "./snapshot-merge.js";
import { runExternalProbes, type ProbeRunners } from "./probes.js";
import { renderHtml, renderTickJson } from "./web-render.js";
import { LogTailer } from "./log-tail.js";
import { ACT_TIMEOUT_MS, PANEL_TIMEOUT_MS, readSummaries, sortPanels } from "./panels.js";
import { servePageFault, servePanel, servePanelAction, serveSlotsChange } from "./panel-routes.js";
import { withFaults } from "./page-faults.js";
import type { HomeData } from "./home-render.js";
import type { SlotsView } from "./slots-render.js";

/** How often the log tail is polled for appends. Twice the freshness of the
 *  snapshot tick — a live tail should feel immediate, not 5s-batched. */
export const LOG_POLL_MS = 1000;

/**
 * Query the daemon's read-only snapshot verb. Returns "unreachable" when the
 * daemon socket can't be reached — the page degrades (banner + Tier 3/4) rather
 * than blanking. Mirrors queryHealth() in cli/src/lib/query-health.ts.
 */
export async function querySnapshot(sockPath: string): Promise<DaemonSnapshot | "unreachable"> {
  try {
    const reply = await sendRequest(sockPath, { kind: "snapshot" });
    return reply as DaemonSnapshot;
  } catch {
    // harmless: the page says that the daemon is not reached
    return "unreachable";
  }
}

export interface WebServerOpts {
  port: number;
  intervalMs: number;
  sockPath: string;
  runners: ProbeRunners;
  host?: string;
  now?: () => number;
  probeTimeoutMs?: number;
  /** Daemon log file to tail for the Logs tab. Defaults to daemonLogPath()
   *  (#983 6a), or the legacy ~/.config file while launchd still writes there. */
  logPath?: string;
  /** Module panels, built by the CLI host; each gets a tab and a Home card. */
  panels?: DashboardPanel[];
  /** Defaults to <workspaceRoot()>/priorities.md. Read only, never created. */
  prioritiesPath?: string;
  panelTimeoutMs?: number;
  /** For a panel's act(). Defaults to 30 seconds. */
  actTimeoutMs?: number;
  /** Names this build; an open page that reads another name reloads. Defaults to a hash of the running file. */
  build?: string;
}

const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

/** Served until the first tick has run; the browser asks again every second. */
const STARTING_HTML = `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="1"><body>starting…</body>`;

function readPriorities(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    // harmless: there may be no list of priorities
    return null;
  }
}

function readSlots(): SlotsView | undefined {
  try {
    const config = loadConfig();
    const settings = heavySettings(config);
    return { settings, projects: Object.keys(config.projects).sort(), ...readHeavySlots(settings) };
  } catch {
    // harmless: loadConfig has told of a config that cannot be read; the page leaves the box out
    return undefined;
  }
}

export interface WebServerHandle {
  /** The actually-bound port (useful when port 0 was requested in tests). */
  port: number;
  close: () => Promise<void>;
}

/**
 * Start the dashboard web server. Binds 127.0.0.1 only, serves the static page on
 * GET /, an SSE snapshot stream on GET /events, a live daemon-log tail on
 * GET /logs, and pushes a fresh snapshot every intervalMs. Panels add GET routes
 * under /panel/<id>/ and the POST /panel/<id>/act; POST /slots changes the test slots. Returns a handle
 * whose close() stops the tick loops and the server.
 */
export async function startWebServer(opts: WebServerOpts): Promise<WebServerHandle> {
  const host = opts.host ?? "127.0.0.1";
  const now = opts.now ?? (() => Date.now());
  const clients = new Set<ServerResponse>();
  const logClients = new Set<ServerResponse>();
  const logPath = opts.logPath ?? resolveReadPath(daemonLogPath(), legacyDaemonLogPath());
  const tailer = new LogTailer(logPath);
  let latest: FullSnapshot | null = null;
  const panels = sortPanels(opts.panels ?? []);
  const panelMs = opts.panelTimeoutMs ?? PANEL_TIMEOUT_MS;
  const actMs = opts.actTimeoutMs ?? ACT_TIMEOUT_MS;
  const prioritiesPath = opts.prioritiesPath ?? join(workspaceRoot(), "priorities.md");
  let home: HomeData = { panels: [], priorities: null };
  // Built, this file is the whole CLI bundle (tsup, no splitting), so every panel's page is covered.
  const build = opts.build ?? createHash("sha1").update(readFileSync(fileURLToPath(import.meta.url))).digest("base64url");

  async function tick(): Promise<void> {
    const daemon = await querySnapshot(opts.sockPath);
    const [external, states] = await Promise.all([
      runExternalProbes(opts.runners, opts.probeTimeoutMs),
      readSummaries(panels, panelMs),
    ]);
    home = { panels: states, priorities: readPriorities(prioritiesPath) };
    latest = { ...mergeSnapshot(daemon, external, now()), slots: readSlots() };
    push(latest);
  }

  function push(snap: FullSnapshot): void {
    const payload = `data: ${renderTickJson(snap, home, build)}\n\n`;
    for (const res of clients) {
      try { res.write(payload); } catch { /* harmless: client gone; pruned on close */ }
    }
  }

  function broadcastLog(lines: string[]): void {
    if (lines.length === 0) return;
    const payload = `data: ${JSON.stringify({ lines })}\n\n`;
    for (const res of logClients) {
      try { res.write(payload); } catch { /* harmless: client gone; pruned on close */ }
    }
  }

  const failed = (what: string) => (error: unknown) => reportFault({ area: "dashboard", what, error, once: what });
  /** An answer that was never given. The other side may have hung up: that is no crash. */
  const broke = (res: ServerResponse) => (error: unknown) => { if (isCrash(error)) failed("the dashboard could not answer")(error); res.destroy(); };

  // Only loopback names: a foreign Host means a page on another site reached us
  // through DNS rebinding. requireHostHeader off so a missing one gets 403 too.
  const server: Server = createServer({ requireHostHeader: false }, (req, res) => {
    if (!LOCAL_HOST.test(req.headers.host ?? "")) { res.writeHead(403).end(); return; }
    const action = req.method === "POST" ? /^\/panel\/([^/]+)\/act$/.exec(req.url ?? "") : null;
    if (action) {
      void servePanelAction(panels, action[1], req, res, actMs).catch(broke(res));
      return;
    }
    if (req.method === "POST" && req.url === "/fault") { void servePageFault(req, res).catch(broke(res)); return; }
    if (req.method === "POST" && req.url === "/slots") {
      // The next tick is seconds away; the change shows at once.
      void serveSlotsChange(req, res).then((saved) => { if (saved && latest) push(latest = { ...latest, slots: readSlots() }); }).catch(broke(res));
      return;
    }
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(latest ? withFaults(renderHtml(latest, { port: opts.port, home, build })) : STARTING_HTML);
      return;
    }
    if (req.url === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write("retry: 3000\n\n");
      if (latest) res.write(`data: ${renderTickJson(latest, home, build)}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (req.url === "/logs") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write("retry: 3000\n\n");
      const backlog = tailer.backlog();
      if (backlog.length) res.write(`data: ${JSON.stringify({ lines: backlog })}\n\n`);
      logClients.add(res);
      req.on("close", () => logClients.delete(res));
      return;
    }
    if (req.url?.startsWith("/panel/")) {
      void servePanel(panels, req.url, res, panelMs, req.headers).catch(broke(res));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, host, resolve);
  });
  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : opts.port;

  // Prime `latest` before the first request lands, then start the loop.
  await tick();
  const timer = setInterval(() => { void tick().catch(failed("the dashboard could not refresh")); /* a tick must never crash the loop */ }, opts.intervalMs);
  timer.unref?.();

  // Seed the log backlog from the current tail, then stream appends.
  tailer.init();
  const logTimer = setInterval(() => {
    try { broadcastLog(tailer.poll()); } catch (e) { failed("the dashboard could not show the daemon log")(e); /* a poll must never crash the loop */ }
  }, LOG_POLL_MS);
  logTimer.unref?.();

  return {
    port: boundPort,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(timer);
        clearInterval(logTimer);
        for (const res of clients) { try { res.end(); } catch { /* harmless: the client is gone already */ } }
        for (const res of logClients) { try { res.end(); } catch { /* harmless: the client is gone already */ } }
        clients.clear();
        logClients.clear();
        server.close(() => resolve());
      }),
  };
}

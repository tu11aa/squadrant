import { renderDeck } from "../shell.js";
// Panels on a real server: routes, the guard around a broken or slow panel, and
// escaping. The fake panels import only @squadrant/shared.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { request } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PANEL_CSS, type DashboardPanel } from "@squadrant/shared";
import { startWebServer, type WebServerHandle } from "../web-server.js";
import { withTheme } from "../panels.js";
import type { ProbeRunners } from "../probes.js";

const runners: ProbeRunners = {
  probeCmuxBin: async () => true,
  probeOnPath: async () => true,
  pathExists: () => true,
  loadConfig: () => { throw new Error("no config in test"); },
  loadSessionsHashes: () => [],
};

const good: DashboardPanel = {
  id: "good",
  title: "Good <b>",
  order: 2,
  summary: () => ({
    level: "attention",
    badge: 4,
    lines: ["<img src=x onerror=alert(1)>"],
    figures: [{ label: "Docs", value: 12 }],
    parts: [{ label: "Plans", value: 3, color: "--f-plans" }],
    needs: [
      { level: "attention", text: "Sort 4 <documents>", count: 4, path: "sort", detail: "<271 MB> to free" },
      { level: "info", text: "No second line" },
    ],
  }),
  page: () => `<!DOCTYPE html><html lang="en"><style>${PANEL_CSS}</style><p>good page</p></html>`,
  get: (path, query) =>
    path === "item/1" ? { contentType: "text/html", body: `one ${query.get("q")}` } : null,
};
const broken: DashboardPanel = {
  id: "broken", title: "Broken", order: 1,
  summary: () => { throw new Error("database is <locked>"); },
  page: () => { throw new Error("database is <locked>"); },
  get: async () => { throw new Error("nope"); },
};
const slow: DashboardPanel = {
  id: "slow", title: "Slow", order: 3,
  summary: () => new Promise(() => {}),
  page: () => new Promise(() => {}),
};

describe("dashboard panels", () => {
  let handle: WebServerHandle;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sq-panels-"));
    handle = await startWebServer({
      port: 0,
      intervalMs: 60_000,
      sockPath: join(dir, "no.sock"),
      runners,
      panels: [good, broken, slow],
      panelTimeoutMs: 50,
      prioritiesPath: join(dir, "priorities.md"),
    });
  });
  afterAll(async () => {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function call(path: string, method = "GET", headers?: Record<string, string>) {
    return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
      request({ host: "127.0.0.1", port: handle.port, path, method, headers, setHost: !headers || "Host" in headers }, (res) => {
        let body = "";
        res.setEncoding("utf-8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      }).on("error", reject).end();
    });
  }

  it("shows a tab and a Home card per panel, escaped, with failures contained", async () => {
    const { body } = await call("/");
    expect(body).toContain('data-go="panel:good"');
    expect(body.indexOf('data-go="panel:broken"')).toBeLessThan(body.indexOf('data-go="panel:good"'));
    expect(body).toContain("Good &lt;b&gt;");
    expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(body).not.toContain("<img src=x");
    expect(body).toContain("Sort 4 &lt;documents&gt;");
    expect(body).toContain('data-path="sort"');
    expect(body).toContain('<span class="h-detail">&lt;271 MB&gt; to free</span>');
    expect(body).toContain('<span class="h-l">No second line</span></span>');
    expect(body).toContain("var(--f-plans)");
    expect(body).toContain("The panel failed: database is &lt;locked&gt;");
    expect(body).toContain("The panel failed: no answer after 0.05 seconds");
    expect(body).toContain("SQUADRANT SYSTEM HEALTH");
  });

  it("says when there is no priorities file, and never creates it", async () => {
    expect((await call("/")).body).toContain("No priorities file yet");
    expect(existsSync(join(dir, "priorities.md"))).toBe(false);
  });

  it("serves page() with the asked theme and no network access", async () => {
    const page = await call("/panel/good/?theme=dark");
    expect(page.status).toBe(200);
    expect(page.body).toContain('<html class="dark" lang="en">');
    expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
    expect((await call("/panel/good")).body).not.toContain('class="dark" lang');
  });

  it("serves get() and answers 404 for null, unknown panels and bad paths", async () => {
    const file = await call("/panel/good/item/1?q=x");
    expect([file.status, file.body]).toEqual([200, "one x"]);
    expect(file.headers["content-security-policy"]).toContain("sandbox");
    for (const path of ["/panel/good/item/2", "/panel/none", "/panel/none/x", "/panel/slow/x", "/panel/good/%E0%A4%A"]) {
      expect((await call(path)).status, path).toBe(404);
    }
  });

  it("turns a throwing or slow panel into an error in its own tab", async () => {
    const thrown = await call("/panel/broken/");
    expect(thrown.status).toBe(500);
    expect(thrown.body).toContain("Broken could not load");
    expect(thrown.body).toContain("database is &lt;locked&gt;");
    expect((await call("/panel/slow/")).status).toBe(504);
    expect((await call("/panel/broken/x")).status).toBe(500);
    expect((await call("/panel/good/")).status).toBe(200);
  });

  it("answers only to a loopback Host header", async () => {
    for (const path of ["/", "/events", "/logs", "/panel/good/item/1"]) {
      for (const Host of ["evil.example", "127.0.0.1.evil.example:80"]) {
        expect((await call(path, "GET", { Host })).status, `${Host} ${path}`).toBe(403);
      }
    }
    expect((await call("/", "GET", {})).status).toBe(403);
    for (const Host of ["localhost:7878", "127.0.0.1:1", "[::1]:7878", "localhost"]) {
      expect((await call("/panel/good/item/1", "GET", { Host })).status, Host).toBe(200);
    }
  });

  it("refuses non-GET requests", async () => {
    expect((await call("/panel/good/", "POST")).status).toBe(405);
    expect((await call("/", "DELETE")).status).toBe(405);
  });

  it("lists the priorities once the file exists", async () => {
    writeFileSync(join(dir, "priorities.md"), "# Now\n- Ship <it>\n2. Rest\n");
    const second = await startWebServer({
      port: 0, intervalMs: 60_000, sockPath: join(dir, "no.sock"), runners,
      prioritiesPath: join(dir, "priorities.md"),
    });
    const saved = handle;
    handle = second;
    try {
      const { body } = await call("/");
      expect(body).toContain("Your top priority is Ship &lt;it&gt;.");
      expect(body).toContain('<span class="h-rank">2</span><span>Rest</span>');
    } finally {
      handle = saved;
      await second.close();
    }
  });
});

describe("withTheme", () => {
  it("adds the class whether or not the page has <html> or a class", () => {
    expect(withTheme('<html class="a">', "dark")).toBe('<html class="dark a">');
    expect(withTheme("<!doctype html><p>x", "light")).toBe('<!doctype html><html class="light"><p>x');
    expect(withTheme("<p>x", undefined)).toBe("<p>x");
  });
});

describe("a tab's icon", () => {
  it("is the one its panel names, else the document", () => {
    const deck = renderDeck([{ id: "patrol", title: "Patrol", icon: "shield" }, { id: "docs", title: "Documents" }], "");
    const tabs = deck.split('data-go="panel:');
    expect(tabs[1]).toContain("M12 3l7 3v5");
    expect(tabs[2]).toContain("M7 3h7l5 5v13H7z");
  });
});

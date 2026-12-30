// The "Test slots" box in System > Live (t103): what it shows, and saving a change.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { DEFAULT_CONFIG_PATH, getDefaultConfig, type SquadrantConfig } from "@squadrant/shared";
import { renderSlots, SLOTS_JS, type SlotsView } from "../slots-render.js";
import { startWebServer, type WebServerHandle } from "../web-server.js";

const view = (more: Partial<SlotsView> = {}, settings: Partial<SlotsView["settings"]> = {}): SlotsView =>
  ({ settings: { mode: "on", slots: 2, workers: 4, priority: {}, ...settings }, projects: ["api", "docs", "web"], running: [], waiting: [], ...more });
const entry = (project: string | null, since: number) => ({ project, session: "crew <x>", command: "pnpm -r test", cwd: "/w", since });

describe("the box", () => {
  it("shows what runs, then what waits in order, and escapes what a session wrote", () => {
    const html = renderSlots(view({ running: [entry("web", 0)], waiting: [entry("api", 150_000), entry(null, 180_000)] }), 192_000);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("1 of 2 slots in use · 2 waiting");
    expect(text).toMatch(/running web · crew &lt;x&gt; pnpm -r test for 3m 12s next 1 api .* waits 42s next 2 no project .* waits 12s/);
  });
  it("names in the closed list only the projects that are not Normal", () => {
    const summary = (v: SlotsView) => /<summary>(.*)<\/summary>/.exec(renderSlots(v, 0))![1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(summary(view())).toBe("Priority all 3 projects equal");
    expect(summary(view({}, { priority: { docs: "low", web: "high" } }))).toBe("Priority web High docs Low 1 Normal");
  });
  it("says when it is off, and is left out when the config cannot be read", () => {
    expect(renderSlots(view({}, { mode: "off" }), 0)).toContain("off: heavy commands start at once");
    expect(renderSlots(undefined, 0)).toBe("");
  });
  it("is not replaced while one of its fields is used, and keeps the list open over a tick", () => {
    const listeners: Record<string, (e: unknown) => void> = {}, fold = { open: false }, list = { scrollTop: 40 };
    const document = {
      activeElement: null as unknown, querySelectorAll: () => [], addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; },
      querySelector: (s: string) => ({ "[data-prio-fold]": fold, ".prio-list": list })[s] ?? null,
    };
    const window = {} as { sqSlots: { keep(): (() => void) | null; isOpen(): boolean } };
    new Function("window", "document", SLOTS_JS)(window, document);
    document.activeElement = { getAttribute: (n: string) => (n === "data-slots-set" ? "slots" : null) };
    expect(window.sqSlots.keep()).toBeNull();
    document.activeElement = null;
    listeners.toggle({ target: { open: true, matches: () => true } });
    const back = window.sqSlots.keep()!;
    fold.open = false; list.scrollTop = 0; // what a tick brings
    back();
    expect([fold.open, list.scrollTop, window.sqSlots.isOpen()]).toEqual([true, 40, true]);
  });
});

describe("POST /slots", () => {
  let handle: WebServerHandle;
  const saved = () => (JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, "utf8")) as SquadrantConfig).defaults.heavy;
  const call = (method: string, url: string, body?: string, headers: Record<string, string> = {}) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: handle.port, path: url, method, headers }, (res) => { let t = ""; res.on("data", (d) => { t += d; }); res.on("end", () => resolve({ status: res.statusCode!, text: t })); });
    req.on("error", reject);
    req.end(body);
  });
  const own = () => ({ Origin: `http://127.0.0.1:${handle.port}`, "Content-Type": "application/json" });
  beforeEach(async () => {
    const config = getDefaultConfig();
    config.projects.web = { path: "/w", captainName: "web", spokeVault: "", host: "local" };
    fs.mkdirSync(path.dirname(DEFAULT_CONFIG_PATH), { recursive: true });
    fs.writeFileSync(DEFAULT_CONFIG_PATH, JSON.stringify(config));
    handle = await startWebServer({ port: 0, intervalMs: 60_000, sockPath: "/tmp/squadrant-nonexistent.sock", runners: { probeCmuxBin: async () => false, probeOnPath: async () => false, pathExists: () => false, loadConfig: () => { throw new Error("none"); }, loadSessionsHashes: () => [] } });
  });
  afterEach(async () => { await handle.close(); fs.rmSync(DEFAULT_CONFIG_PATH, { force: true }); });

  it("saves the change and shows it at once, not at the next tick", async () => {
    expect((await call("GET", "/")).text).toContain("1 project<");
    const r = await call("POST", "/slots", JSON.stringify({ priority: { web: "high" }, slots: 3 }), own());
    expect([r.status, JSON.parse(r.text)]).toEqual([200, { ok: true, message: "Saved." }]);
    expect(saved()).toEqual({ slots: 3, priority: { web: "high" } });
    expect((await call("GET", "/")).text).toContain(`<span class="pchip high">web High</span>`);
  });
  it("refuses a wrong value in words, and anything from another page", async () => {
    const wrong = await call("POST", "/slots", JSON.stringify({ slots: 0 }), own());
    expect([wrong.status, JSON.parse(wrong.text).message]).toEqual([400, `slots is a whole number from 1 to 8, not "0"`]);
    expect((await call("POST", "/slots", "nonsense", own())).status).toBe(400);
    expect((await call("POST", "/slots", `{"slots":3}`, { ...own(), Origin: "http://evil.example" })).status).toBe(403);
    expect((await call("POST", "/slots", `{"slots":3}`, { ...own(), "Content-Type": "text/plain" })).status).toBe(415);
    expect(saved()).toBeUndefined();
  });
});

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { _resetReportCapForTest, reportFault, stateRoot, type DashboardPanel, type FaultEntry } from "@squadrant/shared";
import { FAULT_SCRIPT, panelFailed, withFaults } from "../page-faults.js";
import { startWebServer, type WebServerHandle } from "../web-server.js";

const patrol = join(stateRoot(), "patrol");
const reports = (): FaultEntry[] => { try { return readdirSync(join(patrol, "inbox")).sort().map((f) => JSON.parse(readFileSync(join(patrol, "inbox", f), "utf-8")) as FaultEntry); } catch { return []; } };

const fine = { order: 1, summary: () => ({ level: "ok" as const, lines: [] }), page: () => "<!doctype html><html><head><title>x</title></head><body>page</body></html>" };
const panels: DashboardPanel[] = [
  { ...fine, id: "fine", title: "Fine", get: () => { throw new Error("no such card"); }, act: async () => { throw new Error("say why"); } },
  { ...fine, id: "broken", title: "Broken", summary: () => { throw new Error("a table is missing"); }, page: () => { throw new TypeError("x is undefined"); }, get: () => { throw new TypeError("y is undefined"); } },
  { ...fine, id: "down", title: "Down", summary: () => { throw Object.assign(new Error("connect ENOENT /x/squadrant.sock"), { code: "ENOENT", syscall: "connect" }); } },
];

describe("failures of the dashboard reach Patrol", () => {
  let handle: WebServerHandle;
  let dir: string;
  let own: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sq-faults-"));
    const runners = { probeCmuxBin: async () => true, probeOnPath: async () => true, pathExists: () => true, loadConfig: () => { throw new Error("none"); }, loadSessionsHashes: () => [] };
    rmSync(patrol, { recursive: true, force: true });
    handle = await startWebServer({ port: 0, intervalMs: 60_000, sockPath: join(dir, "no.sock"), runners, panels, prioritiesPath: join(dir, "p.md") });
    own = `http://127.0.0.1:${handle.port}`;
  });
  afterAll(async () => { await handle.close(); rmSync(dir, { recursive: true, force: true }); });
  const clear = () => { rmSync(patrol, { recursive: true, force: true }); _resetReportCapForTest(); };

  it("a panel that throws, and not one whose daemon is down", () => {
    expect(reports()).toMatchObject([{ area: "dashboard", what: "the Broken tab could not say how it is", error: { message: "a table is missing" } }]);
    clear();
  });

  it("a query of the catalog that fails, but not a catalog that is busy or has told of itself", () => {
    const sqlite = (errcode: number) => Object.assign(new Error(`sqlite ${errcode}`), { code: "ERR_SQLITE_ERROR", errcode });
    const damaged = sqlite(26);
    reportFault({ area: "documents", what: "the catalog of the documents is damaged", error: damaged });
    for (const e of [sqlite(5), damaged, sqlite(1)]) panelFailed("Documents", "say how it is", e);
    expect(reports().map((r) => [r.area, r.error?.message])).toEqual([["documents", "sqlite 26"], ["dashboard", "sqlite 1"]]);
    clear();
  });

  it("a page that throws; of what a person asked for only a crash", async () => {
    for (const p of ["fine/x", "fine/", "broken/x", "broken/"]) await fetch(`${own}/panel/${p}`);
    expect(reports().map((r) => r.what)).toEqual(["the Broken tab could not read what was asked", "the Broken tab could not be shown"]);
    clear();
  });

  const post = (body: unknown, headers: Record<string, string> = { origin: own }) =>
    fetch(`${own}/fault`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }).then((r) => r.status);
  it("a script error of a page, only from our own pages, and at the third time", async () => {
    const error = { page: "/panel/planner/", name: "TypeError", message: "t is null", stack: "TypeError: t is null\n    at draw (http://127.0.0.1:1/panel/planner/:3:9)" };
    expect(await post(error, { origin: "https://example.com" })).toBe(403);
    expect(await post(error, {})).toBe(403);
    expect(await post({ nonsense: 1 })).toBe(400);
    expect(reports()).toEqual([]);
    expect(await post(error)).toBe(204);
    expect(reports()).toMatchObject([{ area: "dashboard", what: "a script error in the page /panel/planner/", first: false, error: { name: "TypeError", message: "t is null" } }]);
    clear();
  });

  it("every page carries the script, before its own", async () => {
    for (const p of ["", "panel/fine/"]) {
      const html = await (await fetch(`${own}/${p}`)).text();
      expect(html, p).toContain(FAULT_SCRIPT);
      expect(html.indexOf(FAULT_SCRIPT), p).toBe(html.indexOf("<script>"));
    }
    expect(withFaults("<p>bare</p>")).toBe(`${FAULT_SCRIPT}<p>bare</p>`);
  });
});

describe("the script in a page", () => {
  let sent: { message: string; name: string }[];
  let on: Record<string, (e: object) => void>;
  beforeEach(() => {
    sent = [];
    on = {};
    const run = new Function("addEventListener", "fetch", "location", /<script>([\s\S]*)<\/script>/.exec(FAULT_SCRIPT)![1]);
    run((k: string, fn: (e: object) => void) => { on[k] = fn; }, (_: string, o: { body: string }) => { sent.push(JSON.parse(o.body)); return Promise.resolve(); }, { pathname: "/" });
  });
  it("posts an error and a rejection, five at most", () => {
    on.error({ error: new TypeError("a is null"), message: "", filename: "", lineno: 1 });
    on.unhandledrejection({ reason: "plain words" });
    for (let i = 0; i < 9; i++) on.unhandledrejection({ reason: new Error(`again ${i}`) });
    expect(sent).toHaveLength(5);
    expect(sent.slice(0, 2)).toMatchObject([{ name: "TypeError", message: "a is null" }, { name: "Error", message: "plain words" }]);
  });
  it("not a request that failed with the server away, nor an extension of the browser", () => {
    for (const m of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "Script error."]) on.unhandledrejection({ reason: new TypeError(m) });
    on.error({ error: Object.assign(new Error("x"), { stack: "Error: x\n at chrome-extension://abc/content.js:1:1" }), message: "", filename: "", lineno: 1 });
    on.error({ error: null, message: "" });
    expect(sent).toEqual([]);
  });
});

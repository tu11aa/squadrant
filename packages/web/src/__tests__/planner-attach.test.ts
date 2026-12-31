// t37 step 6a: files and a prototype on a card: what the drawer lists and what the dashboard serves.
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPlannerPanel } from "../planner/panel.js";
import { startWebServer } from "../web-server.js";

const root = mkdtempSync(join(tmpdir(), "planner-attach-"));
const at = (p: string) => join(root, p);
for (const d of ["mock/assets", "run", "bare"]) mkdirSync(at(d), { recursive: true });
writeFileSync(at("mock/index.html"), "<script src=proto.js></script>");
writeFileSync(at("mock/proto.js"), "1");
writeFileSync(at("mock/assets/a b.css"), "p{}");
writeFileSync(at("mock/clip.webm"), "0123456789");
writeFileSync(at("mock/.env"), "secret");
writeFileSync(at("secret.txt"), "secret");
symlinkSync(at("secret.txt"), at("mock/link.txt"));
writeFileSync(at("notes.md"), "# notes");
writeFileSync(at("checked.md"), "# checked");
writeFileSync(at("run/review.html"), "<p>run</p>");
writeFileSync(at("plan.md"), "plan");

const TASK = {
  id: "t1", project: "alpha", title: "One", text: "t", stage: "planning", column: "waiting", waiting: { kind: "plan", text: "n", since: 1 }, light: "idle", facts: [], rollovers: 0,
  createdAt: 1, updatedAt: 1, createdBy: { role: "operator", via: "cli" }, messages: [],
  holder: { role: "captain", name: "one", agent: "claude", cwd: root },
  plan: { note: "n", path: "plan.md", proto: "mock", at: 1 },
  files: [{ path: at("notes.md"), title: "Notes", at: 1 }, { path: at("run"), at: 1 }, { path: at("bare"), at: 1 }, { path: at("gone"), at: 1 }],
};

function panelFor(task: object = TASK) {
  const panel = createPlannerPanel({
    docsRoot: at("docs"), reveal: () => {}, documentAt: (p) => (p === at("notes.md") ? { kind: "research" } : p === at("checked.md") ? { kind: "live-check" } : undefined),
    call: async (req) => (req.kind === "planner-board" ? { at: 1, today: "2026-12-26", projects: [{ name: "alpha", scope: "project:alpha", commander: "idle" }], tasks: [task], goals: [], loose: [] } : []),
  });
  const get = async (path: string) => { const r = await panel.get!(path, new URLSearchParams()); return r && (r.contentType === "application/json" ? JSON.parse(String(r.body)) : { ...r, body: String(r.body) }); };
  return { panel, get };
}

describe("the drawer", () => {
  it("lists the files and the prototype under Documents, asked for by name", async () => {
    const { get } = panelFor();
    const { docs } = await get("task/alpha/t1");
    expect(docs).toMatchObject([
      { kind: "plan", href: "doc/alpha/t1/plan" },
      { kind: "proto", title: "Prototype", href: "doc/alpha/t1/proto/index.html" },
      { kind: "research", title: "Notes", href: "doc/alpha/t1/file-0" },
      { kind: "file", title: "run", href: "doc/alpha/t1/file-1" },
      { kind: "file", title: "bare" },
      { kind: "file", title: `gone: ${at("gone")} is not there` },
    ]);
    expect(docs[4]).toMatchObject({ folder: true }); // no page to read it by: shown in Finder
    expect((await get("doc/alpha/t1/file-0")).body).toBe("# notes");
    expect((await get("doc/alpha/t1/file-1")).body).toBe("<p>run</p>");
    expect(JSON.stringify(docs)).not.toContain('"href":"doc/alpha/t1//');
  });
  it("the board gets where Plan and Prototype open, only for what exists", async () => {
    const docs = async (plan: object) => (await panelFor({ ...TASK, plan }).get("data")).data.board.tasks[0].planDocs;
    expect(await docs(TASK.plan)).toEqual({ plan: "doc/alpha/t1/plan", proto: "doc/alpha/t1/proto/index.html" });
    expect(await docs({ note: "n", path: "gone.md", proto: "bare", at: 1 })).toBeUndefined();
    expect(await docs({ note: "n", proto: "mock/index.html", at: 1 })).toEqual({ proto: "doc/alpha/t1/proto/index.html" });
  });
  it("the board gets where the live check of a card opens: the one it was reported with, else the newest on the card (t64)", async () => {
    const live = async (o: object) => (await panelFor({ ...TASK, ...o }).get("data")).data.board.tasks[0].live;
    const said = (liveCheck: string) => ({ finished: { note: "n", at: 1, for: "operator", check: { at: 1, code: true, liveCheck } } });
    expect(await live(said(at("run")))).toEqual({ href: "doc/alpha/t1/live-check" });
    expect(await live(said(at("bare")))).toEqual({ href: "doc/alpha/t1/live-check", folder: true });
    expect(await live(said(at("gone")))).toBeUndefined();
    expect(await live({})).toBeUndefined();
    expect(await live({ files: [{ path: at("notes.md"), at: 1 }, { path: at("checked.md"), at: 2 }, { path: at("run"), at: 3 }] })).toEqual({ href: "doc/alpha/t1/file-1" });
  });
});

describe("the runs of a live check (t133)", () => {
  const card = at("card"), one = join(card, "run-20261231-100000"), two = join(card, "run-20261231-120000"), broke = join(card, "run-20261231-130000");
  for (const d of [one, two, broke]) mkdirSync(d, { recursive: true });
  writeFileSync(join(one, "review.html"), "<p>one</p>");
  writeFileSync(join(one, "review.json"), JSON.stringify({ build: "aaa", checks: [{ status: "fail" }, { status: "pass" }, { status: "pass" }] }));
  writeFileSync(join(two, "review.html"), "<p>two</p>");
  writeFileSync(join(two, "review.json"), JSON.stringify({ build: "bbb", checks: [{ status: "pass" }] }));
  const done = { ...TASK, plan: undefined, files: [{ path: card, at: 1 }], finished: { note: "n", at: 1, for: "operator", check: { at: 1, code: true, liveCheck: card } } };

  it("lists each one once, newest first, with when, the commit and the result, and opens each", async () => {
    const { get } = panelFor(done);
    const { docs } = await get("task/alpha/t1");
    const runs = docs.filter((d: { title: string }) => /run \d of 3/.test(d.title));
    expect(runs.map((d: { title: string }) => d.title)).toEqual([
      expect.stringContaining("run 3 of 3, 2026-12-31 13:00: no result"),
      expect.stringContaining("run 2 of 3, 2026-12-31 12:00, bbb: 1 pass"),
      expect.stringContaining("run 1 of 3, 2026-12-31 10:00, aaa: 2 pass, 1 fail"),
    ]);
    expect(runs[0]).toMatchObject({ folder: true });
    expect((await get(runs[1].href)).body).toBe("<p>two</p>");
    expect((await get(runs[2].href)).body).toBe("<p>one</p>");
    expect(docs).toHaveLength(3);
  });
  it("tells the board how many there are and opens the newest one that has a page", async () => {
    const { get } = panelFor(done);
    const { live } = (await get("data")).data.board.tasks[0];
    expect(live).toMatchObject({ runs: 3 });
    expect(live.folder).toBeUndefined();
    expect((await get(live.href)).body).toBe("<p>two</p>");
  });
  it("lists them also before the work is finished, from the folder put on the card", async () => {
    const { docs } = await panelFor({ ...done, finished: undefined }).get("task/alpha/t1");
    expect(docs).toHaveLength(3);
  });
});

describe("serving the prototype's folder", () => {
  it("gives the page and the files beside it with their types", async () => {
    const { get } = panelFor();
    expect(await get("doc/alpha/t1/proto/index.html")).toMatchObject({ contentType: "text/html; charset=utf-8", folder: true });
    expect(await get("doc/alpha/t1/proto/proto.js")).toMatchObject({ contentType: "text/javascript; charset=utf-8", body: "1" });
    expect(await get("doc/alpha/t1/proto/assets/a b.css")).toMatchObject({ contentType: "text/css; charset=utf-8" });
  });
  it("gives nothing outside it, nothing hidden, and nothing for a card without one", async () => {
    const { get } = panelFor();
    for (const p of ["proto", "proto/", "proto/../secret.txt", "proto/assets/../../secret.txt", "proto/link.txt", "proto/.env", "proto/assets", "proto/gone", "plan/x", "file-0/x"]) expect(await get(`doc/alpha/t1/${p}`), p).toBeNull();
    expect(await panelFor({ ...TASK, plan: { note: "n", at: 1 } }).get("doc/alpha/t1/proto/index.html")).toBeNull();
  });
  it("over HTTP: a page may load its own folder and nothing else, and a video can be read in parts", async () => {
    const server = await startWebServer({ port: 0, intervalMs: 60_000, sockPath: at("no.sock"), panels: [panelFor().panel], runners: {} as never });
    try {
      const base = `http://127.0.0.1:${server.port}/panel/planner/doc/alpha/t1`;
      const page = await fetch(`${base}/proto/index.html`);
      expect(page.headers.get("content-security-policy")).toBe(`sandbox allow-scripts; default-src 'unsafe-inline' data: blob: ${base}/proto/`);
      expect((await fetch(`${base}/file-1`)).headers.get("content-security-policy")).toBe("sandbox allow-scripts; default-src 'unsafe-inline' data: blob:");
      const whole = await fetch(`${base}/proto/clip.webm`);
      expect([whole.status, whole.headers.get("accept-ranges"), await whole.text()]).toEqual([200, "bytes", "0123456789"]);
      const part = async (range: string) => { const r = await fetch(`${base}/proto/clip.webm`, { headers: { range } }); return [r.status, r.headers.get("content-range"), await r.text()]; };
      expect(await part("bytes=2-4")).toEqual([206, "bytes 2-4/10", "234"]);
      expect(await part("bytes=7-")).toEqual([206, "bytes 7-9/10", "789"]);
      expect(await part("bytes=-3")).toEqual([206, "bytes 7-9/10", "789"]);
      expect(await part("bytes=20-")).toEqual([416, "bytes */10", ""]);
    } finally { await server.close(); }
  });
});

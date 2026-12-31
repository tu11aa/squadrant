import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addItem, allRoots, catalogExists, loadKinds, openStore } from "@squadrant/workspace-catalog";

const cfg = vi.hoisted(() => ({ defaults: {} as Record<string, unknown> }));
const reportFault = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/shared", async (orig) => ({
  ...(await orig<typeof import("@squadrant/shared")>()),
  loadConfig: () => ({ projects: { alpha: {} }, defaults: cfg.defaults }),
  reportFault,
}));
import { recordWrittenFile } from "../workspace-hook.js";

let ws: string, before: string | undefined;
beforeEach(() => {
  cfg.defaults = {};
  reportFault.mockClear();
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "ws-hook-"));
  before = process.env.SQUADRANT_WORKSPACE_DIR;
  process.env.SQUADRANT_WORKSPACE_DIR = ws;
});
afterEach(() => { process.env.SQUADRANT_WORKSPACE_DIR = before; fs.rmSync(ws, { recursive: true, force: true }); });

const put = (rel: string) => { const p = path.join(ws, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, rel); return p; };
const wrote = (file_path: string, session_id = "abc") => ({ session_id, tool_name: "Write", tool_input: { file_path } });
const start = () => openStore().close();
const read = () => { const s = openStore(undefined, { readOnly: true }); try { return { items: s.list(), events: s.events() }; } finally { s.close(); } };

describe("recordWrittenFile", () => {
  it("without a catalog it does nothing at all: only the operator's first scan starts one", () => {
    recordWrittenFile(wrote(put("alpha/spec/a.md")), {});
    expect(catalogExists()).toBe(false);
    expect(fs.readdirSync(ws)).toEqual(["alpha"]);
  });

  it("records a new file once, with the session or the crew that wrote it", () => {
    start();
    const a = wrote(put("alpha/spec/a.md"));
    recordWrittenFile(a, {});
    recordWrittenFile(a, {});
    recordWrittenFile(wrote(put("alpha/spec/b.md")), { SQUADRANT_CREW_TASK_ID: "t1" });
    const { items, events } = read();
    expect(items.map((i) => [i.kind, i.title, i.meta.session]).sort()).toEqual([["spec", "a", "abc"], ["spec", "b", "abc"]]);
    expect(events.map((e) => [e.type, e.by])).toEqual([["created", "session:abc"], ["created", "crew:t1"]]);
  });

  it("a file inside a folder item updates that item", () => {
    start();
    recordWrittenFile(wrote(put("alpha/proto/order/index.html")), {});
    recordWrittenFile(wrote(put("alpha/proto/order/a.css")), {});
    expect(read().items).toMatchObject([{ kind: "proto", unit: "folder", title: "order" }]);
    expect(read().events.map((e) => e.type)).toEqual(["created", "updated"]);
  });

  it("ignores what is not a document, and never throws", () => {
    start();
    const outside = path.join(os.tmpdir(), "not-in-the-workspace.md");
    for (const p of [wrote(outside), wrote(put("alpha/handoffs/x.json")), wrote(put("alpha/node_modules/x.js")), wrote(put(".catalog/x")), wrote(put("other/x.md")),
      wrote(path.join(ws, "alpha/gone.md")), undefined, null, "x", {}, { tool_input: null }, { tool_input: { file_path: 3 } }]) recordWrittenFile(p, {});
    expect(read().items).toEqual([]);
  });

  it("a broken kinds.yaml is swallowed and left alone", () => {
    start();
    fs.writeFileSync(path.join(ws, "kinds.yaml"), "kinds: [");
    recordWrittenFile(wrote(put("alpha/spec/a.md")), {});
    expect(read().items).toEqual([]);
    expect(fs.readFileSync(path.join(ws, "kinds.yaml"), "utf8")).toBe("kinds: [");
  });

  it("a locked database delays the session briefly, then gives up in silence", () => {
    start();
    const p = put("alpha/spec/a.md"), holder = openStore();
    try {
      holder.transaction(() => {
        const t0 = Date.now();
        recordWrittenFile(wrote(p), {});
        expect(Date.now() - t0).toBeLessThan(2500);
      });
    } finally { holder.close(); }
    expect(read().items).toEqual([]);
  });
});

describe("suggestion", () => {
  const say = (p: string, session = "abc", env: NodeJS.ProcessEnv = {}) => recordWrittenFile(wrote(p, session), env);

  it("a sorted document says nothing; an unsorted one is recorded and gets the commands with its full path", () => {
    start();
    expect(say(put("alpha/spec/a.md"))).toBeUndefined();
    const p = put("alpha/artifacts/pricing-review.md"), text = say(p)!;
    expect(read().items.find((i) => i.location === p)).toMatchObject({ kind: "unsorted", inbox: true });
    expect(text).toContain("not sorted: alpha/artifacts/pricing-review.md");
    expect(text).toContain('Likely: review ("review" in the name)');
    expect(text).toContain(`squadrant workspace add ${p} --kind review`);
    expect(text).toContain("spec (What will be built and how)");
    expect(text).not.toContain("unsorted (");
    expect(text).toContain(`squadrant workspace add ${p} --propose-kind <name> --meta proposed_group=<group> --meta why="<one line>"`);
    expect(text).toMatch(/groups: before, after, outside, throwaway, tools\b/i);
  });

  it("leaves the hint out when no word, or words of two kinds, match", () => {
    start();
    expect(say(put("alpha/a/pricing.md"))).not.toContain("Likely");
    expect(say(put("alpha/b/meeting-brief.md"))).not.toContain("Likely");
    expect(say(put("alpha/c/old-decision-log.md"))).toContain('Likely: decision ("decision-log" in the name)');
  });

  it("once per folder per session, also after the first one was sorted; an edit says nothing", () => {
    start();
    const a = put("alpha/x/a.md");
    expect(say(a)).toBeDefined();
    expect(say(a)).toBeUndefined();
    const kinds = loadKinds(undefined, { create: false }), store = openStore();
    addItem({ store, kinds, roots: allRoots(kinds, ["alpha"]), by: "t", now: () => new Date() }, a, { kind: "report" });
    store.close();
    expect(say(put("alpha/x/b.md"))).toBeUndefined();
    expect(say(put("alpha/y/a.md"))).toBeDefined();
    expect(say(put("alpha/x/c.md"), "other")).toBeDefined();
  });

  it("an unknown folder is one document: its first file gets the message, with the folder's path", () => {
    start();
    const dir = path.join(ws, "alpha/x/y/z");
    expect(say(put("alpha/x/y/z/a.md"))).toContain(`squadrant workspace add ${dir} --kind`);
    expect(say(put("alpha/x/y/z/b.md"))).toBeUndefined();
    expect(say(put("alpha/x/y/z/c.md"), "other")).toBeUndefined();
  });

  it("a crew gets the same message; a path with a space is quoted", () => {
    start();
    const p = put("alpha/x/my note.md");
    expect(say(p, "abc", { SQUADRANT_CREW_TASK_ID: "t1" })).toContain(`squadrant workspace add '${p}' --kind`);
    expect(read().events[0].by).toBe("crew:t1");
  });

  it("a code repository gets no message", () => {
    start();
    put("alpha/x/repo/.git/HEAD");
    expect(say(put("alpha/x/repo/README.md"))).toBeUndefined();
    expect(read().items).toHaveLength(1);
  });

  it("documentSuggestions: off records and says nothing", () => {
    start();
    cfg.defaults = { documentSuggestions: "off" };
    expect(say(put("alpha/x/a.md"))).toBeUndefined();
    expect(read().items).toHaveLength(1);
  });

  it("no catalog, a broken kinds.yaml and a locked catalog say nothing", () => {
    const p = put("alpha/x/a.md");
    expect(say(p)).toBeUndefined();
    start();
    const holder = openStore();
    try { holder.transaction(() => { expect(say(p)).toBeUndefined(); }); } finally { holder.close(); }
    fs.writeFileSync(path.join(ws, "kinds.yaml"), "kinds: [");
    expect(say(p)).toBeUndefined();
  });

  it("temp folders: the first document of a session gets one line; code, repositories and the off switch do not", () => {
    start();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ws-temp-")), session = path.basename(tmp);
    const temp = (rel: string) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, "x"); return p; };
    try {
      expect(say(temp("a.ts"), session)).toBeUndefined();
      temp("repo/.git/HEAD");
      expect(say(temp("repo/README.md"), session)).toBeUndefined();
      cfg.defaults = { documentSuggestions: "off" };
      expect(say(temp("a.md"), session)).toBeUndefined();
      cfg.defaults = {};
      expect(say(temp("a.md"), session)).toMatch(/^Files here get deleted.*squadrant workspace new/);
      expect(say(temp("b.md"), session)).toBeUndefined();
      expect(reportFault).not.toHaveBeenCalled(); // told before is no fault
      expect(read().items).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(path.join(os.tmpdir(), `squadrant-temp-hint-${session}`), { force: true });
    }
  });

  it("temp folders: a marker that cannot be written for another reason is still a fault", () => {
    const p = put("a.md"), tmpdir = process.env.TMPDIR; // the workspace of a test lies in a temp folder
    process.env.SQUADRANT_WORKSPACE_DIR = path.join(ws, "catalog");
    fs.mkdirSync(path.join(ws, "catalog"));
    start();
    process.env.TMPDIR = path.join(ws, "gone");
    try { expect(say(p)).toBeUndefined(); } finally { if (tmpdir === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = tmpdir; }
    expect(reportFault).toHaveBeenCalledWith(expect.objectContaining({ area: "documents", error: expect.objectContaining({ code: "ENOENT" }) }));
  });
});

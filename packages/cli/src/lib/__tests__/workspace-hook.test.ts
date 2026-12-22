import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogExists, openStore } from "@squadrant/workspace-catalog";

vi.mock("@squadrant/shared", async (orig) => ({
  ...(await orig<typeof import("@squadrant/shared")>()),
  loadConfig: () => ({ projects: { alpha: {} } }),
}));
import { recordWrittenFile } from "../workspace-hook.js";

let ws: string, before: string | undefined;
beforeEach(() => {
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

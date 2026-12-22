import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { actor, mintId, openStore } from "../store.js";
import type { Item } from "../types.js";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-store-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const item = (over: Partial<Item> = {}): Item => ({
  id: mintId(), kind: "spec", project: "alpha", title: "t", location: "/w/alpha/spec/t.md", mode: "managed", unit: "file",
  hash: "sha256:x", size: 3, status: "current", missing: false, inbox: false, supersedes: null,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", closedAt: null, meta: { pr: "7" }, ...over,
});

describe("store", () => {
  it("insert writes the item and one created event", () => {
    const s = openStore(dir);
    const it1 = item();
    s.insert(it1, "user:t");
    expect(s.get(it1.id)).toEqual(it1);
    expect(s.events(it1.id)).toMatchObject([{ type: "created", by: "user:t", item: it1.id }]);
    s.close();
  });

  it("update patches fields and appends the event; only a content change moves updatedAt", () => {
    const s = openStore(dir);
    const it1 = item();
    s.insert(it1, "user:t");
    expect(s.update(it1.id, { status: "superseded" }, "superseded", "user:t", { by_item: "w2" }).status).toBe("superseded");
    expect(s.get(it1.id)!.updatedAt).toBe(it1.updatedAt);
    const ev = s.events(it1.id);
    expect(ev).toHaveLength(2);
    expect(ev[1].seq).toBeGreaterThan(ev[0].seq);
    expect(ev[1].detail).toEqual({ by_item: "w2" });
    expect(s.update(it1.id, { hash: "sha256:y" }, "updated", "user:t").updatedAt > it1.updatedAt).toBe(true);
    expect(() => s.update("wnope", {}, "updated", "user:t")).toThrow(/wnope/);
    s.close();
  });

  it("byLocation ignores deleted items and refuses a second live item on one location", () => {
    const s = openStore(dir);
    const a = item();
    s.insert(a, "u");
    expect(() => s.insert(item(), "u")).toThrow();
    s.update(a.id, { status: "deleted" }, "deleted", "u");
    expect(s.byLocation(a.location)).toBeUndefined();
    const b = item();
    s.insert(b, "u");
    expect(s.byLocation(a.location)!.id).toBe(b.id);
    s.close();
  });

  it("list filters; a failed transaction leaves nothing behind; state round-trips", () => {
    const s = openStore(dir);
    s.insert(item({ location: "/1", inbox: true }), "u");
    s.insert(item({ location: "/2", project: "demo", status: "expired" }), "u");
    expect(s.list({ inbox: true })).toHaveLength(1);
    expect(s.list({ status: ["expired", "deleted"], project: "demo" })).toHaveLength(1);
    expect(s.list({ missing: true })).toHaveLength(0);
    expect(() => s.transaction(() => { s.insert(item({ location: "/3" }), "u"); throw new Error("x"); })).toThrow("x");
    expect(s.list()).toHaveLength(2);
    s.setState("k", "1"); s.setState("k", "2");
    expect(s.getState("k")).toBe("2");
    expect(s.getState("none")).toBeUndefined();
    s.close();
  });

  it("read-only: reads an existing catalog, refuses writes, never creates one", () => {
    expect(() => openStore(path.join(dir, "none"), { readOnly: true })).toThrow();
    expect(fs.existsSync(path.join(dir, "none"))).toBe(false);
    const w = openStore(dir);
    w.insert(item(), "u");
    const r = openStore(dir, { readOnly: true });
    expect(r.list()).toHaveLength(1);
    expect(() => r.setState("a", "b")).toThrow();
    r.close(); w.close();
  });

  it("keeps both events when two processes write at once", async () => {
    // The children need plain JS: transpile store.ts next to the package so its imports still resolve.
    const js = path.join(PKG, "node_modules", `.store-test-${process.pid}.mjs`);
    fs.writeFileSync(js, ts.transpileModule(fs.readFileSync(path.join(PKG, "src", "store.ts"), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText);
    const script = `import { openStore, mintId } from ${JSON.stringify(js)};
      const s = openStore(process.argv[1]);
      for (let i = 0; i < 50; i++) { const t = new Date().toISOString();
        s.insert({ id: mintId(), kind: "spec", project: "p", title: "t", location: "/" + process.argv[2] + i, mode: "managed", unit: "file", hash: null, size: 0,
          status: "current", missing: false, inbox: false, supersedes: null, createdAt: t, updatedAt: t, closedAt: null, meta: {} }, process.argv[2]); }
      s.close();`;
    const run = (who: string) => new Promise<void>((ok, no) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", script, dir, who], { stdio: ["ignore", "ignore", "pipe"] });
      let err = ""; c.stderr.on("data", (d) => { err += d; });
      c.on("exit", (code) => (code === 0 ? ok() : no(new Error(err))));
    });
    try { await Promise.all([run("a"), run("b")]); } finally { fs.rmSync(js, { force: true }); }
    const s = openStore(dir);
    const all = s.list();
    expect(all).toHaveLength(100);
    expect(s.events()).toHaveLength(100);
    s.close();
  }, 20_000);

  it("mintId and actor", () => {
    expect(mintId()).toMatch(/^w[a-z0-9]{7}$/);
    expect(actor({ SQUADRANT_CREW_TASK_ID: "t1", USER: "u" }, "s")).toBe("crew:t1");
    expect(actor({ USER: "u" }, "s")).toBe("session:s");
    expect(actor({ USER: "u" })).toBe("user:u");
  });
});

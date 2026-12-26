import fs from "node:fs";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIONS_SCRIPT } from "../page-actions.js";
import { createWorkspacePanel } from "../panel.js";
import { reconcile } from "../retention.js";
import { SCAN_STATE_KEY, scan } from "../scan.js";
import { catalogDir, catalogExists, openStore } from "../store.js";
import { world, type World } from "./helpers.js";

// The panel takes its projects from the config; never the one of whoever runs the tests.
vi.mock("@squadrant/shared", async (original) => ({ ...(await original<object>()), loadConfig: () => ({ projects: { alpha: {} } }) }));

let w: World;
beforeEach(() => { w = world(); pass = async () => { reconcile(w.ctx); }; });
afterEach(() => { w.dispose(); });

const filed = () => w.ctx.store.list().map((i) => i.location);
/** Stands in for the host's child process. */
let pass: () => Promise<void> = async () => { reconcile(w.ctx); };
const panel = createWorkspacePanel(() => pass());
const check = () => panel.act!("check", {});

describe("Refresh checks the disk", () => {
  it("files what was written since the last pass, and says when it looked", async () => {
    scan(w.ctx);
    const today = w.put("alpha/artifacts/specs/today.md");
    expect(await check()).toEqual({ ok: true, message: "Checked" });
    expect(filed()).toEqual([today]);
    expect(JSON.parse(w.ctx.store.getState(SCAN_STATE_KEY)!)).toMatchObject({ created: 1 });
  });

  it("leaves the disk check to the host, so this process goes on serving while it runs", async () => {
    let done = () => {};
    pass = () => new Promise<void>((r) => { done = r; });
    w.put("alpha/artifacts/specs/today.md");
    const answer = check();
    expect(filed()).toEqual([]); // nothing was scanned here
    done();
    expect(await answer).toEqual({ ok: true, message: "Checked" });
  });

  it("says when the catalog is busy, and what else went wrong", async () => {
    pass = async () => { throw new Error("database is locked"); };
    expect(await check()).toEqual({ ok: false, message: "The catalog is busy with another change. Try again in a moment." });
    pass = async () => { throw new Error("kinds.yaml: bad"); };
    expect(await check()).toEqual({ ok: false, message: "Could not check: kinds.yaml: bad" });
  });

  it("starts no catalog", async () => {
    w.ctx.store.close();
    fs.rmSync(catalogDir(), { recursive: true });
    expect(await check()).toMatchObject({ ok: false, message: expect.stringContaining("No catalog yet") });
    expect(catalogExists()).toBe(false);
    w.ctx.store = openStore(":memory:");
  });
});

/** The part of the page's script that checks and reloads, with a page made of plain objects. */
function page(o: { age?: number; drawer?: boolean; answer?: object } = {}) {
  const classes = (...on: string[]) => { const s = new Set(on); return { contains: (c: string) => s.has(c), delete: (c: string) => s.delete(c) }; };
  const button = { disabled: false, textContent: "Refresh" };
  const drawer = { classList: classes(...(o.drawer ? ["open"] : [])) };
  const said: string[] = [], asked: string[] = [], timers: (() => void)[] = [];
  let changed = () => {}, reloads = 0;
  const names = {
    D: { catalog: true, lastScan: { at: new Date(Date.now() - (o.age ?? 0)).toISOString() } },
    st: { dd: false }, dlg: null, held: false, own: false, dropHint: { hidden: true },
    document: { hidden: false, activeElement: null, body: {}, addEventListener() {}, removeEventListener() {} },
    $: (s: string) => (s === "#drawer" ? drawer : s === "#refresh" ? button : { classList: classes() }),
    fetch: async (_url: string, req: { body: string }) => { asked.push(JSON.parse(req.body).action); return { json: async () => o.answer ?? { ok: true, message: "Checked" } }; },
    MutationObserver: class { constructor(fn: () => void) { changed = fn; } observe() {} disconnect() {} },
    setTimeout: (fn: () => void) => timers.push(fn), clearTimeout() {},
    toast: (t: string) => said.push(t),
    reload: () => { reloads++; },
  };
  const from = ACTIONS_SCRIPT.indexOf("/* ---------- keeping itself current"), to = ACTIONS_SCRIPT.indexOf("/* ---------- wiring");
  const post = ACTIONS_SCRIPT.slice(ACTIONS_SCRIPT.indexOf("async function post"), ACTIONS_SCRIPT.indexOf("async function call"));
  const fns = vm.runInNewContext(post + ACTIONS_SCRIPT.slice(from, to) + ";({check,keepCurrent})", names) as { check(asked: boolean): Promise<void>; keepCurrent(): void };
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    ...fns, asked, said, button, reloads: () => reloads, settle,
    /** The drawer closes: the page hears of it, and the delay it asks for passes. */
    close() { drawer.classList.delete("open"); changed(); for (const t of timers.splice(0)) t(); },
  };
}

describe("the page keeps itself current", () => {
  it("checks by itself only when the last check is older than 5 minutes", async () => {
    const fresh = page({ age: 4 * 60_000 }), old = page({ age: 6 * 60_000 });
    fresh.keepCurrent();
    old.keepCurrent();
    await old.settle();
    expect(fresh.asked).toEqual([]);
    expect(old.asked).toEqual(["check"]);
    expect(old.reloads()).toBe(1);
  });

  it("reloads nothing while the drawer is open, and does once it is closed", async () => {
    const p = page({ drawer: true });
    await p.check(true);
    expect(p.reloads()).toBe(0);
    p.close();
    expect(p.reloads()).toBe(1);
  });

  it("a failure is said when Refresh asked for it, and not when the page did by itself", async () => {
    const answer = { ok: false, message: "The catalog is busy with another change. Try again in a moment." };
    const asked = page({ answer }), alone = page({ answer });
    await asked.check(true);
    await alone.check(false);
    expect(asked.said).toEqual([answer.message]);
    expect(alone.said).toEqual([]);
    expect([asked.reloads(), alone.reloads()]).toEqual([0, 0]);
    expect(asked.button).toEqual({ disabled: false, textContent: "Refresh" });
  });
});

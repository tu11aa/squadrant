// #t71: the whole dashboard loads again when a newer build serves it, on any tab, never over typed text.
import { describe, expect, it } from "vitest";
import { SHELL_JS } from "../shell.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function shell(saved: Record<string, string> = {}) {
  const el = (x: object = {}): Any => ({ hidden: false, classList: { add() {}, remove() {}, toggle() {} }, querySelector: () => null, addEventListener() {}, removeAttribute() {}, click() {}, getAttribute: () => null, ...x });
  const frame = el({ hidden: true, contentWindow: {} });
  const els: Record<string, Any> = { home: el(), sys: el({ hidden: true }), frame, "sys-menu": el({ hidden: true }), newer: el({ hidden: true }), "sys-name": el() };
  const clicks: ((e: Any) => void)[] = [];
  const document = {
    getElementById: (id: string) => els[id], documentElement: el(), querySelectorAll: () => [],
    querySelector: (s: string) => (s.includes("#content [data-tab].on") ? el({ getAttribute: () => "logs" }) : el()),
    addEventListener: (_: string, f: (e: Any) => void) => clicks.push(f),
  };
  let reloads = 0;
  const window: Any = {};
  const sessionStorage = { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => { saved[k] = v; }, removeItem: (k: string) => { delete saved[k]; } };
  new Function("window", "document", "location", "localStorage", "sessionStorage", `${SHELL_JS}`)(window, document, { reload: () => { reloads++; } }, { getItem: () => null }, sessionStorage);
  window.sqBack("old");
  const go = (target: string) => clicks[0]({ target: { closest: (s: string) => (s === "[data-go]" ? { getAttribute: (a: string) => (a === "data-go" ? target : null) } : null) } });
  return { window, frame, els, go, saved, reloads: () => reloads };
}

describe("an open dashboard after an update", () => {
  it("stays while the same build serves it", () => {
    const s = shell();
    s.window.sqBuild("old");
    expect(s.reloads()).toBe(0);
    expect(s.els.newer.hidden).toBe(true);
  });

  it.each([["home", "home"], ["panel:patrol", "panel:patrol"], ["system:logs", "system:logs"]])("loads the newer build on %s and keeps the tab", (target, kept) => {
    const s = shell();
    s.go(target);
    s.window.sqBuild("new");
    expect(s.reloads()).toBe(1);
    expect(s.saved["sq-tab"]).toBe(kept);
  });

  it("waits while the open panel holds something, says so, and loads once it is free", () => {
    const s = shell();
    s.go("panel:workspace");
    let held = true;
    s.frame.contentWindow.sqHeld = () => held;
    s.window.sqBuild("new");
    expect(s.reloads()).toBe(0);
    expect(s.els.newer.hidden).toBe(false);
    held = false;
    s.window.sqBuild("new");
    expect(s.reloads()).toBe(1);
  });

  it("has the open panel keep its view just before the reload", () => {
    const s = shell();
    s.go("panel:workspace");
    let kept = 0;
    s.frame.contentWindow.sqKeep = () => { kept++; };
    s.window.sqBuild("new");
    expect([kept, s.reloads()]).toEqual([1, 1]);
  });

  it("waits for a System view that holds something", () => {
    const s = shell();
    s.window.sqSysHeld = () => true;
    s.window.sqBuild("new");
    expect(s.reloads()).toBe(0);
  });

  it("comes back to the tab it was on", () => {
    const s = shell({ "sq-tab": "panel:patrol" });
    expect(s.frame.hidden).toBe(false);
    expect(s.frame.src).toContain("/panel/patrol/");
    expect(s.saved["sq-tab"]).toBeUndefined();
  });
});

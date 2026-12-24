// The drawer's left edge, shared by the Planner and Documents pages. The script is the pages' own text, run here.
import { describe, expect, it } from "vitest";
import { DRAWER_RESIZE_SCRIPT } from "../drawer-resize.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function page(stored?: string, width = 1200) {
  const on: Record<string, (e: Any) => void> = {};
  const css = new Map<string, string>(), store = new Map<string, string>(stored ? [["sq-drawer-width", stored]] : []), classes = new Set<string>(), attrs: Record<string, string> = {};
  const edge = { closest: () => edge, parentNode: { getBoundingClientRect: () => ({ right: width, width: 480 }) }, setAttribute: (k: string, v: unknown) => { attrs[k] = String(v); } };
  const document = {
    documentElement: { clientWidth: width, style: { setProperty: (k: string, v: string) => css.set(k, v), removeProperty: (k: string) => css.delete(k) }, classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } },
    addEventListener: (k: string, f: (e: Any) => void) => { on[k] = f; },
  };
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: unknown) => store.set(k, String(v)), removeItem: (k: string) => store.delete(k) };
  const P = new Function("document", "localStorage", `${DRAWER_RESIZE_SCRIPT}; return {drawerClamp,drawerEdge};`)(document, localStorage) as Any;
  const ev = (o: object = {}) => ({ target: edge, button: 0, buttons: 1, prevented: false, preventDefault() { this.prevented = true; }, ...o });
  const fire = (k: string, o?: object) => { const e = ev(o); on[k]?.(e); return e; };
  return { P, fire, css, store, classes, attrs };
}

describe("the width of a drawer", () => {
  it("is at least 360 and leaves a strip of the board", () => {
    const { P } = page();
    expect([P.drawerClamp(100, 1200), P.drawerClamp(600.4, 1200), P.drawerClamp(5000, 1200)]).toEqual([360, 600, 1120]);
  });

  it("is dragged by the edge, remembered, and set back by a double click", () => {
    const p = page();
    expect(p.fire("mousedown").prevented).toBe(true); // no text gets selected
    p.fire("pointerdown");
    p.fire("pointermove", { clientX: 500 });
    expect(p.css.get("--drawer-w")).toBe("700px");
    expect(p.attrs["aria-valuenow"]).toBe("700");
    p.fire("pointermove", { clientX: 1100 });
    expect(p.css.get("--drawer-w")).toBe("360px");
    p.fire("pointerup");
    expect(p.store.get("sq-drawer-width")).toBe("360");
    expect(p.classes.size).toBe(0);
    p.fire("pointermove", { clientX: 200 }); // let go: nothing moves
    expect(p.css.get("--drawer-w")).toBe("360px");
    p.fire("dblclick");
    expect([p.css.size, p.store.size]).toEqual([0, 0]);
  });

  it("ends a drag whose button was let go outside the window", () => {
    const p = page();
    p.fire("pointerdown");
    p.fire("pointermove", { clientX: 500, buttons: 0 });
    expect([p.css.size, p.classes.size]).toEqual([0, 0]);
  });

  it("follows the arrow keys from the width on the screen", () => {
    const p = page();
    expect(p.fire("keydown", { key: "ArrowLeft" }).prevented).toBe(true);
    expect(p.css.get("--drawer-w")).toBe("520px");
    p.fire("keydown", { key: "ArrowRight" });
    p.fire("keydown", { key: "ArrowRight" });
    expect(p.fire("keydown", { key: "Tab" }).prevented).toBe(false);
  });

  it("comes back after a reload, and the edge says its values", () => {
    const p = page("700");
    expect(p.css.get("--drawer-w")).toBe("700px");
    expect(p.P.drawerEdge(480)).toMatch(/role="separator".*aria-valuemin="360" aria-valuemax="1120" aria-valuenow="700"/);
    expect(page().P.drawerEdge(460)).toMatch(/aria-valuenow="460"/);
  });
});

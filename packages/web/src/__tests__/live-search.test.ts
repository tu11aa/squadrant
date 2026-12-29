// #t78: each tick replaces #content, the System > Live search box included.
import { describe, expect, it } from "vitest";
import { renderHtml } from "../web-render.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function page() {
  const html = renderHtml({
    generatedAt: 1,
    daemon: "unreachable",
    external: { cmux: { state: "alive" }, agentClis: [], vaults: { hub: { path: "/h", state: "alive" }, spokes: [] }, config: { parseable: { state: "alive" }, projectPaths: [], sessions: { state: "alive" } } },
  });
  // The client script alone: the shell's, in the same tag, is left out.
  const js = html.slice(html.indexOf("let generatedAt="), html.indexOf("window.sqBack("));
  const listeners: Record<string, (e: Any) => void> = {};
  const document: Any = {
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: (s: string) => (s === "[data-live-search]" ? box : null),
    addEventListener: (type: string, f: (e: Any) => void) => { listeners[type] = f; },
  };
  const newBox = () => {
    const b: Any = {
      value: "", selectionStart: 0, selectionEnd: 0,
      closest: () => b,
      focus: () => { document.activeElement = b; },
      setSelectionRange: (from: number, to: number) => { b.selectionStart = from; b.selectionEnd = to; },
    };
    return b;
  };
  let box = newBox();
  const content = { set innerHTML(_: string) { box = newBox(); document.activeElement = null; } };
  document.getElementById = (id: string) => (id === "content" ? content : id === "squadrant-metrics" ? null : {});
  const sources: Any[] = [];
  function EventSource(this: Any) { sources.push(this); }
  const window: Any = { sqBuild() {}, sqTick() {} };
  new Function("window", "document", "EventSource", "setInterval", js)(window, document, EventSource, () => 0);
  return {
    window, document,
    box: () => box,
    type(text: string) { box.focus(); box.value = text; box.setSelectionRange(2, 3); listeners.input!({ target: box }); },
    tick: () => sources[0].onmessage({ data: JSON.stringify({ contentHtml: "", generatedAt: 2, build: "old" }) }),
  };
}

describe("the Live search box across a tick", () => {
  it("keeps the text, the focus and the cursor", () => {
    const p = page();
    p.type("squad");
    p.tick();
    expect(p.box().value).toBe("squad");
    expect(p.document.activeElement).toBe(p.box());
    expect([p.box().selectionStart, p.box().selectionEnd]).toEqual([2, 3]);
    expect(p.window.sqSysHeld()).toBe(true);
  });

  it("does not take the focus when the box did not have it", () => {
    const p = page();
    p.type("squad");
    p.document.activeElement = null;
    p.tick();
    expect(p.box().value).toBe("squad");
    expect(p.document.activeElement).toBeNull();
  });
});

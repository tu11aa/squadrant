import { describe, expect, it } from "vitest";
import { TabOutbox, typedText, type TypedLine } from "../tab-outbox.js";

const say = (text: string): TypedLine => ({ op: "say", taskId: "t1", text });

function setup() {
  const box = new TabOutbox();
  const wire: string[] = [];
  const write = (l: TypedLine) => wire.push(`${l.n}:${typedText(l)}`);
  return { box, wire, write, left: () => box.unsent().map(typedText) };
}

describe("TabOutbox", () => {
  it("sends a line at once and keeps it until its receipt", () => {
    const { box, wire, write, left } = setup();
    box.connected(write, true);
    expect(box.add(say("a"))).toBe(true);
    expect(box.add(say("b"))).toBe(true);
    expect(wire).toEqual(["1:a", "2:b"]);
    expect(typedText(box.confirmed(1)!)).toBe("a");
    expect(box.confirmed(1)).toBeUndefined();
    expect(left()).toEqual(["b"]);
  });

  it("sends what waited, and what was never confirmed, in the order it was typed", () => {
    const { box, wire, write } = setup();
    box.connected(write, true);
    box.add(say("a"));
    box.add(say("b"));
    box.confirmed(1);
    box.disconnected();
    expect(box.add(say("c"))).toBe(false);
    wire.length = 0;
    box.connected(write, true);
    expect(wire).toEqual(["2:b", "3:c"]);
  });

  it("keeps a line for an older daemon only while there is no connection", () => {
    const { box, wire, write, left } = setup();
    expect(box.add(say("early"))).toBe(false);
    box.connected(write, false);
    box.add(say("now"));
    expect(wire).toEqual(["1:early", "2:now"]);
    expect(left()).toEqual([]);
    box.disconnected();
    box.connected(write, false);
    expect(wire).toHaveLength(2);
  });

  it("sends nothing again, and keeps lines as before, when the daemon says once more that it is attached", () => {
    const { box, wire, write, left } = setup();
    box.connected(write, true);
    box.add(say("a"));
    box.connected(write, false);
    box.add(say("b"));
    expect(wire).toEqual(["1:a", "2:b"]);
    expect(left()).toEqual(["a", "b"]);
  });

  it("keeps an answer with the text that was typed", () => {
    const { box, left } = setup();
    box.add({ op: "answer", taskId: "t1", requestId: 3, payload: { text: "approve", decision: "approve" } });
    expect(left()).toEqual(["approve"]);
  });
});

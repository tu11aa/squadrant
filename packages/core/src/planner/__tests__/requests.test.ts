import { describe, expect, it, vi } from "vitest";
import { plannerRequest } from "../requests.js";
import type { Planner } from "../runtime.js";

const spy = () => new Proxy({}, { get: (_t, k) => vi.fn(() => { throw new Error(`reached ${String(k)}`); }) }) as unknown as Planner;
const ask = (m: Record<string, unknown>) => () => plannerRequest({ planner: spy() }, m);

describe("planner requests", () => {
  it.each([
    [{ kind: "planner-do" }, /'project'/], [{ kind: "planner-do", project: 5 }, /'project'/],
    [{ kind: "planner-board", projects: "x" }, /list of names/], [{ kind: "planner-board", projects: [1] }, /list of names/],
    [{ kind: "planner-events", project: "a", since: "x" }, /'since' must be a number/], [{ kind: "planner-log", project: "a", day: "soon" }, /not a day/],
    [{ kind: "planner-brief", project: "a" }, /'task'/], [{ kind: "planner-holder", project: "a", task: "t1" }, /role/],
    [{ kind: "planner-holder", project: "a", task: "t1", holder: { role: "crew", name: { x: 1 } } }, /'name'/],
    [{ kind: "planner-crew-starting", project: "a", title: "x" }, /'text'/], [{ kind: "planner-captain-sent", project: "a" }, /'crewTaskId'/],
    [{ kind: "planner-prompted" }, /'project'/], [{ kind: "planner-nothing" }, /unknown request/],
  ])("refuses %j before it reaches the records", (m, why) => { expect(ask(m as never)).toThrow(why); });

  it("lets a well-formed one through", () => {
    expect(ask({ kind: "planner-do", project: "a", action: {} })).toThrow("reached door");
  });
});

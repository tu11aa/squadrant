// t94: `squadrant task stack` with a played gh. The real one was tried in the live check.
import { describe, expect, it } from "vitest";
import type { PlannerCard } from "@squadrant/shared";
import { taskStack } from "../task-stack.js";

const url = (n: number, repo = "o/r") => `https://github.com/${repo}/pull/${n}`;
function setup(o: { stacks?: Record<string, string>; lower?: object; upper?: object; link?: { code: number; out: string }; pr?: string } = {}) {
  const calls: string[] = [], stacks = { ...o.stacks };
  const cards = [
    { id: "t1", title: "One", project: "alpha", pr: { url: url(41), state: "open" }, ...o.lower }, { id: "t2", title: "Two", project: "alpha", stack: { on: "t1", branch: "crew/t1" }, ...o.upper },
  ] as unknown as PlannerCard[];
  const gh = async (...a: string[]) => {
    calls.push(a.join(" "));
    if (a[0] === "api") return { code: 0, out: stacks[/pulls\/(\d+)/.exec(a[1])![1]] ?? "" };
    if (!o.link?.code) for (const u of a.filter((x) => x.startsWith("https"))) stacks[/\d+$/.exec(u)![0]] = "7";
    return o.link ?? { code: 0, out: "linked" };
  };
  const env = { SQUADRANT_PROJECT: "alpha", SQUADRANT_TASK: "t2", SQUADRANT_TRUNK: "develop", SQUADRANT_PR: o.pr ?? url(42) };
  return { calls, links: () => calls.filter((c) => c.startsWith("stack")), run: (more: object = {}) => taskStack({ env: { ...env, ...more }, cards: async () => cards, gh }) };
}

describe("squadrant task stack", () => {
  it("puts two pull requests in a new stack on the base, by their addresses, and marks nothing ready", async () => {
    const x = setup();
    expect(await x.run()).toEqual({ code: 0, out: '#42 is in stack 7, on #41 of t1 "One". The stack goes into develop.' });
    expect(x.links()).toEqual([`stack link --base develop ${url(41)} ${url(42)}`]);
  });
  it("adds to a stack that is there by its number", async () => {
    const x = setup({ stacks: { 41: "7" } });
    expect((await x.run()).code).toBe(0);
    expect(x.links()).toEqual([`stack link 7 ${url(42)}`]);
  });
  it("does nothing when it is there already, or when the card stands on the base", async () => {
    const a = setup({ stacks: { 41: "7", 42: "7" } });
    expect(await a.run()).toEqual({ code: 0, out: "#42 is in stack 7 already, with #41 of t1." });
    expect(a.links()).toEqual([]);
    for (const o of [{ upper: { stack: undefined } }, { lower: { pr: { url: url(41), state: "merged" } } }, { upper: { stack: { on: "t1", branch: "x", squash: "abc" } } }]) {
      const x = setup(o); expect((await x.run())).toMatchObject({ code: 0, out: expect.stringContaining("goes into develop alone") }); expect(x.calls).toEqual([]);
    }
  });
  it("says what is missing", async () => {
    expect(await setup({ lower: { pr: undefined } }).run()).toMatchObject({ code: 1, out: expect.stringContaining("say done on t1 first") });
    expect(await setup({ lower: { pr: { url: url(41), state: "closed" } } }).run()).toMatchObject({ code: 1, out: expect.stringContaining("closed and not merged") });
    expect(await setup({ pr: "" }).run()).toMatchObject({ code: 1, out: expect.stringContaining("t2 has no open pull request yet") });
    expect(await setup({ pr: url(42, "o/other") }).run()).toMatchObject({ code: 1, out: expect.stringContaining("a stack is in one repository") });
    expect(await setup().run({ SQUADRANT_TRUNK: "" })).toMatchObject({ code: 1, out: expect.stringContaining("a step under 'pre-done:'") });
    expect(await setup({ link: { code: 1, out: 'unknown command "stack" for "gh"' } }).run()).toMatchObject({ code: 1, out: expect.stringContaining("gh extension install github/gh-stack") });
    expect(await setup({ link: { code: 5, out: "would remove #5" } }).run()).toMatchObject({ code: 1, out: "#42 could not be put on #41: would remove #5" });
  });
});

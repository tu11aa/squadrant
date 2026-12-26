import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { attached } from "../task.js";

describe("squadrant task attach <id> <what> (t37)", () => {
  it("finds out whether it is a web address, a card or a path", () => {
    expect(attached("https://github.com/a/b/pull/1")).toEqual({ url: "https://github.com/a/b/pull/1" });
    expect(attached("t34")).toEqual({ card: "t34" });
    expect(attached("./t34")).toEqual({ path: resolve("t34") });
    expect(attached("notes/plan.md")).toEqual({ path: resolve("notes/plan.md") });
  });
});

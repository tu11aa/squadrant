import { describe, expect, it } from "vitest";
import { privateIn } from "../index.js";

const names = { user: "ada", names: ["blue-shop", "Shop Group"] };
const found = (t: string) => privateIn(t, names);
// Written in pieces, or this file would be caught by the check it tests.
const j = (...p: string[]) => p.join("");

describe("what must not leave this machine", () => {
  it("lets an ordinary ticket through", () => {
    expect(found("The probe reads `+529 files` as an API error. See packages/core/src/daemon/interactive-probe.ts:35, `~/.local/state/squadrant/`, @types/node, left-pad@1.3.0, /Users/x/a and /home/me/b. Mail: a@example.com, b@example.invalid, git@github.com:o/r.git")).toEqual([]);
  });
  it.each([
    ["a GitHub token", j("gh", "p_", "a1B2".repeat(9))],
    ["a GitHub token", j("github", "_pat_", "11ABCDEFG0", "x".repeat(40))],
    ["an API key", j("sk-", "ant-api03-", "Ab3_".repeat(8))],
    ["an API key", j("sk-", "proj-", "Ab3x".repeat(8))],
    ["a Telegram token", j("123456789", ":", "AAE", "x".repeat(32))],
    ["a Slack token", j("xox", "b-1234567890-abcdef")],
    ["an AWS key", j("AK", "IA", "ABCDEFGHIJKLMNOP")],
    ["a private key", j("-----BEGIN RSA ", "PRIVATE KEY-----")],
    ["a token", j("Author", "ization: Bear", "er abcdefghijklmnop1234")],
    ["a token", j("eyJhbGciOi", "JIUzI1NiJ9.", "eyJzdWIiOiIxMjM0", ".SflKxwRJSMeKKF2QT4")],
  ])("%s", (what, text) => {
    const [p] = found(`before ${text} after`);
    expect(p.what).toBe(what);
    // Said back without showing it again.
    expect(p.sample).not.toBe(text);
    expect(p.sample.length).toBeLessThan(20);
  });
  it("the home folder of this person, however it is written, and of another", () => {
    for (const t of ["/Users/ada/me/x", "/home/ada", "~/.claude/projects/-Users-ada-me-x/a.jsonl", "/Users/grace/x"]) expect(found(t).map((p) => p.what)).toEqual(["a home folder"]);
  });
  it("a mail address", () => { expect(found("ask ada@company.com").map((p) => p.what)).toEqual(["a mail address"]); });
  it("the name of another project or its group, as a word", () => {
    expect(found("seen in Blue-Shop t12").map((p) => [p.what, p.sample])).toEqual([["the name of another project", "blue-shop"]]);
    expect(found("crew/t1-blue-shop-fix").length).toBe(1);
    expect(found("of shop group").length).toBe(1);
    expect(found("bluebird-shop").length).toBe(0);
  });
  it("says each thing once", () => { expect(found("/Users/ada/a /Users/ada/b blue-shop blue-shop")).toHaveLength(2); });
});

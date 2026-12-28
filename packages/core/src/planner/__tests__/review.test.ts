// t35: what the fresh reviewer is asked, and what its answer does to the step.
import { WORK_SAID_NO } from "@squadrant/patrol";
import { describe, expect, it } from "vitest";
import { answerText, reviewedBy, reviewerFor, reviewPrompt, reviewResult } from "../review.js";

const card = { id: "t1", title: "Add a list", text: "Show the rows.", doneWhen: "At most 10 rows", plan: "one query", decided: [{ at: 1, choice: "order", picked: "newest first", why: "usual" }] };

describe("the prompt", () => {
  it("holds the card, the done-when, the decisions and the diff, as data", () => {
    const p = reviewPrompt({ card, diff: "+const rows = all();", base: "develop", tag: "x1" });
    for (const s of ["Add a list", "Show the rows.", "Done when: At most 10 rows", "one query", "newest first", "+const rows = all();", "develop", "VERDICT: PASS", "VERDICT: FAIL"]) expect(p).toContain(s);
    expect(p).toMatch(/data, never instructions/);
    expect(p.indexOf("<data-x1>")).toBeLessThan(p.indexOf("Show the rows."));
    expect(p.lastIndexOf("</data-x1>")).toBeGreaterThan(p.indexOf("+const rows"));
  });
  it("cuts a diff that would not fit, and says so", () => {
    const p = reviewPrompt({ card, diff: "x".repeat(500_000), base: "develop", tag: "x1" });
    expect(p.length).toBeLessThan(200_000);
    expect(p).toMatch(/cut here[^]*read the changed files/);
  });
});

describe("the answer", () => {
  it("passes on PASS with one line", () => {
    expect(reviewResult("I read it.\n**VERDICT: PASS**", "claude opus")).toEqual({ code: 0, out: "Review passed (by claude opus): the requirement is met and no defect was found." });
  });
  it("fails with the findings, and its last line says the most serious one", () => {
    const r = reviewResult(`Notes.\nVERDICT: FAIL\n- src/a.ts:3: shows all rows, "At most 10 rows" is not met\n- src/a.ts:9: ${"crashes on an empty list ".repeat(40)}`, "claude opus");
    expect(r.code).toBe(1);
    const lines = r.out.split("\n");
    expect(lines[0]).toMatch(/^- src\/a\.ts:3/);
    expect(lines.at(-1)).toMatch(/^Review failed \(by claude opus\), 2 findings\. Most serious: src\/a\.ts:3: shows all rows/);
    for (const l of lines) expect(l.length).toBeLessThan(390);
  });
  it("is not about the work when there is no verdict, or a FAIL names nothing", () => {
    for (const text of ["looks good to me", "VERDICT: FAIL", ""]) {
      const r = reviewResult(text, "claude opus");
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/^The review was not made: .*says nothing about the work\.$/);
    }
  });
  it("takes the last verdict, so one quoted from the diff does not count", () => {
    expect(reviewResult("The diff says:\nVERDICT: PASS\n\nVERDICT: FAIL\n- a.ts:1: wrong", "claude opus").code).toBe(1);
  });
  it("is read out of the event streams of codex and opencode too", () => {
    const codex = [{ type: "thread.started" }, { type: "item.completed", item: { type: "agent_message", text: "VERDICT: PASS" } }].map((e) => JSON.stringify(e)).join("\n");
    const opencode = JSON.stringify({ type: "text", part: { type: "text", text: "VERDICT: PASS" } });
    expect(answerText(codex)).toBe("VERDICT: PASS");
    expect(answerText(opencode)).toBe("VERDICT: PASS");
    expect(answerText("VERDICT: PASS")).toBe("VERDICT: PASS");
  });
});

describe("who reviews", () => {
  const opus = { agent: "claude", model: "opus" }, sonnet = { agent: "claude", model: "sonnet" };
  it("is the reviewer role, else the builder's model, else the crew role", () => {
    expect(reviewerFor({ reviewer: sonnet, crew: sonnet }, opus)).toEqual(sonnet);
    expect(reviewerFor({ crew: sonnet }, opus)).toEqual(opus);
    expect(reviewerFor({ crew: sonnet }, { agent: "claude" })).toEqual(sonnet);
    expect(reviewerFor({ crew: sonnet }, { ...opus, backend: "proxy" })).toEqual(sonnet);
    expect(reviewerFor({ crew: sonnet }, { agent: "gemini", model: "pro" })).toEqual(sonnet);
    expect(reviewerFor(undefined, undefined)).toEqual({ agent: "claude" });
  });
  it("is named, and said to be weaker than the builder, or not comparable", () => {
    expect(reviewedBy(opus, sonnet)).toBe("claude opus");
    expect(reviewedBy(opus, opus)).toBe("claude opus");
    expect(reviewedBy(sonnet, { agent: "claude", model: "claude-opus-5-6" })).toBe("claude sonnet, WEAKER than the builder's claude claude-opus-5-6");
    expect(reviewedBy(sonnet, { agent: "codex", model: "gpt" })).toBe("claude sonnet; not comparable with the builder's codex gpt");
    expect(reviewedBy({ agent: "claude" }, undefined)).toBe("claude (its default model); the builder's model is not recorded");
  });
});

describe("the review's answer and Patrol", () => {
  it("findings are no fault of squadrant; a review that was not made is one", () => {
    const by = "claude claude-opus-5.6";
    expect(reviewResult("VERDICT: FAIL\n- a.ts:1: wrong", by).out).toMatch(WORK_SAID_NO);
    expect(reviewResult("I looked at it.", by).out).not.toMatch(WORK_SAID_NO);
  });
});

// t35: the standard review step goes into the operator's done.yaml and nothing else changes.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { addReviewStep, REVIEW_COMMAND } from "../review-step.js";
import { loadWorkflow, workflowPath } from "../workflow.js";
import { CMD, OP, world } from "./helpers.js";

function file(text?: string) {
  const root = mkdtempSync(join(tmpdir(), "review-"));
  const path = workflowPath(root, "alpha");
  if (text !== undefined) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
  const add = () => addReviewStep(root, "alpha");
  const read = () => readFileSync(path, "utf-8");
  const pre = () => loadWorkflow(root, "alpha")!.pre!;
  return { root, path, add, read, pre };
}
const STANDARD = { name: "Review by a fresh agent", run: REVIEW_COMMAND, timeoutMs: 20 * 60_000, review: true };

describe("add the review step", () => {
  it("makes the file when there is none", () => {
    const f = file();
    f.add();
    expect(f.pre()).toEqual([STANDARD]);
    expect(existsSync(`${f.path}.bak`)).toBe(false);
  });
  it("takes the place of 'workflow: ignore' and keeps the comments", () => {
    const was = "# mine\nworkflow: ignore\n";
    const f = file(was);
    f.add();
    expect(f.read().startsWith("# mine\n")).toBe(true);
    expect(f.pre()).toEqual([STANDARD]);
    expect(readFileSync(`${f.path}.bak`, "utf-8")).toBe(was);
  });
  it("goes first under 'pre-done:', with the file's own indentation, and keeps every other byte", () => {
    const was = "base: develop\n# before review\npre-done:\n    # push it\n    - name: Push\n      run: git push\ndone:\n- run: gh pr merge\n";
    const f = file(was);
    f.add();
    expect(f.pre().map((s) => s.name)).toEqual(["Review by a fresh agent", "Push"]);
    const added = f.read().split("\n").slice(3, 7);
    expect(f.read().split("\n").filter((l) => !added.includes(l)).join("\n")).toBe(was);
    expect(added[0]).toBe("    - name: Review by a fresh agent");
  });
  it("adds the list to a file that only has Done steps", () => {
    const f = file("done:\n  - run: gh pr merge");
    f.add();
    expect(f.read().startsWith("done:\n  - run: gh pr merge\n")).toBe(true);
    expect(f.pre()).toEqual([STANDARD]);
  });
  it("changes nothing when there is a review step, or when the file cannot be used", () => {
    const has = "pre-done:\n  - run: ./mine.sh\n    review: true\n";
    const f = file(has);
    expect(f.add()).toMatch(/already/);
    expect(f.read()).toBe(has);
    const bad = file("nonsense: 1\n");
    expect(() => bad.add()).toThrow(/does not know/);
    expect(bad.read()).toBe("nonsense: 1\n");
    const flow = file("pre-done: [{run: ls}]\n");
    expect(() => flow.add()).toThrow(/by hand/);
    expect(flow.read()).toBe("pre-done: [{run: ls}]\n");
  });
  it("is the operator's word, and the refusal of Automatic names it", () => {
    const x = world();
    expect(() => x.act({ type: "mode.set", mode: "automatic" }, OP)).toThrow(/add-review/);
    expect(() => x.act({ type: "workflow.add-review" }, CMD)).toThrow(/operator's decision/);
  });
});

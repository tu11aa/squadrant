// t35: `squadrant task review` on a small repo, with an agent that is a script.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerCard } from "@squadrant/shared";
import { planReview, taskReview } from "../task-review.js";

function setup(script: string) {
  const dir = mkdtempSync(join(tmpdir(), "review-cli-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8" }).trim();
  git("init", "-q", "-b", "develop"); git("commit", "-q", "--allow-empty", "-m", "init"); git("checkout", "-qb", "work");
  writeFileSync(join(dir, "rows.js"), "export const rows = (all) => all;\n"); git("add", "rows.js"); git("commit", "-qm", "rows");
  const bin = mkdtempSync(join(tmpdir(), "review-bin-"));
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, "claude"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}`, OUT: bin, SQUADRANT_PROJECT: "alpha", SQUADRANT_TASK: "t1", SQUADRANT_BASE: "develop", SQUADRANT_SHA: git("rev-parse", "HEAD") };
  const card = async () => ({ id: "t1", title: "Rows", text: "Show rows", doneWhen: "At most 10 rows", messages: [] }) as unknown as PlannerCard;
  const defaults = () => ({ roles: { crew: { agent: "claude", model: "sonnet" } } }) as never;
  const goal = async () => "Fewer rows";
  const deps = { env, cwd: dir, card, goal, defaults, crewStart: () => undefined };
  return { dir, bin, run: (o: object = {}) => taskReview({ ...deps, ...o }), plan: (o: object = {}) => planReview("alpha", "t1", { ...deps, ...o }) };
}
const answers = (text: string) => `printf '%s\\n' "$@" > "$OUT/args"; env > "$OUT/env"; printf '%s' '${JSON.stringify({ result: text })}'`;

describe("squadrant task review", () => {
  it("asks a read-only agent with the diff and the done-when, outside squadrant's own variables", async () => {
    const x = setup(answers("VERDICT: PASS"));
    expect(await x.run()).toMatchObject({ code: 0 });
    const args = readFileSync(join(x.bin, "args"), "utf-8");
    expect(args).toContain("--tools=Read,Grep,Glob");
    expect(args).toContain("Done when: At most 10 rows");
    expect(args).toContain("+export const rows");
    expect(readFileSync(join(x.bin, "env"), "utf-8")).not.toContain("SQUADRANT_TASK");
  });
  it("without a reviewer role uses the builder's model and names it", async () => {
    const x = setup(answers("VERDICT: PASS"));
    const card = async () => ({ id: "t1", title: "Rows", text: "Show rows", holder: { role: "crew", agent: "claude", crewTaskId: "c1" }, messages: [] });
    expect((await x.run({ card, crewStart: () => ({ model: "opus" }) })).out).toContain("Review passed (by claude opus)");
    expect(readFileSync(join(x.bin, "args"), "utf-8")).toContain("opus");
    const defaults = () => ({ roles: { reviewer: { agent: "claude", model: "haiku" } } });
    expect((await x.run({ card, defaults, crewStart: () => ({ model: "opus" }) })).out).toContain("by claude haiku, WEAKER than the builder's claude opus");
    // A crew with no record is not taken to run the role's model.
    expect((await x.run({ card })).out).toContain("claude sonnet; the builder's model is not recorded");
  });
  it("fails with the agent's findings", async () => {
    const r = await setup(answers("VERDICT: FAIL\n- rows.js:1: returns every row")).run();
    expect(r).toMatchObject({ code: 1 });
    expect(r.out).toContain("rows.js:1: returns every row");
  });
  it("says that it is not about the work when the agent fails or takes too long", async () => {
    expect((await setup("echo 'API Error: overloaded' >&2; exit 1").run()).out).toMatch(/not made: claude did not answer: .*overloaded.*nothing about the work/);
    expect((await setup("exec sleep 30").run({ timeoutMs: 200 })).out).toMatch(/not made: .*did not answer in/);
  });
});

describe("the review of a plan (t57)", () => {
  const planned = (path: string) => async () => ({ id: "t1", title: "Rows", text: "Show rows", doneWhen: "At most 10 rows", goalId: "g1", holder: { role: "captain", agent: "claude", cwd: "/" }, plan: { note: "one query", path, handoff: "start with the query", at: 5 }, planReview: { plan: 5, state: "running", at: 1, failed: 1, missed: 0, findings: ["no limit"] }, messages: [] }) as unknown as PlannerCard;
  it("asks the reviewer role, read-only, with the card, the goal, the plan's file and what was found before", async () => {
    const x = setup(answers("VERDICT: FAIL\n- the plan names no limit"));
    writeFileSync(join(x.dir, "plan.md"), "First the query, then the list.");
    const defaults = () => ({ roles: { captain: { agent: "claude", model: "opus" }, reviewer: { agent: "claude", model: "opus" } } });
    expect(await x.plan({ card: planned(join(x.dir, "plan.md")), defaults })).toEqual({ state: "failed", by: "claude opus", findings: ["the plan names no limit"] });
    const args = readFileSync(join(x.bin, "args"), "utf-8");
    for (const s of ["--tools=Read,Grep,Glob", "Fewer rows", "Done when: At most 10 rows", "one query", "First the query, then the list.", "start with the query", "- no limit"]) expect(args).toContain(s);
    expect(args).not.toContain("+export const rows");
  });
  it("fails loudly when the agent does, so that the plan is not accepted", async () => {
    await expect(setup("echo 'API Error: overloaded' >&2; exit 1").plan({ card: planned("/none") })).rejects.toThrow(/did not answer: .*overloaded/);
    await expect(setup(answers("VERDICT: PASS")).plan()).rejects.toThrow("no plan that waits");
  });
});

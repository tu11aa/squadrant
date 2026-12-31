// t35: `squadrant task review` on a small repo, with an agent that is a script.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RoundSaid } from "@squadrant/core";
import type { PlannerCard, PlannerFinding } from "@squadrant/shared";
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
  return { dir, bin, git, env, card, run: (o: object = {}) => taskReview({ ...deps, ...o }), plan: (o: object = {}) => planReview("alpha", "t1", { ...deps, ...o }) };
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

describe("a review remembers the one before (t65)", () => {
  /** An agent that keeps what every call was asked, one file a call. */
  const asked = (text: string) => `n=$(ls "$OUT" | grep -c '^ask-'); for a in "$@"; do case "$a" in *"You review finished work"*) printf '%s' "$a" > "$OUT/ask-$n-$$";; esac; done; printf '%s' '${JSON.stringify({ result: text })}'`;
  const asks = (x: ReturnType<typeof setup>) => readdirSync(x.bin).filter((f) => f.startsWith("ask-")).sort().map((f) => readFileSync(join(x.bin, f), "utf-8"));
  const kept = (out: string) => (JSON.parse(out.split("\n")[0]) as { taskReview: RoundSaid }).taskReview;
  /** What the daemon keeps of a review for the next one. */
  const mark = (x: ReturnType<typeof setup>, out: string) => { const k = kept(out); return { sha: x.git("rev-parse", "HEAD"), at: 1, card: k.card, notes: k.notes }; };
  const open = (more: Partial<PlannerFinding> = {}) => ({ rounds: { n: 1, loop: 1, findings: [{ id: "F1", level: "bug", where: "rows.js:1", what: "returns every row", round: 1, at: 1, tries: 1, state: "open", ...more }] } });
  const write = (x: ReturnType<typeof setup>, name: string, text: string) => { writeFileSync(join(x.dir, name), text); x.git("add", "-A"); x.git("commit", "-qm", name); return x.git("rev-parse", "HEAD"); };
  const card = (x: ReturnType<typeof setup>, lastReview: object | undefined, more: object = {}) => async () => ({ ...(await x.card()), ...more, lastReview }) as unknown as PlannerCard;
  const at = (x: ReturnType<typeof setup>, sha: string) => ({ ...x.env, SQUADRANT_SHA: sha });

  it("shows the next one only the files of this work that changed since, the findings and the notes", async () => {
    const x = setup(asked("NOTES:\n- rows.js gives the rows\nVERDICT: FAIL\n- rows.js:1: returns every row"));
    write(x, "other.js", "export const other = 1;\n");
    const first = await x.run({ env: at(x, x.git("rev-parse", "HEAD")) });
    const last = mark(x, first.out);
    expect(kept(first.out)).toMatchObject({ found: [{ level: "bug", where: "rows.js:1", what: "returns every row" }], notes: "- rows.js gives the rows" });
    expect(kept(first.out).since).toBeUndefined();
    // The base moves on and is merged in; the fix is one line.
    x.git("checkout", "-q", "develop"); write(x, "theirs.js", "export const theirs = 1;\n"); x.git("checkout", "-q", "work"); x.git("merge", "-q", "--no-edit", "develop");
    const sha = write(x, "rows.js", "export const rows = (all) => all.slice(0, 10);\n");
    expect(kept((await x.run({ env: at(x, sha), card: card(x, last, open()) })).out).since).toBe(last.sha);
    const [one, two] = asks(x);
    expect(one).toContain("+export const other");
    expect(two).toContain("+export const rows = (all) => all.slice(0, 10);");
    expect(two).toContain("- F1 [bug] rows.js:1: returns every row"); expect(two).toContain("- rows.js gives the rows");
    expect(two).not.toContain("export const other"); expect(two).not.toContain("theirs");
    expect(two).not.toMatch(/text of the card changed/);
  });
  it("says that the card's text changed, and which files are the base's again", async () => {
    const x = setup(asked("VERDICT: PASS"));
    write(x, "other.js", "export const other = 1;\n");
    const last = mark(x, (await x.run({ env: at(x, x.git("rev-parse", "HEAD")) })).out);
    x.git("rm", "-q", "other.js"); x.git("commit", "-qm", "gone");
    await x.run({ env: at(x, x.git("rev-parse", "HEAD")), card: card(x, last, { text: "Show rows and columns" }) });
    const two = asks(x)[1];
    expect(two).toMatch(/text of the card changed/); expect(two).toMatch(/other\.js/);
  });
  it("reads everything again when the reviewed commit is not in the branch any more, with the findings that are open (t86)", async () => {
    const x = setup(asked("VERDICT: PASS"));
    const last = { sha: x.git("rev-parse", "HEAD"), at: 1, card: "", findings: ["rows.js:1: old"], notes: "" };
    x.git("commit", "-q", "--amend", "-m", "rebased", "--date", "2020-01-01T00:00:00");
    for (const sha of [last.sha, "0".repeat(40)]) await x.run({ env: at(x, x.git("rev-parse", "HEAD")), card: card(x, { ...last, sha }) });
    expect(asks(x)).toHaveLength(2);
    for (const a of asks(x)) { expect(a).toContain("+export const rows"); expect(a).toContain("F1 [bug] rows.js:1: old"); expect(a).toMatch(/holds the whole work again/); }
  });
  it("reads all of a fix of Patrol's each time, with the findings that are open and the ones that are settled (t86)", async () => {
    const x = setup(asked("SAFE: yes\nEARLIER:\n- F1 fixed\nVERDICT: PASS"));
    const last = mark(x, (await x.run()).out);
    const r = await x.run({ card: card(x, last, { fault: { id: "f-1", attempt: 1 }, rounds: { n: 1, loop: 1, findings: [...open().rounds.findings, ...open({ id: "F2", state: "noted", level: "minor", what: "a name" }).rounds.findings, ...open({ id: "F3", state: "fixed", what: "gone" }).rounds.findings] } }) });
    expect(kept(r.out)).toMatchObject({ safe: true, earlier: [{ id: "F1", state: "fixed" }] });
    const two = asks(x)[1];
    for (const s of ["+export const rows", "F1 [bug]", "F2 (noted)", "F3 (fixed) rows.js:1: gone", "broken again by the new change is a new finding"]) expect(two).toContain(s);
  });
  it("asks nobody when the last review passed and nothing of this work changed", async () => {
    const x = setup(asked("NOTES:\n- n\nVERDICT: PASS"));
    const last = mark(x, (await x.run()).out);
    const r = await x.run({ card: card(x, last) });
    expect(r.code).toBe(0); expect(r.out).toMatch(/Review passed: nothing .* changed since/);
    expect(kept(r.out)).toMatchObject({ found: [], notes: "- n", same: true });
    expect(asks(x)).toHaveLength(1);
    // With a finding open, or another card text, it is looked at.
    await x.run({ card: card(x, last, open()) });
    await x.run({ card: card(x, last, { text: "other" }) });
    expect(asks(x)).toHaveLength(3);
  });
  it("gives a diff over the limit to several agents, and none of it is left out", async () => {
    const x = setup(asked("VERDICT: PASS"));
    for (const n of ["a", "b", "c"]) write(x, `${n}.txt`, `${n}${"x".repeat(100_000)}\n`);
    const r = await x.run({ env: at(x, x.git("rev-parse", "HEAD")) });
    expect(r.code).toBe(0);
    const all = asks(x);
    expect(all).toHaveLength(3);
    for (const s of ["+axxx", "+bxxx", "+cxxx", "+export const rows"]) expect(all.filter((a) => a.includes(s))).toHaveLength(1);
    expect(all.every((a) => /part \d of 3/.test(a))).toBe(true);
  });
  it("is not made, and ends the other agents, when one part fails", { timeout: 20_000 }, async () => {
    const x = setup(`for a in "$@"; do case "$a" in *"part 2 of 2"*) echo 'API Error: overloaded' >&2; exit 1;; esac; done; exec sleep 30`);
    for (const n of ["a", "b"]) write(x, `${n}.txt`, `${n}${"x".repeat(100_000)}\n`);
    const began = Date.now();
    const r = await x.run({ env: at(x, x.git("rev-parse", "HEAD")) });
    expect(r.out).toMatch(/^The review was not made: .*overloaded/);
    expect(Date.now() - began).toBeLessThan(10_000);
  });
  it("is not made for a diff that is far too large", { timeout: 20_000 }, async () => {
    const y = setup(asked("VERDICT: PASS"));
    for (let i = 0; i < 9; i++) write(y, `${i}.txt`, `${"x".repeat(100_000)}\n`);
    expect((await y.run({ env: at(y, y.git("rev-parse", "HEAD")) })).out).toMatch(/^The review was not made: .*too large.*9 parts/);
    expect(asks(y)).toHaveLength(0);
  });
});

describe("the second agent (t86)", () => {
  /** Answers the review with a blocker and a bug, and the question about the blockers with `second`. */
  const two = (second: string) => `for a in "$@"; do case "$a" in *"called the findings below blockers"*) printf '%s' "$a" > "$OUT/second"; ${second}; exit 0;; esac; done; printf '%s' '${JSON.stringify({ result: "VERDICT: FAIL\n- [blocker] rows.js:1: returns every row\n- [bug] rows.js:2: slow" })}'`;
  const says = (text: string) => `printf '%s' '${JSON.stringify({ result: text })}'`;
  const kept = (out: string) => (JSON.parse(out.split("\n")[0]) as { taskReview: RoundSaid }).taskReview;
  it("tries to disprove the blockers, and only those", async () => {
    const x = setup(two(says("- B1 wrong: the caller cuts it")));
    const r = await x.run();
    expect(kept(r.out).found.map((f) => f.second)).toEqual([{ verdict: "wrong", says: "the caller cuts it" }, undefined]);
    expect(r.code).toBe(1); // the bug is left
    const q = readFileSync(join(x.bin, "second"), "utf-8");
    expect(q).toContain("B1: rows.js:1: returns every row"); expect(q).not.toContain("rows.js:2");
  });
  it("without a usable answer the blockers stand", async () => {
    for (const s of ["echo 'API Error: overloaded' >&2; exit 1", says("I cannot tell")]) {
      const r = await setup(two(s)).run();
      expect(r.code).toBe(1); expect(kept(r.out).found[0]).toEqual({ level: "blocker", where: "rows.js:1", what: "returns every row" });
    }
  });
  it("is not asked when nothing is a blocker", async () => {
    const x = setup(two("exit 1").replace("[blocker]", "[minor]"));
    await x.run();
    expect(readdirSync(x.bin)).not.toContain("second");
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

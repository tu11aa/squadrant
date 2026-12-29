import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerCheck } from "@squadrant/shared";
import { lookAtFix, ownWords } from "../fault-gate.js";

const NAMES = { user: "ada", names: ["blue-shop"] };
const HOME = ["/Users", "ada", "x"].join("/");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (files: Record<string, string>, message = "fix") => {
    for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); }
    git("add", "-A"); git("commit", "-qm", message);
  };
  git("init", "-q", "-b", "develop");
  // What is in the base already is not this fix's.
  commit({ "packages/web/src/render.ts": `// blue-shop ${HOME}\n`, "packages/core/src/gate.ts": "x\n" }, "init of blue-shop");
  git("checkout", "-qb", "crew/t1-fault");
  const check = (over: Partial<PlannerCheck> = {}): PlannerCheck => ({ at: 0, code: true, cwd: dir, branch: "crew/t1-fault", base: "develop", sha: git("rev-parse", "HEAD"), ...over });
  return { dir, git, commit, look: (over?: Partial<PlannerCheck>) => lookAtFix(check(over), NAMES) };
}

describe("the look at a fix before it is pushed", () => {
  it("finds nothing in an ordinary one", async () => {
    const r = repo();
    r.commit({ "packages/web/src/render.ts": "const b = 1;\n" });
    expect(await r.look()).toEqual([]);
  });
  it("says which of the dangerous list the changed files are", async () => {
    const r = repo();
    r.commit({ "packages/core/src/gate.ts": "y\n" });
    expect(await r.look()).toEqual([expect.stringMatching(/^rule 2 \(.*\): packages\/core\/src\/gate\.ts$/)]);
  });
  it("refuses what is private in the code, also when a later commit took it away", async () => {
    const r = repo();
    r.commit({ "packages/web/src/shell.ts": `const p = "${HOME}";\n` });
    await expect(r.look()).rejects.toThrow(/a home folder/);
    r.commit({ "packages/web/src/shell.ts": "const p = 1;\n" });
    await expect(r.look()).rejects.toThrow(/what a later commit took away/);
  });
  it("refuses it in a commit message, the branch name and the pull request text", async () => {
    const r = repo();
    r.commit({ "b.ts": "1\n" }, "fix: seen in blue-shop");
    await expect(r.look()).rejects.toThrow(/the commits[\s\S]*blue-shop/);
    // A list item, and the message of a merge.
    const l = repo();
    l.commit({ "b.ts": "1\n" }, `fix: it\n\n- seen in blue-shop at ${HOME}`);
    await expect(l.look()).rejects.toThrow(/a home folder[\s\S]*blue-shop/);
    const m = repo();
    m.git("checkout", "-qb", "crew/blue-shop-x"); m.commit({ "c.ts": "1\n" });
    m.git("checkout", "-q", "crew/t1-fault"); m.commit({ "b.ts": "1\n" }); m.git("merge", "-q", "--no-ff", "--no-edit", "crew/blue-shop-x");
    await expect(m.look()).rejects.toThrow(/blue-shop/);
    const s = repo();
    s.commit({ "b.ts": "1\n" });
    await expect(s.look({ branch: "crew/t1-blue-shop" })).rejects.toThrow(/the branch name/);
    const text = join(s.dir, "..", "pr.md");
    writeFileSync(text, "fix: it\n\nSeen in blue-shop.\n");
    await expect(s.look({ prText: text })).rejects.toThrow(/the text for the pull request/);
  });
  it("takes nothing for checked that git could not read", async () => {
    const r = repo();
    await expect(r.look({ sha: "0000000000000000000000000000000000000000" })).rejects.toThrow(/could not be read/);
  });
  it("knows the words that are public in the repository", async () => {
    const r = repo();
    expect([...await ownWords(r.dir)]).toEqual(expect.arrayContaining(["packages", "web", "gate"]));
  });
});

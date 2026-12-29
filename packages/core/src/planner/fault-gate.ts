// What squadrant looks at in a fix of Patrol's before anything of it is pushed: does it name something private, and is
// it something that always waits for the operator? Asked of git, never of the session.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dangerSays, dangers, parseDiff, privateIn, privateSays, type CleanNames } from "@squadrant/patrol";
import type { PlannerCheck } from "@squadrant/shared";
import { NotFinished } from "./finish-check.js";

const git = (cwd: string, ...args: string[]) => new Promise<string>((done, fail) => {
  execFile("git", ["-C", cwd, "-c", "core.quotePath=false", ...args], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }, (err, out) => (err ? fail(err) : done(out)));
});

/** Names of folders and files of the repository, without their endings: these words are public. */
export async function ownWords(root: string): Promise<Set<string>> {
  // harmless: without an answer every name counts as private, so it asks once too often
  const out = await git(root, "ls-files").catch(() => "");
  return new Set(out.split("\n").flatMap((l) => l.toLowerCase().split("/").flatMap((p) => [p, p.replace(/\..*$/, "")])).filter(Boolean));
}

/** The dangerous rules the changed files hit, in words; throws for the session when something private would leave the machine. */
export async function lookAtFix(c: PlannerCheck, names: CleanNames): Promise<string[]> {
  let diff: string, patches: string, messages: string;
  try {
    // harmless: a repository without a remote is held against its own base branch
    const base = await git(c.cwd, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${c.base}^{commit}`).then(() => `origin/${c.base}`, () => c.base!);
    // Every commit is pushed, so what one of them added and a later one took away counts too.
    [diff, patches, messages] = await Promise.all([
      git(c.cwd, "diff", "--no-ext-diff", "--no-color", "-M", "-U0", "--src-prefix=a/", "--dst-prefix=b/", `${base}...${c.sha}`),
      git(c.cwd, "log", "--no-merges", "--format=", "-p", "--no-ext-diff", "--no-color", "-U0", "--src-prefix=a/", "--dst-prefix=b/", `${base}..${c.sha}`),
      git(c.cwd, "log", "--format=%B", `${base}..${c.sha}`),
    ]);
  } catch (e) {
    const says = `The changed files could not be read: ${(e as Error).message.split("\n")[0]}.`;
    throw new NotFinished([says], [says]);
  }
  // Only for patches: in a message a line that starts with a dash is a list item.
  const added = (text: string) => text.split("\n").filter((l) => !/^(?:-|@@|index )/.test(l)).map((l) => (l.startsWith("+") ? l.slice(1) : l)).join("\n");
  const where: [string, string][] = [
    ["the branch name", c.branch ?? ""],
    ["the commits (message or content; what a later commit took away is pushed too)", `${messages}\n${added(`${patches}\n${diff}`)}`],
    ...(c.prText ? [["the text for the pull request", readFileSync(c.prText, "utf-8")] as [string, string]] : []),
  ];
  const missing = where.flatMap(([what, text]) => { const p = privateIn(text, names); return p.length ? [`Something private is in ${what}: ${privateSays(p)}. Nothing was pushed. Take it out; when it is in the branch name or an older commit, make a new branch with clean commits from the base.`] : []; });
  if (missing.length) throw new NotFinished(missing);
  return dangers(parseDiff(diff)).map(dangerSays);
}

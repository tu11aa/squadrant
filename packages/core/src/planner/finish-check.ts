// The check behind "finished": squadrant looks at the work itself instead of taking a session's word for it.
// Everything that is missing is named at once, so that a session does not find out one thing per try.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { SQUADRANT_GENERATED_PATHS, type PlannerCheck, type PlannerClaim, type VerifyGatePolicy } from "@squadrant/shared";
import { evidenceVerdict } from "../evidence-gate.js";

/** The pull request of a branch as GitHub shows it now. */
export interface PrFacts { url: string; state: "open" | "merged" | "closed"; head: string; ci: "green" | "red" | "running" | "none" }

export interface FinishInput {
  /** Where the session works by its record. */
  cwd?: string;
  /** The project's own checkout. */
  root: string;
  /** A captain's crew: the live check and the pull request are its captain's. */
  child: boolean;
  claim: PlannerClaim;
  policy: VerifyGatePolicy;
  /** Does Done run steps here? Only then is a pull request's text needed. */
  workflow: boolean;
  prOf(cwd: string): Promise<PrFacts | undefined>;
  now: number;
}

const git = (cwd: string, ...args: string[]): Promise<string | undefined> => new Promise((done) => {
  execFile("git", ["-C", cwd, ...args], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => done(err ? undefined : out.trim()));
});

/** What is not committed, without what squadrant itself puts into a worktree. */
const uncommitted = async (cwd: string): Promise<string[] | undefined> =>
  (await git(cwd, "status", "--porcelain", "--untracked-files=all"))?.split("\n").filter((l) => l && !(l.startsWith("??") && SQUADRANT_GENERATED_PATHS.includes(l.slice(3))));

/** The branch the work goes into: what the repo's verify file names, else the remote's own default, else a usual name. */
async function baseOf(cwd: string): Promise<{ name: string; ref: string } | undefined> {
  const names: string[] = [];
  try { const b = (JSON.parse(readFileSync(join(cwd, ".squadrant", "verify.json"), "utf-8")) as { base?: unknown }).base; if (typeof b === "string" && b) names.push(b); } catch { /* none */ }
  const head = await git(cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
  if (head) names.push(head.replace(/^origin\//, ""));
  for (const name of [...names, "develop", "main", "master"]) {
    for (const ref of [`origin/${name}`, name]) if (await git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`)) return { name, ref };
  }
  return undefined;
}

/** Why the branch is not what was checked any more, or undefined when it still is. */
export async function movedSince(c: PlannerCheck): Promise<string | undefined> {
  if (!existsSync(c.cwd)) return `its worktree ${c.cwd} is gone`;
  const branch = await git(c.cwd, "rev-parse", "--abbrev-ref", "HEAD");
  if (!branch || branch === "HEAD") return "it is on no branch";
  if (branch === c.base) return `it works on ${c.base} itself, not on a branch of its own`;
  if ((await git(c.cwd, "rev-parse", "HEAD")) !== c.sha) return `there are other commits than the checked one (${c.sha?.slice(0, 8)})`;
  const files = await uncommitted(c.cwd);
  return !files ? "git could not read it" : files.length ? "it has files that are not committed" : undefined;
}

/** When the newest thing of a live check was written: a file, or the newest file in its folder. */
function writtenAt(path: string): number {
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return Math.max(st.mtimeMs, ...readdirSync(path, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => statSync(join(path, e.name)).mtimeMs));
}

export async function checkFinished(i: FinishInput): Promise<PlannerCheck> {
  const { claim } = i;
  const cwd = claim.worktree ? resolve(claim.worktree) : i.cwd ?? i.root;
  if (claim.worktree) {
    const [mine, its] = await Promise.all([i.root, cwd].map((d) => git(d, "rev-parse", "--path-format=absolute", "--git-common-dir")));
    if (!its || its !== mine) throw new Error(`refused: ${cwd} is no worktree of this project`);
  }
  const top = existsSync(cwd) ? await git(cwd, "rev-parse", "--show-toplevel") : undefined;
  const sha = top && await git(top, "rev-parse", "HEAD");
  // Not a git repo, or a worktree that is gone: there is no code to check.
  if (!top || !sha) return { at: i.now, code: false, cwd };
  const [branch, files, base] = await Promise.all([git(top, "rev-parse", "--abbrev-ref", "HEAD"), uncommitted(top), baseOf(top)]);
  const ahead = base ? Number(await git(top, "rev-list", "--count", `${base.ref}..HEAD`) ?? 1) : 1;
  const own = resolve(top) !== resolve(i.root);
  // Changes in the project's own checkout may be anyone's; those in a worktree are this task's.
  if (!ahead && !(own && files?.length)) return { at: i.now, code: false, cwd: top };

  const missing: string[] = [];
  if (!files) missing.push("git could not read the worktree.");
  else if (files.length) { const n = files.length; missing.push(`${n} file${n === 1 ? " is" : "s are"} not committed. Commit the work, or remove what does not belong to it.`); }

  const check: PlannerCheck = { at: i.now, code: true, cwd: top, sha, ...(branch ? { branch } : {}), ...(base ? { base: base.name } : {}) };
  const v = i.policy === "off" ? { kind: "skipped" as const } : evidenceVerdict(top);
  if (v.kind === "skipped" || v.kind === "green") check.evidence = v.kind === "green" ? "green" : "none";
  else missing.push(`Verify evidence is ${v.kind}: ${v.detail}. Commit, then run 'squadrant verify' there; it must exit 0.`);

  if (!i.child) {
    if (claim.liveCheck) {
      const path = resolve(top, claim.liveCheck);
      if (!existsSync(path)) missing.push(`The live check ${path} does not exist.`);
      else {
        check.liveCheck = path;
        const committed = Number(await git(top, "log", "-1", "--format=%ct")) * 1000;
        if (committed > writtenAt(path) + 1000) check.liveCheckOlder = true;
      }
    } else if (claim.noLiveCheck) check.noLiveCheck = claim.noLiveCheck;
    else missing.push("No live check. Run the changed product and pass the folder or report of that run as liveCheck. If one makes no sense here, pass the reason as noLiveCheck; the operator sees it.");

    const pr = await i.prOf(top);
    const open = pr?.state === "open" ? pr : undefined;
    if (open && open.head !== sha) missing.push(`The pull request ${open.url} does not have the newest commit. Push it, and let its checks pass.`);
    else if (open?.ci === "red") missing.push(`The checks of ${open.url} failed. Fix them.`);
    else if (open?.ci === "running") missing.push(`The checks of ${open.url} are still running. Report again when they passed.`);
    check.ci = open?.ci === "green" ? "green" : "none";

    if (claim.prText) {
      const path = resolve(top, claim.prText);
      let title = "";
      try { title = readFileSync(path, "utf-8").split("\n")[0].trim(); } catch { missing.push(`The pull request text ${path} cannot be read.`); }
      if (title) check.prText = path;
      else if (existsSync(path)) missing.push(`The pull request text ${path} has no title in its first line.`);
    } else if (i.workflow && !open && pr?.state !== "merged") missing.push("No text for the pull request. Write a file with the title in the first line and the body below it, outside the worktree, and pass it as prText. Other people may read it.");
  }
  if (missing.length) throw new Error(`Not recorded as finished yet:\n${missing.map((m) => `- ${m}`).join("\n")}\nThen report finished again.`);
  return check;
}

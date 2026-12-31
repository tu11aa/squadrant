// The check behind "finished": squadrant looks at the work itself instead of taking a session's word for it.
// Everything that is missing is named at once, so that a session does not find out one thing per try.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { liveFolder, runDir, SQUADRANT_GENERATED_PATHS, type PlannerCheck, type PlannerClaim, type VerifyGatePolicy } from "@squadrant/shared";
import { evidenceVerdict } from "../evidence-gate.js";
import { isLiveResult, LIVE_RESULTS } from "./goal-live.js";
import { headline, Refused } from "./refused.js";
import { takeInSquash } from "./stack.js";

/** The pull request of a branch as GitHub shows it now. */
export interface PrFacts { url: string; state: "open" | "merged" | "closed"; head: string; ci: "green" | "red" | "running" | "none" }

export interface FinishInput {
  /** Where the session works by its record. */
  cwd?: string;
  /** The project's own checkout. */
  root: string;
  /** A captain's crew: the live check and the pull request are its captain's. */
  child: boolean;
  /** t57: the card is the live check of its goal: what it saw counts, whatever lies in its worktree. */
  checksGoal?: boolean;
  claim: PlannerClaim;
  policy: VerifyGatePolicy;
  /** Does the project run steps of its own, before review or at Done? Only then is a pull request's text needed. `base`: what its file names. */
  workflow: boolean;
  /** It has steps before review: they push and wait for the checks, so the pull request is not looked at here. */
  pre?: boolean;
  base?: string;
  /** t94: the branch of the card below, which is not merged, and the commit of it that passed last. This work is compared with that one, not with the base. */
  below?: Below;
  /** t94: the card below was merged as this other commit. */
  squash?: string;
  /** t94: with `squash`: the card below as it was merged, which has work that this branch did not have. */
  tip?: string;
  /** t94: the project stacks: GitHub may write a branch of a stack anew when the one below is merged. */
  stacks?: boolean;
  /** Undefined: there is none. Throws when GitHub could not say. */
  prOf(cwd: string): Promise<PrFacts | undefined>;
  now: number;
  /** When the card was made: in a checkout without a remote, its commits since then may be this task's. */
  since: number;
}

const git = (cwd: string, ...args: string[]): Promise<string | undefined> => new Promise((done) => {
  execFile("git", ["-C", cwd, ...args], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => done(err ? undefined : out.trim()));
});

/** What is not committed, without what squadrant itself puts into a worktree. */
const uncommitted = async (cwd: string): Promise<string[] | undefined> =>
  (await git(cwd, "status", "--porcelain", "--untracked-files=all"))?.split("\n").filter((l) => l && !(l.startsWith("??") && SQUADRANT_GENERATED_PATHS.includes(l.slice(3))));

/**
 * t51: what lies in the project's own checkout, under the project's folder. `files`: not committed, without what
 * squadrant puts there and without a repo of its own in it (a worktree). `mark` changes when one of them does.
 * Undefined: git could not read it.
 */
async function filesIn(root: string): Promise<{ files: string[]; mark: string } | undefined> {
  const [prefix, out] = await Promise.all([git(root, "rev-parse", "--show-prefix"), git(root, "-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all", "--", ".")]);
  if (prefix === undefined || out === undefined) return undefined;
  const below = (f: string) => f.slice(prefix.length);
  const files = out.split("\n").map((l) => ({ isNew: l.startsWith("??"), file: l.replace(/^\s*\S+\s+/, "").replace(/^.* -> /, "").replace(/^"(.*)"$/, "$1") }))
    .filter(({ isNew, file }) => file && !(isNew && (file.endsWith("/") || SQUADRANT_GENERATED_PATHS.includes(below(file))))).map((x) => x.file);
  const state = files.map((f) => { const st = statSync(join(root, below(f)), { throwIfNoEntry: false }); return `${f} ${st ? `${st.size} ${st.mtimeMs}` : "gone"}`; });
  return { files, mark: createHash("sha256").update(state.join("\n")).digest("hex").slice(0, 16) };
}
/** Commits of that checkout, without merges, that change something in the project's folder. */
async function commitsIn(root: string, ...which: string[]): Promise<number | undefined> {
  const n = await git(root, "rev-list", "--count", "--no-merges", ...which, ...((await git(root, "rev-parse", "--show-prefix")) ? ["--", "."] : []));
  return n === undefined ? undefined : Number(n);
}

const SHARED = ["develop", "main", "master"];
export const defaultBranch = async (cwd: string) => (await git(cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"))?.replace(/^origin\//, "");

/**
 * The branch the work goes into: the one that is named (`done.yaml`, then the repo's verify file), else the shared
 * branch this one is nearest to. Two that are equally near leave it open, without a name: a wrong guess would merge
 * into the wrong one. A name that does not exist is no base.
 */
async function baseOf(cwd: string, named?: string): Promise<{ name?: string; ahead: number } | undefined> {
  const mine = await git(cwd, "rev-parse", "--abbrev-ref", "HEAD");
  const ahead = async (name: string) => {
    // A branch is never its own base.
    for (const ref of [`refs/remotes/origin/${name}`, ...(name === mine ? [] : [`refs/heads/${name}`])]) { const n = await git(cwd, "rev-list", "--count", `${ref}..HEAD`); if (n) return { name, ahead: Number(n) }; }
    return undefined;
  };
  if (named) return ahead(named);
  try { const b = (JSON.parse(readFileSync(join(cwd, ".squadrant", "verify.json"), "utf-8")) as { base?: unknown }).base; if (typeof b === "string" && b) { const hit = await ahead(b); if (hit) return hit; } } catch { /* harmless: a repository without this file names no base */ }
  const all = await Promise.all([...new Set([await defaultBranch(cwd), ...SHARED].filter((x): x is string => !!x))].map(ahead));
  const [near, next] = all.filter((x) => !!x).sort((a, b) => a.ahead - b.ahead);
  return near && next?.ahead === near.ahead ? { ahead: near.ahead } : near;
}

/** Is this a branch that others work from? Nothing is ever pushed from it by a task. */
const shared = async (cwd: string, branch: string, base?: string) => branch === base || SHARED.includes(branch) || branch === await defaultBranch(cwd);

/** The branch as the remote has it, when there is one there. */
const refOf = async (cwd: string, branch: string) => ((await git(cwd, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`)) ? `origin/${branch}` : branch);
/** Is this commit in that one? Undefined when git cannot tell. */
export const contains = (cwd: string, commit: string, inside: string): Promise<boolean | undefined> => new Promise((done) => {
  execFile("git", ["-C", cwd, "merge-base", "--is-ancestor", commit, inside], { timeout: 20_000 }, (err) => done(!err ? true : err.code === 1 ? false : undefined));
});
/** The commit this names, when this repository has it. */
export const commitAt = (cwd: string, ref: string) => git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
/** Look at the remote for these branches. Without a network they stay as they were last seen. */
export async function fetchBranches(cwd: string, ...branches: string[]): Promise<void> {
  for (const b of branches) await new Promise<void>((done) => { execFile("git", ["-C", cwd, "fetch", "--quiet", "origin", b], { timeout: 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, () => done()); });
}
/** t94: a card below as another one builds on it. `sha`: what passed last. */
export interface Below { card: string; branch: string; sha?: string }
/** Did GitHub write its branch anew, on top of what was merged below it? Then the remote's is the one that counts. */
const rewritten = async (cwd: string, b: Below) => !!b.sha && (await contains(cwd, b.sha, `refs/remotes/origin/${b.branch}`)) === false;
/** Is what passed below in this commit? Undefined when git cannot tell, or nothing passed. */
export async function hasBelow(cwd: string, b: Below, inside: string): Promise<boolean | undefined> {
  const has = b.sha ? await contains(cwd, b.sha, inside) : undefined;
  return has === false && await rewritten(cwd, b) ? contains(cwd, `refs/remotes/origin/${b.branch}`, inside) : has;
}
/** t94: how a session takes in what passed below its card. Never a rebase: its reviews and its pull request go on from the commits they know. */
export const takeInBelow = async (cwd: string, b: Below) => `Merge it into your branch (${await rewritten(cwd, b) ? `git fetch origin && git merge origin/${b.branch}` : `git merge ${b.sha?.slice(0, 12)}, which is ${b.branch} as it passed`}), solve the conflicts if there are any, and commit.`;
/** Went a branch in under other commits, as after GitHub wrote it anew? Each of its changes is in the base then. */
export async function wentInAnew(cwd: string, sha: string, base: string): Promise<boolean> {
  await fetchBranches(cwd, base);
  const left = await git(cwd, "cherry", `refs/remotes/origin/${base}`, sha);
  return left !== undefined && !left.split("\n").some((l) => l.startsWith("+"));
}

/**
 * t94: is all the work of `tip` in that commit? `squash`: what it became in the base; what the base had before that is no
 * work of it. As the same commits, or as others with the same changes (GitHub wrote them anew). Not known counts as no.
 */
export async function hasWork(cwd: string, tip: string, squash: string, inside: string): Promise<boolean> {
  if (await contains(cwd, tip, inside)) return true;
  // What a merge changed by itself does not show in the list of changes.
  if ((await git(cwd, "rev-list", "--merges", "--count", tip, `^${inside}`, `^${squash}^`)) !== "0") return false;
  const list = await git(cwd, "cherry", inside, tip, `${squash}^`);
  return list !== undefined && !list.split("\n").some((l) => l.startsWith("+"));
}

/** t94: what a branch of a stack has to have in it before its work counts. */
async function notTakenIn(top: string, branch: string, i: FinishInput): Promise<string[]> {
  const out: string[] = [];
  if (i.stacks) {
    await fetchBranches(top, branch);
    const mine = `refs/remotes/origin/${branch}`;
    if (await git(top, "rev-parse", "--verify", "--quiet", mine) && (await contains(top, mine, "HEAD")) === false) out.push(`Your branch on the remote has commits that yours does not have: GitHub writes a branch of a stack anew when the one below it is merged. Take them in: git fetch origin && git merge origin/${branch}. Never force a push.`);
  }
  if (i.below && (await hasBelow(top, i.below, "HEAD")) === false) out.push(`${i.below.card}, which this card builds on, has changed. ${await takeInBelow(top, i.below)}`);
  if (i.squash && !out.length) {
    const has = await contains(top, i.squash, "HEAD"), tip = i.tip && (await contains(top, i.tip, "HEAD")) === false ? i.tip : undefined;
    if (has === false) out.push(takeInSquash(i.squash, tip));
    // With the new commit in and that work not, it was taken in as "ours". On a branch that GitHub wrote anew it is in as the new commit.
    else if (has && tip && !(await contains(top, i.squash, `refs/remotes/origin/${branch}`))) out.push(`The card below was merged with work that your branch does not have, and your pull request would take that out again. Merge it in (git merge ${tip.slice(0, 12)}), keep that work where it conflicts, and commit.`);
  }
  return out;
}

/** Says nothing about the work. */
export const UNREAD = "git could not read it";
/**
 * Why the branch is not what was checked any more, or undefined when it still is. `commits`: a step for the session
 * came before, which may commit; everything else must still hold.
 */
export async function movedSince(c: PlannerCheck, o: { commits?: boolean } = {}): Promise<string | undefined> {
  if (!existsSync(c.cwd)) return `its worktree ${c.cwd} is gone`;
  const branch = await git(c.cwd, "rev-parse", "--abbrev-ref", "HEAD");
  if (!branch || branch === "HEAD") return "it is on no branch";
  if (await shared(c.cwd, branch, c.base)) return `it works on ${branch} itself, not on a branch of its own`;
  if (branch !== c.branch) return `it is on the branch ${branch}, and ${c.branch} was checked`;
  if (!o.commits && (await git(c.cwd, "rev-parse", "HEAD")) !== c.sha) return `there are other commits than the checked one (${c.sha?.slice(0, 8)})`;
  const files = await uncommitted(c.cwd);
  return !files ? UNREAD : files.length ? "it has files that are not committed" : undefined;
}

/** #1318: is there work that the check did not see? Git that cannot be read says nothing. */
export async function workChanged(c: PlannerCheck): Promise<boolean> {
  if (c.lay) {
    // What was pulled is on a remote. A commit made here is not, until it is pushed.
    const [n, now] = await Promise.all([commitsIn(c.cwd, "HEAD", `^${c.lay.sha}`, "--not", "--remotes"), filesIn(c.cwd)]);
    return !!n || (!!now && now.mark !== c.lay.files);
  }
  if (!c.sha || !existsSync(c.cwd)) return false;
  const [sha, files] = await Promise.all([git(c.cwd, "rev-parse", "HEAD"), uncommitted(c.cwd)]);
  return (!!sha && sha !== c.sha) || !!files?.length;
}

/** What the base and the branch both changed. `ref`: the base as it was merged, the remote's when there is one. */
export interface Conflict { ref: string; files: string[] }

/**
 * Would merging the base into the branch conflict? Asked of git alone (`merge-tree`), so nothing in the worktree
 * changes. Undefined: no conflict, or git could not tell. Not knowing is never a conflict.
 */
export async function conflictOf(cwd: string, base: string): Promise<Conflict | undefined> {
  if (!existsSync(cwd)) return undefined;
  const run = (...args: string[]) => new Promise<{ code: number; out: string }>((done) => {
    execFile("git", ["-C", cwd, ...args], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, out) => done({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, out: String(out) }));
  });
  // No remote, or no network: the base as it was last seen.
  await run("fetch", "--quiet", "origin", base);
  const ref = (await run("rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`)).code === 0 ? `origin/${base}` : base;
  const r = await run("merge-tree", "--write-tree", "--name-only", "--no-messages", ref, "HEAD");
  // 1 is a conflict: the tree first, then the files. Anything else (no such branch, an old git) says nothing.
  const files = r.code === 1 ? r.out.trim().split("\n").slice(1).filter(Boolean) : [];
  return files.length ? { ref, files } : undefined;
}
/** One line with the files. */
export function conflictSays(base: string, c: Conflict): string {
  return `It conflicts with ${base} in: ${c.files.slice(0, 6).join(", ")}${c.files.length > 6 ? ` and ${c.files.length - 6} more` : ""}.`;
}
/** The only way a task's session solves a conflict: its branch is never rewritten. */
export const howToMerge = (c: Conflict): string =>
  `Merge the base into your branch (${c.ref.startsWith("origin/") ? "git fetch origin && " : ""}git merge ${c.ref}), solve the conflicts, commit, and run verify again. Never rebase and never force a push.`;

/**
 * When the newest thing of a live check was written: a file, or the newest file in its folder. A page that is made
 * from review.json can be made again at any time, which is no new check: it does not count.
 */
function writtenAt(live: string): number {
  const path = runDir(live), st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  const made = existsSync(join(path, "review.json"));
  return Math.max(made ? 0 : st.mtimeMs, ...readdirSync(path, { withFileTypes: true }).filter((e) => e.isFile() && !(made && e.name === "review.html")).map((e) => statSync(join(path, e.name)).mtimeMs));
}

/** Why a report is not taken: everything that is missing, for the session and for the card. */
export class NotFinished extends Refused {
  /** `unread`: the ones that say nothing about the work, as git or GitHub gave no answer. */
  constructor(readonly missing: string[], readonly unread: string[] = []) { super(`Not recorded as finished yet:\n${missing.map((m) => `- ${m}`).join("\n")}\nThen report finished again.`, missing.filter((m) => !unread.includes(m)).map(headline), unread.join(" ") || undefined); }
}

const NO_LIVE_CHECK = "No live check. Run the changed product and pass the folder of the live check, the one that holds its runs, as liveCheck (by hand: squadrant live-check run <folder> first, then review.json in the folder it prints). If one makes no sense here, pass the reason as noLiveCheck; the operator sees it.";
const NO_RESULT = `No result of the live check. Pass as liveResult (crew signal: live_result, by hand: --live-result) what it found about the "done when" lines of the goal's cards: ${Object.entries(LIVE_RESULTS).map(([k, v]) => `"${k}" (${v})`).join(", ")}.`;
/** The template as it ships: its data block starts with this. */
const SAMPLE = /id="data">\s*\{\s*"sample":\s*true/;
/**
 * t100: what the operator opens to review a live check is one page: review.html in the folder of the run (of a folder
 * that holds runs, the newest), or an .html file. Undefined when it is there and filled.
 */
function pageMissing(path: string): string | undefined {
  if (!existsSync(path)) return `The live check ${path} does not exist.`;
  const isDir = statSync(path).isDirectory();
  const folder = isDir ? runDir(path) : dirname(path), page = isDir ? join(folder, "review.html") : path;
  // t133: where nothing was written yet, a check by hand starts with a run folder of its own.
  const live = liveFolder(folder), format = "(format: squadrant live-check page --help)";
  const make = live !== folder || existsSync(join(folder, "review.json"))
    ? `Write what was checked to ${join(folder, "review.json")} ${format}, run 'squadrant live-check page ${folder}', and pass ${live}.`
    : `Run 'squadrant live-check run ${live}', write what was checked to review.json in the folder it prints ${format}, run 'squadrant live-check page ${live}', and pass ${live}.`;
  if (!/\.html?$/i.test(page) || !existsSync(page)) return `No review page: ${path} ${isDir ? "has no review.html" : "is no page"}. ${make}`;
  if (SAMPLE.test(readFileSync(page, "utf-8"))) return `The review page is the unfilled sample: ${page}. ${make}`;
  const json = join(folder, "review.json");
  if (isDir && existsSync(json) && statSync(json).mtimeMs > statSync(page).mtimeMs + 1000) return `The review page is older than what was checked: ${json} was changed after ${page} was made. Run 'squadrant live-check page ${folder}' again.`;
  return undefined;
}

/**
 * t51: squadrant cannot tell whose work it is that lies in the project's own checkout. The session can, so it is asked,
 * and the card shows its answer.
 */
async function noCodeInRoot(i: FinishInput, sha: string, onShared: string | undefined): Promise<PlannerCheck> {
  const cwd = resolve(i.root), why = i.claim.leftWork?.trim();
  // On a branch of its own there are no commits: with one, the work is checked as in a worktree.
  const remote = onShared && await git(cwd, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${onShared}`);
  const [lies, commits] = await Promise.all([filesIn(cwd), !onShared ? 0 : remote ? commitsIn(cwd, "HEAD", `^${remote}`) : commitsIn(cwd, `--max-age=${Math.floor(i.since / 1000)}`, "HEAD")]);
  const unread = "git could not read the project's own checkout.";
  if ((!lies || commits === undefined) && !why) throw new NotFinished([unread], [unread]);
  const f = lies?.files ?? [];
  const says = [
    ...(f.length ? [`${f.length} file${f.length === 1 ? "" : "s"} not committed (${f.slice(0, 5).join(", ")}${f.length > 5 ? ` and ${f.length - 5} more` : ""})`] : []),
    ...(commits ? [`${commits} commit${commits === 1 ? "" : "s"} on ${onShared} ${remote ? `that ${commits === 1 ? "is" : "are"} not on its remote` : "since the card was made"}`] : []),
  ].join(" and ") || (!lies || commits === undefined ? "git could not read it" : "");
  if (says && !why) throw new NotFinished([`Work lies in the project's own checkout. In ${cwd}: ${says}. If it is this task's, put it on a branch in a worktree of its own and report again with that folder as worktree. If not, pass whose it is, or why it stays there, as leftWork (crew signal: left_work, by hand: --left-work); the card shows it.`]);
  return { at: i.now, code: false, cwd, ...(lies ? { lay: { sha, files: lies.mark } } : {}), ...(says && why ? { left: { says, why } } : {}) };
}

export async function checkFinished(i: FinishInput): Promise<PlannerCheck> {
  const { claim } = i;
  const cwd = claim.worktree ? resolve(claim.worktree) : i.cwd ?? i.root;
  if (i.checksGoal) {
    const path = claim.liveCheck && resolve(cwd, claim.liveCheck);
    const missing = path && pageMissing(path);
    if (missing) throw new NotFinished([missing]);
    if (!path && !claim.noLiveCheck) throw new NotFinished([NO_LIVE_CHECK]);
    if (!path) return { at: i.now, code: false, cwd, noLiveCheck: claim.noLiveCheck };
    if (!isLiveResult(claim.liveResult)) throw new NotFinished([NO_RESULT]);
    return { at: i.now, code: false, cwd, liveCheck: path, liveResult: claim.liveResult };
  }
  if (claim.worktree) {
    const [mine, its] = await Promise.all([i.root, cwd].map((d) => git(d, "rev-parse", "--path-format=absolute", "--git-common-dir")));
    if (!its || its !== mine) throw new Refused(`refused: ${cwd} is no worktree of this project`, ["It is no worktree of this project"]);
  }
  const top = existsSync(cwd) ? await git(cwd, "rev-parse", "--show-toplevel") : undefined;
  const sha = top && await git(top, "rev-parse", "HEAD");
  // Not a git repo, or a worktree that is gone: there is no code to check.
  if (!top || !sha) return { at: i.now, code: false, cwd };
  const [branch, files, base, rootTop] = await Promise.all([git(top, "rev-parse", "--abbrev-ref", "HEAD"), uncommitted(top), baseOf(top, i.base), git(i.root, "rev-parse", "--show-toplevel")]);
  const own = top !== (rootTop ?? resolve(i.root)), detached = !branch || branch === "HEAD";
  const onShared = !detached && await shared(top, branch, base?.name);
  // What lies in the project's own checkout may be anyone's: files, and commits on a branch that others use too.
  const fromBelow = i.below && Number(await git(top, "rev-list", "--count", `${await refOf(top, i.below.branch)}..HEAD`));
  const ahead = fromBelow !== undefined && !Number.isNaN(fromBelow) ? fromBelow : base ? base.ahead : 1;
  if (own && !ahead && !files?.length) return { at: i.now, code: false, cwd: top, sha };
  if (!own && (!ahead || onShared)) return noCodeInRoot(i, sha, onShared ? branch : undefined);

  const missing: string[] = [], unread: string[] = [];
  const noAnswer = (says: string) => { missing.push(says); unread.push(says); };
  if (!files) noAnswer("git could not read the worktree.");
  else if (files.length) { const n = files.length; missing.push(`${n} file${n === 1 ? " is" : "s are"} not committed. Commit the work, or remove what does not belong to it.`); }

  if (detached) missing.push("The work is on no branch. Put it on a branch of its own.");
  else if (onShared) missing.push(`The work is on ${branch} itself. Put it on a branch of its own.`);
  else if (!base?.name && i.workflow) missing.push(`It is not clear which branch the work goes into${i.base ? `: ${i.base}, named in done.yaml, is not there` : ""}. The operator can name it in the project's done.yaml ('base:').`);

  // Found now, the session solves it before anything is pushed; found at the merge, Done stops on it.
  const into = i.below?.branch ?? base?.name;
  const tookIn = !i.child && branch && !detached && !onShared ? await notTakenIn(top, branch, i) : [];
  missing.push(...tookIn);
  // Until that is in, a conflict says nothing new.
  const conflict = i.workflow && !i.child && into && !detached && !onShared && !tookIn.length ? await conflictOf(top, into) : undefined;
  if (conflict) missing.push(`${conflictSays(into!, conflict)} ${howToMerge(conflict)}`);

  const check: PlannerCheck = { at: i.now, code: true, cwd: top, sha, ...(branch ? { branch } : {}), ...(base?.name ? { base: base.name } : {}) };
  const v = i.policy === "off" ? { kind: "skipped" as const } : evidenceVerdict(top);
  if (v.kind === "skipped" || v.kind === "green") check.evidence = v.kind === "green" ? "green" : "none";
  else missing.push(`Verify evidence is ${v.kind}: ${v.detail}. Commit, then run 'squadrant verify' there; it must exit 0.`);

  if (!i.child) {
    if (claim.liveCheck) {
      const path = resolve(top, claim.liveCheck);
      const why = pageMissing(path);
      if (why) missing.push(why);
      else {
        check.liveCheck = path;
        const committed = Number(await git(top, "log", "-1", "--format=%ct")) * 1000;
        if (committed > writtenAt(path) + 1000) check.liveCheckOlder = true;
      }
    } else if (claim.noLiveCheck) check.noLiveCheck = claim.noLiveCheck;
    else missing.push(NO_LIVE_CHECK);

    let pr: PrFacts | undefined;
    try { pr = await i.prOf(top); } catch (e) { if (!i.pre) noAnswer(`${(e as Error).message}. Try again in a moment.`); }
    const open = pr?.state === "open" ? pr : undefined;
    const current = open?.head === sha;
    if (i.pre) { /* its steps push this commit and wait for the checks */ }
    else if (open && !current) missing.push(`The pull request ${open.url} does not have the newest commit. Push it, and let its checks pass.`);
    else if (open?.ci === "red") missing.push(`The checks of ${open.url} failed. Fix them.`);
    else if (open?.ci === "running") missing.push(`The checks of ${open.url} are still running. Report again when they passed.`);
    check.ci = current && open?.ci === "green" ? "green" : "none";

    if (claim.prText) {
      const path = resolve(top, claim.prText);
      let title = "";
      try { title = readFileSync(path, "utf-8").split("\n")[0].trim(); } catch { /* harmless: the refusal says it to the session */ missing.push(`The pull request text ${path} cannot be read.`); }
      if (title) check.prText = path;
      else if (existsSync(path)) missing.push(`The pull request text ${path} has no title in its first line.`);
    } else if (i.workflow && !open && !(pr?.state === "merged" && pr.head === sha)) missing.push("No text for the pull request. Write a file with the title in the first line and the body below it, outside the worktree, and pass it as prText. Other people may read it.");
  }
  if (missing.length) throw new NotFinished(missing, unread);
  return check;
}

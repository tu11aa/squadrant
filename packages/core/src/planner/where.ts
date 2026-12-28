// t57: where the code of a goal's done cards is: merged into the base, in a build, running on this machine. Asked of
// git and of what runs here; what cannot be found out is "not known", never "no".
import { execFile } from "node:child_process";
import type { PlannerReportRow, PlannerTask, PlannerWhereRow } from "@squadrant/shared";

/** Where the work of one project's cards is looked up. */
export interface WhereInput {
  /** The project's own checkout. */
  root: string;
  /** Only cards that are done and have code. */
  cards: PlannerTask[];
  /** The version or commit that is installed here, and the one that runs. */
  installed?: string;
  running?: string;
  /** The commit a merged pull request became. */
  mergeCommit(url: string): Promise<string | undefined>;
}
/** An absent field could not be found out. */
export interface WhereCard extends PlannerReportRow { base?: string; merged?: boolean; build?: string | false; running?: boolean; /** What runs here. */ runs?: string }

const git = (cwd: string, ...args: string[]) => new Promise<{ code: number; out: string }>((done) => {
  execFile("git", ["-C", cwd, ...args], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, out) => done({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, out: out.trim() }));
});

/** The commit of a version as squadrant and most projects write it: a develop build names it, a release has a tag. */
export async function commitOf(root: string, version: string): Promise<string | undefined> {
  const v = version.trim().split(/\s+/).at(-1) ?? "";
  const sha = /-dev\.g([0-9a-f]{7,40})$/.exec(v)?.[1] ?? (/^[0-9a-f]{7,40}$/.test(v) ? v : undefined);
  const refs = sha ? [sha] : /^v?\d+\.\d+\.\d+[\w.+-]*$/.test(v) ? [`refs/tags/v${v.replace(/^v/, "")}`, `refs/tags/${v.replace(/^v/, "")}`] : [];
  for (const ref of refs) { const r = await git(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`); if (r.code === 0) return r.out; }
  return undefined;
}

export async function whereCards(i: WhereInput): Promise<WhereCard[]> {
  const { root } = i;
  const bases = [...new Set(i.cards.flatMap((t) => t.finished?.check?.base ?? []))];
  // No remote, or no network: as it was last seen.
  await git(root, "fetch", "--quiet", "--tags", "origin", ...bases);
  /** Is it in there? Undefined when git cannot tell. */
  const has = async (commit: string, ref: string) => { const { code } = await git(root, "merge-base", "--is-ancestor", commit, ref); return code === 0 ? true : code === 1 ? false : undefined; };
  const at = async (version: string | undefined) => version && commitOf(root, version);
  const [installed, running] = await Promise.all([at(i.installed), at(i.running)]);
  return Promise.all(i.cards.map(async (t) => {
    const { base, sha } = t.finished!.check!;
    const card: WhereCard = { project: t.project, id: t.id, title: t.title, ...(base ? { base } : {}), ...(i.running ? { runs: i.running } : {}) };
    const ref = base && ((await git(root, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`)).code === 0 ? `refs/remotes/origin/${base}` : `refs/heads/${base}`);
    const inBase = sha && ref ? await has(sha, ref) : undefined;
    const merged = t.pr?.state === "merged" || inBase;
    if (merged !== undefined) card.merged = merged;
    // A squashed pull request is in the base as another commit.
    const commit = inBase || t.pr?.state !== "merged" ? sha : await i.mergeCommit(t.pr.url);
    if (!commit || (await git(root, "cat-file", "-e", `${commit}^{commit}`)).code !== 0) return card;
    const tags = await git(root, "tag", "--contains", commit, "--sort=creatordate");
    const release = tags.out.split("\n").find((x) => /^v?\d+\.\d+\.\d+$/.test(x));
    const here = installed ? await has(commit, installed) : undefined;
    if (release) card.build = release;
    else if (here) card.build = `${i.installed!.trim()} (installed here)`;
    // Without a release only a look at what is installed can say no.
    else if (tags.code === 0 && (here === false || i.installed === undefined)) card.build = false;
    const runs = running ? await has(commit, running) : undefined;
    if (runs !== undefined) card.running = runs;
    return card;
  }));
}

/** The three facts over all cards of a goal. `project`: whose cards need no name before them. */
export function whereRows(cards: WhereCard[], project: string): PlannerWhereRow[] {
  const list = (c: WhereCard[]) => c.map((x) => `${x.project === project ? "" : `${x.project}/`}${x.id}`).join(", ");
  const by = (c: WhereCard[], key: (x: WhereCard) => string) => [...new Set(c.map(key))].map((k): [string, WhereCard[]] => [k, c.filter((x) => key(x) === k)]);
  const row = (what: PlannerWhereRow["what"], is: (c: WhereCard) => boolean | undefined, words: (yes: WhereCard[], no: WhereCard[]) => string[], unknown: string): PlannerWhereRow => {
    const yes = cards.filter((c) => is(c) === true), no = cards.filter((c) => is(c) === false), rest = cards.filter((c) => is(c) === undefined);
    const state = yes.length === cards.length ? "yes" : yes.length ? "part" : rest.length ? "unknown" : "no";
    return { what, has: yes.length, of: cards.length, state, says: [...words(yes, no), ...(rest.length ? [`${unknown}: ${list(rest)}.`] : [])].join(" ") };
  };
  const runs = [...new Set(cards.flatMap((c) => c.runs ?? []))].join(", ");
  return [
    row("Merged", (c) => c.merged, (yes, no) => [...by(yes, (c) => c.base ?? "its base").map(([b, c]) => `In ${b}: ${list(c)}.`), ...(no.length ? [`Not merged: ${list(no)}.`] : [])], "Not known"),
    row("In a build", (c) => (c.build === undefined ? undefined : !!c.build), (yes, no) => [...by(yes, (c) => c.build as string).map(([b, c]) => `In ${b}: ${list(c)}.`), ...(no.length ? [`In no build found: ${list(no)}.`] : [])], "Not known"),
    row("Running on this machine", (c) => c.running, (yes, no) => [...(runs ? [`${runs} runs here.`] : []), ...(yes.length ? [`It has ${list(yes)}.`] : []), ...(no.length ? [`It does not have ${list(no)}.`] : [])], runs ? "Not known" : "What runs here is not known (a line 'running: <command>' in done.yaml says it), for"),
  ];
}

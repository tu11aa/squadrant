// t94: `squadrant task stack`, the step before review that puts a task's pull request on the one of the card below it.
// Only with the addresses of the pull requests: a branch name would be pushed, and a number that is none is taken for one.
// It never marks anything ready.
import { execFile } from "node:child_process";
import type { PlannerCard } from "@squadrant/shared";
import { plannerBoard } from "./planner-client.js";

export interface StackDeps {
  env: NodeJS.ProcessEnv;
  cards(project: string): Promise<PlannerCard[]>;
  /** Run gh: its exit code and all it printed. */
  gh(...args: string[]): Promise<{ code: number; out: string }>;
}
const real = (): StackDeps => ({
  env: process.env, cards: async (p) => (await plannerBoard([p])).tasks,
  gh: (...args) => new Promise((done) => { execFile("gh", args, { timeout: 120_000 }, (err, out, said) => done({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: `${out}${said}`.trim() })); }),
});
type Pull = { repo: string; n: string; url: string };
const pullOf = (url: string | undefined): Pull | undefined => { const m = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url ?? ""); return m ? { repo: m[1], n: m[2], url: m[0] } : undefined; };

export async function taskStack(d: StackDeps = real()): Promise<{ out: string; code: number }> {
  const { SQUADRANT_PROJECT: project, SQUADRANT_TASK: id, SQUADRANT_TRUNK: trunk } = d.env;
  const no = (out: string) => ({ out, code: 1 });
  if (!project || !id || !trunk) return no("this command is a step under 'pre-done:' of done.yaml; it reads SQUADRANT_PROJECT, SQUADRANT_TASK, SQUADRANT_TRUNK and SQUADRANT_PR");
  const cards = await d.cards(project), t = cards.find((c) => c.id === id);
  if (!t) return no(`there is no task ${id} in ${project}`);
  const lower = t.stack && !t.stack.squash ? cards.find((c) => c.id === t.stack!.on) : undefined;
  if (!lower || lower.pr?.state === "merged") return { out: `${id} builds on no card that waits for a merge: its pull request goes into ${trunk} alone.`, code: 0 };
  const named = `${lower.id} "${lower.title}"`;
  const under = pullOf(lower.pr?.url), mine = pullOf(d.env.SQUADRANT_PR || t.pr?.url);
  if (!mine) return no(`${id} has no open pull request yet. This step comes after the one that opens it`);
  if (!under) return no(`${named}, which ${id} builds on, has no pull request yet. Its own steps open one: say done on ${lower.id} first, then try this step again`);
  if (lower.pr!.state === "closed") return no(`the pull request of ${named}, which ${id} builds on, was closed and not merged (${lower.pr!.url}). Open it again, or decide what becomes of ${id}`);
  if (under.repo !== mine.repo) return no(`${id} is in ${mine.repo} and ${lower.id} in ${under.repo}; a stack is in one repository`);

  const stackOf = async (p: Pull) => {
    const r = await d.gh("api", `repos/${p.repo}/pulls/${p.n}`, "--jq", ".stack.number // empty");
    if (r.code) throw new Error(`GitHub did not say if #${p.n} is in a stack: ${r.out}`);
    return r.out;
  };
  try {
    const at = await stackOf(under), old = await stackOf(mine);
    if (at && at === old) return { out: `#${mine.n} is in stack ${at} already, with #${under.n} of ${lower.id}.`, code: 0 };
    // Its card was put on another one later, and what was below it before is merged. GitHub puts nothing below a pull request
    // of a stack, so it leaves that one first; those that are merged stay there.
    if (old) {
      const r = await d.gh("api", `repos/${mine.repo}/stacks/${old}`, "--jq", '[.pull_requests[] | select(.state == "open") | .number] | join(" ")');
      if (r.code) return no(`GitHub did not say what is in stack ${old}: ${r.out}`);
      const others = r.out.split(/\s+/).filter((n) => n && n !== mine.n);
      if (others.length) return no(`#${mine.n} is in stack ${old} with ${others.map((n) => `#${n}`).join(", ")}, which ${others.length > 1 ? "are" : "is"} open, and ${id} builds on ${named} now. Decide which pull requests belong together: gh stack unstack ${old} takes that stack apart, then try this step again`);
      const u = await d.gh("stack", "unstack", old);
      if (u.code) return no(`#${mine.n} could not leave stack ${old}: ${u.out}`);
    }
    // On a stack that is there only its number adds to it: with a list, the pull requests that are not named would go.
    const r = await d.gh("stack", "link", ...(at ? [at] : ["--base", trunk, under.url]), mine.url);
    if (/unknown command|extension not found/i.test(r.out)) return no(`gh cannot stack here: ${r.out}\nIt needs the extension: gh extension install github/gh-stack`);
    if (r.code) return no(`#${mine.n} could not be put on #${under.n}: ${r.out}`);
    const now = await stackOf(mine);
    if (!now) return no(`gh stack link said nothing was wrong, and #${mine.n} is in no stack: ${r.out}`);
    return { out: `#${mine.n} is in stack ${now}, on #${under.n} of ${named}. The stack goes into ${trunk}.`, code: 0 };
  } catch (e) { return no((e as Error).message); }
}

// t35: a real repo with real steps, tick by tick. Only the sessions, GitHub, the clock and the Mac are played.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import type { PowerState } from "../power.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import type { PlanReviewResult } from "../plan-review.js";
import { OP, WED } from "./helpers.js";

export const YAML = "base: develop\npre-done:\n  - name: Review\n    run: \"true\"\n    review: true\ndone:\n  - name: Ship\n    run: echo $SQUADRANT_TASK >> ../shipped\n";

export function setup(o: { sessions?: number; keepAwake?: boolean; waitMinutes?: number } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "auto-")));
  const root = join(dir, "p");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(root); git(root, "init", "-q", "-b", "develop");
  // Older than every card: the clock of the test stands before the real one.
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init"], { env: { ...process.env, GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" } });
  const yaml = (y: string) => { mkdirSync(join(dir, "docs/alpha"), { recursive: true }); writeFileSync(join(dir, "docs/alpha/done.yaml"), y); };
  yaml(YAML);
  const s = {
    now: WED, starts: [] as string[], sent: [] as string[], operator: [] as string[], commander: [] as string[], morning: [] as string[], awake: false, battery: { onBattery: false, percent: 80 } as PowerState,
    activity: {} as Record<string, SessionActivity["activity"]>, crews: {} as Record<string, TaskRecord>,
    /** What the fresh agent says about a plan, one after the other; the last one stays. */
    reviews: [{ state: "passed", by: "claude opus" }] as (PlanReviewResult | string)[], reviewed: [] as string[],
    /** The live check of a goal is played too, unless a test does it itself. */
    playLive: true, live: [] as string[],
    /** t58: GitHub's tickets as they were changed, and what fails there; the build that runs here; how full the machine is. */
    issues: [] as string[], issueFails: undefined as string | undefined, refuses: undefined as string | undefined, running: undefined as string | undefined, load: 1, open: true,
  };
  const gh = (says: string, answer = "") => { if (s.issueFails || (s.refuses && says.includes(s.refuses))) throw new Error(s.issueFails ?? "could not resolve to an issue"); s.issues.push(says); return answer; };
  const host = {
    start: async (_p: string, t: string) => { (card(t).checksGoal ? s.live : s.starts).push(t); },
    planReviewCommand: (_p: string, t: string) => { s.reviewed.push(t); const r = s.reviews.length > 1 ? s.reviews.shift()! : s.reviews[0]; return typeof r === "string" ? r : `echo '${JSON.stringify({ planReview: r })}'`; }, close: async () => {}, pick: async () => {}, notice: async () => {}, showTab: async () => {}, options: async () => [], sessions: () => [],
    resume: async (p: string, t: string) => { s.activity[taskPaneKey(p, t)] = "busy"; }, deliver: async (_p: string, t: string, _f: string, m: string) => { s.sent.push(`${t}: ${m}`); },
    end: async (p: string, t: string) => { s.activity[taskPaneKey(p, t)] = "ended"; return "Closed"; }, prState: async () => undefined, prOf: async () => undefined, prFacts: async () => undefined,
    canOpen: async () => s.open, load: () => ({ load: s.load, cores: 8 }), builds: () => (s.running ? { installed: s.running, running: s.running } : undefined),
    issues: () => ({
      home: async () => "https://github.com/o/r", create: async (title: string, body: string) => gh(`create ${title}\n${body}`, `https://github.com/o/r/issues/${s.issues.length + 100}`),
      comment: async (url: string, body: string) => { gh(`comment ${url} ${body}`); }, close: async (url: string, body: string) => { gh(`close ${url} ${body}`); }, reopen: async (url: string, body: string) => { gh(`reopen ${url} ${body}`); },
    }),
  } as unknown as PlannerHost;
  const config = { projects: { alpha: { path: root, captainName: "c", commander: true } }, defaults: { planner: { automatic: o } } } as unknown as SquadrantConfig;
  const make = () => createPlanner({
    stateRoot: join(dir, "state"), docsRoot: join(dir, "docs"), patrolReports: join(dir, "patrol"), config: () => config, now: () => s.now, log: () => {}, crew: (_p, id) => s.crews[id],
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.now } : undefined),
    bind: () => {}, host: () => host, intoRole: () => {}, toCommander: async (_p, t) => { s.commander.push(t); }, toOperator: (_p, _i, t) => { s.operator.push(t); }, morning: (_p, t) => { s.morning.push(t); }, crewTier: () => "alert_only",
    power: { can: true, keep: (on) => { s.awake = on; }, read: async () => s.battery },
  });
  const w = { planner: make() };
  const act = (a: object, by: object = OP) => { s.now += 1000; return w.planner.door("alpha", a, by); };
  const card = (id: string) => w.planner.board().tasks.find((t) => t.id === id)!;
  const run = () => w.planner.board().runs?.[0];
  const tick = async (ms = 1000) => {
    s.now += ms; w.planner.tick(); await new Promise((r) => setTimeout(r, 3));
    for (const id of s.playLive ? s.live.filter((l) => !card(l).holder) : []) {
      const evidence = join(dir, `live-${id}`); mkdirSync(evidence); writeFileSync(join(evidence, "review.html"), "<p>seen</p>");
      w.planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}`, cwd: root });
      await w.planner.door("alpha", { type: "report.finished", id, note: "every line holds", liveCheck: evidence, liveResult: "holds" }, cap(id));
    }
  };
  const until = async (ok: () => boolean, what = "it") => { for (let i = 0; i < 400; i++) { if (ok()) return; await tick(); } throw new Error(`${what} did not happen: ${JSON.stringify(w.planner.board().tasks.map((t) => [t.id, t.column, t.waiting, t.parked, t.setup]))}`); };
  const cap = (id: string) => ({ role: "captain", via: "mcp", task: id });
  /** The session squadrant opened comes up in a worktree of its own. */
  const up = async (id: string, code = true) => {
    await until(() => [...s.starts, ...s.live].includes(id), `the start of ${id}`);
    const wt = join(dir, id);
    git(root, "worktree", "add", "-q", "-b", `crew/${id}`, wt);
    if (code) { writeFileSync(join(wt, id), id); git(wt, "add", "-A"); git(wt, "commit", "-qm", id); }
    w.planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}`, cwd: wt });
    s.activity[taskPaneKey("alpha", id)] = "busy";
    w.planner.prompted("alpha", { task: id, text: "📨 daemon → side.open" });
  };
  const prText = join(dir, "pr.md"); writeFileSync(prText, "feat: it\n\nWhy.\n");
  const report = (id: string) => act({ type: "report.finished", id, note: `built ${id}.`, noLiveCheck: "a test", prText }, cap(id));
  const events = () => w.planner.events("alpha");
  /** Goals of cards, by title, each in the run with its go. */
  const goals = async (...plans: string[]) => {
    const n = Math.max(...plans.join(" ").match(/\d+/g)!.map(Number));
    for (let i = 1; i <= n; i++) await act({ type: "task.create", title: `Card ${i}`, difficulty: "hard", why: "x" });
    for (const [i, plan] of plans.entries()) {
      await act({ type: "goal.create", text: `Goal ${i + 1}`, horizon: "week" });
      await act({ type: "goal.order", id: `g${i + 1}`, order: plan });
      await act({ type: "goal.include", id: `g${i + 1}`, go: true });
    }
  };
  const on = () => act({ type: "mode.set", mode: "automatic" });
  return { dir, root, git, config, s, w, make, act, card, run, tick, until, cap, up, report, events, goals, on, yaml };
}


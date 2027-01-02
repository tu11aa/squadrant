// #1298: "where am I?" in plain text, built only from the board. The commander reads it out; it knows nothing else.
import type { PlannerBoard, PlannerCard, PlannerEvent, PlannerGoalView, PlannerPhase } from "@squadrant/shared";
import { dayOf, sayDay, sayDaysLeft } from "./days.js";
import { FIX_TRIES, moreWork, tabOf } from "./board.js";
import { FINDING_TRIES, MAX_ROUNDS, openOf, roundsOf } from "./rounds.js";
import { countOpen, staysOpen } from "./follow-ups.js";
import { saysLive } from "./goal-live.js";
import { planInReview } from "./plan-review.js";

export function sayAge(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

const oneLine = (s: string, max = 160) => { const l = s.replace(/\s+/g, " ").trim(); return l.length > max ? `${l.slice(0, max - 1)}…` : l; };
const SAYS = { question: "asks", dialog: "has an open dialog", plan: "plan ready", finished: "finished", "gave-up": "gave up", lost: "lost", silent: "is silent", workflow: "could not finish Done", parked: "is parked" } as const;
const ORDER = ["question", "dialog", "plan", "gave-up", "workflow", "parked", "lost", "silent", "finished"] as const;
const FACT: Partial<Record<PlannerCard["facts"][number], string>> = {
  stalled: "stalled", failed: "failed", "session-closed": "session closed, can be resumed", "pr-merged-unreported": "PR merged, nobody reported",
  overdue: "overdue", stopping: "stopping at a safe point", "not-delivered": "last message not delivered", "session-open": "its session is still open",
};
const DOING = { reopen: "reopening", close: "closing", answer: "answering its dialog", message: "sending it a message", compact: "compacting" } as const;
const saysFact = (t: PlannerCard, f: PlannerCard["facts"][number]) => (f === "action-failed" ? `${DOING[t.op!.what]} failed: ${oneLine(t.op!.failed!)}` : FACT[f]);
const LIGHT = { none: "no session", starting: "starting", working: "working", idle: "idle", needs: "needs you", stalled: "stalled", failed: "failed", closed: "session closed" } as const;

const ALL_DONE = "all its tasks are done, mark it reached?";

const PHASE = { through: "through", running: "running", ready: "can start", waits: "waits" } as const;
const inPhase = (c: PlannerPhase["cards"][number], project: string) => `${c.project === project ? "" : `${c.project}/`}${c.id} "${oneLine(c.title, 80)}"`;
/** #1342: the plan of a goal, a line per phase, as seen from this project. */
export function phaseLines(g: PlannerGoalView, project: string): string[] {
  return (g.phases ?? []).map((p) => `phase ${p.n}, ${PHASE[p.state]}: ${p.cards.map((c) => `${inPhase(c, project)}${c.through ? " ✓" : ""}`).join(", ")}${p.held ? `. ${p.held}` : ""}`);
}
/** The phase after a finished one, when it is the operator's turn to start it. */
const nextPhase = (g: PlannerGoalView) => g.phases?.find((p) => p.state === "ready" && p.n > 1);
const ofPhases = (g: PlannerGoalView, n: number): string => `phase ${n} of ${g.phases!.at(-1)!.n}`;

export function goalLine(g: PlannerGoalView, today: string): string {
  const all = g.state === "open" && g.allDone ? `; ${ALL_DONE}` : "";
  const at = g.state === "open" ? g.phases?.find((p) => p.state !== "through") : undefined;
  const phase = at ? `, ${ofPhases(g, at.n)} ${PHASE[at.state]}` : "";
  const where = g.state === "open" && g.run?.where ? `; ${g.run.where.rows.map((r) => `${r.what.toLowerCase()} ${r.state === "unknown" ? "not known" : `${r.has} of ${r.of}`}`).join(", ")}` : "";
  return `${g.id} "${oneLine(g.text)}" by ${sayDay(g.deadline, today)} (${sayDaysLeft(g.daysLeft)}), ${g.done} of ${g.linked} tasks done${g.followUps ? `, ${countOpen(g.followUps)}` : ""}${phase}${g.carried ? `, carried over ${g.carried}×` : ""}${where}${g.live ? `; live check: ${saysLive(g.live)}` : ""}${all}`;
}

function head(t: PlannerCard, b: PlannerBoard): string {
  // A captain is called what its tab is called.
  const who = !t.holder ? "" : `${t.holder.role === "captain" ? tabOf(t) : t.holder.role} `;
  const due = t.due && t.stage !== "done" ? `, due ${sayDay(t.due, b.today)}` : "";
  return `${t.step ? `${t.parent ? "step" : "phase"} ${t.step} ` : ""}${who}"${oneLine(t.title, 80)}" [${t.id}]${due}`;
}

function running(t: PlannerCard, b: PlannerBoard, depth: number): string[] {
  const kids = b.tasks.filter((k) => k.project === t.project && k.parent === t.id && k.stage !== "dropped" && k.stage !== "done")
    .sort((x, y) => (x.step ?? "").localeCompare(y.step ?? "", "en", { numeric: true }));
  return [`${"  ".repeat(depth + 1)}${head(t, b)}: ${notes(t)}`, ...kids.flatMap((k) => running(k, b, depth + 1))];
}

/** What a task that is in work is doing, in words. */
function notes(t: PlannerCard): string {
  return [...new Set([
    t.setup ? moving(t)! : t.waiting ? `waits for you: ${waitSays(t)}` : t.question ? "asked its captain" : planInReview(t) ? "its plan is being reviewed" : moreWork(t) ? `${LIGHT[t.light]}, on what you wrote` : t.finishing ? moving(t)! : t.fixing && !t.finished ? fixingNow(t) : t.finished ? "finished, its captain checks it" : t.op?.what === "compact" && !t.op.failed ? DOING.compact : LIGHT[t.light],
    ...t.facts.flatMap((f) => { const s = saysFact(t, f); return s ? [s] : []; }),
    ...(t.children ? [`${t.children.done + t.children.finished} of ${t.children.total} child tasks finished`] : []),
  ])].join(", ");
}

/** Why a card waits, in two or three words. */
const waitSays = (t: Pick<PlannerCard, "waiting" | "finishing">) => (t.waiting!.kind === "workflow" && t.finishing?.phase === "pre" ? "did not pass the steps before review" : SAYS[t.waiting!.kind]);
const SETUP_SAYS = { saved: "saved", judge: "judged", start: "session started", pickup: "picked up" } as const;
/**
 * The one line for a card that is moving to another column, with the step it is at:
 * "starting: session started (3 of 4)", "before review: Wait for CI (3 of 3)", "finishing: Merge (1 of 1)".
 */
export function moving(t: Pick<PlannerCard, "setup" | "finishing">): string | undefined {
  const at = (word: string, steps: { name: string; state: string }[]) => { const i = steps.findIndex((s) => s.state !== "ok"); return i < 0 ? word : `${word}: ${steps[i].name} (${i + 1} of ${steps.length})`; };
  if (t.setup) return at("starting", t.setup.steps.map((s) => ({ name: SETUP_SAYS[s.key], state: s.state })));
  return t.finishing && at(t.finishing.phase === "pre" ? "before review" : "finishing", t.finishing.steps);
}
const FIXING = { pre: "before review", done: "of Done", review: "while it waited for you" } as const;
/** "solves what stopped before review: Wait for CI (failure 1 of 3)", or "solves what review 2 of at most 5 found: F1 (blocker, try 2 of 3)" */
const fixingNow = (t: PlannerCard) => {
  const f = t.fixing!, r = roundsOf(t);
  if (f.below) return `takes in what changed below it: ${f.step}${t.doneWord ? "; it is done again after this" : ""}`;
  const what = f.review ? `solves what review ${r.loop} of at most ${MAX_ROUNDS} found: ${openOf(r).map((x) => `${x.id} (${x.level}, try ${x.tries} of ${FINDING_TRIES})`).join(", ")}` : `solves what stopped ${FIXING[f.phase]}: ${f.step} (failure ${f.n} of ${FIX_TRIES})`;
  return `${what}${t.doneWord ? "; Done goes on after this" : ""}`;
};
/** What the reviews left on a card: each finding that is open or got a card of its own; the rest is in the files. */
function roundLines(t: PlannerCard): string[] {
  const r = roundsOf(t);
  if (!t.lastReview) return [];
  const more = (["fixed", "noted", "allowed", "disproved"] as const).flatMap((s) => { const n = r.findings.filter((f) => f.state === s).length; return n ? [`${n} ${s === "noted" ? "minor" : s === "allowed" ? "let stand" : s}`] : []; });
  return [
    `Reviewed up to commit ${t.lastReview.sha.slice(0, 8)}, ${r.n > 1 ? `${r.n} reviews` : "1 review"}${r.findings.length ? `: ${[`${openOf(r).length} open`, ...more].join(", ")}` : ", nothing found"}`,
    ...r.findings.filter((f) => f.state === "open" || f.state === "follow-up").map((f) => `  ${f.id} ${f.level}, ${f.state === "open" ? `open after ${f.tries} of ${FINDING_TRIES} tries` : `follow-up ${f.card ?? ""}`}: ${f.where ? `${f.where}: ` : ""}${oneLine(f.what)}`),
  ];
}
/** What squadrant found when the work was reported finished. */
export function checkLines(t: Pick<PlannerCard, "finished">): string[] {
  const c = t.finished?.check;
  if (!c) return [];
  if (!c.code) return ["No code of its own", ...(c.left ? [`Left in the project's own checkout: ${c.left.says}. The session says: ${oneLine(c.left.why)}`] : [])];
  return [
    `Commit ${c.sha?.slice(0, 8)} on ${c.branch}`, ...(c.evidence === "green" ? ["Verify evidence green"] : []), ...(c.ci === "green" ? ["CI green"] : []),
    ...(c.liveCheck ? [`Live check${c.liveCheckOlder ? ", older than the last commit" : ""}: ${c.liveCheck}`] : []), ...(c.noLiveCheck ? [`No live check: ${c.noLiveCheck}`] : []),
    ...(c.prText ? [`PR text: ${c.prText}`] : []),
  ];
}

const section = (name: string, lines: string[], n = lines.length) => (lines.length ? [`${name} (${n})`, ...lines, ""] : []);

const MODE = { manual: "Manual", automatic: "Automatic" } as const;
/** t35: the mode and where its run is; nothing for a project on manual. */
function modeLines(b: PlannerBoard, p: PlannerBoard["projects"][number]): string[] {
  if (!p.mode) return [];
  const named = (g: PlannerGoalView) => `${g.id} "${oneLine(g.text, 80)}"`;
  const run = b.goals.filter((g) => g.scope === p.scope && g.state === "open" && g.run).sort((x, y) => x.run!.place - y.run!.place);
  const r = b.runs?.find((x) => x.scope === p.scope);
  const now = r && !r.endedAt ? run.find((g) => g.id === r.active) : undefined;
  const rest = run.filter((g) => g !== now && g.run!.goAt), waits = run.filter((g) => !g.run!.goAt);
  const says = p.mode.is !== "automatic" ? [] : [
    now ? `Works on ${named(now)}.` : run.length ? "Nothing in the run can move without you." : "No goal is in the run.",
    ...(rest.length ? [`Also in the run: ${rest.map(named).join(", ")}.`] : []), ...(waits.length ? [`Waits for your go: ${waits.map((g) => `${named(g)}${g.run!.waitsUntil ? ` (the safer plan runs ${g.run!.waitsUntil > b.at ? `in ${sayAge(g.run!.waitsUntil - b.at)}` : "now"} without it)` : ""}`).join(", ")}.`] : []),
    ...(r?.pausedUntil && r.pausedUntil > b.at ? [`Starts nothing new for ${sayAge(r.pausedUntil - b.at)}: ${r.pausedWhy}.`] : []),
  ];
  const patrol = b.patrol?.[p.name]?.last;
  const left = patrol?.left.length ? [`The last patrol could not solve: ${patrol.left.map((l) => `${l.task} (${l.says})`).join("; ")}.`] : [];
  return [`Mode: ${MODE[p.mode.is]}.${says.length ? ` ${says.join(" ")}` : ""}`, ...left, ...(r?.report ? [`Report of the last run: ${r.report}`] : [])];
}

export function statusText(b: PlannerBoard): string {
  const out: string[] = [];
  for (const p of b.projects) {
    const mine = b.tasks.filter((t) => t.project === p.name);
    const open = mine.filter((t) => t.stage !== "done" && t.stage !== "dropped");
    out.push(`${p.name}: ${open.length} open task${open.length === 1 ? "" : "s"}`, ...modeLines(b, p), "");

    const wait = open.filter((t) => t.waiting).sort((x, y) => ORDER.indexOf(x.waiting!.kind) - ORDER.indexOf(y.waiting!.kind) || x.waiting!.since - y.waiting!.since);
    const goals = b.goals.filter((g) => g.scope === p.scope && g.state === "open");
    out.push(...section("Waiting for you", [...wait.map((t) => {
      const w = t.waiting!;
      const pr = t.pr ? `, PR ${t.pr.number ? `#${t.pr.number} ` : ""}${t.pr.state}` : "";
      return `  ${head(t, b)} ${waitSays(t)}: ${oneLine(w.text)}${pr} (${sayAge(b.at - w.since)})${w.where ? `. Answer in ${w.where}` : ""}`;
    }), ...goals.filter((g) => g.allDone).map((g) => `  goal ${g.id} "${oneLine(g.text)}": ${ALL_DONE}${g.live ? ` Live check: ${saysLive(g.live)}.` : ""}${g.followUps ? ` ${staysOpen(g.followUps, p.name)}.` : ""}${g.leftOver ? " Its period is over: it can also be carried over or let go." : ""}`),
    ...goals.flatMap((g) => { const at = nextPhase(g); return at ? [`  goal ${g.id} "${oneLine(g.text)}": ${ofPhases(g, at.n)} can start: ${at.cards.filter((c) => c.startable).map((c) => inPhase(c, p.name)).join(", ")}`] : []; })]));

    const stuck = open.filter((t) => t.facts.includes("setup-failed"));
    out.push(...section("Could not start", stuck.map((t) => {
      const s = t.setup!.steps.find((x) => x.state === "failed")!;
      return `  ${head(t, b)}: ${s.reason} Step: ${s.key}. Retry, or put it back in the backlog.`;
    })));

    const over = open.filter((t) => t.tickets?.length && t.tickets.every((k) => k.state === "closed"));
    out.push(...section("Open, though every ticket on it is closed: done, or drop it?", over.map((t) => `  ${head(t, b)}: ${t.tickets!.map((k) => k.key).join(", ")}`)));

    const tops = open.filter((t) => !t.parent && t.stage !== "backlog" && !stuck.includes(t));
    out.push(...section("In work", tops.flatMap((t) => running(t, b, 0)), tops.length));

    const today = mine.filter((t) => t.stage === "done" && t.endedAt && dayOf(t.endedAt) === b.today);
    out.push(...section("Done today", today.map((t) => `  ${head(t, b)}${t.facts.includes("session-open") ? `: ${FACT["session-open"]}` : ""}`)));
    out.push(...section("Backlog", open.filter((t) => t.stage === "backlog" && !stuck.includes(t)).map((t) =>
      `  ${head(t, b)}${t.setup ? ": the commander judges it" : ""}${t.facts.includes("stopping") ? ": stopping at a safe point" : ""}${t.followUp?.goal && !t.goalId ? ` (follow-up of ${t.followUp.goal})` : ["captain", "crew"].includes(t.createdBy.role) ? ` (idea of a ${t.createdBy.role})` : ""}`)));

    for (const [name, h] of [["Goals today", "day"], ["Goals this week", "week"], ["Goals this month", "month"]] as const) {
      out.push(...section(name, goals.filter((g) => g.horizon === h && !g.leftOver).map((g) => `  ${goalLine(g, b.today)}`)));
    }
    out.push(...section("Left over from an earlier period: carry over or let go?", goals.filter((g) => g.leftOver && !g.allDone).map((g) => `  ${goalLine(g, b.today)}`)));
    out.push(...section("Sessions without a task: make it a task, or ignore it?", b.loose.filter((s) => s.project === p.name).map((s) => `  ${s.name} [${s.sessionId.slice(0, 8)}]: ${LIGHT[s.light]}`)));
  }
  return out.join("\n").trimEnd();
}

/** Events as lines, oldest first. */
export function eventsText(events: PlannerEvent[]): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return events.map((e) => {
    const d = new Date(e.at);
    const who = e.by.role === "operator" && e.by.via === "commander" ? `operator, through the commander: "${oneLine(e.by.word ?? "", 80)}"` : e.by.via === "automatic" ? "automatic mode" : e.by.via === "patrol" ? "patrol" : e.by.role;
    return `${dayOf(e.at)} ${two(d.getHours())}:${two(d.getMinutes())} ${e.task ?? e.goal ?? ""} ${oneLine(e.text, 200)} (${who})`;
  }).join("\n");
}

/** t94: the card its branch starts from. */
function stackLine(t: PlannerCard, b: PlannerBoard): string[] {
  const c = b.tasks.find((x) => x.project === t.project && x.id === t.stack?.on);
  return !c ? [] : [`Builds on: ${c.id} "${c.title}"${c.pr ? `, PR ${c.pr.url} (${c.pr.state})` : ""}. ${t.stack!.squash ? "That one was merged as a new commit, which this branch has to take in" : `It goes into ${t.stack!.into ?? "the base branch"} after that one`}`];
}

/** t87: where it came from, and that it is the operator's to decide while it is in no goal. */
function followUpLine(t: PlannerCard, b: PlannerBoard): string {
  const { of, goal } = t.followUp!;
  const mine = b.goals.flatMap((g) => g.followUps ?? []).find((f) => f.project === t.project && f.id === t.id);
  return goal && mine ? `Follow-up of ${goal}: ${mine.says}. The operator leaves it, moves it into the goal or drops it` : `Follow-up of ${of}${goal ? `, from the work of ${goal}` : ""}`;
}

/** One task in full, for the session that asks about it and for the operator. */
export function taskText(t: PlannerCard, b: PlannerBoard, events: PlannerEvent[]): string {
  const goal = b.goals.find((g) => g.id === t.goalId && g.scope === b.projects.find((p) => p.name === t.project)?.scope);
  const kids = b.tasks.filter((k) => k.project === t.project && k.parent === t.id);
  return [
    `${t.id} ${t.title}`,
    `Stage: ${t.column}${t.waiting ? ` (${waitSays(t)}: ${t.waiting.text})` : ""}. Session: ${LIGHT[t.light]}${tabOf(t) ? `, ${tabOf(t)}` : ""}${t.holder?.sessionId ? `, session id ${t.holder.sessionId}` : ""}`,
    ...(t.difficulty ? [`Judged ${t.difficulty}${t.difficultyWhy ? `: ${t.difficultyWhy}` : ""}`] : []),
    ...(goal ? [`Goal: ${goalLine(goal, b.today)}`] : []), ...(t.due ? [`Due: ${t.due}${t.rollovers ? ` (moved past its date ${t.rollovers}×)` : ""}`] : []),
    ...(t.doneWhen ? [`Done when: ${t.doneWhen}`] : []), ...(t.unsure ? [`Not sure: ${t.unsure.why}. Reading: ${t.unsure.reading}`] : []),
    ...(t.tells ? [`Its session is told: ${t.tells}`] : []),
    ...(t.mergedInto ? [`Merged into ${t.mergedInto}; its text, links and files are there`] : []),
    ...(t.tickets ?? []).map((k) => `Ticket: ${k.url}${k.state ? ` (${k.state})` : ""}${k.title ? ` ${k.title}` : ""}`), ...(t.pr ? [`PR: ${t.pr.url} (${t.pr.state})`] : []), ...stackLine(t, b),
    ...(t.links?.length ? ["Attached:", ...t.links.map((l) => `  ${l.title ? `${l.title}: ` : ""}${l.url}`)] : []),
    ...(t.relatedCards ?? []).map((r) => `Related: ${r.id} ${r.title} (${r.column})`),
    ...(t.files?.length ? ["Files:", ...t.files.map((f) => `  ${f.title ? `${f.title}: ` : ""}${f.path}`)] : []),
    ...(t.setup ? ["Setup:", ...t.setup.steps.map((s) => `  ${s.key} (${s.who}): ${s.state}${s.reason ? `, ${s.reason}` : ""}`)] : []),
    ...(t.plan?.note ? [`Plan: ${t.plan.note}${t.plan.path ? ` (${t.plan.path})` : ""}${t.plan.proto ? `, prototype ${t.plan.proto}` : ""}${t.plan.acceptedAt ? ", accepted" : ""}`] : []),
    ...(t.plan?.skipped ? [`Plan: builds without one: ${t.plan.skipped}`] : []),
    ...(t.plan?.handoff ? [`Handoff from planning: ${t.plan.handoff}`] : []),
    ...(t.op ? [`${t.op.failed ? "Failed" : "Under way"}: ${DOING[t.op.what]}, asked by the ${t.op.by.via === "commander" ? "operator through the commander" : t.op.by.role}${t.op.failed ? `. ${t.op.failed}` : ""}`] : []),
    ...(t.closing?.failed ? [`Failed: closing its session. ${t.closing.failed}`] : []),
    ...(t.more ? [`The operator gave it more since it last waited for them: ${t.more.words}${t.finished ? ". The finished report below is the one before that" : ""}`] : []),
    ...(t.finished ? [`Finished: ${t.finished.note}${t.finished.report ? ` (${t.finished.report})` : ""}`, ...checkLines(t).map((l) => `  ${l}`)] : []),
    ...(t.finishing ? [t.finishing.phase === "pre" ? "Its steps before review are being carried out:" : "Done is being carried out:", ...t.finishing.steps.map((s) => `  ${s.name}: ${s.state}${s.reason ? `, ${s.reason}` : ""}`)] : []),
    ...roundLines(t),
    ...(t.followUp ? [followUpLine(t, b)] : []),
    ...(t.fixing && !t.finished ? [`Its session ${fixingNow(t)}. ${oneLine(t.fixing.reason)}`] : []),
    ...(t.parked ? [`Parked: ${t.parked.reason}. Automatic mode leaves it alone until the operator does something with it`] : []),
    ...(t.decided?.length ? ["Decided for the operator:", ...t.decided.map((d) => `  ${oneLine(d.choice)} Picked: ${oneLine(d.picked)}. Why: ${oneLine(d.why)}${d.undo ? ` To undo: ${oneLine(d.undo)}` : ""}`)] : []),
    ...(t.doneWord ? [`${t.doneWord.by.via === "automatic" ? "Automatic mode" : "The operator"} said done: ${t.doneWord.ran ? "it is done again when the steps before review are through. The steps of Done do not run a second time" : "Done goes on by itself when the steps before review are through"}.`] : []),
    ...(kids.length ? ["Child tasks:", ...kids.map((k) => `  ${head(k, b)}: ${k.stage === "planning" || k.stage === "progress" ? notes(k) : k.stage}`)] : []),
    ...(t.messages.at(-1) ? [`Last message to the session: ${t.messages.at(-1)!.kind}, ${t.messages.at(-1)!.state}${t.messages.at(-1)!.reason ? ` (${t.messages.at(-1)!.reason})` : ""}`] : []),
    "", t.text, "", "History:", eventsText(events),
  ].join("\n");
}

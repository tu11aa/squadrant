// t86: the rounds of the review of a card. The reviewers only say what they found; here is what follows from it: what goes
// back to the session, what becomes a card of its own and what stops the card. Pure; the engine is the only writer.
import { FINDING_LEVELS, type PlannerFinding, type PlannerFindingLevel, type PlannerRounds, type PlannerTask } from "@squadrant/shared";

/** A finding is sent to the session this often; still open after that, a bug gets a card of its own and a blocker waits for the operator. */
export const FINDING_TRIES = 3;
/** From this review on nothing goes back to the session. */
export const MAX_ROUNDS = 5;

/** What the second agent, which tries to disprove the blockers, says about one. */
export interface SecondWord { verdict: "stands" | "bug" | "minor" | "wrong"; says: string }
export interface FoundSaid { level: PlannerFindingLevel; caseOf?: string; where: string; what: string; check?: string; second?: SecondWord }
export interface EarlierSaid { id: string; state: "fixed" | "open" | "allowed"; says?: string; second?: SecondWord }
/** One review as the reviewers gave it: nothing in it is counted or decided. */
export interface RoundSaid { by: string; card: string; notes: string; safe?: boolean; unsafe?: string; /** Only what changed since this commit was read. */ since?: string; earlier: EarlierSaid[]; found: FoundSaid[]; /** Nothing changed since the last one passed: no agent read anything. */ same?: true }

export interface Round {
  rounds: PlannerRounds;
  /** `ok`: nothing has to go back. `back`: `back` goes to the session. `stop`: `blockers` wait for the operator. */
  end: "ok" | "back" | "stop";
  back: PlannerFinding[];
  blockers: PlannerFinding[];
  /** These get a card of their own now. */
  follow: PlannerFinding[];
  /** Everything this round said something about. */
  looked: PlannerFinding[];
}

const byLevel = (a: PlannerFinding, b: PlannerFinding) => FINDING_LEVELS.indexOf(a.level) - FINDING_LEVELS.indexOf(b.level);
/** The most serious first. */
export const openOf = (r: PlannerRounds): PlannerFinding[] => r.findings.filter((f) => f.state === "open").sort(byLevel);
/** The finding a chain of "case of" begins with: they have one cause. */
export function rootOf(r: PlannerRounds, f: PlannerFinding): PlannerFinding {
  const up = f.caseOf ? r.findings.find((x) => x.id === f.caseOf) : undefined;
  return up ? rootOf(r, up) : f;
}

/** "src/a.ts:3, also src/b.ts:8: what is wrong. CHECK: how to see it": its places, the words and the check. */
export function findingParts(line: string): Pick<FoundSaid, "where" | "what" | "check"> {
  const c = line.search(/\bCHECK:/);
  const text = (c < 0 ? line : line.slice(0, c)).trim(), check = c < 0 ? "" : line.slice(c + 6).trim();
  const m = /^([^\n]{1,600}?):\s+([^]+)$/.exec(text);
  // The words before the first colon are places only when each of them looks like one.
  const place = m && m[1].split(/,\s*(?:also\s+)?|\s+and\s+/).every((p) => /^`?[^\s`]*[./:][^\s`]*`?$/.test(p.trim()));
  return { where: place ? m[1] : "", what: place ? m[2] : text, ...(check ? { check } : {}) };
}

/** The rounds of a card. One that was reviewed before t86 has its findings as plain text: open bugs that were sent once. */
export function roundsOf(t: Pick<PlannerTask, "rounds" | "lastReview">): PlannerRounds {
  if (t.rounds) return t.rounds;
  const l = t.lastReview, old = l?.findings ?? [];
  if (!l || !old.length) return { n: 0, loop: 0, findings: [] };
  return { n: 1, loop: 1, findings: old.map((line, i) => ({ id: `F${i + 1}`, level: "bug", ...findingParts(line), round: 1, at: l.at, tries: 1, state: "open" })) };
}

/** The count begins again: the operator answered, the work was sent back, or every step passed. */
export const againFrom = (r: PlannerRounds | undefined): PlannerRounds | undefined =>
  r && { ...r, loop: 0, findings: r.findings.map((f) => (f.state === "open" ? { ...f, tries: 0 } : f)) };

/** `operatorAt`: when the operator last typed or did something on the card. */
export function playRound(was: PlannerRounds | undefined, said: RoundSaid, o: { at: number; operatorAt?: number }): Round {
  const n = (was?.n ?? 0) + 1, loop = (was?.loop ?? 0) + 1;
  const all = (was?.findings ?? []).map((f) => ({ ...f }));
  const looked: PlannerFinding[] = [];
  /** A second agent looked at a blocker. */
  const second = (f: PlannerFinding, w: SecondWord | undefined): void => {
    if (!w || f.level !== "blocker") return;
    if (w.verdict === "stands") { f.says = `${f.says ? `${f.says}\n` : ""}A second agent looked, and it stands: ${w.says}`; return; }
    f.says = `A second agent ${w.verdict === "wrong" ? "disproved it" : `calls it ${w.verdict === "bug" ? "a bug" : "minor"}`}: ${w.says}`;
    if (w.verdict === "wrong") f.state = "disproved"; else f.level = w.verdict;
    if (w.verdict === "minor") f.state = "noted";
  };
  for (const f of all) {
    if (f.state !== "open") continue;
    looked.push(f);
    const e = said.earlier.find((x) => x.id === f.id);
    // The builder can edit its own card. What it writes there does not get a blocker past the operator.
    const allowed = e?.state === "allowed" && (f.level !== "blocker" || (o.operatorAt ?? 0) > f.at);
    if (e?.state === "fixed" || allowed) { f.state = allowed ? "allowed" : "fixed"; if (e?.says) f.says = e.says; else delete f.says; continue; }
    f.says = !e ? "The reviewer did not say if it is solved." : e.state === "allowed" ? "The card lets it stand, but only the operator can say so for a blocker, and they did nothing on this card since it was found." : e.says ?? f.says;
    if (!f.says) delete f.says;
    second(f, e?.second);
  }
  const known = new Set(all.map((f) => f.id));
  let last = Math.max(0, ...all.map((f) => Number(f.id.slice(1))));
  for (const { level, caseOf, where, what, check, second: w } of said.found) {
    const f: PlannerFinding = { id: `F${++last}`, level, where, what, ...(check ? { check } : {}), round: n, at: o.at, tries: 0, state: level === "minor" ? "noted" : "open", ...(caseOf && known.has(caseOf) ? { caseOf } : {}) };
    second(f, w);
    all.push(f); looked.push(f);
  }
  const rounds: PlannerRounds = { n, loop, findings: all };
  const over = loop >= MAX_ROUNDS;
  const open = openOf(rounds);
  const follow = open.filter((f) => f.level === "bug" && (over || f.tries >= FINDING_TRIES || (f.caseOf && f.round === n)));
  for (const f of follow) f.state = "follow-up";
  const blockers = open.filter((f) => f.level === "blocker" && (over || f.tries >= FINDING_TRIES));
  const back = blockers.length ? [] : openOf(rounds);
  for (const f of back) f.tries++;
  return { rounds, end: blockers.length ? "stop" : back.length ? "back" : "ok", back, blockers, follow, looked };
}

// ── in words ─────────────────────────────────────────────────────────────────

const count = (l: PlannerFinding[]) => FINDING_LEVELS.flatMap((level) => { const n = l.filter((f) => f.level === level).length; return n ? [`${n} ${level}${n > 1 && level !== "minor" ? "s" : ""}`] : []; }).join(" and ");
const tried = (n: number) => `${n} ${n === 1 ? "try" : "tries"}`;
export const afterSays = (r: Pick<Round, "rounds" | "blockers">): string => (r.rounds.loop >= MAX_ROUNDS ? `after ${r.rounds.loop} reviews` : `after ${tried(FINDING_TRIES)}`);

/** One line for the history. */
export function roundSays(r: Round): string {
  const at = (state: PlannerFinding["state"]) => r.looked.filter((f) => f.state === state);
  const cards = [...new Set(r.follow.flatMap((f) => (f.card ? [f.card] : [])))];
  const some = (l: PlannerFinding[], word: string) => (l.length ? [`${l.length} ${word}`] : []);
  const parts = [
    ...(r.back.length ? [`${count(r.back)} sent back`] : []),
    ...(r.blockers.length ? [`${count(r.blockers)} still open ${afterSays(r)}`] : []),
    ...some(at("fixed"), "fixed"),
    ...some(r.follow, `follow-up${r.follow.length > 1 ? "s" : ""}${cards.length ? ` (${cards.join(", ")})` : ""}`),
    ...some(at("disproved"), "disproved"), ...some(at("allowed"), "let stand"), ...some(at("noted"), "minor"),
  ];
  return `Review ${r.rounds.n}: ${parts.join(", ") || "nothing found"}`;
}

const LEVEL: Record<PlannerFindingLevel, string> = { blocker: "Blocker", bug: "Bug", minor: "Minor" };
/** A finding whole, as a session or a card reads it. */
export const findingSays = (f: PlannerFinding): string => [
  `${f.id} [${f.level}${f.caseOf ? `, case of ${f.caseOf}` : ""}] ${f.where ? `${f.where}: ` : ""}${f.what}`,
  ...(f.check ? [`How to check: ${f.check}`] : []),
  ...(f.says ? [`Last word: ${f.says}`] : []),
].join("\n");

function became(f: PlannerFinding, r: Round): string {
  switch (f.state) {
    case "open": return r.end === "stop" ? (r.blockers.includes(f) ? `still open ${afterSays(r)}: it waits for the operator` : "open; not sent back while a blocker waits for the operator") : `sent back, try ${f.tries} of ${FINDING_TRIES}`;
    case "follow-up": return `follow-up${f.card ? `, card ${f.card}` : ""}, ${f.tries ? `after ${tried(f.tries)}` : f.caseOf ? "as it is another place of an earlier finding" : "as this was the last review"}`;
    case "noted": return "written down; it sends nothing back";
    case "allowed": return "the card lets it stand";
    default: return f.state;
  }
}

/** The file of a round: everything the reviewers said, whole. */
export function roundText(i: { task: Pick<PlannerTask, "id" | "title">; round: Round; said: RoundSaid; sha: string; at: number }): string {
  const { round: r, said } = i, { n } = r.rounds;
  const one = (f: PlannerFinding) => [
    `### ${f.id} ${LEVEL[f.level]}${f.caseOf ? `, case of ${f.caseOf}` : ""}${f.round < n ? `, found in review ${f.round}` : ""}: ${became(f, r)}`, "",
    ...(f.where ? [`Where: ${f.where}`, ""] : []), f.what,
    ...(f.check ? ["", `How to check: ${f.check}`] : []), ...(f.says ? ["", f.says] : []), "",
  ];
  const list = (head: string, l: PlannerFinding[]) => (l.length ? [`## ${head}`, "", ...l.sort(byLevel).flatMap(one)] : []);
  return [
    `# Review ${n} of ${i.task.id} "${i.task.title}"`, "",
    `${new Date(i.at).toLocaleString("sv-SE").slice(0, 16)}, by ${said.by}. Read: ${said.since ? `${said.since.slice(0, 8)}..${i.sha.slice(0, 8)}` : `everything up to ${i.sha.slice(0, 8)}`}.`, "",
    `${roundSays(r)}. ${r.end === "back" ? `Review ${r.rounds.loop} of at most ${MAX_ROUNDS}.` : r.end === "stop" ? "The card waits for the operator." : "The steps go on."}`, "",
    ...list("Earlier findings", r.looked.filter((f) => f.round < n)), ...list("New findings", r.looked.filter((f) => f.round === n)),
    ...(said.notes ? ["## Notes for the next review", "", said.notes] : []),
  ].join("\n");
}

const cutLine = (s: string, max: number) => { const l = s.replace(/\s+/g, " ").trim(); return l.length > max ? `${l.slice(0, max - 1)}…` : l; };
/** Short, for the card and a notice: what is open, the most serious first. The whole is in the file. */
export const openSays = (r: Round): string => {
  const l = r.end === "stop" ? r.blockers : r.back, [f] = l;
  return `${count(l)} open${r.end === "stop" ? ` ${afterSays(r)}` : ""}. ${l.length > 1 ? "First: " : ""}${f.id} ${f.where ? `${cutLine(f.where, 120)}: ` : ""}${cutLine(f.what, 240)}`;
};
/** What the session has to solve, whole. */
export const listSays = (l: PlannerFinding[]): string => l.map(findingSays).join("\n\n");

/** A follow-up card for a finding: what the first line says is its title. */
export const followUpTitle = (of: string, f: PlannerFinding): string => `Follow-up of ${of}: ${cutLine(f.what.split("\n")[0], 90).replace(/[.:;,]+$/, "")}`;
export const followUpText = (r: PlannerRounds, f: PlannerFinding): string => [
  `${f.where ? `Where: ${f.where}\n\n` : ""}${f.what}`,
  ...(f.check ? [`How to check: ${f.check}`] : []), ...(f.says ? [`The last word of the review: ${f.says}`] : []),
  `This is ${f.id}, found in review ${f.round}${f.caseOf ? `, another place of ${f.caseOf} ("${cutLine(r.findings.find((x) => x.id === f.caseOf)?.what ?? "", 120)}")` : ""}. ${f.tries ? `Its session tried ${f.tries === 1 ? "once" : `${f.tries} times`} to solve it.` : "Its session was not asked to solve it."}`,
].join("\n\n");
/** The files a finding names. */
export const filesOf = (f: PlannerFinding): string[] => [...new Set(f.where.split(/[\s,`]+/).map((p) => p.replace(/:.*$/, "")).filter((p) => /\w\.\w+$/.test(p)))];

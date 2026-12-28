// t57: the review of a plan by a fresh agent, before automatic mode accepts it: what it is asked, what its answer
// means, and what follows for the card. Pure; the CLI runs the agent.
import type { PlannerPlanReview, PlannerTask } from "@squadrant/shared";
import { answerForm, cardLines, cut, MAX_PART, reviewRules, verdictOf, type ReviewCard } from "./review.js";

/** This many plans of one card turned down, or reviews without an answer, and the operator decides. */
export const MAX_PLAN_REVIEWS = 3;
/** How long after a review without an answer the next one is tried. */
export const REVIEW_AGAIN_MS = 10 * 60_000;

/** `state`: `missed` when the agent gave no answer that can be used. */
export type PlanReviewResult = { state: "passed" | "failed" | "operator" | "missed"; by?: string; findings?: string[] };

export function planReviewPrompt(i: { card: ReviewCard & { plan: string }; goal?: string; before?: string[]; tag: string }): string {
  const { card } = i;
  return [
    "You review the plan of a task before anything is built. The operator is away and automatic mode accepts the plan when you pass it. You are fresh: you did not write it. You only read; change nothing and run nothing that writes.",
    "The working directory holds the project as it is now. Check what the plan claims about the code there; read the files you need.",
    "",
    "Fail it only for one of these:",
    "- a requirement of the card or of its \"done when\" line is missing from the plan, or the plan contradicts it",
    "- the plan rests on something that is not true in the code",
    "- it does more than the card asks for",
    "- it makes a choice that is the operator's (what they see, what it costs, what others get) without naming it as a decision",
    "Taste, style, another way that would work too, and detail that the building settles do not fail it. A recorded decision was made for the operator; do not fail the plan for following it.",
    "",
    "Leave it to the operator only for one of these: the card says that they must see or accept it before anything is built, or the plan does something that cannot be undone or lies outside the card (deleting data, a release, a forced push, a shared database, spending money).",
    "",
    ...reviewRules(i.tag),
    ...answerForm([["PASS", "When the plan can be built, the last line is:"], ["FAIL", "When it must change first, these lines, the most serious finding first, one line each, short:", "<what is missing, wrong or too much, and where in the plan or the code>"], ["OPERATOR", "When only the operator may accept it, these lines:", "<why>"]]),
    "",
    `<data-${i.tag}>`,
    ...(i.goal ? [`## The goal it belongs to: ${i.goal}`, ""] : []),
    ...cardLines(card),
    ...(i.before?.length ? ["", "## What the review of the plan before this one found", ...i.before.map((f) => `- ${f}`)] : []),
    "", "## The plan to review", cut(card.plan, MAX_PART * 4, "the plan goes on; read its file"),
    `</data-${i.tag}>`,
  ].join("\n");
}

export function planReviewResult(answer: string, by: string): PlanReviewResult {
  const v = verdictOf(answer, ["PASS", "FAIL", "OPERATOR"]);
  if (!v) return { state: "missed", by, findings: ["the agent did not answer in the form it was asked for"] };
  if (v.word === "PASS") return { state: "passed", by };
  if (!v.found.length) return { state: "missed", by, findings: [`the agent said ${v.word} and named nothing`] };
  return { state: v.word === "FAIL" ? "failed" : "operator", by, findings: v.found };
}

/** The review of the plan that waits now; one of an earlier plan does not count for it. */
export const reviewOf = (t: PlannerTask): PlannerPlanReview | undefined => (t.planReview?.plan === t.plan?.at ? t.planReview : undefined);
/** Its plan waits and the review of it runs or is tried again: nothing is asked of the operator, nor of its session. */
export const planInReview = (t: PlannerTask): boolean => t.stage === "planning" && !!t.plan && !t.plan.acceptedAt && !t.more && !t.parked && ["running", "missed"].includes(reviewOf(t)?.state ?? "");

type PlanStep = { do: "accept" | "review" } | { do: "park"; reason: string };
/** What automatic mode does with a plan that waits. */
export function planStep(t: PlannerTask, now: number): PlanStep | undefined {
  const r = reviewOf(t), says = (r?.findings?.join(" ") ?? "").replace(/\.+$/, "");
  switch (r?.state) {
    case "running": return undefined;
    case "passed": return { do: "accept" };
    case "operator": return { do: "park", reason: `its plan needs your yes: ${says}` };
    case "failed": return { do: "park", reason: `the review turned its plan down ${r.failed} times. Last: ${says}` };
    case "missed":
      if (r.missed >= MAX_PLAN_REVIEWS) return { do: "park", reason: `its plan could not be reviewed (${r.missed} tries). Last: ${says}` };
      return now - r.at < REVIEW_AGAIN_MS ? undefined : { do: "review" };
    default: return { do: "review" };
  }
}

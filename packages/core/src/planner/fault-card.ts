// What Patrol may do by itself with a card it made for a fault. The door asks this before it lets `via: "patrol"`
// accept a plan or say done, and the board shows the answer to the operator when the card waits for them.
import type { PlannerTask } from "@squadrant/shared";

const notPatrols = (t: PlannerTask): string | undefined =>
  !t.fault || t.parent ? "Patrol decides only for cards it made for a fault"
    : t.fault.yours ? "you decided something about this fix, so it is yours to end" : undefined;

/** Why Patrol may not accept the plan that waits. Undefined: it may. */
export function whyNotAccept(t: PlannerTask): string | undefined {
  const no = notPatrols(t);
  if (no) return no;
  if (t.plan?.danger && !t.plan.acceptedAt) return `dangerous, ${t.plan.danger}`;
  if (t.fault!.called) return `its healer said before: ${t.fault!.called}`;
  if (t.fault!.cause !== "found") return "the cause is not known";
  if (!t.plan || t.plan.acceptedAt) return "no plan waits";
  return t.plan.safe ? undefined : "its plan has no verdict";
}

/** Why Patrol may not say done. Two that did not build it have to call it safe: the look at the changed files, and the reviewer. */
export function whyNotDone(t: PlannerTask): string | undefined {
  const no = notPatrols(t);
  if (no) return no;
  if (t.plan?.acceptedBy !== "patrol") return "Patrol did not accept its plan";
  const c = t.finished?.check, r = t.lastReview;
  if (!t.finished) return "it is not reported finished";
  if (!c) return "squadrant did not check the work";
  if (!c.code) return "there is no fix: nothing was changed";
  if (c.evidence !== "green") return "verify did not run";
  if (!c.dangers) return "the changed files were not held against the dangerous list";
  if (c.dangers.length) return `dangerous, ${c.dangers.join("; ")}`;
  if (!t.finished.reviewed) return "no fresh agent reviewed it";
  if (r?.sha !== c.sha) return "the review was of another commit";
  // t86: the work went on without these.
  const left = (t.rounds?.findings ?? []).filter((f) => f.state === "follow-up");
  if (left.length) return `its reviews left ${left.length === 1 ? "a bug" : `${left.length} bugs`} open: ${[...new Set(left.map((f) => f.card ?? f.id))].join(", ")}`;
  return r?.safe ? undefined : `the reviewer does not call it safe: ${r?.unsafe ?? "it did not say"}`;
}

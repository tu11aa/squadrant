// t35: puts the standard review step into a project's done.yaml. The file is the operator's: every other byte stays,
// the result has to load, and the file as it was is kept beside it.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomicSync } from "@squadrant/shared";
import { loadWorkflow, workflowPath } from "./workflow.js";

/** `SQUADRANT_CLI`: the CLI of the daemon that runs the step, which need not be the one on the PATH. */
export const REVIEW_COMMAND = '"${SQUADRANT_CLI:-squadrant}" task review';

const stepLines = (indent: string) => [
  `${indent}- name: Review by a fresh agent`,
  `${indent}  run: ${JSON.stringify(REVIEW_COMMAND)}`,
  `${indent}  timeout: 20m`,
  `${indent}  review: true`,
];

/** The new text of the file. */
function withReview(text: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^pre-done:/.test(l));
  if (at >= 0) {
    if (!/^pre-done:\s*(#.*)?$/.test(lines[at])) throw new Error("its 'pre-done:' list is written on one line; add the review step by hand");
    const first = lines.slice(at + 1).find((l) => /^\s*-(\s|$)/.test(l));
    lines.splice(at + 1, 0, ...stepLines(/^\s*/.exec(first ?? "  ")![0]));
    return lines.join(eol);
  }
  const rest = lines.filter((l) => !/^workflow:\s*ignore\s*(#.*)?$/.test(l)).join(eol);
  return `${rest}${rest && !rest.endsWith(eol) ? eol : ""}${["pre-done:", ...stepLines("  ")].join(eol)}${eol}`;
}

export function addReviewStep(docsRoot: string, project: string): string {
  const file = workflowPath(docsRoot, project);
  const current = loadWorkflow(docsRoot, project); // a file that cannot be read is the operator's to mend first
  if (current?.pre?.some((s) => s.review)) return `${file} has a review step already.`;
  const was = existsSync(file) ? readFileSync(file, "utf-8") : undefined;
  let next: string;
  try { next = withReview(was ?? ""); } catch (e) { throw new Error(`${file}: ${(e as Error).message}`); }
  mkdirSync(dirname(file), { recursive: true });
  if (was !== undefined) writeFileAtomicSync(`${file}.bak`, was);
  writeFileAtomicSync(file, next);
  try {
    if (!loadWorkflow(docsRoot, project)?.pre?.some((s) => s.review)) throw new Error("the step is not there after writing it");
  } catch (e) {
    writeFileAtomicSync(file, was ?? "");
    throw new Error(`${file} was left as it was: ${(e as Error).message}`);
  }
  return `The review step is in ${file}, first under 'pre-done:'.${was !== undefined ? ` The file as it was: ${file}.bak` : ""}`;
}

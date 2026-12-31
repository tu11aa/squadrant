// packages/cli/src/commands/live-check.ts
//
// `squadrant live-check page <folder>` (t100): makes the one page the operator opens to review a live check.
// Touches no daemon and no config: it reads and writes in that folder only.
import { Command } from "commander";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { newRun } from "@squadrant/shared";
import { NoPage, STATUSES, writeReviewPage } from "../lib/live-check-page.js";

/** Shipped with this build (`<root>/dist/index.js`), so the page always fits the command that fills it. */
const template = () => join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "skills", "live-check", "templates", "review.html");

/** What review.json looks like; the live-check skill explains each field. */
export const EXAMPLE = {
  title: "The board opens a card", build: "abc1234", result: "8 of 9 hold. The list stays empty after a reload.", setup: "A dev daemon from this branch, headless Chrome.",
  checks: [
    { area: "Board", title: "A card opens", status: "pass", saw: "The drawer shows its text.", pictures: ["shots/card.png"] },
    { area: "Board", title: "The list after a reload", status: "fail", saw: "Nothing is listed.", defects: [1], fail: { expected: "3 cards", found: "0 cards", where: "check.mjs:41", repeat: "node check.mjs" } },
  ],
  defects: ["The list is empty after a reload"], notCovered: ["Safari"], files: ["server.log"],
};

export const liveCheckCommand = new Command("live-check").description("The review page of a live check");

liveCheckCommand
  .command("run <folder>")
  .description("Make the folder of a new run inside the folder of a live check and print it; earlier runs stay")
  .action((folder: string) => { console.log(newRun(resolve(folder))); });

liveCheckCommand
  .command("page <folder>")
  .description("Make review.html from review.json in the folder of a run, with its pictures and logs inside; given the folder that holds the runs, the newest one")
  .addHelpText("after", `
By hand, run 'squadrant live-check run <folder>' first and write review.json in the folder it prints, so that an earlier run stays.

review.json:
${JSON.stringify(EXAMPLE, null, 2)}

Needed: title, build, result, checks. status: ${STATUSES.join(", ")} ("ask": a question only the operator can answer).
A fail needs expected and found. Every .md file of the folder is added as a log, other files when "files" names them.
The live-check skill has the rest, and checks.mjs, which writes review.json for a check script.`)
  .action((folder: string) => {
    try {
      const p = writeReviewPage(resolve(folder), template());
      const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
      console.log(`${p.page}\n${n(p.checks, "check")}, ${n(p.pictures, "picture")}${p.others ? ` (${p.others} that no check names, under "Other pictures")` : ""}, ${(p.bytes / 1e6).toFixed(1)} MB`);
    } catch (e) {
      if (!(e instanceof NoPage)) throw e;
      process.stderr.write(`${e.message}\n`);
      process.exitCode = 1;
    }
  });

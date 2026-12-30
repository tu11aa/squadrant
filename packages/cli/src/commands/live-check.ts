// packages/cli/src/commands/live-check.ts
//
// `squadrant live-check page <folder>` (t100): makes the one page the operator opens to review a live check.
// Touches no daemon and no config: it reads and writes in that folder only.
import { Command } from "commander";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NoPage, writeReviewPage } from "../lib/live-check-page.js";

/** Shipped with this build (`<root>/dist/index.js`), so the page always fits the command that fills it. */
const template = () => join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "skills", "live-check", "templates", "review.html");

export const liveCheckCommand = new Command("live-check").description("The review page of a live check");

liveCheckCommand
  .command("page <folder>")
  .description("Make review.html from review.json in the folder of a live check, with its pictures and logs inside (format: the live-check skill)")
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

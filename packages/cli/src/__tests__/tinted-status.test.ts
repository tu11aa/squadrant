// t67: in a terminal the status says what a goal's live check found in its colour, and changes no other word.
import chalk from "chalk";
import { afterEach, expect, it } from "vitest";
import { tinted } from "../commands/task.js";

const level = chalk.level;
afterEach(() => { chalk.level = level; });

it("colours the result, and nothing where there is no colour or no result", () => {
  const text = "all its tasks are done, mark it reached? Live check: does not hold.\n  g1; live check: partly; g2; live check: holds; g3; live check: no result given; it holds";
  chalk.level = 0;
  expect(tinted(text)).toBe(text);
  chalk.level = 1;
  expect(tinted(text)).toBe(text.replace("does not hold", "\u001b[31mdoes not hold\u001b[39m").replace("partly", "\u001b[33mpartly\u001b[39m").replace("check: holds", "check: \u001b[32mholds\u001b[39m"));
});

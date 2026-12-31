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

it("leaves the words of a card, a goal or a question alone, whatever they say", () => {
  chalk.level = 1;
  for (const text of ["Live check: Partly done", "LIVE CHECK: HOLDS", 't1 "Live check: Holds the lock"', 't2 "live check: holds up the run"', 'g1 "a goal; live check: holdsomething"', "live check: partly", "? Live check: partly covered"]) expect(tinted(text)).toBe(text);
});
it("colours the result also when more work came after the check", () => {
  chalk.level = 1;
  expect(tinted("mark it reached? Live check: holds, made before its last cards.")).toContain("\u001b[32mholds\u001b[39m, made");
  expect(tinted("0 of 1 tasks done; live check: partly\n")).toContain("\u001b[33mpartly\u001b[39m\n");
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { ownPatrolPath, RUNS_ALONE } from "@squadrant/patrol";
import { patrolScript } from "../launchd.js";

it("launchd runs Patrol's own copy: made once from the installed build, and never replaced here", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "script-")), beside = path.join(root, "patrol.js"), own = ownPatrolPath(root);
  expect(patrolScript(beside, root)).toBeUndefined();
  fs.writeFileSync(beside, "an old build, which needs the packages beside it");
  expect(patrolScript(beside, root)).toBe(beside);
  fs.writeFileSync(beside, `// ${RUNS_ALONE} 1`);
  expect(patrolScript(beside, root)).toBe(own);
  fs.writeFileSync(beside, `// ${RUNS_ALONE} 2`);
  expect(patrolScript(beside, root)).toBe(own);
  expect(fs.readFileSync(own, "utf-8")).toMatch(/ 1$/);
  // A build that has no Patrol at all does not end it.
  fs.rmSync(beside);
  expect(patrolScript(beside, root)).toBe(own);
});

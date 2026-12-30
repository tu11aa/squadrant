import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { ownPatrolPath, RUNS_ALONE } from "@squadrant/patrol";
import { adoptPatrol } from "../own-patrol.js";

let root: string, from: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "own-")); from = path.join(root, "patrol.js"); });
/** A Patrol that looks once, as the real one does: it writes its run state beside the config it is given. */
const LOOKS = `import fs from "node:fs"; import path from "node:path"; const d = path.join(path.dirname(process.env.SQUADRANT_CONFIG), "state", "patrol"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "run-state.json"), "{}");`;
const take = (code: string) => { fs.writeFileSync(from, `// ${RUNS_ALONE}\n${code}`); return adoptPatrol({ from, nodeBin: process.execPath, stateRoot: root }); };
const own = () => fs.readFileSync(ownPatrolPath(root), "utf-8");

it("takes one that runs, and leaves nothing else behind", () => {
  expect(take(LOOKS)).toBeUndefined();
  expect(own()).toContain(LOOKS);
  expect(fs.readdirSync(path.dirname(ownPatrolPath(root)))).toEqual(["patrol.mjs"]);
});
it("keeps the copy of before when the new one breaks, ends early, or needs a package that is not beside it", () => {
  take(`${LOOKS} // good`);
  expect(take("throw new Error('boom')")).toMatch(/exit code 1[\s\S]*boom/);
  expect(take("process.exit(0)")).toMatch(/without having looked/);
  expect(take('import "a-package-of-npm"')).toMatch(/a-package-of-npm/);
  fs.rmSync(from);
  expect(adoptPatrol({ from, nodeBin: process.execPath, stateRoot: root })).toMatch(/is missing/);
  expect(own()).toContain("// good");
});
it("leaves a build from before the copy alone: it cannot run on its own", () => {
  fs.writeFileSync(from, 'import "chalk"');
  expect(adoptPatrol({ from, nodeBin: process.execPath, stateRoot: root })).toBeUndefined();
  expect(fs.existsSync(ownPatrolPath(root))).toBe(false);
});

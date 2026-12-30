import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { codeOf, runningVersion } from "../running-version.js";

it("the installed build runs when it has the same daemon, also after the folder was swapped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "running-"));
  const file = path.join(dir, "squadrantd.js");
  fs.writeFileSync(file, "daemon 1");
  const code = codeOf(file), says = () => runningVersion("1.0.0", () => "1.0.1", code, file);
  const swap = (text: string) => { fs.writeFileSync(`${file}.next`, text); fs.renameSync(`${file}.next`, file); };
  swap("daemon 1");
  expect(says()).toBe("1.0.1");
  swap("daemon 2");
  expect(says()).toBe("1.0.0");
  fs.rmSync(file);
  expect(says()).toBe("1.0.0");
});

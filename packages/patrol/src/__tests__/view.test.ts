import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { patrolStatus } from "../index.js";

const status = (autoFix: boolean, why?: string) => patrolStatus({
  stateRoot: fs.mkdtempSync(path.join(os.tmpdir(), "patrol-view-")), on: true, everyMinutes: 30, faults: [], limits: { healers: 1, perDay: 5, autoFix },
  healing: { project: "squadrant", atWork: 1, today: 1, ...(why ? { why } : {}) },
});

describe("auto fix in the status", () => {
  it("says it is off at once, and not a run after it is on again", () => {
    expect(status(false).healing?.why).toBe("auto fix is off");
    expect(status(true, "auto fix is off").healing?.why).toBeUndefined();
    expect(status(true, "there is no network").healing?.why).toBe("there is no network");
  });
});

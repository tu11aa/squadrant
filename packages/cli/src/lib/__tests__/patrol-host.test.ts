import { describe, expect, it } from "vitest";
import { daemonJobLabel, UPDATING } from "../patrol-host.js";

describe("the daemon a run may restart", () => {
  it("is the machine's, or the one a test names; a dev state without a name has none", () => {
    expect(daemonJobLabel({}, false)).toBe("com.squadrant.daemon");
    expect(daemonJobLabel({}, true)).toBeUndefined();
    expect(daemonJobLabel({ SQUADRANT_PATROL_DAEMON_LABEL: "com.squadrant.test" }, true)).toBe("com.squadrant.test");
  });
});

describe("an update or a restart under way", () => {
  it("is squadrant's own, or a package manager installing it", () => {
    for (const c of ["node /x/squadrant update", "squadrant heal daemon", "npm i -g squadrant@latest", "pnpm add -g squadrant"]) expect(UPDATING.test(c)).toBe(true);
    for (const c of ["node /x/dist/squadrantd.js", "npm i -g typescript", "squadrant patrol list"]) expect(UPDATING.test(c)).toBe(false);
  });
});

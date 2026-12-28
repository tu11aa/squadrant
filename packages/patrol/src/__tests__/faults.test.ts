import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { FaultEntry } from "@squadrant/shared";
import { createFaults, fingerprint, listRange } from "../index.js";

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-10T12:00:00Z");
let root: string;
let faults: ReturnType<typeof createFaults>;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-faults-"));
  faults = createFaults(root);
});

const crash = (over: Partial<FaultEntry> = {}): FaultEntry => ({
  at: NOW, area: "hooks", what: "the stop hook failed",
  error: { name: "TypeError", message: "Cannot read properties of undefined (reading 'x')", stack: "TypeError: x\n    at readPayload (/usr/lib/node_modules/squadrant/dist/index.js:120:3)" },
  ...over,
});
const line = (over: Partial<FaultEntry> = {}): FaultEntry => ({ at: NOW, area: "agents", what: "answer of crew-12 could not be read at /tmp/a/b.json", ...over });

describe("fingerprint", () => {
  it("leaves out ids, paths, numbers and line numbers", () => {
    expect(fingerprint(line())).toBe(fingerprint(line({ what: "answer of crew-3 could not be read at /var/x/9f8e7d6c-1234-4bcd-9abc-000000000000.json" })));
    const moved = crash();
    moved.error!.stack = "TypeError: x\n    at readPayload (/other/place/dist/index.js:999:9)";
    expect(fingerprint(crash())).toBe(fingerprint(moved));
  });
  it("is the same from the CLI's bundle and from the daemon's", () => {
    const at = (file: string) => line({ error: { name: "SyntaxError", message: "bad", stack: `SyntaxError: bad\n    at JSON.parse (<anonymous>)\n    at readFromCursor (file:///x/dist/${file}:10:2)` } });
    expect(fingerprint(at("index.js"))).toBe(fingerprint(at("squadrantd.js")));
  });
  it("tells two nameless functions apart by their words", () => {
    const of = (message: string) => crash({ error: { name: "TypeError", message, stack: "TypeError: x\n    at Command.<anonymous> (/x/dist/index.js:1:1)" } });
    expect(fingerprint(of("x is not a function"))).not.toBe(fingerprint(of("cannot read y of null")));
  });
  it("differs by module, by kind and by place", () => {
    const other = crash();
    other.error!.stack = "TypeError: x\n    at writePayload (/x/dist/index.js:1:1)";
    expect(new Set([fingerprint(crash()), fingerprint(crash({ area: "gate" })), fingerprint(other), fingerprint(line())]).size).toBe(4);
  });
});

describe("counting", () => {
  it("counts a crash at once, and ten repeats stay one fault", () => {
    for (let i = 0; i < 10; i++) faults.add(crash({ at: NOW + i }));
    expect(faults.all()).toMatchObject([{ state: "fault", count: 10, firstAt: NOW, lastAt: NOW + 9, area: "hooks" }]);
  });
  it("counts a lost message at once", () => {
    faults.add(line({ area: "messages", first: true }));
    expect(faults.all()[0].state).toBe("fault");
  });
  it("counts everything else at the third time within 24 hours", () => {
    faults.add(line({ at: NOW - 3 * DAY }));
    faults.add(line({ at: NOW - 100 }));
    faults.add(line({ at: NOW - 50 }));
    expect(faults.all()[0].state).toBe("seen");
    faults.add(line());
    expect(faults.all()[0].state).toBe("fault");
  });
  it("is no fault: sleep, offline, the model API, a rate limit, a feature that is off, a wrong argument, a red test", () => {
    for (const what of [
      "API Error: 529 Overloaded", "request failed with status 429", "GitHub API rate limit exceeded",
      "getaddrinfo ENOTFOUND api.github.com", "connect ETIMEDOUT", "telegram is off", "unknown option '--frm'",
      "no project 'flo'", "2 tests failed", "the machine was asleep",
    ]) faults.add(line({ what, first: true }));
    expect(faults.all()).toEqual([]);
  });
});

describe("evidence", () => {
  it("is a fault whatever its words: what somebody told, a lost message, a crash", () => {
    for (const what of ["the board shows offline though the daemon runs", "Patrol says it is off, but it is on", "429 is taken for a rate limit"]) {
      expect(faults.add({ at: NOW, area: "dashboard", what, first: true, said: true })?.state).toBe("fault");
    }
    expect(faults.add({ at: NOW, area: "messages", what: "Message (note) not delivered: 'Fix the rate limit' is closed", first: true })?.state).toBe("fault");
    expect(faults.add(crash({ error: { name: "TypeError", message: "Cannot read properties of undefined (reading 'offline')" } }))?.state).toBe("fault");
    expect(faults.add(crash({ error: { name: "TypeError", message: "fetch failed" } }))).toBeUndefined();
  });
  it("a number of a pull request or a diff is no answer of the model API", () => {
    for (const what of ["Open a draft failed: exit 1: https://github.com/a/b/pull/429 is odd", "step failed at #529", "+529 files changed, and it failed"]) {
      expect(faults.add({ at: NOW, area: "done-steps", what, first: true })?.state).toBe("fault");
    }
    expect(faults.add({ at: NOW, area: "done-steps", what: "claude did not answer: API Error: 529 busy", first: true })).toBeUndefined();
  });
  it("keeps the newest ten occurrences of a fault", () => {
    for (let i = 0; i < 14; i++) faults.add(crash({ at: NOW + i, project: "p" }), { lines: [`line ${i}`] });
    const [f] = faults.all();
    const e = faults.evidence(f.id);
    expect(e).toHaveLength(10);
    expect(e[0]).toMatchObject({ at: NOW + 13, lines: ["line 13"], project: "p" });
    expect(f.projects).toEqual(["p"]);
  });
});

describe("open and closed", () => {
  it("an ignored fault comes back when it gets worse", () => {
    faults.add(crash());
    const id = faults.all()[0].id;
    faults.ignore(id, "known", "operator", NOW);
    for (let i = 0; i < 2; i++) faults.add(crash({ at: NOW + i }));
    expect(faults.get(id)!.state).toBe("ignored");
    faults.add(crash({ at: NOW + 5 }));
    expect(faults.get(id)!.state).toBe("fault");
    expect(faults.get(id)!.history.at(-1)!.text).toMatch(/worse/);
  });
  it("a repaired fault that returns is open again", () => {
    faults.add(crash());
    const id = faults.all()[0].id;
    faults.repaired(id, "restarted the daemon", NOW);
    expect(faults.get(id)!.state).toBe("repaired");
    faults.add(crash({ at: NOW + 1 }));
    expect(faults.get(id)!.state).toBe("fault");
  });
  it("refuses an id that is no id", () => {
    expect(faults.get("../../etc/passwd")).toBeUndefined();
    expect(() => faults.ignore("nope", "w", "operator", NOW)).toThrow(/no fault/);
  });
});

describe("the list", () => {
  const local = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const seed = () => {
    faults.add(crash({ at: NOW - 40 * DAY, area: "gate" }));           // open, old
    faults.add(crash({ at: NOW - 3 * DAY }));                          // closed, three days ago
    faults.repaired(faults.all().find((f) => f.area === "hooks")!.id, "r", NOW - 3 * DAY);
  };
  it("always shows what is open; the time filters only what is closed", () => {
    seed();
    expect(listRange(faults.all(), {}, NOW).map((f) => f.area)).toEqual(["gate"]);
    expect(listRange(faults.all(), { from: local(NOW - 6 * DAY) }, NOW).map((f) => f.area)).toEqual(["hooks", "gate"]);
  });
  it("takes 30 days at most: the other end follows", () => {
    seed();
    // The start moved far back, so the end follows: the gate fault is open and stays, three days ago is out.
    expect(listRange(faults.all(), { from: local(NOW - 40 * DAY) }, NOW).map((f) => f.area)).not.toContain("hooks");
    faults.add(crash({ at: NOW - 35 * DAY, area: "cmux" }));
    faults.ignore(faults.all().find((f) => f.area === "cmux")!.id, "w", "operator", NOW);
    expect(listRange(faults.all(), { from: local(NOW - 40 * DAY) }, NOW).map((f) => f.area)).toContain("cmux");
  });
  it("searches all days and gives the newest 50", () => {
    seed();
    for (let i = 0; i < 60; i++) faults.add(crash({ at: NOW - i, what: "needle", error: { name: "Error", message: `kind${"x".repeat(i)}` } }));
    expect(listRange(faults.all(), { search: "needle" }, NOW)).toHaveLength(50);
    expect(listRange(faults.all(), { search: "stop hook" }, NOW).map((f) => f.area).sort()).toEqual(["gate", "hooks"]);
  });
});

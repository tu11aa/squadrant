import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { FaultEntry } from "@squadrant/shared";
import { createFaults, faultId, fingerprint, listRange, notAFault } from "../index.js";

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
  it("tells two commands apart that crash in a nameless function on the same words", () => {
    const of = (command: string) => crash({ area: "commands", what: `squadrant ${command} crashed`, error: { name: "TypeError", message: "Cannot read properties of undefined (reading 'trim')", stack: "TypeError: x\n    at Command.<anonymous> (/x/dist/index.js:1:1)" } });
    expect(fingerprint(of("projects"))).not.toBe(fingerprint(of("gate")));
  });
  it("differs by module, by kind and by place", () => {
    const other = crash();
    other.error!.stack = "TypeError: x\n    at writePayload (/x/dist/index.js:1:1)";
    expect(new Set([fingerprint(crash()), fingerprint(crash({ area: "gate" })), fingerprint(other), fingerprint(line())]).size).toBe(4);
  });
});

describe("a cmux call that the time limit ended (t132)", () => {
  const failed = (name: string, message: string): FaultEntry => ({ at: NOW, area: "cmux", what: "cmux: not listed", error: { name, message, stack: `${name}: ${message}\n    at ChildProcess.exithandler (node:child_process:417:12)\n    at Timeout.done (file:///x/dist/squadrantd.js:1:1)` } });
  it("keeps the id it had when its reason was hidden, so what was settled stays settled", () => {
    // The ids of f-bc6e338354 and f-f6e2d371f4, from the records as they were reported before.
    const before = (args: string) => failed("Error", `Command failed: /Applications/cmux.app/Contents/Resources/bin/cmux ${args}\n`);
    for (const [args, id] of [["workspace list", "f-bc6e338354"], ["tree --workspace", "f-f6e2d371f4"]]) {
      const old = before(args);
      old.error!.stack = undefined;
      old.what = "x";
      const now = failed("CmuxTimeoutError", `cmux timeout after 15000ms on: ${args}`);
      expect(faultId(now)).toBe(id);
    }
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
  it("counts at the third time what says so, also with the name of a crash", () => {
    for (let i = 0; i < 2; i++) expect(faults.add(crash({ at: NOW + i, first: false })).state).toBe("seen");
    expect(faults.add(crash({ at: NOW + 2, first: false })).state).toBe("fault");
  });
  it("counts everything else at the third time within 24 hours", () => {
    faults.add(line({ at: NOW - 3 * DAY }));
    faults.add(line({ at: NOW - 100 }));
    faults.add(line({ at: NOW - 50 }));
    expect(faults.all()[0].state).toBe("seen");
    faults.add(line());
    expect(faults.all()[0].state).toBe("fault");
  });
  it("never judges a report by its words: whoever reports meant it", () => {
    for (const [area, what, code] of [
      ["daemon", "the daemon crashed: uncaughtException", "ECONNRESET"], ["daemon", "the daemon crashed: unhandledRejection", "ETIMEDOUT"],
      ["patrol", "a run of Patrol failed", "ENOTFOUND"], ["messages", "a notice to the captain was not delivered", "EHOSTUNREACH"],
    ] as const) expect(faults.add({ at: NOW, area, what, first: true, error: { name: "Error", code, message: `connect ${code}` } }).state).toBe("fault");
    expect(faults.add({ at: NOW, area: "daemon", what: "the daemon crashed: unhandledRejection", first: true, error: { name: "TypeError", message: "fetch failed" } }).state).toBe("fault");
    expect(faults.add({ at: NOW, area: "dashboard", what: "the board shows offline, 429 is taken for a rate limit", first: true, said: true }).state).toBe("fault");
  });
});

describe("worth a look (t81)", () => {
  const look = (at = NOW) => line({ at, area: "done-steps", what: "the same refusal on many cards: No live check", look: "cards" });
  it("never becomes a fault, however often", () => {
    for (let i = 0; i < 5; i++) faults.add(look(NOW + i));
    expect(faults.all()).toMatchObject([{ state: "look", count: 5 }]);
  });
  it("keeps what it is about, and says it in its words", () => {
    expect(faults.add(look())).toMatchObject({ look: "cards", history: [{ text: "worth a look: many cards hear the same" }] });
    expect(faults.add(line({ at: NOW, what: "the same log line", look: "line" }))).toMatchObject({ state: "look", look: "line", history: [{ text: "worth a look: the same line in the log 500 times or more in a day" }] });
  });
  it("comes back as worth a look when it was ignored and got worse", () => {
    const { id } = faults.add(look());
    faults.ignore(id, "known", "operator", NOW);
    for (let i = 1; i < 3; i++) expect(faults.add(look(NOW + i)).state).toBe("ignored");
    expect(faults.add(look(NOW + 3)).state).toBe("look");
  });
  it("is in the list with what is open, whatever its day, and can be asked for alone", () => {
    faults.add(look(NOW - 5 * DAY));
    faults.add(crash());
    expect(listRange(faults.all(), {}, NOW).map((f) => f.state)).toEqual(["fault", "look"]);
    expect(listRange(faults.all(), { state: "look" }, NOW)).toHaveLength(1);
    expect(listRange(faults.all(), { state: "closed" }, NOW)).toEqual([]);
  });
});

describe("notAFault, for text that was read", () => {
  it("sleep, offline, the model API, a rate limit, a feature that is off, a wrong argument, a red test", () => {
    for (const text of [
      "API Error: 529 Overloaded", "request failed with status 429", "GitHub API rate limit exceeded",
      "getaddrinfo ENOTFOUND api.github.com", "connect ETIMEDOUT", "telegram is off", "unknown option '--frm'",
      "no project 'flo'", "2 tests failed", "the machine was asleep", "claude did not answer: API Error: 529 busy",
    ]) expect(notAFault(text), text).toBe(true);
  });
  it("the network or GitHub away, in the words of git, ssh, gh and the agents", () => {
    for (const text of [
      "Push the branch failed: exit 128: fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com",
      "exit 128: ssh: Could not resolve hostname github.com: nodename nor servname provided, or not known / fatal: Could not read from remote repository.",
      "ssh: connect to host github.com port 22: Operation timed out", "ssh: connect to host github.com port 22: Network is unreachable", "ssh: connect to host github.com port 22: No route to host",
      "Failed to connect to github.com port 443 after 75002 ms: Couldn't connect to server", "The requested URL returned error: 503",
      "error: RPC failed; HTTP 502 curl 22", "Recv failure: Connection reset by peer", "OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443",
      "Wait for CI failed: exit 1: error connecting to api.github.com / check your internet connection or https://githubstatus.com",
      "Open a draft pull request failed: exit 1: HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)", "gh: Server Error (HTTP 502)",
      'Get "https://api.github.com/repos/a/b": dial tcp: lookup api.github.com: no such host', 'Get "https://api.github.com/x": net/http: TLS handshake timeout', "dial tcp 20.205.243.168:443: i/o timeout",
      "claude did not answer: API Error: 503 Service Unavailable", "claude did not answer: API Error: Unable to connect to API", "API Error: Connection error.",
    ]) expect(notAFault(text), text).toBe(true);
  });
  it("a request of gh that got no answer, whatever the reason it names", () => {
    for (const text of [
      'Get "https://api.github.com/user": unexpected EOF', 'Post "https://api.github.com/graphql": unexpected EOF', 'Get "https://api.github.com/user": EOF',
      'Post "https://api.github.com/graphql": http2: client connection lost', 'Get "https://api.github.com/user": tls: failed to verify certificate: x509: certificate signed by unknown authority',
    ]) expect(notAFault(text), text).toBe(true);
  });
  it("but not its words without such a request, an answer that says no, or a request inside this machine", () => {
    for (const text of [
      "unexpected EOF", "SyntaxError: Unexpected end of JSON input", "sh: -c: line 1: unexpected EOF while looking for matching `\"'",
      "gh: Bad credentials (HTTP 401)", "HTTP 401: Bad credentials (https://api.github.com/graphql)", "gh: Not Found (HTTP 404)",
      'Get "http://localhost:7878/api": unexpected EOF', 'Get "http://127.0.0.1:7878/api": EOF', 'Could not get "https://api.github.com/user"',
    ]) expect(notAFault(text), text).toBe(false);
  });
  it("not a step that hangs, a refusal, or another answer of GitHub", () => {
    for (const text of [
      "Wait for CI failed: timed out after 30m", "Review by a fresh agent failed: exit 1: claude did not answer in 15 minutes", "Merge failed: ended by SIGKILL",
      "Open a draft pull request failed: exit 1: gh: Not Found (HTTP 404)", "exit 128: fatal: Authentication failed for 'https://github.com/a/b.git/'",
      "Wait for CI failed: exit 1: no checks reported on the 'x' branch", "The review was not made: the agent did not answer in the form it was asked for", "exit 502: x",
    ]) expect(notAFault(text), text).toBe(false);
  });
  it("not a connection inside this machine: the daemon, a session, cmux", () => {
    for (const text of [
      "failed to connect to cmux: socket gone", "failed to connect to /tmp/cc-socks/a.sock", "connect ECONNRESET /x/control.sock",
      "unable to connect to 127.0.0.1:7878", "error connecting to localhost:7878", "cannot reach squadrantd: operation timed out",
    ]) expect(notAFault(text), text).toBe(false);
  });
  it("not the number of a pull request or a diff", () => {
    for (const text of ["https://github.com/a/b/pull/429 is odd", "step failed at #529", "+529 files changed, and it failed", "sweep failed: boom"]) expect(notAFault(text), text).toBe(false);
  });
});

describe("evidence", () => {
  it("keeps the evidence of two that happened at the same moment", () => {
    const id = faults.add(crash({ project: "a" })).id;
    faults.add(crash({ project: "b" }));
    expect(faults.evidence(id).map((e) => e.project).sort()).toEqual(["a", "b"]);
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

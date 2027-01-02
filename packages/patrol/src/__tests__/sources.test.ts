import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { reportFault, _resetReportCapForTest } from "@squadrant/shared";
import { collect, type Cursors } from "../index.js";

let root: string;
let log: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-sources-"));
  log = path.join(root, "logs", "squadrantd.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  _resetReportCapForTest();
});

const add = (file: string, ...lines: string[]) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, lines.map((l) => `${l}\n`).join("")); };
const events = () => path.join(root, "_planner", "demo", "events.jsonl");
const incidents = () => path.join(root, "status", "incidents.jsonl");
const run = (cursors?: Cursors) => collect({ stateRoot: root, daemonLog: log, cursors, now: Date.now(), version: "1.2.3" });
const event = (kind: string, text: string, more: object = {}) => JSON.stringify({ seq: 1, at: 1000, project: "demo", task: "t1", kind, text, by: { role: "daemon" }, ...more });

describe("collect", () => {
  it("takes each report of the inbox once, and drops a damaged file as a fault of its own", () => {
    reportFault({ area: "hooks", what: "stop failed" }, { stateRoot: root });
    fs.writeFileSync(path.join(root, "patrol", "inbox", "1-broken.json"), "{nope");
    const first = run();
    expect(first.seen.map((s) => s.entry.area).sort()).toEqual(["hooks", "patrol"]);
    first.done();
    expect(run(first.cursors).seen).toEqual([]);
  });

  describe("a call that left this Mac", () => {
    const report = (error: unknown, over: object = {}) => {
      const first = run();
      reportFault({ area: "telegram", what: "a message could not be sent", error, outside: true, first: true, ...over }, { stateRoot: root });
      return run(first.cursors).seen.length;
    };
    const caused = (code: string) => new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ${code} 1.2.3.4:443`), { code }) });
    it.each([
      ["no network", caused("ENOTFOUND")], ["a reset", Object.assign(new Error("read"), { code: "ECONNRESET" })], ["nobody listens", caused("ECONNREFUSED")],
      ["our own time-out", new DOMException("The operation was aborted due to timeout", "TimeoutError")], ["an aborted request", new DOMException("This operation was aborted", "AbortError")],
      ["a rate limit", new Error("Too Many Requests: retry after 12")], ["429", new Error("HTTP 429")], ["529", new Error("API Error: 529 overloaded")],
      ["5xx", new Error("Telegram answered with status 502")], ["git without a network", new Error("ssh: Could not resolve hostname github.com")], ["npm without a network", new Error("npm error network request failed")],
    ])("is no fault with %s", (_, error) => expect(report(error)).toBe(0));
    it.each([["a wrong token", new Error("HTTP 401: Unauthorized")], ["a bad request", new Error("HTTP 400: Bad Request: chat not found")], ["a crash", new TypeError("x is not a function")]])("stays one with %s", (_, error) => expect(report(error)).toBe(1));
    it("is meant when it does not say that it left", () => expect(report(caused("ECONNRESET"), { outside: undefined })).toBe(1));
  });

  it("a damaged line in the events or the incidents is a fault of its module", () => {
    const first = run();
    add(events(), "{torn", event("task.done", "done"));
    add(incidents(), "{torn");
    expect(run(first.cursors).seen.map((s) => [s.entry.area, s.entry.first])).toEqual([["planner", true], ["agents", true]]);
  });

  it("keeps the inbox until it is told the records are written", () => {
    reportFault({ area: "hooks", what: "stop failed" }, { stateRoot: root });
    expect(run().seen).toHaveLength(1);
    expect(run().seen).toHaveLength(1);
  });

  it("starts at the end of what was there before Patrol, then reads only new lines", () => {
    add(events(), event("workflow.failed", "old failure"));
    add(log, "[squadrantd] 2027-01-01T00:00:00.000Z old sweep failed: x");
    const first = run();
    expect(first.seen).toEqual([]);
    add(events(), event("workflow.sent-back", "Done: Merge failed: ended by SIGKILL", { step: "Merge", broke: "ended by SIGKILL" }), event("task.done", "done"), event("message.not-delivered", "a message was not delivered"));
    add(log, "[squadrantd] 2027-01-02T00:00:00.000Z sweep started", "[squadrantd] 2027-01-02T00:00:01.000Z sweep failed: boom");
    const next = run(first.cursors);
    expect(next.seen.map((s) => [s.entry.area, s.entry.what, !!s.entry.first])).toEqual([
      ["done-steps", "Merge failed: ended by SIGKILL", true],
      ["messages", "a message was not delivered", true],
      ["daemon", "sweep failed: boom", false],
    ]);
    expect(next.seen[0].entry).toMatchObject({ project: "demo", task: "t1", at: 1000 });
    expect(next.seen[2].entry.at).toBe(Date.parse("2027-01-02T00:00:01.000Z"));
    expect(next.seen[2].lines).toContain("[squadrantd] 2027-01-02T00:00:00.000Z sweep started");
    expect(run(next.cursors).seen).toEqual([]);
  });

  it("a step or the gate that said no is no fault, whatever its words; it is only counted (t81)", () => {
    const first = run();
    add(events(),
      event("workflow.sent-back", 'Before review: Lint failed: exit 1: TypeError in the crash test. captain "x" was told (failure 1 of 3)', { step: "Lint", said: ["Lint: TypeError in the crash test"] }),
      event("workflow.sent-back", "While it waited for you: it conflicts with develop now failed: It conflicts with develop in: a.ts", { said: ["It conflicts with develop"] }),
      event("report.refused", "The local gate refused the report: No live check. Run it. No text for the pull request. Write it.", { said: ["No live check", "No text for the pull request"] }),
      // Of a daemon before this one: nothing says what it was.
      event("workflow.sent-back", "Before review: Wait for CI failed: exit 1: X Some checks were not successful"),
      event("report.refused", "The local gate refused the report: No live check."));
    const r = run(first.cursors);
    expect(r.seen).toEqual([]);
    expect(r.refusals.map((x) => [x.said, x.project, x.task, x.at])).toEqual(["Lint: TypeError in the crash test", "It conflicts with develop", "No live check", "No text for the pull request"].map((said) => [said, "demo", "t1", 1000]));
  });
  it("a step or the gate that broke by itself is a fault at once, though its session goes on", () => {
    const first = run();
    add(events(),
      event("workflow.sent-back", 'Before review: Wait for CI failed: not done after 30 min. captain "x" was told (failure 1 of 3)', { step: "Wait for CI", broke: "not done after 30 min" }),
      event("report.refused", "The local gate refused the report: No live check. GitHub could not say how it stands (bad token). Try again in a moment.", { broke: "GitHub could not say how it stands (bad token). Try again in a moment.", said: ["No live check"] }));
    const r = run(first.cursors);
    expect(r.seen.map((s) => [s.entry.area, !!s.entry.first, s.entry.what])).toEqual([
      ["done-steps", true, "Wait for CI failed: not done after 30 min"],
      ["done-steps", true, "The local gate could not check the work: GitHub could not say how it stands (bad token). Try again in a moment."],
    ]);
    expect(r.refusals.map((x) => x.said)).toEqual(["No live check"]);
  });
  it("a step that ran out of time is a fault whatever it had printed", () => {
    const first = run();
    add(events(), event("workflow.sent-back", "x", { step: "Tests", broke: "not done after 10 min: 2 tests failed / telegram is off" }));
    expect(run(first.cursors).seen.map((s) => s.entry.what)).toEqual(["Tests failed: not done after 10 min: 2 tests failed / telegram is off"]);
  });
  it("the model API, the network or GitHub away broke nothing of ours", () => {
    const first = run();
    add(events(), ...["exit 1: The review was not made: claude did not answer: API Error: 529 busy", "exit 128: fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com"].map((broke) => event("workflow.sent-back", "x", { step: "Push", broke })));
    expect(run(first.cursors)).toMatchObject({ seen: [], refusals: [] });
  });
  it("an outage that a tool answers with an ordinary exit is not counted as a refusal; what the gate names beside one is", () => {
    const first = run();
    add(events(),
      event("workflow.sent-back", "Before review: Wait for CI failed: exit 1: error connecting to api.github.com / check your internet connection", { step: "Wait for CI", said: ["Wait for CI: check your internet connection"] }),
      event("workflow.sent-back", "Before review: Push failed: exit 1: HTTP 502: Bad Gateway", { step: "Push", said: ["Push: HTTP 502: Bad Gateway"] }),
      event("report.refused", "The local gate refused the report: No live check. GitHub could not say (error connecting to api.github.com).", { broke: "GitHub could not say (error connecting to api.github.com).", said: ["No live check"] }));
    const r = run(first.cursors);
    expect(r.seen).toEqual([]);
    expect(r.refusals.map((x) => x.said)).toEqual(["No live check"]);
  });
  it("steps that stopped leave a card that is stuck: a fault, also when the last one only said no", () => {
    const first = run();
    add(events(), event("workflow.failed", "Review by a fresh agent failed: exit 1: Review failed, 1 finding. Most serious: a.ts:1: wrong", { task: "t63", step: "Review by a fresh agent", said: ["Review by a fresh agent: Review failed, 1 finding"] }));
    expect(run(first.cursors).seen).toMatchObject([{
      entry: { area: "done-steps", what: "a card is stuck: Review by a fresh agent did not pass", project: "demo", task: "t63", first: true },
      lines: ["card t63: Review by a fresh agent failed: exit 1: Review failed, 1 finding. Most serious: a.ts:1: wrong"],
    }]);
  });
  it("a blocker of a review that waits for the operator is their decision, no fault, and findings that went back are no refusal (t86)", () => {
    const first = run();
    add(events(), event("workflow.sent-back", 'Review 3: 1 blocker sent back. captain "x" was told', { step: "Review" }), event("workflow.failed", "Review 4: 1 blocker still open after 3 tries. It waits for the operator", { step: "Review", decision: true }));
    const r = run(first.cursors);
    expect(r.seen).toEqual([]); expect(r.refusals).toEqual([]);
  });
  it("a card automatic mode parks is a fault; one a person parks, one listed as stuck or as hanging is not", () => {
    const first = run();
    const automatic = { by: { role: "daemon", via: "automatic" } };
    add(events(),
      event("task.parked", "Parked: may I delete the table?", automatic),
      event("task.parked", "Parked: Lint failed: exit 1", { ...automatic, step: "Lint" }),
      event("task.parked", "Parked: a dialog is open", { by: { role: "daemon", via: "patrol" } }),
      event("task.parked", "Parked: later", { by: { role: "commander" } }),
      event("task.parked", "Parked: later", { by: { role: "operator", via: "board" } }));
    expect(run(first.cursors).seen.map((s) => [s.entry.area, !!s.entry.first, s.entry.what, s.entry.task])).toEqual([["planner", true, "a card was parked: may I delete the table?", "t1"]]);
  });
  it("judges what it read by its words, but never a lost message or what was reported", () => {
    const first = run();
    reportFault({ area: "daemon", what: "the daemon crashed: uncaughtException", error: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" }), first: true }, { stateRoot: root });
    add(events(), event("setup.failed", "Starting its session failed: API Error: 529 busy"), event("message.not-delivered", "Message (note) not delivered: 'Fix the rate limit' is closed"));
    add(log, "[squadrantd] 2027-01-02T00:00:01.000Z sweep failed: connect ETIMEDOUT");
    expect(run(first.cursors).seen.map((s) => s.entry.area)).toEqual(["daemon", "messages"]);
  });
  it("a start that failed and a chat message that never arrived are faults at once", () => {
    const first = run();
    add(events(), event("setup.failed", "Starting its session failed: cmux gave no tab"), event("chat.failed", "Not delivered to the commander: its session is closed"));
    expect(run(first.cursors).seen.map((s) => [s.entry.area, !!s.entry.first, s.entry.project])).toEqual([["planner", true, "demo"], ["messages", true, "demo"]]);
  });
  it("one failure is one fault, also when it is in the events, in the log and reported", () => {
    const first = run();
    const at = "[squadrantd] 2027-01-02T00:00:00.000Z planner:";
    add(events(), event("session.failed", "Reopening its session failed: no such tab"), event("setup.failed", "Starting its session failed: Crew 'x': agent 'claude' did not start in the crew pane; first turn was not sent."));
    add(log, `${at} demo/t1 "A card": reopening its session failed. no such tab`, `${at} reopening demo/t1 failed (no such tab); trying again in 5 s`, `${at} the commander of demo was not told what the patrol found: write failed`, `${at} notice for demo/t1 failed: cmux is gone`, `${at} notice for demo/t2 given to cmux: "B card" [t2] did not pass the steps before review: CI failed: TypeError`);
    expect(run(first.cursors).seen.map((s) => s.entry.what)).toEqual(["Reopening its session failed: no such tab", "planner: notice for demo/t1 failed: cmux is gone"]);
  });
  it("a review of a plan that gave no answer is a fault, one that turned the plan down is none", () => {
    const first = run();
    add(events(), event("plan.reviewed", "Plan reviewed (claude): turned down 1 times. Last: it forgets the tests"), event("plan.reviewed", "Plan reviewed (claude): no answer (try 1 of 3): the agent did not answer in the form it was asked for"));
    expect(run(first.cursors).seen.map((s) => [s.entry.area, s.entry.what])).toEqual([["done-steps", "Plan reviewed (claude): no answer (try 1 of 3): the agent did not answer in the form it was asked for"]]);
  });
  it("a tab somebody closed is no fault; a line of the log is marked as raw", () => {
    const first = run();
    add(events(), event("session.ended", 'The session of crew "x" ended, not closed by squadrant'));
    add(log, "[squadrantd] 2027-01-02T00:00:01.000Z sweep failed: boom");
    expect(run(first.cursors).seen.map((s) => [s.entry.what, s.entry.raw])).toEqual([["sweep failed: boom", true]]);
  });
  it("reads a file that appeared after the first run from its start", () => {
    const first = run();
    add(events(), event("session.failed", "Opening failed: no tab"));
    expect(run(first.cursors).seen.map((s) => s.entry.area)).toEqual(["planner"]);
  });

  it("starts over on a log that was rotated, and leaves a half-written line for later", () => {
    add(log, "[squadrantd] 2027-01-01T00:00:00.000Z a long line that was here before the rotation happened");
    const first = run();
    fs.renameSync(log, `${log}.1`);
    fs.writeFileSync(log, "[squadrantd] 2027-01-02T00:00:00.000Z probe error: a\n[squadrantd] 2027-01-02T00:00:01.000Z tick er");
    const next = run(first.cursors);
    expect(next.seen.map((s) => s.entry.what)).toEqual(["probe error: a"]);
    fs.appendFileSync(log, "ror: b\n");
    expect(run(next.cursors).seen.map((s) => s.entry.what)).toEqual(["tick error: b"]);
  });

  it("leaves out the known harmless shapes of the log", () => {
    const first = run();
    add(log,
      "[squadrantd] 2027-01-02T00:00:00.000Z delivery deferred: draft in the input, not an error",
      "[squadrantd] 2027-01-02T00:00:00.000Z uncaughtException pid=1 error=x",
      "    at failed (file.js:1:1)",
      "[squadrantd] 2027-01-02T00:00:00.000Z started",
    );
    expect(run(first.cursors).seen).toEqual([]);
  });

  it("leaves out a delivery that worked, a pane that showed an error, and GitHub's own trouble", () => {
    const first = run();
    const at = "[squadrantd] 2027-01-02T00:00:00.000Z";
    add(log,
      `${at} delivery seq=226 kind=task.failed outcome=delivered`,
      `${at} probe -> CREW WARN demo-c1: pane shows an error string — crew still alive, not terminalized (pane-detected): API Error: Your computer went to sleep`,
      "error connecting to api.github.com",
      "gh: Server Error (HTTP 502)",
      "gh: No server is currently available to service your request. (HTTP 503)",
      "HTTP 502: Bad Gateway (https://api.github.com/graphql)",
    );
    expect(run(first.cursors).seen).toEqual([]);
  });

  it("drops a failed gh command when the next line says GitHub was away, and keeps the others", () => {
    const first = run();
    const failed = "[squadrantd] 2027-01-02T00:00:00.000Z reactor:github: demo/repo: Command failed: gh pr list -R demo/repo";
    add(log,
      failed, "error connecting to api.github.com", "check your internet connection or https://githubstatus.com",
      failed, "HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)",
      failed, "gh: No server is currently available to service your request. (HTTP 503)",
      failed, `Get "https://api.github.com/repos/demo/repo": net/http: TLS handshake timeout`,
      failed, "gh: Not Found (HTTP 404)",
      "[squadrantd] 2027-01-02T00:00:00.000Z reactor:github: github: gh not usable: Command failed: gh api user --jq .login", "error connecting to api.github.com",
    );
    expect(run(first.cursors).seen).toHaveLength(1);
  });

  it("a request that got no answer is worth a look and no fault, one row per reason; a reason we know is dropped (f-b1a24294a9)", () => {
    const first = run();
    const at = "[squadrantd] 2027-01-02T00:00:00.000Z reactor:github:";
    add(log,
      `${at} github: gh not usable: Command failed: gh api user --jq .login`, 'Get "https://api.github.com/user": unexpected EOF',
      `${at} demo/repo: Command failed: gh pr list -R demo/repo`, 'Post "https://api.github.com/graphql": unexpected EOF',
      `${at} demo/other: Command failed: gh api repos/demo/other`, 'Get "https://api.github.com/repos/demo/other": tls: failed to verify certificate: x509: certificate signed by unknown authority',
      `${at} demo/repo: Command failed: gh pr list -R demo/repo`, 'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
    );
    const { seen, plain } = run(first.cursors);
    const eof = { area: "github", what: "a request to api.github.com got no answer: unexpected EOF", look: "no-answer", raw: true };
    expect(seen.map((s) => s.entry)).toMatchObject([eof, eof, { ...eof, what: "a request to api.github.com got no answer: tls: failed to verify certificate: x509: certificate signed by unknown authority" }]);
    expect(seen[0].lines![0]).toContain("gh api user");
    expect(plain).toEqual([]);
  });

  it("a step that broke on such a request is worth a look too, with its card; a lost message stays a fault", () => {
    const first = run();
    const no = 'exit 1: Get "https://api.github.com/repos/a/b": unexpected EOF';
    add(events(),
      event("workflow.sent-back", `Wait for CI failed: ${no}`, { task: "t1", step: "Wait for CI", broke: no }),
      event("workflow.sent-back", `Push failed: ${no}`, { task: "t2", step: "Push", said: ["Push failed"] }),
      event("message.not-delivered", no, { task: "t3" }),
    );
    const { seen, refusals } = run(first.cursors);
    expect(seen.map((s) => [s.entry.task, s.entry.area, s.entry.look])).toEqual([["t1", "done-steps", "no-answer"], ["t2", "done-steps", "no-answer"], ["t3", "messages", undefined]]);
    expect(seen[0].lines).toEqual([`card t1: Wait for CI failed: ${no}`]);
    expect(refusals).toEqual([]);
  });

  it("a report of a call that left this Mac is worth a look for the same reason", () => {
    reportFault({ area: "update", what: "the check failed", error: new Error('Get "https://example.com/x": EOF'), outside: true }, { stateRoot: root });
    expect(run().seen.map((s) => [s.entry.what, s.entry.look])).toEqual([["a request to example.com got no answer: EOF", "no-answer"]]);
  });

  it("keeps what is ours: a failed write to a session, gh that cannot be used, another outcome", () => {
    const first = run();
    const at = "[squadrantd] 2027-01-02T00:00:00.000Z";
    add(log,
      "claude-peer: write failed (gone): connect ENOENT /tmp/cc-socks/demo.sock",
      `${at} github-reactor: gh not usable: Command failed: gh api user --jq .login`,
      `${at} delivery seq=227 kind=task.failed outcome=expired`,
      "gh: Not Found (HTTP 404)",
    );
    expect(run(first.cursors).seen).toHaveLength(3);
  });

  it("takes the incidents squadrant records, but not sleep or the network", () => {
    const first = run();
    const open = (subject: string, condition: string, reason: string) => JSON.stringify({ ts: 2000, event: "open", incident: { key: `${subject}:${reason}`, subject, condition, reason, message: `${reason} on ${subject}`, evidence: [] } });
    add(incidents(), open("machine", "Awake", "Suspended"), open("network", "Reachable", "NetworkErrors"), open("session:demo/c1", "Reachable", "probe:network"), open("session:demo/c2", "Reachable", "probe:other"), JSON.stringify({ ts: 1, event: "close", incident: { key: "k" } }));
    expect(run(first.cursors).seen.map((s) => [s.entry.area, s.entry.what, s.entry.project])).toEqual([["agents", "probe:other on session:demo/c2", "demo"]]);
  });
});

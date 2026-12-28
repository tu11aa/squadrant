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
const event = (kind: string, text: string) => JSON.stringify({ seq: 1, at: 1000, project: "demo", task: "t1", kind, text, by: { role: "daemon" } });

describe("collect", () => {
  it("takes each report of the inbox once, and drops a damaged file as a fault of its own", () => {
    reportFault({ area: "hooks", what: "stop failed" }, { stateRoot: root });
    fs.writeFileSync(path.join(root, "patrol", "inbox", "1-broken.json"), "{nope");
    const first = run();
    expect(first.seen.map((s) => s.entry.area).sort()).toEqual(["hooks", "patrol"]);
    first.done();
    expect(run(first.cursors).seen).toEqual([]);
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
    add(events(), event("workflow.failed", "Merge failed: ended by SIGKILL"), event("task.done", "done"), event("message.not-delivered", "a message was not delivered"));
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

  it("a step that broke is a fault at once; a step that said no to the work is none", () => {
    const first = run();
    add(events(),
      event("workflow.sent-back", 'Before review: Review by a fresh agent failed: exit 1: - a.ts:1: wrong / Review failed, 1 finding. Most serious: a.ts:1: wrong. captain "x" was told (failure 1 of 3)'),
      event("workflow.sent-back", "Before review: Review by a fresh agent failed: exit 1: - a.ts:1: wrong / Review failed (by claude, opus), 2 findings. Most serious: a.ts:1: wrong"),
      event("workflow.sent-back", "Done: Merge to develop failed: exit 1: X Pull request a/b#1 is not mergeable: the merge commit cannot be cleanly created."),
      event("workflow.sent-back", "Before review: Wait for CI failed: exit 1: error connecting to api.github.com / check your internet connection"),
      event("workflow.sent-back", "Before review: Wait for CI failed: exit 1: X Some checks were not successful"),
      event("workflow.failed", "Push the branch failed: there are other commits than the checked one (6a01cf04). Send it back, so that its work is checked again"),
      event("workflow.failed", "Merge to develop failed: there is no pull request yet, and no text for one was reported."),
      event("workflow.sent-back", "Before review: Review by a fresh agent failed: exit 1: claude did not answer in 15 minutes. captain \"x\" was told (failure 1 of 3)"));
    expect(run(first.cursors).seen.map((s) => [s.entry.area, !!s.entry.first, s.entry.what.slice(0, 80)])).toEqual([
      ["done-steps", true, "Review by a fresh agent failed: exit 1: claude did not answer in 15 minutes".slice(0, 80)],
    ]);
  });
  it("judges what it read by its words, but never a lost message or what was reported", () => {
    const first = run();
    reportFault({ area: "daemon", what: "the daemon crashed: uncaughtException", error: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" }), first: true }, { stateRoot: root });
    add(events(), event("workflow.sent-back", "Before review: Review by a fresh agent failed: exit 1: claude did not answer: API Error: 529 busy"), event("message.not-delivered", "Message (note) not delivered: 'Fix the rate limit' is closed"));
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
  it("a step that breaks again and again is one fault, sent back or stopped", () => {
    const first = run();
    add(events(),
      event("workflow.sent-back", 'Before review: Review by a fresh agent failed: exit 1: The review was not made: x. captain "a.b" was told (failure 1 of 3)'),
      event("workflow.sent-back", 'Done: Review by a fresh agent failed: exit 1: The review was not made: x. crew "c" was told (failure 2 of 3)'),
      event("workflow.failed", "Review by a fresh agent failed: exit 1: The review was not made: x"));
    expect([...new Set(run(first.cursors).seen.map((s) => s.entry.what))]).toEqual(["Review by a fresh agent failed: exit 1: The review was not made: x"]);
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

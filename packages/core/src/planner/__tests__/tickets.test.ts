// #1327: one look before a card is made, every ticket on the card, and two cards that become one.
import { describe, expect, it } from "vitest";
import type { PlannerActor } from "@squadrant/shared";
import { taskBrief } from "../brief.js";
import { statusText, taskText } from "../status-text.js";
import { findText, type FoundIssue } from "../tickets.js";
import { captain, CMD, world } from "./helpers.js";

const gh = (n: number) => `https://github.com/o/r/issues/${n}`;
const crew = (task: string): PlannerActor => ({ role: "crew", via: "mcp", task });

describe("the tickets of a card", () => {
  it("are every issue link in title, text and attached links, each once, in that order", () => {
    const x = world();
    x.act({ type: "task.create", title: `Fix ${gh(3)}`, text: `see ${gh(12)}, ${gh(1)} and again ${gh(12)}. PR https://github.com/o/r/pull/9` });
    x.act({ type: "task.attach", id: "t1", url: gh(120), title: "Later" });
    x.act({ type: "task.attach", id: "t1", url: "https://GitHub.com/O/r/issues/3".replace("GitHub", "github") });
    expect(x.card("t1").tickets).toEqual([{ url: gh(3), key: "#3" }, { url: gh(12), key: "#12" }, { url: gh(1), key: "#1" }, { url: gh(120), key: "#120", title: "Later" }]);
    expect(x.get("t1")).not.toHaveProperty("tickets");
  });
  it("show what GitHub says about them; a ticket that is closed is in the history, one that is open is no news", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", text: `${gh(1)} ${gh(2)}` });
    x.engine.internal.ticketRead("alpha", "t1", gh(1), { title: "One", state: "open" });
    x.engine.internal.ticketRead("alpha", "t1", gh(2), { title: "Two", state: "closed" });
    x.engine.internal.ticketRead("alpha", "t1", gh(2), { title: "Two", state: "closed" });
    expect(x.card("t1").tickets).toEqual([{ url: gh(1), key: "#1", title: "One", state: "open" }, { url: gh(2), key: "#2", title: "Two", state: "closed" }]);
    expect(x.store.events("alpha", { task: "t1" }).filter((e) => e.kind === "task.ticket").map((e) => e.text)).toEqual(["Ticket #2 closed"]);
    expect(statusText(x.board())).not.toContain("every ticket on it is closed");
    x.engine.internal.ticketRead("alpha", "t1", gh(1), { title: "One", state: "closed" });
    expect(statusText(x.board())).toMatch(/every ticket on it is closed[^\n]*\n {2}"A" \[t1\]: #1, #2/);
    expect(taskText(x.card("t1"), x.board(), [])).toContain(`Ticket: ${gh(2)} (closed) Two`);
  });
  it("are named when the task is marked done and they are still open", () => {
    const x = world();
    x.act({ type: "task.create", title: "A", text: `${gh(1)} ${gh(2)}` });
    x.engine.internal.ticketRead("alpha", "t1", gh(1), { title: "One", state: "open" });
    x.engine.internal.ticketRead("alpha", "t1", gh(2), { title: "Two", state: "closed" });
    expect(x.act({ type: "task.done", id: "t1" }).message).toBe(`t1 is done. Its ticket is still open: ${gh(1)}.`);
  });
});

describe("a card made by an agent", () => {
  const started = () => { const x = world(); x.act({ type: "task.create", title: "Mine", start: true, difficulty: "hard" }); x.run("t1"); return x; };
  it("is refused until it names the ticket or says that there is none", () => {
    const x = started();
    for (const by of [CMD, captain("t1"), { role: "session", via: "cli" } as const]) {
      expect(() => x.act({ type: "task.create", title: "New" }, by)).toThrow(/refused.*planner_find.*null when there is none/);
      x.act({ type: "task.create", title: "New", ticket: null }, by);
    }
    expect(x.store.list("alpha")).toHaveLength(4);
    expect(x.store.events("alpha", { task: "t2" })[0].text).toBe("Created: New (no ticket was found)");
  });
  it("is taken with a ticket in its text; without one the ticket goes on the card and into the brief", () => {
    const x = started();
    x.act({ type: "task.create", title: "New", text: `Do ${gh(12)}` }, CMD);
    x.act({ type: "task.create", title: "Other", text: `after ${gh(130)}`, ticket: gh(13) }, CMD);
    expect(x.card("t2").tickets!.map((k) => k.key)).toEqual(["#12"]);
    expect(x.card("t3").tickets!.map((k) => k.key)).toEqual(["#130", "#13"]);
    expect(taskBrief(x.get("t3"))).toContain(`Ticket #13: ${gh(13)}`);
    expect(taskBrief(x.get("t2"))).not.toContain("Ticket #12");
    expect(() => x.act({ type: "task.create", title: "N", ticket: "12" }, CMD)).toThrow(/web address/);
  });
  it("is refused when another open card has the ticket, and names it; split says it is on purpose", () => {
    const x = started();
    x.act({ type: "task.create", title: "First", text: gh(5) });
    expect(() => x.act({ type: "task.create", title: "Again", ticket: "https://github.com/O/R/issues/5" }, CMD)).toThrow(/refused: Ticket #5 is on t2 "First" already \(Backlog\)/);
    expect(() => x.act({ type: "task.create", title: "Again", text: `for ${gh(5)}` }, captain("t1"))).toThrow(/on t2/);
    x.act({ type: "task.create", title: "Second half", ticket: gh(5), split: true }, CMD);
    x.act({ type: "task.create", title: "Seen meanwhile", text: `found in ${gh(5)}`, ticket: null }, CMD);
    x.act({ type: "task.create", title: "Old", text: gh(6) }); x.act({ type: "task.done", id: "t5" });
    x.act({ type: "task.create", title: "Once more", ticket: gh(6) }, CMD);
    expect(x.store.list("alpha").map((t) => t.title)).toEqual(["Mine", "First", "Second half", "Seen meanwhile", "Old", "Once more"]);
  });
  it("knows a ticket by any address of it: with a title, a slash or a comment behind it", () => {
    const x = started();
    const linear = "https://linear.app/acme/issue/ENG-4", clickup = "https://app.clickup.com/t/86abc";
    x.act({ type: "task.create", title: "First", text: `${gh(5)} ${linear} ${clickup}` });
    const same = [`${gh(5)}/`, `${gh(5)}#issuecomment-1`, `${gh(5)}?x=1`, `${linear}/some-title`, "https://app.clickup.com/t/9001/86abc"];
    for (const ticket of same) expect(() => x.act({ type: "task.create", title: "Again", ticket }, CMD), ticket).toThrow(/is on t2 "First" already/);
    for (const ticket of same) {
      expect(x.act({ type: "task.attach", id: "t1", url: ticket }).message, ticket).toContain('is on t2 "First" already');
    }
    x.act({ type: "task.create", title: "Not that one", ticket: `${gh(51)}#issuecomment-1` }, CMD);
    x.act({ type: "task.attach", id: "t3", url: `${linear}/some-title`, title: "The design" });
    expect(x.card("t3").tickets).toEqual([{ url: gh(51), key: "#51" }, { url: linear, key: "ENG-4", title: "The design" }]);
  });
  it("asks nothing of the operator, nor of a child card", () => {
    const x = started();
    expect(x.act({ type: "task.create", title: "Quick" }).message).toBe("t2 is in the backlog.");
    x.act({ type: "task.create", title: "Kid", parent: "t1" }, captain("t1"));
    x.act({ type: "task.create", title: "First", text: gh(5) });
    expect(x.act({ type: "task.create", title: "Again", text: gh(5) }).message).toBe('t5 is in the backlog. Ticket #5 is on t4 "First" already (Backlog).');
    expect(x.act({ type: "task.attach", id: "t2", url: gh(5) }).message).toContain('Ticket #5 is on t4 "First" already');
    x.act({ type: "task.attach", id: "t1", url: gh(7) });
    expect(x.act({ type: "task.attach", id: "t3", url: gh(7) }, crew("t3")).message).toBe(`Attached to t3: ${gh(7)}`);
  });
});

describe("the look before", () => {
  const issues: FoundIssue[] = [
    { number: 1, url: gh(1), title: "Export the orders list", body: "As CSV.", state: "open" },
    { number: 2, url: gh(2), title: "Slow start", body: "The orders export is not involved.", state: "closed" },
    { number: 3, url: gh(3), title: "Dark mode", body: "", state: "open" },
  ];
  const made = () => {
    const x = world();
    x.act({ type: "task.create", title: "Orders: export to a file", text: gh(1) });
    x.act({ type: "task.create", title: "Something else", text: "touches the export" });
    x.act({ type: "task.create", title: "Unrelated" });
    x.act({ type: "task.drop", id: "t2" });
    return x;
  };
  it("ranks cards and issues by the words that occur, titles first, and says which card has an issue", () => {
    expect(findText("export orders", made().board().tasks, issues).split("\n").slice(0, 7)).toEqual([
      "Cards (2):", '  t1 "Orders: export to a file" (backlog), #1', '  t2 "Something else" (dropped)',
      "GitHub issues (2):", `  #1 "Export the orders list" (open) ${gh(1)}, on t1`, `  #2 "Slow start" (closed) ${gh(2)}`, expect.stringContaining("ClickUp, Linear and Jira were not searched"),
    ]);
  });
  it("finds the address of a ticket as it is", () => {
    expect(findText(gh(1), made().board().tasks, issues)).toMatch(/Cards \(1\):\n {2}t1 .*\nGitHub issues \(1\):\n {2}#1 /);
  });
  it("still lists the cards when GitHub cannot be asked, and says so", () => {
    const text = findText("export", made().board().tasks, "gh is not installed");
    expect(text).toContain("t1");
    expect(text).toContain("GitHub issues were not searched: gh is not installed");
    expect(() => findText(" - ", [], [])).toThrow(/few words/);
  });
});

describe("merging two cards", () => {
  const two = () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship it", horizon: "week" });
    x.act({ type: "task.create", title: "Export", text: `Export it.\n${gh(1)}`, due: "2026-12-30", doneWhen: "A file is saved" });
    x.act({ type: "task.create", title: "Orders to CSV", text: `As CSV, with **all** columns.\n${gh(2)}`, due: "2026-12-28", difficulty: "hard", why: "many parts", doneWhen: "It opens in a sheet", unsure: { why: "which columns", reading: "all" }, goal: "g1", step: "2" });
    x.act({ type: "task.create", title: "Friend" });
    x.act({ type: "task.attach", id: "t1", url: "https://x.y/shared" });
    x.act({ type: "task.attach", id: "t2", url: "https://x.y/shared" });
    x.act({ type: "task.attach", id: "t2", url: "https://x.y/page", title: "Mock" });
    x.act({ type: "task.attach", id: "t2", url: "https://github.com/o/r/pull/7" });
    x.act({ type: "task.attach", id: "t2", path: x.root, title: "Notes" });
    x.act({ type: "task.attach", id: "t2", card: "t3" });
    return x;
  };
  it("gives the one that stays all of the other's text, tickets, links, files, dates and related cards", () => {
    const x = two();
    const before = structuredClone(x.get("t2"));
    const r = x.act({ type: "task.merge", id: "t2", into: "t1" });
    const t = x.get("t1");
    expect(t.text).toBe(`Export it.\n${gh(1)}\n\nMerged from t2 "Orders to CSV" (2026-12-23):\n\n${before.text}`);
    expect(x.card("t1").tickets!.map((k) => k.key)).toEqual(["#1", "#2"]);
    expect(t.links!.map((l) => [l.url, l.title])).toEqual([["https://x.y/shared", undefined], ["https://x.y/page", "Mock"], ["https://github.com/o/r/pull/7", "PR of t2"]]);
    expect(t.pr).toBeUndefined();
    expect(t.files).toMatchObject([{ path: x.root, title: "Notes" }]);
    expect(t).toMatchObject({ title: "Export", due: "2026-12-28", difficulty: "hard", difficultyWhy: "many parts", goal: "g1", step: "2", related: ["t3"], doneWhen: "A file is saved\n\nFrom t2: It opens in a sheet", unsure: { why: "which columns", reading: "all" }, stage: "backlog" });
    expect(x.get("t3").related).toEqual(["t2", "t1"]);
    expect(x.card("t3").relatedCards!.map((c) => c.id)).toEqual(["t1"]);
    // The other one is as it was, only dropped.
    const { text, links, files, pr, goal, due, doneWhen, unsure, related, title } = before;
    expect(x.get("t2")).toMatchObject({ text, links, files, pr, goal, due, doneWhen, unsure, related, title, stage: "dropped", mergedInto: "t1" });
    expect(r.message).toMatch(/^t2 is merged into t1 "Export": its text, links and files are there\..*reopen it to bring it back/);
    expect(x.store.events("alpha", { task: "t1" }).at(-1)).toMatchObject({ kind: "task.merged", text: 't2 "Orders to CSV" was merged into it' });
    expect(x.store.events("alpha", { task: "t2" }).at(-1)).toMatchObject({ kind: "task.dropped", text: "Merged into t1" });
    expect(taskText(x.card("t2"), x.board(), [])).toContain("Merged into t1");
  });
  it("comes back from the backlog move and from undo, and the other keeps what it got", () => {
    for (const type of ["task.reopen", "task.undo-drop"] as const) {
      const x = two();
      x.act({ type: "task.merge", id: "t2", into: "t1" });
      expect(x.act({ type, id: "t2" }).message).toContain("t1 keeps what it got from it");
      expect(x.get("t2").stage).toBe("backlog");
      expect(x.get("t2").mergedInto).toBeUndefined();
      expect(x.get("t1").text).toContain("Merged from t2");
    }
  });
  it("keeps the goal of the one that stays, and says so when they differ", () => {
    const x = two();
    x.act({ type: "goal.create", text: "Other goal", horizon: "week" });
    x.act({ type: "task.link", id: "t1", goal: "g2" });
    expect(x.act({ type: "task.merge", id: "t2", into: "t1" }).message).toContain('It keeps its own goal; t2 belonged to "Ship it".');
    expect(x.get("t1")).toMatchObject({ goal: "g2" });
    expect(x.get("t1").step).toBeUndefined();
  });
  it("refuses what would lose work, with the way out", () => {
    const x = two();
    expect(() => x.act({ type: "task.merge", id: "t1", into: "t1" })).toThrow(/with itself/);
    expect(() => x.act({ type: "task.merge", id: "t1", into: "t9" })).toThrow(/no task 't9'/);
    x.act({ type: "task.start", id: "t2" });
    expect(() => x.act({ type: "task.merge", id: "t2", into: "t1" })).toThrow(/t2 is being started/);
    x.run("t2");
    expect(() => x.act({ type: "task.merge", id: "t2", into: "t1" })).toThrow(/t2 was started. Merge the other way round \(t1 into t2\)/);
    x.act({ type: "task.create", title: "Kid", parent: "t2" });
    expect(() => x.act({ type: "task.merge", id: "t4", into: "t1" })).toThrow(/same level/);
    x.act({ type: "task.create", title: "Kid of a waiting one", parent: "t3" });
    expect(() => x.act({ type: "task.merge", id: "t3", into: "t1" })).toThrow(/open child tasks: t5/);
    x.act({ type: "task.drop", id: "t1" });
    expect(() => x.act({ type: "task.merge", id: "t1", into: "t2" })).toThrow(/t1 is dropped; reopen it first/);
  });
  it("waits while the steps of Done run for the one that stays", () => {
    const x = two();
    x.w.workflow = { steps: [{ name: "Merge", run: "true", timeoutMs: 1 }] };
    x.act({ type: "task.start", id: "t2" }); x.run("t2");
    x.engine.apply("alpha", { type: "report.finished", id: "t2", note: "ok" }, captain("t2"), { code: true, sha: "a", branch: "b" } as never);
    x.act({ type: "task.done", id: "t2" });
    expect(() => x.act({ type: "task.merge", id: "t1", into: "t2" })).toThrow(/Done workflow of t2 run/);
  });
  it("tells the session of the one that stays; a card that waited is at work again", () => {
    const x = two();
    x.act({ type: "task.start", id: "t2" }); x.run("t2");
    expect(x.act({ type: "task.merge", id: "t1", into: "t2" }).message).toContain("Its session gets the added text");
    expect(x.get("t2").messages.at(-1)).toMatchObject({ kind: "note", state: "pending", text: expect.stringMatching(/t1 "Export" was merged into your task t2[^]*Export it\.[^]*Done when: A file is saved/) });
    x.act({ type: "report.finished", id: "t2", note: "ok" }, captain("t2"));
    expect(x.card("t2").waiting?.kind).toBe("finished");
    x.act({ type: "task.merge", id: "t3", into: "t2" });
    expect(x.card("t2")).toMatchObject({ column: "progress", more: { edited: expect.any(Number) } });
    expect(x.card("t2").waiting).toBeUndefined();
    expect(x.get("t2").messages.at(-1)!.text).toContain("report finished again");
    expect(x.store.events("alpha", { task: "t2" }).filter((e) => e.kind === "task.more").map((e) => e.text)).toEqual(['At work again, t3 "Friend" was merged into it']);
  });
  it("says when the session of the one that stays has not heard of it", () => {
    const x = two();
    x.act({ type: "task.start", id: "t2" }); x.run("t2");
    x.w.lights.t2 = "closed";
    const sent = x.get("t2").messages.length;
    expect(x.act({ type: "task.merge", id: "t1", into: "t2" }).message).toContain("has not heard of it");
    expect(x.get("t2").messages).toHaveLength(sent);
  });
  it("is the operator's: the commander quotes them, a captain merges only two cards of its own crews", () => {
    const x = two();
    expect(() => x.act({ type: "task.merge", id: "t2", into: "t1" }, CMD)).toThrow(/own words/);
    x.act({ type: "task.start", id: "t1", as: "captain" }); x.run("t1");
    expect(() => x.act({ type: "task.merge", id: "t2", into: "t1" }, captain("t1"))).toThrow(/refused/);
    x.act({ type: "task.create", title: "Kid 1", text: "a", parent: "t1" }, captain("t1"));
    x.act({ type: "task.create", title: "Kid 2", text: "b", parent: "t1" }, captain("t1"));
    x.act({ type: "task.create", title: "Not its own", parent: "t2" });
    expect(() => x.act({ type: "task.merge", id: "t4", into: "t6" }, captain("t1"))).toThrow(/refused/);
    expect(() => x.act({ type: "task.merge", id: "t6", into: "t4" }, captain("t1"))).toThrow(/refused/);
    expect(() => x.act({ type: "task.merge", id: "t5", into: "t4" }, crew("t4"))).toThrow(/refused/);
    x.act({ type: "task.merge", id: "t5", into: "t4" }, captain("t1"));
    expect(x.get("t4").text).toBe('a\n\nMerged from t5 "Kid 2" (2026-12-23):\n\nb');
    x.act({ type: "task.drop", id: "t6" });
    x.act({ type: "task.merge", id: "t2", into: "t1" }, { ...CMD, word: "yes, merge them" });
    expect(x.store.events("alpha", { task: "t2" }).at(-1)!.by).toMatchObject({ role: "operator", via: "commander", word: "yes, merge them" });
  });
});

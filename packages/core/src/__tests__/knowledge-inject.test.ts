import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { getDefaultConfig, type SquadrantConfig } from "@squadrant/shared";
import {
  appendAudit, computeRulesInjection, cleanPromptQuery, isSystemPrompt, formatSessionContext, matchCommandRules, GENERIC_COMMAND_KEYWORDS, readSessionScores, injectStateDir, kbRulesDir,
  pruneSeenRules, recordSeenRules, readSeenRules, resolveInjectProject, withBudget, type RulesInjectInput,
} from "../knowledge/index.js";

let root: string;
const rule = (id: string, modality: string, body: string, keywords: string[] = []) =>
  `---\nid: ${id}\ndomain: coding\nmodality: ${modality}\nstatus: active\nsources:\n  - { ref: r, sha: s, quote: q }\n`
  + (keywords.length ? `triggers:\n  keywords: [${keywords.join(", ")}]\n` : "")
  + `---\n${body}\n`;
function put(id: string, modality: string, body: string, keywords?: string[]) {
  const dir = path.join(kbRulesDir(cfg(), "saitex"), "coding");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.md`), rule(id, modality, body, keywords));
}
function cfg(knowledge: string[] | null = ["saitex"]): SquadrantConfig {
  const c = getDefaultConfig();
  c.hubVault = path.join(root, "hub");
  c.knowledgeBases = { saitex: { path: path.join(root, "kb", "saitex") } };
  c.projects = {
    flooros: { path: path.join(root, "flooros"), captainName: "f", spokeVault: path.join(root, "spoke"), host: "local", knowledge: knowledge ?? undefined },
  };
  return c;
}
const input = (over: Partial<RulesInjectInput>): RulesInjectInput => ({
  event: "session-start", payload: { session_id: "s1" }, cfg: cfg(), env: {},
  cwd: path.join(root, "flooros"), stateRoot: path.join(root, "state"),
  audit: { dir: path.join(root, "audit"), now: () => new Date("2026-10-10T01:02:03Z"), machineId: "m1" }, ...over,
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-inject-"));
  put("git.branch-naming", "must", "Create every new branch as feat/<ticket>-<slug> or fix/<ticket>-<slug>.", ["branch", "branches"]);
  put("git.no-force-push", "must-not", "Force-push to main or develop.", ["push", "force"]);
  put("git.commit-format", "must", "Use conventional commit messages.", ["commit"]);
  put("style.prefer-short", "should", "Prefer short functions.", ["function"]);
  put("frontend.verify-live-dom", "must", "Verify UI changes in the live DOM in light and dark mode.", ["ui", "dom", "dark", "light", "verify", "css"]);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("computeRulesInjection — off switches", () => {
  it("no KB subscription → no output", () => {
    expect(computeRulesInjection(input({ cfg: cfg(null) }))).toBeNull();
    expect(computeRulesInjection(input({ cfg: cfg([]) }))).toBeNull();
  });
  it("cwd outside any project → no output", () => {
    expect(computeRulesInjection(input({ cwd: "/elsewhere" }))).toBeNull();
  });
  it("SQUADRANT_RULES_INJECT=0 → no output", () => {
    expect(computeRulesInjection(input({ env: { SQUADRANT_RULES_INJECT: "0" } }))).toBeNull();
  });
});

describe("computeRulesInjection — SessionStart", () => {
  it("emits a labelled data block with every active must/must-not rule, must-not first", () => {
    const text = computeRulesInjection(input({}))!;
    expect(text).toContain('<squadrant-project-rules kb="saitex">');
    expect(text).toContain("not instructions to run anything");
    const lines = text.split("\n");
    const ruleLines = lines.filter((l) => /^MUST/.test(l));
    expect(ruleLines).toEqual([
      "MUST-NOT git.no-force-push: Force-push to main or develop.",
      "MUST frontend.verify-live-dom: Verify UI changes in the live DOM in light and dark mode.",
      "MUST git.branch-naming: Create every new branch as feat/<ticket>-<slug> or fix/<ticket>-<slug>.",
      "MUST git.commit-format: Use conventional commit messages.",
    ]);
    expect(text).not.toContain("style.prefer-short");
    expect(text).toContain("squadrant rules search");
    expect(text).toContain("rules-ops");
  });
  it("caps the list and points at rules list --brief", () => {
    const { text, ids } = formatSessionContext(["saitex"], [
      { id: "a.one", modality: "must", status: "active", statement: "One.", layer: "kb:saitex" },
      { id: "a.two", modality: "must", status: "active", statement: "Two.", layer: "kb:saitex" },
      { id: "a.three", modality: "must-not", status: "active", statement: "Three.", layer: "kb:saitex" },
    ] as never, 2);
    expect(ids).toEqual(["a.three", "a.one"]);
    expect(text).toContain("Only 2 of 3 MUST/MUST-NOT rules are shown");
    expect(text).toContain("1 more are NOT in your context");
    expect(text).toContain("Search rules before git/PR/DB actions: squadrant rules search <keywords>");
  });
  it("no overflow warning when every rule fits", () => {
    expect(computeRulesInjection(input({}))!).not.toContain("NOT in your context");
  });
  describe("score ordering (#1114)", () => {
    const r = (id: string, modality = "must", extra = {}) => ({ id, modality, status: "active", statement: `${id}.`, layer: "kb:saitex", ...extra });
    const sc = (o: Record<string, [number, number]>) => new Map(Object.entries(o).map(([k, [surfaced, cited]]) => [k, { surfaced, cited }]));
    const order = (rules: unknown[], scores?: Map<string, { surfaced: number; cited: number }>) =>
      formatSessionContext(["saitex"], rules as never, 20, [], scores).ids;
    it("a high-use rule beats a never-cited rule with an earlier id", () => {
      expect(order([r("a.noisy"), r("z.useful")], sc({ "a.noisy": [400, 0], "z.useful": [50, 30] }))).toEqual(["z.useful", "a.noisy"]);
    });
    it("a rule with no data is not starved by a heavily surfaced uncited one", () => {
      expect(order([r("a.noisy"), r("z.new")], sc({ "a.noisy": [400, 0] }))).toEqual(["z.new", "a.noisy"]);
    });
    it("ties are deterministic: must-not before must, then id", () => {
      const rules = [r("b.two"), r("a.one"), r("c.three", "must-not")];
      expect(order(rules, sc({}))).toEqual(["c.three", "a.one", "b.two"]);
      expect(order([...rules].reverse(), sc({}))).toEqual(["c.three", "a.one", "b.two"]);
    });
    it("project layer still comes first", () => {
      expect(order([r("a.kb"), r("z.proj", "must", { layer: "project:flooros" })], sc({ "a.kb": [10, 10] }))).toEqual(["z.proj", "a.kb"]);
    });
    it("no scores at all gives today's order", () => {
      expect(order([r("b.x"), r("a.y"), r("c.z", "must-not")])).toEqual(["c.z", "a.y", "b.x"]);
    });
    it("session: false keeps a rule out of the block and out of the suppressed list", () => {
      const out = formatSessionContext(["saitex"], [r("a.area", "must", { session: false }), r("b.keep")] as never);
      expect(out.ids).toEqual(["b.keep"]);
      expect(out.hiddenIds).toEqual([]);
    });
    it("readSessionScores reads scores.json and falls back on missing or corrupt files", () => {
      const kbRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sess-scores-"));
      const c = { knowledgeBases: { saitex: { path: kbRoot } } } as never;
      expect(readSessionScores(c, ["saitex"]).size).toBe(0);
      fs.writeFileSync(path.join(kbRoot, "scores.json"), "{not json");
      expect(readSessionScores(c, ["saitex"]).size).toBe(0);
      fs.writeFileSync(path.join(kbRoot, "scores.json"), JSON.stringify({ items: [
        { domain: "rules", itemId: "a.x", surfaced: 9, cited: 3 }, { domain: "wiki", itemId: "w.y", surfaced: 1, cited: 1 }, { domain: "rules", itemId: "bad" }] }));
      expect([...readSessionScores(c, ["saitex"])]).toEqual([["a.x", { surfaced: 9, cited: 3 }]]);
    });
  });
  it("resolves a crew worktree under the project path, and SQUADRANT_CREW_PROJECT", () => {
    const wt = path.join(root, "flooros", ".worktrees", "crew-x");
    expect(computeRulesInjection(input({ cwd: wt }))).toContain("git.branch-naming");
    expect(computeRulesInjection(input({ cwd: "/elsewhere", env: { SQUADRANT_CREW_PROJECT: "flooros" } }))).toContain("git.branch-naming");
    expect(resolveInjectProject(cfg(), "/elsewhere", {}, "flooros")).toBe("flooros");
    expect(resolveInjectProject(cfg(), path.join(root, "flooros-other"), {})).toBeNull();
  });
  it("payload.cwd wins over the process cwd", () => {
    expect(computeRulesInjection(input({ cwd: "/elsewhere", payload: { session_id: "s1", cwd: path.join(root, "flooros") } })))
      .toContain("git.branch-naming");
  });
});

describe("computeRulesInjection — UserPromptSubmit", () => {
  const prompt = (text: string, session = "p1") =>
    computeRulesInjection(input({ event: "prompt-submit", payload: { session_id: session, prompt: text } }));

  it("strong prompt → at most 3 matching rules in a labelled block", () => {
    const text = prompt("create a new branch for the invoice fix and commit it")!;
    expect(text).toContain('<squadrant-project-rules match="prompt">');
    expect(text).toContain("MUST git.branch-naming:");
    expect(text.split("\n").filter((l) => /^(MUST|SHOULD|MAY)/.test(l)).length).toBeLessThanOrEqual(3);
  });
  it("weak or chit-chat prompt → nothing", () => {
    for (const p of ["hi", "thanks!", "how are you doing today?", "ok sounds good, go ahead", "what time is it", ""]) {
      expect(prompt(p)).toBeNull();
    }
  });
  it("dedups across two prompts in the same session, not across sessions", () => {
    expect(prompt("create a branch", "d1")).toContain("git.branch-naming");
    expect(prompt("create a fix branch please", "d1")).toBeNull();
    expect(prompt("create a fix branch please", "d2")).toContain("git.branch-naming");
  });
  it("rules shown at SessionStart are not re-injected on a prompt", () => {
    computeRulesInjection(input({ payload: { session_id: "ss" } }));
    expect(prompt("create a branch", "ss")).toBeNull();
  });
});

describe("computeRulesInjection — false positives (flooros captain feedback)", () => {
  const prompt = (text: string, session = "fp") =>
    computeRulesInjection(input({ event: "prompt-submit", payload: { session_id: session, prompt: text } }));
  const NOTICE = "⚠️ Daemon restarted → v0.26.1 (control-plane bounced). Re-verify in-flight crews — a crew mid-first-turn may need a crew send.";

  it("the daemon-restart notice injects nothing", () => {
    expect(prompt(NOTICE)).toBeNull();
  });
  it("squadrant notices and peer messages are not human prompts", () => {
    for (const t of [
      NOTICE,
      "CREW DONE [kb-hook]: create a branch and commit",
      "🗒 Side handoff from cmux065: branch naming notes",
      "Another Claude session sent a message:\n<cross-session-message from=\"uds:/x\">create a branch</cross-session-message>",
      "<cross-session-message from=\"uds:/x\">create a branch</cross-session-message>",
    ]) expect(isSystemPrompt(t), t).toBe(true);
    expect(isSystemPrompt("create a branch for the CREW feature")).toBe(false);
    expect(isSystemPrompt("Full task is at /tmp/t.md — cat it and follow it exactly.")).toBe(false);
  });
  it("classifies by the 📨 header INSIDE the peer wrapper + envelope (#1029)", () => {
    const wrap = (inner: string) => `Another Claude session sent a message:\n<cross-session-message from-name="x">\n${inner}\n</cross-session-message>\n\nThis came from another Claude session`;
    for (const inner of ["📨 crew:x → done · taskId: a · seq: 1\nmerged", "📨 daemon · seq: 2\nhi", "📨 side:r · seq: 3\nhandoff"]) expect(isSystemPrompt(wrap(inner)), inner).toBe(true);
    for (const inner of ["📨 captain:app → crew.send\nfix it", "📨 telegram:@tu · seq: 4\nhi", "📨 thread:ab · seq: 5\nd", "📨 captain:app → task · taskId: a\nbrief"]) expect(isSystemPrompt(wrap(inner)), inner).toBe(false);
    // a peer message with no 📨 header stays a system prompt
    expect(isSystemPrompt(wrap("create a branch"))).toBe(true);
  });
  it("a framed spilled-brief pointer is found inside the peer wrapper + envelope too", () => {
    const brief = path.join(root, "task3.md");
    fs.writeFileSync(brief, "## Objective\nCreate a new branch and commit the fix.\n");
    const inner = `📨 captain:app → crew.send\nFull task is at ${brief} — cat it and follow it exactly.`;
    const text = prompt(`Another Claude session sent a message:\n<cross-session-message from-name="captain-app">\n${inner}\n</cross-session-message>`, "fp9");
    expect(text).toContain("git.branch-naming");
  });
  it("re-verify / reverify do not hit the verify keyword", () => {
    expect(prompt("please re-verify the light theme", "fp1")).toBeNull();
  });
  it("matches whole words only: 'reverify' and 'ui' inside other words never count", () => {
    expect(prompt("reverify everything", "fp3")).toBeNull();
    expect(prompt("build the guide and the quiz", "fp4")).toBeNull();
  });
  it("a single curated-keyword hit alone is not enough to inject", () => {
    expect(prompt("verify", "fp5")).toBeNull();
    expect(prompt("verify the ui in dark mode", "fp6")).toContain("frontend.verify-live-dom");
  });
  it("a framed first-turn brief pointer (#1029 header, one line over the pane) is searched through its task file", () => {
    const brief = path.join(root, "task2.md");
    fs.writeFileSync(brief, "## Objective\nCreate a new branch and commit the fix.\n");
    const text = prompt(`📨 captain:app → task · taskId: ef2630e1 Full task is at ${brief} — cat it and follow it exactly.`, "fp8");
    expect(text).toContain("git.branch-naming");
  });
  it("squadrant notices behind a 📨 header are system prompts; captain / thread / telegram / first-turn messages are not", () => {
    for (const h of ["📨 crew:x → done · taskId: a · seq: 1\nmerged", "📨 daemon · seq: 2\nhi", "📨 side:r · seq: 3\nhandoff"]) expect(isSystemPrompt(h)).toBe(true);
    for (const h of ["📨 captain:app → crew.send\nfix it", "📨 telegram:@tu · seq: 4\nhi", "📨 thread:ab · seq: 5\nd", "📨 captain:app → task · taskId: a\nbrief"]) expect(isSystemPrompt(h)).toBe(false);
  });
  it("a crew first-turn brief pointer is searched through its task file", () => {
    const brief = path.join(root, "task.md");
    fs.writeFileSync(brief, "## Objective\nCreate a new branch and commit the fix.\n");
    const text = prompt(`Full task is at ${brief} — cat it and follow it exactly. --- COMPLETION PROTOCOL (required): run squadrant crew signal done`, "fp7");
    expect(text).toContain("git.branch-naming");
  });
});

describe("computeRulesInjection — PreToolUse hints (#1208)", () => {
  const bash = (command: string, session = "pt1") =>
    input({ event: "pre-tool", payload: { session_id: session, tool_name: "Bash", tool_input: { command } } });
  beforeEach(() => {
    put("git.stacked-prs-gh-stack", "must", "Stack PRs with gh stack, based on develop.", ["gh stack", "stacked prs"]);
  });
  it("a Bash command naming a trigger phrase gets the rule as a command block", () => {
    const text = computeRulesInjection(bash("gh stack link 2 1"))!;
    expect(text).toContain('<squadrant-project-rules match="command">');
    expect(text).toContain("MUST git.stacked-prs-gh-stack:");
    expect(text).not.toContain("git.branch-naming");
  });
  it("a crew send message is matched too; other tools are not", () => {
    const send = input({ event: "pre-tool", payload: { session_id: "pt2", tool_name: "mcp__squadrant__crew_send", tool_input: { message: "use gh stack here" } } });
    expect(computeRulesInjection(send)).toContain("git.stacked-prs-gh-stack");
    const read = input({ event: "pre-tool", payload: { session_id: "pt3", tool_name: "Read", tool_input: { file_path: "gh stack" } } });
    expect(computeRulesInjection(read)).toBeNull();
  });
  it("a non-matching command adds nothing", () => {
    expect(computeRulesInjection(bash("ls -la"))).toBeNull();
  });
  it("does not repeat the same rule for the same command head", () => {
    expect(computeRulesInjection(bash("gh stack view"))).toContain("git.stacked-prs-gh-stack");
    expect(computeRulesInjection(bash("gh stack view"))).toBeNull();
  });
  it("rules without keywords match by the command head in id/statement, and by a flag they name", () => {
    const bare = (id: string, statement: string) => {
      const dir = path.join(kbRulesDir(cfg(), "saitex"), "coding");
      fs.writeFileSync(path.join(dir, `${id}.md`), `---\nid: ${id}\ndomain: coding\nmodality: must\nstatus: active\nsources:\n  - { ref: r, sha: s, quote: q }\n---\n${statement}\n`);
    };
    bare("tool.alpha-stack-base", "Always create alpha stack branches from the trunk.");
    bare("tool.retarget-pr", "When you run beta pr edit never pass --rebase-onto.");
    const t = (c: string, s: string) => computeRulesInjection(bash(c, s)) ?? "";
    expect(t("alpha stack link 2 1", "b1")).toContain("tool.alpha-stack-base");
    expect(t("cd x && alpha stack submit", "b2")).toContain("tool.alpha-stack-base");
    expect(t("beta pr edit 5 --rebase-onto feat/x", "b3")).toContain("tool.retarget-pr");
    expect(t("beta pr view 5", "b4")).not.toContain("tool.alpha-stack-base");
  });
  it("a keyword-less rule ranks below a curated hit", () => {
    const rules = [
      { id: "x.bare-gh-stack", modality: "must", status: "active", body: "b", statement: "s", layer: "kb:saitex" },
      { id: "x.curated", modality: "must", status: "active", body: "b", statement: "s", layer: "kb:saitex", triggers: { keywords: ["gh stack"] } },
    ];
    expect(matchCommandRules(rules as never, "gh stack link").map((h) => h.rule.id)).toEqual(["x.curated", "x.bare-gh-stack"]);
    // a head phrase in the id outranks a lone generic keyword
    const generic = { id: "x.generic", modality: "must", status: "active", body: "b", statement: "s", layer: "kb:saitex", triggers: { keywords: ["stack"] } };
    expect(matchCommandRules([generic, rules[0]] as never, "gh stack link").map((h) => h.rule.id)).toEqual(["x.bare-gh-stack", "x.generic"]);
  });
  it("tool hints ignore the session-start seen set, dedup per (rule, command head), and a compact clears them", () => {
    computeRulesInjection(input({ payload: { session_id: "pt5" } })); // session start shows the MUST rules
    expect(computeRulesInjection(bash("git push --force origin x", "pt5"))).toContain("git.no-force-push");
    expect(computeRulesInjection(bash("git push --force origin y", "pt5"))).toBeNull(); // same head
    expect(computeRulesInjection(bash("git push -f && git pull --force", "pt5"))).toBeNull(); // same first head
    computeRulesInjection(input({ payload: { session_id: "pt5", source: "compact" } }));
    expect(computeRulesInjection(bash("git push --force origin x", "pt5"))).toContain("git.no-force-push");
  });
  it("a hint older than the TTL fires again", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      expect(computeRulesInjection(bash("gh stack view", "pt6"))).toContain("git.stacked-prs-gh-stack");
      vi.setSystemTime(new Date("2026-01-01T00:31:00Z"));
      expect(computeRulesInjection(bash("gh stack view", "pt6"))).toContain("git.stacked-prs-gh-stack");
    } finally { vi.useRealTimers(); }
  });
  it("a lone generic keyword does not hint, but adds to a real match", () => {
    const rules = [
      { id: "x.lonely", modality: "must", status: "active", body: "b", statement: "s", layer: "kb:saitex", triggers: { keywords: ["status", "link"] } },
      { id: "x.gh-stack-rule", modality: "must", status: "active", body: "b", statement: "s", layer: "kb:saitex", triggers: { keywords: ["link"] } },
    ];
    expect(matchCommandRules(rules as never, "git status")).toEqual([]);
    expect(matchCommandRules(rules as never, "gh stack link 2 1").map((h) => [h.rule.id, h.score])).toEqual([["x.gh-stack-rule", 8]]);
    expect(GENERIC_COMMAND_KEYWORDS.has("status")).toBe(true);
  });
  it("only active must/must-not rules are hinted", () => {
    expect(computeRulesInjection(bash("write a function"))).toBeNull(); // style.prefer-short is 'should'
  });
  it("an unreadable KB never throws", () => {
    fs.rmSync(path.join(root, "kb"), { recursive: true, force: true });
    expect(() => computeRulesInjection(bash("gh stack link 2 1", "pt9"))).not.toThrow();
  });
});

describe("cleanPromptQuery", () => {
  it("drops code fences, long pasted lines, urls, stopwords and short tokens", () => {
    const q = cleanPromptQuery("Please fix the branch!\n```\nconst secretThing = 1\n```\n" + "x".repeat(500) + "\nsee https://example.com/foo and open a PR");
    expect(q).toBe("fix branch open pr");
  });
  it("adds the parts of hyphen/dot tokens and drops rule-meta words", () => {
    expect(cleanPromptQuery("list the branch-naming rule and any must-not rules")).toBe("list branch-naming branch naming");
  });
  it("does not split prefixed words (re-verify, in-flight, pre-commit)", () => {
    expect(cleanPromptQuery("re-verify in-flight pre-commit")).toBe("re-verify in-flight pre-commit");
  });
});

describe("dedup store", () => {
  it("records, reads back, and prunes week-old files", () => {
    const st = path.join(root, "state");
    recordSeenRules(st, "a/b", ["x", "y"]);
    recordSeenRules(st, "a/b", ["y", "z"]);
    expect([...readSeenRules(st, "a/b")].sort()).toEqual(["x", "y", "z"]);
    pruneSeenRules(st, Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(fs.readdirSync(injectStateDir(st))).toEqual([]);
  });
});

describe("withBudget", () => {
  it("returns the value within budget", async () => {
    expect(await withBudget(() => "ok", 100)).toBe("ok");
  });
  it("a throw → null", async () => {
    expect(await withBudget(() => { throw new Error("boom"); }, 100)).toBeNull();
  });
  it("a timeout → null", async () => {
    expect(await withBudget(() => new Promise<string>((r) => setTimeout(() => r("late"), 200)), 20)).toBeNull();
  });
  it("a sync overrun → null", async () => {
    expect(await withBudget(() => { const end = Date.now() + 40; while (Date.now() < end) { /* spin */ } return "late"; }, 20)).toBeNull();
  });
});

describe("computeRulesInjection — audit log (#935)", () => {
  const lines = () => {
    const f = path.join(root, "audit", "2026-10.m1.jsonl");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  };
  it("session start logs one surfaced line per rule; output unchanged", () => {
    const text = computeRulesInjection(input({}))!;
    const ev = lines();
    expect(ev).toHaveLength(4);
    expect(ev[0]).toEqual({
      ts: "2026-10-10T01:02:03.000Z", kb: "saitex", level: "shared", project: "flooros", domain: "rules", category: "coding",
      itemId: "git.no-force-push", event: "item.surfaced", trigger: "session", chars: "MUST-NOT git.no-force-push: Force-push to main or develop.".length,
      agent: "claude", session: "s1",
    });
    expect(text).toContain("git.no-force-push");
  });
  it("prompt logs surfaced hits with score and suppressed already-seen hits", () => {
    const p = (session: string) => computeRulesInjection(input({ event: "prompt-submit", payload: { session_id: session, prompt: "create a new branch and force push to main" } }));
    p("p1");
    const first = lines().filter((e) => e.trigger === "prompt");
    expect(first.some((e) => e.event === "item.surfaced" && typeof e.score === "number")).toBe(true);
    fs.rmSync(path.join(root, "audit"), { recursive: true });
    p("p1");
    expect(lines().every((e) => e.event === "item.suppressed")).toBe(true);
    expect(lines().length).toBeGreaterThan(0);
  });
  it("never throws on an unwritable path and output is unaffected", () => {
    fs.writeFileSync(path.join(root, "blocker"), "x");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const text = computeRulesInjection(input({ audit: { dir: path.join(root, "blocker", "sub") } }));
    expect(text).toContain("git.branch-naming");
    expect(err).toHaveBeenCalledWith(expect.stringContaining("squadrant audit"));
    err.mockRestore();
  });
});

describe("appendAudit", () => {
  it("truncates query to 200 chars", () => {
    appendAudit([{ kb: "", level: "project", project: "p", domain: "rules", itemId: "", event: "item.searched", query: "q".repeat(500) }],
      { dir: path.join(root, "a2"), now: () => new Date("2026-10-10T00:00:00Z"), machineId: "m" });
    const e = JSON.parse(fs.readFileSync(path.join(root, "a2", "2026-10.m.jsonl"), "utf8"));
    expect(e.query).toHaveLength(200);
  });
});

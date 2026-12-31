import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DANGERS, dangers, parseDiff } from "../index.js";

const file = (path: string, added: string[] = ["const a = 1;"], removed: string[] = []) =>
  [`diff --git a/${path} b/${path}`, "index 1111111..2222222 100644", `--- a/${path}`, `+++ b/${path}`, `@@ -1,${removed.length} +1,${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n");
const rules = (...files: string[]) => [...new Set(dangers(parseDiff(files.join("\n"))).map((d) => d.rule))].sort();

describe("reading a diff", () => {
  it("gives each file with what was added and taken away", () => {
    expect(parseDiff([file("a/b.ts", ["x", "++y"], ["-- z"]), file("c.ts")].join("\n"))).toEqual([
      { path: "a/b.ts", added: ["x", "++y"], removed: ["-- z"] },
      { path: "c.ts", added: ["const a = 1;"], removed: [] },
    ]);
  });
  it("knows a file that is new, deleted, moved or no text", () => {
    const text = [
      "diff --git a/new.ts b/new.ts", "new file mode 100644", "index 0000000..1111111", "--- /dev/null", "+++ b/new.ts", "@@ -0,0 +1 @@", "+x",
      "diff --git a/old.ts b/old.ts", "deleted file mode 100644", "index 1111111..0000000", "--- a/old.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-x",
      "diff --git a/from.ts b/to.ts", "similarity index 100%", "rename from from.ts", "rename to to.ts",
      "diff --git a/p.png b/p.png", "index 1..2 100644", "Binary files a/p.png and b/p.png differ",
    ].join("\n");
    expect(parseDiff(text)).toEqual([
      { path: "new.ts", added: ["x"], removed: [] },
      { path: "old.ts", added: [], removed: ["x"] },
      { path: "to.ts", from: "from.ts", added: [], removed: [] },
      { path: "p.png", added: [], removed: [] },
    ]);
  });
});

describe("the dangerous list", () => {
  it("has the eight rules of the design", () => { expect(DANGERS).toHaveLength(8); });

  it("lets an ordinary fix through", () => {
    expect(rules(file("packages/core/src/daemon/interactive-probe.ts"), file("packages/core/src/daemon/__tests__/probe.test.ts"), file("docs/reference.md"))).toEqual([]);
    expect(rules(file("packages/patrol/src/page-client.ts"), file("packages/patrol/src/sources.ts"))).toEqual([]);
  });

  it("knows what moved in with heal: what it does restarts the daemon, how health is read and shown decides nothing", () => {
    for (const n of ["health", "health-view", "status-observer", "exit-marker", "down-notice", "probe-error"]) expect(rules(file(`packages/patrol/src/${n}.ts`)), n).toEqual([]);
    // The sleep clock says when a crew may be cancelled.
    expect(rules(file("packages/patrol/src/suspensions.ts"))).toEqual([2]);
  });

  it.each([
    [1, "packages/shared/src/config.ts"], [1, "packages/cli/src/commands/projects.ts"], [1, "packages/core/src/planner/store.ts"], [1, "packages/core/src/knowledge/migrate.ts"], [1, "packages/workspace-catalog/src/store.ts"],
    [1, "packages/workspaces/src/native-hooks/native-hook-source.ts"],
    [2, "packages/core/src/permission-gate.ts"], [2, "packages/core/src/planner/engine.ts"], [2, "packages/core/src/daemon/gates.ts"], [2, "packages/cli/src/commands/gate.ts"],
    [2, "packages/agents/src/interactive/claude.ts"], [2, "plugin/hooks/thread-controller.ts"], [2, ".squadrant/verify.json"], [2, "packages/core/src/telegram/bridge.ts"],
    [3, "packages/core/src/launchd.ts"], [3, "packages/core/src/planner/heal.ts"], [3, "packages/patrol/src/danger.ts"], [3, "packages/patrol/src/keep.ts"], [3, "packages/cli/src/commands/update.ts"],
    [4, ".github/workflows/ci.yml"], [4, "packages/core/src/router/auth.ts"],
    [6, "pnpm-lock.yaml"],
  ])("rule %i: %s", (rule, path) => {
    expect(rules(file(path as string))).toContain(rule);
    expect(dangers(parseDiff(file(path as string))).find((d) => d.rule === rule)!.why).toContain(path as string);
  });

  it("knows the files that decide for Patrol, by names they really have", () => {
    const root = join(import.meta.dirname, "../../../..");
    const own: [number, string][] = [
      ...["fault-card", "fault-gate", "engine", "runtime", "requests", "review", "rounds", "finish-check", "workflow"].map((n): [number, string] => [2, `packages/core/src/planner/${n}.ts`]),
      ...["core/src/planner/heal", "core/src/planner/patrol-run", "core/src/daemon/start", "core/src/daemon/server", "core/src/daemon/planner", "shared/src/patrol", "cli/src/squadrantd", "cli/src/lib/planner-host", "cli/src/lib/patrol-actions",
        "patrol/src/danger", "patrol/src/clean", "patrol/src/queue", "patrol/src/heals", "patrol/src/heal-brief", "patrol/src/heal-command", "cli/src/commands/heal", "patrol/src/rules", "patrol/src/faults", "patrol/src/run", "patrol/src/keep"].map((n): [number, string] => [3, `packages/${n}.ts`]),
    ];
    for (const [rule, path] of own) {
      expect(existsSync(join(root, path)), path).toBe(true);
      expect(rules(file(path)), path).toContain(rule);
    }
  });
  it("asks for a file that nobody has looked at: a new module, a script, the build, what agents are told", () => {
    for (const p of ["packages/core/src/brand-new.ts", "packages/cli/src/lib/planner-hook.ts", "packages/core/src/peer-first-turn.ts", "packages/shared/src/provider-preset.ts", "scripts/x.sh", "tsup.config.ts", "templates/captain.md", "plugin/skills/gate/SKILL.md", "CLAUDE.md"]) {
      expect(dangers(parseDiff(file(p))), p).toEqual([{ rule: 2, why: expect.stringContaining(p) }]);
    }
    expect(rules(file("docs/reference.md"), file("README.md"), file("packages/web/src/__tests__/new.test.ts"))).toEqual([]);
  });
  it("calls no file plain that holds a word of approving, launchd, a secret, saving the config or restarting the daemon, but for these", () => {
    const root = join(import.meta.dirname, "../../../..");
    const HANDLES = new RegExp([
      "dangerously", "bypassPermissions", "permission-?[mM]ode", "permissions:", "approvalPolicy", "sandbox", "permission\\.(?:asked|replied|updated)", "permissionDecision", "TrustDialog", "trustPanel",
      "approvedBy: ?[\"']", "formatApproval", "behavior: ?[\"'](?:allow|deny)", "allowedTools", "[\"'](?:accept|decline)[\"']", "role: ?[\"']operator[\"'], ?via",
      "[\"'`]launchctl[\"'`]", "botToken", "ANTHROPIC_(?:API_KEY|AUTH_TOKEN)",
      "saveConfig", "(?:reloadOrRestart|restart|ensure|start|stop)Daemon\\b",
    ].join("|"));
    const files = readdirSync(join(root, "packages"), { recursive: true, encoding: "utf-8" }).filter((f) => /^[^/]+\/src\/.*\.tsx?$/.test(f) && !/__tests__|\.test\.ts$/.test(f)).map((f) => join("packages", f));
    const plain = files.filter((f) => rules(file(f)).length === 0);
    expect(plain.length).toBeGreaterThan(80);
    // The button only: the door decides who may accept.
    expect(plain.filter((f) => HANDLES.test(readFileSync(join(root, f), "utf-8")))).toEqual(["packages/patrol/src/page-client.ts"]);
  });
  it("sees a listed file that was moved away or deleted", () => {
    expect(rules(["diff --git a/packages/core/src/gate.ts b/packages/core/src/g2.ts", "similarity index 100%", "rename from packages/core/src/gate.ts", "rename to packages/core/src/g2.ts"].join("\n"))).toEqual([2]);
    expect(rules(["diff --git a/packages/core/src/gate.ts b/packages/core/src/gate.ts", "deleted file mode 100644", "--- a/packages/core/src/gate.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-x"].join("\n"))).toEqual([2]);
  });

  it("rule 1: code that deletes, but not in a test", () => {
    expect(rules(file("packages/cli/src/commands/status.ts", ["  rmSync(dir, { recursive: true });"]))).toEqual([1]);
    expect(rules(file("packages/cli/src/commands/status.ts", ["  await fs.unlink(file);"]))).toEqual([1]);
    expect(rules(file("packages/cli/src/__tests__/x.test.ts", ["  rmSync(dir, { recursive: true });"]))).toEqual([]);
    expect(rules(file("packages/cli/src/commands/status.ts", ["const a = 1;"], ["  rmSync(dir);"]))).toEqual([]);
  });

  it("rule 4: a line that publishes, forces a push or merges", () => {
    for (const l of ["npm publish", "git push --force origin x", "git push -f", "gh release create v1", "git(['push', '--force-with-lease'])", "gh pr merge 3"]) expect(rules(file("packages/cli/src/commands/status.ts", [l]))).toEqual([4]);
  });

  it("rule 6 a dependency, rule 4 the rest of package.json", () => {
    expect(rules(file("packages/web/package.json", ['    "left-pad": "^1.3.0",']))).toEqual([6]);
    expect(rules(file("package.json", ['    "build": "tsup && node x.mjs",']))).toEqual([4]);
    expect(rules(file("package.json", ['  "version": "1.0.0",']))).toEqual([4]);
  });

  it("rule 8: more than 300 changed lines, tests left out", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `const a${i} = 1;`);
    expect(rules(file("packages/web/src/render.ts", many(300)), file("packages/web/src/__tests__/a.test.ts", many(900)))).toEqual([]);
    expect(rules(file("packages/web/src/render.ts", many(200), many(101)))).toEqual([8]);
  });
});

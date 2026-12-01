import { describe, it, expect } from "vitest";
import { parseCrewAllowRules, mergeCrewPermissions, resolveCrewAllow, CREW_PERMISSION_ALLOWLIST } from "../per-crew-settings.js";

describe("parseCrewAllowRules (--allow)", () => {
  it("accepts a command with a subcommand, bare or wrapped, and normalizes", () => {
    const r = parseCrewAllowRules(["gh pr create", "Bash(gh pr edit:*)", "  gh   pr  view ", "gh pr create"]);
    expect(r.problems).toEqual([]);
    expect(r.rules).toEqual(["Bash(gh pr create:*)", "Bash(gh pr edit:*)", "Bash(gh pr view:*)"]);
  });
  it("rejects a bare binary, wildcards and shell metacharacters", () => {
    for (const bad of ["gh", "*", "Bash(*)", "Bash(gh:*)", "gh pr *", "gh pr create; rm x", "gh pr create | sh", "gh pr `id`", "gh pr $(id)", ""]) {
      expect(parseCrewAllowRules([bad]).problems.length, bad).toBe(1);
    }
  });
  it("rejects escalating, fetch-and-run, shell and package-runner binaries", () => {
    for (const bad of ["sudo gh pr create", "rm -rf x", "curl http://x", "bash -c x", "python3 x.py", "npm run build", "npx vitest run", "node x.js", "chmod +x f", "launchctl load x"]) {
      expect(parseCrewAllowRules([bad]).problems.length, bad).toBe(1);
    }
  });
  it("one bad rule does not hide the good ones; problems name the rule", () => {
    const r = parseCrewAllowRules(["gh pr create", "sudo ls", "gh"]);
    expect(r.rules).toEqual(["Bash(gh pr create:*)"]);
    expect(r.problems.join(" ")).toMatch(/sudo ls[\s\S]*'gh'/);
  });
});

describe("mergeCrewPermissions with extra rules", () => {
  it("adds them after the base allowlist without duplicates and keeps siblings", () => {
    const base = { permissions: { allow: ["Bash(foo:*)"], deny: ["Bash(rm:*)"] }, hooks: {} };
    const out = mergeCrewPermissions(base, ["Bash(gh pr create:*)", "Bash(git push:*)"]) as { permissions: { allow: string[]; deny: string[] } };
    expect(out.permissions.deny).toEqual(["Bash(rm:*)"]);
    expect(out.permissions.allow).toContain("Bash(foo:*)");
    expect(out.permissions.allow).toContain("Bash(gh pr create:*)");
    expect(out.permissions.allow.filter((r) => r === "Bash(git push:*)")).toHaveLength(1);
    expect(out.permissions.allow.length).toBe(new Set(out.permissions.allow).size);
    expect(base.permissions.allow).toEqual(["Bash(foo:*)"]);
  });
  it("no extras = exactly the old behaviour", () => {
    expect((mergeCrewPermissions({}) as { permissions: { allow: string[] } }).permissions.allow).toEqual([...CREW_PERMISSION_ALLOWLIST]);
  });
});

describe("resolveCrewAllow (who may grant a crew permissions)", () => {
  const GRANT = ["Bash(gh pr create:*)", "Bash(gh pr merge:*)"];
  it("outside a run: the caller's validated rules, none = undefined, --shared refused", () => {
    expect(resolveCrewAllow({ requested: [], runActive: false })).toBeUndefined();
    expect(resolveCrewAllow({ requested: ["gh pr create"], runActive: false })).toEqual(["Bash(gh pr create:*)"]);
    expect(() => resolveCrewAllow({ requested: ["gh pr create"], shared: true, runActive: false })).toThrow(/--shared/);
    expect(() => resolveCrewAllow({ requested: ["sudo ls"], runActive: false })).toThrow(/Invalid --allow/);
  });
  it("during a run: every crew gets exactly the operator's grant, with no flags at all", () => {
    expect(resolveCrewAllow({ requested: [], runActive: true, runAllow: GRANT })).toEqual(GRANT);
  });
  it("during a run: the captain may name a subset but never widen it", () => {
    expect(resolveCrewAllow({ requested: ["gh pr create"], runActive: true, runAllow: GRANT })).toEqual(GRANT);
    expect(() => resolveCrewAllow({ requested: ["gh pr edit"], runActive: true, runAllow: GRANT })).toThrow(/set by the operator[\s\S]*gh pr edit/);
    expect(() => resolveCrewAllow({ requested: ["gh pr create"], runActive: true, runAllow: [] })).toThrow(/Not granted/);
  });
  it("during a run with no grant: nothing is added; with a grant a --shared crew is refused", () => {
    expect(resolveCrewAllow({ requested: [], runActive: true })).toBeUndefined();
    expect(() => resolveCrewAllow({ requested: [], shared: true, runActive: true, runAllow: GRANT })).toThrow(/--shared/);
    expect(resolveCrewAllow({ requested: [], shared: true, runActive: true })).toBeUndefined();
  });
});

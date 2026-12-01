import { describe, it, expect } from "vitest";
import { parseCrewAllowRules, mergeCrewPermissions, CREW_PERMISSION_ALLOWLIST } from "../per-crew-settings.js";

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

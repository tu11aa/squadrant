import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allRoots, classify, DEFAULT_KINDS_YAML, groupOf, KindsError, loadKinds, parseKinds } from "../kinds.js";

let dir: string, file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-kinds-")); file = path.join(dir, "kinds.yaml"); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("loadKinds", () => {
  it("writes the defaults once and never rewrites an existing file", () => {
    const k = loadKinds(file);
    expect(Object.keys(k.kinds).sort()).toEqual(["backlog", "backup", "brief", "decision", "draft", "link", "live-check", "log", "meeting", "plan", "proto", "report", "research", "review", "scratch", "source", "spec", "tool", "unsorted"]);
    for (const n of ["draft", "scratch"]) expect(k.kinds[n].retention).toEqual({ fallback_days: 90, then: "delete" });
    for (const n of ["brief", "report", "review", "log", "live-check"]) expect(k.kinds[n].retention).toEqual({ fallback_days: 90, then: "hide" });
    for (const n of ["spec", "decision", "meeting", "backlog"]) expect(k.kinds[n].retention).toBe("keep");
    expect(k.kinds.plan.retention).toEqual({ closed_days: 30, fallback_days: 365, then: "hide" });
    expect(k.kinds.backup.retention).toEqual({ fallback_days: 90, then: "hide", delete_days: 180 });
    fs.utimesSync(file, 1000, 1000);
    loadKinds(file);
    expect(fs.statSync(file).mtimeMs).toBe(1_000_000);
  });

  it("create: false uses the defaults and writes nothing", () => {
    expect(loadKinds(file, { create: false }).kinds.spec).toBeDefined();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("every default kind sits in a group that carries label, colour and icon; a kind without one is Not sorted", () => {
    const k = parseKinds(DEFAULT_KINDS_YAML, "x");
    const by = (g: string) => Object.keys(k.kinds).filter((n) => groupOf(k, n).id === g);
    expect(by("before")).toEqual(["research", "spec", "proto", "plan", "brief", "backlog"]);
    expect(by("after")).toEqual(["report", "review", "log", "live-check", "decision", "backup"]);
    expect(by("outside")).toEqual(["source", "meeting", "link"]);
    expect(by("throwaway")).toEqual(["draft", "scratch"]);
    expect(by("tools")).toEqual(["tool"]);
    expect(groupOf(k, "spec")).toMatchObject({ label: "Before the work", color: "--f-plans", icon: "plans" });
    const bare = parseKinds("kinds: { unsorted: { describe: x, retention: keep }, cv: { describe: y, retention: keep } }", "x");
    expect(groupOf(bare, "cv")).toMatchObject({ id: "unsorted", label: "Not sorted" });
    expect(groupOf(bare, "gone-kind").id).toBe("unsorted");
  });

  const U = "unsorted: { describe: x, retention: keep }";
  it.each([
    ["broken YAML names the line", "kinds:\n  spec: { describe: x\nrules: [", /kinds\.yaml.*\(3:|line 3/s],
    ["a rule naming an unknown kind", `kinds: { ${U} }\nrules: [{ kind: nope, match: "**" }]`, /nope/],
    ["no unsorted kind", "kinds: { spec: { describe: x, retention: keep } }", /unsorted/],
    ["an unsorted kind with a delete rule", "kinds: { unsorted: { describe: x, retention: { fallback_days: 7, then: delete } } }", /"unsorted".*must be keep/],
    ["an unsorted kind that is hidden after a while", "kinds: { unsorted: { describe: x, retention: { fallback_days: 7, then: hide } } }", /"unsorted".*must be keep/],
    ["retention without fallback_days", `kinds: { ${U}, brief: { describe: x, retention: { closed_days: 3, then: delete } } }`, /brief.*fallback_days/],
    ["retention with a bad then", `kinds: { ${U}, brief: { describe: x, retention: { fallback_days: 3, then: burn } } }`, /brief.*then/],
    ["delete_days on a delete kind", `kinds: { ${U}, brief: { describe: x, retention: { fallback_days: 3, then: delete, delete_days: 9 } } }`, /brief.*delete_days only with then: hide/],
    ["delete_days not after the hide", `kinds: { ${U}, brief: { describe: x, retention: { fallback_days: 9, then: hide, delete_days: 9 } } }`, /brief.*delete_days above/],
    ["an unknown group", `kinds: { ${U}, brief: { describe: x, retention: keep, group: zz } }`, /brief.*zz/],
    ["a group colour that is no colour", `groups: { a: { label: A, color: "red;}" , icon: docs } }\nkinds: { ${U} }`, /group "a".*color/],
    ["a misspelt section", `kinds: { ${U} }\nrule: []`, /rule/],
    ["a rule without match", `kinds: { ${U} }\nrules: [{ kind: unsorted }]`, /match/],
    ["a kind name that is no folder name", `kinds: { ${U}, "../x": { describe: x, retention: keep } }`, /\.\.\/x/],
    ["an empty file", "", /kinds/],
  ])("%s → KindsError", (_n, yaml, msg) => {
    fs.writeFileSync(file, yaml);
    expect(() => loadKinds(file)).toThrow(KindsError);
    expect(() => loadKinds(file)).toThrow(msg);
    expect(fs.readFileSync(file, "utf8")).toBe(yaml);
  });

  it("allRoots: one per project under the workspace root, then the file's own roots with ~ expanded", () => {
    const k = parseKinds(`kinds: { ${U} }\nroots: [{ path: "~/x/raw", project: demo }]`, "x");
    expect(allRoots(k, ["alpha"])).toEqual([
      { path: path.join(process.env.SQUADRANT_WORKSPACE_DIR!, "alpha"), project: "alpha" },
      { path: path.join(os.homedir(), "x/raw"), project: "demo", listed: true },
    ]);
  });
});

describe("classify (default rules)", () => {
  const k = parseKinds(DEFAULT_KINDS_YAML, "x");
  const cases: [string, boolean, string | null, boolean?][] = [
    ["alpha/spec/2026-12-20-x.md", false, "spec"],
    ["alpha/spec", true, null],
    ["alpha/proto/order-v2", true, "proto"],
    ["alpha/spec/nested", true, null],
    ["alpha/spec/nested/a.md", false, "spec"],
    ["alpha/constructor/x.md", false, "unsorted", true],
    ["alpha/artifacts/proto/order-v2", true, "proto"],
    ["alpha/artifacts", true, null],
    ["alpha/artifacts/briefs", true, null],
    ["alpha/artifacts/briefs/a.md", false, "brief"],
    ["alpha/artifacts/briefs/old", true, null],
    ["alpha/artifacts/briefs/old/a.md", false, "brief"],
    ["alpha/side-handoffs/x.md", false, "report"],
    ["alpha/artifacts/plans/x.md", false, "plan"],
    ["alpha/artifacts/research/topic", true, "research"],
    ["alpha/artifacts/research/topic.md", false, "research"],
    ["alpha/artifacts/daily-logs/2026-12-19.md", false, "log"],
    ...["reports", "crew-reports", "reviews", "review-guides"].flatMap((d): [string, boolean, string | null][] => [
      [`alpha/artifacts/${d}`, true, null],
      [`alpha/artifacts/${d}/2026-12-22-topic`, true, d.startsWith("review") ? "review" : "report"],
      [`alpha/artifacts/${d}/2026-12-22-topic.md`, false, d.startsWith("review") ? "review" : "report"],
    ]),
    ["alpha/artifacts/live-check", true, null],
    ["alpha/artifacts/live-check/2026-12-22-run", true, "live-check"],
    ["alpha/live-check/2026-12-22-run", true, "live-check"],
    ["alpha/artifacts/decision-log.md", false, "decision"],
    ["alpha/artifacts/decisions/2026/a.md", false, "decision"],
    ["alpha/artifacts/backlog.md", false, "backlog"],
    ["alpha/artifacts/backlog/a.md", false, "backlog"],
    ["alpha/artifacts/follow-ups/a.md", false, "backlog"],
    ...["backup", "archive", "patches"].flatMap((d): [string, boolean, string | null][] => [
      [`alpha/artifacts/${d}`, true, null],
      [`alpha/artifacts/${d}/old`, true, "backup"],
      [`alpha/artifacts/${d}/old.patch`, false, "backup"],
    ]),
    ["alpha/tools/mm-check", true, "tool"],
    ["alpha/artifacts/tmp/q.txt", false, "scratch"],
    ["alpha/artifacts/odd", true, null],
    ["alpha/artifacts/odd/deep", true, "unsorted", true],
    ["alpha/notes.md", false, "unsorted", true],
    ["alpha/.hidden", false, "unsorted", true],
    ["alpha/unsorted/a.md", false, "unsorted", true],
  ];
  it.each(cases)("%s (dir: %s) → %s", (rel, isDir, kind, inbox = false) => {
    expect(classify(rel, isDir, k)).toEqual(kind === null ? null : { kind, unit: isDir ? "folder" : "file", inbox });
  });

  it("no rule at all: files are unsorted, folders are walked", () => {
    const bare = parseKinds("kinds: { unsorted: { describe: x, retention: keep } }", "x");
    expect(classify("alpha/a/b/c", true, bare)).toBeNull();
    expect(classify("alpha/a/b/c.md", false, bare)).toEqual({ kind: "unsorted", unit: "file", inbox: true });
  });

  it("a file rule placed before the unknown-folder rule opens the folders it reaches into", () => {
    const y = parseKinds(DEFAULT_KINDS_YAML.replace("rules:\n", 'rules:\n  - { kind: spec, match: "*/docs/v?/{plans,notes}/**" }\n'), "x");
    expect(classify("alpha/docs/v2/plans", true, y)).toBeNull();
    expect(classify("alpha/docs/v2/plans/a (1).md", false, y)!.kind).toBe("spec");
    expect(classify("alpha/docs/v2/other", true, y)!.kind).toBe("unsorted");
  });
});

// Outside roots a module declares (#1336), and the skip pattern of any outside root.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DocumentRoot } from "@squadrant/shared";
import { addItem, fromOf } from "../catalog.js";
import { allRoots, DEFAULT_KINDS_YAML, parseKinds } from "../kinds.js";
import { planMoves } from "../move.js";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

let w: World, out: string;
beforeEach(() => { w = world({ memory: true }); out = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-out-")); });
afterEach(() => { w.dispose(); fs.rmSync(out, { recursive: true, force: true }); });

const planner = (): DocumentRoot => ({ path: out, project: "alpha", from: "planner", files: [{ match: "tasks/*/result.md", kind: "report" }, { match: "daily/*.md", kind: "log" }] });
const listed = () => w.ctx.store.list({ status: ["current"] }).map((i) => [path.relative(out, i.location), i.kind, i.title, i.mode]).sort();

describe("a root a module declares", () => {
  beforeEach(() => {
    w.put(path.join(out, "tasks/t1/result.md"), "# t1 Fix it: result\n\ndone");
    w.put(path.join(out, "tasks/t1/brief.md"));
    w.put(path.join(out, "tasks/t1/messages.md"));
    w.put(path.join(out, "daily/2026-12-25.md"), "no heading");
    w.put(path.join(out, "README.md"));
    w.ctx.roots = allRoots(w.ctx.kinds, ["alpha"], [planner()]);
  });

  it("takes only the files it names, with their kind, titled by their heading", () => {
    expect(scan(w.ctx).unreadable).toEqual([]);
    expect(listed()).toEqual([["daily/2026-12-25.md", "log", "2026-12-25", "linked"], ["tasks/t1/result.md", "report", "t1 Fix it: result", "linked"]]);
    expect(fromOf(w.ctx.roots, w.ctx.store.list()[0])).toBe("planner");
  });

  it("refuses to add a file it leaves out, and to move one it takes", () => {
    expect(() => addItem(w.ctx, path.join(out, "tasks/t1/brief.md"))).toThrow(/not catalogued/);
    scan(w.ctx);
    expect(planMoves(w.ctx, [{ from: path.join(out, "daily/2026-12-25.md"), to: path.join(w.ws, "alpha/x.md") }])[0].problem).toMatch(/not in a project/);
  });

  it("gives way to a kinds.yaml root at the same path", () => {
    const kinds = { ...w.ctx.kinds, roots: [{ path: out, project: "alpha", listed: true as const }] };
    expect(allRoots(kinds, [], [planner()])).toEqual(kinds.roots);
  });
});

describe("skip on a root", () => {
  const kinds = (skip: string) => parseKinds(DEFAULT_KINDS_YAML.replace("roots: []", `roots:\n  - { path: "${out}", from: plans, project: alpha, kind: plan${skip} }`), "kinds.yaml");

  it("leaves the matching folders out, and drops entries made before the line was added, touching no file", () => {
    const draft = w.put(path.join(out, "a/drafts/x.md"));
    w.put(path.join(out, "drafts/y.md"));
    w.put(path.join(out, "a/z.md"));
    const use = (k: ReturnType<typeof kinds>) => { w.ctx.kinds = k; w.ctx.roots = allRoots(k, ["alpha"]); };
    use(kinds(""));
    scan(w.ctx);
    expect(listed()).toHaveLength(3);

    use(kinds(', skip: "**/drafts"'));
    scan(w.ctx);
    expect(listed().map((r) => r[0])).toEqual(["a/z.md"]);
    expect(fs.existsSync(draft)).toBe(true);
    expect(() => addItem(w.ctx, draft)).toThrow(/not catalogued/);
  });
});

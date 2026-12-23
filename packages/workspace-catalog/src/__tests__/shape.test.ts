// The document shape: homes under artifacts/, features in file names, outside roots, and the documents inside a folder item.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem, featuresOf, findItems, fromOf, innerDocuments, newPath, setFeatures } from "../catalog.js";
import { INNER_MAX } from "../fingerprint.js";
import { allRoots, classify, DEFAULT_KINDS_YAML, featureOf, folderOf, KindsError, parseKinds, unitOf } from "../kinds.js";
import { reconcile, status, sweep } from "../retention.js";
import { scan } from "../scan.js";
import { firstReleaseKinds, world, type World } from "./helpers.js";

const defaults = parseKinds(DEFAULT_KINDS_YAML, "x");
const withFeatures = parseKinds(DEFAULT_KINDS_YAML.replace("features: {}", "features: { alpha: [order, order-list, sign-in] }"), "x");
const U = "unsorted: { describe: x, retention: keep }";
const as = (rel: string, dir = false, kinds = defaults) => classify(rel, dir, kinds)?.kind ?? null;

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => { w.dispose(); });
const at = (rel: string) => w.ctx.store.byLocation(path.join(w.ws, rel))!;

describe("the home of a kind", () => {
  it("every kind's own folder sorts into it, as the unit it states", () => {
    for (const [k, d] of Object.entries(defaults.kinds)) {
      if (k === "link" || k === "unsorted") continue;
      const home = `alpha/artifacts/${folderOf(defaults, k)}`;
      expect([k, as(home, true), as(`${home}/a.md`), as(`${home}/a`, true)]).toEqual([k, null, k, d.unit === "file" ? null : k]);
    }
  });

  it.each([
    ["crew-reports/a.md", "report"], ["review-guides/a.html", "report"], ["side-handoffs/a.md", "report"], ["daily-logs/a.md", "log"], ["standups/a.md", "log"],
    ["refs/a.pdf", "source"], ["teams/a.md", "source"], ["refs/meetings/a.md", "meeting"], ["architecture/a.md", "research"],
    ["follow-ups/a.md", "backlog"], ["squadrant-issues/a.md", "backlog"], ["archive/a.md", "backup"], ["decision-log.md", "decision"],
  ])("the older name artifacts/%s is still a %s", (rel, kind) => { expect(as(`alpha/artifacts/${rel}`)).toBe(kind); });

  it("the meetings folder inside refs is opened, not one source", () => { expect(as("alpha/artifacts/refs/meetings", true)).toBeNull(); expect(as("alpha/artifacts/refs/pack", true)).toBe("source"); });

  it("a pattern may have a slash inside braces", () => {
    const k = parseKinds(DEFAULT_KINDS_YAML.replace("rules:\n", 'rules:\n  - { kind: log, match: "*/artifacts/{notes,odd/notes}/**" }\n'), "x");
    expect([as("alpha/artifacts/odd/notes", true, k), as("alpha/artifacts/odd/notes/a.md", false, k), as("alpha/artifacts/odd/other", true, k)]).toEqual([null, "log", "unsorted"]);
  });

  it("a rule for a place inside a home wins over the home", () => {
    const k = parseKinds(DEFAULT_KINDS_YAML.replace("rules:\n", 'rules:\n  - { kind: log, match: "*/artifacts/research/runs/**" }\n'), "x");
    expect([as("alpha/artifacts/research/runs", true, k), as("alpha/artifacts/research/runs/a.md", false, k), as("alpha/artifacts/research/b.md", false, k)]).toEqual([null, "log", "research"]);
  });

  it("a kinds.yaml from before keeps its answers; a kind that states no folder has its own name as the folder", () => {
    const k = firstReleaseKinds();
    expect([as("alpha/artifacts/plans/a.md", false, k), as("alpha/artifacts/crew-reports/a.md", false, k), as("alpha/artifacts/research/t", true, k), as("alpha/evidence/run", true, k)]).toEqual(["spec", "report", "research", "evidence"]);
    expect([unitOf(k, "proto"), unitOf(k, "spec"), unitOf(k, "research")]).toEqual(["folder", "file", "file-or-folder"]);
    w.ctx.kinds = k;
    const p = newPath(w.ctx, { kind: "spec", project: "alpha", title: "x" });
    expect(path.relative(w.ws, path.dirname(p))).toBe("alpha/artifacts/spec");
    expect(as(path.relative(w.ws, p), false, k)).toBe("spec");
  });

  it("new refuses a place that a rule gives to another kind", () => {
    w.ctx.kinds = parseKinds(DEFAULT_KINDS_YAML.replace("rules:\n", 'rules:\n  - { kind: spec, match: "*/artifacts/plans/**" }\n'), "x");
    expect(() => newPath(w.ctx, { kind: "plan", project: "alpha", title: "x" })).toThrow("artifacts/plans/ is spec, not plan");
  });

  it.each([
    ["a folder with a slash", `kinds: { ${U}, a: { describe: x, retention: keep, folder: "x/y" } }`, /folder is one folder name/],
    ["an unknown unit", `kinds: { ${U}, a: { describe: x, retention: keep, unit: page } }`, /unit must be/],
    ["two kinds in one folder", `kinds: { ${U}, a: { describe: x, retention: keep }, b: { describe: x, retention: keep, folder: a } }`, /both have the folder "a"/],
    ["a feature that is no name", `kinds: { ${U} }\nfeatures: { alpha: ["Order list"] }`, /features of "alpha"/],
    ["a root with neither project nor from", `kinds: { ${U} }\nroots: [{ path: "/x" }]`, /project \(or from\)/],
    ["a root with an unknown kind", `kinds: { ${U} }\nroots: [{ path: "/x", from: y, kind: nope }]`, /nope/],
  ])("%s → KindsError", (_n, yaml, msg) => { expect(() => parseKinds(yaml, "x")).toThrow(KindsError); expect(() => parseKinds(yaml, "x")).toThrow(msg); });
});

describe("features", () => {
  it.each([
    ["order-list-ui-2026-12-16.md", "order-list"], ["order-ui.md", "order"], ["2026-12-16-sign-in-check.md", "sign-in"], ["Sign-In.md", "sign-in"], ["order.md", "order"],
    ["orders.md", null], ["my-order.md", null], ["sign.md", null],
  ])("%s → %s", (name, f) => { expect(featureOf(withFeatures, "alpha", name)).toBe(f); });
  it("a project without a list has none", () => { expect(featureOf(withFeatures, "demo", "order-ui.md")).toBeNull(); });

  it("the name gives one, a tag adds more, setting them replaces both; find filters by all", () => {
    w.ctx.kinds = withFeatures;
    const a = addItem(w.ctx, w.put("alpha/artifacts/reports/order-ui.md")), b = addItem(w.ctx, w.put("alpha/artifacts/reports/other.md"), { features: ["sign-in"] });
    const f = (id: string) => featuresOf(w.ctx.kinds, w.ctx.store.get(id)!);
    const found = (feature: string) => findItems(w.ctx, ["alpha"], { feature }).items.map((i) => i.id);
    expect([f(a.id), f(b.id)]).toEqual([["order"], ["sign-in"]]);
    addItem(w.ctx, a.location, { features: ["sign-in"] });
    expect(f(a.id)).toEqual(["order", "sign-in"]);
    expect([found("order"), found("sign-in").sort()]).toEqual([[a.id], [a.id, b.id].sort()]);
    setFeatures(w.ctx, a.id, []);
    expect(f(a.id)).toEqual([]);
    expect(() => setFeatures(w.ctx, a.id, ["nope"])).toThrow("features: order, order-list, sign-in");
    expect(fs.existsSync(a.location)).toBe(true);
  });

  it("new puts the feature first, once, and refuses one that is not in the list", () => {
    w.ctx.kinds = withFeatures;
    w.at(new Date(2026, 11, 22, 9));
    const n = (title: string, feature = "order-list") => path.basename(newPath(w.ctx, { kind: "report", project: "alpha", title, feature }));
    expect([n("Speed check"), n("Order list: speed")]).toEqual(["order-list-speed-check-2026-12-22.md", "order-list-speed-2026-12-22.md"]);
    expect(() => n("x", "nope")).toThrow("features: order, order-list, sign-in");
    expect(() => newPath(w.ctx, { kind: "report", project: "demo", title: "x", feature: "order" })).toThrow("leave the feature out");
    expect(addItem(w.ctx, w.put("alpha/artifacts/reports/order-list-speed-2026-12-22-2.md")).title).toBe("order-list-speed-2");
  });
});

describe("outside roots", () => {
  const outside = (body: (out: string) => void) => { const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "catalog-out-"))); try { body(out); } finally { fs.rmSync(out, { recursive: true }); } };
  const use = (roots: string) => { w.ctx.kinds = parseKinds(DEFAULT_KINDS_YAML.replace("roots: []", `roots: ${roots}`), "x"); w.ctx.roots = allRoots(w.ctx.kinds, ["alpha", "demo"]); };

  it("kind makes every file one document of it; from is the badge, and the project when none is given", () => outside((out) => {
    use(`[{ path: "${out}", from: helper, kind: scratch }]`);
    w.put(path.join(out, "a.md"), "x", 200); w.put(path.join(out, "deep/er/b.html"), "y", 200); w.put("alpha/artifacts/tmp/c.md", "z", 200);
    reconcile(w.ctx);
    const items = w.ctx.store.list(), there = items.filter((i) => i.location.startsWith(out));
    expect(there.map((i) => [i.kind, i.project, i.mode, i.unit, fromOf(w.ctx.kinds, i)])).toEqual(Array(2).fill(["scratch", "helper", "linked", "file", "helper"]));
    expect(fromOf(w.ctx.kinds, at("alpha/artifacts/tmp/c.md"))).toBeNull();
    expect(status(w.ctx).deletable.count).toBe(1);
    expect(sweep(w.ctx, { apply: false, isTTY: true }).items.map((i) => i.location)).toEqual([path.join(w.ws, "alpha/artifacts/tmp/c.md")]);
  }));

  it("nothing in a root is on the delete list, not even one inside the workspace", () => {
    use(`[{ path: "${path.join(w.ws, "kept")}", project: kept, kind: scratch }]`);
    w.put("kept/a.md", "x", 200);
    reconcile(w.ctx);
    expect(at("kept/a.md")).toMatchObject({ kind: "scratch", mode: "linked" });
    expect(status(w.ctx).deletable.count).toBe(0);
  });

  it("a folder kind takes the top folders; new never answers a place in a root", () => outside((out) => {
    use(`[{ path: "${out}", from: helper, project: demo, kind: proto }]`);
    w.put(path.join(out, "one/index.html")); w.put(path.join(out, "one/deep/a.png"));
    scan(w.ctx);
    expect(w.ctx.store.list()).toMatchObject([{ kind: "proto", unit: "folder", project: "demo" }]);
    expect(newPath(w.ctx, { kind: "proto", project: "demo", title: "x" }).startsWith(path.join(w.ws, "demo/artifacts/proto"))).toBe(true);
    expect(() => newPath(w.ctx, { kind: "proto", project: "helper", title: "x" })).toThrow("unknown project");
  }));
});

describe("documents inside a folder item", () => {
  it("find names them; pictures, code and node_modules are left out", () => {
    for (const f of ["index.md", "notes/Speed Check.html", "shot-speed.png", "speed.js", "node_modules/speed/README.md"]) w.put(`alpha/artifacts/research/topic/${f}`, f);
    scan(w.ctx);
    const i = at("alpha/artifacts/research/topic");
    expect(innerDocuments(w.ctx, i)).toEqual({ files: ["index.md", "notes/Speed Check.html"], total: 2 });
    expect(findItems(w.ctx, ["speed"])).toMatchObject({ items: [{ id: i.id }], inner: { [i.id]: ["notes/Speed Check.html"] } });
    expect(findItems(w.ctx, ["topic"])).toMatchObject({ items: [{ id: i.id }], inner: {} });
    expect(findItems(w.ctx, ["shot"]).items).toEqual([]);
  });

  it("the list follows the folder, also through add", () => {
    w.put("alpha/artifacts/research/topic/a.md");
    scan(w.ctx);
    const i = at("alpha/artifacts/research/topic");
    w.put("alpha/artifacts/research/topic/b.md");
    expect(innerDocuments(w.ctx, i).files).toEqual(["a.md"]);
    addItem(w.ctx, path.join(i.location, "b.md"));
    expect(innerDocuments(w.ctx, i).files).toEqual(["a.md", "b.md"]);
  });

  it("a catalog from before has no list yet: the disk answers", () => {
    w.put("alpha/artifacts/research/topic/a.md");
    scan(w.ctx);
    const i = at("alpha/artifacts/research/topic");
    w.ctx.store.setState(`inner:${i.id}`, "");
    expect(findItems(w.ctx, ["a.md"]).inner).toEqual({ [i.id]: ["a.md"] });
  });

  it("keeps a bounded list and says how many there are", () => {
    for (let n = 0; n < INNER_MAX + 5; n++) w.put(`alpha/artifacts/research/big/${n}.md`, "");
    scan(w.ctx);
    const inner = innerDocuments(w.ctx, at("alpha/artifacts/research/big"));
    expect([inner.files.length, inner.total]).toEqual([INNER_MAX, INNER_MAX + 5]);
  });
});

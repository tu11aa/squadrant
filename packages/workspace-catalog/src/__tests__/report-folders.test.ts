// A crew report with its screenshots is one document, not one per picture.
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DEFAULT_KINDS_YAML, parseKinds } from "../kinds.js";
import { reconcile, sweep } from "../retention.js";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => w.dispose());

it("a live-check folder is one report and never reaches the delete list", () => {
  w.put("alpha/artifacts/live-check/run/1.png", "x", 400); w.put("alpha/artifacts/live-check/run/result.md", "y", 400);
  reconcile(w.ctx);
  expect(w.ctx.store.list()).toMatchObject([{ kind: "report", unit: "folder", status: "expired" }]);
  expect(sweep(w.ctx, { apply: false, isTTY: false }).items).toEqual([]);
});

it.each(["reports", "crew-reports", "reviews", "review-guides"])("artifacts/%s: a folder is one report, a file beside it stays its own", (d) => {
  for (const f of ["topic/1.png", "topic/deep/2.png", "topic/notes.md", "topic.md"]) w.put(`alpha/artifacts/${d}/${f}`);
  expect(scan(w.ctx, {})).toMatchObject({ created: 2, inbox: 0 });
  expect(w.ctx.store.list().map((i) => [path.basename(i.location), i.kind, i.unit]).sort()).toEqual([["topic", "report", "folder"], ["topic.md", "report", "file"]]);
});

it("a folder next to a file of the same name says so in its title", () => {
  for (const f of ["2026-12-22-panels.md", "2026-12-22-panels/1.png", "alone/1.png"]) w.put(`alpha/artifacts/crew-reports/${f}`);
  scan(w.ctx, {});
  expect(w.ctx.store.list().map((i) => i.title).sort()).toEqual(["alone", "panels", "panels (files)"]);
});

it("only briefs, evidence folders and tmp files can reach the delete list by a default rule", () => {
  const { kinds, rules } = parseKinds(DEFAULT_KINDS_YAML, "x");
  const deletes = (k: string) => { const r = kinds[k].retention; return r !== "keep" && r.then === "delete"; };
  expect(rules.filter((r) => deletes(r.kind)).map((r) => r.match)).toEqual(["*/artifacts/briefs/**", "*/briefs/**", "*/evidence/*", "*/artifacts/tmp/**"]);
});

// A crew report with its screenshots is one document, not one per picture.
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scan } from "../scan.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => w.dispose());

it.each(["crew-reports", "reviews", "review-guides"])("artifacts/%s: a folder is one report, a file beside it stays its own", (d) => {
  for (const f of ["topic/1.png", "topic/deep/2.png", "topic/notes.md", "topic.md"]) w.put(`alpha/artifacts/${d}/${f}`);
  expect(scan(w.ctx, {})).toMatchObject({ created: 2, inbox: 0 });
  expect(w.ctx.store.list().map((i) => [path.basename(i.location), i.kind, i.unit]).sort()).toEqual([["topic", "report", "folder"], ["topic.md", "report", "file"]]);
});

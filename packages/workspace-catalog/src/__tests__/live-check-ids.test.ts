import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPage } from "../page.js";
import { world } from "./helpers.js";

/** The live check runs by hand, so a button that leaves the page is caught here. */
describe("live check of the Documents page", () => {
  it("clicks only ids the page still has", () => {
    const steps = fs.readFileSync(new URL("../../live-check/documents.mjs", import.meta.url), "utf8");
    const clicked = [...new Set([...steps.matchAll(/tab\.click\(["']#([\w-]+)/g)].map((m) => m[1]))];
    const w = world();
    try {
      const page = renderPage(w.ctx, w.ctx.kinds, "panel");
      expect(clicked.filter((id) => !new RegExp(`id=["']?${id}(?![\\w-])`).test(page))).toEqual([]);
    } finally {
      w.dispose();
    }
  });
});

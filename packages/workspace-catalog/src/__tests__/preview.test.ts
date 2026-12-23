import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem } from "../catalog.js";
import { preview } from "../preview.js";
import { world, type World } from "./helpers.js";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => { w.dispose(); });
const of = (rel: string, body: string) => preview(addItem(w.ctx, w.put(rel, body), { kind: "research" }));
const FENCE = String.fromCharCode(96).repeat(3), NUL = String.fromCharCode(0);

describe("preview", () => {
  it("takes the first real paragraph of a markdown file", () => {
    const p = of("alpha/x/a.md", ["---", "title: t", "---", "# Heading", "", "> quote", "- item", "| a |", "", FENCE + "sh", "code", FENCE, "<!-- c -->", "The **first** real", "paragraph, see [here](http://x).", "", "Second."].join("\n"));
    expect(p.para).toBe("The first real paragraph, see here.");
    expect(p.head).toContain("# Heading");
  });

  it("caps what it reads and shows", () => {
    const p = of("alpha/x/long.md", "word ".repeat(100_000));
    expect(p.para!.length).toBeLessThanOrEqual(401);
    expect(p.head!.length).toBeLessThanOrEqual(1201);
  });

  it("gives the first rows of a table", () => {
    expect(of("alpha/x/a.csv", 'id,name,note\n1,"a, b",<b>\n2,c,d\n3,e,f\n4,g,h\n').rows).toEqual([["id", "name", "note"], ["1", "a, b", "<b>"], ["2", "c", "d"], ["3", "e", "f"]]);
  });

  it("says a picture is a picture, lists a folder, and shows nothing when there is nothing useful", () => {
    expect(of("alpha/x/a.png", "x")).toEqual({ image: true });
    w.put("alpha/proto/v1/index.html", "<script>x</script>"); w.put("alpha/proto/v1/a.css", "a");
    expect(preview(addItem(w.ctx, w.ws + "/alpha/proto/v1", { kind: "proto" }))).toEqual({ files: ["a.css", "index.html"], total: 2 });
    expect(of("alpha/x/a.html", "<p>x</p>")).toEqual({});
    expect(of("alpha/x/a.zip", "x")).toEqual({});
    expect(of("alpha/x/bin.txt", "a" + NUL + "b")).toEqual({});
    expect(of("alpha/x/empty.md", "")).toEqual({});
  });

  it("never follows a link out, and survives a file that is gone", () => {
    const i = addItem(w.ctx, w.put("alpha/x/a.md", "hi"), { kind: "research" });
    fs.rmSync(i.location);
    expect(preview(i)).toEqual({});
    fs.symlinkSync("/etc/hosts", i.location);
    expect(preview(i)).toEqual({});
  });
});

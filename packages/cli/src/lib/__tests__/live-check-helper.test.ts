// The helper a check script imports: plugin/skills/live-check/checks.mjs.
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveRuns } from "@squadrant/shared";
import { writeReviewPage } from "../live-check-page.js";

const skill = resolve(__dirname, "../../../../../plugin/skills/live-check");
const { liveCheck } = await import(join(skill, "checks.mjs"));

class Page extends EventEmitter { async screenshot({ path }: { path: string }) { writeFileSync(path, "PNG"); } }
const about = { title: "T", build: "abc", result: "R" };
function world() {
  const dir = mkdtempSync(join(tmpdir(), "lch-")), log = join(dir, "server.log"), page = new Page();
  writeFileSync(log, "before the check\n");
  const run = liveCheck(dir, about, { page, log });
  const answer = (url: string, status = 200) => page.emit("response", { status: () => status, url: () => url, request: () => ({ method: () => "GET" }) });
  return { dir, log, page, run, answer, saved: () => JSON.parse(readFileSync(join(run.folder, "review.json"), "utf-8")) };
}

describe("the helper of a check script", () => {
  let said: string[];
  beforeEach(() => { said = []; vi.spyOn(console, "log").mockImplementation((l: string) => { said.push(l); }); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("keeps with each check only what happened while it ran", async () => {
    const w = world();
    w.answer("http://x/early");
    await w.run.check("Board", "opens", async (t: any) => {
      t.step("open it"); w.answer("http://x/a"); w.answer("http://x/b", 500);
      w.page.emit("console", { type: () => "error", text: () => "boom" }); w.page.emit("pageerror", new Error("threw"));
      w.page.emit("requestfailed", { method: () => "GET", url: () => "http://x/c", failure: () => ({ errorText: "refused" }) });
      appendFileSync(w.log, "served a\nan error here\n");
      await t.shot("board"); return "3 cards";
    });
    await w.run.check("Board", "again", async () => {});
    expect(w.run.write()).toBe(0);
    const [a, b] = w.saved().checks;
    expect(a).toEqual({ area: "Board", title: "opens", status: "pass", saw: "3 cards", pictures: ["shots/board.png"], debug: {
      console: ["! [error] boom", "! threw"], network: ["GET http://x/a 200", "! GET http://x/b 500", "! GET http://x/c refused"], server: ["served a", "! an error here"], steps: ["open it"] } });
    expect(b.debug).toEqual({ console: [], network: [], server: [], steps: [] });
    expect(said).toEqual(["PASS opens", "PASS again"]);
  });
  it("tells a product that is wrong from a step that broke, and gives the bundle of both", async () => {
    const w = world();
    await w.run.check("A", "count", async (t: any) => { t.expect(false, "3 cards", 0); });
    await w.run.check("A", "node's own assert", async () => { assert.equal(1, 2); });
    await w.run.check("A", "broke", async () => { throw new Error("no such button\nmore"); });
    expect(w.run.write()).toBe(3);
    const [count, own, broke] = w.saved().checks;
    expect(count).toMatchObject({ status: "fail", saw: "expected 3 cards; found 0", pictures: ["shots/broken-1.png"], fail: { expected: "3 cards", found: "0", repeat: expect.stringMatching(/^node /) } });
    expect(own).toMatchObject({ status: "fail", fail: { expected: "2", found: "1" } });
    expect(broke).toMatchObject({ status: "unsure", saw: "The step broke, not judged: no such button" });
  });
  it("says what was found also when that is empty, so that the page is never refused for it", async () => {
    const w = world();
    await w.run.check("A", "own", async (t: any) => { t.expect(false, "abc", ""); });
    await w.run.check("A", "assert", async () => { assert.equal("", "abc"); });
    await w.run.check("A", "object", async () => { assert.deepEqual({ a: 1 }, { a: 2 }); });
    await w.run.check("A", "bare", async () => { assert.fail("no cards"); });
    await w.run.check("A", "nothing thrown", async () => { throw undefined; });
    w.run.write();
    const fails = w.saved().checks.map((c: any) => [c.status, c.fail.expected, c.fail.found]);
    expect(fails).toEqual([["fail", "abc", "(empty text)"], ["fail", "abc", "(empty text)"], ["fail", "{ a: 2 }", "{ a: 1 }"], ["fail", "the assertion to hold", "no cards"], ["unsure", "the step to work", "undefined"]]);
    expect(writeReviewPage(w.run.folder, join(skill, "templates/review.html"))).toMatchObject({ checks: 5 });
  });
  it("goes on after a FAIL in a script that has no file (node -e)", () => {
    const dir = mkdtempSync(join(tmpdir(), "lch-"));
    const src = `const { liveCheck } = await import(${JSON.stringify(join(skill, "checks.mjs"))}); const run = liveCheck(${JSON.stringify(dir)}, ${JSON.stringify(about)}); await run.check("A", "one", async (t) => t.expect(false, 1, 2)); await run.check("A", "two", async () => "ok"); process.exitCode = run.write();`;
    expect(spawnSync(process.execPath, ["--input-type=module", "-e", src], { encoding: "utf-8" })).toMatchObject({ status: 1, stdout: "FAIL one: expected 1; found 2\nPASS two\n" });
  });
  it("writes each run into a folder of its own and leaves the earlier one as it was", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lch-")), page = new Page();
    const go = async (build: string, given = dir) => {
      const run = liveCheck(given, { ...about, build }, { page });
      await run.check("A", "a", async (t: any) => { await t.shot("x"); });
      run.write();
      return run.folder as string;
    };
    const first = await go("one"), second = await go("two", first);
    expect(liveRuns(dir).map((r) => [r.dir, r.build])).toEqual([[second, "two"], [first, "one"]]);
    expect(readFileSync(join(first, "shots/x.png"), "utf-8")).toBe("PNG");
  });
  it("never writes one picture over another", async () => {
    const w = world();
    await w.run.check("A", "a", async (t: any) => { await t.shot("x"); await t.shot("x"); });
    await w.run.check("A", "b", async (t: any) => { await t.shot("x"); });
    w.run.write();
    expect(w.saved().checks.map((c: any) => c.pictures)).toEqual([["shots/x.png", "shots/x-2.png"], ["shots/x-3.png"]]);
  });
  it("works without a browser and without a log, and its result makes a page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lch-")), run = liveCheck(dir, { title: "T", build: "abc" });
    await run.check("CLI", "prints", async () => "ok");
    await run.check("CLI", "is it nice", async () => {}, { status: "ask" });
    run.write({ result: "Fine." });
    expect(writeReviewPage(dir, join(skill, "templates/review.html"))).toMatchObject({ checks: 2 });
  });
  it("stops at 200 lines of a kind and says so, and reads a log that was begun again", async () => {
    const w = world();
    await w.run.check("A", "many", async (t: any) => { for (let i = 0; i < 300; i++) t.step(`s${i}`); writeFileSync(w.log, "new\n"); });
    w.run.write();
    const { steps, server } = w.saved().checks[0].debug;
    expect(steps).toHaveLength(201);
    expect(steps.at(-1)).toBe("(more lines are left out)");
    expect(server).toEqual(["new"]);
  });
  it("keeps secrets out, and leaves other words alone", async () => {
    const w = world();
    await w.run.check("A", "secrets", async (t: any) => {
      for (const s of ["GET /?token=abc&x=1", "Authorization: Bearer abc.def", 'password: "abc"', "API_KEY=abc", "tokens: 1200, author: Tu"]) t.step(s);
    });
    w.run.write();
    expect(w.saved().checks[0].debug.steps).toEqual(["GET /?token=***&x=1", "Authorization: Bearer ***", 'password: "***"', "API_KEY=***", "tokens: 1200, author: Tu"]);
  });
  it("refuses two checks at once", async () => {
    const w = world();
    const one = w.run.check("A", "slow", () => new Promise((r) => setTimeout(r, 20)));
    await expect(w.run.check("A", "two", async () => {})).rejects.toThrow('"slow" is still running');
    await one;
  });
});

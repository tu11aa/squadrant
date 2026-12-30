// Runs the checks of one live check and collects what the review page shows of each: what was seen, pictures, and the
// lines behind "Debug details" (console, requests, server log, steps). They go into review.json, so no session has to
// read or write them. Then: squadrant live-check page <folder>
//
//   import { liveCheck } from "<this skill's folder>/checks.mjs";
//   const run = liveCheck(folder, { title, build, result, setup, notCovered }, { page, log });
//   await run.check("Board", "A card opens", async (t) => {
//     t.step("open the board"); await page.goto(url);
//     t.expect(await page.locator(".card").count() === 3, "3 cards", "...");
//     await t.shot("board");
//     return "3 cards, each with its title";        // what was seen
//   });
//   process.exitCode = run.write() ? 1 : 0;
//
// `page`: a Playwright page, or anything with its on() and screenshot(). Leave it out for a check without a browser.
// `log`: the server's log file. The lines written while a check ran are kept with that check.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

const MOST = 200, WIDEST = 400;
/** What must not land in a page that people pass around. */
const clean = (line) => String(line)
  .replace(/\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|authorization|auth|cookie)["']?\s*[=:]\s*["']?)(?!(?:Bearer|Basic)\s)[^\s&"',;]+/gi, "$1***")
  .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, "$1 ***");

export function liveCheck(folder, about, { page, log } = {}) {
  const checks = [];
  let now;
  const add = (kind, line) => {
    const lines = now?.debug[kind];
    if (!lines || lines.length > MOST) return;
    lines.push(lines.length === MOST ? "(more lines are left out)" : clean(line).slice(0, WIDEST));
  };
  const size = () => { try { return statSync(log).size; } catch { /* harmless: no log file yet */ return 0; } };
  page?.on("console", (m) => add("console", `${m.type() === "error" ? "! " : ""}[${m.type()}] ${m.text()}`));
  page?.on("pageerror", (e) => add("console", `! ${e.message}`));
  page?.on("response", (r) => add("network", `${r.status() >= 400 ? "! " : ""}${r.request().method()} ${r.url()} ${r.status()}`));
  page?.on("requestfailed", (r) => add("network", `! ${r.method()} ${r.url()} ${r.failure()?.errorText ?? "failed"}`));

  /** The line of the check script an error came from. */
  const where = (e) => /([^/\\(]+:\d+):\d+\)?$/.exec(String(e?.stack).split("\n").find((l) => l.includes(basename(process.argv[1]))) ?? "")?.[1] ?? "";
  const repeat = () => clean([`node ${relative(process.cwd(), process.argv[1])}`, ...process.argv.slice(2)].join(" "));

  const t = {
    /** What is done next, in words: these are the steps to do it again by hand. */
    step: (text) => add("steps", text),
    /** What must be true. Anything else that throws is a step that broke, which says nothing about the product. */
    expect: (ok, expected, found) => { if (!ok) throw Object.assign(new Error(`expected ${expected}; found ${found}`), { expected: String(expected), found: String(found) }); },
    shot: async (name) => {
      mkdirSync(join(folder, "shots"), { recursive: true });
      await page.screenshot({ path: join(folder, "shots", `${name}.png`) });
      t.picture(`shots/${name}.png`);
    },
    /** A picture that is in the folder already. */
    picture: (file) => { now.pictures.push(file); },
  };

  return {
    /** One check at a time. `status`: "ask" for a question only a person can answer. */
    async check(area, title, fn, { status = "pass" } = {}) {
      if (now) throw new Error(`"${now.title}" is still running: await each check`);
      const c = now = { area, title, status, saw: "", pictures: [], debug: { console: [], network: [], server: [], steps: [] } }, from = size();
      try { c.saw = String((await fn(t)) ?? ""); }
      catch (e) {
        const failed = e?.found !== undefined || e?.code === "ERR_ASSERTION", said = String(e?.message ?? e).split("\n")[0];
        c.status = failed ? "fail" : "unsure";
        c.saw = failed ? said : `The step broke, not judged: ${said}`;
        c.fail = { expected: String(e?.expected ?? "the step to work"), found: String(e?.found ?? e?.actual ?? said), where: where(e), repeat: repeat() };
        if (page) await t.shot(`broken-${checks.length + 1}`).catch(() => { /* harmless: the page may be gone; the error is kept */ });
      }
      if (log && size() !== from) {
        const all = readFileSync(log);
        // A log that got shorter was begun again.
        for (const l of all.subarray(all.length < from ? 0 : from).toString("utf8").split("\n")) if (l.trim()) add("server", /\berror\b|\bfail/i.test(l) ? `! ${l}` : l);
      }
      now = undefined;
      checks.push(c);
      console.log(`${c.status.toUpperCase()} ${title}${c.status === "fail" || c.status === "unsure" ? `: ${c.saw}` : ""}`);
    },
    /** Writes review.json; gives how many checks failed or broke. `more`: what is known only now, such as the result. */
    write(more = {}) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "review.json"), JSON.stringify({ ...about, ...more, checks }, null, 1));
      return checks.filter((c) => c.status === "fail" || c.status === "unsure").length;
    },
  };
}

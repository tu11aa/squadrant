import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXAMPLE } from "../../commands/live-check.js";
import { writeReviewPage } from "../live-check-page.js";

const repo = resolve(__dirname, "../../../../..");
const template = join(repo, "plugin/skills/live-check/templates/review.html");

function run(review: object | string | undefined, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lcp-"));
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), text); }
  if (review !== undefined) writeFileSync(join(dir, "review.json"), typeof review === "string" ? review : JSON.stringify(review));
  return { dir, make: (max?: number) => writeReviewPage(dir, template, max), page: () => readFileSync(join(dir, "review.html"), "utf-8"),
    data: () => JSON.parse(/id="data">\n([\s\S]*?)\n<\/script>/.exec(readFileSync(join(dir, "review.html"), "utf-8"))![1]) };
}
const about = { title: "The board", build: "abc1234", result: "It works." };
const why = (r: ReturnType<typeof run>, max?: number) => { try { r.make(max); } catch (e) { return (e as Error).message; } return "made"; };

describe("the review page of a live check", () => {
  it("given the folder that holds the runs, makes the page of the newest one and keeps the other runs out of the first", () => {
    const one = (status: string) => JSON.stringify({ ...about, checks: [{ title: "a", status }] });
    const r = run(undefined, { "run-20261231-100000/review.json": one("fail"), "run-20261231-120000/review.json": one("pass") });
    expect(r.make()).toMatchObject({ page: join(r.dir, "run-20261231-120000/review.html") });
    const old = run({ ...about, checks: [{ title: "a", status: "pass" }] }, { "run-20261231-100000/shots/x.png": "1", "run-20261231-100000/log.md": "of a run" });
    utimesSync(join(old.dir, "review.json"), new Date(2027, 0, 1), new Date(2027, 0, 1));
    mkdirSync(join(old.dir, "run-20261231-100000"), { recursive: true });
    expect(old.make()).toMatchObject({ page: join(old.dir, "review.html"), pictures: 0 });
    expect(old.data().files).toEqual([]);
  });
  it("holds the checks, their pictures and the logs in the one file", () => {
    const r = run({ ...about, setup: "On a dev daemon.", notCovered: ["Safari"], defects: ["The list is empty"], files: ["server.log"],
      checks: [{ title: "It opens", status: "pass", area: "Board", saw: "3 cards", pictures: ["./shots/home-wide.png"], debug: { console: ["! no"], steps: ["open"] } },
        { title: "The list", status: "fail", fail: { expected: "3", found: "0" }, defects: [1] }, { title: "Nice?", status: "ask" }] },
    { "shots/home-wide.png": "PNG", "log.md": "# log", "deep/notes.md": "deep", "server.log": "up", "other.log": "not named" });
    expect(r.make()).toMatchObject({ page: join(r.dir, "review.html"), checks: 3, pictures: 1, others: 0 });
    const d = r.data();
    expect(d.sample).toBeUndefined();
    expect(d.report).toMatchObject({ title: "The board", result: "It works.", setup: "On a dev daemon." });
    expect(d.takes).toEqual([{ id: "t1", name: "Run 1", at: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d$/), sha: "abc1234", metrics: null }]);
    expect(d.areas).toEqual([["Board", "Board"], ["Checks", "Checks"]]);
    expect(d.checks[0].runs[0]).toMatchObject({ status: "pass", text: "3 cards", pictures: [{ file: "shots/home-wide.png", label: "home wide" }], debug: { console: ["! no"], steps: ["open"] } });
    expect(d.checks[1]).toMatchObject({ findings: ["D1"], runs: [{ fail: { expected: "3", found: "0", where: "", repeat: "" } }] });
    expect(d.checks[2].kind).toBe("person");
    expect(d.findings).toEqual([{ id: "D1", title: "The list is empty", found: { take: "t1", text: "" } }]);
    expect(d.pictures).toEqual({ "shots/home-wide.png": `data:image/png;base64,${Buffer.from("PNG").toString("base64")}` });
    expect(d.files.map((f: { name: string }) => f.name)).toEqual(["server.log", "deep/notes.md", "log.md"]);
    expect(d.not_covered).toEqual(["Safari"]);
  });
  it("leaves no picture out, and does not count one that no check names as a check", () => {
    const r = run({ ...about, checks: [{ title: "a", status: "pass", pictures: ["1.png"] }] }, { "1.png": "1", "b/2.JPG": "2", "3.webp": "3", "clip.mp4": "v" });
    expect(r.make()).toMatchObject({ checks: 1, pictures: 3, others: 2 });
    expect(r.data().others).toEqual(["3.webp", "b/2.JPG"]);
    expect(r.data().pictures["b/2.JPG"]).toMatch(/^data:image\/jpeg;/);
    expect(r.data().checks).toHaveLength(1);
  });
  it("tells two pictures of one name in a check apart", () => {
    const r = run({ ...about, checks: [{ title: "a", status: "pass", pictures: ["old/x.png", "new/x.png", "y.png"] }] }, { "old/x.png": "1", "new/x.png": "2", "y.png": "3" });
    r.make();
    expect(r.data().checks[0].runs[0].pictures.map((p: { label: string }) => p.label)).toEqual(["old/x.png", "new/x.png", "y"]);
  });
  it("lets no text close the data block", () => {
    const bad = "</script><script>alert(1)</script><!--";
    const r = run({ ...about, title: bad, checks: [{ title: bad, status: "pass", saw: bad, debug: { server: [bad] } }] }, { "log.md": bad });
    r.make();
    expect(r.page()).not.toContain("alert(1)</script>");
    expect(r.data().checks[0].title).toBe(bad);
    expect(r.data().files[0].text).toBe(bad);
  });
  it("names everything that is wrong at once, and writes no page", () => {
    const r = run({ title: "x", files: ["gone.log"], checks: [{ title: "one", status: "ok" }, { title: "two", status: "fail", fail: { expected: "3" } }, { status: "pass", pictures: ["gone.png", "../out.png", "a.txt"], defects: [2], debug: { console: "text" } }, null] }, { "a.txt": "t" });
    const said = why(r);
    for (const part of ['no "build"', 'no "result"', 'Check 1 "one" has the status "ok"', 'Check 2 "two" failed', "Check 3 has no title", "gone.png, which is not there", '"../out.png", which is not in the folder', "a.txt, which is no picture", "defect 2, and there are 0", '"debug.console" is no list', "Check 4 is no object", '"files" names gone.log, which is not there']) expect(said).toContain(part);
    expect(existsSync(join(r.dir, "review.html"))).toBe(false);
  });
  it("refuses a run without checks, without review.json, and one that is no JSON", () => {
    expect(why(run({ ...about, checks: [] }))).toContain("has no checks");
    expect(why(run(undefined))).toContain("review.json is not there");
    expect(why(run("{"))).toContain("is no JSON");
    expect(why(run("[]"))).toContain("is no JSON object");
    expect(() => writeReviewPage("/no/such/folder", template)).toThrow("is no folder");
  });
  it("passes over a link that leads nowhere", () => {
    const r = run({ ...about, checks: [{ title: "a", status: "pass" }] });
    symlinkSync("/no/such/lock", join(r.dir, "SingletonLock")); symlinkSync("/no/such.png", join(r.dir, "gone.png"));
    expect(r.make()).toMatchObject({ checks: 1, pictures: 0 });
  });
  it("shows a defect as fixed only when its checks say so", () => {
    const c = (status: string, ...defects: number[]) => ({ title: status, status, defects, saw: "seen", ...(status === "fail" ? { fail: { expected: "1", found: "2" } } : {}) });
    const r = run({ ...about, defects: ["one", "two", "three", "four"], checks: [{ ...c("fixed", 1, 2), pictures: ["a.png"] }, c("pass", 1), c("fail", 2), c("pass", 3)] }, { "a.png": "1" });
    r.make();
    expect(r.data().findings.map((f: { fixed?: object }) => f.fixed)).toEqual([{ take: "t1", sha: "abc1234", text: "seen", shot: "a.png" }, undefined, undefined, undefined]);
  });
  it("the Documents tool puts the newest take's pictures in first, and says how many did not fit", async () => {
    const { writePage, emptyData } = await import(join(repo, "tools/live-check/report.mjs"));
    const r = run(undefined, { "shots/a-t1-1440-light.png": "x".repeat(300), "shots/a-t10-1440-light.png": "x".repeat(300), "shots/a-t2-1440-light.png": "x".repeat(300) });
    expect(writePage(r.dir, template, emptyData("T", [], []), 900)).toBe(1);
    expect(Object.keys(r.data().pictures)).toEqual(["a-t10-1440-light.png", "a-t2-1440-light.png"]);
    expect(writePage(r.dir, template, emptyData("T", [], []))).toBe(0);
    expect(r.data().files[0].name).toBe("log.md");
  });
  it("refuses a page the board could not show", () => {
    const r = run({ ...about, checks: [{ title: "a", status: "pass" }] }, { "1.png": "x".repeat(200_000) });
    expect(why(r, 200_000)).toContain("The page would be over");
    expect(why(r)).toBe("made");
  });
  it("is made from what the help and the skill show", () => {
    const skill = JSON.parse(/```json\n([\s\S]*?)```/.exec(readFileSync(join(repo, "plugin/skills/live-check/SKILL.md"), "utf-8"))![1]);
    const files = { "shots/card.png": "1", "shots/empty.png": "2", "server.log": "up" };
    expect(why(run(EXAMPLE, files))).toBe("made");
    expect(why(run(skill, files))).toBe("made");
  });
  it("is the same template in the skill and in the Documents tool", () => {
    expect(readFileSync(join(repo, "tools/live-check/review.html"), "utf-8")).toBe(readFileSync(template, "utf-8"));
  });
});

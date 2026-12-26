import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_KINDS_YAML } from "@squadrant/workspace-catalog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@squadrant/shared", async (orig) => ({
  ...(await orig<typeof import("@squadrant/shared")>()),
  loadConfig: () => ({ projects: { alpha: {}, demo: {} } }),
}));
const answer = vi.hoisted(() => ({ text: "", asked: [] as string[] }));
vi.mock("node:readline/promises", () => ({
  default: { createInterface: () => ({ question: async (q: string) => { answer.asked.push(q); return answer.text; }, once: () => {}, close: () => {} }) },
}));
import { createWorkspaceCommand } from "../workspace.js";

let ws: string, before: string | undefined;
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "ws-cmd-"));
  before = process.env.SQUADRANT_WORKSPACE_DIR;
  process.env.SQUADRANT_WORKSPACE_DIR = ws;
});
afterEach(() => { process.env.SQUADRANT_WORKSPACE_DIR = before; fs.rmSync(ws, { recursive: true, force: true }); vi.restoreAllMocks(); });

async function run(...args: string[]): Promise<{ out: string; err: string; code: number }> {
  let out = "", err = "", code = 0;
  const spies = [
    vi.spyOn(console, "log").mockImplementation((s = "") => { out += s + "\n"; }),
    vi.spyOn(console, "error").mockImplementation((s = "") => { err += s + "\n"; }),
    vi.spyOn(process, "exit").mockImplementation(((c?: number) => { code = c ?? 0; throw new Error("exit"); }) as never),
  ];
  try {
    await createWorkspaceCommand().parseAsync(args, { from: "user" });
  } catch (e) {
    if ((e as Error).message !== "exit") throw e;
  } finally {
    for (const s of spies) s.mockRestore();
  }
  return { out, err, code };
}
const put = (rel: string, body = rel) => { const p = path.join(ws, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
const hasCatalog = () => fs.existsSync(path.join(ws, ".catalog"));

describe("squadrant workspace", () => {
  it("add --also puts a document under another project; show and find say so", async () => {
    await run("scan");
    const file = put("alpha/spec/plan-a.md");
    const a = (await run("add", file, "--also", "demo")).out.trim();
    expect((await run("show", a)).out).toContain("also for: demo\n");
    expect((await run("find", "plan", "--project", "demo")).out).toContain(a);
    expect((await run("add", file, "--also", "nope")).err).toContain('no project or group "nope"; projects: alpha, demo; groups: none');
  });

  it("add then find round trip; supersede shows in the left-out line", async () => {
    await run("scan");
    const a = (await run("add", put("alpha/spec/plan-a.md"), "--title", "Plan A", "--meta", "pr=12", "--meta", "note=a=b")).out.trim();
    expect(a).toMatch(/^w[a-z0-9]{7}$/);
    const f = await run("find", "plan");
    expect(f.out).toContain(`${a}  spec  alpha  Plan A  ${path.join(ws, "alpha/spec/plan-a.md")}`);
    expect(f.out).toContain("spec: What will be built and how");
    expect(f.out).not.toContain("left out");
    const b = (await run("add", put("alpha/spec/plan-b.md"))).out.trim();
    expect((await run("supersede", b, a)).code).toBe(0);
    expect((await run("find", "plan")).out).toContain("left out: 1 superseded (use --all)");
    expect((await run("find", "plan", "--all")).out).toContain(a);
    expect(JSON.parse((await run("show", b, "--json")).out).chain.map((i: { id: string }) => i.id)).toEqual([a, b]);
    expect((await run("show", a)).out).toMatch(/note: a=b[\s\S]*superseded/);
  });

  it("supersede takes paths or ids, and says what it did not find", async () => {
    await run("scan");
    const [p1, p2, p3, p4] = [1, 2, 3, 4].map((n) => put(`alpha/spec/s${n}.md`));
    const ids = [];
    for (const p of [p1, p2, p3, p4]) ids.push((await run("add", p)).out.trim());
    expect((await run("supersede", p2, p1)).out).toContain(`${ids[1]} replaces ${ids[0]}`);
    expect((await run("supersede", p4, ids[2])).out).toContain(`${ids[3]} replaces ${ids[2]}`);
    expect((await run("supersede", ids[3], p2)).code).toBe(1); // s4 replaces s3 already
    expect((await run("supersede", p2, path.join(ws, "alpha/none.md"))).err).toContain(`no document at ${path.join(ws, "alpha/none.md")}`);
  });

  it("add --kind nope exits 1 and lists the kinds", async () => {
    await run("scan");
    const r = await run("add", put("alpha/a.md"), "--kind", "nope");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/nope.*brief.*unsorted/s);
  });

  it("scan --dry-run writes nothing, not even kinds.yaml, on first use", async () => {
    put("alpha/spec/a.md");
    expect(JSON.parse((await run("scan", "--dry-run", "--json")).out)).toMatchObject({ created: 1, byKind: { spec: 1 } });
    expect((await run("scan", "--dry-run")).out).toContain("nothing was written");
    expect(fs.readdirSync(ws)).toEqual(["alpha"]);
  });

  it("only scan and reconcile start a catalog; the others say how", async () => {
    const p = put("alpha/spec/a.md");
    for (const args of [["add", p], ["close", "--pr", "1"], ["supersede", "w1", "w2"], ["snapshot", "w1"], ["sweep", "--apply"]]) {
      const r = await run(...args);
      expect([args[0], r.code, r.err]).toEqual([args[0], 1, expect.stringContaining("squadrant workspace scan")]);
    }
    for (const args of [["find", "a"], ["status", "--json"], ["sweep"]]) expect((await run(...args)).code).toBe(0);
    expect((await run("status")).out).toContain("no catalog yet");
    expect(hasCatalog()).toBe(false);
    expect(fs.existsSync(path.join(ws, "kinds.yaml"))).toBe(true); // status hands the operator the file to edit
    await run("reconcile");
    expect(hasCatalog()).toBe(true);
  });

  it("a broken kinds.yaml: every command exits 1 naming the problem and leaves the catalog alone", async () => {
    put("alpha/spec/a.md");
    fs.writeFileSync(path.join(ws, "kinds.yaml"), "kinds: { spec: { describe: x, retention: keep } }");
    for (const args of [["scan"], ["reconcile"], ["status"], ["find", "a"], ["sweep"], ["new", "--kind", "spec", "--project", "alpha", "--title", "x"], ["scan", "--dry-run"]]) {
      const r = await run(...args);
      expect([args[0], r.code]).toEqual([args[0], 1]);
      expect(r.err).toContain("unsorted");
    }
    expect(hasCatalog()).toBe(false);
  });

  it("new prints the path; close, snapshot, status, reconcile and sweep report in a line", async () => {
    await run("scan");
    const p = (await run("new", "--kind", "brief", "--project", "alpha", "--title", "Do it")).out.trim();
    expect(p).toMatch(/alpha\/artifacts\/briefs\/do-it-\d{4}-\d\d-\d\d\.md$/);
    fs.writeFileSync(p, "x");
    const id = (await run("add", p, "--meta", "task=t9")).out.trim();
    expect((await run("close", "--task", "t9")).out).toContain(id);
    expect((await run("close", "--task", "zz")).out).toContain("nothing matched");
    expect((await run("close")).code).toBe(1);
    expect(fs.existsSync((await run("snapshot", id)).out.trim())).toBe(true);
    expect((await run("reconcile")).out).toContain("nothing needs you");
    expect((await run("status")).out).toMatch(/brief\s+1 current/);
    expect((await run("sweep")).out).toContain("Nothing to delete");
    expect((await run("add", p, "--meta", "novalue")).code).toBe(1);
  });

  it("open --no-open writes the page and prints where", async () => {
    expect((await run("open", "--no-open")).code).toBe(1);
    await run("scan");
    expect(fs.readFileSync((await run("open", "--no-open")).out.trim(), "utf8")).toContain("<h1>Documents</h1>");
  });

  it("sweep --apply from a session without a terminal deletes nothing", async () => {
    const p = put("alpha/scratch/q.txt");
    fs.utimesSync(p, 1000, 1000);
    await run("reconcile");
    expect((await run("sweep")).out).toContain("q.txt");
    const tty = process.stdin.isTTY;
    process.stdin.isTTY = false;
    try {
      const r = await run("sweep", "--apply");
      expect([r.code, r.err]).toEqual([1, expect.stringContaining("in a terminal")]);
    } finally { process.stdin.isTTY = tty; }
    expect(fs.existsSync(p)).toBe(true);
    expect(answer.asked).toEqual([]);
  });

  it.each([["y", true], ["Yes", true], ["n", false], ["", false], ["yep", false]])("sweep --apply asks once; the answer %j deletes: %s", async (text, deletes) => {
    const files = ["a", "b"].map((n) => put(`alpha/scratch/${n}.txt`, "x".repeat(1024)));
    for (const f of files) fs.utimesSync(f, 1000, 1000);
    await run("reconcile");
    Object.assign(answer, { text, asked: [] });
    const tty = process.stdin.isTTY;
    process.stdin.isTTY = true;
    try {
      const r = await run("sweep", "--apply");
      expect(answer.asked).toEqual(["Delete 2 items (2 KB)? This cannot be undone. [y/N] "]);
      expect(r.out).toContain("a.txt");
      expect(r.out).toContain(deletes ? "deleted 2 of 2" : "nothing was deleted");
    } finally { process.stdin.isTTY = tty; }
    expect(files.map((f) => fs.existsSync(f))).toEqual([!deletes, !deletes]);
  });

  it("kinds: shows use; --check writes nothing and prints the command that --apply wants; --replace carries documents", async () => {
    put("alpha/log/a.md"); put("alpha/spec/b.md");
    await run("scan");
    const shown = await run("kinds");
    expect(shown.out).toMatch(/log +1 .*Daily log/);
    expect(shown.out).toMatch(/ 0 +report +\*\/artifacts\/\{crew-reports/);
    const file = path.join(ws, "kinds.yaml"), text = fs.readFileSync(file, "utf8"), draft = path.join(ws, "my draft.yaml");
    fs.writeFileSync(draft, text.split("\n").filter((l) => !l.startsWith("  log: {") && !l.includes("{ kind: log,")).join("\n").replace("rules:\n", 'rules:\n  - { kind: spec, match: "*/log/**" }\n'));
    const c = await run("kinds", "--check", draft, "--replace", "log=spec");
    expect(c.out).toContain("documents sorted: 2 of 2 (100%) -> 2 of 2 (100%)");
    expect(c.out).toMatch(/1 +log -> spec/);
    expect(c.out).toContain("new on the delete list: 0");
    const cmd = /squadrant workspace kinds --apply '(.+)' --replace log=spec --checked ([0-9a-f]{8})$/m.exec(c.out)!;
    expect(cmd[1]).toBe(draft);
    expect(fs.readFileSync(file, "utf8")).toBe(text);
    expect((await run("kinds", "--apply", draft, "--replace", "log=spec")).err).toContain("--checked");
    const a = await run("kinds", "--apply", draft, "--replace", "log=spec", "--checked", cmd[2]);
    expect(a.out).toMatch(/2 of 2 \(100%\)[\s\S]*kinds-backup/);
    expect((await run("find", "log/a", "--kind", "spec")).out).toContain("log/a.md");
  });

  it("kinds --check lists what would go to the delete list and asks for its own yes", async () => {
    put("alpha/research/a.md");
    await run("scan");
    const draft = path.join(ws, "draft.yaml");
    fs.writeFileSync(draft, fs.readFileSync(path.join(ws, "kinds.yaml"), "utf8").replace('to help decide", retention: keep', 'to help decide", retention: { fallback_days: 30, then: delete }'));
    const c = await run("kinds", "--check", draft);
    expect(c.out).toMatch(/new on the delete list: 1 .*0 .*now[\s\S]*research  alpha  a /);
    expect(c.out).toContain("--allow-delete 1");
    expect(JSON.parse((await run("kinds", "--check", draft, "--json")).out).toDelete).toHaveLength(1);
  });

  it("find names the document inside a folder and filters by feature; new takes --feature and --no-date", async () => {
    fs.writeFileSync(path.join(ws, "kinds.yaml"), DEFAULT_KINDS_YAML.replace("features: {}", "features: { alpha: [order] }"));
    const inner = put("alpha/artifacts/research/topic/speed.md");
    put("alpha/artifacts/reports/order-a.md"); put("alpha/artifacts/reports/b.md");
    await run("scan");
    expect((await run("find", "speed")).out).toContain(`\n    ${inner}\n`);
    const f = (await run("find", "alpha", "--feature", "order")).out;
    expect([f.includes("order-a.md"), f.includes("b.md")]).toEqual([true, false]);
    const p = (...more: string[]) => run("new", "--project", "alpha", "--title", "Way", "--kind", "plan", ...more);
    expect((await p("--feature", "order", "--no-date")).out.trim()).toBe(path.join(ws, "alpha/artifacts/plans/order-way.md"));
    expect((await p("--feature", "nope")).err).toContain("features: order");
  });

  it("move shows the plan, --apply moves and prints the undo command, --undo puts back", async () => {
    const p = put("alpha/tools/check/a.mjs");
    fs.utimesSync(p, 1000, 1000);
    await run("scan");
    const args = ["move", "alpha/tools/check", "alpha/artifacts/tools/"];
    expect((await run(...args)).out).toMatch(/ok {2}.*tools\/check -> .*artifacts\/tools\/check \(1 document\)[\s\S]*nothing was moved/);
    expect(fs.existsSync(p)).toBe(true);
    const list = /--undo (\S+)/.exec((await run(...args, "--apply")).out)![1];
    expect(fs.existsSync(path.join(ws, "alpha/artifacts/tools/check/a.mjs"))).toBe(true);
    expect((await run("find", "alpha/tools/check")).out).toContain("artifacts/tools/check");
    expect((await run(...args, "--apply")).err).toContain("no such file");
    expect((await run("move", "--undo", list)).out).toContain("put back 1 path with 1 document");
    expect(fs.existsSync(p)).toBe(true);
    expect((await run("move", "alpha/a.md")).err).toContain("give <from> <to>");
  });

  it("status and the page suggest a tidy at 25 to sort or 5 in one folder", async () => {
    for (let n = 0; n < 4; n++) put(`alpha/x/${n}.md`);
    await run("scan");
    expect((await run("status")).out).not.toContain("Worth a tidy");
    put("alpha/x/5.md");
    await run("scan");
    expect((await run("status")).out).toContain("Worth a tidy: 5 to sort, 5 of them in one folder.");
  });
});

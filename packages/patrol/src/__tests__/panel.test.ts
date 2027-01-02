import { describe, expect, it, vi } from "vitest";
import { FAULT_AREAS } from "@squadrant/shared";
import { createPatrolPanel, renderPatrolPage, type PatrolPanelDeps, type PatrolStatus } from "../index.js";

const status: PatrolStatus = { on: true, everyMinutes: 30, open: 2, seen: 0, look: 1, waits: 1, fixing: 0, line: 1, asked: 0, limits: { healers: 1, perDay: 5 }, areas: [{ area: "hooks", open: 2 }] };
const deps = (over: Partial<PatrolPanelDeps> = {}): PatrolPanelDeps => ({
  status: () => status, list: vi.fn(() => []), fault: () => { throw new Error("no fault"); }, act: vi.fn(async () => ({ ok: true, message: "done" })), ...over,
});

describe("the Patrol tab", () => {
  it("is one page whose script can be read, with no address outside itself", () => {
    const html = renderPatrolPage();
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
    expect(() => new Function(script)).not.toThrow();
    expect(html).not.toMatch(/https?:\/\//);
    // Line breaks in the script are line breaks, not the two characters.
    expect(script).not.toContain("\\\\n");
  });
  it("has the shield on its tab", () => {
    expect(createPatrolPanel(deps()).icon).toBe("shield");
  });
  it("leaves out what happens in the drawer when it only says the title again", () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(renderPatrolPage())![1];
    const fn = /function whatHappens\(f\)\{[^\n]*/.exec(script)![0];
    const what = new Function("esc", `${fn}; return whatHappens;`)((s: string) => s) as (f: { title: string }) => string;
    expect(what({ title: "one line" })).toBe("");
    expect(what({ title: "first\nsecond" })).toBe("<dt>What happens</dt><dd>first\nsecond</dd>");
  });
  it("has a name for every module of squadrant, and shows them all", () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(renderPatrolPage())![1];
    const names = new Function(`${/var NAMES=.*/.exec(script)![0]}; return NAMES;`)() as Record<string, string>;
    expect(Object.keys(names).sort()).toEqual([...FAULT_AREAS].sort());
    const parts = new Function("NAMES", "esc", `${/function partsHtml.*/.exec(script)![0]}; return partsHtml;`)(names, String) as (s: object) => string;
    expect(parts({ areas: FAULT_AREAS.map((area) => ({ area, open: 0 })) }).match(/class="part g"/g)).toHaveLength(21);
  });
  it("shows the build this Mac runs with the way back, and to go on after a stop on a develop build", async () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(renderPatrolPage())![1];
    const mac = new Function("esc", "ic", "S", `${/function macHtml[\s\S]*?(?=\nfunction listHtml)/.exec(script)![0]}; return macHtml;`)(String, String, { data: { mac: { runs: "R", more: "M", back: "1.0.0" } } }) as (s: object) => string;
    expect(mac({})).toBe("");
    expect(mac({ update: { version: "1.0.0-dev.gaaaaaaaa", is: "yes", before: "1.0.0" } })).toMatch(/<b>R<\/b> M.*data-back>.*Go back to 1\.0\.0/);
    expect(mac({ update: { version: "1.0.0-dev.gaaaaaaaa", is: "stopped" } })).toMatch(/class="mac w".*Update again/);
    // Back on a release: it follows develop again only by installing one.
    expect(mac({ update: { version: "1.0.0", is: "stopped" } })).not.toContain("Update again");
    const update = { version: "1.0.0", is: "stopped" as const, captains: [], stopped: { at: 1, bad: "1.0.0-dev.gbbbbbbbb", why: "it crashed" } };
    const data = JSON.parse((await createPatrolPanel(deps({ status: () => ({ ...status, update }) })).get!("data", new URLSearchParams()))!.body as string);
    expect(data.mac.more).toMatch(/^develop bbbbbbbb was taken back at .*: it crashed\./);
  });
  it("counts cards or days, by what is worth a look", () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(renderPatrolPage())![1];
    const tags = new Function("esc", "ic", "S", `${/var NAMES=[\s\S]*?(?=\nfunction row)/.exec(script)![0]}; return tags;`)(String, String, { data: { status: {} } }) as (f: object) => string;
    const f = { area: "daemon", stand: "look", count: 3, projects: [] };
    expect(tags(f)).toContain(">3 cards<");
    expect(tags({ ...f, look: "line" })).toContain(">3 days<");
    expect(tags({ ...f, look: "no-answer" })).toContain(">3 times<");
    expect(tags({ ...f, stand: "fault" })).toContain(">3 times<");
  });
  it("counts the open faults on its tab", async () => {
    expect(await createPatrolPanel(deps()).summary()).toMatchObject({ level: "attention", badge: 2 });
    // With healers at work only what waits for the operator is theirs to look at.
    expect(await createPatrolPanel(deps({ status: () => ({ ...status, healing: { project: "squadrant", atWork: 1, today: 1 } }) })).summary()).toMatchObject({ badge: 1 });
    expect(await createPatrolPanel(deps({ status: () => ({ ...status, on: false }) })).summary()).toEqual({ level: "ok", lines: ["Patrol is off."] });
  });
  it("hands on a range and a search, and only days that are days", async () => {
    const d = deps();
    const p = createPatrolPanel(d);
    await p.get!("data", new URLSearchParams("from=2027-01-01&to=nope&search=x"));
    expect(d.list).toHaveBeenCalledWith({ from: "2027-01-01", search: "x" });
    expect(await p.get!("fault/f-0000000000", new URLSearchParams())).toBeNull();
    expect(await p.get!("else", new URLSearchParams())).toBeNull();
  });
  it("says why when an action is refused", async () => {
    const p = createPatrolPanel(deps({ act: async () => { throw new Error("say why it is ignored"); } }));
    expect(await p.act!("ignore", null)).toEqual({ ok: false, message: "say why it is ignored" });
  });
});

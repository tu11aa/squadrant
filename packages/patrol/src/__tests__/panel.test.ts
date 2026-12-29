import { describe, expect, it, vi } from "vitest";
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

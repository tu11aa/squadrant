import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createToolSignals, type ToolSignal } from "../../plugin/hooks/tool-signals.ts";
import { MODULE_TOOLS } from "../../packages/shared/src/lib/tool-signals.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the module's tool signals (t104)", () => {
  it("go one after the other, so that an end never arrives before its start", async () => {
    const got: string[] = [];
    let free: () => void = () => {};
    const s = createToolSignals(async (x) => { if (x.phase === "start") await new Promise<void>((r) => (free = r)); got.push(x.phase); return {}; });
    s.start("Read");
    const end = s.end("Read", {});
    await tick();
    expect(got).toEqual([]);
    free();
    await end;
    expect(got).toEqual(["start", "end"]);
  });
  it("give the rules of the answer, and nothing when the daemon fails", async () => {
    const s = createToolSignals(async () => ({ context: "RULES" }));
    expect(await s.end("Read", { file: "/a" })).toBe("RULES");
    const down = createToolSignals(async () => { throw new Error("down"); });
    expect(await down.end("Read", { file: "/a" })).toBeUndefined();
    expect(await down.end("Read", { file: "/a" })).toBeUndefined();
  });
  it("say once that a hook failed, and then nothing more", async () => {
    const got: ToolSignal[] = [];
    const s = createToolSignals(async (x) => { got.push(x); return {}; });
    s.broken(); s.broken(); s.start("Read");
    await s.end("Read", {});
    await tick();
    expect(got).toEqual([{ phase: "broken" }]);
  });
  it("rules that came too late are kept for the next Read, once", async () => {
    const s = createToolSignals(async () => ({ context: "RULES" }));
    s.keep(s.end("Read", { file: "/a" }));
    await tick();
    expect(s.kept()).toEqual(["RULES"]);
    expect(s.kept()).toEqual([]);
  });
  it("cover the tools whose hooks look for the mark", () => {
    const list = /on\('tool\.call', \{ tool: \[([^\]]+)\] \}/.exec(readFileSync(new URL("../../plugin/hooks/register.ts", import.meta.url), "utf-8"))?.[1];
    expect(list?.split(",").map((x) => x.trim().replaceAll("'", ""))).toEqual(MODULE_TOOLS);
  });
});

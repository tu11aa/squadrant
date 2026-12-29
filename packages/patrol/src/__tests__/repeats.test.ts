import { describe, expect, it } from "vitest";
import { countRepeats, type Repeats } from "../index.js";

const NOW = Date.parse("2027-01-10T12:00:00Z");
const HOUR = 3_600_000;
const lines = (n: number, text: string, at = NOW) => Array.from({ length: n }, (_, i) => ({ at: at + i, text: text.replace("%", String(i)), line: text, area: "daemon" as const }));
const often = (...l: ReturnType<typeof lines>[]) => countRepeats({}, l.flat()).often;

describe("lines that repeat unusually often", () => {
  it("a repair from 20 on, any other line from 500 on, each once", () => {
    expect(often(lines(19, "hooks: repaired a missing hook in /tmp/%"), lines(499, "poll % done"))).toEqual([]);
    expect(often(lines(60, "hooks: repaired a missing hook in /tmp/%"), lines(900, "poll % done")).map((o) => [o.what, o.repair])).toEqual([
      ["the same repair 20 times within 24 hours: hooks: repaired a missing hook in <path>", true],
      ["the same log line 500 times within 24 hours: poll # done", false],
    ]);
  });
  // The shapes and the counts of one day of a real log, with other names.
  it("on an ordinary day only the two that are unusual", () => {
    const day = [
      lines(41, "restart-trigger action=plist-write (no restart) reason=\"cli startup; drift=plist (settings only)\" pid=% role=captain"),
      lines(1258, "captain-channel: no live session for demo, falling back to pane (%)"),
      lines(129, "delivery seq=% kind=task.done outcome=delivered"), lines(96, "sweep: % sessions, 0 changed"), lines(60, "hook stop for t% taken"), lines(12, "restart-trigger action=reregister+kickstart-k pid=%"),
    ];
    expect(often(...day).map((o) => o.repair)).toEqual([true, false]);
  });
  it("counts over runs within 24 hours, then from the start", () => {
    let kept: Repeats = {};
    const run = (n: number, at: number) => { const r = countRepeats(kept, lines(n, "rewrote the file %", at)); kept = r.kept; return r.often.length; };
    expect(run(10, NOW)).toBe(0);
    expect(run(10, NOW + 23 * HOUR)).toBe(1);
    expect(run(10, NOW + 23.5 * HOUR)).toBe(0);
    expect(run(19, NOW + 25 * HOUR)).toBe(0);
    expect(run(1, NOW + 26 * HOUR)).toBe(1);
  });
  it("remembers 1000 kinds at most, the newest", () => {
    const word = (i: number) => [...String(i)].map((c) => "abcdefghij"[Number(c)]).join("");
    const kept = countRepeats({}, Array.from({ length: 1500 }, (_, i) => ({ at: NOW, text: `line ${word(i)} here`, line: "", area: "daemon" as const }))).kept;
    expect(Object.keys(kept)).toHaveLength(1000);
    expect(kept[`line ${word(1499)} here`]).toBeDefined();
  });
});

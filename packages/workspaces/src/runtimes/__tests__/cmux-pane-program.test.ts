import { describe, expect, it } from "vitest";
import { foregroundProgram, surfacePids } from "../cmux.js";

// #1306: what runs in a tab, from cmux's process tree and ps.

const row = (kind: string, ref: string, parent: string) => ["0.0", "1", "1", kind, ref, parent, "x"].join("\t");

describe("surfacePids", () => {
  it("takes the whole process tree of one surface and no other", () => {
    const tsv = [
      row("surface", "surface:1", "pane:1"), row("process", "10", "surface:1"), row("process", "11", "10"), row("process", "12", "11"),
      row("surface", "surface:2", "pane:1"), row("process", "20", "surface:2"), row("process", "30", "tag:claude"),
    ].join("\n");
    expect(surfacePids(tsv, "surface:1").sort()).toEqual([10, 11, 12]);
    expect(surfacePids(tsv, "surface:3")).toEqual([]);
  });
});

describe("foregroundProgram", () => {
  it("is null for a shell at its prompt, whatever runs behind it", () => {
    expect(foregroundProgram("Ss   login -flp someone /bin/bash --noprofile --norc -c exec -l /bin/zsh\nS    -/bin/zsh\nS+   -zsh\nS    /usr/local/bin/gitstatusd -G v1\n")).toBeNull();
    expect(foregroundProgram("S+   /bin/zsh -il\n")).toBeNull();
  });
  it("names the program in the foreground", () => {
    expect(foregroundProgram("S    -zsh\nS+   /opt/bin/vim notes.md\n")).toBe("vim");
    expect(foregroundProgram("S+   claude --resume abc\n")).toBe("claude");
    expect(foregroundProgram("S    -zsh\nS+   bash deploy.sh\n")).toBe("bash");
  });
  it("is unknown when ps showed nothing", () => expect(foregroundProgram("")).toBeUndefined());
});

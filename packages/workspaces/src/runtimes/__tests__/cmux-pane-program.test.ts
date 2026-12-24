import { describe, expect, it } from "vitest";
import { foregroundProgram, surfaceTty } from "../cmux.js";

// #1306: what runs in a tab, from the tab's tty and ps.

describe("surfaceTty", () => {
  it("finds the tty of one surface", () => {
    const tree = JSON.stringify({ windows: [{ workspaces: [{ panes: [{ surfaces: [{ ref: "surface:1", tty: "ttys001" }, { ref: "surface:2", tty: "ttys002" }] }] }] }] });
    expect(surfaceTty(tree, "surface:2")).toBe("ttys002");
    expect(surfaceTty(tree, "surface:3")).toBeUndefined();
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

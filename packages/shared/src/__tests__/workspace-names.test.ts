import { describe, expect, it } from "vitest";
import { findTitled, isSlotTabTitle, slotTabTitle, slotTabTitles, targetTitles, workspaceTitle, workspaceTitles } from "../lib/workspace-names.js";

describe("workspace title", () => {
  it("is the new default for a project with no name, the old default, or the old default without its prefix", () => {
    for (const captainName of [undefined, "⚓ shop-captain", "shop-captain", "⚓ shop-workspace"]) {
      expect(workspaceTitle("shop", { captainName })).toBe("⚓ shop-workspace");
      expect(workspaceTitles("shop", { captainName })).toEqual(["⚓ shop-workspace", "⚓ shop-captain", "shop-captain"]);
    }
  });
  it("a title the operator chose stays, and is the only one looked for", () => {
    for (const captainName of ["Shop", "⚓ other-captain", "⚓ shop-captain·ab12cd"]) {
      expect(workspaceTitle("shop", { captainName })).toBe(captainName);
      expect(workspaceTitles("shop", { captainName })).toEqual([captainName]);
    }
  });
});

describe("slot tab title", () => {
  it("says who sits there", () => {
    expect(slotTabTitle("shop")).toBe("⚓ shop:captain");
    expect(slotTabTitle("shop", { captainName: "Shop", commander: true })).toBe("⚓ shop:commander");
  });
  it("is found under the current role, the other role and the workspace titles, in that order", () => {
    expect(slotTabTitles("shop", { commander: true })).toEqual(["⚓ shop:commander", "⚓ shop:captain", "⚓ shop-workspace", "⚓ shop-captain", "shop-captain"]);
    expect(slotTabTitles("shop", { captainName: "Shop" })).toEqual(["⚓ shop:captain", "⚓ shop:commander", "Shop"]);
  });
  it("is never a task's captain, a crew or a side tab", () => {
    expect(["⚓ shop:captain", "⚓ shop:commander"].every(isSlotTabTitle)).toBe(true);
    expect(["⚓ shop:t1-captain", "🔧 shop:captain", "⚓ shop-captain", "zsh"].some(isSlotTabTitle)).toBe(false);
  });
});

it("the command workspace keeps its one name", () => {
  expect(targetTitles({ commandName: "command", projects: {} }, "command")).toEqual({ workspace: ["command"], tab: ["command"] });
});

it("findTitled follows the order of the titles, not of the items", () => {
  const items = [{ t: "old" }, { t: "new" }];
  expect(findTitled(items, ["new", "old"], (i) => i.t)).toBe(items[1]);
  expect(findTitled(items, "nope", (i) => i.t)).toBeUndefined();
});

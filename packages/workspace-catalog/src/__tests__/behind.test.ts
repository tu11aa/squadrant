import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { behindDefaults, behindLine, DEFAULT_KINDS_YAML, parseKinds } from "../kinds.js";
import { renderPage } from "../page.js";
import { firstReleaseKinds, world, type World } from "./helpers.js";

const edited = (from: string | RegExp, to: string) => {
  const text = DEFAULT_KINDS_YAML.replace(from, () => to);
  expect(text).not.toBe(DEFAULT_KINDS_YAML);
  return parseKinds(text, "x");
};
const names = (kinds: ReturnType<typeof edited>) => Object.fromEntries(behindDefaults(kinds).map((p) => [p.label, p.entries.map((e) => e.name)]));

describe("behind the default kinds", () => {
  it("is nothing for the defaults, and for what the file only adds or recolours", () => {
    expect(behindDefaults(parseKinds(DEFAULT_KINDS_YAML, "x"))).toEqual([]);
    expect(behindLine(parseKinds(DEFAULT_KINDS_YAML, "x"))).toBeNull();
    expect(behindDefaults(edited('color: "--f-plans"', 'color: "#123456"'))).toEqual([]);
    expect(behindDefaults(edited(/^  unsorted: \{ group: unsorted, describe/m, '  memo: { describe: "Mine", retention: keep }\n  unsorted: { group: unsorted, describe'))).toEqual([]);
  });

  it("names a missing kind, another retention, another group and another group name", () => {
    const noReview = parseKinds(DEFAULT_KINDS_YAML.replace(/^(  review:|  - \{ kind: review,).*\n/gm, ""), "x"); // the kind and its rules
    expect(names(noReview)).toEqual({ "Missing kinds": ["review"] });
    const kept = edited("retention: { closed_days: 30, fallback_days: 365, then: hide }", "retention: keep");
    expect(behindDefaults(kept)).toEqual([{ label: "Kept differently", entries: [{ name: "plan", detail: "default: Hidden from search 30 days after the work closes (365 if it never closes). Yours: Kept; a new version can replace it" }] }]);
    expect(names(edited("  proto: {", "  mock: {"))).toEqual({}); // renamed: its folder says that it is there
    expect(names(edited("decision: { group: after", "decision: { group: before"))).toEqual({ "In another group": ["decision"] });
    expect(names(edited('label: "Before the work"', 'label: "Plans"'))).toEqual({ "Groups named differently": ["before"] });
  });

  it("lists what an old file lacks, in one line for the terminal", () => {
    const line = behindLine(firstReleaseKinds())!;
    expect(line).toMatch(/^kinds\.yaml is behind the default kinds — /);
    expect(line).toContain("missing kinds: ");
    expect(line).toContain("review");
    expect(line).not.toContain("\n");
  });

  describe("on the page", () => {
    let w: World;
    beforeEach(() => { w = world(); });
    afterEach(() => { w.dispose(); });

    const behind = (kinds: ReturnType<typeof edited>, ctx: World["ctx"] | null = w.ctx) =>
      JSON.parse(/id="data">([\s\S]*?)<\/script>/.exec(renderPage(ctx, kinds, "panel"))![1]).settings.behind.map((d: { label: string }) => d.label);

    it("lists the differences for its Settings view, and none when there is none", () => {
      expect(behind(w.ctx.kinds)).toEqual([]);
      expect(behind(edited('label: "Before the work"', 'label: "<img>"'))).toEqual(["Groups named differently"]);
      expect(behind(firstReleaseKinds(), null)).toContain("Missing kinds");
    });
  });
});

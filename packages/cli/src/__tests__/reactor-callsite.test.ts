// Call-site guard: the daemon must drive the subscriptions reactor (packages/cli/src/lib/reactor)
// with the out-of-process GitHub source, and keep one own-topic cache across ticks. The tick
// itself is covered by the reactor unit tests; the daemon block is skipped under vitest.
import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const daemon = readFileSync(join(here, "..", "squadrantd.ts"), "utf-8");

it("squadrantd.ts runs the reactor tick with the exec'd GitHub source", () => {
  expect(daemon).toMatch(/runReactorTick\(/);
  expect(daemon).toMatch(/execSource\("github", "GitHub", githubSourceCommand\(dirname\(SELF_PATH\)\)/);
  expect(daemon).toMatch(/loadOverride: \(p\) => loadProjectOverride\(p, isolatedConfigDir\(\) \?\? undefined\)/);
});

it("reactor messages are tagged from: reactor so the delivery loop's stale skip exempts them", () => {
  expect(daemon).toMatch(/source: "daemon", from: "reactor"/);
});

it("the own-topic cache and lookup-failure set outlive a single tick", () => {
  const tickAt = daemon.indexOf("const reactorTick = async");
  expect(tickAt).toBeGreaterThan(0);
  expect(daemon.indexOf("const ownTopicCache = new Map")).toBeGreaterThan(0);
  expect(daemon.indexOf("const ownTopicCache = new Map")).toBeLessThan(tickAt);
  expect(daemon.indexOf("const loggedLookupFailures = new Set")).toBeGreaterThan(0);
  expect(daemon.indexOf("const loggedLookupFailures = new Set")).toBeLessThan(tickAt);
  expect(daemon).toMatch(/ownTopicCache, loggedLookupFailures/);
});

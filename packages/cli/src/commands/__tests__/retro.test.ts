import { describe, it, expect, afterEach, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
vi.mock("../../lib/project-daily-log.js", () => ({ readProjectDailyLog: read }));
vi.mock("@squadrant/shared", async (original) => ({
  ...(await original<typeof import("@squadrant/shared")>()),
  loadConfig: () => ({ projects: { demo: { path: "/nonexistent" } } }),
}));

import { retroCommand } from "../retro.js";

async function retro(zone: string, local: string, content: string) {
  vi.stubEnv("TZ", zone);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(local));
  read.mockReset().mockResolvedValue({ content, blockers: [] });
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  await retroCommand.parseAsync(["--raw", "--sprint", "3"], { from: "user" });
  return { days: read.mock.calls.map((c) => c[2]), text: out.mock.calls.map((c) => c[0]).join("\n") };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("squadrant retro", () => {
  it.each(["Asia/Bangkok", "America/Los_Angeles"])("reads the local days up to today in %s", async (zone) => {
    for (const time of ["00:05:00", "23:55:00"]) {
      const { days, text } = await retro(zone, `2026-12-22T${time}`, "");
      expect(days).toEqual(["2026-12-20", "2026-12-21", "2026-12-22"]);
      expect(text).toContain("2026-12-20 → 2026-12-22");
    }
  });

  it("shows Key Decisions, and Decisions from older logs", async () => {
    const { text } = await retro("UTC", "2026-12-22T12:00:00", "## Key Decisions\n- use local days\n\n## Decisions\n- older heading\n");
    expect(text).toContain("use local days");
    expect(text).toContain("older heading");
  });
});

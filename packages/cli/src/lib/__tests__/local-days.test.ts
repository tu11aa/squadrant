import { describe, it, expect, afterEach, vi } from "vitest";
import { iso, daysAgo, enumerateDays } from "@squadrant/shared";

// Daily logs are named by the local calendar day, so every helper must agree with it in any zone.
const ZONES = ["Asia/Bangkok", "America/Los_Angeles", "UTC"];
const at = (zone: string, local: string) => {
  vi.stubEnv("TZ", zone);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(local)); // no offset: parsed in the zone just set
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe.each(ZONES)("local calendar days in %s", (zone) => {
  it.each(["00:05:00", "12:00:00", "23:55:00"])("names today and yesterday at %s", (time) => {
    at(zone, `2026-12-22T${time}`);
    expect(iso(new Date())).toBe("2026-12-22");
    expect(iso(daysAgo(1))).toBe("2026-12-21");
  });

  it("enumerates exactly the days asked for", () => {
    at(zone, "2026-12-22T00:05:00");
    expect(enumerateDays(daysAgo(2), new Date())).toEqual(["2026-12-20", "2026-12-21", "2026-12-22"]);
  });
});

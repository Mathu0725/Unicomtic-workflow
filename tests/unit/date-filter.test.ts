import { describe, expect, it } from "vitest";
import { inDateRange, newestFirst } from "../../src/lib/client/date-filter";

describe("lead date filters", () => {
  it("uses inclusive Sri Lanka calendar dates, including the UTC day boundary", () => {
    expect(inDateRange("2026-11-30T18:29:59Z", "2026-12-01", "2026-12-01")).toBe(false);
    expect(inDateRange("2026-11-30T18:30:00Z", "2026-12-01", "2026-12-01")).toBe(true);
    expect(inDateRange("2026-12-01T18:29:59Z", "2026-12-01", "2026-12-01")).toBe(true);
    expect(inDateRange("2026-12-01T18:30:00Z", "2026-12-01", "2026-12-01")).toBe(false);
    expect(inDateRange(undefined, "", "")).toBe(true);
    expect(inDateRange(undefined, "2026-12-01", "")).toBe(false);
  });

  it("orders newest timestamps first and puts missing timestamps last", () => {
    const dates = ["2025-01-01T00:00:00Z", "", "2026-01-01T00:00:00Z"];
    expect(dates.sort(newestFirst)).toEqual(["2026-01-01T00:00:00Z", "2025-01-01T00:00:00Z", ""]);
  });
});

import { expect, it } from "vitest";
import { formatSubmissionTime } from "../../src/lib/forms/submission-time";
import { responseCsv } from "../../src/lib/forms/responses";

it("formats submission instants in Sri Lanka, including date changes and offsets", () => {
  expect(formatSubmissionTime("2026-11-30T06:33:54.060Z")).toBe("2026-11-30 12:03:54.060");
  expect(formatSubmissionTime("2026-11-30T20:00:00.123Z")).toBe("2026-12-01 01:30:00.123");
  expect(formatSubmissionTime("2026-11-30T12:03:54.060+05:30")).toBe("2026-11-30 12:03:54.060");
  expect(formatSubmissionTime("invalid")).toBe("invalid");
});

it("exports the submitted date in Sri Lanka time", () => {
  const csv = responseCsv([], [{ reference_no: "REF-1", created_at: "2026-11-30T06:33:54.060Z", data: {} } as any]);
  expect(csv).toContain('"REF-1","2026-11-30 12:03:54.060"');
});

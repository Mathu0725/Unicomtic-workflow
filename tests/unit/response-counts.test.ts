import { beforeEach, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/google/oauth", () => ({ googleRequest: request }));
import { syncResponseCounts } from "../../src/lib/google/response-counts";

beforeEach(() => { request.mockReset(); });

it("creates live district and province counts from the original response tab", async () => {
  request.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url.includes("?fields=")) return { sheets: [{ properties: { sheetId: 1, title: "Responses" } }] };
    if (url.includes("/values/")) return { values: [["Name", "District", "Answer"]] };
    if (options?.body && String(options.body).includes("addSheet")) return { replies: [{ addSheet: { properties: { sheetId: 2 } } }] };
    return {};
  });
  expect((await syncResponseCounts("sheet", "Responses")).success).toBe(true);
  const write = request.mock.calls.map(([, o]) => o?.body && JSON.parse(String(o.body))).find(b => b?.requests?.[0]?.updateCells);
  expect(write.requests).toHaveLength(2);
  const district = write.requests[0].updateCells.rows[0].values[0];
  const province = write.requests[1].updateCells.rows[0].values[0];
  expect(district.userEnteredValue.formulaValue).toContain("'Responses'!B2:B");
  expect(district.userEnteredValue.formulaValue).toContain("'District'");
  expect(province.userEnteredValue.formulaValue).toContain('"jaffna","Northern"');
  expect(province.userEnteredValue.formulaValue).toContain("Needs review");
  expect(write.requests[1].updateCells.start.columnIndex).toBe(4);
});

it("refuses to overwrite an existing counts sheet without its ownership marker", async () => {
  request.mockImplementation(async (url: string) => {
    if (url.includes("?fields=")) return { sheets: [{ properties: { sheetId: 1, title: "Responses" } }, { properties: { sheetId: 2, title: "Responses - Counts" } }] };
    if (url.includes("/values/")) return { values: [["Name", "District"]] };
    return { sheets: [{ data: [{ rowData: [{ values: [{ userEnteredValue: { stringValue: "Keep me" } }] }] }] }] };
  });
  expect(await syncResponseCounts("sheet", "Responses")).toMatchObject({ success: false, errorCode: "FORM_SHEET_CONFLICT" });
  expect(request.mock.calls.some(([url]) => url.endsWith(":batchUpdate"))).toBe(false);
});

it("refuses ambiguous district columns before writing", async () => {
  request.mockImplementation(async (url: string) => url.includes("?fields=") ? { sheets: [{ properties: { sheetId: 1, title: "Responses" } }] } : { values: [["District", "district"]] });
  expect(await syncResponseCounts("sheet", "Responses")).toMatchObject({ success: false, errorCode: "FORM_SHEET_CONFLICT" });
  expect(request.mock.calls.some(([url]) => url.endsWith(":batchUpdate"))).toBe(false);
});

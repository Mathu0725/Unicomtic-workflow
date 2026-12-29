import { beforeEach, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/google/oauth", () => ({ googleRequest: request }));
import { syncProvinceView } from "../../src/lib/google/province-view";

beforeEach(() => { request.mockReset(); });
it("creates a live view of source columns with a district filter", async () => {
  request.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url.includes("?fields=")) return { sheets: [{ properties: { sheetId: 1, title: "Responses" } }] };
    if (url.includes("/values/")) return { values: [["Name", "District", "Answer"]] };
    if (options?.body && String(options.body).includes("addSheet")) return { replies: [{ addSheet: { properties: { sheetId: 2 } } }] };
    return {};
  });
  expect((await syncProvinceView("sheet", "Responses", "Responses - Northern", "Northern")).success).toBe(true);
  const write = request.mock.calls.map(([, o]) => o?.body && JSON.parse(String(o.body))).find(b => b?.requests?.[0]?.updateCells);
  const cell = write.requests[0].updateCells.rows[0].values[0];
  expect(cell.userEnteredValue.formulaValue).toContain("'Responses'!A1:C1");
  expect(cell.userEnteredValue.formulaValue).toContain("jaffna|kilinochchi|mannar|mullaitivu|vavuniya");
  expect(cell.userEnteredValue.formulaValue).not.toContain("applicationId");
  expect(cell.note).toContain("UTICX_PROVINCE_VIEW");
});
it("refuses to overwrite an existing tab without the ownership marker", async () => {
  request.mockImplementation(async (url: string) => {
    if (url.includes("?fields=")) return { sheets: [{ properties: { sheetId: 1, title: "Responses" } }, { properties: { sheetId: 2, title: "Responses - Northern" } }] };
    if (url.includes("/values/")) return { values: [["Name", "District"]] };
    return { sheets: [{ data: [{ rowData: [{ values: [{ userEnteredValue: { stringValue: "Keep me" } }] }] }] }] };
  });
  expect(await syncProvinceView("sheet", "Responses", "Responses - Northern", "Northern")).toMatchObject({ success: false, errorCode: "FORM_SHEET_CONFLICT" });
  expect(request.mock.calls.some(([url]) => url.endsWith(":batchUpdate"))).toBe(false);
});

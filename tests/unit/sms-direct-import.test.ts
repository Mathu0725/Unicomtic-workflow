import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import { collectContactNumbers, likelyHeader, readContactFile, suggestedPhoneColumn } from "../../src/lib/sms/direct-import";

it("imports the selected CSV phone column, reporting invalid rows and duplicate formats", async () => {
  const file = new File(["Name,Mobile\nA,0771234567\nB,+94771234567\nC,771234568\nD,wrong\nE,\n"], "contacts.csv");
  const table = await readContactFile(file);
  expect(suggestedPhoneColumn(table)).toBe(1);
  expect(likelyHeader(table)).toBe(true);
  expect(collectContactNumbers(table, 1, true)).toEqual({ numbers: ["94771234567", "94771234568"], duplicates: 1, restored: 1, invalid: [{ row: 5, value: "wrong" }, { row: 6, value: "(empty)" }], rows: [
    { row: 2, value: "0771234567", status: "valid", normalized: "94771234567" },
    { row: 3, value: "+94771234567", status: "duplicate", normalized: "94771234567" },
    { row: 4, value: "771234568", status: "valid", normalized: "94771234568" },
    { row: 5, value: "wrong", status: "invalid" },
    { row: 6, value: "(empty)", status: "invalid" },
  ] });
});

it("reads Excel first-sheet phone numbers including lost leading zero, and rejects formula cells", async () => {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([["Phone"], [771234567], [771234568]]);
  sheet.A3 = { t: "n", v: 771234568, f: "771234568" };
  XLSX.utils.book_append_sheet(workbook, sheet, "Workshop");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Phone"], ["0779999999"]]), "Other");
  const file = new File([XLSX.write(workbook, { type: "array", bookType: "xlsx" })], "contacts.xlsx");
  const table = await readContactFile(file);
  expect(table.sheetName).toBe("Workshop");
  expect(collectContactNumbers(table, 0, true)).toMatchObject({ numbers: ["94771234567"], duplicates: 0, restored: 1, invalid: [{ row: 3, value: "Formula cell; use a plain number" }], rows: [
    { row: 2, status: "valid" }, { row: 3, status: "invalid" },
  ] });
});

it("supports headerless single-column CSV and rejects oversized or unsuitable files", async () => {
  const table = await readContactFile(new File(["0771234567\n0712345678\n"], "phones.csv"));
  expect(suggestedPhoneColumn(table)).toBe(0);
  expect(likelyHeader(table)).toBe(false);
  expect(collectContactNumbers(table, 0, false).numbers).toEqual(["94771234567", "94712345678"]);
  await expect(readContactFile(new File(["data"], "contacts.txt"))).rejects.toThrow("CSV or Excel");
  await expect(readContactFile(new File(["x".repeat(2 * 1024 * 1024 + 1)], "contacts.csv"))).rejects.toThrow("2 MB");
});

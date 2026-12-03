import { normalizeSmsPhone } from "./phone";

export const maxContactFileBytes = 2 * 1024 * 1024;
const maxRows = 2001, maxColumns = 50;
export type ImportedCell = { value: string; formula?: boolean };
export type ContactTable = { rows: ImportedCell[][]; sheetName?: string };
export type ContactPreviewRow = { row: number; value: string; status: "valid" | "invalid" | "duplicate"; normalized?: string };
export type ContactSummary = { numbers: string[]; invalid: { row: number; value: string }[]; duplicates: number; restored: number; rows: ContactPreviewRow[] };

/** Parsing runs in the browser. The file itself is not sent to the server. */
export async function readContactFile(file: File): Promise<ContactTable> {
  if (!/\.(csv|xlsx|xls)$/i.test(file.name)) throw new Error("Choose a CSV or Excel (.xlsx, .xls) file.");
  if (!file.size || file.size > maxContactFileBytes) throw new Error("Choose a non-empty file no larger than 2 MB.");
  const bytes = await file.arrayBuffer();
  let rows: ImportedCell[][], sheetName: string | undefined;
  if (/\.csv$/i.test(file.name)) {
    const { default: Papa } = await import("papaparse");
    const parsed = Papa.parse<string[]>(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { header: false, skipEmptyLines: false, preview: maxRows + 1 });
    if (parsed.errors.some(e => e.code !== "UndetectableDelimiter")) throw new Error("The CSV contains invalid quoting. Please export it again.");
    rows = parsed.data.map(row => row.map(value => ({ value: String(value ?? "") })));
  } else {
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(bytes, { type: "array", sheetRows: maxRows + 1, cellText: true, cellDates: false });
    sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new Error("The workbook has no worksheet.");
    const sheet = workbook.Sheets[sheetName];
    const ref = sheet["!fullref"] || sheet["!ref"];
    if (!ref) throw new Error("The first worksheet is empty.");
    const range = XLSX.utils.decode_range(ref);
    if (range.e.c >= maxColumns) throw new Error("The file has more than 50 columns. Export the phone column separately.");
    if (range.e.r >= maxRows) throw new Error("Use at most 2,000 data rows per file.");
    const values = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, blankrows: true, defval: "", range: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: range.e }) });
    rows = values.map((row, r) => row.map((value, c) => ({ value: String(value ?? ""), formula: Boolean(sheet[XLSX.utils.encode_cell({ r, c })]?.f) })));
  }
  // Keep original row positions for clear invalid-row reports.
  while (rows.length && rows[rows.length - 1].every(cell => !cell.value.trim() && !cell.formula)) rows.pop();
  if (!rows.length) throw new Error("The file has no rows.");
  if (rows.length > maxRows) throw new Error("Use at most 2,000 data rows per file.");
  if (rows.some(row => row.length > maxColumns)) throw new Error("Use at most 50 columns per file.");
  return { rows, sheetName };
}

export function suggestedPhoneColumn(table: ContactTable) {
  const first = table.rows[0] || [];
  const matches = first.flatMap((cell, index) => /(?:phone|mobile|contact|telephone|tel|whatsapp|number)/i.test(cell.value) ? [index] : []);
  const count = Math.max(...table.rows.map(row => row.length));
  return matches.length === 1 ? matches[0] : count === 1 ? 0 : undefined;
}
export function likelyHeader(table: ContactTable) {
  return (table.rows[0] || []).some(cell => /[a-z]/i.test(cell.value)) && !(table.rows[0] || []).some(cell => normalizeSmsPhone(cell.value.trim()));
}
export function collectContactNumbers(table: ContactTable, column: number, hasHeader: boolean): ContactSummary {
  const numbers: string[] = [], invalid: ContactSummary["invalid"] = [], rows: ContactPreviewRow[] = [], seen = new Set<string>();
  let duplicates = 0, restored = 0;
  table.rows.forEach((row, index) => {
    if (hasHeader && index === 0 || row.every(cell => !cell.value.trim() && !cell.formula)) return;
    const cell = row[column], original = cell?.value.trim() || "";
    // An Excel numeric cell may have dropped the leading zero.
    const fixed = /^7\d{8}$/.test(original) ? `0${original}` : original;
    const number = !cell?.formula && normalizeSmsPhone(fixed);
    if (!number) {
      const value = cell?.formula ? "Formula cell; use a plain number" : original || "(empty)";
      invalid.push({ row: index + 1, value });
      rows.push({ row: index + 1, value, status: "invalid" });
      return;
    }
    if (seen.has(number)) { duplicates++; rows.push({ row: index + 1, value: original, status: "duplicate", normalized: number }); return; }
    rows.push({ row: index + 1, value: original, status: "valid", normalized: number });
    seen.add(number); numbers.push(number); if (fixed !== original) restored++;
  });
  return { numbers, invalid, duplicates, restored, rows };
}
